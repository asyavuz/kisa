# gitleaks (MIT), the secret scan of each commit (scripts/staged_checks.sh) and of the whole
# history (.github/workflows/hygiene.yml).
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
# Were it ever built, it would run as nobody.
USER 65534:65534
