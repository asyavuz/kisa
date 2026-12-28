// The admin panel's stylesheet and script, and the files they use (the arc field and the fonts, in
// generated/assets.ts). All are bundled into the Worker and served only on ADMIN_HOST after the
// Access check (no Workers Static Assets). Each has a name that changes with its content, so that
// the browser keeps it for a year.

import { FIELD, FILES, FONTS } from "./generated/assets";

const fontFaces = FONTS.map(
  (f) => `@font-face { font-family: "${f.family}"; font-style: normal; font-weight: ${f.weight}; font-display: swap; src: url(/assets/${f.file}) format("woff2"); unicode-range: ${f.range}; }`,
).join("\n");

export const CSS = `${fontFaces}

/* Kısa's palette: warm white and ink, with vermilion to act and mark. Taking away is wine, never
   the vermilion, and always says so in words beside its icon. The menu is ink in both schemes. */
:root {
  color-scheme: light dark;
  --page: #faf8f4;
  --surface: #ffffff;
  --sunk: #f2eee7;
  --field: #ffffff;
  --line: #e4dfd5;
  --line-strong: #c9c2b5;
  --edge: #8a8478;
  --hover: #f4f0e9;
  --ink: #191b21;
  --soft: #5b606b;
  --accent: #c43a12;
  --accent-hover: #a62f0c;
  --accent-tint: #fcebe3;
  --on-accent: #ffffff;
  --danger: #9c1c3a;
  --danger-tint: #fbecef;
  --on-danger: #ffffff;
  --ok: #2e7d4f;
  --shadow: 25 27 33;

  /* The ink of the menu, the emblems and the arc field, and the bright vermilion drawn on it. */
  --night: #16181d;
  --night-ink: #ece8e1;
  --night-soft: #a3a7b0;
  --night-line: rgb(236 232 225 / .12);
  --night-hover: rgb(236 232 225 / .07);
  --spark: #ff6b3d;
  --arcs: url(/assets/${FIELD.file});

  /* The map: land with no visits, then five steps of vermilion, fewest to most. */
  --m0: #e9e4db;
  --m1: #f8d5c4;
  --m2: #f0a584;
  --m3: #e0754c;
  --m4: #c4471c;
  --m5: #8c2a0a;

  --display: "Bricolage Grotesque", ui-sans-serif, system-ui, sans-serif;
  --body: "Instrument Sans", ui-sans-serif, system-ui, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --side: 17rem;
  --radius: 8px;
  --radius-card: 12px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #121317;
    --surface: #1a1c21;
    --sunk: #222429;
    --field: #15171b;
    --line: #2e3138;
    --line-strong: #474b54;
    --edge: #6f7480;
    --hover: #25282e;
    --ink: #ece8e1;
    --soft: #a6abb5;
    --accent: #ff7a50;
    --accent-hover: #ff9670;
    --accent-tint: #3a2219;
    --on-accent: #16181d;
    --danger: #ff8aa1;
    --danger-tint: #3a1f27;
    --on-danger: #16181d;
    --ok: #7fd19b;
    --shadow: 0 0 0;
    --night: #0d0e11;
    --m0: #2a2d33;
    --m1: #4d2618;
    --m2: #7f3517;
    --m3: #bf4a1d;
    --m4: #ef6d3d;
    --m5: #ffab88;
  }
}

*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--page);
  color: var(--ink);
  font-family: var(--body);
  font-size: 1rem;
  line-height: 1.55;
  font-variant-numeric: lining-nums;
  font-synthesis: none;
  /* While a font loads, its fallback is drawn at the same x-height: .51 for Instrument Sans,
     .525 for Bricolage Grotesque and .55 for JetBrains Mono, each from its OS/2 table. */
  font-size-adjust: .51;
  overflow-wrap: break-word;
  accent-color: var(--accent);
}
h1, h2, h3 { margin: 0; color: var(--ink); text-wrap: balance; }
h1, h2 { font-family: var(--display); font-weight: 700; font-size-adjust: .525; letter-spacing: -.015em; }
h1 { font-size: 2.125rem; line-height: 1.1; }
h2 { font-size: 1.3125rem; line-height: 1.2; }
h3 { font-size: 1rem; font-weight: 600; line-height: 1.3; }
p { margin: 0 0 .75rem; max-width: 72ch; text-wrap: pretty; }
a { color: var(--accent); text-decoration-thickness: 1px; text-underline-offset: .18em; }
a:hover { color: var(--accent-hover); text-decoration-thickness: 2px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
::selection { background: var(--accent); color: var(--on-accent); }
strong, b { font-weight: 600; }

.ico { flex: none; width: 1.25em; height: 1.25em; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; vertical-align: -.25em; }
.vh { position: absolute !important; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.skip { position: absolute; inset-inline-start: .5rem; top: -4rem; z-index: 40; padding: .5rem .75rem; border: 1px solid var(--edge); border-radius: var(--radius); background: var(--surface); color: var(--ink); }
.skip:focus { top: .5rem; }
.soft { color: var(--soft); }
.strong { font-weight: 600; color: var(--ink); }
.nowrap { white-space: nowrap; }
.lit, .short, code { font-family: var(--mono); font-size-adjust: .55; font-variant-ligatures: none; }
.lit { font-size: .925em; overflow-wrap: anywhere; }
.sub { display: block; margin-top: .125rem; color: var(--soft); font-size: .875rem; }

/* The frame: the ink menu beside the page, or above it on a narrow screen. Its band bears the
   wordmark over a field of short arcs: points along a line, joined as a short link joins two. */
.shell { display: grid; grid-template-columns: var(--side) minmax(0, 1fr); min-height: 100dvh; }
.side { position: sticky; top: 0; align-self: start; display: flex; flex-direction: column; height: 100dvh; overflow-y: auto; background: var(--night); color: var(--night-ink); scrollbar-color: var(--night-soft) var(--night); }
.brand { flex: none; display: flex; align-items: flex-start; height: 10.5rem; padding: 1.5rem 1.5rem 0; background: var(--arcs) -200px -80px / ${FIELD.width}px ${FIELD.height}px no-repeat var(--night); border-block-end: 1px solid var(--night-line); }
.wordmark { display: inline-flex; align-items: center; gap: .625rem; padding: .25rem .5rem .25rem .25rem; margin: -.25rem 0 0 -.25rem; border-radius: var(--radius); background: var(--night); color: var(--night-ink); font-family: var(--display); font-size: 1.875rem; font-size-adjust: .525; font-weight: 700; line-height: 1; letter-spacing: -.03em; text-decoration: none; }
a.wordmark:hover { color: var(--night-ink); }
a.wordmark:focus-visible { outline-color: var(--spark); }
.wordmark > svg { width: 2.25rem; height: 1.5rem; }
.wordmark .mark-arc { fill: none; stroke: var(--spark); stroke-width: 3; stroke-linecap: round; }
.wordmark circle { fill: var(--night-ink); }
.nav { display: grid; gap: .25rem; padding: 1.25rem .75rem; }
.nav a { display: flex; align-items: center; gap: .75rem; min-height: 2.75rem; padding: .5rem .875rem; border-radius: var(--radius); color: var(--night-soft); text-decoration: none; }
.nav a:hover { background: var(--night-hover); color: var(--night-ink); }
.nav a:focus-visible { outline-color: var(--spark); }
.nav a[aria-current="page"] { background: var(--night-hover); color: var(--night-ink); font-weight: 600; box-shadow: inset 3px 0 0 var(--spark); }
.nav a[aria-current="page"] .ico { color: var(--spark); }
.who { margin-top: auto; display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: .625rem .75rem; padding: 1rem 1.25rem 1.25rem; border-block-start: 1px solid var(--night-line); font-size: .9375rem; }
.who-text { display: grid; min-width: 0; line-height: 1.35; }
.who-name { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .5rem; font-weight: 600; }
.who-email { color: var(--night-soft); font-size: .875rem; overflow-wrap: anywhere; }
.side .chip { border-color: var(--night-line); background: transparent; color: var(--night-soft); }
.signout { grid-column: 1 / -1; display: inline-flex; align-items: center; gap: .5rem; width: max-content; padding-block: .25rem; color: var(--night-ink); }
.signout:hover { color: var(--spark); }
.signout:focus-visible { outline-color: var(--spark); }
.version { grid-column: 1 / -1; margin: 0; color: var(--night-soft); font-size: .8125rem; }
.main { width: 100%; max-width: 84rem; min-width: 0; padding: 2.5rem clamp(1.25rem, 4vw, 3.5rem) 5rem; }

.lone .brand { height: 8rem; padding: 1.5rem clamp(1.25rem, 4vw, 3.5rem) 0; background-position: 0 -110px; }
.lone .main { max-width: 44rem; margin: 0 auto; }
.message { padding: 2rem 2.25rem; border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--surface); }
.message h1 { margin-bottom: .75rem; font-size: 1.75rem; }
.message p:last-child { margin-bottom: 0; }

/* Page heads and tabs */
.page-head { margin-bottom: 1.75rem; }
.crumbs ol { display: flex; flex-wrap: wrap; gap: .375rem; margin: 0 0 .875rem; padding: 0; list-style: none; font-size: .9375rem; }
.crumbs li::after { content: "/"; content: "/" / ""; margin-inline-start: .375rem; color: var(--soft); }
.crumbs a { color: var(--soft); }
.crumbs a:hover { color: var(--accent); }
.title-row { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 1rem 2rem; }
.title { display: flex; align-items: center; gap: 1.25rem; min-width: 0; }
.title-text { display: grid; gap: .5rem; min-width: 0; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: .375rem 1.25rem; color: var(--soft); font-size: .9375rem; }
.head-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .625rem; }
.short-title { font-family: var(--mono); font-size: 1.625rem; font-size-adjust: .55; font-weight: 400; letter-spacing: -.02em; overflow-wrap: anywhere; }
.short-title .path { font-weight: 600; }
.tabs { display: flex; gap: .25rem; margin: 0 0 1.75rem; overflow-x: auto; border-block-end: 1px solid var(--line); scrollbar-width: none; }
.tabs a { flex: none; display: inline-flex; align-items: center; gap: .5rem; margin-block-end: -1px; padding: .75rem 1rem; border-block-end: 2px solid transparent; color: var(--soft); text-decoration: none; }
.tabs a:hover { color: var(--ink); border-block-end-color: var(--line-strong); }
.tabs a[aria-current="page"] { border-block-end-color: var(--accent); color: var(--ink); font-weight: 600; }
.tabs a[aria-current="page"] .ico { color: var(--accent); }
.count { padding: 0 .5rem; border-radius: 999px; background: var(--sunk); color: var(--soft); font-size: .8125rem; font-weight: 600; line-height: 1.6; font-variant-numeric: tabular-nums lining-nums; }

/* Cards, notes and chips */
.card { margin: 0 0 1.5rem; overflow: clip; border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--surface); }
.card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem 1.5rem; padding: 1rem 1.5rem; border-block-end: 1px solid var(--line); }
.card-head h2 { font-size: 1.1875rem; }
.card-body { padding: 1.25rem 1.5rem; }
.card-body > :last-child { margin-bottom: 0; }
.note { display: flex; align-items: flex-start; gap: .75rem; margin: 0 0 1.5rem; padding: .875rem 1.125rem; border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--surface); }
.note > .ico { margin-top: .15rem; color: var(--accent); }
.note p { margin: 0; }
.note.warn { border-color: color-mix(in oklab, var(--danger) 40%, var(--line)); background: var(--danger-tint); }
.note.warn > .ico { color: var(--danger); }
.card-body .note { margin: 0; }
.chip { display: inline-flex; align-items: center; gap: .3rem; padding: .0625rem .625rem; border: 1px solid var(--line); border-radius: 999px; background: var(--page); color: var(--soft); font-size: .8125rem; font-weight: 600; line-height: 1.5; white-space: nowrap; vertical-align: middle; }
.chip .ico { width: 1.05em; height: 1.05em; }
.chip.warn { border-color: color-mix(in oklab, var(--danger) 45%, var(--line)); color: var(--danger); }
.chip.on { border-color: color-mix(in oklab, var(--accent) 45%, var(--line)); color: var(--accent); }
.chip.ok .ico { color: var(--ok); }

/* Emblems, roundels and the empty mark: each app's own short arcs, drawn from its ID */
.emblem { flex: none; display: block; width: 3.5rem; height: 3.5rem; border-radius: 10px; background: var(--night); box-shadow: inset 0 0 0 1px var(--night-line); }
.emblem.large { width: 4.5rem; height: 4.5rem; border-radius: 14px; }
.emblem > svg { display: block; width: 100%; height: 100%; }
.emblem.own { background: #fff; overflow: hidden; }
.emblem > img { display: block; width: 100%; height: 100%; }
.emblem .base { stroke: var(--night-ink); stroke-opacity: .18; }
.emblem .arc { fill: none; stroke: var(--night-ink); stroke-opacity: .62; stroke-width: 2; stroke-linecap: round; }
.emblem .arc.hot { stroke: var(--spark); stroke-opacity: 1; stroke-width: 3; }
.emblem circle { fill: var(--night-ink); }
.emblem circle.hot { fill: var(--spark); }
.avatar { position: relative; flex: none; display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border-radius: 50%; background: var(--sunk); color: var(--ink); font-size: .875rem; font-weight: 600; line-height: 1; }
.avatar > svg { position: absolute; inset: 0; width: 100%; height: 100%; fill: none; stroke-linecap: round; }
.avatar .ring { stroke: var(--line-strong); stroke-width: 1.5; }
.avatar .ring-arc { stroke: var(--accent); stroke-width: 2.5; }
.side .avatar { background: var(--night-hover); color: var(--night-ink); }
.side .avatar .ring { stroke: var(--night-line); }
.side .avatar .ring-arc { stroke: var(--spark); }
.empty-mark { position: relative; display: block; width: 8rem; height: 5.5rem; }
.empty-mark > svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.empty-mark .base { stroke: var(--line-strong); stroke-width: 1.5; }
.empty-mark .arc { fill: none; stroke: var(--accent); stroke-width: 2.5; stroke-linecap: round; stroke-dasharray: 5 6; }
.empty-mark circle { fill: var(--ink); }
.empty-icon { position: absolute; inset-inline-start: 50%; top: 1.875rem; display: grid; place-items: center; width: 3.25rem; height: 3.25rem; margin-inline-start: -1.625rem; border-radius: 50%; background: var(--accent-tint); color: var(--accent); }
.empty-icon .ico { width: 1.5rem; height: 1.5rem; }
.empty { display: grid; justify-items: center; gap: .75rem; padding: 3rem 1.5rem; text-align: center; }
.empty h2 { margin-top: .25rem; font-size: 1.375rem; }
.empty p { max-width: 42ch; margin: 0; color: var(--soft); }
.empty .btn { margin-top: .5rem; }

/* Buttons */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: .5rem; min-height: 2.75rem; padding: .5rem 1.125rem; border: 1px solid var(--line-strong); border-radius: var(--radius); background: var(--surface); color: var(--ink); font-family: inherit; font-size: .9375rem; font-weight: 600; line-height: 1.2; text-decoration: none; white-space: nowrap; cursor: pointer; transition: background-color .12s, border-color .12s; }
.btn:hover { border-color: var(--edge); background: var(--hover); color: var(--ink); text-decoration: none; }
.btn .ico { width: 1.15em; height: 1.15em; }
.btn.primary { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.btn.primary:hover { border-color: var(--accent-hover); background: var(--accent-hover); color: var(--on-accent); }
.btn.danger { border-color: color-mix(in oklab, var(--danger) 55%, var(--line)); background: var(--surface); color: var(--danger); }
.btn.danger:hover { border-color: var(--danger); background: var(--danger-tint); color: var(--danger); }
.btn.danger.solid { border-color: var(--danger); background: var(--danger); color: var(--on-danger); }
.btn.danger.solid:hover { background: color-mix(in oklab, var(--danger) 85%, var(--ink)); color: var(--on-danger); }
.btn.quiet { border-color: transparent; background: transparent; color: var(--soft); }
.btn.quiet:hover { background: var(--hover); color: var(--ink); }
.btn.small { min-height: 2.25rem; padding: .3rem .75rem; font-size: .875rem; }
.btn.icon { width: 2.5rem; min-height: 2.5rem; padding: 0; }
.btn.icon.copy { width: 2rem; min-height: 2rem; }
html:not(.can-copy) .copy { display: none; }
button:disabled { opacity: .55; cursor: progress; }
@media (pointer: coarse) {
  .btn, .btn.small { min-height: 2.75rem; }
  .btn.icon, .btn.icon.copy { width: 2.75rem; min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) { .btn { transition: none; } }
form.act { display: inline-flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin: 0; }

/* Fields */
.stack { display: grid; gap: 1.125rem; }
.field { display: grid; gap: .375rem; }
.field > label { font-size: .9375rem; font-weight: 600; }
input, select, textarea { width: 100%; min-width: 0; min-height: 2.75rem; padding: .5rem .75rem; border: 1px solid var(--edge); border-radius: var(--radius); background: var(--field); color: var(--ink); font: inherit; font-size: 1rem; }
textarea { min-height: 6.5rem; resize: vertical; line-height: 1.45; }
input::placeholder, textarea::placeholder { color: var(--soft); opacity: 1; }
/* What people type in a code field is set in the mono; the hint of what to type is not. */
.lit::placeholder { font-family: var(--body); }
input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-color: var(--accent); }
input:user-invalid, textarea:user-invalid { border-color: var(--danger); }
input[type="checkbox"] { width: 1.25rem; height: 1.25rem; min-height: 0; margin: .15rem 0 0; padding: 0; accent-color: var(--accent); cursor: pointer; }
.narrow { max-width: 8rem; }
.hint { margin: 0; color: var(--soft); font-size: .9375rem; }
.check { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: .125rem .75rem; }
.check > label { font-size: .9375rem; font-weight: 600; cursor: pointer; }
.check > .hint { grid-column: 2; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
.expiry { display: grid; gap: .875rem; padding: 1rem; border: 1px solid var(--line); border-radius: var(--radius); background: var(--page); }
.result { font-size: .9375rem; }
.result.error { color: var(--danger); font-weight: 600; }
.filters { flex: 1; display: flex; flex-wrap: wrap; gap: .75rem 1rem; }
form.search { position: relative; flex: 1 1 17rem; display: flex; align-items: center; gap: .5rem; max-width: 28rem; }
form.search > .ico { position: absolute; inset-inline-start: .75rem; color: var(--soft); pointer-events: none; }
form.search input { min-height: 2.5rem; padding-inline-start: 2.5rem; }
.filtered { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; max-width: none; margin: 0; padding: .75rem 1.5rem; border-block-end: 1px solid var(--line); background: var(--page); color: var(--soft); font-size: .9375rem; }
.pager { margin: 0; padding: 1rem 1.5rem; border-block-start: 1px solid var(--line); }

/* Dialogs: a vermilion rule (wine, when it asks before taking away), the title, the fields and a
   foot that stays in view. The dialog that shows a key once opens on the arc field. */
dialog.dlg { width: min(38rem, calc(100vw - 2rem)); max-height: calc(100dvh - 2rem); padding: 0; overflow-y: auto; border: 1px solid var(--line); border-block-start: 3px solid var(--accent); border-radius: var(--radius-card); background: var(--surface); color: var(--ink); box-shadow: 0 30px 80px -20px rgb(var(--shadow) / .5); }
dialog.dlg.confirm { border-block-start-color: var(--danger); }
dialog.dlg.secret { width: min(42rem, calc(100vw - 2rem)); border-block-start-width: 1px; }
dialog.dlg:modal { overscroll-behavior: contain; }
dialog.dlg::backdrop { overflow: hidden; overscroll-behavior: contain; background: rgb(22 24 29 / 0); }
dialog.dlg { opacity: 0; transition-property: opacity, transform, display, overlay; transition-duration: .2s; transition-timing-function: ease-out; transition-behavior: allow-discrete; }
dialog.dlg[open] { opacity: 1; }
@starting-style { dialog.dlg[open] { opacity: 0; } }
dialog.dlg::backdrop { transition-property: background-color, display, overlay; transition-duration: .2s; transition-behavior: allow-discrete; }
dialog.dlg[open]::backdrop { background: rgb(22 24 29 / .55); }
@starting-style { dialog.dlg[open]::backdrop { background: rgb(22 24 29 / 0); } }
@media (prefers-reduced-motion: no-preference) {
  dialog.dlg { transform: translateY(.75rem); }
  dialog.dlg[open] { transform: none; }
  @starting-style { dialog.dlg[open] { transform: translateY(.75rem); } }
}
@media (prefers-reduced-motion: reduce) { dialog.dlg, dialog.dlg::backdrop { transition-duration: .01s; } }
.dlg-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1.25rem 1.25rem 0 1.5rem; }
.dlg-head h1 { flex: 1; font-size: 1.5rem; }
.dlg-lede { margin: .5rem 1.5rem 0; color: var(--soft); }
.dlg-body { padding: 1.25rem 1.5rem 1.5rem; }
.dlg-foot { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: .75rem; padding: 1rem 1.5rem; border-block-start: 1px solid var(--line); background: var(--surface); }
.dlg-foot .result { flex: 1 1 0; min-width: 0; }
.dlg-foot .result:not(:empty) { flex-basis: 100%; }
.dlg-mark { flex: none; display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border-radius: 50%; background: var(--danger-tint); color: var(--danger); }
.confirm .dlg-head { justify-content: flex-start; padding-inline-end: 1.5rem; }
.confirm .dlg-lede { margin-bottom: 1.5rem; color: var(--ink); }
/* The key sits on the line of the arcs as one of its points: the line is 5.25rem down the band. */
.dlg-art { display: grid; place-items: end center; height: 7.5rem; padding-bottom: .5rem; background: var(--arcs) -470px calc(5.25rem - ${FIELD.line}px) / ${FIELD.width}px ${FIELD.height}px no-repeat var(--night); }
.dlg-art-icon { display: grid; place-items: center; width: 3.5rem; height: 3.5rem; border-radius: 50%; background: var(--night); color: var(--spark); box-shadow: inset 0 0 0 2px var(--spark), 0 0 0 6px var(--night); }
.dlg-art-icon .ico { width: 1.625rem; height: 1.625rem; }
.secret-value { display: block; padding: .875rem 1rem; border: 1px dashed var(--edge); border-radius: var(--radius); background: var(--page); font-size: .9375rem; overflow-wrap: anywhere; user-select: all; }
@media (max-width: 40rem) {
  dialog.dlg { width: 100%; max-width: 100%; max-height: 92dvh; margin: auto 0 0; border-block-end: 0; border-radius: 16px 16px 0 0; }
}

/* The notice of what was just done */
.toast { position: fixed; inset-block-end: 1.5rem; inset-inline-end: 1.5rem; z-index: 30; display: flex; align-items: center; gap: .625rem; max-width: min(30rem, calc(100vw - 2rem)); padding: .5rem .5rem .5rem 1rem; border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--surface); box-shadow: 0 16px 40px -16px rgb(var(--shadow) / .45); visibility: hidden; opacity: 0; transform: translateY(.5rem); transition: opacity .2s, transform .2s, visibility 0s .2s; }
.toast.shown { visibility: visible; opacity: 1; transform: none; transition: opacity .2s, transform .2s; }
.toast p { flex: 1; margin: 0; font-weight: 600; }
.toast .tick { width: 1.5rem; height: 1.5rem; color: var(--ok); stroke-width: 2.25; }
@media (prefers-reduced-motion: reduce) { .toast, .toast.shown { transform: none; } }

/* The apps */
.apps-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 21rem), 1fr)); gap: 1.25rem; margin: 0; padding: 0; list-style: none; }
.app-card { position: relative; display: flex; gap: 1.125rem; padding: 1.25rem; border: 1px solid var(--line); border-radius: var(--radius-card); background: var(--surface); transition: border-color .15s, box-shadow .15s; }
.app-card:hover { border-color: var(--line-strong); box-shadow: 0 10px 28px -16px rgb(var(--shadow) / .4); }
.app-card:has(h2 a:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.app-card-text { display: grid; align-content: start; gap: .375rem; min-width: 0; }
.app-card h2 { font-size: 1.25rem; }
.app-card h2 a { color: var(--ink); text-decoration: none; }
.app-card h2 a::after { content: ""; position: absolute; inset: 0; border-radius: inherit; }
.app-card h2 a:focus-visible { outline: none; }
.app-card:hover h2 a { color: var(--accent); text-decoration: underline; }
.app-card-id { display: flex; flex-wrap: wrap; gap: .25rem .75rem; margin: 0; font-size: .9375rem; }
.app-card-facts { display: flex; flex-wrap: wrap; gap: .25rem 1rem; margin: .25rem 0 0; padding: 0; list-style: none; color: var(--soft); font-size: .9375rem; }
.app-card-facts li { display: inline-flex; align-items: center; gap: .375rem; }
.app-card-state { margin: .25rem 0 0; }
@media (prefers-reduced-motion: reduce) { .app-card { transition: none; } }

/* Tables: side by side when their box is wide enough, as labelled rows when it isn't */
.table-wrap { container-type: inline-size; }
.rows { width: 100%; border-collapse: collapse; font-size: .9375rem; }
.rows th, .rows td { padding: .875rem 1.25rem; border-block-end: 1px solid var(--line); text-align: start; vertical-align: top; }
.rows thead th { padding-block: .625rem; background: var(--sunk); color: var(--soft); font-size: .8125rem; font-weight: 600; white-space: nowrap; }
.rows tbody tr:last-child > * { border-block-end: 0; }
.rows tbody tr:hover { background: var(--hover); }
.rows .num { text-align: end; }
.short-cell { display: inline-flex; align-items: center; gap: .25rem; }
.short { overflow-wrap: anywhere; }
.short .host { color: var(--soft); }
.short .path { color: var(--ink); font-weight: 600; }
a.short-link { text-decoration: none; }
a.short-link .path { color: var(--accent); text-decoration: underline 1px; text-underline-offset: .2em; }
a.short-link:hover .path { text-decoration-thickness: 2px; }
.sealed-link { display: inline-flex; align-items: center; gap: .375rem; font-weight: 600; }
.url { overflow-wrap: anywhere; }
.dest { display: -webkit-box; overflow: hidden; color: var(--soft); -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; }
.dest .url-host { color: var(--ink); }
@container (min-width: 52.01rem) {
  .links td.lead { min-width: 11rem; }
  .links td:nth-child(2) { width: 38%; }
  .links td:nth-child(3) { width: 16%; }
}
@container (max-width: 52rem) {
  .rows, .rows tbody, .rows tr, .rows td { display: block; }
  .rows thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .rows tr { padding: .875rem 1.25rem; border-block-end: 1px solid var(--line); }
  .rows tbody tr:last-child { border-block-end: 0; }
  .rows td { position: relative; width: auto; min-width: 0; padding: .1875rem 0 .1875rem 7rem; border: 0; text-align: start; white-space: normal; }
  .rows td::before { content: attr(data-label); content: attr(data-label) / ""; position: absolute; inset-inline-start: 0; top: .3rem; width: 6.25rem; color: var(--soft); font-size: .8125rem; line-height: 1.4; }
  .rows td.lead, .rows td[data-label=""] { padding-inline-start: 0; }
  .rows td.lead { padding-bottom: .375rem; }
  .rows td.lead::before, .rows td[data-label=""]::before { content: none; }
}

/* Keys */
.keys { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr)); gap: 1.25rem; margin: 0 0 1.5rem; padding: 0; list-style: none; }
.key { display: grid; align-content: start; gap: 1.125rem; margin: 0; padding: 1.25rem 1.5rem; }
.key-head { display: flex; align-items: center; gap: .875rem; }
.key-name { display: grid; min-width: 0; }
.key-name h2 { font-size: 1.1875rem; }
.key-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; padding-top: 1rem; border-block-start: 1px solid var(--line); }
.mark { flex: none; display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border-radius: 50%; background: var(--accent-tint); color: var(--accent); }
.mark.warn { background: var(--danger-tint); color: var(--danger); }
.hosts { display: flex; flex-wrap: wrap; gap: .375rem; margin: 0; padding: 0; list-style: none; }
.mobile-apps { display: grid; gap: 1.25rem; margin: 0; padding: 0; list-style: none; }
.mobile-apps > li { display: grid; gap: .75rem; padding-block-end: 1.25rem; border-block-end: 1px solid var(--line); }
.fingerprint { overflow-wrap: anywhere; }
.hosts .chip { color: var(--ink); font-weight: 400; }
.facts { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .625rem 1.25rem; margin: 0; }
.facts > div { display: contents; }
.facts dt { padding-top: .05rem; color: var(--soft); font-size: .9375rem; }
.facts dd { min-width: 0; margin: 0; }
.addresses { align-items: center; row-gap: .25rem; }
.facts.compact { padding: .875rem 1rem; border: 1px solid var(--line); border-radius: var(--radius); background: var(--page); }
details.more > summary { display: flex; align-items: center; gap: .5rem; padding: 1rem 1.5rem; color: var(--soft); font-weight: 600; cursor: pointer; list-style: none; }
details.more > summary::-webkit-details-marker { display: none; }
details.more[open] > summary { border-block-end: 1px solid var(--line); }
details.more[open] > summary .ico { transform: rotate(90deg); }
details.raw { margin-top: .25rem; font-size: .875rem; }
details.raw > summary { width: max-content; padding: .25rem 0; color: var(--soft); cursor: pointer; }
details.raw > summary:hover { color: var(--accent); }
details.raw > code { display: block; margin-top: .375rem; padding: .5rem .75rem; border-radius: var(--radius); background: var(--page); font-size: .8125rem; white-space: pre-wrap; overflow-wrap: anywhere; }

/* One link */
.link-grid { display: grid; grid-template-columns: minmax(0, 1fr) 21rem; align-items: start; gap: 1.5rem; }
.link-main { display: grid; gap: 1.5rem; min-width: 0; }
.link-grid .card, .visits .card, .visits .note, .settings .card { margin: 0; }
.link-aside .facts { grid-template-columns: minmax(0, 1fr); gap: .125rem; }
.link-aside .facts dt { margin-top: .75rem; }
.link-aside .facts div:first-child dt { margin-top: 0; }
.destination { display: flex; align-items: flex-start; gap: .75rem; font-size: 1rem; }
.destination > .ico { margin-top: .2rem; color: var(--soft); }
.destination .url-host { font-weight: 600; }

/* Visits: one series, so one colour and no legend; the map's steps have their own key. */
.visits { display: grid; gap: 1.5rem; }
.lede { display: flex; align-items: center; gap: .75rem; margin-bottom: 1.25rem; font-size: 1.0625rem; }
.lede strong { font-family: var(--display); font-size: 2rem; font-size-adjust: .525; font-weight: 700; line-height: 1; letter-spacing: -.02em; }
.lede .ico { width: 1.75rem; height: 1.75rem; color: var(--accent); }
.columns { margin: 0 0 1rem; }
.columns-plot { display: grid; grid-template-columns: 2.75rem minmax(0, 1fr); gap: .75rem; }
.columns-y { display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; color: var(--soft); font-size: .8125rem; font-variant-numeric: tabular-nums lining-nums; line-height: 1; }
.columns svg { display: block; width: 100%; height: 11rem; overflow: visible; }
.columns .bar { fill: var(--accent); }
.columns .hit { fill: transparent; }
.columns .col:hover .hit { fill: var(--sunk); }
.columns .col:hover .bar { fill: var(--accent-hover); }
.columns .grid { stroke: var(--line); stroke-dasharray: 4 4; vector-effect: non-scaling-stroke; }
.columns .base { stroke: var(--edge); vector-effect: non-scaling-stroke; }
.columns-x { display: flex; justify-content: space-between; margin: .375rem 0 0 3.5rem; color: var(--soft); font-size: .8125rem; }
.columns details.raw { margin-top: .75rem; }
.days { margin-top: .5rem; border-collapse: collapse; font-size: .875rem; }
.days th, .days td { padding: .25rem 1.5rem .25rem 0; border-block-end: 1px solid var(--line); text-align: start; font-weight: 400; }
.days .num { text-align: end; }
/* The map beside the countries where the card is wide enough, else above them. */
.where-card { container-type: inline-size; }
.where { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1.5rem; }
@container (min-width: 54rem) { .where { grid-template-columns: minmax(0, 1.75fr) minmax(18rem, 1fr); align-items: start; } }
.map { margin: 0; }
.map > svg { display: block; width: 100%; height: auto; }
.map .land { stroke: var(--surface); stroke-width: .75; stroke-linejoin: round; }
.map .dot { stroke: var(--surface); stroke-width: 1.5; }
.map .land:hover, .map .dot:hover { stroke: var(--ink); stroke-width: 1.25; }
.map .c0 { fill: var(--m0); }
.map .c1, .map-key .c1 { fill: var(--m1); }
.map .c2, .map-key .c2 { fill: var(--m2); }
.map .c3, .map-key .c3 { fill: var(--m3); }
.map .c4, .map-key .c4 { fill: var(--m4); }
.map .c5, .map-key .c5 { fill: var(--m5); }
.map-key { display: flex; flex-wrap: wrap; align-items: flex-start; gap: .25rem 1.25rem; margin: .75rem 0 0; padding: 0; list-style: none; color: var(--soft); font-size: .8125rem; font-variant-numeric: tabular-nums lining-nums; }
.map-key li { display: inline-flex; align-items: center; gap: .4rem; }
.map-key svg { width: 1.375rem; height: .625rem; border-radius: 2px; }
.map-off { margin: .5rem 0 0; color: var(--soft); font-size: .875rem; }
.map details.raw { margin-top: .5rem; }
/* Three tallies side by side where there is room; each bar sits under its name. */
.tallies { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: 1.5rem; }
.tally h3 { margin-bottom: .5rem; font-family: var(--display); font-size: 1.0625rem; font-size-adjust: .525; font-weight: 700; }
.tally table { width: 100%; border-collapse: collapse; font-size: .9375rem; }
.tally th, .tally td { padding: .4375rem 0; border-block-end: 1px solid var(--line); text-align: start; font-weight: 400; vertical-align: top; }
.tally tr:last-child > * { border-block-end: 0; }
.tally th { padding-inline-end: .75rem; overflow-wrap: anywhere; }
.tally .code { margin-inline-start: .375rem; color: var(--soft); font-size: .8125rem; }
.tally-bar { display: block; width: 100%; height: .375rem; margin-top: .3125rem; border-radius: 2px; background: var(--sunk); }
.tally-bar rect { fill: var(--accent); }
.tally .num { width: 3.5rem; text-align: end; font-variant-numeric: tabular-nums lining-nums; }
/* Beside the map, each bar sits beside its name, so that the list is no taller than the map. */
.where .tally th, .where .tally td { padding-block: .3125rem; vertical-align: middle; }
.where .tally-name { display: inline-block; width: 64%; vertical-align: middle; }
.where .tally-bar { display: inline-block; width: 33%; margin: 0 0 0 3%; vertical-align: middle; }

/* Settings */
.settings { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr)); align-items: start; gap: 1.5rem; }
.danger-zone { border-color: color-mix(in oklab, var(--danger) 35%, var(--line)); }
.danger-zone .card-head h2 { color: var(--danger); }

/* Administrators */
.people { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 26rem), 1fr)); align-items: start; gap: 1.5rem; }
.person { display: grid; gap: 1rem; margin: 0; padding: 1.5rem; }
.person.disabled { background: var(--page); }
.person-head { display: flex; flex-wrap: wrap; align-items: center; gap: .875rem; }
.person-head .avatar { width: 3.5rem; height: 3.5rem; font-size: 1.0625rem; }
.person-name { flex: 1; display: grid; min-width: 0; }
.person-chips { display: flex; flex-wrap: wrap; gap: .375rem; }
.mini { margin: 0; color: var(--soft); font-size: .8125rem; font-weight: 600; }
.emails { display: grid; margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: var(--radius); }
.email { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; padding: .75rem 1rem; }
.email + .email { border-block-start: 1px solid var(--line); }
.email > .ico { color: var(--soft); }
.email-text { flex: 1 1 14rem; display: grid; min-width: 0; }
.email-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
.person-apps { display: flex; align-items: flex-start; gap: .5rem; margin: 0; font-size: .9375rem; }
.person-apps > .ico { margin-top: .15rem; color: var(--soft); }
.created-list { display: grid; gap: .5rem; margin: .5rem 0 0; padding: 0; list-style: none; }
.created-list li { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem .75rem; padding: .5rem .75rem; border: 1px solid var(--line); border-radius: var(--radius); background: var(--page); }
.created-list li > span { flex: 1 1 12rem; }
.created-keys > .hint { margin-top: .25rem; }
.person-foot { display: flex; flex-wrap: wrap; align-items: center; gap: .625rem 1rem; padding-top: 1rem; border-block-start: 1px solid var(--line); }
.foot-link { display: inline-flex; align-items: center; gap: .375rem; margin-inline-start: auto; font-size: .9375rem; }

/* The audit log */
.timeline { padding: .25rem 1.5rem 1rem; container-type: inline-size; }
.day h2 { margin: 1.25rem 0 0; padding-bottom: .5rem; border-block-end: 1px solid var(--line); font-size: 1.0625rem; }
.day ol { margin: 0; padding: 0; list-style: none; }
.entry { display: grid; grid-template-columns: 3.25rem 2.5rem minmax(0, 1fr) auto; align-items: start; gap: .25rem 1rem; padding: .875rem 0; border-block-end: 1px solid var(--line); }
.day li.entry:last-child { border-block-end: 0; }
.entry-time { padding-top: .5rem; color: var(--soft); font-size: .9375rem; font-variant-numeric: tabular-nums lining-nums; }
.entry-body { display: grid; gap: .25rem; min-width: 0; }
.entry-what, .entry-who { margin: 0; }
.entry-what { padding-top: .375rem; }
.entry-who { color: var(--soft); font-size: .9375rem; }
.entry .target { margin-inline-start: .25rem; font-size: .9375rem; }
@container (max-width: 40rem) {
  .entry { grid-template-columns: 2.5rem minmax(0, 1fr); }
  .entry-time { grid-column: 1 / -1; padding: 0; }
  .entry-act { grid-column: 2; }
}
.kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .125rem .75rem; margin: .25rem 0 0; font-size: .875rem; }
.kv > div { display: contents; }
.kv dt { color: var(--soft); }
.kv dd { min-width: 0; margin: 0; }
.kv .was { color: var(--soft); text-decoration: line-through; }

/* A narrow screen: the menu becomes a band above the page, with the arcs across it */
@media (max-width: 63.99rem) {
  .shell { grid-template-columns: minmax(0, 1fr); }
  .side { position: static; height: auto; overflow: visible; }
  .brand { height: 5.5rem; padding: 1.25rem 1.25rem 0; background-position: 0 -150px; }
  .wordmark { font-size: 1.625rem; }
  .nav { display: flex; gap: .25rem; padding: .5rem .75rem; overflow-x: auto; }
  .nav a { flex: none; }
  .nav a[aria-current="page"] { box-shadow: inset 0 -3px 0 var(--spark); }
  .who { grid-template-columns: auto minmax(0, 1fr) auto; margin: 0; padding: .625rem 1.25rem; }
  .signout { grid-column: auto; }
  .version { display: none; }
  .main { padding-top: 1.75rem; }
  .link-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 40rem) {
  /* The menu and an app's tabs fit the width of a phone by their words alone. */
  .nav .ico, .tabs .ico { display: none; }
  .nav a { gap: .5rem; padding: .5rem .75rem; }
  .tabs a { padding: .75rem .625rem; }
  .brand { height: 4.5rem; padding-top: 1rem; background-position: -120px -165px; }
  .wordmark { font-size: 1.5rem; }
  .wordmark > svg { width: 1.875rem; height: 1.25rem; }
  h1 { font-size: 1.75rem; }
  .title { gap: 1rem; }
  .emblem.large { width: 3.5rem; height: 3.5rem; border-radius: 10px; }
  .title-row { align-items: flex-start; }
  .short-title { font-size: 1.3125rem; }
  .card-head, .card-body, .filtered, .pager { padding-inline: 1.125rem; }
  .timeline { padding-inline: 1.125rem; }
  .who-email { display: none; }
  .foot-link { margin-inline-start: 0; }
  .toast { inset-inline: 1rem; inset-block-end: 1rem; }
}

@media (forced-colors: active) {
  .brand, .dlg-art { background-image: none; }
  .nav a[aria-current="page"], .tabs a[aria-current="page"] { outline: 2px solid CanvasText; }
  .columns .bar, .tally-bar rect { fill: CanvasText; }
  .map .land, .map .dot { stroke: CanvasText; }
  .map .c0 { fill: Canvas; }
  .map .c1, .map .c2, .map .c3, .map .c4, .map .c5, .map-key rect { fill: Highlight; }
}
`;

