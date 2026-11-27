import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionCookie } from "./lib/auth";

const PUBLIC = ["/login", "/api/login", "/api/health"];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.includes(pathname)) return NextResponse.next();
  const ok = await verifySessionCookie(req.cookies.get(SESSION_COOKIE)?.value);
  if (ok) {
    if (
      process.env.NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO === "1" &&
      req.method === "POST" &&
      (pathname === "/api/criteria" ||
        pathname === "/api/runs" ||
        /^\/api\/runs\/[^/]+\/continue$/.test(pathname) ||
        /^\/api\/market\/(import|websites|sizes)$/.test(pathname))
    ) {
      return NextResponse.json({ error: "Live research is disabled in the local fixture demo." }, { status: 403 });
    }
    return NextResponse.next();
  }
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
