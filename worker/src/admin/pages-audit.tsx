// The audit log: a timeline of every change, newest first, a day at a time. Each entry says what
// happened, to what and by whom, with what changed one look away and everything recorded one
// click away. A deleted link can be restored from its entry.

import type { FC } from "hono/jsx";
import { Icon, type IconName } from "./icons";
import { NO_NAMES, Who, type Names } from "./pages-link";
import { ActButton, confirmWith, Empty, Card, PageHead, Time, Url, Vh, withQuery } from "./ui";

export interface AuditRow {
  id: number;
  at: number;
  actor: string;
  identity: string | null;
  action: string;
  target: string | null;
  detail: string | null;
}

const ACTIONS: Record<string, string> = {
  "admin.add": "Added an administrator",
  "admin.bootstrap": "First owner signed in",
  "admin.disable": "Disabled an administrator",
  "admin.enable": "Enabled an administrator",
  "admin.recover": "Recovered an owner",
  "admin.rename": "Renamed an administrator",
  "admin.role": "Changed a role",
  "app.analytics_off": "Stopped recording visits",
  "app.analytics_on": "Started recording visits",
  "app.create": "Created an app",
  "app.delete": "Deleted an app",
  "app.icon_remove": "Removed an app's icon",
  "app.icon_set": "Changed an app's icon",
  "app.rename": "Renamed an app",
  "app.suspend": "Suspended an app",
  "app.unsuspend": "Resumed an app",
  "identity.add": "Added an email",
  "identity.move": "Moved an email",
  "identity.remove": "Removed an email",
  "key.create": "Created a key",
  "key.revoke": "Revoked a key",
  "key.rotate": "Rotated a key",
  "key.update": "Changed a key's hosts",
  "link.create": "Created a link",
  "link.delete": "Deleted a link",
  "link.restore": "Restored a link",
  "link.update": "Changed a link",
  "links.rewrite": "Moved links to a new origin",
  "mobile.add": "Added a mobile app",
  "mobile.remove": "Removed a mobile app",
  "mobile.update": "Changed a mobile app",
};

/** The actions that take something away: their mark is madder, beside the words that say so. */
const TAKING = new Set(["admin.disable", "app.delete", "app.icon_remove", "app.suspend", "identity.remove", "key.revoke", "link.delete", "mobile.remove"]);

function markOf(action: string): IconName {
  if (action.startsWith("link")) return "link";
  if (action.startsWith("key.")) return "key";
  if (action.startsWith("app.") || action.startsWith("mobile.")) return "apps";
  if (action.startsWith("identity.")) return "mail";
  return "user";
}

