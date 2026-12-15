# Kısa

Kısa (Turkish for "short"; `kisa` in identifiers) is a small URL shortener
that runs entirely on Cloudflare. Several of your apps share one short domain;
each app gets its own API keys, sees only its own links, and can link only to
the hosts you allow it.

- **Per-app keys:** each key is stored only as a SHA-256 hash and checked in
  constant time. Keys are limited to an allowlist of destination hosts.
- **Your own names:** generated slugs live at the root (`/x7k2p9q`), and each
  app's chosen slugs live under its own prefix (`/k/cv`). Administrators can
  also create root slugs (`/cv`).
- **Idempotent API:** sending the same create twice returns the same link,
  which makes retries and re-imports safe.
- **Sealed links:** for share links that act as secrets, the slug and URL are
  shown only in the response that creates them.
- **Admin panel** behind Cloudflare Access, with several administrators, each
  with one or more sign-in identities, and an audit log.
- **Visit counts** (country, referrer, device, browser) per app, opt-in, from
  Workers Analytics Engine. No IP addresses or paths are recorded.

Every installation is private to whoever deploys it: there is no shared
service. The design and its reasons are in
[docs/decisions.md](docs/decisions.md), and the review that shaped it is in
[docs/review-log.md](docs/review-log.md).

## How it works

```mermaid
flowchart LR
  visitor([Visitor]) -->|"GET /x7k2p9q"| short
  apps([Your apps]) -->|"Bearer key"| api
  people([Administrators]) --> access{{Cloudflare Access}} --> panel
  subgraph worker [One Cloudflare Worker]
    short["SHORT_HOST<br/>302 redirects only"]
    api["API_HOST<br/>/v1 API"]
    panel["ADMIN_HOST<br/>admin panel"]
  end
  short --> d1[(D1)]
  api --> d1
  panel --> d1
  short -. "one data point per visit" .-> ae[(Analytics Engine)]
  api -. stats .-> ae
  panel -. stats .-> ae
```

- One Worker answers on three host names, attached as Custom Domains, and
  dispatches strictly by host. Anything else gets `404`, and plain `http`
  gets `308` to `https`.
- **D1** is the only store. Every redirect reads it, so a change, expiry or
  deletion takes effect at once. There is no cache to go stale or poison.
- **The admin host** sits entirely behind one Cloudflare Access application.
  The Worker checks the Access token again on every request, as well as the
  identity provider, and then requires the email to belong to an active
  administrator.
- There are **no secrets to configure**. Keys are stored as hashes, and Access
  tokens are checked against Cloudflare's public keys.

## Repository layout

| Path | Contents |
| ---- | -------- |
| `worker/` | The Worker (TypeScript, Hono), D1 migrations, Wrangler config, tests and scripts |
| `openapi/kisa-v1.yaml` | The API contract |
| `clients/typescript/` | Typed TypeScript client (`kisa-client`) |
| `clients/python/` | Typed Python client (`kisa-client`, import `kisa`) |
| `docs/` | The design (`decisions.md`) and its review log |
| `.github/workflows/ci.yml` | Lint, type-checking and tests, and the clients against `wrangler dev` |

## Deploying your own installation

You need:
- a Cloudflare account, with a domain on Cloudflare for the short links;
- Node.js 22 or later;
- for the admin panel, Cloudflare Zero Trust, whose free plan is enough.

