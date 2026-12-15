import { describe, expect, it } from "vitest";
import { randomFrom, SLUG_ALPHABET } from "../src/lib/encoding";
import { generateKey, keyMatches, parseKeyId } from "../src/lib/keys";
import { normaliseSlug, parseShortPath } from "../src/lib/paths";
import { classifyBrowser, classifyDevice, countryCode, referrerDomain } from "../src/lib/ua";
import { checkDestination, formatAllowEntry, parseAllowEntry, parseOrigin, urlAllowed } from "../src/lib/urls";

const own = new Set(["s.example.test", "api.example.test", "admin.example.test"]);

function allow(...entries: string[]) {
  return entries.map((e) => {
    const parsed = parseAllowEntry(e, own);
    if (!parsed) throw new Error(`bad entry ${e}`);
    return parsed;
  });
}

describe("short paths", () => {
  it("accepts one or two segments and lower-cases ASCII only", () => {
    expect(parseShortPath("/x7k2p9q")).toBe("x7k2p9q");
    expect(parseShortPath("/K/Hello-World/")).toBe("k/hello-world");
    expect(parseShortPath("/a/b/c")).toBeNull();
    expect(parseShortPath("/")).toBeNull();
    expect(parseShortPath("/a%2Fb")).toBeNull();
    expect(parseShortPath("/caf%C3%A9")).toBeNull();
    expect(parseShortPath(`/${"a".repeat(65)}`)).toBeNull();
    expect(parseShortPath("//x")).toBeNull();
  });

  it("normalises slugs", () => {
    expect(normaliseSlug("Hello-1")).toBe("hello-1");
    expect(normaliseSlug("héllo")).toBeNull();
    expect(normaliseSlug("")).toBeNull();
    expect(normaliseSlug("a_b")).toBeNull();
  });

  it("generates slugs from the unambiguous alphabet", () => {
    for (let i = 0; i < 50; i++) {
      const s = randomFrom(SLUG_ALPHABET, 7);
      expect(s).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{7}$/);
    }
  });
});

describe("keys", () => {
  it("have the documented format and verify only the right secret", async () => {
    const k = await generateKey();
    expect(k.key).toMatch(/^kisa_[a-z2-7]{12}_[0-9A-Za-z]{43}$/);
    expect(parseKeyId(k.key)).toBe(k.id);
    expect(k.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await keyMatches(k.key, k.hash)).toBe(true);
    const other = `${k.key.slice(0, -1)}${k.key.endsWith("A") ? "B" : "A"}`;
    expect(await keyMatches(other, k.hash)).toBe(false);
    expect(await keyMatches(k.key, null)).toBe(false);
    expect(parseKeyId("kisa_short_x")).toBeNull();
  });
});

describe("destinations", () => {
  const ok = (url: string, a = allow("example.com")) => checkDestination(url, own, a);

  it("accepts https URLs on allowed hosts", () => {
    const r = ok("https://example.com/a?b=c#d");
    expect(r.ok && r.value).toEqual({ href: "https://example.com/a?b=c#d", origin: "https://example.com", host: "example.com" });
  });

  it("strips one trailing dot from the host", () => {
    const r = ok("https://example.com./x");
    expect(r.ok && r.value.href).toBe("https://example.com/x");
  });

  it.each([
    "ftp://example.com/",
    "javascript:alert(1)",
    "https://user:pw@example.com/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://localhost/",
    "https://example.com\\@evil.com/",
    "https://exa mple.com/",
    "https://example.com/\u0000",
    "https://s.example.test/loop",
    "/relative",
    `https://example.com/${"a".repeat(2048)}`,
  ])("rejects %s", (url) => {
    const r = ok(url, allow("example.com"));
    expect(r.ok).toBe(false);
  });

  it("refuses hosts outside the allowlist", () => {
    expect(ok("https://evil.com/")).toEqual({ ok: false, reason: "host_not_allowed" });
    expect(ok("https://sub.example.com/")).toEqual({ ok: false, reason: "host_not_allowed" });
    expect(ok("https://example.com:8443/")).toEqual({ ok: false, reason: "host_not_allowed" });
  });

  it("allows http only for http entries, which also allow https", () => {
    expect(ok("http://example.com/").ok).toBe(false);
    expect(ok("http://example.com/", allow("http://example.com")).ok).toBe(true);
    expect(ok("https://example.com/", allow("http://example.com")).ok).toBe(true);
  });

  it("matches wildcards on subdomains only", () => {
    const a = allow("*.example.org");
    expect(ok("https://a.example.org/", a).ok).toBe(true);
    expect(ok("https://a.b.example.org/", a).ok).toBe(true);
    expect(ok("https://example.org/", a).ok).toBe(false);
    expect(ok("https://badexample.org/", a).ok).toBe(false);
  });

  it("lets administrators link anywhere that is otherwise valid", () => {
    expect(checkDestination("http://anything.example:8080/x", own, null).ok).toBe(true);
    expect(checkDestination("https://127.0.0.1/", own, null).ok).toBe(false);
  });
});

