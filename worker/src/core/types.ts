export type LinkKind = "generated" | "chosen" | "root";

export interface AppRow {
  id: string;
  name: string;
  prefix: string;
  analytics: number;
  suspended_at: number | null;
  /** Set once the app is deleted. The row stays, so that nothing else gets its ID or prefix. */
  deleted_at: number | null;
  created_at: number;
  created_by: string;
}

/** An app as the panel shows it: with the tag of its own icon, or null if it has its emblem. */
export type AppWithIcon = AppRow & { icon: string | null };

export interface LinkRow {
  id: string;
  path: string;
  app_id: string;
  kind: LinkKind;
  sealed: number;
  url: string;
  origin: string;
  /** Where iPhone and Android visitors go instead, with the origin of each; null for the same as `url`. */
  ios_url: string | null;
  ios_origin: string | null;
  android_url: string | null;
  android_origin: string | null;
  expires_at: number | null;
  note: string | null;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: number;
  updated_at: number;
}

export type Actor =
  | { type: "key"; keyId: string; appId: string }
  | { type: "admin"; adminId: string; email: string };

export function actorTag(a: Actor): string {
  return a.type === "key" ? `key:${a.keyId}` : `admin:${a.adminId}`;
}

export function actorIdentity(a: Actor): string | null {
  return a.type === "admin" ? a.email : null;
}

/**
 * A piece of SQL and the values it binds. Its `sql` holds SQL only, never a
 * value: values go in `params`. The Semgrep rule kisa-sql-built-from-values
 * lets a fragment's `.sql`, and otherwise only SQL constants, into the text
 * of a statement.
 */
export interface Fragment {
  sql: string;
  params: unknown[];
}

/**
 * SQL that is true only while the actor may still write: the key unrevoked
 * and its app not suspended, or the administrator active.
 */
export function guard(a: Actor): Fragment {
  return a.type === "key"
    ? {
        sql: "EXISTS (SELECT 1 FROM api_keys k JOIN apps a ON a.id = k.app_id WHERE k.id = ? AND k.revoked_at IS NULL AND a.suspended_at IS NULL)",
        params: [a.keyId],
      }
    : // An administrator acts while active and still holding the email they signed in with.
      {
        sql: "EXISTS (SELECT 1 FROM admins ad JOIN admin_identities ai ON ai.admin_id = ad.id WHERE ad.id = ? AND ai.email = ? AND ad.disabled_at IS NULL)",
        params: [a.adminId, a.email],
      };
}

/** SQL that is true only while the app exists and isn't deleted: whatever adds something to an app requires it. */
export function appExists(appId: string): Fragment {
  return { sql: "EXISTS (SELECT 1 FROM apps WHERE id = ? AND deleted_at IS NULL)", params: [appId] };
}

/** All of the fragments. */
export function allOf(...fragments: Fragment[]): Fragment {
  return { sql: fragments.map((f) => f.sql).join(" AND "), params: fragments.flatMap((f) => f.params) };
}
