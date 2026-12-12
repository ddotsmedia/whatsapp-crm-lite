// Minimal D1-style database types implemented by src/db.ts (kept so business logic stays storage-agnostic).
declare global {
  interface D1Result<T = Record<string, any>> { results: T[]; meta: { changes: number; last_row_id?: number } }
  interface D1PreparedStatement {
    bind(...values: unknown[]): D1PreparedStatement;
    first<T = Record<string, any>>(): Promise<T | null>;
    all<T = Record<string, any>>(): Promise<D1Result<T>>;
    run(): Promise<D1Result>;
  }
  interface D1Database { prepare(sql: string): D1PreparedStatement; batch(stmts: D1PreparedStatement[]): Promise<D1Result[]> }
  interface ExecutionContext { waitUntil(p: Promise<unknown>): void }
}
export {};
