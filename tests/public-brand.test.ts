import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";

const root = process.cwd();
const read = (file: string) => readFileSync(join(root, file), "utf8");

test("public brand keeps the official slogan, dual entry paths, and removes obsolete identifiers", () => {
  const landing = readdirSync(join(root, "src/components/landing"))
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => read(`src/components/landing/${file}`))
    .join("\n");
  assert.match(landing, /Market charts, order flow/);
  assert.match(landing, /local Python backtesting\./);
  assert.match(landing, /Open offline sample/);
  assert.match(landing, /Download for Linux/);
  assert.match(landing, /Open ZTerminal/);
  assert.match(landing, /Linux/);
  assert.match(landing, /Windows/);
  assert.doesNotMatch(landing, /Download for Windows/);
  assert.match(landing, /evidence/);
  const source = [
    landing,
    read("src/app/research/page.tsx"),
    read("src/app/download/page.tsx"),
    read("src/app/download/download-client.tsx"),
  ].join("\n");
  assert.doesNotMatch(source, /ZT_MOTION_REEL_01|MOTION_REEL/i);
  assert.doesNotMatch(
    source,
    /mathematically proven alpha|institutional alpha|86\.4% historical win rate/i,
  );
});

test("public header renders only the official ZTerminal logo with an accessible homepage link", () => {
  const header = read("src/components/public/public-header.tsx");
  assert.match(header, /src="\/brand\/brandmark\.svg"/);
  assert.match(header, /aria-label="ZTerminal home"/);
  assert.doesNotMatch(header, /<span>ZTerminal<\/span>/);
  assert.doesNotMatch(header, /<span>ZTERMINAL<\/span>/);
});

test("UI components use the transparent brandmark.svg and never embed opaque app-icon.svg", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : /\.tsx$/.test(entry.name) ? [full] : [];
    });
  const tsxFiles = [...walk(join(root, "src/app")), ...walk(join(root, "src/components"))];
  const offenders = tsxFiles.filter((file) => readFileSync(file, "utf8").includes("/brand/app-icon.svg"));
  assert.deepEqual(offenders, []);
});
