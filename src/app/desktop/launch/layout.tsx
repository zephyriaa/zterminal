import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Desktop Launch — ZTerminal",
  robots: { index: false, follow: false },
};

export default function DesktopLaunchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
