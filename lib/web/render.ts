import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOUNDS } from "../config";
import { guardedProxy } from "./guard";
import { USER_AGENT } from "./robots";

/**
 * The HTML of a page after its scripts ran, for sites that send an empty shell. Optional: it needs
 * a Chrome or Chromium at BROWSER_PATH. The browser reaches the web only through the guarded proxy.
 */
export const canRender = () => !!process.env.BROWSER_PATH;

export async function renderHtml(url: string, timeoutMs: number): Promise<string | null> {
  const bin = process.env.BROWSER_PATH;
  if (!bin || timeoutMs < 3_000) return null;
  const profile = await mkdtemp(join(tmpdir(), "legolas-browser-"));
  const proxy = await guardedProxy();
  try {
    return await new Promise<string | null>((resolve) => {
      const args = [
        "--headless", "--dump-dom", `--virtual-time-budget=${Math.min(8_000, timeoutMs - 1_000)}`, `--user-data-dir=${profile}`, `--user-agent=${USER_AGENT}`,
        // "<-loopback>" sends even localhost through the proxy, which refuses it.
        `--proxy-server=http://127.0.0.1:${proxy.port}`, "--proxy-bypass-list=<-loopback>", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--disable-gpu", "--disable-extensions", "--disable-background-networking", "--no-first-run", "--mute-audio", "--blink-settings=imagesEnabled=false",
        ...(process.env.BROWSER_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
        url,
      ];
      // Its own process group, so the time limit also stops the browser's helper processes. No secrets in its environment.
      const child = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"], detached: true, env: { PATH: process.env.PATH, HOME: profile } as unknown as NodeJS.ProcessEnv });
      const chunks: Buffer[] = [];
      let size = 0;
      const stop = () => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          // Already gone.
        }
      };
      const timer = setTimeout(stop, timeoutMs);
      child.stdout.on("data", (d: Buffer) => {
        size += d.length;
        if (size > BOUNDS.fetchMaxBytes) stop();
        else chunks.push(d);
      });
      child.once("error", () => (clearTimeout(timer), resolve(null)));
      child.once("close", () => (clearTimeout(timer), stop(), resolve(chunks.length ? Buffer.concat(chunks).toString("utf8") : null)));
    });
  } finally {
    proxy.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
