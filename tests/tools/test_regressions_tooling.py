"""Regression tests of the release, hook, audit and CI tooling, from the adversarial reviews.

Each test states what the README, the design or the script's own header promises, and fails on
the current code because of the defect it names. The shell scripts run in a throwaway git
repository under tmp_path, with stub programs first on PATH: nothing touches this repository, the
network, Docker or a real SonarQube.
"""

import json
import os
import re
import shutil
import sqlite3
import subprocess
from pathlib import Path

import pytest

from scripts import check_licences as cl
from scripts.version import PLACES, ROOT, read, write

GIT = shutil.which("git") or "git"
NODE = shutil.which("node") or "node"
ZERO = "0" * 40

CHANGELOG = """# Changelog

## [Unreleased]

### Added

- Something new.

## [0.1.0] - 2026-01-01

### Added

- The first release.
"""


# --- Helpers -------------------------------------------------------------------------------------


def stub(folder: Path, name: str, body: str) -> None:
    """An executable shell script `name` in `folder` that runs `body`."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8")
    path.chmod(0o755)


def sandbox_env(tmp_path: Path, stubs: Path) -> dict[str, str]:
    """An environment with the stubs first on PATH and git cut off from every outside setting:
    no global or system configuration (so no signing), no GIT_* variable of a hook that runs
    these tests, and no repository above tmp_path."""
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    return {
        "PATH": f"{stubs}{os.pathsep}{os.environ.get('PATH', '')}",
        "HOME": str(home),
        "TMPDIR": str(tmp_path),
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CEILING_DIRECTORIES": str(tmp_path),
        "GIT_AUTHOR_NAME": "Review Test",
        "GIT_AUTHOR_EMAIL": "review@example.com",
        "GIT_COMMITTER_NAME": "Review Test",
        "GIT_COMMITTER_EMAIL": "review@example.com",
    }


def git(repo: Path, env: dict[str, str], *args: str) -> str:
    done = subprocess.run(  # noqa: S603 # git, with fixed arguments, in the sandbox
        [GIT, "-C", str(repo), *args], env=env, capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


def sandbox_repo(tmp_path: Path, env: dict[str, str]) -> Path:
    """A repository on main whose tree is what the caller put in tmp_path/repo, committed."""
    repo = tmp_path / "repo"
    git(repo, env, "init", "-q", "-b", "main")
    git(repo, env, "add", "-A")
    git(repo, env, "commit", "-q", "-m", "Start")
    return repo


def run(
    command: list[str], cwd: Path, env: dict[str, str], stdin: str = ""
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603 # a script of this repository, in the sandbox
        command, cwd=cwd, env=env, input=stdin, capture_output=True, text=True, check=False
    )


def release_sandbox(tmp_path: Path, changelog: str, make: str) -> tuple[Path, dict[str, str]]:
    """scripts/release.sh in a sandbox repository. `uv` is a stub (scripts/version.py has its own
    tests) and so is `make`, which runs the shell code `make`."""
    scripts = tmp_path / "repo" / "scripts"
    scripts.mkdir(parents=True)
    shutil.copy2(ROOT / "scripts" / "release.sh", scripts / "release.sh")
    (tmp_path / "repo" / "CHANGELOG.md").write_text(changelog, encoding="utf-8")
    stubs = tmp_path / "bin"
    stub(stubs, "uv", "exit 0")
    stub(stubs, "make", make)
    env = sandbox_env(tmp_path, stubs)
    return sandbox_repo(tmp_path, env), env


def release(repo: Path, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return run([str(repo / "scripts" / "release.sh"), "0.2.0"], repo, env)


def copy_version_places(tmp_path: Path, *extra: str) -> Path:
    for path in {place.path for place in PLACES} | set(extra):
        target = tmp_path / path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / path, target)
    return tmp_path


def dist_info(site: Path, name: str, licence: str) -> None:
    folder = site / f"{name}-1.0.dist-info"
    folder.mkdir(parents=True)
    metadata = f"Metadata-Version: 2.4\nName: {name}\nVersion: 1.0\nLicense-Expression: {licence}\n"
    (folder / "METADATA").write_text(metadata, encoding="utf-8")


def ci_jobs() -> dict[str, str]:
    """Each job of ci.yml, by its key, with the lines of its body."""
    text = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    jobs: dict[str, str] = {}
    name = ""
    for line in text.split("\njobs:\n", 1)[1].splitlines():
        header = re.fullmatch(r"  ([A-Za-z0-9_-]+):", line)
        if header:
            name = header.group(1)
            jobs[name] = ""
        elif name:
            jobs[name] += line + "\n"
    return jobs


def run_commands(job: str) -> list[str]:
    """The commands of a job's `run:` steps, block scalars included."""
    lines = job.splitlines()
    commands = []
    for i, line in enumerate(lines):
        found = re.match(r"^(\s*)(?:- )?run:\s*(.*)$", line)
        if not found or not found.group(2):
            continue
        indent, value = len(found.group(1)), found.group(2)
        if value not in {"|", "|-", ">", ">-"}:
            commands.append(value)
            continue
        body = []
        for more in lines[i + 1 :]:
            if more.strip() and len(more) - len(more.lstrip()) <= indent:
                break
            body.append(more.strip())
        commands.append("\n".join(body))
    return commands


