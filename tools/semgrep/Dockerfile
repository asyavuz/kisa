# Semgrep CE (engine LGPL-2.1), run by scripts/audit.sh and scripts/staged_checks.sh. The registry
# rules are fetched on each run and never copied here: their licence allows internal use, not
# redistribution.
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM semgrep/semgrep:1.189.0-nonroot@sha256:53864f6c866bafe12fb1563940bae79512eef9fa910c5ffd560cb9465ca3a34e
# Were it ever built, it would run as nobody.
USER 65534:65534
