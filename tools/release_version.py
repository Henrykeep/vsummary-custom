"""Check and bump the Pack release version.

``VERSION`` is the canonical release version. ``updater/installed.json`` mirrors
it for installed Packs, so ``check`` validates both and ``bump`` updates both.
The tool never commits, tags, publishes, or touches the network.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, replace
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from updater.update import RELEASE_VERSION_PATTERN


VERSION_FILENAME = "VERSION"
INSTALLED_STATE_PATH = Path("updater") / "installed.json"
BUMP_PARTS = ("major", "minor", "patch", "hotfix")
_STAGE_RANKS = {"alpha": 0, "beta": 1, "rc": 2, None: 3, "hotfix": 4}
_STAGE_NAMES = {0: "alpha", 1: "beta", 2: "rc", 3: None, 4: "hotfix"}
_STABLE_RANK = 3


class VersionError(RuntimeError):
    """The release version state is missing, invalid, or inconsistent."""


@dataclass(frozen=True, order=True)
class ReleaseVersion:
    """A parsed Pack release version in updater comparison order."""

    major: int
    minor: int
    patch: int
    hotfix: int
    stage_rank: int
    stage_number: int

    def text(self) -> str:
        rendered = f"v{self.major}.{self.minor}.{self.patch}"
        if self.hotfix:
            rendered += f".{self.hotfix}"
        stage = _STAGE_NAMES[self.stage_rank]
        if stage is not None:
            rendered += f"-{stage}"
            if self.stage_number >= 0:
                rendered += f".{self.stage_number}"
        return rendered


@dataclass(frozen=True)
class VersionReport:
    version: str
    installed_app_version: str | None
    problems: tuple[str, ...]
    notes: tuple[str, ...] = ()

    @property
    def ok(self) -> bool:
        return not self.problems


@dataclass(frozen=True)
class BumpResult:
    previous: str
    current: str
    dry_run: bool
    installed_updated: bool


def parse_release_version(value: str) -> ReleaseVersion:
    # The grammar comes from the runtime updater; ordering and rejection are
    # pinned against it by tests/test_release_version.py.
    match = RELEASE_VERSION_PATTERN.fullmatch(value)
    if match is None:
        raise VersionError(
            "Release versions require vMAJOR.MINOR.PATCH[.HOTFIX]"
            "[-alpha[.N]|-beta[.N]|-rc[.N]|-hotfix[.N]]."
        )
    stage = match.group("stage")
    stage_number = match.group("stage_number")
    return ReleaseVersion(
        major=int(match.group("major")),
        minor=int(match.group("minor")),
        patch=int(match.group("patch")),
        hotfix=int(match.group("hotfix") or 0),
        stage_rank=_STAGE_RANKS[stage],
        stage_number=int(stage_number) if stage_number is not None else -1,
    )


def compare_release_versions(current: str, target: str) -> int:
    current_version = parse_release_version(current)
    target_version = parse_release_version(target)
    return (current_version > target_version) - (current_version < target_version)


def read_version(root: Path = ROOT) -> str:
    path = Path(root) / VERSION_FILENAME
    if not path.is_file():
        raise VersionError(f"{VERSION_FILENAME} is missing under {root}.")
    value = path.read_text(encoding="utf-8-sig").strip()
    if not value:
        raise VersionError(f"{VERSION_FILENAME} is empty.")
    return value


def read_installed_app_version(root: Path = ROOT) -> str | None:
    path = Path(root) / INSTALLED_STATE_PATH
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as error:
        raise VersionError(f"updater/installed.json is not valid JSON: {error}") from error
    if not isinstance(payload, dict):
        raise VersionError("updater/installed.json must contain a JSON object.")
    value = payload.get("app_version")
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise VersionError("updater/installed.json app_version must be a non-empty string.")
    return value.strip()


def check_version(root: Path = ROOT) -> VersionReport:
    root = Path(root)
    try:
        value = read_version(root)
    except VersionError as error:
        return VersionReport("", None, (str(error),))

    problems: list[str] = []
    notes: list[str] = []
    try:
        parse_release_version(value)
    except VersionError as error:
        problems.append(f"{VERSION_FILENAME}: {error}")

    installed_state_present = (root / INSTALLED_STATE_PATH).is_file()
    installed_error = False
    try:
        installed = read_installed_app_version(root)
    except VersionError as error:
        installed = None
        installed_error = True
        problems.append(str(error))
    if installed is not None:
        try:
            parse_release_version(installed)
        except VersionError as error:
            problems.append(f"updater/installed.json app_version: {error}")
        if installed != value:
            problems.append(
                f"{VERSION_FILENAME} ({value}) and updater/installed.json "
                f"app_version ({installed}) disagree."
            )
    elif installed_state_present and not installed_error:
        notes.append("updater/installed.json has no app_version; the next bump will add it.")
    return VersionReport(value, installed, tuple(problems), tuple(notes))


def bump_version(root: Path = ROOT, part: str = "patch", *, dry_run: bool = False) -> BumpResult:
    if part not in BUMP_PARTS:
        raise VersionError(f"Unknown bump part {part!r}; expected one of {', '.join(BUMP_PARTS)}.")
    root = Path(root)
    report = check_version(root)
    if not report.ok:
        raise VersionError(
            "Refusing to bump an inconsistent release version state: " + " ".join(report.problems)
        )

    previous = parse_release_version(report.version)
    target = _bumped(previous, part)
    target_text = target.text()
    if target <= previous:
        raise VersionError(f"Bumping {part} from {report.version} did not advance the version.")

    installed_present = (root / INSTALLED_STATE_PATH).is_file()
    if not dry_run:
        (root / VERSION_FILENAME).write_text(target_text + "\n", encoding="utf-8")
        if installed_present:
            _write_installed_app_version(root, target_text)
    return BumpResult(report.version, target_text, dry_run, installed_present and not dry_run)


def _bumped(version: ReleaseVersion, part: str) -> ReleaseVersion:
    if part == "major":
        return replace(
            version, major=version.major + 1, minor=0, patch=0,
            hotfix=0, stage_rank=_STABLE_RANK, stage_number=-1,
        )
    if part == "minor":
        return replace(
            version, minor=version.minor + 1, patch=0,
            hotfix=0, stage_rank=_STABLE_RANK, stage_number=-1,
        )
    if part == "patch":
        return replace(
            version, patch=version.patch + 1,
            hotfix=0, stage_rank=_STABLE_RANK, stage_number=-1,
        )
    return replace(
        version, hotfix=version.hotfix + 1,
        stage_rank=_STABLE_RANK, stage_number=-1,
    )


def _write_installed_app_version(root: Path, value: str) -> None:
    path = root / INSTALLED_STATE_PATH
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    payload["app_version"] = value
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check or bump the cookie Pack release version.")
    parser.add_argument("--root", default=str(ROOT), help="Repository or Pack root (default: %(default)s).")
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("check", help="Validate VERSION and updater/installed.json.")
    bump = subparsers.add_parser("bump", help="Raise VERSION and mirror it into updater/installed.json.")
    bump.add_argument("part", choices=BUMP_PARTS)
    bump.add_argument("--dry-run", action="store_true", help="Print the result without writing files.")
    arguments = parser.parse_args(argv)
    root = Path(arguments.root).resolve()

    if arguments.command == "check":
        report = check_version(root)
        print(f"{VERSION_FILENAME}: {report.version or '<missing>'}")
        print(f"updater/installed.json app_version: {report.installed_app_version or '<not present>'}")
        for note in report.notes:
            print(f"note: {note}")
        for problem in report.problems:
            print(f"error: {problem}", file=sys.stderr)
        print("status: ok" if report.ok else "status: invalid")
        return 0 if report.ok else 1

    try:
        result = bump_version(root, arguments.part, dry_run=arguments.dry_run)
    except VersionError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"{'would bump' if result.dry_run else 'bumped'}: {result.previous} -> {result.current}")
    if result.dry_run:
        print("no files were written")
    elif result.installed_updated:
        print("updated: VERSION, updater/installed.json")
    else:
        print("updated: VERSION (updater/installed.json is not present)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
