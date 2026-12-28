<img src="docs/images/banner.png" alt="Kısa: one short domain for all your apps, on your own Cloudflare account. On a line of points joined by short arcs, a vermilion arc joins the short link short.example/p/summer to the long address it stands for. Beside it, the admin panel on a computer and on a phone.">

# Kısa

Kısa (Turkish for "short"; `kisa` in identifiers) is a small URL shortener
that runs entirely on Cloudflare. Several of your apps share one short domain;
each app gets its own API keys, sees only its own links, and can link only to
the hosts you allow it. Its links can open your iPhone and Android apps, too.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/asyavuz/kisa)

- **Per-app keys:** each key is stored only as a SHA-256 hash and checked in
  constant time. Keys are limited to an allowlist of destination hosts.
- **Opens your mobile apps:** a short link, scanned or tapped, can open your
  iPhone or Android app directly (Universal Links and Android App Links). Kısa
  serves the two files phones check, on your own domain, for up to 20 mobile
  apps in each app: [Opening links in a mobile app](#opening-links-in-a-mobile-app).
- **A destination for each device:** phones without the app can go to its store
  page, set once for all its links, and any link can have its own URL for iPhone
  and for Android:
  [Different destinations](#different-destinations-for-iphone-and-android).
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
service. The full specification is in [docs/spec.md](docs/spec.md).

## The admin panel

The panel is at `ADMIN_HOST`, behind Cloudflare Access. It works on a phone,
and its dark theme follows your system's.

<img src="docs/images/apps-and-administrators.png" alt="Two pages of the panel. Apps: an ink sidebar with the Kısa wordmark over a field of short arcs, and six apps as cards, each with its own emblem of arcs, its prefix, its number of links and active keys, whether visits are recorded, and whether it is suspended. Administrators: each person as a card with their role, the emails they sign in with and when they last signed in, and the apps they created.">

Your apps, each with its own emblem or an icon you choose, and the administrators, with the emails
they sign in with.

<img src="docs/images/links-and-keys.png" alt="An app's Links tab, with tabs for Links, Keys, Visits and Settings, search by slug or origin, and a table of short links with their destinations, notes, expiry and creation date. Beside it, the same app's Keys tab in the dark theme: the API base URL to copy, then each key as a card with its allowed hosts, last use and creator, and buttons to edit its hosts, rotate it or revoke it.">

An app's links, and its keys in the dark theme.

<img src="docs/images/visits.png" alt="An app's Visits tab with sample numbers: a column chart of visits by day over 30 days, then a world map shading each country by its visits in five steps, with a key, and the countries listed beside it.">

An app's visits by day and on a world map, with its referrers, devices and
browsers further down (sample numbers).

<img src="docs/images/dialog-and-audit.png" alt="A link's page with the Edit link dialog open: the destination URL, the URLs for iPhone and Android, whether to keep the current expiry, a new expiry and the note, with Cancel and Save changes. Beside it, the audit log as a timeline by day: each change with its time, who made it, what changed, and Restore for a deleted link.">

Editing a link happens in a dialog. The audit log keeps every change, who made
it and with which email.

<img src="docs/images/phones.png" alt="The panel on three phones: the Apps page, with the band of arcs at the top and the apps as cards; an app's visits on a world map, in the dark theme; and an app's links, with search and a filter by origin.">

On a phone.

## How it works

```mermaid
flowchart LR
  visitor([Visitor]) -->|"GET /x7k2p9q"| short
  apps([Your apps]) -->|"Bearer key"| api
  people([Administrators]) --> access{{Cloudflare Access}} --> panel
  subgraph worker [One Cloudflare Worker]
    short["SHORT_HOST<br/>302 redirects"]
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
| `docs/` | The specification (`spec.md`), the panel's screenshots and the README's pictures |
| `wrangler.jsonc`, `package.json` | What the Deploy to Cloudflare button deploys, and its `npm run deploy` |
| `.github/workflows/ci.yml` | Lint, type-checking and tests, and the clients against `wrangler dev` |
| `SECURITY.md` | How to report a vulnerability |

## Install

You need:
- a Cloudflare account, with a domain on Cloudflare for the short links;
- for the admin panel, Cloudflare Zero Trust, whose free plan is enough;
- to deploy by hand, Node.js 22 or later.

Kısa runs on the Workers Free plan; see [Limits and plans](#limits-and-plans).
There are two ways to install it. Both end with the same Worker.

### With the Deploy to Cloudflare button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/asyavuz/kisa)

1. **Choose the button.** Cloudflare asks you to sign in, then:
   - copies this repository into a new one on your GitHub or GitLab account;
   - creates the D1 database `kisa`;
   - deploys with `npm run deploy`, which applies the database migrations
     and then deploys the Worker;
   - deploys again on every push to your new repository (Workers Builds).

   Kısa doesn't answer anywhere yet: it serves only on custom domains, never
   on `workers.dev`.

   Make the new repository private: its configuration names your hosts and
   the first owners' emails. In the Worker's **Settings → Builds**, turn off
   builds for branches other than the production branch, so a branch, such as
   one Dependabot opens, can't run its code with your build's access.
2. **Choose three host names** as in [step 2 below](#2-choose-three-host-names).
3. **Write them into `wrangler.jsonc`** in your new repository, which is
   now the source of truth for the configuration:
   - set `SHORT_HOST`, `API_HOST` and `ADMIN_HOST` in `vars`, and
     `ADMIN_EMAILS` to the emails of the first owners;
   - attach the hosts as Custom Domains, next to `vars`:

     ```jsonc
     "routes": [
       { "pattern": "s.example.com", "custom_domain": true },
       { "pattern": "api.s.example.com", "custom_domain": true },
       { "pattern": "admin.s.example.com", "custom_domain": true }
     ],
     ```

   Commit and push: the push deploys Kısa on those hosts.
4. **Set up Cloudflare Access** as in [step 4 below](#4-set-up-cloudflare-access-for-the-admin-host),
   then set `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ACCESS_IDPS` in
   `wrangler.jsonc` and push again. Until then the admin host answers with a
   configuration error.
5. Carry on from [step 7, Sign in and create an app](#7-sign-in-and-create-an-app),
   and add the [WAF rule of step 8](#8-add-a-waf-rate-limiting-rule).

Set the variables in `wrangler.jsonc`, not in the dashboard: each deploy
writes the values in the file. The descriptions of the variables are in
`package.json`, under `cloudflare.bindings`.

### By hand

#### 1. Get the code

```sh
git clone <this repository> kisa && cd kisa
npm ci
npx wrangler login
```

#### 2. Choose three host names

The examples use `short.example` for the short links:

| Variable | Example | Serves |
| -------- | ------- | ------ |
| `SHORT_HOST` | `short.example` | Redirects, and the two files that name your mobile apps |
| `API_HOST` | `api.short.example` | The API |
| `ADMIN_HOST` | `admin.short.example` | The admin panel |

**These host names must have no existing DNS records.** Wrangler creates the
records and certificates for Custom Domains when it deploys.

#### 3. Create the database

```sh
cd worker
npx wrangler d1 create kisa
```

Note the `database_id` it prints.

#### 4. Set up Cloudflare Access for the admin host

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

#### 5. Write your configuration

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
| `ADMIN_EMAILS` | Used only for the very first sign-in: each listed email becomes an owner. Set it to `""` afterwards |
| `ACCESS_TEAM_DOMAIN` | `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access application's AUD tag |
| `ACCESS_IDPS` | Allowed identity provider IDs, comma-separated |
| `HOME_URL` | Optional: where `https://SHORT_HOST/` redirects. Unset, `/` answers as an unknown link |
| `NOT_FOUND_URL` | Optional: where unknown links redirect, instead of a plain `404` |

If `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` or `ACCESS_IDPS` is empty, the admin host
answers with a configuration error instead of serving the panel.

#### 6. Deploy

```sh
npm run deploy
```

This applies the D1 migrations to the remote database, then deploys the
Worker and attaches the Custom Domains. The Analytics Engine dataset
`kisa_visits` is created on its first write.

#### 7. Sign in and create an app

1. Open `https://ADMIN_HOST/` and sign in through Access. The first sign-in by
   an email listed in `ADMIN_EMAILS` creates one owner for each listed email.
2. Set `ADMIN_EMAILS` to `""` in the configuration and deploy again. The panel
   reminds you. Deleting the line isn't enough: deploys keep variables that
   the file no longer names (`keep_vars`), so the old value would stay.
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

#### 8. Add a WAF rate-limiting rule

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
semantics are in [docs/spec.md](docs/spec.md) §3–5.

| Call | Does |
| ---- | ---- |
| `GET /v1/me` | The key and its app (ID, prefix, allowed hosts), and Kısa's version |
| `POST /v1/links` | Create a link; `201` if new, `200` if an identical one exists |
| `POST /v1/links/batch` | Create 1 to 20 links, with one result each |
| `GET /v1/links` | The app's links, newest first, paged, optionally by origin |
| `GET /v1/links/{id}`, `GET /v1/links/by-slug/{slug}` | One link |
| `PATCH /v1/links/{id}` | Change the destinations, expiry or note |
| `DELETE /v1/links/{id}` | Delete a link |
| `POST /v1/links/rewrite-origin` | Move links from one origin to another, 200 at a time |
| `GET /v1/stats`, `GET /v1/links/{id}/stats` | Visit counts, for apps with analytics on |

Errors are RFC 9457 problem details, each with a stable `code`, such as
`host_not_allowed`, `slug_taken` or `rate_limited`. Each key may make 120
requests a minute. Batch, rewrite and stats calls are also limited to 10 a
minute.

The [TypeScript](clients/typescript/README.md) and
[Python](clients/python/README.md) clients wrap all of this. They aren't
published to npm or PyPI; install them from this repository. A package called
`kisa-client` on either registry is someone else's.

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
  rotate them in the app's **Keys** tab, which also has the API address to copy.
- **An app's name, icon and visits:** on its **Settings** tab, rename it, choose a
  picture to show in the panel instead of its emblem, and switch the recording
  of visits on or off.
- **Suspending an app** stops its keys at once. Its links keep redirecting.
- **Deleting an app** stops its links and its keys at once, and can't be undone.
  Its ID and prefix can't be used again.
- **Mobile apps:** on an app's **Settings** tab, name the iPhone and Android apps
  that open its links. See [Opening links in a mobile app](#opening-links-in-a-mobile-app).
- **Links:** create, edit or delete any app's links, including root slugs.
  Find a link by its exact slug or ID. Sealed links show only their ID and
  origin. A link can have its own URL for iPhone and for Android.
- **Audit log:** every change, with who made it and the email they used. A
  deleted link can be restored from its `link.delete` entry, unless it was
  sealed or its app has been deleted. Every administrator, not only owners, can
  read it, and so sees the others' sign-in emails.

### Opening links in a mobile app

A phone can open a short link, scanned or tapped, straight in your app: what
Apple calls Universal Links and Android calls App Links, or deep links. Kısa
tells phones which apps may do that, and for which links.

1. In the panel, open the app's **Settings** tab and add the mobile app:
   - **iPhone:** the team ID and bundle ID, such as `ABCDE12345.com.example.app`;
   - **Android:** the package name and the SHA-256 fingerprint of its signing
     certificate. If Google Play signs the app, copy it from the Play Console.
2. Give the slug patterns that open it. `?` stands for one character, so for the
   prefix `k` the pattern `?????` opens every `/k/` link with a 5-character slug.
3. In the mobile app, claim the short host:
   - **iPhone:** the associated domain `applinks:short.example`;
   - **Android:** an intent filter with `android:autoVerify="true"` for `https`
     and `short.example`. **Android 14 and earlier ignore the patterns**, so
     limit the filter to the prefix and to the length of your slugs, for
     example with `android:pathAdvancedPattern="/k/[a-z0-9-]{5}"` (Android 12
     and later). A filter for all of `/k/` opens sealed links in the app too.

   Claim each host of `SHORT_HOST_ALIASES` as well, if you have any.
4. If your links don't work without the app, set its **Store page**, such as
   `https://apps.apple.com/app/id1234567890`. Phones without the app then go
   there for every link that matches the patterns, with nothing to set on each
   link. Leave it empty if the links also work in a browser.
5. Check what phones will read:

   ```sh
   curl https://short.example/.well-known/apple-app-site-association
   curl https://short.example/.well-known/assetlinks.json
   ```

   Neither may be redirected or blocked by a rule of your zone, such as a bot
   check. Phones can take a day or more to notice a change.

Good to know:
- Only chosen slugs under the app's prefix can open an app. Generated and root
  links always open in the browser, and so do sealed links, except as step 3 says.
- The phone doesn't ask Kısa before it opens the app. Those opens aren't
  counted as visits, and an expired or deleted link still opens the app, which
  has to handle a code it doesn't know.
- Both files are public: anyone can see which mobile apps you serve.
- A store doesn't pass the link on: after installing the app, people open the
  link again.
- With the app installed, a link opened inside a browser, such as one typed in,
  can still lead to the store page.

### Different destinations for iPhone and Android

Any link can send iPhone and Android visitors somewhere other than its URL. Set
the **iPhone URL** or **Android URL** when you create or edit it in the panel, or
`ios_url` and `android_url` through the API. A phone goes to the first of these
that is set:

1. the link's own URL for that phone;
2. the store page of a mobile app whose patterns match the link;
3. the link's URL.

Everyone else goes to the link's URL: computers, link previews, search engines,
and most iPads, which present themselves as Macs. An API key needs every host
among its allowed hosts, stores included.

## Operations

### Upgrading

A copy made by the Deploy to Cloudflare button is a repository of its own,
not a fork. Pull the new version into it and push; Workers Builds deploys it:

```sh
git remote add upstream https://github.com/asyavuz/kisa.git   # once
git pull upstream main                # or a release tag, such as v0.2.0
git push
```

Your `wrangler.jsonc` keeps your values; if the new version changed that file
too, git asks you to merge the two.

An installation deployed by hand:

```sh
git pull               # or check out a release tag, such as v0.2.0
npm ci
npm test
cd worker && npm run deploy
```

Migrations run before the new Worker is deployed. They only add things, so the
running Worker keeps working against the new schema in between. Read
`CHANGELOG.md` before you upgrade. Once links have URLs for iPhone or Android,
don't go back to a Worker from before they existed: it ignores them, and its
`rewrite-origin` leaves them behind. Nor once you have deleted an app: an older
Worker shows it again, without its links. The admin panel and `GET /v1/me` show
the version that is running.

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

In the app's **Keys** tab, choose **Rotate**. You get a new key with the same
label and hosts, and **the old key stops working at once**: the app's requests
fail until you deploy the new key to it. Do this when a key may be in the wrong
hands.

To change keys without a break:

1. Create a **New key** with the same hosts.
2. Deploy it to the app.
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

D1 keeps 30 days of history (7 on the Free plan). A restore also undoes every
change that took access away since then: revoked keys work again, and so do the
sign-in emails you removed. So first save what must survive.

1. **Before restoring**, export every audit row written after the restore point
   (`<ms>` is the restore point in milliseconds since the epoch):

   ```sh
   npx wrangler d1 execute DB --remote -c wrangler.production.jsonc --json --command \
     "SELECT * FROM audit_log WHERE at > <ms> ORDER BY id" > after-restore-point.json
   ```

2. In Cloudflare Access, change the panel's policy to let only you in, so that
   nobody signs in with an email that comes back.
3. Restore:

   ```sh
   npx wrangler d1 time-travel restore kisa --timestamp=<ISO 8601 time> -c wrangler.production.jsonc
   ```

4. Go through the exported rows in order, and apply again in the panel every
   change that took something away:

   | Action | Do again |
   | ------ | -------- |
   | `key.revoke`, `key.update` | Revoke the key, or narrow its allowed hosts |
   | `key.rotate`, `key.create` | The new key is gone: make another for the app, and revoke the old one |
   | `admin.disable`, `admin.role` | Disable the administrator, or change their role |
   | `identity.remove`, `identity.move` | Remove the sign-in email, or move it |
   | `app.suspend` | Suspend the app |
   | `app.delete` | Delete the app |
   | `link.delete`, `link.update`, `links.rewrite` | Delete the link, or set its expiry and destinations |
   | `mobile.remove`, `mobile.update` | Remove or change the mobile app |

5. Check that the **Administrators** page lists only the people and emails it
   should, and only then let the others in again.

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

**One key can also use up a budget that every app shares.** Asking for stats
as fast as allowed spends the day's 10,000 Analytics Engine queries in under
3 hours, and moving links back and forth with rewrite-origin spends the
100,000 D1 writes in about 12 minutes. Until midnight UTC, stats or link
changes then fail for every app; redirects keep working. Give keys only to
apps you trust, and revoke one that misbehaves.

## FAQ

**What does it cost?**
Nothing, for family or personal use: Kısa fits the Workers Free plan, and
Zero Trust's free plan covers the panel. What can happen at the free limits,
and what Workers Paid (USD 5 a month) changes, is in
[Limits and plans](#limits-and-plans).

**Why do I need a domain of my own?**
Kısa answers only on the three hosts you choose, attached as Custom Domains:
`workers_dev` and `preview_urls` are off, so nothing is served on an address
you didn't pick. Custom Domains need a zone on your Cloudflare account.

**Is there a shared service I sign up to?**
No. Every installation is its own Worker and database, on its owner's
account. Nothing is sent anywhere else.

**What does it record about visitors?**
Nothing, unless an app turns on **Record visits**. Then each visit adds one
data point to Workers Analytics Engine: country, referrer, device and
browser. Never an IP address or a path. See
[Logs and privacy](#logs-and-privacy) for what your Cloudflare account can see.

**Can an app's key link anywhere?**
No. Each key has a list of the hosts it may link to, and it sees and changes
only its own app's links. A key is shown once, when it is made, and stored
only as a hash: if one is lost, rotate it.

**What is a sealed link?**
A link for sharing that acts as a secret, such as a private album. Its slug
and destination are shown only in the answer that creates it; the panel shows
its ID and origin, nothing more.

**Can a link open my iPhone or Android app?**
Yes, for the links you choose by the shape of their slug: see
[Opening links in a mobile app](#opening-links-in-a-mobile-app). Phones without
the app can go to its store page.

**Can iPhone and Android visitors go to different places?**
Yes: see
[Different destinations for iPhone and Android](#different-destinations-for-iphone-and-android).

**Can I move to a new short domain later?**
Yes, and the old links keep working: see
[Changing the short domain](#changing-the-short-domain).

**How do I back it up?**
D1 keeps 30 days of history (7 on the Free plan), and you can restore any
moment of it: see [Restoring the database with Time Travel](#restoring-the-database-with-time-travel).

**Can I bring in links I already have?**
Yes, with `POST /v1/links/batch`, up to 20 links a call. Creates are
idempotent, so an import that stopped half-way can simply run again.

**Do I need the admin panel?**
Yes, to make apps and keys: the API acts only for an app, with its key. Once
an app has a key, it never needs the panel.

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

### The README's pictures

`node worker/scripts/readme-images.mjs` draws the pictures in `docs/images`
from the screenshots in `docs/screenshots`. It needs Google Chrome; set
`CHROME` to its path if it isn't in the usual place on a Mac. After changing
how the panel looks, take new screenshots of a local panel, then run it.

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
   token as `SONAR_TOKEN` in your shell. The scan sends the token to that
   address and downloads the scanner from it, so it must be `https`, or plain
   `http` only to `localhost` or to a Tailscale address while Tailscale is
   connected: a LAN address is refused, as another network can reuse it.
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

## Disclaimer

Kısa is provided **"as is", without warranty of any kind**, express or
implied, including the warranties of merchantability, fitness for a
particular purpose and non-infringement. In no event are its authors or
copyright holders liable for any claim, damages or other liability arising
from the software or from its use. The [MIT License](LICENSE) holds the
binding terms; this section doesn't change them.

- **Whoever deploys it answers for it.** Each installation runs on its
  operator's own Cloudflare account. The operator is responsible for its
  configuration and security, for the links it serves and where they lead,
  for keeping it within the law where it is used (including data-protection
  law, if visit counts are on), and for any charges from Cloudflare.
- **No service and no support.** There is no hosted Kısa. The authors don't
  run, monitor or support anyone's installation, and issues and pull requests
  may go unanswered.
- **No guarantee of security or availability.** The code is tested,
  but no test finds everything, and links stop working when the Free plan's
  daily limits run out (see [Limits and plans](#limits-and-plans)). Don't rely on Kısa where an outage
  or a mistake could cause harm.
- **Not affiliated with Cloudflare.** Kısa is an independent project, not
  made, endorsed or supported by Cloudflare, Inc. Cloudflare, Workers and the
  other product names here are trademarks of their owners, used only to say
  what Kısa runs on.

To report a security problem, see [SECURITY.md](SECURITY.md).

## Licence

MIT License: see [LICENSE](LICENSE). [NOTICE](NOTICE) names the fonts and the map
data that Kısa includes, with their own licences. Version 0.1.0 was released
under the Apache License 2.0.
