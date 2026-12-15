// Draws the panel's arc field and its world map, and packs its fonts, into src/admin/generated, so
// that the Worker serves them itself, after the Access check, with no static assets and no build
// rules.
//
//   node scripts/assets.mjs          write the files
//   node scripts/assets.mjs --check  fail if the files differ from what this script writes
//
// The arc field is an arc diagram, Kısa's mark: points along a line, and short arcs joining them,
// as a short link joins two addresses. It is seeded, so it is the same field every time, and drawn
// for the ink surfaces of the panel (the menu, the band of a page with no session, the dialog that
// shows a key once).
//
// The map is the countries of Natural Earth (public domain) at 1:110m, from world-atlas, in the
// Equal Earth projection, which keeps the areas of countries true to each other. Antarctica is
// left out. Each country is drawn once, with the ISO 3166 code that the visits record; countries
// too small for that map are points taken from the 1:50m one.
//
// The fonts are Bricolage Grotesque, Instrument Sans and JetBrains Mono (SIL Open Font License
// 1.1), from @fontsource. Their licences are copied beside the generated files.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { geoEqualEarth, geoPath } from "d3-geo";

const here = import.meta.dirname;
const out = path.join(here, "..", "src", "admin", "generated");
const require = createRequire(import.meta.url);
const { feature } = require("topojson-client");
const isoCountries = require("i18n-iso-countries");

/** A seeded source of numbers in [0, 1) (mulberry32). */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- The arc field -------------------------------------------------------------------------------

/** The field, in CSS pixels; its line sits at `line` of its height, so arcs rise above it. */
export const FIELD = { width: 1280, height: 280, seed: 7, line: 0.74 };

/** The strokes of the field, for an ink surface: chalk at two strengths, and the vermilion. */
const STROKES = {
  faint: 'stroke="#ece8e1" stroke-opacity=".22" stroke-width="1.25"',
  strong: 'stroke="#ece8e1" stroke-opacity=".5" stroke-width="1.5"',
  accent: 'stroke="#ff6b3d" stroke-width="2.25"',
};

/** The points along the line, at uneven steps, from just before its start to just after its end. */
function points(next, width) {
  const xs = [];
  for (let x = -24; x < width + 24; x += 16 + Math.floor(next() * 44)) xs.push(x);
  return xs;
}

/** How many points on an arc reaches: mostly one to three, now and then four to ten. */
function span(next) {
  return next() < 0.86 ? 1 + Math.floor(next() * 3) : 4 + Math.floor(next() * 7);
}

/** One arc in eight is vermilion; of the rest, about half are strong and half faint. */
function toneOf(roll) {
  if (roll < 0.12) return "accent";
  return roll < 0.55 ? "strong" : "faint";
}

/** An arc from x1 to x2: above the line, or for a short one now and then, under it. */
function arc(next, field, y, x1, x2) {
  const rx = (x2 - x1) / 2;
  const below = rx < (field.height - y) * 0.9 && next() < 0.2;
  const ry = Math.min(rx * (0.55 + next() * 0.45), below ? field.height - y - 6 : y - 8);
  return { x1, x2, rx, ry, below, tone: toneOf(next()) };
}

/** Points along the line, and arcs that join each to one or two of the next few: mostly short. */
export function arcField(field) {
  const next = random(field.seed);
  const y = Math.round(field.height * field.line);
  const xs = points(next, field.width);
  const arcs = [];
  for (let i = 0; i < xs.length; i++) {
    const links = next() < 0.35 ? 2 : 1;
    for (let k = 0; k < links; k++) {
      const j = i + span(next);
      if (j < xs.length) arcs.push(arc(next, field, y, xs[i], xs[j]));
    }
  }
  return { y, xs, arcs };
}

