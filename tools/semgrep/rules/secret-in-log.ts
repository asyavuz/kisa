// Fixture of secret-in-log.yaml. Never imported or run: Semgrep reads it.
declare const apiKey: string, keyHash: string, slug: string, link: { id: string; url: string; slug: string }, request: Request, appId: string;

export function cases(): void {
  // ok: kisa-secret-in-log
  console.log("key rotated");
  // ok: kisa-secret-in-log
  console.info("link created", link.id);
  // ok: kisa-secret-in-log
  console.warn(`app ${appId} suspended`);
  // ok: kisa-secret-in-log
  console.error("the slug was taken");

  // ruleid: kisa-secret-in-log
  console.log("key", apiKey);
  // ruleid: kisa-secret-in-log
  console.info(`hash ${keyHash}`);
  // ruleid: kisa-secret-in-log
  console.warn("created", link.url);
  // ruleid: kisa-secret-in-log
  console.error(`slug taken: ${slug}`);
  // ruleid: kisa-secret-in-log
  console.debug(request.headers.get("authorization"));
  // ruleid: kisa-secret-in-log
  console.log(link.slug);
  // ruleid: kisa-secret-in-log
  console.log("visit", new URL(request.url).pathname);
}
