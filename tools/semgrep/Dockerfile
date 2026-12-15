# Semgrep CE (engine LGPL-2.1), run by scripts/audit.sh and scripts/staged_checks.sh. The registry
# rules are fetched on each run and never copied here: their licence allows internal use, not
# redistribution.
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM semgrep/semgrep:1.188.0-nonroot@sha256:04b2b602cba39cfa1fefc2b860cab08cbed0037ac665cbdeaad4b2da9e0c1368
# Were it ever built, it would run as nobody.
USER 65534:65534
