import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import { APP_NAME } from "@/lib/brand";
import "./globals.css";
import { Shell } from "./shell";

const geist = Geist({ subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: APP_NAME,
  description: "Find and rank acquisition targets with checked evidence.",
};
export const viewport: Viewport = { themeColor: [{ media: "(prefers-color-scheme: dark)", color: "#0d0f0e" }, { color: "#ffffff" }] };

// Applied before first paint so a saved theme never flashes the other one.
const THEME = `try{var t=localStorage.theme;if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body className={`${geist.className} min-h-screen text-[14px] leading-[1.5]`}>
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
