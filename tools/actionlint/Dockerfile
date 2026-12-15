# actionlint (MIT), for the GitHub workflows.
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667
# Were it ever built, it would run as nobody.
USER 65534:65534
