import type { Metadata } from "next";
import ZTerminalLanding from "@/components/landing/ZTerminalLanding";
import "@/components/public/public-theme.css";

export const metadata: Metadata = {
  title: "ZTerminal — Market Research & Local Python Backtesting",
  description:
    "See Further. Guess Less. Charts, order flow context, Python strategy development, and archived trade inspection in one local-first workstation.",
};

export default function LandingPage() {
  return <ZTerminalLanding />;
}
