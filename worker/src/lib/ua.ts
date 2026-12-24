// Coarse, fixed-vocabulary classification of visitors. See docs/decisions.md §7.
// Every value here comes from the visitor and can be forged.

import { parse } from "tldts";
import type { Platform } from "./mobile";

export type Device = "mobile" | "tablet" | "desktop" | "bot" | "other";
export type Browser = "chrome" | "safari" | "firefox" | "edge" | "opera" | "samsung" | "other";

/** Crawlers and previews, HTTP libraries, and the link previews of chat apps. */
const BOT_RES = [
  /bot|crawl|spider|slurp|preview|fetch|monitor|headless/i,
  /curl|wget|python|httpclient|okhttp|java\/|go-http/i,
  /facebookexternalhit|whatsapp|telegram|discord|skype|embedly|quora link/i,
];

export function classifyDevice(ua: string | null): Device {
  if (!ua) return "other";
  if (BOT_RES.some((re) => re.test(ua))) return "bot";
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return "mobile";
  if (/Windows|Macintosh|X11|Linux|CrOS/i.test(ua)) return "desktop";
  return "other";
}

/**
 * The phone system a visitor's own destination goes by, or null for everyone else: computers, bots
 * and link previews. Windows Phone names both systems and is neither. An iPad that asks for desktop
 * sites, as they do unless told otherwise, looks like a Mac.
 */
export function visitorPlatform(ua: string | null): Platform | null {
  if (!ua || /Windows Phone/i.test(ua) || BOT_RES.some((re) => re.test(ua))) return null;
  if (/iPhone|iPod|iPad/.test(ua)) return "ios";
  return /Android/.test(ua) ? "android" : null;
}

export function classifyBrowser(ua: string | null): Browser {
  if (!ua) return "other";
  if (/SamsungBrowser/i.test(ua)) return "samsung";
  if (/Edg(?:e|A|iOS)?\//i.test(ua)) return "edge";
  if (/OPR\/|Opera/i.test(ua)) return "opera";
  if (/Firefox\/|FxiOS/i.test(ua)) return "firefox";
  if (/Chrome\/|CriOS/i.test(ua)) return "chrome";
  if (/Safari\//i.test(ua)) return "safari";
  return "other";
}

/** The referrer's registrable domain, 'none' without a referrer, or 'other'. */
export function referrerDomain(referer: string | null): string {
  if (!referer) return "none";
  let host: string;
  try {
    host = new URL(referer).hostname;
  } catch {
    return "other";
  }
  // A public name only: a private one (nas.local, payroll.corp, printer.home.arpa) names a device or
  // a network, which visit counts must not keep.
  const p = parse(host);
  if (!p.isIcann || p.publicSuffix === "home.arpa") return "other";
  const domain = p.domain;
  return domain && /^[a-z0-9.-]{1,253}$/.test(domain) ? domain : "other";
}

export function countryCode(value: unknown): string {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value) ? value : "XX";
}
