// One link: its address, where it goes, who made and changed it, its visits; editing and deleting
// it through dialogs.

import type { FC } from "hono/jsx";
import type { AppRow, AppWithIcon, LinkRow } from "../core/types";
import { linkView } from "../core/view";
import { StatsView, type VisitStats } from "./charts";
import { Icon } from "./icons";
import { ActButton, Card, Check, Chip, confirmWith, Copy, Dialog, DialogForm, Emblem, Empty, Field, Opens, PageHead, Short, Time, Url, when } from "./ui";

const KIND: Record<LinkRow["kind"], string> = { generated: "Generated slug", chosen: "Chosen slug", root: "Root slug" };

/** The names of actor tags, from the handler; a tag missing from it is shown as it is. */
export type Names = ReadonlyMap<string, string>;
export const NO_NAMES: Names = new Map();

/** Who an actor tag stands for: an administrator by name, a key by its label, else the tag itself. */
export const Who: FC<{ tag: string; names: Names }> = ({ tag, names }) => {
  const name = names.get(tag);
  if (name === undefined) return <span class="lit">{tag}</span>;
  return tag.startsWith("key:") ? <>the key “{name}”</> : <>{name}</>;
};

const ExpiryChip: FC<{ ms: number | null; now: number }> = ({ ms, now }) => {
  if (ms === null) return null;
  return ms > now ? (
    <Chip icon="clock">Expires {when(ms).slice(0, 10)}</Chip>
  ) : (
    <Chip icon="clock" tone="warn">
      Expired
    </Chip>
  );
};

const LinkFacts: FC<{ link: LinkRow; app: AppRow; names: Names }> = ({ link, app, names }) => (
  <dl class="facts">
    <div>
      <dt>App</dt>
      <dd>
        <a href={`/apps/${app.id}`}>{app.name}</a>
      </dd>
    </div>
    <div>
      <dt>Expires</dt>
      <dd>{link.expires_at === null ? <span class="soft">Never</span> : <Time ms={link.expires_at} />}</dd>
    </div>
    <div>
      <dt>Note</dt>
      <dd>{link.note ?? <span class="soft">–</span>}</dd>
    </div>
    <div>
      <dt>Link ID</dt>
      <dd class="lit">{link.id}</dd>
    </div>
    <div>
      <dt>Created</dt>
      <dd>
        <Time ms={link.created_at} /> by <Who tag={link.created_by} names={names} />
      </dd>
    </div>
    <div>
      <dt>Updated</dt>
      <dd>
        <Time ms={link.updated_at} /> by <Who tag={link.updated_by} names={names} />
      </dd>
    </div>
  </dl>
);

const DEVICES = [
  { key: "ios", name: "iPhone" },
  { key: "android", name: "Android" },
] as const;

/** Where a phone's visitors go. A sealed link's is never put in the page: the field starts empty, and a box clears it. */
const DeviceField: FC<{ link: LinkRow; device: (typeof DEVICES)[number] }> = ({ link, device }) => {
  const id = `link-${device.key}`;
  const url = link[`${device.key}_url`];
  const hidden = link.sealed === 1 && url !== null;
  return (
    <>
      <Field id={id} label={`${device.name} URL`} hint={hidden ? "Sealed: leave it empty to keep the current one." : `Optional. Where ${device.name} visitors go instead, such as an app store.`}>
        <input id={id} name={`${device.key}_url`} value={hidden ? "" : (url ?? "")} class="lit" inputmode="url" autocomplete="off" spellcheck={false} data-nullable={hidden ? undefined : true} aria-describedby={`${id}-hint`} />
      </Field>
      {hidden && (
        <Check id={`${id}-clear`} label={`Remove the current ${device.name} URL`}>
          <input type="checkbox" id={`${id}-clear`} name={`clear_${device.key}`} />
        </Check>
      )}
    </>
  );
};