def seed(tmp_path: Path, *args: str) -> tuple[int, str]:
    """Runs worker/scripts/dev-seed.mjs with a stub in place of Wrangler, which records its
    arguments. Gives the exit status and the SQL of `d1 execute --command`."""
    scripts = tmp_path / "seed"
    scripts.mkdir(exist_ok=True)
    shutil.copy2(ROOT / "worker" / "scripts" / "dev-seed.mjs", scripts / "dev-seed.mjs")
    (scripts / "wrangler.mjs").write_text(
        'import { appendFileSync } from "node:fs";\n'
        "export function runWrangler(args) {\n"
        "  appendFileSync(process.env.KISA_TEST_LOG, `${JSON.stringify(args)}\\n`);\n"
        "  return Buffer.alloc(0);\n"
        "}\n",
        encoding="utf-8",
    )
    log = tmp_path / "wrangler.log"
    log.write_text("", encoding="utf-8")
    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(tmp_path), "KISA_TEST_LOG": str(log)}
    done = run([NODE, str(scripts / "dev-seed.mjs"), *args], scripts, env)
    sql = ""
    for line in log.read_text(encoding="utf-8").splitlines():
        call: list[str] = json.loads(line)
        if "--command" in call:
            sql = call[call.index("--command") + 1]
    return done.returncode, sql


def local_d1() -> sqlite3.Connection:
    """The schema of the migrations, with foreign keys enforced as D1 enforces them."""
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    for migration in sorted((ROOT / "worker" / "migrations").glob("*.sql")):
        db.executescript(migration.read_text(encoding="utf-8"))
    return db


# --- The pre-push hook and the release -----------------------------------------------------------


def test_pre_push_lets_through_the_tag_that_release_sh_makes(tmp_path: Path) -> None:
    """release.sh ends with "git push origin main vX.Y.Z", and the README forbids --no-verify.
    For an annotated tag git hands the hook the tag object's name, never HEAD's, so pre_push.sh
    refuses every release tag as "a commit that isn't checked out", even with HEAD on it."""
    scripts = tmp_path / "repo" / "scripts"
    scripts.mkdir(parents=True)
    shutil.copy2(ROOT / "scripts" / "pre_push.sh", scripts / "pre_push.sh")
    stub(scripts, "sonar_scan.sh", "exit 0")
    stubs = tmp_path / "bin"
    stub(stubs, "make", "exit 0")
    env = sandbox_env(tmp_path, stubs)
    repo = sandbox_repo(tmp_path, env)
    git(repo, env, "tag", "-a", "v0.2.0", "-m", "Kısa 0.2.0")
    head, tag = git(repo, env, "rev-parse", "HEAD"), git(repo, env, "rev-parse", "refs/tags/v0.2.0")
    refs = (
        f"refs/heads/main {head} refs/heads/main {ZERO}\n"
        f"refs/tags/v0.2.0 {tag} refs/tags/v0.2.0 {ZERO}\n"
    )
    done = run(
        [str(scripts / "pre_push.sh"), "origin", "https://example.com/kisa.git"], repo, env, refs
    )
    assert done.returncode == 0, done.stderr


