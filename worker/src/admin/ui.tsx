// The panel's building blocks: times, URLs, fields, chips, each app's emblem of short arcs, dialogs
// and page heads. Hono JSX escapes everything; nothing here uses raw HTML, and URLs are shown as text,
// never as links (docs/decisions.md §8).

import type { Child, FC, PropsWithChildren } from "hono/jsx";
import { withoutControls } from "../lib/text";
import { Icon, type IconName } from "./icons";

export function when(ms: number | null): string {
  return ms === null ? "–" : `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** A path with a query string of the given values; empty and null values are left out. */
export function withQuery(path: string, values: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value) q.set(name, value);
  const query = q.toString();
  return query ? `${path}?${query}` : path;
}

/** Where the script writes the outcome of a form: an error, if it fails. */
export const Result: FC = () => <span class="result" role="status" aria-live="polite"></span>;

/** Text for screen readers only, such as the object a repeated button acts on. */
export const Vh: FC<PropsWithChildren> = ({ children }) => <span class="vh">{children}</span>;

/** A UTC time that may wrap between the date and the time of day, never inside either. */
export const Time: FC<{ ms: number | null; none?: string }> = ({ ms, none = "–" }) => {
  if (ms === null) return <span class="soft">{none}</span>;
  const [date, ...rest] = when(ms).split(" ");
  return (
    <time datetime={new Date(ms).toISOString()}>
      <span class="nowrap">{date}</span> <span class="nowrap">{rest.join(" ")}</span>
    </time>
  );
};

/** Only the day, for lists where the time of day is noise; the page for the item has the full time. */
export const Day: FC<{ ms: number }> = ({ ms }) => <time datetime={new Date(ms).toISOString()}>{when(ms).slice(0, 10)}</time>;

/** A short link as people read it: the host quiet, the path they chose strong. */
export const Short: FC<{ host: string; path: string }> = ({ host, path }) => (
  <span class="short">
    <span class="host">{host}/</span>
    <span class="path">{path}</span>
  </span>
);

/**
 * The most pieces a URL is drawn in. The rest of a long path stays one piece, so that a URL made
 * of slashes (up to 2,048 of them) can't make a page of links heavy to render.
 */
const MAX_URL_PIECES = 16;

/** A URL in pieces that end at a path slash, each with its offset: the scheme and host stay together. */
function urlSegments(url: string): { at: number; text: string }[] {
  const head = /^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i.exec(url)?.[0] ?? "";
  const out = head ? [{ at: 0, text: head }] : [];
  let at = head.length;
  for (const text of url.slice(at).split(/(?<=\/)/)) {
    if (!text) continue;
    if (out.length === MAX_URL_PIECES - 1) {
      out.push({ at, text: url.slice(at) });
      break;
    }
    out.push({ at, text });
    at += text.length;
  }
  return out;
}

/** A URL that wraps after a path slash rather than in the middle of a word; the host reads first. */
export const Url: FC<{ url: string; class?: string }> = ({ url, class: cls = "lit" }) => (
  <span class={`${cls} url`}>
    {urlSegments(url).map((seg) => (
      <span key={seg.at} class={seg.at === 0 ? "url-host" : undefined}>
        {seg.text}
        <wbr />
      </span>
    ))}
  </span>
);

/** A label, its control and an optional hint that the control points to. */
export const Field: FC<PropsWithChildren<{ id: string; label: string; hint?: Child }>> = ({ id, label, hint, children }) => (
  <div class="field">
    <label htmlFor={id}>{label}</label>
    {children}
    {hint ? (
      <p class="hint" id={`${id}-hint`}>
        {hint}
      </p>
    ) : null}
  </div>
);

/** A checkbox with its label and an optional hint. */
export const Check: FC<PropsWithChildren<{ id: string; label: string; hint?: Child }>> = ({ id, label, hint, children }) => (
  <div class="check">
    {children}
    <label htmlFor={id}>{label}</label>
    {hint ? (
      <p class="hint" id={`${id}-hint`}>
        {hint}
      </p>
    ) : null}
  </div>
);

/** A word with an optional icon. Warnings are wine, and always say what they mean in words. */
export const Chip: FC<PropsWithChildren<{ icon?: IconName; tone?: "warn" | "ok" | "on" }>> = ({ icon, tone, children }) => (
  <span class={tone ? `chip ${tone}` : "chip"}>
    {icon && <Icon name={icon} />}
    {children}
  </span>
);

/** A callout: a notice that needs reading, with its icon. */
export const Note: FC<PropsWithChildren<{ icon?: IconName; tone?: "warn"; alert?: boolean }>> = ({ icon = "info", tone, alert, children }) => (
  <div class={tone ? `note ${tone}` : "note"} role={alert ? "alert" : undefined}>
    <Icon name={icon} />
    <div>{children}</div>
  </div>
);

/** Numbers in [0, 1) seeded by a name (FNV-1a, then mulberry32), so that each app and person keeps
 * the same arcs on every page. */
export function seeded(name: string): () => number {
  let h = 0x811c9dc5;
  for (const ch of name) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x01000193);
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w[0]?.toLocaleUpperCase("en-GB") ?? "")
    .join("");
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

export interface EmblemArc {
  x1: number;
  x2: number;
  ry: number;
  below: boolean;
  hot: boolean;
}

/** The line of an emblem, in its 56-unit square: long arcs rise above it, short ones may dip under. */
const LINE = 34;

/** An app's arcs: three or four points on a line, each joined to the next, above it or under it,
 * and a long arc over them; one arc is vermilion. */
export function emblemArcs(id: string): { xs: number[]; arcs: EmblemArc[] } {
  const next = seeded(id);
  const n = 3 + Math.floor(next() * 2);
  const xs = Array.from({ length: n }, (_, i) => r1(9 + (i * 38) / (n - 1) + (i > 0 && i < n - 1 ? (next() - 0.5) * 6 : 0)));
  const arcs: EmblemArc[] = xs.slice(0, -1).map((x1, i) => {
    const x2 = xs[i + 1] ?? x1;
    const below = next() < 0.4;
    return { x1, x2, ry: r1(Math.min(((x2 - x1) / 2) * (0.85 + next() * 0.3), below ? 12 : 20)), below, hot: false };
  });
  const from = next() < 0.6 ? 0 : 1;
  const x1 = xs[from] ?? 0;
  const x2 = xs.at(-1) ?? 0;
  if (x2 - x1 > 20) arcs.push({ x1, x2, ry: r1(Math.min(((x2 - x1) / 2) * (1 + next() * 0.25), 26)), below: false, hot: false });
  const hot = arcs[Math.floor(next() * arcs.length)];
  if (hot) hot.hot = true;
  return { xs, arcs };
}

function arcPath(a: EmblemArc): string {
  return `M${a.x1} ${LINE}A${r1((a.x2 - a.x1) / 2)} ${a.ry} 0 0 ${a.below ? 0 : 1} ${a.x2} ${LINE}`;
}

/** An app's icon if it has one, otherwise its emblem: its own short arcs on ink, the same on every page. */
export const Emblem: FC<{ app: { id: string; icon: string | null }; large?: boolean }> = ({ app: { id, icon }, large }) => {
  if (icon) {
    // Beside the app's name on every page, so the picture itself has nothing to add for a screen reader.
    return (
      <span class={large ? "emblem own large" : "emblem own"} aria-hidden="true">
        <img src={`/apps/${id}/icon/${icon}`} alt="" width={72} height={72} />
      </span>
    );
  }
  const { xs, arcs } = emblemArcs(id);
  const hot = arcs.find((a) => a.hot);
  const isHot = (x: number) => hot !== undefined && (x === hot.x1 || x === hot.x2);
  return (
    <span class={large ? "emblem large" : "emblem"} aria-hidden="true">
      <svg viewBox="0 0 56 56" focusable="false">
        <path class="base" d={`M4 ${LINE + 0.5}H52`} />
        {arcs
          .filter((a) => !a.hot)
          .map((a) => (
            <path key={`${a.x1}-${a.x2}`} class="arc" d={arcPath(a)} />
          ))}
        {hot && <path class="arc hot" d={arcPath(hot)} />}
        {xs.map((x) => (
          <circle key={x} class={isHot(x) ? "hot" : undefined} cx={x} cy={LINE} r={isHot(x) ? 3.25 : 2.5} />
        ))}
      </svg>
    </span>
  );
};

/** A person's roundel: their initials in a ring, with their own short arc of vermilion on it. */
export const Avatar: FC<{ id: string; name: string }> = ({ id, name }) => {
  const next = seeded(id);
  const from = next() * 2 * Math.PI;
  const to = from + ((70 + next() * 60) * Math.PI) / 180;
  const at = (a: number) => `${r1(22 + 20.5 * Math.cos(a))} ${r1(22 + 20.5 * Math.sin(a))}`;
  return (
    <span class="avatar" aria-hidden="true">
      <svg viewBox="0 0 44 44" focusable="false">
        <circle class="ring" cx="22" cy="22" r="20.5" />
        <path class="ring-arc" d={`M${at(from)}A20.5 20.5 0 0 1 ${at(to)}`} />
      </svg>
      <span>{initials(name)}</span>
    </span>
  );
};

export const Crumbs: FC<{ trail: { href: string; label: string }[] }> = ({ trail }) => (
  <nav class="crumbs" aria-label="Breadcrumb">
    <ol>
      {trail.map((t) => (
        <li key={t.href}>
          <a href={t.href}>{t.label}</a>
        </li>
      ))}
    </ol>
  </nav>
);

/** The head of a page: where it is, its title, and what can be done here. */
export const PageHead: FC<{ title: Child; crumbs?: { href: string; label: string }[]; lead?: Child; meta?: Child; actions?: Child; plainTitle?: boolean }> = ({
  title,
  crumbs,
  lead,
  meta,
  actions,
  plainTitle,
}) => (
  <header class="page-head">
    {crumbs && <Crumbs trail={crumbs} />}
    <div class="title-row">
      <div class="title">
        {lead}
        <div class="title-text">
          {plainTitle ? title : <h1>{title}</h1>}
          {meta && <div class="meta">{meta}</div>}
        </div>
      </div>
      {actions && <div class="head-actions">{actions}</div>}
    </div>
  </header>
);

export interface Tab {
  href: string;
  label: string;
  icon: IconName;
  count?: number;
  current: boolean;
}

/** Pages of one thing, side by side: each is its own address, so the back button works. */
export const Tabs: FC<{ label: string; tabs: Tab[] }> = ({ label, tabs }) => (
  <nav class="tabs" aria-label={label}>
    {tabs.map((t) => (
      <a key={t.href} href={t.href} aria-current={t.current ? "page" : undefined}>
        <Icon name={t.icon} />
        <span>{t.label}</span>
        {t.count !== undefined && <span class="count">{t.count.toLocaleString("en-GB")}</span>}
      </a>
    ))}
  </nav>
);

/** A sheet of the page with an optional head. */
export const Card: FC<PropsWithChildren<{ id?: string; title?: string; actions?: Child; class?: string }>> = ({ id, title, actions, class: cls, children }) => (
  <section class={cls ? `card ${cls}` : "card"} aria-labelledby={title && id ? id : undefined}>
    {(title || actions) && (
      <div class="card-head">
        {title && <h2 id={id}>{title}</h2>}
        {actions}
      </div>
    )}
    {children}
  </section>
);

/** Nothing here yet: two points not yet joined, what is missing, and what to do about it. */
export const Empty: FC<PropsWithChildren<{ icon: IconName; title: string }>> = ({ icon, title, children }) => (
  <div class="empty">
    <span class="empty-mark" aria-hidden="true">
      <svg viewBox="0 0 128 88" focusable="false">
        <path class="base" d="M0 78.5H128" />
        <path class="arc" d="M12 78A52 58 0 0 1 116 78" />
        <circle cx="12" cy="78" r="4" />
        <circle cx="116" cy="78" r="4" />
      </svg>
      <span class="empty-icon">
        <Icon name={icon} />
      </span>
    </span>
    <h2>{title}</h2>
    {children}
  </div>
);

/** A button that opens a dialog (Invoker Commands; app.js stands in where they are missing). */
export const Opens: FC<PropsWithChildren<{ dialog: string; class?: string; label?: string }>> = ({ dialog, class: cls = "btn", label, children }) => (
  <button type="button" class={cls} commandfor={dialog} command="show-modal" aria-label={label}>
    {children}
  </button>
);

/** A modal dialog with a title and a close button. */
export const Dialog: FC<PropsWithChildren<{ id: string; title: string; lede?: Child }>> = ({ id, title, lede, children }) => (
  <dialog id={id} class="dlg" aria-labelledby={`${id}-title`}>
    <div class="dlg-head">
      <h1 id={`${id}-title`}>{title}</h1>
      <button type="button" class="btn quiet icon" commandfor={id} command="close" aria-label="Close">
        <Icon name="close" />
      </button>
    </div>
    {lede && <p class="dlg-lede">{lede}</p>}
    {children}
  </dialog>
);

/** A dialog's form: its fields, then the error, Cancel and the action. */
export const DialogForm: FC<
  PropsWithChildren<{ dialog: string; api: string; method?: string; done?: string; submit: string; tone?: "danger"; confirm?: Record<string, string> }>
> = ({ dialog, api, method, done, submit, tone, confirm, children }) => (
  // method="post": should the script not run, a native submit must not put the fields (a sealed
  // slug, say) in the URL. The server refuses such a post, as it isn't JSON.
  <form class="dlg-form" method="post" data-api={api} data-method={method} data-done={done} {...confirm}>
    <div class="dlg-body stack">{children}</div>
    <div class="dlg-foot">
      <Result />
      <button type="button" class="btn" commandfor={dialog} command="close">
        Cancel
      </button>
      <button type="submit" class={tone === "danger" ? "btn danger solid" : "btn primary"}>
        {submit}
      </button>
    </div>
  </form>
);

/** The attributes that make a form ask before it acts, in the confirmation dialog. */
export function confirmWith(title: string, text: string, action: string): Record<string, string> {
  // Without control or direction characters, which a name in the sentence could carry: the words must read as the button acts.
  return { "data-confirm-title": withoutControls(title), "data-confirm": withoutControls(text), "data-confirm-action": action };
}

/** A button that acts at once through the API, after asking when `confirm` is given. `class` is the button's, such as small. */
export const ActButton: FC<
  PropsWithChildren<{ api: string; method?: string; done?: string; tone?: "danger" | "quiet"; confirm?: Record<string, string>; class?: string; fields?: Child }>
> = ({ api, method, done, tone, confirm, class: cls, fields, children }) => (
  <form class="act" method="post" data-api={api} data-method={method} data-done={done} {...confirm}>
    {fields}
    <button type="submit" class={["btn", tone, cls].filter(Boolean).join(" ")}>
      {children}
    </button>
    <Result />
  </form>
);

/** A button that copies a text to the clipboard; the script shows it only where that works. */
export const Copy: FC<{ text: string; label: string; quiet?: boolean }> = ({ text, label, quiet }) => (
  <button type="button" class={quiet ? "btn quiet icon copy" : "btn copy"} data-copy={text} aria-label={quiet ? label : undefined}>
    <Icon name="copy" />
    {!quiet && <span>Copy</span>}
  </button>
);
