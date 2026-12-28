// The apps: all of them, each on a card with its emblem, and each app's pages (links, keys, visits,
// settings), each with its dialogs.

import type { Child, FC } from "hono/jsx";
import type { MobileAppRow } from "../core/mobile";
import type { AppRow, AppWithIcon, LinkRow } from "../core/types";
import { linkView } from "../core/view";
import { StatsView, type VisitStats } from "./charts";
import { Icon } from "./icons";
import { MobileAppsCard } from "./pages-mobile";
import {
  ActButton,
  Card,
  Check,
  Chip,
  confirmWith,
  Copy,
  Day,
  Dialog,
  DialogForm,
  Emblem,
  Empty,
  Field,
  Note,
  Opens,
  PageHead,
  Result,
  Short,
  Tabs,
  Time,
  Url,
  Vh,
  withQuery,
} from "./ui";

export type AppSummary = AppWithIcon & { links: number; keys: number };

// --- All the apps ------------------------------------------------------------

const AppCard: FC<{ a: AppSummary }> = ({ a }) => (
  <li class="app-card">
    <Emblem app={a} />
    <div class="app-card-text">
      <h2>
        <a href={`/apps/${a.id}`}>{a.name}</a>
      </h2>
      <p class="app-card-id">
        <span class="lit">{a.id}</span>
        <span class="lit soft">/{a.prefix}/</span>
      </p>
      <ul class="app-card-facts">
        <li>
          <Icon name="link" />
          {a.links.toLocaleString("en-GB")} {a.links === 1 ? "link" : "links"}
        </li>
        <li>
          <Icon name="key" />
          {a.keys} active {a.keys === 1 ? "key" : "keys"}
        </li>
        <li>
          <Icon name="chart" />
          {a.analytics ? "Visits recorded" : "Visits not recorded"}
        </li>
      </ul>
      {a.suspended_at && (
        <p class="app-card-state">
          <Chip icon="pause" tone="warn">
            Suspended
          </Chip>
        </p>
      )}
    </div>
  </li>
);

const NewAppDialog: FC = () => (
  <Dialog id="new-app" title="New app" lede="An app is one of your programs or sites that makes links. Give it a key afterwards.">
    <DialogForm dialog="new-app" api="/api/apps" done="App created." submit="Create app">
      <Field id="new-app-name" label="Name">
        <input id="new-app-name" name="name" required maxlength={80} autocomplete="off" autofocus />
      </Field>
      <Field id="new-app-id" label="App ID" hint="Lower-case letters, digits and hyphens. It can't be changed later.">
        <input id="new-app-id" name="id" required pattern="[a-z0-9][a-z0-9\-]{0,31}" class="lit" autocomplete="off" spellcheck={false} aria-describedby="new-app-id-hint" />
      </Field>
      <Field id="new-app-prefix" label="Prefix for chosen slugs" hint="1 to 4 lower-case letters or digits, as in /p/summer. It can't be changed, and it is never reused.">
        <input id="new-app-prefix" name="prefix" required pattern="[a-z0-9]{1,4}" class="lit narrow" autocomplete="off" spellcheck={false} aria-describedby="new-app-prefix-hint" />
      </Field>
      <Check id="new-app-analytics" label="Record visits" hint="Country, referrer, device and browser. No IP addresses.">
        <input type="checkbox" id="new-app-analytics" name="analytics" aria-describedby="new-app-analytics-hint" />
      </Check>
    </DialogForm>
  </Dialog>
);

export const AppsPage: FC<{ apps: AppSummary[]; bootstrapSet: boolean; ignoredSettings?: string[] }> = ({ apps, bootstrapSet, ignoredSettings = [] }) => (
  <>
    <PageHead
      title="Apps"
      actions={
        apps.length > 0 && (
          <Opens dialog="new-app" class="btn primary">
            <Icon name="plus" />
            New app
          </Opens>
        )
      }
    />
    {bootstrapSet && (
      <Note icon="alert" tone="warn">
        <p>
          ADMIN_EMAILS is still set. It was only needed for the first sign-in and is now ignored: set it to "" in the Worker's configuration (a deleted line keeps its old value). Manage administrators on the
          Administrators page.
        </p>
      </Note>
    )}
    {ignoredSettings.length > 0 && (
      <Note icon="alert" tone="warn">
        <p>
          {ignoredSettings.join(" and ")} {ignoredSettings.length === 1 ? "is" : "are"} ignored: each must be a whole http or https address, such as
          https://example.com/, that doesn't lead back to the short host. Correct it in the Worker's configuration.
        </p>
      </Note>
    )}
    {apps.length === 0 ? (
      <Empty icon="apps" title="No apps yet">
        <p>Create one, then give it a key so that it can make links.</p>
        <Opens dialog="new-app" class="btn primary">
          <Icon name="plus" />
          New app
        </Opens>
      </Empty>
    ) : (
      <ul class="apps-grid">
        {apps.map((a) => (
          <AppCard key={a.id} a={a} />
        ))}
      </ul>
    )}
    <NewAppDialog />
  </>
);

