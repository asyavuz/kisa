# Trivy (Apache-2.0): known vulnerabilities with a fix in the lock files, and misconfiguration
# (scripts/audit.sh).
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36
# Were it ever built, it would run as nobody.
USER 65534:65534
