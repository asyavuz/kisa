// The visits of an app or a link: a column for each day, a map of the countries, and a tally of
// each dimension. Drawn on the server as SVG whose sizes are attributes, because the content
// security policy refuses inline styles. The columns are one series, so one colour and no legend;
// the map shades one hue in five steps, with a key. Each mark names what it is and its count, and
// the days and the countries are also tables.

import type { FC } from "hono/jsx";
import type { Bucket, Stats } from "../core/stats";
import { WORLD } from "./generated/world";
import { Icon } from "./icons";
import { Card, Note } from "./ui";

/** The stats, with every country the visits came from for the map (the stats name only ten). */
export type VisitStats = Stats & { world: Bucket[] };

const DAY_MS = 86_400_000;

/** Every day from `from` to `to`, with the visits of each (none where the stats have no row). */
export function everyDay(from: string, to: string, daily: { date: string; visits: number }[]): { date: string; visits: number }[] {
  const counts = new Map(daily.map((d) => [d.date, d.visits]));
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const out: { date: string; visits: number }[] = [];
  if (Number.isNaN(start) || Number.isNaN(end)) return daily;
  // Never more days than a year: the range is checked before the query, so this is a guard.
  for (let t = start; t <= end && out.length < 366; t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push({ date, visits: counts.get(date) ?? 0 });
  }
  return out;
}

const DAY_LABEL = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function dayLabel(date: string): string {
  return DAY_LABEL.format(new Date(`${date}T00:00:00Z`));
}

function count(n: number): string {
  return n.toLocaleString("en-GB");
}

const W = 1000;
const H = 200;