// --- One app: its head and tabs ----------------------------------------------

type AppTab = "links" | "keys" | "visits" | "settings";

const AppHead: FC<{ app: AppSummary; tab: AppTab; shortHost: string; actions?: Child }> = ({ app, tab, shortHost, actions }) => (
  <>
    <PageHead
      crumbs={[{ href: "/", label: "Apps" }]}
      lead={<Emblem app={app} large />}
      title={app.name}
      meta={
        <>
          <span class="lit">{app.id}</span>
          <span>
            Chosen slugs: <Short host={shortHost} path={`${app.prefix}/…`} />
          </span>
          {app.suspended_at && (
            <Chip icon="pause" tone="warn">
              Suspended
            </Chip>
          )}
        </>
      }
      actions={actions}
    />
    <Tabs
      label={`${app.name}: pages`}
      tabs={[
        { href: `/apps/${app.id}`, label: "Links", icon: "link", count: app.links, current: tab === "links" },
        { href: `/apps/${app.id}/keys`, label: "Keys", icon: "key", count: app.keys, current: tab === "keys" },
        { href: `/apps/${app.id}/stats`, label: "Visits", icon: "chart", current: tab === "visits" },
        { href: `/apps/${app.id}/settings`, label: "Settings", icon: "sliders", current: tab === "settings" },
      ]}
    />
  </>
);

// --- Links -------------------------------------------------------------------

const KIND: Record<LinkRow["kind"], string> = { generated: "Generated slug", chosen: "Chosen slug", root: "Root slug" };

const Expiry: FC<{ ms: number | null; now: number }> = ({ ms, now }) => {
  if (ms === null) return <span class="soft">Never</span>;
  if (ms > now) return <Time ms={ms} />;
  return (
    <>
      <Chip icon="clock" tone="warn">
        Expired
      </Chip>{" "}
      <Time ms={ms} />
    </>
  );
};

// Tables become lists of labelled rows on narrow screens. The explicit roles keep
// their table semantics when CSS changes how they are displayed.
const ROW = { role: "row" } as const;
const GROUP = { role: "rowgroup" } as const;
const HEAD = { role: "columnheader", scope: "col" } as const;
const cell = (label: string) => ({ role: "cell", "data-label": label }) as const;

const LinkListItem: FC<{ row: LinkRow; shortHost: string; now: number }> = ({ row, shortHost, now }) => {
  const v = linkView(row, shortHost);
  return (
    <tr {...ROW}>
      <td class="lead" {...cell("Short link")}>
        <span class="short-cell">
          {v.url === null ? (
            <a class="sealed-link" href={`/links/${row.id}`}>
              <Icon name="lock" />
              Sealed link <span class="lit">{row.id}</span>
            </a>
          ) : (
            <a class="short-link" href={`/links/${row.id}`}>
              <span class="short">
                <span class="vh">{shortHost}</span>
                <span class="path">/{row.path}</span>
              </span>
            </a>
          )}
          {v.short_url !== null && <Copy text={v.short_url} label={`Copy ${v.short_url}`} quiet />}
        </span>
        <span class="sub">{KIND[row.kind]}</span>
      </td>
      <td {...cell("Destination")}>
        <Url class="lit dest" url={v.url ?? `${row.origin}/…`} />
        {v.url === null && <span class="sub">The rest is hidden: sealed</span>}
      </td>
      <td {...cell("Note")}>{row.note ?? <span class="soft">–</span>}</td>
      <td {...cell("Expires")}>
        <Expiry ms={row.expires_at} now={now} />
      </td>
      <td class="nowrap" {...cell("Created")}>
        <Day ms={row.created_at} />
      </td>
    </tr>
  );
};