def test_release_refuses_an_unreleased_section_with_headings_alone(tmp_path: Path) -> None:
    """release.sh: "The Unreleased section must say what the release brings." A lone
    "### Added" with no entry under it says nothing, yet it counts as notes."""
    headings_only = CHANGELOG.replace("- Something new.\n\n", "")
    repo, env = release_sandbox(tmp_path, headings_only, "exit 0")
    done = release(repo, env)
    assert done.returncode != 0
    assert git(repo, env, "tag", "--list", "v0.2.0") == ""


def test_the_release_commit_holds_only_the_release(tmp_path: Path) -> None:
    """release.sh checks for a clean tree because "the release commit holds only the release",
    but then commits with `git add -A`, after `make check` has run for minutes: whatever appeared
    in the tree meanwhile goes into the release commit and its tag."""
    repo, env = release_sandbox(tmp_path, CHANGELOG, 'echo unrelated > "$PWD/stray.txt"')
    release(repo, env)
    committed = git(repo, env, "log", "--all", "--name-only", "--format=")
    assert "stray.txt" not in committed.split()


def test_a_failed_release_leaves_the_tree_as_it_was(tmp_path: Path) -> None:
    """When `make check` fails, release.sh exits with the versions set and the changelog dated
    in the working tree. Run again after the fix, it refuses ("Commit or stash your changes
    first"), so the release can't simply be retried."""
    repo, env = release_sandbox(tmp_path, CHANGELOG, "exit 1")
    done = release(repo, env)
    assert done.returncode != 0
    assert git(repo, env, "status", "--porcelain") == ""


# --- The version ---------------------------------------------------------------------------------


@pytest.mark.parametrize("bad", ["1.0.0-01", "1.0.0-rc..1", "1.0.0-rc."])
def test_write_refuses_a_prerelease_that_semver_forbids(tmp_path: Path, bad: str) -> None:
    """README, "Versions": semantic versioning. SemVer forbids an empty pre-release identifier
    and a numeric one with a leading zero; version.py and release.sh accept both."""
    root = copy_version_places(tmp_path)
    with pytest.raises(ValueError, match="semantic version"):
        write(bad, root)


@pytest.mark.parametrize("version", ["1.0.0-1", "1.0.0-foo"])
def test_write_refuses_a_prerelease_the_python_client_cannot_carry(
    tmp_path: Path, version: str
) -> None:
    """Every part shares one version. Python reads the client's version by PEP 440: "1.0.0-1" is
    the post-release 1.0.0.post1, which sorts after 1.0.0 where SemVer puts it before, and
    "1.0.0-foo" is no version at all, so `make check` fails half-way through the release."""
    root = copy_version_places(tmp_path)
    with pytest.raises(ValueError, match=re.escape(version)):
        write(version, root)


def test_write_updates_the_tarball_named_in_the_typescript_clients_readme(tmp_path: Path) -> None:
    """clients/typescript/README.md installs the tarball of `npm pack` by a name that carries the
    version. After a release, `npm pack` makes kisa-client-<new>.tgz and the README's command
    names a file that doesn't exist."""
    readme = "clients/typescript/README.md"
    root = copy_version_places(tmp_path, readme)
    old = next(iter(read(root)))
    write("9.9.9", root)
    assert f"kisa-client-{old}.tgz" not in (root / readme).read_text(encoding="utf-8")


# --- The licence check ---------------------------------------------------------------------------


@pytest.mark.parametrize("present", [Path(".venv"), cl.CLIENT_ENV])
def test_the_licence_check_fails_when_an_environment_is_missing(
    tmp_path: Path, present: Path
) -> None:
    """check_licences.py reads the tool environment and the Python client's, and must not "pass
    on a tree without its dependencies". With either environment missing, its packages are
    skipped without a word and the check passes."""
    dist_info(tmp_path / present / "lib" / "python3.14" / "site-packages", "present", "MIT")
    lock = {"packages": {"": {"name": "root"}, "node_modules/a": {"license": "MIT"}}}
    (tmp_path / "package-lock.json").write_text(json.dumps(lock), encoding="utf8")
    assert cl.main([str(tmp_path)]) != 0


# --- The audit -----------------------------------------------------------------------------------


