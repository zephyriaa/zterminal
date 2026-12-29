import type { Metadata } from "next";
import ZTerminalLanding from "@/components/landing/ZTerminalLanding";
import "@/components/public/public-theme.css";

export const metadata: Metadata = {
  title: "ZTerminal — Market Charts, Order Flow & Local Python Backtesting",
  description:
    "Market charts, order flow and local Python backtesting. Open an offline sample in your browser or run research on your Linux machine.",
};

export default function LandingPage() {
  return <ZTerminalLanding />;
}
