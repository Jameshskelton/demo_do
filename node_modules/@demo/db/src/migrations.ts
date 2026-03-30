import { readdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(currentDir, "../migrations");

export interface SqlExecutor {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

export async function listMigrationFiles() {
  const files = await readdir(migrationsDir);

  return files
    .filter((file) => file.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));
}

export async function readMigrationSql(fileName: string) {
  return readFile(resolve(migrationsDir, fileName), "utf8");
}

export async function applyMigrations(
  executor: SqlExecutor,
  options: {
    transformSql?: (fileName: string, sql: string) => string;
  } = {}
) {
  for (const fileName of await listMigrationFiles()) {
    const sql = await readMigrationSql(fileName);
    const transformedSql = options.transformSql ? options.transformSql(fileName, sql) : sql;

    await executor.query(transformedSql);
  }
}

