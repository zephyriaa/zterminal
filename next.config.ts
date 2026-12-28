import type { NextConfig } from "next";

import { publicGatewayOrigin } from "./src/lib/market/gateway-policy";

const gatewayOrigin = publicGatewayOrigin(process.env.NEXT_PUBLIC_MARKET_GATEWAY_URL);
const gatewayConnect = gatewayOrigin ? ` ${gatewayOrigin} ${gatewayOrigin.replace(/^http/, "ws")}` : process.env.NODE_ENV !== "production" ? " http://localhost:3003 ws://localhost:3003 http://127.0.0.1:3003 ws://127.0.0.1:3003" : "";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Content-Security-Policy", value: `default-src 'self' 'unsafe-eval' 'unsafe-inline'; script-src 'self' 'unsafe-eval' 'unsafe-inline' https://static.cloudflareinsights.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: blob:; font-src 'self' data:; connect-src 'self'${gatewayConnect} http://127.0.0.1:47321 https://cloudflareinsights.com wss://*.gate.io wss://*.binance.com https://*.gate.io https://*.binance.com https://api.binance.com https://api.bybit.com wss://stream.bybit.com https://www.okx.com wss://ws.okx.com wss://advanced-trade-ws.coinbase.com https://api.gateio.ws wss://fx-ws.gateio.ws https://accounts.google.com https://oauth2.googleapis.com https://lh3.googleusercontent.com; form-action 'self' https://accounts.google.com;` },
];

const isDesktopExport = process.env.ZTERMINAL_DESKTOP_EXPORT === "1";

const baseConfig: NextConfig = {
  output: "standalone",
  // Node tracing selects pg-cloudflare's Node fallback during the build.
  // Include its Worker implementation for the Cloudflare bundle resolver.
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/pg-cloudflare/dist/index.js",
      "./node_modules/pg-cloudflare/esm/index.mjs",
      "./node_modules/.pnpm/pg-cloudflare@*/node_modules/pg-cloudflare/dist/index.js",
      "./node_modules/.pnpm/pg-cloudflare@*/node_modules/pg-cloudflare/esm/index.mjs",
    ],
  },
  // `npm run build` is a release gate: type errors must fail the build.
  reactStrictMode: true,
  experimental: {
    agentUpgrade: "security",
  },
  async redirects() {
    return [{
      source: "/",
      has: [{ type: "host", value: "zterminal-web.zephyria-inc.workers.dev" }],
      destination: "https://zterminal.dpdns.org/",
      permanent: true,
    }, {
      source: "/:path*",
      has: [{ type: "host", value: "zterminal-web.zephyria-inc.workers.dev" }],
      destination: "https://zterminal.dpdns.org/:path*",
      permanent: true,
    }];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      {
        source: "/api/native/auth/authorize",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'",
          },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      {
        // Public landing page: revalidate in browser on fresh session, but allow Cloudflare Edge
        // to cache the prerendered static shell (s-maxage) without invoking the Worker repeatedly.
        source: "/",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/(terminal|workspaces)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
          },
        ],
      },
      {
        source: "/api/(auth|user|cloud)/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store, max-age=0" }],
      },
      {
        // Static marketing and brand media assets.
        source: "/(landing|brand)/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
          },
        ],
      },
      {
        // A historic Vite PWA used this scope. Keep the retirement script fresh
        // so browsers with that old controller promptly receive the cleanup.
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store, max-age=0, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
    ];
  },
};

const desktopExportConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
  reactStrictMode: true,
  experimental: {
    agentUpgrade: "security",
  },
  typescript: {
    tsconfigPath: "tsconfig.desktop.json",
  },
  env: {
    NEXT_PUBLIC_DESKTOP_EXPORT: "1",
  },
};

const nextConfig: NextConfig = isDesktopExport ? desktopExportConfig : baseConfig;

export default nextConfig;
