"""Inspect and validate the explicit relay media-cache manifest.

The manifest lives beside the runtime gateway so the deployed Python code and
the Nginx exact routes cannot drift into separately maintained allowlists.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))

from backend.local.http.access_proxy import (  # noqa: E402
    CACHED_MEDIA_CAPACITY_BYTES,
    CACHED_MEDIA_EVICTION_POLICY,
    CACHED_MEDIA_MANIFEST,
    CACHED_MEDIA_TOTAL_BYTES,
)


LOCATION_PATTERN = re.compile(r"(?m)^\s*location\s*=\s*([^\s{]+)\s*\{\s*$")
HEADER_PATTERN = re.compile(
    r'(?m)^\s*proxy_set_header\s+X-VSummary-Cache-Redirect\s+("[^"]*"|[^;\s]+)\s*;\s*$'
)


class RelayCacheManifestError(ValueError):
    """The manifest and the supplied Nginx configuration are not equivalent."""


def _strip_comment(line: str) -> str:
    quote: str | None = None
    escaped = False
    for index, character in enumerate(line):
        if escaped:
            escaped = False
        elif character == "\\" and quote is not None:
            escaped = True
        elif character in {'"', "'"}:
            if quote is None:
                quote = character
            elif quote == character:
                quote = None
        elif character == "#" and quote is None:
            return line[:index]
    return line


def _active_lines(config_text: str) -> list[str]:
    return [_strip_comment(line) for line in config_text.splitlines()]


def _brace_delta(line: str) -> int:
    quote: str | None = None
    escaped = False
    delta = 0
    for character in line:
        if escaped:
            escaped = False
        elif character == "\\" and quote is not None:
            escaped = True
        elif character in {'"', "'"}:
            if quote is None:
                quote = character
            elif quote == character:
                quote = None
        elif quote is None and character == "{":
            delta += 1
        elif quote is None and character == "}":
            delta -= 1
    return delta


def _block(lines: list[str], location: str) -> list[str] | None:
    marker = f"location = {location} {{"
    for index, line in enumerate(lines):
        if line.strip() != marker:
            continue
        depth = 0
        for end in range(index + 1, len(lines)):
            depth += _brace_delta(lines[end - 1])
            if depth == 0:
                return lines[index : end + 1]
    return None


def _root_blocks(lines: list[str]) -> list[list[str]]:
    blocks: list[list[str]] = []
    for index, line in enumerate(lines):
        if line.strip() != "location / {":
            continue
        depth = 0
        for end in range(index + 1, len(lines)):
            depth += _brace_delta(lines[end - 1])
            if depth == 0:
                blocks.append(lines[index : end + 1])
                break
    return blocks


def _top_level_directives(block: list[str]) -> list[str]:
    directives: list[str] = []
    depth = 0
    for index, line in enumerate(block):
        stripped = line.strip()
        if index > 0 and depth == 1 and stripped and "{" not in line and "}" not in line:
            directives.append(stripped)
        depth += _brace_delta(line)
    return directives


def _require_single(
    *,
    location: str,
    directives: list[str],
    prefix: str,
    expected: str,
) -> None:
    matches = [directive for directive in directives if directive.startswith(prefix)]
    if matches != [expected]:
        raise RelayCacheManifestError(
            f"Expected exactly one active top-level {prefix.strip()!r} "
            f"in {location}; found {matches}"
        )


def validate_nginx_config(
    config_text: str,
    *,
    cache_root: str = "/var/lib/vsummary-relay/cache",
) -> None:
    lines = _active_lines(config_text)
    active_text = "\n".join(lines)
    located = LOCATION_PATTERN.findall(active_text)
    expected_media_paths = {preview.media_path for preview in CACHED_MEDIA_MANIFEST}
    expected_internal_paths = {
        preview.internal_path for preview in CACHED_MEDIA_MANIFEST
    }
    actual_media_paths = {
        path for path in located if path.startswith("/api/videos/") and path.endswith("/preview")
    }
    actual_internal_paths = {
        path for path in located if path.startswith("/_vsummary_cached/")
    }
    if actual_media_paths != expected_media_paths:
        raise RelayCacheManifestError(
            "Nginx media locations differ from the manifest: "
            f"missing={sorted(expected_media_paths - actual_media_paths)}, "
            f"unexpected={sorted(actual_media_paths - expected_media_paths)}"
        )
    if actual_internal_paths != expected_internal_paths:
        raise RelayCacheManifestError(
            "Nginx internal locations differ from the manifest: "
            f"missing={sorted(expected_internal_paths - actual_internal_paths)}, "
            f"unexpected={sorted(actual_internal_paths - expected_internal_paths)}"
        )

    for preview in CACHED_MEDIA_MANIFEST:
        injection = _block(lines, preview.media_path)
        internal = _block(lines, preview.internal_path)
        if injection is None:
            raise RelayCacheManifestError(
                f"Missing exact Nginx media block: {preview.media_path}"
            )
        if internal is None:
            raise RelayCacheManifestError(
                f"Missing exact Nginx internal block: {preview.internal_path}"
            )
        injection_directives = _top_level_directives(injection)
        _require_single(
            location=preview.media_path,
            directives=injection_directives,
            prefix="proxy_pass ",
            expected="proxy_pass http://127.0.0.1:14183;",
        )
        _require_single(
            location=preview.media_path,
            directives=injection_directives,
            prefix="proxy_set_header X-VSummary-Cache-Redirect ",
            expected=(
                "proxy_set_header X-VSummary-Cache-Redirect "
                f"{preview.internal_path};"
            ),
        )
        filename = Path(preview.internal_path).name
        expected_alias = f"alias {cache_root.rstrip('/')}/{filename};"
        internal_directives = _top_level_directives(internal)
        _require_single(
            location=preview.internal_path,
            directives=internal_directives,
            prefix="internal;",
            expected="internal;",
        )
        _require_single(
            location=preview.internal_path,
            directives=internal_directives,
            prefix="alias ",
            expected=expected_alias,
        )

    valid_root = False
    for root in _root_blocks(lines):
        directives = _top_level_directives(root)
        try:
            _require_single(
                location="/",
                directives=directives,
                prefix="proxy_pass ",
                expected="proxy_pass http://127.0.0.1:14183;",
            )
            _require_single(
                location="/",
                directives=directives,
                prefix="proxy_set_header X-VSummary-Cache-Redirect ",
                expected='proxy_set_header X-VSummary-Cache-Redirect "";',
            )
        except RelayCacheManifestError:
            continue
        valid_root = True
        break
    if not valid_root:
        raise RelayCacheManifestError(
            "The generic Nginx route must proxy upstream and clear the cache "
            "redirect header"
        )
    injected_targets = HEADER_PATTERN.findall(active_text)
    if (
        len(injected_targets) != len(CACHED_MEDIA_MANIFEST) + 1
        or injected_targets.count('""') != 1
    ):
        raise RelayCacheManifestError(
            "Nginx cache redirect headers do not match the manifest"
        )


def manifest_payload() -> dict[str, object]:
    return {
        "capacity_bytes": CACHED_MEDIA_CAPACITY_BYTES,
        "eviction_policy": CACHED_MEDIA_EVICTION_POLICY,
        "total_bytes": CACHED_MEDIA_TOTAL_BYTES,
        "entries": [
            {
                "media_path": preview.media_path,
                "internal_path": preview.internal_path,
                "size_bytes": preview.size_bytes,
                "sha256": preview.sha256,
            }
            for preview in CACHED_MEDIA_MANIFEST
        ],
    }


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("show", help="print the authoritative manifest as JSON")
    check = subparsers.add_parser(
        "check-nginx",
        help="verify that Nginx exact routes match the manifest",
    )
    check.add_argument("config", type=Path)
    check.add_argument(
        "--cache-root",
        default="/var/lib/vsummary-relay/cache",
        help="absolute cache directory used by Nginx aliases",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    if arguments.command == "show":
        print(json.dumps(manifest_payload(), indent=2, ensure_ascii=False))
        return 0
    config_bytes = arguments.config.read_bytes()
    try:
        config_text = config_bytes.decode("utf-8")
        validate_nginx_config(config_text, cache_root=arguments.cache_root)
    except (RelayCacheManifestError, UnicodeDecodeError) as error:
        print(f"relay cache manifest check failed: {error}", file=sys.stderr)
        return 1
    print(
        json.dumps(
            {
                **manifest_payload(),
                "config": str(arguments.config.resolve()),
                "config_sha256": hashlib.sha256(config_bytes).hexdigest(),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