def test_audit_does_not_pass_shellcheck_on_a_tree_without_git(tmp_path: Path) -> None:
    """scripts/audit.sh [TREE] checks a tree "without its own .git folder (an export, a
    worktree)" by name for actionlint, but finds the shell scripts with `git ls-files`. On an
    export that fails inside a process substitution, no script is found, and ShellCheck
    passes without having run."""
    tree = tmp_path / "export"
    tree.mkdir()
    (tree / "run.sh").write_text("#!/usr/bin/env bash\necho $1\n", encoding="utf-8")
    calls = tmp_path / "docker.log"
    stubs = tmp_path / "bin"
    stub(stubs, "docker", f'printf "%s\\n" "$*" >> "{calls}"')
    stub(stubs, "uv", "exit 0")
    env = sandbox_env(tmp_path, stubs) | {"KISA_TOOL_CACHE": str(tmp_path / "cache")}
    done = run([str(ROOT / "scripts" / "audit.sh"), str(tree)], tmp_path, env)
    image = (ROOT / "tools" / "shellcheck" / "Dockerfile").read_text(encoding="utf-8")
    image = re.findall(r"^FROM (\S+)", image, re.MULTILINE)[0]
    shellchecked = any(
        image in call and "run.sh" in call
        for call in calls.read_text(encoding="utf-8").splitlines()
    )
    assert done.returncode != 0 or shellchecked, done.stderr


# --- CI ------------------------------------------------------------------------------------------


def test_ci_lints_and_type_checks_the_repository_tools() -> None:
    """README: "CI runs the checks and tests on every push"; docs/decisions.md §11: "CI runs
    lint, type-check and tests on every push". `make lint` runs ruff and mypy on scripts/ and
    tests/, but no CI job does: the python job runs them only in clients/python."""
    in_root_dir = re.compile(
        r"^    defaults:\n      run:\n        working-directory:", re.MULTILINE
    )
    commands = [
        command
        for job in ci_jobs().values()
        if not in_root_dir.search(job)
        for command in run_commands(job)
    ]
    make_lint = any(re.search(r"\bmake\b.*\b(?:lint|check)\b", c) for c in commands)
    by_hand = all(
        any(re.search(tool, c) for c in commands)
        for tool in (r"\bruff check\b", r"\bruff format --check\b", r"\bmypy\b")
    )
    assert make_lint or by_hand, commands


# --- The local seed ------------------------------------------------------------------------------


def test_dev_seed_refuses_a_reserved_prefix(tmp_path: Path) -> None:
    """docs/decisions.md §2 and lib/paths.ts: api, www, admin and robots are reserved and the
    Worker refuses them as prefixes. dev-seed.mjs makes app 'other' with prefix 'api' while the
    path 'api' stays reserved (its INSERT is dropped by ON CONFLICT DO NOTHING)."""
    status, _ = seed(tmp_path, "--app", "other", "--prefix", "api")
    assert status != 0


def test_dev_seed_keeps_one_prefix_per_app(tmp_path: Path) -> None:
    """apps.prefix "never changes" and is "also registered in paths" (0001_init.sql). Seeding
    'demo' again with another prefix keeps apps.prefix, registers the new one as a second
    prefix of 'demo', and reports "Seeded app 'demo' (prefix /x/)"."""
    db = local_d1()
    for prefix in ("d", "x"):
        status, sql = seed(tmp_path, "--app", "demo", "--prefix", prefix)
        if status == 0:
            db.executescript(sql)
    (prefix,) = db.execute("SELECT prefix FROM apps WHERE id = 'demo'").fetchone()
    paths = db.execute("SELECT path FROM paths WHERE app_id = 'demo' AND kind = 'prefix'")
    assert [path for (path,) in paths] == [prefix]


def sonar_address(tmp_path: Path, url: str) -> subprocess.CompletedProcess[str]:
    """scripts/sonar_address.sh for SONAR_HOST_URL `url`, in a copy without a .env."""
    scripts = tmp_path / "scripts"
    scripts.mkdir(exist_ok=True)
    for name in ("sonar_address.sh", "sonar_transport.sh"):
        shutil.copy2(ROOT / "scripts" / name, scripts / name)
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "SONAR_HOST_URL": url}
    return run(["scripts/sonar_address.sh"], tmp_path, env)