const LinkTable: FC<{ links: LinkRow[]; shortHost: string; now: number }> = ({ links, shortHost, now }) => (
  <div class="table-wrap">
    <table class="rows links" role="table">
      <thead {...GROUP}>
        <tr {...ROW}>
          <th {...HEAD}>Short link</th>
          <th {...HEAD}>Destination</th>
          <th {...HEAD}>Note</th>
          <th {...HEAD}>Expires</th>
          <th {...HEAD}>Created</th>
        </tr>
      </thead>
      <tbody {...GROUP}>
        {links.map((row) => (
          <LinkListItem key={row.id} row={row} shortHost={shortHost} now={now} />
        ))}
      </tbody>
    </table>
  </div>
);

const NewLinkDialog: FC<{ app: AppRow; shortHost: string }> = ({ app, shortHost }) => (
  <Dialog id="new-link" title="New link" lede={`A link of ${app.name}, as if the app had made it.`}>
    <DialogForm dialog="new-link" api={`/api/apps/${app.id}/links`} done="Link created." submit="Create link">
      <Field id="new-link-url" label="Destination URL">
        <input id="new-link-url" name="url" required class="lit" inputmode="url" autocomplete="off" spellcheck={false} autofocus />
      </Field>
      <Field id="new-link-ios" label="iPhone URL" hint="Optional. Where iPhone visitors go instead, such as an app store.">
        <input id="new-link-ios" name="ios_url" class="lit" inputmode="url" autocomplete="off" spellcheck={false} aria-describedby="new-link-ios-hint" />
      </Field>
      <Field id="new-link-android" label="Android URL" hint="Optional. Where Android visitors go instead, such as an app store.">
        <input id="new-link-android" name="android_url" class="lit" inputmode="url" autocomplete="off" spellcheck={false} aria-describedby="new-link-android-hint" />
      </Field>
      <Field id="new-link-slug" label="Slug" hint={`Optional. Letters, digits and hyphens; leave it empty for a generated one. A chosen slug goes under /${app.prefix}/.`}>
        <input id="new-link-slug" name="slug" pattern="[A-Za-z0-9\-]{1,64}" class="lit" autocomplete="off" spellcheck={false} aria-describedby="new-link-slug-hint" />
      </Field>
      <Check id="new-link-root" label="Put it at the root" hint={`${shortHost}/slug instead of ${shortHost}/${app.prefix}/slug. Needs a slug.`}>
        <input type="checkbox" id="new-link-root" name="root" aria-describedby="new-link-root-hint" />
      </Check>
      <Field id="new-link-expires" label="Expires" hint="Optional. In your local time.">
        <input id="new-link-expires" type="datetime-local" name="expires_at" data-datetime aria-describedby="new-link-expires-hint" />
      </Field>
      <Field id="new-link-note" label="Note" hint="Optional. Shown in this panel and to the app's keys through the API; never to visitors.">
        <input id="new-link-note" name="note" maxlength={500} autocomplete="off" aria-describedby="new-link-note-hint" />
      </Field>
      <Check id="new-link-sealed" label="Sealed" hint="The slug and URL are shown once, when you create the link, and never again. Needs a random slug of 26 or more characters.">
        <input type="checkbox" id="new-link-sealed" name="sealed" aria-describedby="new-link-sealed-hint" />
      </Check>
    </DialogForm>
  </Dialog>
);

const LinkFilters: FC<{ app: AppRow; origin: string | null }> = ({ app, origin }) => (
  <div class="filters">
    <form class="search" method="get" action={`/apps/${app.id}/find`} role="search" aria-label="Find a link">
      <label htmlFor="find-q" class="vh">
        Slug or link ID
      </label>
      <Icon name="search" />
      <input id="find-q" name="q" class="lit" spellcheck={false} placeholder="Find a slug or link ID" />
      <button type="submit" class="btn small">
        Find
      </button>
    </form>
    <form class="search" method="get" action={`/apps/${app.id}`} role="search" aria-label="Filter links by origin">
      <label htmlFor="filter-origin" class="vh">
        Origin
      </label>
      <Icon name="globe" />
      <input id="filter-origin" name="origin" value={origin ?? ""} placeholder="Only links to https://…" class="lit" spellcheck={false} />
      <button type="submit" class="btn small">
        Filter
      </button>
    </form>
  </div>
);