describe("allowlist entries", () => {
  it.each([
    ["example.com", "example.com"],
    ["EXAMPLE.com", "example.com"],
    ["https://example.com:443", "example.com"],
    ["http://example.com:80", "http://example.com"],
    ["example.com:8443", "example.com:8443"],
    ["*.example.org", "*.example.org"],
    ["bücher.example", "xn--bcher-kva.example"],
  ])("parses %s", (raw, formatted) => {
    const e = parseAllowEntry(raw, own);
    expect(e && formatAllowEntry(e)).toBe(formatted);
  });

  it.each(["com", "*.com", "co.uk", "*.co.uk", "*.github.io", "github.io", "localhost", "127.0.0.1", "s.example.test", "example.com/path", "*.*.example.com", "example.com:0", "example.com:70000"])(
    "rejects %s",
    (raw) => {
      expect(parseAllowEntry(raw, own)).toBeNull();
    },
  );

  it("checks stored URLs against the current list", () => {
    expect(urlAllowed(allow("example.com"), "https://example.com/x")).toBe(true);
    expect(urlAllowed(allow("other.com"), "https://example.com/x")).toBe(false);
  });
});

describe("origins", () => {
  it("accepts bare origins only", () => {
    expect(parseOrigin("https://example.com")).toBe("https://example.com");
    expect(parseOrigin("https://example.com/")).toBe("https://example.com");
    expect(parseOrigin("https://example.com:8443")).toBe("https://example.com:8443");
    expect(parseOrigin("https://example.com/x")).toBeNull();
    expect(parseOrigin("https://example.com/?")).toBeNull();
    expect(parseOrigin("https://u@example.com")).toBeNull();
    expect(parseOrigin("https://example.com.")).toBeNull();
    expect(parseOrigin("https://10.0.0.1")).toBeNull();
    expect(parseOrigin("ftp://example.com")).toBeNull();
  });
});

describe("visit dimensions", () => {
  it("classifies user agents coarsely", () => {
    expect(classifyDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 Safari/604.1")).toBe("mobile");
    expect(classifyDevice("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe("tablet");
    expect(classifyDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15")).toBe("desktop");
    expect(classifyDevice("Googlebot/2.1 (+http://www.google.com/bot.html)")).toBe("bot");
    expect(classifyDevice(null)).toBe("other");
    expect(classifyBrowser("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("edge");
    expect(classifyBrowser("Mozilla/5.0 (Windows NT 10.0; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("firefox");
  });

  it("reduces referrers to a registrable domain", () => {
    expect(referrerDomain("https://www.news.example.co.uk/a/b?c")).toBe("example.co.uk");
    expect(referrerDomain(null)).toBe("none");
    expect(referrerDomain("not a url")).toBe("other");
  });

  it("falls back to XX for unknown countries", () => {
    expect(countryCode("GB")).toBe("GB");
    expect(countryCode(undefined)).toBe("XX");
    expect(countryCode("<script>")).toBe("XX");
  });
});
