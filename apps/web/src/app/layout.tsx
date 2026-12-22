import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "autoup.dev — Open-Source Short-Form Video Scheduler",
  description:
    "Self-hostable open-source short-form scheduler powered by your own Google Drive, always-on Turso / libSQL slot locks, and encrypted OAuth/BYOK credentials.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-zinc-950 font-sans text-zinc-100 antialiased selection:bg-zinc-200 selection:text-zinc-950">
        {children}
      </body>
    </html>
  );
}
