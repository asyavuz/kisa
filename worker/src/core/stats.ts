// Visit statistics from Analytics Engine, through the analytics SQL binding.
// See docs/decisions.md §4 ("Stats") and §7.
//
// Data points: index1 = link ID; blob1 = app ID, blob2 = country,
// blob3 = referrer domain, blob4 = device, blob5 = browser.
// The binding already weights COUNT(*) for sampling.

export const DATASET = "kisa_visits";
const DAY = 86_400_000;
export const MAX_RANGE_DAYS = 90;

export interface StatsRange {
  from: string;
  to: string;
  start: number;
  end: number;
}

export interface Bucket {
  value: string;
  visits: number;
}

export interface Stats {
  analytics: true;
  from: string;
  to: string;
  visits: number;
  daily: { date: string; visits: number }[];
  countries: Bucket[];
  referrers: Bucket[];
  devices: Bucket[];
  browsers: Bucket[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseDate(s: string): number | null {
  if (!DATE_RE.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s ? null : t;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Parses from/to (inclusive UTC dates). Defaults to the last 30 days; with only
 * `to`, to the 30 days ending then, but never further back than allowed.
 */
export function parseRange(from: string | null, to: string | null, now: number): { ok: true; range: StatsRange } | { ok: false; error: string } {
  const today = Math.floor(now / DAY) * DAY;
  const end = to === null ? today : parseDate(to);
  const earliest = today - (MAX_RANGE_DAYS - 1) * DAY;
  const start = from === null ? Math.max((end ?? today) - 29 * DAY, earliest) : parseDate(from);
  const refuse = (error: string) => ({ ok: false as const, error });
  if (end === null || start === null) return refuse("from and to must be dates in the form YYYY-MM-DD");
  if (start > end) return refuse("from must not be after to");
  if (start < earliest) return refuse("from may be at most 89 days ago");
  if (end > today) return refuse("to must not be in the future");
  return { ok: true, range: { from: day(start), to: day(end), start, end: end + DAY } };
}

type Dimension = "blob2" | "blob3" | "blob4" | "blob5";

/** The visits of an app, or of one of its links, in a range: the FROM clause and its parameters. */
function scope(appId: string, linkId: string | null, range: StatsRange, includeBots: boolean): { from: string; params: Record<string, string> } {
  const where = [
    "timestamp >= $start",
    "timestamp < $end",
    "blob1 = $app",
    ...(linkId === null ? [] : ["index1 = $link"]),
    ...(includeBots ? [] : ["blob4 <> 'bot'"]),
  ].join(" AND ");
  const params: Record<string, string> = {
    start: new Date(range.start).toISOString(),
    end: new Date(range.end).toISOString(),
    app: appId,
    ...(linkId === null ? {} : { link: linkId }),
  };
  return { from: `FROM events.analyticsEngine.${DATASET} WHERE ${where}`, params };
}

/** Every country the visits came from, busiest first, for the panel's map: the stats name only ten. */
export async function queryCountries(sql: AnalyticsSQLBinding, appId: string, linkId: string | null, range: StatsRange): Promise<Bucket[]> {
  const { from, params } = scope(appId, linkId, range, false);
  const r = await sql.query<{ value: string | number; visits: string | number }>({
    query: `SELECT blob2 AS value, COUNT(*) AS visits ${from} GROUP BY value ORDER BY visits DESC LIMIT 300`,
    params,
  });
  return r.data.map((d) => ({ value: String(d.value), visits: Math.round(Number(d.visits)) })).filter((b) => b.visits > 0);
}

export async function queryStats(
  sql: AnalyticsSQLBinding,
  appId: string,
  linkId: string | null,
  range: StatsRange,
  includeBots: boolean,
): Promise<Stats> {
  const { from, params } = scope(appId, linkId, range, includeBots);

  const top = async (dim: Dimension): Promise<Bucket[]> => {
    const r = await sql.query<{ value: string | number; visits: string | number }>({
      query: `SELECT ${dim} AS value, COUNT(*) AS visits ${from} GROUP BY value ORDER BY visits DESC LIMIT 11`,
      params,
    });
    // Eleven, so that ten named values remain when a real "other" is among them.
    return r.data.map((d) => ({ value: String(d.value), visits: Math.round(Number(d.visits)) }));
  };

  const [total, daily, countries, referrers, devices, browsers] = await Promise.all([
    sql.query<{ visits: string | number }>({ query: `SELECT COUNT(*) AS visits ${from}`, params }),
    sql.query<{ day: string | number; visits: string | number }>({
      query: `SELECT toStartOfDay(timestamp) AS day, COUNT(*) AS visits ${from} GROUP BY day ORDER BY day`,
      params,
    }),
    top("blob2"),
    top("blob3"),
    top("blob4"),
    top("blob5"),
  ]);
  const visits = Math.round(Number(total.data[0]?.visits ?? 0));
  // The visits beyond the top values go in one "other" entry, last. A real value "other" (such as
  // unreadable referrers) among the top ones joins it, so the list never has two.
  const withOther = (rows: Bucket[]): Bucket[] => {
    const named = rows.filter((r) => r.value !== "other").slice(0, 10);
    const own = rows.find((r) => r.value === "other")?.visits ?? 0;
    // Sampled counts can make the total a little less than the rows' sum: keep a real "other" whole.
    const rest = Math.max(visits - named.reduce((n, r) => n + r.visits, 0), own);
    return rest > 0 ? [...named, { value: "other", visits: rest }] : named;
  };
  return {
    analytics: true,
    from: range.from,
    to: range.to,
    visits,
    daily: daily.data.map((d) => ({ date: String(d.day).slice(0, 10), visits: Math.round(Number(d.visits)) })),
    countries: withOther(countries),
    referrers: withOther(referrers),
    devices: withOther(devices),
    browsers: withOther(browsers),
  };
}