const LinkList: FC<{ app: AppRow; links: LinkRow[]; origin: string | null; listError: string | null; shortHost: string; now: number }> = ({
  app,
  links,
  origin,
  listError,
  shortHost,
  now,
}) => {
  if (listError) {
    return (
      <div class="card-body">
        <Note icon="alert" tone="warn" alert>
          <p>
            {listError} <a href={`/apps/${app.id}`}>Show all links</a>
          </p>
        </Note>
      </div>
    );
  }
  if (links.length > 0) return <LinkTable links={links} shortHost={shortHost} now={now} />;
  if (origin) {
    return (
      <div class="card-body">
        <p class="soft">No links to this origin.</p>
      </div>
    );
  }
  return (
    <Empty icon="link" title="No links yet">
      <p>Create one here, or through the API with one of this app's keys.</p>
      <Opens dialog="new-link" class="btn primary">
        <Icon name="plus" />
        New link
      </Opens>
    </Empty>
  );
};

export const AppLinksPage: FC<{
  app: AppSummary;
  links: LinkRow[];
  nextCursor: string | null;
  origin: string | null;
  /** Why the links can't be listed: an origin filter or a page that isn't valid. */
  listError?: string | null;
  shortHost: string;
  now?: number;
}> = ({ app, links, nextCursor, origin, listError = null, shortHost, now = Date.now() }) => (
  <>
    <AppHead
      app={app}
      tab="links"
      shortHost={shortHost}
      actions={
        <Opens dialog="new-link" class="btn primary">
          <Icon name="plus" />
          New link
        </Opens>
      }
    />
    <Card>
      <div class="card-head">
        <LinkFilters app={app} origin={origin} />
      </div>
      {origin && !listError && (
        <p class="filtered">
          <Icon name="globe" />
          <span>
            Links to <span class="lit">{origin}</span>.
          </span>{" "}
          <a href={`/apps/${app.id}`}>Show all links</a>
        </p>
      )}
      <LinkList app={app} links={links} origin={origin} listError={listError} shortHost={shortHost} now={now} />
      {nextCursor && (
        <p class="pager">
          <a class="btn small" href={withQuery(`/apps/${app.id}`, { cursor: nextCursor, origin })}>
            Older links
            <Icon name="chevron" />
          </a>
        </p>
      )}
    </Card>
    <NewLinkDialog app={app} shortHost={shortHost} />
  </>
);

// --- Keys --------------------------------------------------------------------

export interface KeyListRow {
  id: string;
  label: string | null;
  allowed_hosts: string;
  created_at: number;
  created_by: string;
  creator: string | null;
  revoked_at: number | null;
  last_used_at: number | null;
}

function hostsOf(k: KeyListRow): string[] {
  return JSON.parse(k.allowed_hosts) as string[];
}

/** How a confirmation names a key: its label and ID. */
export function keyName(k: { id: string; label: string | null }): string {
  return k.label ? `key “${k.label}” (${k.id})` : `key ${k.id}`;
}

export function revokeConfirm(k: { id: string; label: string | null }): Record<string, string> {
  return confirmWith(`Revoke this key?`, `Anything using the ${keyName(k)} stops working immediately. This can't be undone.`, "Revoke key");
}

function rotateConfirm(k: { id: string; label: string | null }): Record<string, string> {
  return confirmWith(
    "Rotate this key?",
    `The ${keyName(k)} is revoked immediately, and you get a new one with the same label and hosts. Anything using the old key fails until you give it the new one. This can't be undone.`,
    "Rotate key",
  );
}

const HostList: FC<{ hosts: string[] }> = ({ hosts }) => (
  <ul class="hosts">
    {hosts.map((h) => (
      <li key={h}>
        <Chip>
          <span class="lit">{h}</span>
        </Chip>
      </li>
    ))}
  </ul>
);

/** A key as the subject of a sentence: its label when it has one, else its ID. */
function theKey(k: { id: string; label: string | null }): string {
  return k.label ? `the key “${k.label}”` : `the key ${k.id}`;
}