/** The daily columns, scaled to the busiest day, with the busiest day's count on the axis. */
export const DailyColumns: FC<{ days: { date: string; visits: number }[] }> = ({ days }) => {
  const max = Math.max(1, ...days.map((d) => d.visits));
  const step = W / Math.max(1, days.length);
  const gap = Math.min(step * 0.25, 6);
  const busiest = days.reduce((a, d) => (d.visits > a.visits ? d : a), days[0] ?? { date: "", visits: 0 });
  const label = busiest.visits ? `Visits by day: most on ${dayLabel(busiest.date)}, ${count(busiest.visits)}.` : "Visits by day: none.";
  return (
    <figure class="columns">
      <div class="columns-plot">
        <div class="columns-y" aria-hidden="true">
          <span>{count(max)}</span>
          <span>0</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
          <line class="grid" x1="0" x2={W} y1="0.5" y2="0.5" />
          {days.map((d, i) => {
            const h = d.visits ? Math.max(2, (d.visits / max) * (H - 2)) : 0;
            return (
              <g key={d.date} class="col">
                <title>{`${dayLabel(d.date)}: ${count(d.visits)} ${d.visits === 1 ? "visit" : "visits"}`}</title>
                <rect class="hit" x={i * step} y="0" width={step} height={H} />
                {h > 0 && <rect class="bar" x={i * step + gap / 2} y={H - h} width={step - gap} height={h} />}
              </g>
            );
          })}
          <line class="base" x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} />
        </svg>
      </div>
      <figcaption class="columns-x" aria-hidden="true">
        <span>{days[0] ? dayLabel(days[0].date) : ""}</span>
        <span>{days.at(-1) ? dayLabel(days.at(-1)?.date ?? "") : ""}</span>
      </figcaption>
      <details class="raw">
        <summary>Show the days as a table</summary>
        <table class="days">
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col" class="num">
                Visits
              </th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.date}>
                <th scope="row">{d.date}</th>
                <td class="num">{count(d.visits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
};

const REGION = new Intl.DisplayNames(["en-GB"], { type: "region", fallback: "code" });

/** Cloudflare's codes for visits from no one country. */
const UNPLACED: Record<string, string> = { XX: "Unknown", T1: "Tor" };

/** A country by name, where the code is one; otherwise as recorded. */
export function countryName(code: string): string {
  if (Object.hasOwn(UNPLACED, code)) return UNPLACED[code] ?? code;
  if (!/^[A-Z]{2}$/.test(code)) return code;
  try {
    return REGION.of(code) ?? code;
  } catch {
    return code;
  }
}

function visitsOf(n: number): string {
  return `${count(n)} ${n === 1 ? "visit" : "visits"}`;
}

/** The highest count in each of the map's five steps, on a log scale from 1 to the busiest country,
 * so that a country with a few visits is not lost beside one with thousands. */
export function mapSteps(max: number): number[] {
  return [1, 2, 3, 4, 5].map((k) => (k === 5 ? max : Math.floor((1 + max) ** (k / 5) - 1)));
}

/** A count's step on the map: 0 for none, else the first step whose highest count it doesn't pass. */
export function stepOf(visits: number, steps: number[]): number {
  if (visits <= 0) return 0;
  const i = steps.findIndex((hi) => visits <= hi);
  return i === -1 ? steps.length : i + 1;
}

/** The steps that hold any count, as the key names them: "1", "2–4", … */
function keyOf(steps: number[]): { step: number; label: string }[] {
  return steps.flatMap((hi, i) => {
    const lo = i === 0 ? 1 : (steps[i - 1] ?? 0) + 1;
    if (lo > hi) return [];
    return [{ step: i + 1, label: lo === hi ? count(lo) : `${count(lo)}–${count(hi)}` }];
  });
}

const PLACED = new Set(WORLD.countries.flatMap((c) => (c.code ? [c.code] : [])));

/** Every country on a map in the Equal Earth projection, shaded by its visits in five steps of one
 * hue; a country too small for the map is a dot, drawn only when it has visits. */
export const WorldMap: FC<{ countries: Bucket[] }> = ({ countries }) => {
  const visits = new Map(countries.map((c) => [c.value, c.visits]));
  const placed = countries.filter((c) => PLACED.has(c.value) && c.visits > 0);
  const offMap = countries.filter((c) => !PLACED.has(c.value) && c.visits > 0);
  const steps = mapSteps(Math.max(1, ...placed.map((c) => c.visits)));
  const busiest = placed[0];
  const many = placed.length === 1 ? "country" : "countries";
  const label = busiest
    ? `Map of visits by country: ${placed.length} ${many}, most from ${countryName(busiest.value)}, ${count(busiest.visits)}.`
    : "Map of visits by country: none.";
  const seen = (code: string | null): number => (code ? (visits.get(code) ?? 0) : 0);
  const shapes = WORLD.countries.filter((c) => c.d);
  const dots = WORLD.countries.filter((c) => c.at && seen(c.code) > 0);
  const title = (code: string | null, name: string) => {
    const n = seen(code);
    return `${code ? countryName(code) : name}: ${n ? visitsOf(n) : "no visits"}`;
  };
  return (
    <figure class="map">
      <svg viewBox={`0 0 ${WORLD.width} ${WORLD.height}`} role="img" aria-label={label}>
        {shapes.map((c) => (
          <path key={c.name} class={`land c${stepOf(seen(c.code), steps)}`} d={c.d}>
            <title>{title(c.code, c.name)}</title>
          </path>
        ))}
        {dots.map((c) => (
          <circle key={c.name} class={`dot c${stepOf(seen(c.code), steps)}`} cx={c.at?.[0]} cy={c.at?.[1]} r="4">
            <title>{title(c.code, c.name)}</title>
          </circle>
        ))}
      </svg>
      {busiest ? (
        <figcaption>
          <ul class="map-key" aria-label="Visits in each shade">
            {keyOf(steps).map((k) => (
              <li key={k.step}>
                <svg viewBox="0 0 22 10" aria-hidden="true">
                  <rect class={`c${k.step}`} width="22" height="10" />
                </svg>
                {k.label}
              </li>
            ))}
          </ul>
        </figcaption>
      ) : (
        <figcaption class="map-off">No visits from any country yet.</figcaption>
      )}
      {offMap.length > 0 && (
        <p class="map-off">
          Not on the map: {offMap.map((c) => `${countryName(c.value)} (${count(c.visits)})`).join(", ")}.
        </p>
      )}
      {countries.length > 10 && (
        <details class="raw">
          <summary>Show every country as a table</summary>
          <table class="days">
            <thead>
              <tr>
                <th scope="col">Country</th>
                <th scope="col" class="num">
                  Visits
                </th>
              </tr>
            </thead>
            <tbody>
              {countries.map((c) => (
                <tr key={c.value}>
                  <th scope="row">{countryName(c.value)}</th>
                  <td class="num">{count(c.visits)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </figure>
  );
};

/** One dimension of the visits: each value with its count, and a bar to the same scale under it. */
const Tally: FC<{ title: string; rows: Bucket[]; mono?: boolean; country?: boolean }> = ({ title, rows, mono, country }) => {
  const max = Math.max(1, ...rows.map((r) => r.visits));
  return (
    <section class="tally" aria-label={title}>
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p class="soft">No visits.</p>
      ) : (
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.value}>
                <th scope="row">
                  <span class="tally-name">
                    <span class={mono ? "lit" : undefined}>{country ? countryName(r.value) : r.value}</span>
                    {country && countryName(r.value) !== r.value && <span class="code lit">{r.value}</span>}
                  </span>
                  <svg class="tally-bar" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
                    <rect width={(r.visits / max) * 100} height="1" />
                  </svg>
                </th>
                <td class="num">{count(r.visits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
};

/** The visits: how many, by day, where from, then by referrer, device and browser. */
export const StatsView: FC<{ stats: VisitStats | null; error: string | null; inApp: boolean }> = ({ stats, error, inApp }) => {
  if (!stats) {
    return (
      <Note icon="alert" tone="warn">
        <p>{error ?? "Stats are not available."}</p>
      </Note>
    );
  }
  return (
    <div class="visits">
      {inApp && (
        <Note>
          <p>Opens in your mobile app aren't counted here.</p>
        </Note>
      )}
      <Card id="visits-by-day" title="Visits by day">
        <div class="card-body">
          <p class="lede">
            <Icon name="chart" />
            <span>
              <strong>{count(stats.visits)}</strong> {stats.visits === 1 ? "visit" : "visits"} from {stats.from} to {stats.to}
            </span>
          </p>
          <DailyColumns days={everyDay(stats.from, stats.to, stats.daily)} />
          <p class="hint">Counts are estimates. Country, referrer, device and browser come from the visitor and are unverified. Bots are excluded.</p>
        </div>
      </Card>
      <Card id="visits-by-country" title="Where they came from" class="where-card">
        <div class="card-body where">
          <WorldMap countries={stats.world} />
          <Tally title="Countries" rows={stats.countries} country />
        </div>
      </Card>
      <div class="tallies">
        <Card>
          <div class="card-body">
            <Tally title="Referrers" rows={stats.referrers} mono />
          </div>
        </Card>
        <Card>
          <div class="card-body">
            <Tally title="Devices" rows={stats.devices} />
          </div>
        </Card>
        <Card>
          <div class="card-body">
            <Tally title="Browsers" rows={stats.browsers} />
          </div>
        </Card>
      </div>
    </div>
  );
};
