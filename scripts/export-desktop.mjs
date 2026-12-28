import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const parkRoot = path.join(repoRoot, ".next-desktop-parked");

const PARKED_ROUTES = [
  "src/app/api",
  "src/app/download",
  "src/app/terminal",
  "src/app/workspaces/[id]",
  "src/app/healthz",
  "src/app/native",
  "src/app/docs/linux",
  "src/app/docs/windows",
  "src/app/robots.ts",
  "src/app/sitemap.ts",
  "src/app/hero-test",
];

const moved = [];
let restored = false;

function parkRoutes() {
  if (fs.existsSync(parkRoot)) {
    throw new Error(`Stale ${parkRoot} directory exists from a previous run; please restore or inspect it first.`);
  }
  for (const rel of PARKED_ROUTES) {
    const src = path.join(repoRoot, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(parkRoot, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    moved.push({ src, dst, rel });
  }
}

function restoreRoutes() {
  if (restored) return;
  restored = true;
  for (let i = moved.length - 1; i >= 0; i -= 1) {
    const { src, dst } = moved[i];
    if (fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(src), { recursive: true });
      fs.renameSync(dst, src);
    }
  }
  fs.rmSync(parkRoot, { recursive: true, force: true });
}

function handleSignal(signal) {
  restoreRoutes();
  process.exit(signal === "SIGINT" ? 130 : 143);
}

process.on("SIGINT", () => handleSignal("SIGINT"));
process.on("SIGTERM", () => handleSignal("SIGTERM"));

function main() {
  execFileSync(process.execPath, [path.join(repoRoot, "scripts/prepare-monaco.mjs")], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  try {
    execSync("npx prisma generate", { cwd: repoRoot, stdio: "inherit" });
  } catch (error) {
    const clientDir = path.join(repoRoot, "node_modules/.prisma/client");
    if (!fs.existsSync(clientDir)) {
      throw error;
    }
    console.log("Prisma client already generated, proceeding...");
  }

  parkRoutes();
  try {
    const nextDir = path.join(repoRoot, ".next");
    if (fs.existsSync(nextDir)) {
      for (const entry of fs.readdirSync(nextDir)) {
        if (entry === "cache") continue;
        fs.rmSync(path.join(nextDir, entry), { recursive: true, force: true });
      }
    }
    fs.rmSync(path.join(repoRoot, "out"), { recursive: true, force: true });

    execSync("npx next build", {
      cwd: repoRoot,
      stdio: "inherit",
      env: {
        ...process.env,
        ZTERMINAL_DESKTOP_EXPORT: "1",
      },
    });
  } finally {
    restoreRoutes();
  }

  for (const relHtml of ["out/workspaces/index.html", "out/workspaces/session/index.html"]) {
    const target = path.join(repoRoot, relHtml);
    if (!fs.existsSync(target)) {
      throw new Error(`Expected static export artifact missing: ${relHtml}`);
    }
  }

  execFileSync(process.execPath, [path.join(repoRoot, "scripts/verify-monaco.mjs"), "out"], {
    cwd: repoRoot,
    stdio: "inherit",
  });
}

main();