function detailText(v: unknown): string {
  if (v === null || v === undefined) return "–";
  if (Array.isArray(v)) return v.map((x) => detailText(x)).join(", ");
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

type Fields = Record<string, unknown>;

function isFields(v: unknown): v is Fields {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseDetail(detail: string): Fields | null {
  try {
    const v: unknown = JSON.parse(detail);
    return isFields(v) ? v : null;
  } catch {
    return null;
  }
}

/** Readable names for the fields audit details record. Others are shown as they are stored. */
const FIELD_NAMES: Record<string, string> = {
  allowed_hosts: "Allowed hosts",
  android_origin: "Android origin",
  android_url: "Android destination",
  analytics: "Record visits",
  app_id: "App",
  email: "Email",
  emails: "Emails",
  expires_at: "Expires",
  fingerprints: "Fingerprints",
  from: "From",
  identifier: "Mobile app",
  ids: "Links",
  ios_origin: "iPhone origin",
  ios_url: "iPhone destination",
  keys: "Keys revoked",
  label: "Label",
  links: "Links deleted",
  mobile_apps: "Mobile apps removed",
  name: "Name",
  note: "Note",
  path: "Short link",
  patterns: "Slug patterns",
  platform: "Platform",
  prefix: "Prefix",
  replaces: "Replaces key",
  role: "Role",
  sealed: "Sealed",
  store_url: "Store page",
  to: "To",
  url: "Destination",
};

/** The order fields are listed in; any others follow in the order they were recorded. */
const FIELD_ORDER = ["name", "label", "path", "url", "ios_url", "android_url", "app_id", "expires_at", "note"];
const rank = (k: string): number => {
  const i = FIELD_ORDER.indexOf(k);
  return i === -1 ? FIELD_ORDER.length : i;
};

/** Fields left out of the summary because the entry already shows them; "All fields" still has them. */
function summarised(d: Fields, target: string | null): [string, unknown][] {
  const shown = Object.entries(d).filter(([k, v]) => {
    if (v === null || v === undefined || k === "kind" || k.endsWith("url_sha256")) return false;
    if (k === "id") return !(typeof v === "string" && v === target);
    if (k === "origin") return !("url" in d);
    if (k === "sealed") return v === true;
    return true;
  });
  return shown.sort(([a], [b]) => rank(a) - rank(b));
}

const FieldValue: FC<{ name: string; value: unknown }> = ({ name, value }) => {
  if (typeof value === "number" && name.endsWith("_at")) return <Time ms={value} />;
  if (typeof value === "boolean") return <span>{value ? "Yes" : "No"}</span>;
  if (value === null || value === undefined) return <span class="soft">–</span>;
  if ((name === "url" || name.endsWith("_url")) && typeof value === "string") return <Url url={value} />;
  if (name === "path" && typeof value === "string") return <span class="lit">/{value}</span>;
  return <span class="lit">{detailText(value)}</span>;
};

/**
 * The fields an update changed, for details recorded as { before, after } (links)
 * or as the new values beside { before } (keys). Null for any other detail.
 */
function changedFields(d: Fields): { name: string; before: unknown; after: unknown }[] | null {
  const before = d.before;
  if (!isFields(before)) return null;
  const after: Fields = isFields(d.after) ? d.after : Object.fromEntries(Object.entries(d).filter(([k]) => k !== "before"));
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return names.filter((n) => JSON.stringify(before[n]) !== JSON.stringify(after[n])).map((n) => ({ name: n, before: before[n], after: after[n] }));
}

const Changes: FC<{ changes: { name: string; before: unknown; after: unknown }[] }> = ({ changes }) =>
  changes.length === 0 ? (
    <span class="soft">No change to the recorded fields</span>
  ) : (
    <dl class="kv">
      {changes.map((c) => (
        <div key={c.name}>
          <dt>{FIELD_NAMES[c.name] ?? c.name}</dt>
          <dd>
            <span class="was">
              <FieldValue name={c.name} value={c.before} />
            </span>
            <span aria-hidden="true"> → </span>
            <Vh> changed to </Vh>
            <FieldValue name={c.name} value={c.after} />
          </dd>
        </div>
      ))}
    </dl>
  );

const Summary: FC<{ fields: [string, unknown][] }> = ({ fields }) =>
  fields.length === 0 ? null : (
    <dl class="kv">
      {fields.map(([k, v]) => (
        <div key={k}>
          <dt>{FIELD_NAMES[k] ?? k}</dt>
          <dd>
            <FieldValue name={k} value={v} />
          </dd>
        </div>
      ))}
    </dl>
  );

/** A short, readable account of the detail, with everything recorded one click away. */
const AuditDetail: FC<{ detail: string | null; target: string | null }> = ({ detail, target }) => {
  if (!detail) return null;
  const parsed = parseDetail(detail);
  if (!parsed) return <span class="lit">{detail}</span>;
  const changes = changedFields(parsed);
  return (
    <>
      {changes ? <Changes changes={changes} /> : <Summary fields={summarised(parsed, target)} />}
      <details class="raw">
        <summary>All fields</summary>
        <code class="lit">{JSON.stringify(parsed, null, 1)}</code>
      </details>
    </>
  );
};

/** The page an entry's target has, if any: apps and links that still exist. */
function targetHref(action: string, target: string): string | null {
  if (action.startsWith("app.") && action !== "app.delete") return `/apps/${target}`;
  if (action.startsWith("link.") && action !== "link.delete") return `/links/${target}`;
  return null;
}

const AuditTarget: FC<{ r: AuditRow }> = ({ r }) => {
  if (!r.target) return null;
  const href = targetHref(r.action, r.target);
  return href ? (
    <a href={href} class="lit target">
      {r.target}
    </a>
  ) : (
    <span class="lit target">{r.target}</span>
  );
};

const Entry: FC<{ r: AuditRow; restorable: boolean; names: Names }> = ({ r, restorable, names }) => (
  <li class="entry">
    <time class="entry-time" datetime={new Date(r.at).toISOString()}>
      {new Date(r.at).toISOString().slice(11, 16)}
      <Vh> UTC</Vh>
    </time>
    <span class={TAKING.has(r.action) ? "mark warn" : "mark"} aria-hidden="true">
      <Icon name={markOf(r.action)} />
    </span>
    <div class="entry-body">
      <p class="entry-what">
        <strong>{ACTIONS[r.action] ?? r.action}</strong> <AuditTarget r={r} />
      </p>
      <p class="entry-who">
        by{" "}
        <a href={withQuery("/audit", { actor: r.actor })} title={`Only ${r.actor}`}>
          <Who tag={r.actor} names={names} />
        </a>
        {r.identity && <span class="soft"> ({r.identity})</span>} <span class="lit soft">{r.action}</span>
      </p>
      <AuditDetail detail={r.detail} target={r.target} />
    </div>
    {restorable && (
      <div class="entry-act">
        <ActButton
          api={`/api/audit/${r.id}/restore`}
          class="small"
          done="Link restored."
          confirm={confirmWith("Restore this link?", `Link ${r.target ?? ""} redirects again straight away.`, "Restore link")}
        >
          <Icon name="restore" />
          Restore<Vh> link {r.target}</Vh>
        </ActButton>
      </div>
    )}
  </li>
);

const DAY_HEADING = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The entries a day at a time, in the order given (newest first). */
function byDay(rows: AuditRow[]): { day: string; rows: AuditRow[] }[] {
  const days: { day: string; rows: AuditRow[] }[] = [];
  for (const r of rows) {
    const day = new Date(r.at).toISOString().slice(0, 10);
    const last = days.at(-1);
    if (last?.day === day) last.rows.push(r);
    else days.push({ day, rows: [r] });
  }
  return days;
}

export const AuditPage: FC<{ rows: AuditRow[]; actor: string | null; before: number | null; restorable: Set<number>; names?: Names }> = ({
  rows,
  actor,
  restorable,
  names = NO_NAMES,
}) => {
  const last = rows.at(-1);
  return (
    <>
      <PageHead title="Audit log" meta={<span>Every change to apps, keys, links and administrators. Times are UTC.</span>} />
      <Card>
        <div class="card-head">
          <form class="search" method="get" action="/audit" role="search" aria-label="Filter the audit log">
            <label htmlFor="audit-actor" class="vh">
              Actor
            </label>
            <Icon name="user" />
            <input id="audit-actor" name="actor" value={actor ?? ""} class="lit" placeholder="admin:… or key:…" spellcheck={false} />
            <button type="submit" class="btn small">
              Filter
            </button>
          </form>
          {actor && (
            <p class="filtered">
              Entries by <span class="lit">{actor}</span>. <a href="/audit">Show all entries</a>
            </p>
          )}
        </div>
        {rows.length === 0 ? (
          <Empty icon="history" title={actor ? "No entries by this actor" : "No entries yet"}>
            <p>{actor ? "Try another actor, or show all entries." : "Changes appear here as soon as anyone makes one."}</p>
          </Empty>
        ) : (
          <div class="timeline">
            {byDay(rows).map((d) => (
              <section key={d.day} class="day" aria-labelledby={`day-${d.day}`}>
                <h2 id={`day-${d.day}`}>
                  <time datetime={d.day}>{DAY_HEADING.format(new Date(`${d.day}T00:00:00Z`))}</time>
                </h2>
                <ol>
                  {d.rows.map((r) => (
                    <Entry key={r.id} r={r} restorable={restorable.has(r.id)} names={names} />
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}
        {rows.length === 100 && last && (
          <p class="pager">
            <a class="btn small" href={withQuery("/audit", { before: String(last.id), actor })}>
              Older entries
              <Icon name="chevron" />
            </a>
          </p>
        )}
      </Card>
    </>
  );
};