/** The field as an SVG image: one path for each kind of stroke, then the points. */
export function renderField(field) {
  const { y, xs, arcs } = arcField(field);
  const r = (n) => Math.round(n * 10) / 10;
  const paths = Object.entries(STROKES).map(([tone, stroke]) => {
    const d = arcs
      .filter((a) => a.tone === tone)
      .map((a) => `M${a.x1} ${y}A${r(a.rx)} ${r(a.ry)} 0 0 ${a.below ? 0 : 1} ${a.x2} ${y}`)
      .join("");
    return `<path fill="none" stroke-linecap="round" ${stroke} d="${d}"/>`;
  });
  const accentEnds = new Set(arcs.filter((a) => a.tone === "accent").flatMap((a) => [a.x1, a.x2]));
  const dots = xs.map((x) => (accentEnds.has(x) ? `<circle cx="${x}" cy="${y}" r="3" fill="#ff6b3d"/>` : `<circle cx="${x}" cy="${y}" r="2" fill="#ece8e1" fill-opacity=".55"/>`));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${field.width}" height="${field.height}" viewBox="0 0 ${field.width} ${field.height}">
<path stroke="#ece8e1" stroke-opacity=".14" d="M0 ${y + 0.5}H${field.width}"/>
${paths.join("\n")}
${dots.join("")}
</svg>
`;
}

// --- The world map -------------------------------------------------------------------------------

/** The width of the map in its own units; its height follows from the projection. */
export const MAP_WIDTH = 960;

/** Whole numbers, each after a space unless its minus sign separates it. */
function joined(numbers) {
  return numbers.map((n, i) => (i === 0 || n < 0 ? String(n) : ` ${n}`)).join("");
}

/** Writes projected outlines in whole units, each point relative to the one before; a ring that
 * shrinks to fewer than three points at this size is left out. A geoPath context. */
function outlineWriter() {
  let d = "";
  let start = null;
  let steps = [];
  let x = 0;
  let y = 0;
  return {
    moveTo(px, py) {
      x = Math.round(px);
      y = Math.round(py);
      start = [x, y];
      steps = [];
    },
    lineTo(px, py) {
      const [nx, ny] = [Math.round(px), Math.round(py)];
      if (nx === x && ny === y) return;
      steps.push(nx - x, ny - y);
      x = nx;
      y = ny;
    },
    closePath() {
      if (start && steps.length >= 4) d += `M${start[0]} ${start[1]}l${joined(steps)}z`;
      start = null;
      steps = [];
    },
    arc() {},
    take() {
      const all = d;
      d = "";
      return all;
    },
  };
}

/** Places the map draws apart that have no ISO number: the code Cloudflare records for visits from each. */
const UNNUMBERED = { Kosovo: "XK", "N. Cyprus": "CY", Somaliland: "SO" };

/** The code the visits record for a country: ISO 3166-1 alpha-2, as Cloudflare gives it. */
function codeOf(country) {
  return UNNUMBERED[country.properties.name] ?? (country.id ? (isoCountries.numericToAlpha2(country.id) ?? null) : null);
}

function countries(file) {
  const topo = JSON.parse(readFileSync(require.resolve(`world-atlas/${file}`), "utf8"));
  return feature(topo, topo.objects.countries).features.filter((c) => c.id !== "010");
}

/** The map: each country of the 1:110m map as an outline; each that only the 1:50m map has (such
 * as Singapore or Malta) as a point, which the panel draws as a dot only when it has visits. */
export function world() {
  const shapes = countries("countries-110m.json");
  const all = { type: "FeatureCollection", features: shapes };
  const projection = geoEqualEarth().fitWidth(MAP_WIDTH, all);
  const height = Math.ceil(geoPath(projection).bounds(all)[1][1]);
  const writer = outlineWriter();
  const draw = geoPath(projection, writer);
  const list = [];
  for (const country of shapes) {
    draw(country);
    const d = writer.take();
    if (d) list.push({ code: codeOf(country), name: country.properties.name, d });
  }
  const drawn = new Set(shapes.map((c) => c.id));
  const centre = geoPath(projection);
  for (const country of countries("countries-50m.json")) {
    if (!country.id || drawn.has(country.id)) continue;
    const [x, y] = centre.centroid(country).map((n) => Math.round(n));
    if (Number.isFinite(x) && Number.isFinite(y)) list.push({ code: codeOf(country), name: country.properties.name, at: [x, y] });
  }
  list.sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { width: MAP_WIDTH, height, countries: list };
}

// --- The fonts -----------------------------------------------------------------------------------

/** The fonts: one file for each face and subset, with the subset's characters from @fontsource's CSS. */
const FACES = [
  { pkg: "@fontsource/bricolage-grotesque", family: "Bricolage Grotesque", stem: "bricolage-grotesque", weight: 700 },
  { pkg: "@fontsource/instrument-sans", family: "Instrument Sans", stem: "instrument-sans", weight: 400 },
  { pkg: "@fontsource/instrument-sans", family: "Instrument Sans", stem: "instrument-sans", weight: 600 },
  { pkg: "@fontsource/jetbrains-mono", family: "JetBrains Mono", stem: "jetbrains-mono", weight: 400 },
  { pkg: "@fontsource/jetbrains-mono", family: "JetBrains Mono", stem: "jetbrains-mono", weight: 600 },
];
const SUBSETS = ["latin", "latin-ext"];

function packageDir(pkg) {
  return path.dirname(require.resolve(`${pkg}/package.json`));
}

function unicodeRange(css, stem, subset, weight) {
  const at = css.indexOf(`/* ${stem}-${subset}-${weight}-normal */`);
  const start = at === -1 ? -1 : css.indexOf("unicode-range:", at);
  const end = start === -1 ? -1 : css.indexOf(";", start);
  if (end === -1) throw new Error(`No unicode-range for ${stem} ${subset} ${weight}`);
  return css.slice(start + "unicode-range:".length, end).trim();
}

/** A name that changes with the content, so that the browser can keep each file for a year. */
function named(stem, ext, bytes) {
  return `${stem}.${createHash("sha256").update(bytes).digest("hex").slice(0, 10)}.${ext}`;
}

function fonts() {
  const list = [];
  for (const face of FACES) {
    const dir = packageDir(face.pkg);
    const css = readFileSync(path.join(dir, `${face.weight}.css`), "utf8");
    for (const subset of SUBSETS) {
      const bytes = readFileSync(path.join(dir, "files", `${face.stem}-${subset}-${face.weight}-normal.woff2`));
      list.push({ family: face.family, weight: face.weight, range: unicodeRange(css, face.stem, subset, face.weight), name: named(`${face.stem}-${face.weight}-${subset}`, "woff2", bytes), bytes });
    }
  }
  return list;
}

// --- The generated modules -----------------------------------------------------------------------

const HEADER = `// Generated by worker/scripts/assets.mjs. Do not edit; run the script after changing it.`;

export function generateAssets() {
  const svg = renderField(FIELD);
  const field = named("arcs", "svg", svg);
  const faces = fonts();
  const files = [
    `  ${JSON.stringify(field)}: { type: "image/svg+xml", base64: false, body: ${JSON.stringify(svg)} },`,
    ...faces.map((f) => `  ${JSON.stringify(f.name)}: { type: "font/woff2", base64: true, body: ${JSON.stringify(f.bytes.toString("base64"))} },`),
  ];
  const faceList = faces.map((f) => `  { family: ${JSON.stringify(f.family)}, weight: ${f.weight}, range: ${JSON.stringify(f.range)}, file: ${JSON.stringify(f.name)} },`);
  return `${HEADER}
// The arc field and the fonts; the fonts are under the SIL Open Font License 1.1 (OFL-*.txt here).

export interface File {
  type: string;
  base64: boolean;
  body: string;
}

/** The arc field's size in CSS pixels, the height of its line, and its file. */
export const FIELD = { width: ${FIELD.width}, height: ${FIELD.height}, line: ${Math.round(FIELD.height * FIELD.line)}, file: ${JSON.stringify(field)} } as const;

export const FONTS: readonly { family: string; weight: number; range: string; file: string }[] = [
${faceList.join("\n")}
];

export const FILES: Readonly<Record<string, File>> = {
${files.join("\n")}
};
`;
}

export function generateWorld() {
  const map = world();
  const rows = map.countries.map((c) => {
    const shape = c.d ? `d: ${JSON.stringify(c.d)}` : `at: [${c.at.join(", ")}]`;
    return `    { code: ${JSON.stringify(c.code)}, name: ${JSON.stringify(c.name)}, ${shape} },`;
  });
  return `${HEADER}
// The countries of Natural Earth (public domain), from world-atlas, in the Equal Earth projection,
// without Antarctica: an outline (d) from the 1:110m map, or a point (at) for each country that only
// the 1:50m map has. code is the ISO 3166-1 alpha-2 code the visits record.

export interface Country {
  code: string | null;
  name: string;
  d?: string;
  at?: readonly [number, number];
}

export const WORLD: { width: number; height: number; countries: readonly Country[] } = {
  width: ${map.width},
  height: ${map.height},
  countries: [
${rows.join("\n")}
  ],
};
`;
}

/** The licences copied beside the generated files: the fonts', and world-atlas's for the map. */
const LICENCES = [
  ["@fontsource/bricolage-grotesque", "OFL-Bricolage-Grotesque.txt"],
  ["@fontsource/instrument-sans", "OFL-Instrument-Sans.txt"],
  ["@fontsource/jetbrains-mono", "OFL-JetBrains-Mono.txt"],
  ["world-atlas", "ISC-world-atlas.txt"],
];

if (import.meta.url === `file://${process.argv[1]}`) {
  const outputs = [
    [path.join(out, "assets.ts"), generateAssets()],
    [path.join(out, "world.ts"), generateWorld()],
  ];
  if (process.argv.includes("--check")) {
    /** Whether the file is there and holds exactly this text. */
    const holds = (file, text) => existsSync(file) && readFileSync(file, "utf8") === text;
    const current = [
      ...outputs.map(([file, text]) => holds(file, text)),
      ...LICENCES.map(([pkg, file]) => holds(path.join(out, file), readFileSync(path.join(packageDir(pkg), "LICENSE"), "utf8"))),
    ];
    if (!current.every(Boolean)) {
      console.error("src/admin/generated is out of date: run node worker/scripts/assets.mjs");
      process.exit(1);
    }
  } else {
    for (const [file, text] of outputs) {
      writeFileSync(file, text);
      console.log(`${file}: ${Math.round(text.length / 1024)} kB`);
    }
    for (const [pkg, file] of LICENCES) copyFileSync(path.join(packageDir(pkg), "LICENSE"), path.join(out, file));
  }
}