@pytest.mark.parametrize(
    "url",
    [
        "https://sonar.example.com",
        "https://192.168.1.10:9000",
        "http://localhost:9000",
        "http://user@127.0.0.1:9000/",
        "http://[::1]:9000",
    ],
)
def test_sonar_address_accepts_https_and_loopback_http(tmp_path: Path, url: str) -> None:
    done = sonar_address(tmp_path, url)
    assert (done.returncode, done.stdout) == (0, url.rstrip("/") + "\n")


@pytest.mark.parametrize(
    "url",
    [
        "http://192.168.1.10:9000",
        "HTTP://10.0.0.5",
        "http://172.16.0.9:9000/",
        "http://sonar.example.com",
        "http://localhost.example.com",
        "http://127.0.0.1.example.com",
    ],
)
def test_sonar_address_refuses_plain_http_off_loopback_and_tailscale(
    tmp_path: Path, url: str
) -> None:
    """The scan sends SONAR_TOKEN and downloads the scanner from this address: over plain http on
    a LAN, another network reusing the range could take both. The message never names it."""
    done = sonar_address(tmp_path, url)
    assert done.returncode != 0
    assert done.stdout == ""
    host = url.split("//", 1)[1].split("/", 1)[0].split("@")[-1].split(":")[0].lower()
    assert host not in done.stderr.lower()
    assert "Tailscale" in done.stderr


OWN, PEER, STRANGER = "100.101.102.103", "100.64.0.10", "100.64.0.99"


def fake_network(
    tmp_path: Path, *, interface_address: str, state: str = "Running", installed: bool = True
) -> str:
    """A PATH where every route leaves by one interface with the given address, and Tailscale, if
    installed, is in the given state, with this machine at OWN and one peer at PEER."""
    fakes = tmp_path / "fakes"
    fakes.mkdir()
    commands = {
        "ip": f"""case "$*" in
            "route get "*) echo "$3 dev net0 src {interface_address} uid 1000" ;;
            *) echo "    inet {interface_address}/24 scope global dynamic net0" ;;
            esac""",
        "getent": f'echo "{PEER} STREAM $2"',
        "tailscale": f"""case "$*" in
            "status --json") printf '{{\\n  "BackendState": "{state}"\\n}}\\n' ;;
            "ip -4") echo {OWN} ;;
            "ip -4 {PEER}") echo {PEER} ;;
            *) echo "no peer found" >&2; exit 1 ;;
            esac""",
    }
    for name, body in commands.items():
        if name == "tailscale" and not installed:
            continue
        (fakes / name).write_text(f"#!/bin/sh\n{body}\n")
        (fakes / name).chmod(0o755)
    # Only the system's own tools besides: a real tailscale must not answer for the missing one.
    for tool in ("bash", "env", "tr", "sed", "awk", "grep", "head", "tail", "cat", "dirname"):
        found = shutil.which(tool)
        assert found
        (fakes / tool).symlink_to(found)
    return str(fakes)


def sonar_transport(host: str, path: str) -> int:
    return run([str(ROOT / "scripts/sonar_transport.sh"), host], ROOT, {"PATH": path}).returncode


@pytest.mark.parametrize("host", [PEER, "sonar.tail1234.ts.net"])
def test_plain_http_is_accepted_to_a_tailscale_peer(tmp_path: Path, host: str) -> None:
    assert sonar_transport(host, fake_network(tmp_path, interface_address=OWN)) == 0


@pytest.mark.parametrize(
    ("interface_address", "state", "installed", "host"),
    [
        # A network that hands out CGNAT addresses, as Tailscale's are: the reported case.
        ("100.64.0.23", "Stopped", True, PEER),
        ("100.64.0.23", "Stopped", True, "sonar.tail1234.ts.net"),
        ("100.64.0.23", "Running", True, PEER),
        # One digit more than this machine's own address.
        (OWN + "9", "Running", True, PEER),
        # This machine's own address, but Tailscale is off, missing, or doesn't know the server.
        (OWN, "Stopped", True, PEER),
        (OWN, "NeedsLogin", True, PEER),
        (OWN, "Running", False, PEER),
        (OWN, "Running", True, STRANGER),
    ],
)
def test_plain_http_is_refused_unless_tailscale_itself_carries_it(
    tmp_path: Path, interface_address: str, state: str, installed: bool, host: str
) -> None:
    path = fake_network(
        tmp_path, interface_address=interface_address, state=state, installed=installed
    )
    assert sonar_transport(host, path) != 0
