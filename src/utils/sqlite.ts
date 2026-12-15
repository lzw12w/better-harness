import fs from "node:fs";

export interface SqliteStatement {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

let sqliteModule: Promise<typeof import("node:sqlite")> | undefined;

// node:sqlite prints an ExperimentalWarning on first load (Node 22-24), which is noise for a CLI
// that only reads local state; drop that one warning and let every other warning through.
function importSqliteQuietly(): Promise<typeof import("node:sqlite")> {
  if (sqliteModule) return sqliteModule;
  const original = process.emitWarning;
  process.emitWarning = function (this: NodeJS.Process, warning: string | Error, ...rest: unknown[]) {
    const message = typeof warning === "string" ? warning : warning?.message ?? "";
    const type = typeof rest[0] === "string" ? rest[0] : (rest[0] as { type?: string } | undefined)?.type;
    const name = typeof warning === "string" ? type : warning?.name;
    if (name === "ExperimentalWarning" && /sqlite/i.test(message)) return;
    return (original as (...args: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  sqliteModule = import("node:sqlite").finally(() => {
    process.emitWarning = original;
  });
  return sqliteModule;
}

export async function openReadOnlySqlite(
  dbPath: string
): Promise<{ db: SqliteDatabase | null; warning?: string }> {
  if (!fs.existsSync(dbPath)) {
    return { db: null };
  }
  try {
    const mod = await importSqliteQuietly();
    const DatabaseSync = mod.DatabaseSync as unknown as new (
      path: string,
      opts?: { open?: boolean; readOnly?: boolean }
    ) => SqliteDatabase;
    const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
    return { db };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      db: null,
      warning: `Could not open SQLite database ${dbPath}: ${message}`,
    };
  }
}
