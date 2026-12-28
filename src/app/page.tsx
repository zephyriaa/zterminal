import type { Metadata } from "next";
import ZTerminalLanding from "@/components/landing/ZTerminalLanding";
import "@/components/public/public-theme.css";

export const metadata: Metadata = {
  title: "ZTerminal — Web Trading Terminal & Linux Desktop Preview",
  description:
    "See Further. Guess Less. Quantitative charting, order flow context, and local Python backtesting in your browser or the ZTerminal 0.2.1 Linux desktop preview.",
};

export default function LandingPage() {
  return <ZTerminalLanding />;
}