Kısa runs on the Workers Free plan; see [Limits and plans](#limits-and-plans).

### 1. Get the code

```sh
git clone <this repository> kisa && cd kisa
npm ci
npx wrangler login
```

### 2. Choose three host names

The examples use `short.example` for the short links:

| Variable | Example | Serves |
| -------- | ------- | ------ |
| `SHORT_HOST` | `short.example` | Redirects only |
| `API_HOST` | `api.short.example` | The API |
| `ADMIN_HOST` | `admin.short.example` | The admin panel |

**These host names must have no existing DNS records.** Wrangler creates the
records and certificates for Custom Domains when it deploys.

### 3. Create the database

```sh
cd worker
npx wrangler d1 create kisa
```

Note the `database_id` it prints.

### 4. Set up Cloudflare Access for the admin host

In Cloudflare One (Zero Trust):

1. **Team domain:** note your team domain, `<team>.cloudflareaccess.com`.
2. **Login methods:** add the identity providers you'll sign in with, such as
   Google or GitHub. Note each one's ID. It's the UUID in the address bar when
   you open the login method, and it's also returned by the
   `access/identity_providers` API.
3. **Application:** add a **self-hosted application** for the whole of
   `ADMIN_HOST`, with no path. Then:
   - under **Login methods**, allow only the identity providers you trust, and
     turn off sign-in through the Cloudflare One Client (WARP);
   - add a policy that **allows** the emails of your administrators, with a
     **Require** rule on **Login Methods** for the same providers;
   - note the application's **Audience (AUD) tag**.

Access decides who can reach the panel at all. Kısa then checks the token
again and requires the email to belong to one of its own administrators. When
you add an administrator in Kısa, also add their emails to the Access policy.

### 5. Write your configuration

```sh
cp wrangler.production.example.jsonc wrangler.production.jsonc
```

git ignores `wrangler.production.jsonc`. Fill in:
- the three hosts, both in `routes` and in `vars`;
- the `database_id`;
- `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, and `ACCESS_IDPS` (the identity provider
  IDs, comma-separated);
- `ADMIN_EMAILS`: the email or emails of the first owners.

Leave `workers_dev` and `preview_urls` set to `false`.

| Variable | Meaning |
| -------- | ------- |
| `SHORT_HOST` | Host of the short links |
| `SHORT_HOST_ALIASES` | Further hosts that serve the same links, comma-separated (for example an old domain) |
| `API_HOST`, `ADMIN_HOST` | Hosts of the API and of the panel |
| `ADMIN_EMAILS` | Used only for the very first sign-in: each listed email becomes an owner. Remove it afterwards |
| `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access application's AUD tag |
| `ACCESS_IDPS` | Allowed identity provider IDs, comma-separated |
| `HOME_URL` | Optional: where `https://SHORT_HOST/` redirects |
| `NOT_FOUND_URL` | Optional: where unknown links redirect, instead of a plain `404` |

If `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` or `ACCESS_IDPS` is empty, the admin host
answers with a configuration error instead of serving the panel.

### 6. Deploy

```sh
npm run deploy
```

This applies the D1 migrations to the remote database, then deploys the
Worker and attaches the Custom Domains. The Analytics Engine dataset
`kisa_visits` is created on its first write.

### 7. Sign in and create an app

1. Open `https://ADMIN_HOST/` and sign in through Access. The first sign-in by
   an email listed in `ADMIN_EMAILS` creates one owner for each listed email.
2. Remove `ADMIN_EMAILS` from the configuration and deploy again. The panel
   reminds you.
3. Create an app: its ID, name, prefix (1 to 4 characters, never reused) and
   whether to record visits.
4. Create a key for it with the hosts it may link to. **Copy the key now: it
   is shown only once.** Allow only hosts you control. A host with an open
   redirect, or with user uploads, would let anyone with the key put your
   short domain in front of anything.

```sh
curl https://api.short.example/v1/links \
  -H "Authorization: Bearer $KISA_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com/some/long/page"}'
```

### 8. Add a WAF rate-limiting rule

Nothing inside the Worker can stop requests from being counted against the
daily limits (below). In the zone's **Security → WAF → Rate limiting rules**,
add a rule that blocks an IP address for 10 seconds when it makes more than,
say, 100 requests in 10 seconds.

On the Free plan:
- the rule can match only on the path;
- it counts per IP over 10 seconds;
- it applies to every host in the zone, including the API and admin hosts.

Pro and above can limit it to the short host. A WAF rule acts before the
Worker, but Cloudflare doesn't document whether requests it blocks still
count as Workers requests.

## Using the API

The contract is [openapi/kisa-v1.yaml](openapi/kisa-v1.yaml), and the full
semantics are in [docs/decisions.md](docs/decisions.md) §3–5.

| Call | Does |
| ---- | ---- |
| `GET /v1/me` | The key and its app (ID, prefix, allowed hosts), and Kısa's version |
| `POST /v1/links` | Create a link; `201` if new, `200` if an identical one exists |
| `POST /v1/links/batch` | Create 1 to 20 links, with one result each |
| `GET /v1/links` | The app's links, newest first, paged, optionally by origin |
| `GET /v1/links/{id}`, `GET /v1/links/by-slug/{slug}` | One link |
| `PATCH /v1/links/{id}` | Change the URL, expiry or note |
| `DELETE /v1/links/{id}` | Delete a link |
| `POST /v1/links/rewrite-origin` | Move links from one origin to another, 200 at a time |
| `GET /v1/stats`, `GET /v1/links/{id}/stats` | Visit counts, for apps with analytics on |

Errors are RFC 9457 problem details, each with a stable `code`, such as
`host_not_allowed`, `slug_taken` or `rate_limited`. Each key may make 120
requests a minute. Batch, rewrite and stats calls are also limited to 10 a
minute.

The [TypeScript](clients/typescript/README.md) and
[Python](clients/python/README.md) clients wrap all of this. They aren't
published to npm or PyPI; install them from this repository.

## Administration

- **Administrators** (Administrators page, owners only):
  - Add a person with a name, a role (`owner` or `admin`) and the emails they
    sign in with. Admins can do everything except manage administrators.
  - An owner can't disable or demote themselves, or remove the identity
    they're signed in with.
  - Nothing can leave the installation without an active owner who can sign in.
  - Each person's entry lists the apps and active keys they created. When you
    disable someone, revoke any of their keys you don't trust.
- **Keys:** shown once when created. Revoke them, edit their allowed hosts or
  rotate them in the app's page.
- **Suspending an app** stops its keys at once. Its links keep redirecting.
- **Links:** create, edit or delete any app's links, including root slugs.
  Find a link by its exact slug or ID. Sealed links show only their ID and
  origin.
- **Audit log:** every change, with who made it and the email they used. A
  deleted link can be restored from its `link.delete` entry, unless it was
  sealed.

## Operations

### Upgrading

```sh
git pull               # or check out a release tag, such as v0.2.0
npm ci
npm test
cd worker && npm run deploy
```

Migrations run before the new Worker is deployed. They only add things, so the
running Worker keeps working against the new schema in between. Read
`CHANGELOG.md` before you upgrade. The admin panel and `GET /v1/me` show the
version that is running.

### Versions

The Worker, both clients and the OpenAPI document share one version, with
[semantic versioning](https://semver.org/):
- a **patch** (0.1.1) fixes behaviour and changes no request or response;
- a **minor** version (0.2.0) adds things: fields, endpoints, options. Clients
  of the same major version keep working;
- a **major** version (1.0.0) removes or changes something that clients use.
  Until 1.0.0, a minor version may do that too, and the changelog says so.

`make version` prints it. To release, describe the changes under
`[Unreleased]` in `CHANGELOG.md`, then run `make release VERSION=x.y.z` on a
clean `main`. It sets the version everywhere, dates the changelog, runs
`make check`, commits and makes the tag `vx.y.z`. It pushes nothing. The
clients aren't published to npm or PyPI: apps install them from the repository
at that tag.

### Rotating a key

1. In the app's page, choose **Rotate**. You get a new key with the same label
   and hosts. The old key keeps working.
2. Deploy the new key to the app.
3. Check that the new key's **Last used** time is moving, and the old key's
   has stopped.
4. **Revoke** the old key.

### Changing the short domain

Printed labels and saved links use the old domain, so keep it working:

1. Add the new host to `routes`, and make it `SHORT_HOST`.
2. Move the old host to `SHORT_HOST_ALIASES`, keeping its route.
3. Deploy.

Keep the alias for as long as anything printed with it exists.

### Restoring the database with Time Travel

D1 keeps 30 days of history (7 on the Free plan). A restore also brings back
keys you have revoked since then, so first save the changes that must survive.

1. **Before restoring**, export the audit rows written after the restore point
   (`<ms>` is the restore point in milliseconds since the epoch):

   ```sh
   npx wrangler d1 execute DB --remote -c wrangler.production.jsonc --json --command \
     "SELECT * FROM audit_log WHERE at > <ms> AND action IN ('key.revoke', 'admin.disable', 'app.suspend', 'link.delete')" > after-restore-point.json
   ```

2. Restore:

   ```sh
   npx wrangler d1 time-travel restore kisa --timestamp=<ISO 8601 time> -c wrangler.production.jsonc
   ```

3. Apply the exported changes again in the panel: revoke the keys, disable the
   administrators, suspend the apps and delete the links.

Apps can then repeat their creates. Creates are idempotent, so this is safe.

### Recovering a lost owner

If nobody can sign in as an owner any more, run:

```sh
cd worker
node scripts/recover-owner.mjs --email you@example.com --name "Your Name" --remote        # shows the SQL
node scripts/recover-owner.mjs --email you@example.com --name "Your Name" --remote --yes  # applies it
```

This makes the person who signs in with that email an active owner, creating
them if needed, and writes an `admin.recover` row to the audit log. Make sure
the email is also allowed by the Access policy.

### Logs and privacy

Kısa doesn't write log lines with paths, URLs or keys, and Workers invocation
logs are off. However, **anyone on your Cloudflare account can watch live
requests, including short paths and query strings, with `wrangler tail`**. Give
account access only to people you'd trust with your links.

### Limits and plans

The Workers Free plan's daily limits reset at 00:00 UTC:
- 100,000 Worker requests;
- 5 million D1 rows read and 100,000 written;
- 100,000 Analytics Engine writes and 10,000 queries.

**Anyone can use up the 100,000 requests a day**, for example by requesting
short links in a loop. When that happens, every link shows Cloudflare's
error 1027 until midnight UTC. For family or personal use that's unlikely,
and the WAF rule makes it harder.

If it happens, or your traffic grows towards the limits, move to Workers Paid
(USD 5 a month). It removes the daily limits, takes minutes, and needs no
change to Kısa.

## Development

```sh
npm ci
cd worker
npm run seed:dev   # creates the local database and prints an API key for app 'demo'
npm run dev        # wrangler dev on http://localhost:8787
```

Locally, the hosts are `short.localhost`, `api.localhost` and
`admin.localhost`. Chrome, Edge and Firefox send `*.localhost` to your own
machine (with curl, use `--resolve` or a `Host` header):
- open `http://admin.localhost:8787/`. With a fresh local database,
  `DEV_ADMIN_EMAIL` (`dev@example.com`) signs you in as the first owner,
  without Access. This works only when `ADMIN_HOST` is a `.localhost` name;
- call the API at `http://api.localhost:8787/v1/…` with the seeded key;
- try redirects at `http://short.localhost:8787/…`.

Stats aren't available locally: the analytics SQL binding isn't simulated.

To run the clients' integration tests against a local server, from the
repository root:

```sh
(cd worker && npx wrangler dev --local-upstream api.localhost --port 8787) &
KISA_BASE_URL=http://127.0.0.1:8787 KISA_API_KEY=<seeded key> npm test --workspace clients/typescript
(cd clients/python && KISA_BASE_URL=http://127.0.0.1:8787 KISA_API_KEY=<seeded key> uv run pytest tests/test_integration.py)
```

`--local-upstream` makes every request look as if it came to `api.localhost`.

### Checks

```sh
make install        # the locked dependencies of every part
make check          # lint, format and type checks, and every test that needs no server
make audit          # Semgrep, Trivy, licences, ShellCheck, actionlint and zizmor (needs Docker)
make help           # every target
```

The Worker's tests run inside the Workers runtime with
`@cloudflare/vitest-plugin`, against a real local D1. They use doubles for
rate limiters, Analytics Engine, Access keys and `ctx.access`, and they cover:
- authentication and app isolation;
- idempotency and races between check and write;
- sealed-link leaks;
- redirects;
- Access token checks and resource isolation;
- owner safeguards;
- the deployed Wrangler settings.

The static checks run from container images pinned by digest in
`tools/<tool>/Dockerfile`, without network where they can. Kısa's own Semgrep
rules (`tools/semgrep/rules`) keep values out of SQL text and secrets, paths
and URLs out of log lines. Licences must be on the list in
`tools/licences.toml`, or be a named exception with its reason.

CI runs the checks and tests on every push, then runs both clients against a
seeded `wrangler dev`.

#### SonarQube and the git hooks

The hooks hold every commit and push to a SonarQube quality gate: no bug, no
vulnerability, no open issue, at most 3% duplicated lines, and at least 80%
coverage of new code. They need a SonarQube server of your own and Docker.

1. Put the server's address in `.env` (see `.env.example`), and export a scan
   token as `SONAR_TOKEN` in your shell.
2. Once, with the token of a SonarQube administrator on stdin:
   `make sonar-setup`. It creates the project `kisa`, its gate and its rule
   profiles, and stores nothing.
3. `make hooks`. Then before each commit, the staged files are checked and
   scanned; before each push, the static checks, every test with coverage and
   the scan with coverage run on the commit being pushed.

Don't bypass a hook with `--no-verify`. A rule is waived only in
`sonar-project.properties`, `tools/licences.toml`, the rule's own comment, or
an issue accepted on the SonarQube server, always with the reason, and with
the owner's agreement. The waivers so far:

- **docker:S8431**, on the server, for the six images in `tools/`. Each is
  pinned by tag and digest, because Dependabot updates both together and
  follows the tag's release line. A project created again with
  `make sonar-setup` needs them accepted again.
- **S301** (`noqa`) in `clients/python/tests/test_models.py`: the test
  unpickles a `KisaError` it pickled itself, to check that errors survive
  pickling.

## Licence

Apache License, Version 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
