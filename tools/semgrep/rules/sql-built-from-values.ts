// Fixture of sql-built-from-values.yaml. Never imported or run: Semgrep reads it.
declare const db: any, d1: any, c: any, env: any, name: string, table: string, g: { sql: string; params: unknown[] };
declare const fragments: { sql: string; params: unknown[] }[], dim: string, from: string, params: Record<string, string>;
const AUDIT_INSERT = "INSERT INTO audit_log (at, actor) VALUES (?, ?)";
const ACTOR_IS_OWNER = "EXISTS (SELECT 1 FROM admins WHERE id = ? AND role = 'owner')";

export async function cases(sql: string): Promise<void> {
  // ok: kisa-sql-built-from-values
  await db.first("SELECT * FROM apps WHERE id = ?", name);
  // ok: kisa-sql-built-from-values
  await c.get("db").first<{ id: string }>("SELECT * FROM links WHERE id = ?", name);
  // ok: kisa-sql-built-from-values
  db.stmt(`UPDATE apps SET name = ? WHERE id = ? AND ${g.sql}`, name, table, ...g.params);
  // ok: kisa-sql-built-from-values
  db.stmt(`${AUDIT_INSERT} SELECT ?, ? WHERE ${ACTOR_IS_OWNER}`, name, table);
  // ok: kisa-sql-built-from-values
  await db.run(AUDIT_INSERT, name, table);
  // ok: kisa-sql-built-from-values
  c.env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(1, name);
  // ok: kisa-sql-built-from-values
  db.stmt(`SELECT 1`);

  // ruleid: kisa-sql-built-from-values
  await db.first(`SELECT * FROM apps WHERE name = '${name}'`);
  // ruleid: kisa-sql-built-from-values
  db.stmt(`DELETE FROM ${table} WHERE id = ? AND ${g.sql}`, name, ...g.params);
  // ruleid: kisa-sql-built-from-values
  await c.get("db").all("SELECT * FROM " + table);
  // ruleid: kisa-sql-built-from-values
  await db.run(sql, name);
  // ruleid: kisa-sql-built-from-values
  env.DB.prepare(`SELECT * FROM links WHERE url = '${name}'`);
  // ruleid: kisa-sql-built-from-values
  c.env.DB.prepare(sql).bind(name);
  // ruleid: kisa-sql-built-from-values
  db.stmt(`${AUDIT_INSERT} VALUES ('${name}', ?)`, table);
  // ruleid: kisa-sql-built-from-values
  await env.DB.exec(`DELETE FROM links WHERE id = '${name}'`);
  // ruleid: kisa-sql-built-from-values
  await env.DB.exec(sql);
  // ok: kisa-sql-built-from-values
  await env.DB.exec("PRAGMA foreign_keys = ON");
}

export async function generics(clause: string): Promise<void> {
  // ruleid: kisa-sql-built-from-values
  await db.all<{ id: string }>(`SELECT * FROM links WHERE app_id = ? ${clause}`, name);
  // ruleid: kisa-sql-built-from-values
  await c.get("db").first<{ id: string }>(`SELECT * FROM links WHERE id = '${name}'`);
  // ok: kisa-sql-built-from-values
  await db.all<{ id: string }>(`SELECT * FROM links WHERE app_id = ? AND ${g.sql}`, name, ...g.params);
  // ruleid: kisa-sql-built-from-values
  await db.all<{ id: string }>("SELECT * FROM links WHERE id = " + name);
  // ruleid: kisa-sql-built-from-values
  await db.first<{ id: string }>('SELECT * FROM links WHERE id = ' + name);
  // ruleid: kisa-sql-built-from-values
  await db.first<{ id: string }>(`SELECT * FROM links WHERE id = ` + name);
}

export async function moreGenerics(query: string): Promise<void> {
  // ruleid: kisa-sql-built-from-values
  const rows = await db.all<{ id: string }>(query, name);
  // ok: kisa-sql-built-from-values
  const one = await db.first<{ id: string }>(AUDIT_INSERT, name);
  // ok: kisa-sql-built-from-values
  const two = await db.first<{ id: string }>(
    `SELECT * FROM links
      WHERE app_id = ? AND ${g.sql}`,
    name, ...g.params,
  );
  // ruleid: kisa-sql-built-from-values
  const three = await db.all<{ id: string }>(
    `SELECT * FROM links WHERE ${g.sql}
      AND app_id = ${name}`,
  );
  void [rows, one, two, three];
}

// The Db wrapper hands its own sql parameter to D1; anyone else naming a D1 binding d1 is checked.
export class Db {
  constructor(private readonly d1: any) {}
  stmt(sql: string, ...params: unknown[]): unknown {
    // ok: kisa-sql-built-from-values
    return this.d1.prepare(sql).bind(...params);
  }
}

export function d1Callers(sql: string): void {
  // ruleid: kisa-sql-built-from-values
  d1.prepare(sql);
  // ruleid: kisa-sql-built-from-values
  d1.prepare(`SELECT * FROM links WHERE id = '${name}'`);
  // ok: kisa-sql-built-from-values
  d1.prepare("SELECT * FROM links WHERE id = ?").bind(name);
}

export function guardFragments(where: string): unknown[] {
  return [
    // ok: kisa-sql-built-from-values
    { sql: "EXISTS (SELECT 1 FROM admins WHERE id = ?)", params: [name] },
    // ok: kisa-sql-built-from-values
    { sql: ACTOR_IS_OWNER, params: [name] },
    // ok: kisa-sql-built-from-values
    { sql: `EXISTS (SELECT 1 FROM links WHERE id = ?) AND ${ACTOR_IS_OWNER} AND ${g.sql}`, params: [name, ...g.params] },
    // ok: kisa-sql-built-from-values
    { sql: fragments.map((f) => f.sql).join(" AND "), params: fragments.flatMap((f) => f.params) },
    // ruleid: kisa-sql-built-from-values
    { sql: `EXISTS (SELECT 1 FROM links WHERE id = '${name}')`, params: [] },
    // ruleid: kisa-sql-built-from-values
    { sql: where, params: [] },
  ];
}

export async function analyticsEngine(query: string): Promise<void> {
  // ok: kisa-sql-built-from-values
  await env.STATS.query({ query: `SELECT ${dim} AS value, COUNT(*) AS visits ${from} GROUP BY value`, params });
  // ok: kisa-sql-built-from-values
  await env.STATS.query({ query: "SELECT 1", params });
  // ruleid: kisa-sql-built-from-values
  await env.STATS.query({ query: `SELECT COUNT(*) AS visits ${from} AND blob1 = '${name}'`, params });
  // ruleid: kisa-sql-built-from-values
  await env.STATS.query({ query, params });
  // ruleid: kisa-sql-built-from-values
  await env.STATS.query({ query: query, params });
}
