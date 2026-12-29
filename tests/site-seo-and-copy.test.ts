import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import sitemap from "../src/app/sitemap";

test("sitemap exposes all canonical public routes on zterminal.dpdns.org", () => {
  const entries = sitemap();
  const urls = new Set(entries.map(e => e.url));
  for (const route of [
    "https://zterminal.dpdns.org/",
    "https://zterminal.dpdns.org/workspaces",
    "https://zterminal.dpdns.org/research",
    "https://zterminal.dpdns.org/research/example",
    "https://zterminal.dpdns.org/download",
    "https://zterminal.dpdns.org/docs",
    "https://zterminal.dpdns.org/docs/linux/install",
    "https://zterminal.dpdns.org/docs/backtesting",
    "https://zterminal.dpdns.org/docs/python-research",
    "https://zterminal.dpdns.org/docs/windows/install",
  ]) {
    assert.ok(urls.has(route), `missing sitemap route ${route}`);
  }
});

test("backtesting docs include Linux and Windows archive anchors and accurate reproducibility language", () => {
  const docs = readFileSync("src/app/docs/backtesting/page.tsx", "utf8");
  assert.match(docs, /id="linux-archive-path"/);
  assert.match(docs, /id="windows-archive-path"/);
  assert.match(docs, /\.local\/share\/com\.zterminal\.workstation/);
  assert.match(docs, /LOCALAPPDATA/);
  assert.doesNotMatch(docs, /permanently reproducible/i);
  assert.match(docs, /matching engine version|locked Python dependencies/i);
});

test("landing hero states product category above the fold and distinguishes offline sample CTA", () => {
  const hero = readFileSync("src/components/landing/LandingHero.tsx", "utf8");
  const visible = hero.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(visible, /Market charts, order flow and local Python backtesting/i);
  assert.match(hero, /\/workspaces\?open=sample/);
  assert.match(hero, /Open offline sample/i);
  assert.match(hero, /Download for Linux/i);
  assert.match(hero, /128h synthetic|synthetic sample/i);
});

test("download page includes Free Access & Data matrix and license transparency link", () => {
  const dl = readFileSync("src/app/download/download-client.tsx", "utf8");
  assert.match(dl, /Free Access &amp; Data Matrix|Free Access & Data Matrix/i);
  assert.match(dl, /Source-Available License 1\.1/i);
  assert.match(dl, /Upgrade/i);
});
