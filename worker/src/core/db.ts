// A thin wrapper over D1 that counts queries (the Free plan allows 50 per
// invocation; a batch counts as one) and turns D1 failures into
// DbUnavailable, which handlers answer with 503.

export class DbUnavailable extends Error {
  constructor(cause: unknown) {
    super("database unavailable", { cause });
  }
}

/** Leave headroom below the Free plan's 50 queries per invocation. */
export const QUERY_BUDGET = 45;

export class Db {
  used = 0;

  constructor(
    readonly d1: D1Database,
    readonly budget = QUERY_BUDGET,
  ) {}

  remaining(): number {
    return this.budget - this.used;
  }

  stmt(sql: string, ...params: unknown[]): D1PreparedStatement {
    return this.d1.prepare(sql).bind(...params.map((p) => (p === undefined ? null : p)));
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    this.used++;
    try {
      return await fn();
    } catch (e) {
      throw new DbUnavailable(e);
    }
  }

  first<T>(sql: string, ...params: unknown[]): Promise<T | null> {
    return this.call(() => this.stmt(sql, ...params).first<T>());
  }

  async all<T>(sql: string, ...params: unknown[]): Promise<T[]> {
    const r = await this.call(() => this.stmt(sql, ...params).all<T>());
    return r.results;
  }

  run(sql: string, ...params: unknown[]): Promise<D1Result> {
    return this.call(() => this.stmt(sql, ...params).run());
  }

  batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    return this.call(() => this.d1.batch(statements));
  }

  /**
   * Runs a batch whose last statement reads the outcome back, and returns that
   * statement's first row: the write and its read-back cost one query.
   */
  async batchThenFirst<T>(statements: D1PreparedStatement[]): Promise<T | null> {
    const results = await this.call(() => this.d1.batch<T>(statements));
    return results.at(-1)?.results[0] ?? null;
  }
}
