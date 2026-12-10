import type { Metadata } from "next";
import localFont from "next/font/local";
import { WorkspaceProvider } from "@/components/workspace-provider";
import "./globals.css";
import "./team.css";
import "./brand.css";
import "./refunds.css";
import "./premium.css";

const inter = localFont({
  src: "../../public/fonts/InterVariable.woff2",
  variable: "--font-interface",
  display: "swap",
  weight: "100 900",
});

export const metadata: Metadata = {
  title: {
    default: "The Gardens · Court Finance",
    template: "%s · The Gardens",
  },
  description:
    "A shared finance workspace for The Gardens pickleball court. Daily income, expenses, installments, and owner settlements.",
  robots: { index: false, follow: false },
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <a className="skip-link" href="#main-content">
          Skip to main content
        </a>
        <WorkspaceProvider>{children}</WorkspaceProvider>
      </body>
    </html>
  );
}
