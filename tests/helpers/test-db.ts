import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface IsolatedTestDb {
  root: string;
  filePath: string;
  url: string;
  cleanup: (disconnect?: () => Promise<unknown>) => Promise<void>;
}

export async function createIsolatedTestDb(prefix = "zt-test-db-"): Promise<IsolatedTestDb> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const filePath = path.join(root, "test.db");
  const url = `file:${filePath.replaceAll("\\", "/")}`;
  const migrationsRoot = path.resolve(process.cwd(), "prisma/migrations");
  const entries = await readdir(migrationsRoot, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const sqlite = new DatabaseSync(filePath);
  try {
    for (const dir of dirs) {
      const sql = await readFile(path.join(migrationsRoot, dir, "migration.sql"), "utf8");
      sqlite.exec(sql);
    }
  } finally {
    sqlite.close();
  }

  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;

  return {
    root,
    filePath,
    url,
    async cleanup(disconnect?: () => Promise<unknown>) {
      try {
        if (disconnect) await disconnect();
      } finally {
        if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previousDatabaseUrl;
        await rm(root, { recursive: true, force: true });
      }
    },
  };
}
