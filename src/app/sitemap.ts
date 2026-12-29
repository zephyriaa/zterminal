import type { MetadataRoute } from "next";

const BASE_URL = "https://zterminal.dpdns.org";

const ROUTES: Array<{ path: string; priority: number; changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"] }> = [
  { path: "/", priority: 1.0, changeFrequency: "weekly" },
  { path: "/workspaces", priority: 0.9, changeFrequency: "weekly" },
  { path: "/download", priority: 0.9, changeFrequency: "weekly" },
  { path: "/research", priority: 0.8, changeFrequency: "weekly" },
  { path: "/research/example", priority: 0.8, changeFrequency: "monthly" },
  { path: "/docs", priority: 0.8, changeFrequency: "weekly" },
  { path: "/docs/linux/install", priority: 0.8, changeFrequency: "weekly" },
  { path: "/docs/backtesting", priority: 0.7, changeFrequency: "monthly" },
  { path: "/docs/python-research", priority: 0.7, changeFrequency: "monthly" },
  { path: "/docs/windows/install", priority: 0.6, changeFrequency: "monthly" },
  { path: "/docs/chart-credits", priority: 0.4, changeFrequency: "yearly" },
  { path: "/docs/zscript", priority: 0.4, changeFrequency: "yearly" },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-12-29T00:00:00Z");
  return ROUTES.map(({ path, priority, changeFrequency }) => ({
    url: `${BASE_URL}${path}`,
    lastModified,
    changeFrequency,
    priority,
  }));
}
