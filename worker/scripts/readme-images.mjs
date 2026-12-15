#!/usr/bin/env node
// Draws the README's pictures in docs/images from the panel's screenshots in docs/screenshots:
// the banner, and the screens set side by side in frames. Each is an HTML page that headless
// Chrome photographs; set CHROME to Chrome's path if it isn't in the usual place on a Mac.
//
// usage: node worker/scripts/readme-images.mjs

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { arcField } from "./assets.mjs";

const root = path.join(import.meta.dirname, "..", "..");
const shots = path.join(root, "docs", "screenshots");
const images = path.join(root, "docs", "images");
const require = createRequire(import.meta.url);
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const INK = "#16181d";
const CHALK = "#ece8e1";
const SOFT = "#a3a7b0";
const SPARK = "#ff6b3d";

const url = (file) => pathToFileURL(file).href;
const shot = (name) => url(path.join(shots, name));
const font = (pkg, file) => url(path.join(path.dirname(require.resolve(`@fontsource/${pkg}/package.json`)), "files", file));

const FONT_FACES = `
@font-face { font-family: Display; font-weight: 700; src: url(${font("bricolage-grotesque", "bricolage-grotesque-latin-700-normal.woff2")}); }
@font-face { font-family: Text; font-weight: 600; src: url(${font("instrument-sans", "instrument-sans-latin-600-normal.woff2")}); }
@font-face { font-family: Mono; font-weight: 400; src: url(${font("jetbrains-mono", "jetbrains-mono-latin-400-normal.woff2")}); }
@font-face { font-family: Mono; font-weight: 600; src: url(${font("jetbrains-mono", "jetbrains-mono-latin-600-normal.woff2")}); }`;

const page = (width, height, css, body) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Kısa</title>
<style>${FONT_FACES}
html, body { margin: 0; }
body { width: ${width}px; height: ${height}px; position: relative; overflow: hidden; }
${css}
</style></head>
<body>${body}</body></html>`;

// --- The banner ----------------------------------------------------------------------------------

const BANNER = { width: 1600, height: 660, line: 548 };
/** The labelled arc: from a short link to the long address it stands for. */
const LEAP = { x1: 112, x2: 784, ry: 132 };

/** How high the labelled arc is above the line at x; 0 outside it. */
function leapRise(x) {
  const rx = (LEAP.x2 - LEAP.x1) / 2;
  const t = (x - (LEAP.x1 + rx)) / rx;
  return Math.abs(t) < 1 ? LEAP.ry * Math.sqrt(1 - t * t) : 0;
}

/** Whether a field arc may stay: clear of the labelled arc, or well inside it, and never under the line. */
function keeps(a) {
  if (a.below) return false;
  if (a.x2 <= LEAP.x1 - 4 || a.x1 >= LEAP.x2 + 4) return true;
  const inside = a.x1 >= LEAP.x1 && a.x2 <= LEAP.x2;
  const room = Math.min(leapRise((a.x1 + a.x2) / 2) - 18, leapRise(a.x1 + a.rx * 0.3) - 12, leapRise(a.x2 - a.rx * 0.3) - 12);
  return inside && a.ry < room;
}

const FIELD_STROKES = {
  faint: `stroke="${CHALK}" stroke-opacity=".16" stroke-width="1.5"`,
  strong: `stroke="${CHALK}" stroke-opacity=".34" stroke-width="1.75"`,
  accent: `stroke="${SPARK}" stroke-opacity=".75" stroke-width="2.25"`,
};

/** The field of short arcs along the banner's line, drawn with the panel's own generator. */
function bannerField() {
  const { line, width } = BANNER;
  const field = arcField({ width, height: Math.round(line / 0.8), seed: 11, line: 0.8 });
  const arcs = field.arcs.filter(keeps);
  const r = (n) => Math.round(n * 10) / 10;
  const paths = Object.entries(FIELD_STROKES).map(([tone, stroke]) => {
    const d = arcs
      .filter((a) => a.tone === tone)
      .map((a) => `M${a.x1} ${line}A${r(a.rx)} ${r(a.ry)} 0 0 1 ${a.x2} ${line}`)
      .join("");
    return `<path fill="none" stroke-linecap="round" ${stroke} d="${d}"/>`;
  });
  const sparks = new Set(arcs.filter((a) => a.tone === "accent").flatMap((a) => [a.x1, a.x2]));
  const dots = field.xs
    .filter((x) => Math.abs(x - LEAP.x1) > 14 && Math.abs(x - LEAP.x2) > 14)
    .map((x) => (sparks.has(x) ? `<circle cx="${x}" cy="${line}" r="3.5" fill="${SPARK}"/>` : `<circle cx="${x}" cy="${line}" r="2.5" fill="${CHALK}" fill-opacity=".5"/>`));
  return [...paths, dots.join("")].join("\n");
}

function banner() {
  const { width, height, line } = BANNER;
  const rx = (LEAP.x2 - LEAP.x1) / 2;
  const css = `
