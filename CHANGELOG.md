# Changelog

Every release of Kısa: the Worker, the TypeScript client and the Python
client (both `kisa-client`, installed from this repository, not published to
npm or PyPI) share one version number.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [semantic versioning](https://semver.org/) (see the
README, "Versions").

## [Unreleased]

## [0.1.1] - 2026-12-28

### Changed

- Kısa and its clients are under the MIT License instead of the Apache License
  2.0. Version 0.1.0 stays under the Apache License.

## [0.1.0] - 2026-12-28

### Added

- One Worker serving three hosts: short links, the app API (`/v1/`) and the
  admin panel behind Cloudflare Access.
- Apps with their own prefixes and API keys; keys limited to allowed hosts.
- Generated, chosen and root slugs; sealed links whose slug and URL are never
  shown again; expiry and notes.
- Batch creation, origin rewriting, and visit statistics from Analytics
  Engine.
- Administrators with several sign-in identities, owners and an audit log
  with restore.
- Mobile apps: a short link can open an iPhone or Android app, set per app for
  the slug patterns you choose. Its store page catches phones without the app.
- `ios_url` and `android_url`: a link can send iPhone and Android visitors to
  destinations of their own.
- An app's own icon in the panel, instead of the emblem drawn for it.
- The API address, to copy, on an app's Keys tab.
- Rotating a key: a new key with the same label and hosts replaces the old one,
  which stops working at once.
- Suspending an app: its keys stop, its links keep redirecting.
- Deleting an app: its links and keys stop for good, and its ID and prefix are
  never used again.
- TypeScript and Python clients.
- `GET /v1/me` reports the version of Kısa that answered.
