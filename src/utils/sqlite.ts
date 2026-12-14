import fs from "node:fs";

export interface SqliteStatement {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export async function openReadOnlySqlite(
  dbPath: string
): Promise<{ db: SqliteDatabase | null; warning?: string }> {
  if (!fs.existsSync(dbPath)) {
    return { db: null };
  }
  try {
    // Suppress Node's ExperimentalWarning for node:sqlite only if not already handled
    const mod = await import("node:sqlite");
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