const EditLinkDialog: FC<{ link: LinkRow }> = ({ link }) => {
  const sealed = link.sealed === 1;
  const current = link.expires_at === null ? "never" : when(link.expires_at);
  return (
    <Dialog id="edit-link" title="Edit link" lede="Only what you change is saved, so a change someone else made meanwhile stays.">
      <DialogForm dialog="edit-link" api={`/api/links/${link.id}`} method="PATCH" done="Changes saved." submit="Save changes">
        <Field id="link-url" label="Destination URL" hint={sealed ? "Sealed: leave it empty to keep the current one." : undefined}>
          <input id="link-url" name="url" value={sealed ? "" : link.url} required={!sealed} class="lit" inputmode="url" autocomplete="off" spellcheck={false} autofocus aria-describedby={sealed ? "link-url-hint" : undefined} />
        </Field>
        {DEVICES.map((d) => (
          <DeviceField key={d.key} link={link} device={d} />
        ))}
        <div class="expiry">
          <Check id="link-keep" label={`Keep the current expiry (${current})`}>
            <input type="checkbox" id="link-keep" name="keep_expiry" checked />
          </Check>
          <Field id="link-expires" label="New expiry" hint="Used only when “Keep the current expiry” is cleared. In your local time; leave it empty for never.">
            <input id="link-expires" type="datetime-local" name="expires_at" data-datetime aria-describedby="link-expires-hint" />
          </Field>
        </div>
        <Field id="link-note" label="Note" hint="Shown in this panel and to the app's keys through the API; never to visitors.">
          <input id="link-note" name="note" value={link.note ?? ""} maxlength={500} data-nullable autocomplete="off" aria-describedby="link-note-hint" />
        </Field>
      </DialogForm>
    </Dialog>
  );
};

export const LinkPage: FC<{ link: LinkRow; app: AppWithIcon; shortHost: string; stats: VisitStats | null; statsError: string | null; inApp: boolean; now?: number; names?: Names }> = ({
  link,
  app,
  shortHost,
  stats,
  statsError,
  inApp,
  now = Date.now(),
  names = NO_NAMES,
}) => {
  const sealed = link.sealed === 1;
  const v = linkView(link, shortHost);
  const label = sealed ? `sealed link ${link.id}` : `${shortHost}/${link.path}`;
  return (
    <>
      <PageHead
        crumbs={[
          { href: "/", label: "Apps" },
          { href: `/apps/${app.id}`, label: app.name },
        ]}
        lead={<Emblem app={app} large />}
        plainTitle
        title={
          sealed ? (
            <h1>Sealed link</h1>
          ) : (
            <h1 class="short-title">
              <Short host={shortHost} path={link.path} />
            </h1>
          )
        }
        meta={
          <>
            <Chip icon="link">{KIND[link.kind]}</Chip>
            {sealed && <Chip icon="lock">Sealed</Chip>}
            <ExpiryChip ms={link.expires_at} now={now} />
          </>
        }
        actions={
          <>
            {v.short_url !== null && <Copy text={v.short_url} label={`Copy ${v.short_url}`} />}
            <Opens dialog="edit-link">
              <Icon name="pencil" />
              Edit
            </Opens>
            <ActButton
              api={`/api/links/${link.id}`}
              method="DELETE"
              tone="danger"
              done="Link deleted."
              confirm={confirmWith(
                "Delete this link?",
                `${label} stops redirecting immediately. ${sealed ? "Sealed links can't be restored: the app has to create them again." : "You can restore it from the audit log."}`,
                "Delete link",
              )}
            >
              <Icon name="trash" />
              Delete
            </ActButton>
          </>
        }
      />
      <div class="link-grid">
        <div class="link-main">
          <Card id="destination" title="Destination">
            <div class="card-body destination">
              <Icon name="globe" />
              {v.url === null ? <span class="lit">{link.origin}/… (the rest is hidden: sealed)</span> : <Url url={v.url} />}
            </div>
            {DEVICES.map((d) => {
              const origin = link[`${d.key}_origin`];
              const url = v[`${d.key}_url`];
              return origin === null ? null : (
                <div key={d.key} class="card-body destination device">
                  <span class="soft">{d.name}</span>
                  {url === null ? <span class="lit">{origin}/… (hidden: sealed)</span> : <Url url={url} />}
                </div>
              );
            })}
          </Card>
          {app.analytics ? (
            <StatsView stats={stats} error={statsError} inApp={inApp} />
          ) : (
            <Card>
              <Empty icon="chart" title="Visits aren't recorded">
                <p>Visits aren't recorded for {app.name}. You can turn this on in the app's settings.</p>
                <a class="btn" href={`/apps/${app.id}/settings`}>
                  <Icon name="sliders" />
                  Settings of {app.name}
                </a>
              </Empty>
            </Card>
          )}
        </div>
        <Card id="details" title="Details" class="link-aside">
          <div class="card-body">
            <LinkFacts link={link} app={app} names={names} />
          </div>
        </Card>
      </div>
      <EditLinkDialog link={link} />
    </>
  );
};
