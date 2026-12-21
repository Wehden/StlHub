import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import AdminNavLink from "@/components/AdminNavLink";
import LogoutButton from "@/components/LogoutButton";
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
          <nav aria-label="Main" className="mx-auto flex w-full max-w-7xl items-center justify-between gap-2 px-3 py-2 sm:px-6 sm:py-4">
            <Link href="/app" aria-label="STL.Hub workspace" className="shrink-0 text-sm font-semibold tracking-tight hover:text-accent">
              STL.Hub
            </Link>
            <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-4">
            <Link href="/getting-started" className="text-sm text-neutral-300 hover:text-accent"><span className="sm:hidden">Guide</span><span className="hidden sm:inline">Getting started</span></Link>
            <Link href="/app" className="hidden text-sm text-neutral-300 hover:text-accent sm:inline">Expert workspace</Link>
            <AdminNavLink />
            <LogoutButton />
            </div>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
