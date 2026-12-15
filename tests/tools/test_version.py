"""Every part of Kısa carries the same release version, and the script changes them together."""

import re
import shutil
from pathlib import Path

import pytest

from scripts.version import PLACES, ROOT, main, read, write


def copy_places(tmp_path: Path) -> Path:
    for place in PLACES:
        target = tmp_path / place.path
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / place.path, target)
    return tmp_path


def test_every_part_has_the_same_version() -> None:
    found = read()
    assert len(found) == 1, f"the versions disagree: {found}"
    assert "?" not in found


def test_write_changes_every_place_and_nothing_else(tmp_path: Path) -> None:
    root = copy_places(tmp_path)
    before = {p.path: (root / p.path).read_text(encoding="utf-8") for p in PLACES}
    old = next(iter(read(root)))
    write("9.8.7", root)
    assert read(root) == {"9.8.7": [p.path for p in PLACES]}
    for path, text in before.items():
        after = (root / path).read_text(encoding="utf-8")
        assert after.replace("9.8.7", old) == text


@pytest.mark.parametrize("bad", ["1.2", "v1.2.3", "01.2.3", "1.2.3 ", ""])
def test_write_refuses_what_is_not_a_semantic_version(tmp_path: Path, bad: str) -> None:
    root = copy_places(tmp_path)
    with pytest.raises(ValueError, match="semantic version"):
        write(bad, root)


def test_write_changes_nothing_when_a_place_is_missing(tmp_path: Path) -> None:
    root = copy_places(tmp_path)
    (root / "openapi/kisa-v1.yaml").write_text("info:\n  title: Kısa API\n", encoding="utf-8")
    untouched = (root / "worker/src/version.ts").read_text(encoding="utf-8")
    with pytest.raises(ValueError, match=re.escape("openapi/kisa-v1.yaml")):
        write("1.0.0", root)
    assert (root / "worker/src/version.ts").read_text(encoding="utf-8") == untouched


def test_main_prints_the_version(capsys: pytest.CaptureFixture[str]) -> None:
    assert main([]) == 0
    assert capsys.readouterr().out.strip() == next(iter(read()))


def test_main_refuses_two_arguments() -> None:
    assert main(["1.0.0", "2.0.0"]) == 2