export const JS = String.raw`"use strict";
(function () {
  var FLASH = "kisa.flash";
  var canCopy = !!(navigator.clipboard && window.isSecureContext);
  if (canCopy) document.documentElement.classList.add("can-copy");

  function byId(id) { return document.getElementById(id); }

  function value(el) {
    if (el.type === "checkbox") return el.checked;
    if (el.dataset.json !== undefined) return JSON.parse(el.value);
    if (el.dataset.list !== undefined) return el.value.split(/[\s,]+/).filter(Boolean);
    if (el.dataset.datetime !== undefined) return el.value ? new Date(el.value).toISOString() : null;
    if (el.value === "" && el.dataset.nullable !== undefined) return null;
    return el.value === "" ? undefined : el.value;
  }

  // Whether a field differs from what the page rendered. Edit forms send only these,
  // so that saving one change can't undo a change someone else made meanwhile.
  function changed(el) {
    if (el.dataset.always !== undefined) return true;
    if (el.type === "checkbox") return el.checked !== el.defaultChecked;
    if (el.tagName === "SELECT") {
      var initial = 0;
      for (var i = 0; i < el.options.length; i++) if (el.options[i].defaultSelected) initial = i;
      return el.selectedIndex !== initial;
    }
    // A one-line input drops line breaks from its value but not from its default: a note made with
    // line breaks through the API must not count as changed when the person didn't touch it.
    var initialValue = el.tagName === "INPUT" ? el.defaultValue.replace(/[\r\n]/g, "") : el.defaultValue;
    return el.value !== initialValue;
  }

  // The notice of what was just done ("Key revoked."). The box shows first, then its words,
  // so that a screen reader hears them.
  function notify(text) {
    var box = byId("toast"), out = byId("flash");
    if (!box || !out || !text) return;
    box.classList.add("shown");
    window.requestAnimationFrame(function () { out.textContent = text; });
  }

  function dismiss() {
    var box = byId("toast"), out = byId("flash");
    if (box) box.classList.remove("shown");
    if (out) out.textContent = "";
  }

  function remember(text) {
    if (!text) return;
    try { sessionStorage.setItem(FLASH, text); } catch (e) { /* no storage: no notice */ }
  }

  function showRemembered() {
    var text = null;
    try { text = sessionStorage.getItem(FLASH); sessionStorage.removeItem(FLASH); } catch (e) { text = null; }
    if (text) notify(text);
  }

  // Invoker Commands open and close the dialogs where the browser has them; this stands in elsewhere.
  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    document.addEventListener("click", function (ev) {
      var b = ev.target instanceof Element ? ev.target.closest("button[commandfor]") : null;
      if (!b) return;
      var d = byId(b.getAttribute("commandfor") || "");
      if (!(d instanceof HTMLDialogElement)) return;
      var command = b.getAttribute("command");
      if (command === "show-modal" && !d.open) d.showModal();
      else if (command === "close" && d.open) d.close();
    });
  }

  // Asks in the confirmation dialog; resolves to whether the person chose to go on.
  function ask(title, text, action) {
    var d = byId("confirm");
    if (!(d instanceof HTMLDialogElement)) return Promise.resolve(window.confirm(text));
    byId("confirm-title").textContent = title || "Are you sure?";
    byId("confirm-text").textContent = text;
    byId("confirm-ok").textContent = action || "Continue";
    d.returnValue = "";
    d.showModal();
    return new Promise(function (resolve) {
      d.addEventListener("close", function () {
        var ok = d.returnValue === "ok";
        d.returnValue = "";
        resolve(ok);
      }, { once: true });
    });
  }

  // Checkboxes that disable something ask first, but only when they are being switched on.
  async function confirmed(form) {
    var risky = form.querySelectorAll("input[type=checkbox][data-confirm-on]");
    for (var i = 0; i < risky.length; i++) {
      var el = risky[i];
      if (el.checked && !el.defaultChecked && !(await ask(el.dataset.confirmTitle, el.dataset.confirmOn, el.dataset.confirmAction))) return false;
    }
    return !form.dataset.confirm || ask(form.dataset.confirmTitle, form.dataset.confirm, form.dataset.confirmAction);
  }

  // A key or a sealed link's address, shown once. Leaving the dialog loads the page that follows.
  function showSecret(form, data) {
    var d = byId("secret");
    var owner = form.closest("dialog");
    if (owner && owner.open) owner.close();
    form.reset();
    var next = data.redirect || (window.location.pathname + window.location.search);
    if (!(d instanceof HTMLDialogElement)) { window.prompt(data.secret_label || "Copy this now.", data.secret); window.location.assign(next); return; }
    byId("secret-title").textContent = data.secret_title || "Copy it now";
    byId("secret-text").textContent = data.secret_label || "It won't be shown again.";
    byId("secret-value").textContent = data.secret;
    var copy = d.querySelector("[data-copy]");
    if (copy) copy.dataset.copy = data.secret;
    byId("secret-done").href = next;
    d.addEventListener("cancel", function (ev) { ev.preventDefault(); });
    // The secret leaves the page as the dialog closes, so that a page kept for Back doesn't hold it.
    function forget() {
      byId("secret-value").textContent = "";
      if (copy) copy.dataset.copy = "";
    }
    window.addEventListener("pagehide", forget, { once: true });
    d.addEventListener("close", function () { forget(); window.location.assign(next); }, { once: true });
    d.showModal();
  }

  function copied(button) {
    var label = button.querySelector("span");
    if (label && button.closest("dialog")) {
      var was = label.textContent;
      label.textContent = "Copied";
      window.setTimeout(function () { label.textContent = was; }, 2000);
    } else {
      notify("Copied " + button.dataset.copy);
    }
  }

  document.addEventListener("click", function (ev) {
    var target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    if (target.closest("#toast-close")) { dismiss(); return; }
    var button = target.closest("button[data-copy]");
    if (!button || !canCopy) return;
    navigator.clipboard.writeText(button.dataset.copy).then(
      function () { copied(button); },
      function () { notify("Couldn't copy: select the text and copy it."); }
    );
  });

  function fail(out, text) {
    if (!out) return;
    out.textContent = text;
    out.className = "result error";
  }

  function bodyOf(form, onlyChanged) {
    var body = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.disabled) return;
      if (onlyChanged && !changed(el)) return;
      var v = value(el);
      if (v !== undefined) body[el.name] = v;
    });
    return body;
  }

  // The middle square of the chosen picture, drawn anew as a small PNG: nothing else in the file is sent.
  async function iconOf(file) {
    var side = 144;
    var picture;
    try { picture = await createImageBitmap(file); } catch (e) { return null; }
    var cut = Math.min(picture.width, picture.height);
    var canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    var pen = canvas.getContext("2d");
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, (picture.width - cut) / 2, (picture.height - cut) / 2, cut, cut, 0, 0, side, side);
    picture.close();
    return canvas.toDataURL("image/png").split(",")[1];
  }

  document.addEventListener("submit", async function (ev) {
    var form = ev.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.api) return;
    ev.preventDefault();
    if (!(await confirmed(form))) return;
    var method = form.dataset.method || "POST";
    var out = form.querySelector(".result");
    if (out) { out.textContent = ""; out.className = "result"; }
    var buttons = form.querySelectorAll("button");
    buttons.forEach(function (b) { b.disabled = true; });
    form.setAttribute("aria-busy", "true");
    try {
      var init = { method: method, credentials: "same-origin", headers: {} };
      if (method !== "DELETE") {
        init.headers["content-type"] = "application/json";
        var body = bodyOf(form, method === "PATCH");
        var picked = form.querySelector("input[type=file]");
        if (picked) {
          body[picked.name] = await iconOf(picked.files[0]);
          if (!body[picked.name]) { fail(out, "That file can't be read as a picture. Choose a PNG, JPEG or WebP."); return; }
        }
        init.body = JSON.stringify(body);
      }
      var res = await fetch(form.dataset.api, init);
      var data = null;
      try { data = await res.json(); } catch (e) { data = null; }
      if (!res.ok) { fail(out, (data && data.detail) || ("That didn't work (error " + res.status + "). Try again.")); return; }
      if (data && data.secret) { showSecret(form, data); return; }
      remember(form.dataset.done);
      if (data && data.redirect) { window.location.assign(data.redirect); return; }
      window.location.reload();
    } catch (e) {
      fail(out, "The request failed. Check your connection and try again.");
    } finally {
      buttons.forEach(function (b) { b.disabled = false; });
      form.removeAttribute("aria-busy");
    }
  });

  showRemembered();
})();
`;