const EditHostsDialog: FC<{ k: KeyListRow; hosts: string[] }> = ({ k, hosts }) => (
  <Dialog id={`hosts-${k.id}`} title="Allowed hosts" lede={`Links made with ${theKey(k)} can only point to these hosts.`}>
    <DialogForm dialog={`hosts-${k.id}`} api={`/api/keys/${k.id}`} method="PATCH" done="Allowed hosts saved." submit="Save hosts">
      <Field id={`hosts-${k.id}-list`} label="Hosts, one per line" hint="example.com, *.example.com, http://host or host:8443. A wildcard lets in every site under the name: keep it to names you control, not a platform where anyone can have a site.">
        <textarea id={`hosts-${k.id}-list`} name="allowed_hosts" data-list class="lit" spellcheck={false} autofocus aria-describedby={`hosts-${k.id}-list-hint`}>
          {hosts.join("\n")}
        </textarea>
      </Field>
    </DialogForm>
  </Dialog>
);

const KeyCard: FC<{ k: KeyListRow }> = ({ k }) => {
  const hosts = hostsOf(k);
  return (
    <li class="card key">
      <div class="key-head">
        <span class="mark" aria-hidden="true">
          <Icon name="key" />
        </span>
        <div class="key-name">
          <h2>{k.label ?? <span class="soft">No label</span>}</h2>
          <span class="lit soft">{k.id}</span>
        </div>
      </div>
      <dl class="facts">
        <div>
          <dt>Allowed hosts</dt>
          <dd>
            <HostList hosts={hosts} />
          </dd>
        </div>
        <div>
          <dt>Last used</dt>
          <dd>
            <Time ms={k.last_used_at} none="Never" />
          </dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>
            <Time ms={k.created_at} /> <span class="soft">by {k.creator ?? k.created_by}</span>
          </dd>
        </div>
      </dl>
      <div class="key-actions">
        <Opens dialog={`hosts-${k.id}`} class="btn small">
          <Icon name="pencil" />
          Edit hosts<Vh> of key {k.id}</Vh>
        </Opens>
        <ActButton api={`/api/keys/${k.id}/rotate`} confirm={rotateConfirm(k)} class="small">
          <Icon name="rotate" />
          Rotate<Vh> key {k.id}</Vh>
        </ActButton>
        <ActButton api={`/api/keys/${k.id}/revoke`} tone="danger" confirm={revokeConfirm(k)} done="Key revoked." class="small">
          <Icon name="trash" />
          Revoke<Vh> key {k.id}</Vh>
        </ActButton>
      </div>
      <EditHostsDialog k={k} hosts={hosts} />
    </li>
  );
};

