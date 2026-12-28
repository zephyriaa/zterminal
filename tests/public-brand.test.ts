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
  assert.match(landing, /See Further\./);
  assert.match(landing, /Guess Less\./);
  assert.match(landing, /Open Web Terminal/);
  assert.match(landing, /Download Desktop Preview/);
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
