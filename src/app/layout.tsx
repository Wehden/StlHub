import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import AdminNavLink from "@/components/AdminNavLink";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "STL.Hub",
  description: "Design 3D-printable parts with a chatbot and keep them all in one place.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <header className="border-b border-border">
          <nav aria-label="Main" className="mx-auto flex w-full max-w-7xl items-center justify-between px-6 py-4">
            <Link href="/app" className="text-sm font-semibold tracking-tight hover:text-accent">
              STL.Hub
            </Link>
            <div className="flex flex-wrap items-center gap-4">
            <Link href="/getting-started" className="text-sm text-neutral-300 hover:text-accent">Getting started</Link>
            <Link href="/app" className="text-sm text-neutral-300 hover:text-accent">Expert workspace</Link>
            <AdminNavLink />
            <a
              href="/cdn-cgi/access/logout"
              className="rounded border border-border px-3 py-1.5 text-sm text-neutral-300 hover:border-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Log out
            </a>
            </div>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
