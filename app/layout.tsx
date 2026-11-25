import type { Metadata } from "next";
import { IBM_Plex_Sans } from "next/font/google";
import "./globals.css";
import { Nav } from "./nav";

const plex = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], display: "swap" });

export const metadata: Metadata = {
  title: "Deal Discovery",
  description: "Find and rank acquisition targets with checked evidence.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${plex.className} min-h-screen text-[14px] leading-[1.45]`}>
        <Nav />
        <main className="mx-auto max-w-[1400px] px-4 pb-16 pt-4">{children}</main>
      </body>
    </html>
  );
}
