import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readdirSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const norm = (v: unknown): SQLInputValue => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : (v as SQLInputValue));
const returnsRows = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

class Statement implements D1PreparedStatement {
  constructor(private db: DatabaseSync, readonly sql: string, readonly params: unknown[] = []) {}
  bind(...values: unknown[]) { return new Statement(this.db, this.sql, values); }
  exec(): D1Result {
    const st = this.db.prepare(this.sql);
    const p = this.params.map(norm);
    if (returnsRows(this.sql)) { const rows = st.all(...p) as any[]; return { results: rows.map((r) => ({ ...r })), meta: { changes: rows.length } }; }
    const r = st.run(...p);
    return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async first<T>() { return (this.exec().results[0] as T) ?? null; }
  async all<T>() { return this.exec() as D1Result<T>; }
  async run() { return this.exec(); }
}

/** SQLite database with the same small API the app uses (prepare/bind/first/all/run/batch). batch() is one transaction. */
export class SqliteD1 implements D1Database {
  readonly db: DatabaseSync;
  constructor(readonly path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  }
  prepare(sql: string) { return new Statement(this.db, sql); }
  async batch(stmts: D1PreparedStatement[]) {
    this.db.exec("BEGIN IMMEDIATE");
    try { const out = stmts.map((s) => (s as Statement).exec()); this.db.exec("COMMIT"); return out; }
    catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  /** Applies migrations/*.sql in order, once each. */
  migrate(dir: string): string[] {
    this.db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)");
    const done = new Set((this.db.prepare("SELECT name FROM _migrations").all() as any[]).map((r) => r.name));
    const applied: string[] = [];
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      if (done.has(f)) continue;
      this.db.exec("PRAGMA foreign_keys = OFF; BEGIN");
      try { this.db.exec(readFileSync(join(dir, f), "utf8")); this.db.prepare("INSERT INTO _migrations (name) VALUES (?)").run(f); this.db.exec("COMMIT; PRAGMA foreign_keys = ON"); }
      catch (e) { this.db.exec("ROLLBACK; PRAGMA foreign_keys = ON"); throw new Error(`Migration ${f} failed: ${(e as Error).message}`); }
      applied.push(f);
    }
    return applied;
  }
}