body { background: ${INK}; color: ${CHALK}; }
svg.ground { position: absolute; inset: 0; }
.name { position: absolute; left: 92px; top: 40px; display: flex; align-items: center; gap: 28px; font: 700 184px/1 Display; letter-spacing: -.035em; }
.name svg { width: 141px; height: 94px; margin-top: 32px; }
.tag { position: absolute; left: 98px; top: 262px; margin: 0; font: 600 42px/1.22 Text; letter-spacing: -.01em; }
.url { position: absolute; margin: 0; font-family: Mono; white-space: nowrap; }
.short { left: ${LEAP.x1 - 16}px; top: ${line + 22}px; font-size: 30px; font-weight: 600; color: ${SPARK}; }
.long { left: ${LEAP.x2 - 16}px; top: ${line + 27}px; font-size: 22px; color: ${SOFT}; }
.screen { position: absolute; bottom: ${height - line}px; overflow: hidden; background: #faf8f4; }
.screen img { display: block; width: 100%; }
.desk { left: 852px; width: 660px; height: 412px; border-radius: 14px 14px 0 0; box-shadow: 0 0 0 1.5px rgb(236 232 225 / .18), 0 30px 60px -20px rgb(0 0 0 / .7); }
.phone { left: 1330px; width: 214px; height: 452px; border-radius: 26px 26px 0 0; box-shadow: 0 0 0 7px #0d0e11, 0 0 0 8.5px rgb(236 232 225 / .22), 0 30px 60px -10px rgb(0 0 0 / .8); }`;
  const body = `
<svg class="ground" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
<path stroke="${CHALK}" stroke-opacity=".22" stroke-width="1.5" d="M0 ${line}H${width}"/>
${bannerField()}
<path fill="none" stroke="${SPARK}" stroke-width="5" stroke-linecap="round" d="M${LEAP.x1} ${line}A${rx} ${LEAP.ry} 0 0 1 ${LEAP.x2} ${line}"/>
<circle cx="${LEAP.x1}" cy="${line}" r="9" fill="${CHALK}"/><circle cx="${LEAP.x2}" cy="${line}" r="9" fill="${CHALK}"/>
</svg>
<div class="name"><svg viewBox="0 0 36 24" aria-hidden="true"><path d="M5 19A13 13 0 0 1 31 19" fill="none" stroke="${SPARK}" stroke-width="3" stroke-linecap="round"/><circle cx="5" cy="19" r="3" fill="${CHALK}"/><circle cx="31" cy="19" r="3" fill="${CHALK}"/></svg><span lang="tr">Kısa</span></div>
<p class="tag">One short domain for all your apps,<br>on your own Cloudflare account.</p>
<p class="url short">short.example/p/summer</p>
<p class="url long">https://photos.example.com/albums/2026/summer-by-the-sea</p>
<div class="screen desk"><img src="${shot("visits-light-1280.png")}" alt=""></div>
<div class="screen phone"><img src="${shot("app-light-390.png")}" alt=""></div>`;
  return { width, height, html: page(width, height, css, body) };
}

// --- Screens in frames ---------------------------------------------------------------------------

const GAP = 48;
const FRAME_CSS = `
.row { position: absolute; display: flex; align-items: flex-start; gap: ${GAP}px; }
.frame { overflow: hidden; background: #faf8f4; }
.frame img { display: block; }
.desk { border-radius: 18px; box-shadow: 0 0 0 2px rgb(128 128 128 / .45); }
.phone { border-radius: 40px; box-shadow: 0 0 0 9px ${INK}, 0 0 0 11px rgb(128 128 128 / .45); }`;

/**
 * Screens in one row, each shown at its own width and cut to `height` from the top, on a
 * transparent ground so that the picture suits GitHub's light and dark themes alike.
 */
function frames(screens) {
  const ring = screens.some((s) => s.phone) ? 11 : 2;
  const pad = 10 + ring;
  const width = screens.reduce((sum, s) => sum + s.width, 0) + GAP * (screens.length - 1) + 2 * pad;
  const height = Math.max(...screens.map((s) => s.height)) + 2 * pad;
  const items = screens.map(
    (s) => `<div class="frame ${s.phone ? "phone" : "desk"}" style="width:${s.width}px;height:${s.height}px"><img src="${shot(s.file)}" width="${s.width}" alt=""></div>`,
  );
  const css = `${FRAME_CSS}\n.row { left: ${pad}px; top: ${pad}px; }`;
  return { width, height, transparent: true, html: page(width, height, css, `<div class="row">${items.join("")}</div>`) };
}

const desk = (file, height = 860) => ({ file, width: 1280, height });
const phone = (file) => ({ file, width: 390, height: 844, phone: true });

const PICTURES = {
  "banner.png": banner(),
  "apps-and-administrators.png": frames([desk("apps-light-1280.png", 800), desk("administrators-light-1280.png", 800)]),
  "links-and-keys.png": frames([desk("app-light-1280.png"), desk("app-dark-1280.png")]),
  "visits.png": frames([desk("visits-light-1280.png", 1262)]),
  "dialog-and-audit.png": frames([desk("link-light-1280.png"), desk("audit-light-1280.png")]),
  "phones.png": frames([phone("apps-light-390.png"), phone("visits-dark-390.png"), phone("app-light-390.png")]),
};

/** Photographs one page with headless Chrome, at one CSS pixel to one image pixel. */
function photograph(picture, htmlFile, out, profile) {
  execFileSync(CHROME, [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    "--force-device-scale-factor=1",
    `--user-data-dir=${profile}`,
    `--window-size=${picture.width},${picture.height}`,
    `--default-background-color=${picture.transparent ? "00000000" : "ffffffff"}`,
    "--virtual-time-budget=5000",
    `--screenshot=${out}`,
    url(htmlFile),
  ], { stdio: "ignore" });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const work = mkdtempSync(path.join(tmpdir(), "kisa-readme-"));
  mkdirSync(images, { recursive: true });
  try {
    for (const [name, picture] of Object.entries(PICTURES)) {
      const htmlFile = path.join(work, name.replace(/\.png$/, ".html"));
      writeFileSync(htmlFile, picture.html);
      photograph(picture, htmlFile, path.join(images, name), path.join(work, "profile"));
      console.log(`docs/images/${name}  ${picture.width} x ${picture.height}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