const RevokedKeys: FC<{ keys: KeyListRow[] }> = ({ keys }) => (
  <details class="more card">
    <summary>
      <Icon name="chevron" />
      Revoked keys ({keys.length})
    </summary>
    <div class="table-wrap">
      <table class="rows" role="table">
        <thead {...GROUP}>
          <tr {...ROW}>
            <th {...HEAD}>Key</th>
            <th {...HEAD}>Allowed hosts</th>
            <th {...HEAD}>Last used</th>
            <th {...HEAD}>Revoked</th>
          </tr>
        </thead>
        <tbody {...GROUP}>
          {keys.map((k) => (
            <tr key={k.id} {...ROW}>
              <td class="lead" {...cell("Key")}>
                <span class="strong">{k.label ?? <span class="soft">No label</span>}</span>
                <span class="sub lit">{k.id}</span>
              </td>
              <td {...cell("Allowed hosts")}>
                <span class="lit">{hostsOf(k).join(", ")}</span>
              </td>
              <td {...cell("Last used")}>
                <Time ms={k.last_used_at} none="Never" />
              </td>
              <td {...cell("Revoked")}>
                <Time ms={k.revoked_at} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </details>
);

const NewKeyDialog: FC<{ appId: string }> = ({ appId }) => (
  <Dialog id="new-key" title="New key" lede="The key is shown once, when you create it. Store it where the app reads its settings.">
    <DialogForm dialog="new-key" api={`/api/apps/${appId}/keys`} submit="Create key">
      <Field id="new-key-label" label="Label" hint="Optional. Where the key is used, such as “Home server”.">
        <input id="new-key-label" name="label" maxlength={80} autocomplete="off" autofocus aria-describedby="new-key-label-hint" />
      </Field>
      <Field id="new-key-hosts" label="Allowed destination hosts" hint="One per line: example.com, *.example.com, http://host or host:8443. Links made with this key can only point to these hosts. A wildcard lets in every site under the name: keep it to names you control, not a platform where anyone can have a site.">
        <textarea id="new-key-hosts" name="allowed_hosts" data-list required class="lit" spellcheck={false} aria-describedby="new-key-hosts-hint"></textarea>
      </Field>
    </DialogForm>
  </Dialog>
);

/** Where the app sends its requests: the other half, beside a key, of what it needs to use the API. */
const ApiAddress: FC<{ origin: string }> = ({ origin }) => (
  <Card id="api-address" title="API base URL">
    <div class="card-body stack">
      <dl class="facts addresses">
        <div>
          <dt>With a client</dt>
          <dd class="short-cell">
            <code class="lit">{origin}</code>
            <Copy text={origin} label={`Copy ${origin}`} quiet />
          </dd>
        </div>
        <div>
          <dt>Direct calls</dt>
          <dd class="short-cell">
            <code class="lit">{origin}/v1</code>
            <Copy text={`${origin}/v1`} label={`Copy ${origin}/v1`} quiet />
          </dd>
        </div>
      </dl>
      <p class="hint">
        The TypeScript and Python clients add <code>/v1</code> themselves.
      </p>
    </div>
  </Card>
);

export const AppKeysPage: FC<{ app: AppSummary; keys: KeyListRow[]; shortHost: string; apiOrigin: string }> = ({ app, keys, shortHost, apiOrigin }) => {
  const active = keys.filter((k) => k.revoked_at === null);
  const revoked = keys.filter((k) => k.revoked_at !== null);
  return (
    <>
      <AppHead
        app={app}
        tab="keys"
        shortHost={shortHost}
        actions={
          <Opens dialog="new-key" class="btn primary">
            <Icon name="plus" />
            New key
          </Opens>
        }
      />
      <ApiAddress origin={apiOrigin} />
      {active.length === 0 ? (
        <Card>
          <Empty icon="key" title="No active keys">
            <p>The app needs a key to create links through the API.</p>
            <Opens dialog="new-key" class="btn primary">
              <Icon name="plus" />
              New key
            </Opens>
          </Empty>
        </Card>
      ) : (
        <ul class="keys">
          {active.map((k) => (
            <KeyCard key={k.id} k={k} />
          ))}
        </ul>
      )}
      <Note>
        <p>Rotating replaces a key at once: the old one stops working. To change keys without a break, create a new key, deploy it, check that the old one is no longer used, then revoke it.</p>
      </Note>
      {revoked.length > 0 && <RevokedKeys keys={revoked} />}
      <NewKeyDialog appId={app.id} />
    </>
  );
};

// --- Visits ------------------------------------------------------------------

export const AppStatsPage: FC<{ app: AppSummary; stats: VisitStats | null; error: string | null; inApp: boolean; shortHost: string }> = ({ app, stats, error, inApp, shortHost }) => (
  <>
    <AppHead app={app} tab="visits" shortHost={shortHost} />
    {app.analytics ? (
      <StatsView stats={stats} error={error} inApp={inApp} />
    ) : (
      <Card>
        <Empty icon="chart" title="Visits aren't recorded">
          <p>Turn on “Record visits” in the app's settings to see where its links are opened from.</p>
          <a class="btn" href={`/apps/${app.id}/settings`}>
            <Icon name="sliders" />
            Settings
          </a>
        </Empty>
      </Card>
    )}
  </>
);

// --- Settings ----------------------------------------------------------------

const IconCard: FC<{ app: AppWithIcon }> = ({ app }) => (
  <Card id="icon" title="Icon">
    <div class="card-body stack">
      <form class="stack" method="post" data-api={`/api/apps/${app.id}/icon`} data-method="PUT" data-done="Icon saved.">
        <Field id="app-icon" label={app.icon ? "Choose another picture" : "Choose a picture"} hint="PNG, JPEG or WebP. The middle square is used. Only administrators see it, in this panel.">
          <input type="file" id="app-icon" name="icon" accept="image/png,image/jpeg,image/webp" required aria-describedby="app-icon-hint" />
        </Field>
        <div class="actions">
          <button type="submit" class="btn primary">
            Save icon
          </button>
          <Result />
        </div>
      </form>
      {app.icon && (
        <ActButton api={`/api/apps/${app.id}/icon`} method="DELETE" done="Icon removed.">
          Use the drawn emblem instead
        </ActButton>
      )}
    </div>
  </Card>
);

const SuspendCard: FC<{ app: AppRow }> = ({ app }) => {
  const suspended = app.suspended_at !== null;
  return (
    <Card id="suspend" title={suspended ? "This app is suspended" : "Suspend this app"} class="danger-zone">
      <div class="card-body">
        <p>
          {suspended
            ? "Its keys don't work. Its links keep redirecting. Resume it to let its keys work again."
            : "Its keys stop working until you resume it. Its links keep redirecting. Use it when a key may be in the wrong hands."}
        </p>
        <ActButton
          api={`/api/apps/${app.id}`}
          method="PATCH"
          tone={suspended ? undefined : "danger"}
          done={suspended ? "App resumed." : "App suspended."}
          confirm={suspended ? undefined : confirmWith(`Suspend ${app.name}?`, "Its keys stop working until you resume it. Its links keep redirecting.", "Suspend app")}
          fields={<input type="hidden" name="suspended" value={suspended ? "false" : "true"} data-json data-always />}
        >
          <Icon name={suspended ? "play" : "pause"} />
          {suspended ? "Resume app" : "Suspend app"}
        </ActButton>
      </div>
    </Card>
  );
};

/** Deleting can't be undone, so it asks for the app's ID before it asks for a yes. */
const DeleteCard: FC<{ app: AppSummary }> = ({ app }) => (
  <Card id="delete" title="Delete this app" class="danger-zone">
    <form
      class="stack card-body"
      method="post"
      data-api={`/api/apps/${app.id}`}
      data-method="DELETE"
      data-done="App deleted."
      {...confirmWith(`Delete ${app.name}?`, "Its links stop working and its keys are revoked, straight away. This can't be undone.", "Delete app")}
    >
      <p>
        Its links ({app.links}) stop working, its keys are revoked, and its mobile apps and icon are removed. This can't be undone. To stop only its keys, suspend it instead.
      </p>
      <Field id="delete-app-id" label={`Type ${app.id} to confirm`} hint="The app's ID and prefix can't be used again.">
        <input id="delete-app-id" required pattern={app.id} title={`The app's ID: ${app.id}`} class="lit" autocomplete="off" autocapitalize="none" spellcheck={false} aria-describedby="delete-app-id-hint" />
      </Field>
      <div class="actions">
        <button type="submit" class="btn danger">
          <Icon name="trash" />
          Delete app
        </button>
        <Result />
      </div>
    </form>
  </Card>
);

export const AppSettingsPage: FC<{ app: AppSummary; mobile: MobileAppRow[]; shortHost: string }> = ({ app, mobile, shortHost }) => (
  <>
    <AppHead app={app} tab="settings" shortHost={shortHost} />
    <div class="settings">
      <Card id="details" title="Details">
        <form class="stack card-body" data-api={`/api/apps/${app.id}`} data-method="PATCH" data-done="Settings saved.">
          <Field id="app-name" label="Name">
            <input id="app-name" name="name" value={app.name} required maxlength={80} autocomplete="off" />
          </Field>
          <Check id="app-analytics" label="Record visits" hint="Country, referrer, device and browser. No IP addresses.">
            <input type="checkbox" id="app-analytics" name="analytics" checked={app.analytics === 1} aria-describedby="app-analytics-hint" />
          </Check>
          <dl class="facts compact">
            <div>
              <dt>App ID</dt>
              <dd class="lit">{app.id}</dd>
            </div>
            <div>
              <dt>Prefix</dt>
              <dd class="lit">/{app.prefix}/</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>
                <Time ms={app.created_at} />
              </dd>
            </div>
          </dl>
          <p class="hint">The ID and the prefix can't be changed.</p>
          <div class="actions">
            <button type="submit" class="btn primary">
              Save settings
            </button>
            <Result />
          </div>
        </form>
      </Card>
      <IconCard app={app} />
      <MobileAppsCard app={app} rows={mobile} />
      <SuspendCard app={app} />
      <DeleteCard app={app} />
    </div>
  </>
);
