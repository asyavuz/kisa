// The mobile apps of an app, on its settings page: which iPhone and Android apps open its links,
// and for which slugs. See docs/decisions.md §2 ("Mobile apps").

import type { FC } from "hono/jsx";
import type { MobileAppRow } from "../core/mobile";
import type { AppRow } from "../core/types";
import type { Platform } from "../lib/mobile";
import { Icon } from "./icons";
import { ActButton, Card, Chip, confirmWith, Dialog, DialogForm, Field, Note, Opens, Url, Vh } from "./ui";

const PLATFORMS: Record<Platform, { name: string; identifier: string; hint: string }> = {
  ios: { name: "iPhone", identifier: "App identifier", hint: "The team ID and the bundle ID, such as ABCDE12345.com.example.app." },
  android: { name: "Android", identifier: "Package name", hint: "Such as com.example.app." },
};

const listOf = (json: string): string[] => JSON.parse(json) as string[];

const Chips: FC<{ items: string[] }> = ({ items }) => (
  <ul class="hosts">
    {items.map((item) => (
      <li key={item}>
        <Chip>
          <span class="lit">{item}</span>
        </Chip>
      </li>
    ))}
  </ul>
);

/** The fields of an entry, empty for a new one. */
const MobileFields: FC<{ id: string; prefix: string; platform: Platform; row?: MobileAppRow }> = ({ id, prefix, platform, row }) => {
  const p = PLATFORMS[platform];
  return (
    <>
      <Field id={`${id}-identifier`} label={p.identifier} hint={p.hint}>
        <input id={`${id}-identifier`} name="identifier" value={row?.identifier} required class="lit" autocomplete="off" spellcheck={false} autofocus aria-describedby={`${id}-identifier-hint`} />
      </Field>
      {platform === "android" && (
        <Field id={`${id}-fingerprints`} label="Certificate fingerprints, one per line" hint="SHA-256. If Google Play signs the app, copy it from the Play Console: the one of your own key won't match.">
          <textarea id={`${id}-fingerprints`} name="fingerprints" data-list required class="lit" spellcheck={false} aria-describedby={`${id}-fingerprints-hint`}>
            {row && listOf(row.fingerprints).join("\n")}
          </textarea>
        </Field>
      )}
      <Field
        id={`${id}-patterns`}
        label="Slug patterns, one per line"
        hint={`? stands for any one character: ????? opens every /${prefix}/ link whose slug has 5 characters. At most 25 characters, so that sealed links stay in the browser.`}
      >
        <textarea id={`${id}-patterns`} name="patterns" data-list required class="lit" spellcheck={false} aria-describedby={`${id}-patterns-hint`}>
          {row && listOf(row.patterns).join("\n")}
        </textarea>
      </Field>
      <Field
        id={`${id}-store`}
        label="Store page"
        hint="Optional. Where phones without the app go when a link matches, unless the link has a URL of its own for them. Leave it empty if your links also work in a browser."
      >
        <input id={`${id}-store`} name="store_url" value={row?.store_url ?? ""} class="lit" inputmode="url" autocomplete="off" spellcheck={false} data-nullable aria-describedby={`${id}-store-hint`} />
      </Field>
      {platform === "android" && (
        <Note>
          <p>Android 14 and earlier ignore these patterns. Limit the app's own manifest to /{prefix}/ and to the length of its slugs, or it opens sealed links too.</p>
        </Note>
      )}
    </>
  );
};

const AddDialog: FC<{ app: AppRow; platform: Platform }> = ({ app, platform }) => {
  const id = `add-${platform}`;
  return (
    <Dialog id={id} title={`Add ${platform === "ios" ? "an iPhone" : "an Android"} app`}>
      <DialogForm dialog={id} api={`/api/apps/${app.id}/mobile`} done="Mobile app added." submit="Add app">
        <input type="hidden" name="platform" value={platform} data-always />
        <MobileFields id={id} prefix={app.prefix} platform={platform} />
      </DialogForm>
    </Dialog>
  );
};

const MobileApp: FC<{ app: AppRow; row: MobileAppRow }> = ({ app, row }) => {
  const dialog = `edit-${row.id}`;
  const { name } = PLATFORMS[row.platform];
  return (
    <li>
      <h3>
        {name} <span class="lit soft">{row.identifier}</span>
      </h3>
      <dl class="facts compact">
        <div>
          <dt>Opens</dt>
          <dd>
            <Chips items={listOf(row.patterns).map((p) => `/${app.prefix}/${p}`)} />
          </dd>
        </div>
        {row.store_url !== null && (
          <div>
            <dt>Store page</dt>
            <dd>
              <Url url={row.store_url} />
            </dd>
          </div>
        )}
        {row.platform === "android" && (
          <div>
            <dt>Fingerprints</dt>
            <dd>
              {listOf(row.fingerprints).map((f) => (
                <div key={f} class="lit fingerprint">
                  {f}
                </div>
              ))}
            </dd>
          </div>
        )}
      </dl>
      <div class="actions">
        <Opens dialog={dialog} class="btn small">
          <Icon name="pencil" />
          Edit<Vh> {row.identifier}</Vh>
        </Opens>
        <ActButton
          api={`/api/apps/${app.id}/mobile/${row.id}`}
          method="DELETE"
          tone="danger"
          class="small"
          done="Mobile app removed."
          confirm={confirmWith("Remove this mobile app?", `${row.identifier} stops opening links of ${app.name}. Phones that have it may take days to notice.`, "Remove app")}
        >
          <Icon name="trash" />
          Remove<Vh> {row.identifier}</Vh>
        </ActButton>
      </div>
      <Dialog id={dialog} title={`Edit ${name} app`} lede="Phones that already have the app may take days to notice a change.">
        <DialogForm dialog={dialog} api={`/api/apps/${app.id}/mobile/${row.id}`} method="PATCH" done="Mobile app saved." submit="Save changes">
          <MobileFields id={dialog} prefix={app.prefix} platform={row.platform} row={row} />
        </DialogForm>
      </Dialog>
    </li>
  );
};

export const MobileAppsCard: FC<{ app: AppRow; rows: MobileAppRow[] }> = ({ app, rows }) => (
  <Card id="mobile" title="Mobile apps">
    <div class="card-body stack">
      <p>
        A phone that has one of these apps opens matching links in it, not in the browser. This works for chosen slugs under <span class="lit">/{app.prefix}/</span>, not for generated or root ones. Links opened
        this way aren't counted as visits, and expired or deleted ones open too.
      </p>
      {rows.length > 0 && (
        <ul class="mobile-apps">
          {rows.map((row) => (
            <MobileApp key={row.id} app={app} row={row} />
          ))}
        </ul>
      )}
      <div class="actions">
        <Opens dialog="add-ios">
          <Icon name="plus" />
          Add iPhone app
        </Opens>
        <Opens dialog="add-android">
          <Icon name="plus" />
          Add Android app
        </Opens>
      </div>
      <p class="hint">Anyone can read which apps are listed here: phones fetch the list from the short domain.</p>
    </div>
    <AddDialog app={app} platform="ios" />
    <AddDialog app={app} platform="android" />
  </Card>
);
