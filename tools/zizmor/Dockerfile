# zizmor (MIT), the security check of the GitHub workflows, always run with --offline.
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM ghcr.io/zizmorcore/zizmor:1.33.1@sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516
# Were it ever built, it would run as nobody.
USER 65534:65534
