# ShellCheck (GPL-3.0, run as a separate program and never shipped), for every shell script.
# Its one pin is the FROM line, by tag and digest, so that Dependabot updates it. Nothing builds
# this file: the scripts read the image from the FROM line.
FROM koalaman/shellcheck:v0.12.0@sha256:58f379f5dc85dd049c9795f66706745f7cf9c8638f5149f4a5b87c0d42de4149
# Were it ever built, it would run as nobody.
USER 65534:65534
