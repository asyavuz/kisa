# Security policy

## Reporting a vulnerability

Report it privately, through GitHub: on this repository's **Security** tab,
choose **Report a vulnerability**. Please don't open a public issue or pull
request for it.

Say what is affected (the Worker, the admin panel, the API, a client, the
tooling), how to reproduce it, and what it lets someone do. A proof of concept
against your own local or deployed copy is welcome.

## What to expect

Kısa is maintained in spare time, so reports are handled on a best-effort
basis: there is no guaranteed response time and no bug bounty. A confirmed
problem is fixed on `main`, and its advisory is published once a fix is
available. Only the latest version on `main` is supported.

## Scope

This policy covers the code in this repository. Every installation of Kısa is
run by whoever deployed it, on their own Cloudflare account: a problem with
one installation's configuration or content goes to its operator, not here.
Test only installations you run yourself.

Kısa is provided "as is", without warranty of any kind; see the
[disclaimer](README.md#disclaimer).
