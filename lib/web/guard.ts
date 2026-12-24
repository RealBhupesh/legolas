import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { createServer, request as httpRequest, type Server } from "node:http";
import { BlockList, connect, isIP } from "node:net";
import { Agent, EnvHttpProxyAgent, fetch as undiciFetch } from "undici";

/**
 * Every request for a page someone else chose goes through here, so a hostile site or DNS server
 * can't point it at this machine or its network. Addresses are checked while connecting, and the
 * connection uses the very addresses that were checked: resolving again can't swap in others.
 */
const BLOCKED = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) BLOCKED.addSubnet(net, bits, "ipv4");
// Unspecified and loopback, IPv4 written as IPv6 (mapped, NAT64, 6to4, Teredo), private, link-local, multicast.
for (const [net, bits] of [["::", 96], ["::ffff:0:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16], ["2001::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const)
  BLOCKED.addSubnet(net, bits, "ipv6");

export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (!v) return true;
  if (v === 4) return BLOCKED.check(ip, "ipv4");
  // The URL parser writes ::ffff:127.0.0.1 as ::ffff:7f00:1. A public site never needs this form.
  return /^::ffff:/.test(new URL(`http://[${ip}]`).hostname.slice(1)) || BLOCKED.check(ip, "ipv6");
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** A drop-in for Node's connection lookup that fails when any address a name resolves to is private. */
export function guardedLookup(hostname: string, options: LookupOptions, callback: LookupCallback, resolve: typeof dnsLookup = dnsLookup): void {
  resolve(hostname, { ...options, all: true }, (err, found) => {
    if (err) return callback(err, []);
    const addrs = found as unknown as LookupAddress[];
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return callback(new Error("address is private or unresolvable"), []);
    if (options.all) callback(null, addrs);
    else callback(null, addrs[0].address, addrs[0].family);
  });
}

/** Checks everything about a URL that needs no DNS: scheme, credentials, local names and literal addresses. */
export function assertPublicUrl(raw: string | URL): URL {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http(s) URLs are fetched");
  if (u.username || u.password) throw new Error("URLs with credentials are not fetched");
  assertPublicHost(u.hostname);
  return u;
}

function assertPublicHost(hostname: string): string {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host)) throw new Error("local hostnames are not fetched");
  if (isIP(host) && isPrivateAddress(host)) throw new Error("address is private or unresolvable");
  return host;
}

// Behind an outbound proxy the proxy resolves names, so its own rules decide what is reachable.
const viaProxy = () => process.env.NODE_USE_ENV_PROXY === "1" && !!(process.env.HTTPS_PROXY || process.env.https_proxy);
let agent: Agent | EnvHttpProxyAgent | null = null;

/** One request, no redirects followed: the caller checks each hop. */
export function guardedFetch(url: URL, init: { signal: AbortSignal; headers: Record<string, string> }): Promise<Response> {
  agent ??= viaProxy() ? new EnvHttpProxyAgent() : new Agent({ connect: { lookup: guardedLookup as never } });
  return undiciFetch(assertPublicUrl(url), { ...init, redirect: "manual", dispatcher: agent }) as unknown as Promise<Response>;
}

/**
 * A loopback proxy that gives a headless browser the same rules: web ports only, and every
 * address checked while connecting. The browser resolves nothing itself.
 */
export async function guardedProxy(): Promise<{ port: number; close: () => void }> {
  const allowed = (host: string, port: number) => {
    if (port !== 80 && port !== 443) throw new Error("only web ports are reachable");
    return assertPublicHost(host);
  };
  const server: Server = createServer((req, res) => {
    try {
      const u = new URL(req.url ?? "");
      const host = allowed(u.hostname, Number(u.port || 80));
      const out = httpRequest({ host, port: 80, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: u.host }, lookup: guardedLookup as never }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      out.on("error", () => res.headersSent || res.writeHead(502).end());
      req.pipe(out);
    } catch {
      res.writeHead(403).end();
    }
  });
  server.on("connect", (req, client) => {
    client.on("error", () => {});
    try {
      const u = new URL(`http://${req.url}`);
      const out = connect({ host: allowed(u.hostname, Number(u.port || 80)), port: Number(u.port || 80), lookup: guardedLookup as never }, () => {
        client.write("HTTP/1.1 200 OK\r\n\r\n");
        out.pipe(client).pipe(out);
      });
      out.on("error", () => client.destroy());
      client.on("close", () => out.destroy());
    } catch {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as { port: number }).port, close: () => (server.closeAllConnections(), server.close()) };
}