/** A short tag of a text's content (FNV-1a), for names that change when the content does. */
function tag(text: string): string {
  let h = 0x811c9dc5;
  for (const ch of text) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The tab's icon: the wordmark's arc on ink, thicker so that it holds at 16 pixels. */
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#16181d"/><path d="M7 21.5a9 9 0 0 1 18 0" fill="none" stroke="#ff6b3d" stroke-width="3.5"/><circle cx="7" cy="21.5" r="3.5" fill="#ece8e1"/><circle cx="25" cy="21.5" r="3.5" fill="#ece8e1"/></svg>`;

const CSS_NAME = `app.${tag(CSS)}.css`;
const JS_NAME = `app.${tag(JS)}.js`;
const ICON_NAME = `icon.${tag(ICON)}.svg`;
export const CSS_PATH = `/assets/${CSS_NAME}`;
export const JS_PATH = `/assets/${JS_NAME}`;
export const ICON_PATH = `/assets/${ICON_NAME}`;

const OWN: Readonly<Record<string, { type: string; body: string }>> = {
  [CSS_NAME]: { type: "text/css; charset=utf-8", body: CSS },
  [JS_NAME]: { type: "text/javascript; charset=utf-8", body: JS },
  [ICON_NAME]: { type: "image/svg+xml", body: ICON },
};

/** The bytes of a base64 text: atob gives one character for each byte. */
function decode(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (ch) => ch.codePointAt(0) ?? 0);
}

/** The file of the panel with this name, kept by the browser for a year; null if there is none. */
export function asset(name: string): Response | null {
  const headers = { "cache-control": "private, max-age=31536000, immutable" };
  if (Object.hasOwn(OWN, name)) {
    const own = OWN[name];
    return own ? new Response(own.body, { headers: { ...headers, "content-type": own.type } }) : null;
  }
  if (!Object.hasOwn(FILES, name)) return null;
  const file = FILES[name];
  if (!file) return null;
  return new Response(file.base64 ? decode(file.body) : file.body, { headers: { ...headers, "content-type": file.type } });
}
