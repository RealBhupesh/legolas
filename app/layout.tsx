import type { Metadata } from "next";
import "./globals.css";
import { Nav } from "./nav";

export const metadata: Metadata = {
  title: "Deal Discovery",
  description: "Find and rank acquisition targets with checked evidence.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans text-[14px] leading-[1.45]">
        <Nav />
        {process.env.NEXT_PUBLIC_LEGOLAS_FIXTURE_DEMO === "1" && (
          <p className="border-b rule px-4 py-2 text-center text-sm">
            Local fixture demo. Companies and figures are synthetic. Live research is disabled.
          </p>
        )}
        <main className="mx-auto max-w-[1400px] px-4 pb-16 pt-4">{children}</main>
      </body>
    </html>
  );
}
