# Kısa's development commands. `make help` lists them.
SHELL := bash
.DEFAULT_GOAL := help
.PHONY: help install hooks lint test check coverage audit test-audit sonar sonar-reports sonar-setup version release

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

install: ## Install the locked dependencies: npm workspaces, the repository's tools and the Python client
	npm ci
	uv sync --locked
	cd clients/python && uv sync --locked

hooks: ## Turn on the pre-commit and pre-push hooks of .githooks (needs SonarQube set up: make sonar-setup)
	git config core.hooksPath .githooks

lint: ## Lint, format check and type check of every part, and the OpenAPI contract
	npm run typecheck
	npm run lint
	npx redocly lint openapi/kisa-v1.yaml
	uv run --locked ruff check .
	uv run --locked ruff format --check .
	uv run --locked mypy
	cd clients/python && uv run --locked ruff check . && uv run --locked ruff format --check . && uv run --locked mypy src tests

test: ## Every test that needs no running server: the Worker, both clients and the repository's tools
	npm test
	uv run --locked pytest -q
	cd clients/python && uv run --locked pytest -q

check: lint test ## Lint and test

coverage: ## The tests of make test with coverage, written to reports/ for make sonar-reports
	mkdir -p reports
	npm run coverage --workspaces --if-present
	uv run --locked pytest -q --cov --cov-report=xml:reports/coverage-tools.xml
	# From the root, so that the report's paths are the repository's.
	uv run --locked --project clients/python pytest -q -c clients/python/pyproject.toml --rootdir clients/python \
		--cov --cov-config=clients/python/pyproject.toml --cov-report=xml:reports/coverage-python-client.xml clients/python/tests

test-audit: ## The planted tests of our Semgrep rules and of the licence check
	docker run --rm --network none --user "$$(id -u):$$(id -g)" -e HOME=/tmp -v "$$PWD/tools/semgrep/rules:/rules:ro" -w /rules \
		"$$(sed -n 's/^FROM //p' tools/semgrep/Dockerfile)" semgrep scan --test --metrics=off --disable-version-check /rules
	uv run --locked pytest -q tests/tools

audit: test-audit ## Static checks: Semgrep, Trivy, licences, ShellCheck, actionlint, zizmor; first their planted tests
	scripts/audit.sh

sonar: ## SonarQube scan of the working tree with the quality gate, without coverage, as each commit's
	scripts/sonar_scan.sh

sonar-reports: coverage ## SonarQube scan with the coverage of make coverage and the whole gate, as before each push
	scripts/sonar_scan.sh --reports

sonar-setup: ## Create Kısa's project, gate and rule profiles on the SonarQube server (once, admin token on stdin), then scan
	scripts/sonar_setup.sh
	scripts/sonar_scan.sh

version: ## Print Kısa's version, which every part shares (scripts/version.py)
	@uv run --locked --quiet python scripts/version.py

release: ## Make release VERSION=x.y.z on main: commit and annotated tag, nothing pushed (scripts/release.sh)
	scripts/release.sh "$(VERSION)"
