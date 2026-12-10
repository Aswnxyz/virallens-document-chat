import type { Metadata } from "next";
import type { ReactNode } from "react";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./styles.css";

export const metadata: Metadata = { title: "ViralLens", description: "A private workspace for your PDFs." };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" className={GeistSans.variable + " " + GeistMono.variable}>
    <body><a className="skip" href="#main">Skip to content</a>{children}</body>
  </html>;
}
