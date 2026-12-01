"""Prepare and integrity-seal self-attested human review records without model calls."""

from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import stat
import sys
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DRAFT = ROOT / "docs/practice-review-contrast-cases-20261122.md"
DEFAULT_SUITE = ROOT / "tests/fixtures/practice_quality/suite.json"
DEFAULT_OUTPUT_ROOT = ROOT / ".cache/quality-tests/cookie-retention-20261122/semantic-review"
PAIR_IDS = tuple(f"PC{number:02d}" for number in range(1, 12))
MAX_SOURCE_BYTES = 16 * 1024 * 1024
PACKAGE_KIND = "unapproved_semantic_review_package"
CONFIRMATION_CODE = "self_attested_human_review_of_exact_package"
ACKNOWLEDGEMENTS = ("complete_materials_read", "every_sample_and_pair_reviewed", "weights_and_score_boundaries_reviewed",
    "confirmation_entered_by_human_not_agent", "integrity_seal_is_not_authenticated_identity_or_correctness")
SAMPLE_KEYS = {"sample_id", "status", "decision", "claim_relation", "rationale", "evaluation_weight", "evidence", "scoring"}
SCORING_KEYS = {"mode", "max_points", "awarded_points", "withheld_reason", "rubric_points"}
RUBRIC_KEYS = {"id", "description", "max_points", "awarded_points", "reason", "evidence"}
DECISIONS = {"correct", "partially_correct", "incorrect", "undetermined"}
CLAIM_RELATIONS = {"supported", "contradicted", "insufficient", "not_applicable"}
PAIR_RELATIONS = {"judgment_changes", "judgment_equivalent", "evidence_changes", "other"}
sys.dont_write_bytecode = True


class SemanticReviewError(ValueError):
    pass


def _require(condition, message):
    if not condition:
        raise SemanticReviewError(message)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _digest_bytes(value):
    return hashlib.sha256(value).hexdigest()


def _canonical(value):
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise SemanticReviewError("Material must be finite JSON-compatible data.") from error


def _digest(value):
    return _digest_bytes(_canonical(value))


def _json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def _strict_json(raw):
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            _require(key not in result, "JSON contains duplicate object keys.")
            result[key] = value
        return result

    def invalid_constant(value):
        raise SemanticReviewError(f"JSON cannot contain non-finite numbers: {value}")

    def finite_float(value):
        result = float(value)
        _require(math.isfinite(result), "JSON cannot contain overflowing non-finite numbers.")
        return result

    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=invalid_constant, parse_float=finite_float)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise SemanticReviewError("An input is not strict UTF-8 JSON.") from error


def _redirect(metadata):
    return stat.S_ISLNK(metadata.st_mode) or bool(getattr(metadata, "st_file_attributes", 0) & 0x400)


def checked_path(value, *, existing=False, file=False):
    path = Path(value)
    _require(path.is_absolute() and ".." not in path.parts and path != Path(path.anchor),
        "An explicit absolute non-root path without '..' is required.")
    if os.name == "nt":
        _require(path.drive.upper() == "D:", "This Windows workflow only uses explicitly named D-drive paths.")
    else:
        _require(not PureWindowsPath(str(value)).drive, "Windows drive paths are not valid on this host.")
    for ancestor in (path, *path.parents):
        try:
            metadata = ancestor.lstat()
        except FileNotFoundError:
            continue
        _require(not _redirect(metadata), "A path contains a symlink, junction or reparse point.")
        if ancestor != path:
            _require(stat.S_ISDIR(metadata.st_mode), "A path ancestor is not an ordinary directory.")
        elif file:
            _require(stat.S_ISREG(metadata.st_mode) and metadata.st_nlink == 1,
                "Inputs must be ordinary non-hardlinked files.")
    _require(path.resolve() == path, "A redirected path is not accepted.")
    if existing:
        _require(path.exists(), "A required input does not exist.")
    if file:
        _require(path.is_file(), "A required input is not an ordinary file.")
    return path


def _read_file(path):
    path = checked_path(path, existing=True, file=True)
    before = path.stat()
    _require(before.st_size <= MAX_SOURCE_BYTES, "Input exceeds the bounded 16 MiB file limit; nothing was truncated.")
    with path.open("rb") as stream:
        raw = stream.read(MAX_SOURCE_BYTES + 1)
        opened = os.fstat(stream.fileno())
    checked_path(path, existing=True, file=True)
    after = path.stat()
    _require(len(raw) <= MAX_SOURCE_BYTES and len(raw) == before.st_size == after.st_size
        and (before.st_dev, before.st_ino, before.st_mtime_ns) == (opened.st_dev, opened.st_ino, opened.st_mtime_ns)
        == (after.st_dev, after.st_ino, after.st_mtime_ns), "An input changed while it was read.")
    return raw


def _document(path, kind):
    path = checked_path(path, existing=True, file=True)
    raw = _read_file(path)
    try:
        text = raw.decode("utf-8")
    except UnicodeError as error:
        raise SemanticReviewError("Source documents must be complete UTF-8 text.") from error
    return {"kind": kind, "path": str(path), "bytes": len(raw), "sha256": _digest_bytes(raw), "text": text}


def _one_line(text, label, *, common=False):
    marker = rf"^\*\*共同{re.escape(label)}\*\*：([^\r\n]+)\r?$" if common else rf"^- {re.escape(label)}：([^\r\n]+)\r?$"
    matches = list(re.finditer(marker, text, re.MULTILINE))
    _require(len(matches) <= 1, f"A material field is duplicated: {label}")
    return matches[0].group(1) if matches else None


def _common_source(prefix):
    marker = re.search(r"^\*\*共同原文\*\*\s*\r?$", prefix, re.MULTILINE)
    if marker is None:
        return None
    remainder = prefix[marker.end():]
    next_field = re.search(r"^\*\*共同问题\*\*：", remainder, re.MULTILINE)
    return (remainder[:next_field.start()] if next_field else remainder).strip("\r\n")


def _answer(section):
    line = _one_line(section, "作答")
    if line is not None:
        return line
    marker = re.search(r"^作答：\s*\r?$", section, re.MULTILINE)
    _require(marker is not None, "A sample is missing its complete answer.")
    remainder = section[marker.end():]
    next_field = re.search(r"^- 草拟预期：", remainder, re.MULTILINE)
    _require(next_field is not None, "An answer block has no explicit ending field; extraction will not guess.")
    result = remainder[:next_field.start()].strip("\r\n")
    _require(result.strip(), "A sample answer is empty.")
    return result


def extract_pairs(text):
    headings = list(re.finditer(r"^## (PC\d{2})：([^\r\n]+)\r?$", text, re.MULTILINE))
    _require(tuple(match.group(1) for match in headings) == PAIR_IDS,
        "This version requires all eleven unique ordered PC01–PC11 pair headings.")
    pairs = []
    for heading in headings:
        pair_id = heading.group(1)
        next_heading = re.search(r"^## ", text[heading.end():], re.MULTILINE)
        end = heading.end() + next_heading.start() if next_heading else len(text)
        material = text[heading.start():end]
        sample_headings = list(re.finditer(r"^### (PC\d{2}-[AB])\r?$", material, re.MULTILINE))
        _require([match.group(1) for match in sample_headings] == [f"{pair_id}-A", f"{pair_id}-B"],
            "Every pair must contain exactly its own A and B sample headings.")
        _require(len(re.findall(r"^### ", material, re.MULTILINE)) == 2,
            "Unknown sample subsections are not silently ignored.")
        prefix = material[:sample_headings[0].start()]
        shared_source = _common_source(prefix)
        shared_question = _one_line(prefix, "问题", common=True)
        shared_claim = _one_line(material, "关注命题", common=True)
        samples = []
        for index, sample_heading in enumerate(sample_headings):
            sample_end = sample_headings[index + 1].start() if index + 1 < len(sample_headings) else len(material)
            section = material[sample_heading.end():sample_end]
            source = _one_line(section, "原文") or shared_source
            question = _one_line(section, "问题") or shared_question
            claim = _one_line(section, "关注命题") or shared_claim
            expectation = _one_line(section, "草拟预期")
            _require(all(isinstance(field, str) and field.strip() for field in (source, question, claim, expectation)),
                "A sample lacks source, question, focus claim or explicitly unapproved draft notes.")
            sample = {"sample_id": sample_heading.group(1), "source": source, "question": question,
                "answer": _answer(section), "focus_claim": claim, "unapproved_draft_expectation": expectation,
                "original_section_markdown": section}
            samples.append({**sample, "material_sha256": _digest(sample)})
        pairs.append({"pair_id": pair_id, "title": heading.group(2), "complete_pair_markdown": material,
            "material_sha256": _digest_bytes(material.encode("utf-8")), "samples": samples})
    return pairs


def load_corpus(draft_path=DEFAULT_DRAFT, suite_path=DEFAULT_SUITE):
    draft = _document(draft_path, "unreviewed_contrast_draft")
    suite_record = _document(suite_path, "unreviewed_quality_fixture")
    suite = _strict_json(suite_record["text"].encode("utf-8"))
    _require(isinstance(suite, dict) and type(suite.get("schema_version")) is int and suite["schema_version"] == 1
        and isinstance(suite.get("suite_id"), str) and suite["suite_id"] and isinstance(suite.get("annotation"), dict)
        and suite["annotation"].get("source_kind") == "synthetic_non_private",
        "Only explicitly synthetic non-private version-one fixtures are accepted.")
    _require(isinstance(suite.get("courses"), dict) and bool(suite["courses"]) and isinstance(suite.get("cases"), list),
        "The quality fixture must retain complete courses and cases.")
    documents = [draft, suite_record]
    external_files = {}
    for course in suite["courses"].values():
        _require(isinstance(course, dict) and isinstance(course.get("source"), dict) and isinstance(course["source"].get("segments"), list)
            and bool(course["source"]["segments"]), "A fixture course is missing complete source segments.")
        for segment in course["source"]["segments"]:
            _require(isinstance(segment, dict), "A source segment is not an object.")
            if "text_file" in segment:
                relative = segment["text_file"]
                _require(isinstance(relative, str) and relative and "\\" not in relative and ":" not in relative,
                    "An external fixture source name is invalid.")
                relative_path = PurePosixPath(relative)
                _require(not relative_path.is_absolute() and ".." not in relative_path.parts,
                    "External source files cannot escape the fixture directory.")
                source_path = checked_path(Path(suite_record["path"]).parent / relative_path, existing=True, file=True)
                _require(source_path.is_relative_to(Path(suite_record["path"]).parent), "A source escaped its fixture directory.")
                if str(source_path) not in external_files:
                    external_files[str(source_path)] = _document(source_path, "complete_external_fixture_source")
            else:
                _require(isinstance(segment.get("text"), str) and segment["text"].strip(), "A fixture source segment is empty.")
    documents.extend(external_files.values())
    cases = suite["cases"]
    _require(all(isinstance(case, dict) and isinstance(case.get("case_id"), str) and case["case_id"]
        and case.get("course_id") in suite["courses"] for case in cases)
        and len({case["case_id"] for case in cases}) == len(cases), "Fixture case identities are missing or duplicated.")
    corpus = {"draft_path": draft["path"], "suite_path": suite_record["path"], "suite_id": suite["suite_id"],
        "source_kind": "synthetic_non_private", "documents": documents, "pairs": extract_pairs(draft["text"]),
        "quality_fixture_linkage": "Preserved context only; no assertion that its cases correspond one-to-one with the contrast pairs."}
    return corpus


def make_package(corpus):
    reviews = []
    for pair in corpus["pairs"]:
        for sample in pair["samples"]:
            reviews.append({"sample_id": sample["sample_id"], "status": "pending", "decision": None,
                "claim_relation": None, "rationale": "", "evaluation_weight": None, "evidence": [],
                "scoring": {"mode": None, "max_points": None, "awarded_points": None, "withheld_reason": "", "rubric_points": []}})
    return {"schema_version": 1, "package_id": f"cookie-semantic-review-{uuid4().hex}", "created_at": _now(),
        "kind": PACKAGE_KIND, "corpus": deepcopy(corpus), "corpus_sha256": _digest(corpus),
        "reviewer": {"id": "", "name": "", "professional_background": "", "reviewed_at": None},
        "sample_reviews": reviews, "pair_reviews": [{"pair_id": pair["pair_id"], "status": "pending",
            "expected_relationship": None, "rationale": ""} for pair in corpus["pairs"]]}


def _keys(value, expected, label):
    _require(isinstance(value, dict) and set(value) == expected, f"{label} contains missing or unknown fields.")


def _text(value, label, *, pending=True):
    _require(isinstance(value, str), f"{label} must be text.")
    if not pending:
        _require(bool(value.strip()), f"{label} cannot be blank.")


def _integer(value, label, minimum, maximum, *, nullable=False):
    if nullable and value is None:
        return
    _require(type(value) is int and minimum <= value <= maximum, f"{label} must be an integer in {minimum}..{maximum}, not a boolean.")


def _timestamp(value, label, *, nullable=False):
    if value is None and nullable:
        return None
    _require(isinstance(value, str), f"{label} must be a timezone-aware ISO timestamp.")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise SemanticReviewError(f"{label} is not an ISO timestamp.") from error
    _require(parsed.tzinfo is not None and parsed.utcoffset() is not None
        and parsed <= datetime.now(timezone.utc) + timedelta(minutes=5), f"{label} must have a timezone and cannot be in the future.")
    return parsed


def _evidence(value, sample, label):
    _require(isinstance(value, list) and len(value) <= 30, f"{label} must be a bounded evidence array.")
    identities = set()
    for record in value:
        _keys(record, {"field", "quote"}, label)
        _require(isinstance(record["field"], str) and record["field"] in {"source", "question", "answer"} and isinstance(record["quote"], str)
            and record["quote"].strip() and record["quote"] in sample[record["field"]],
            "Evidence must be an exact quote from the complete source, question or answer; this is not a semantic proof.")
        identity = (record["field"], record["quote"])
        _require(identity not in identities, "Evidence contains duplicated quotes.")
        identities.add(identity)


def _scoring(value, sample, decision):
    _keys(value, SCORING_KEYS, "Scoring")
    _require(value["mode"] is None or isinstance(value["mode"], str) and value["mode"] in {"scored", "withheld"}, "Unknown scoring mode.")
    _integer(value["max_points"], "Maximum points", 1, 10000, nullable=True)
    _integer(value["awarded_points"], "Awarded points", 0, 10000, nullable=True)
    _text(value["withheld_reason"], "Withheld reason")
    points = value["rubric_points"]
    _require(isinstance(points, list) and len(points) <= 30, "Rubric points must be a bounded array.")
    identifiers = set()
    for point in points:
        _keys(point, RUBRIC_KEYS, "Rubric point")
        _require(isinstance(point["id"], str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", point["id"])
            and point["id"] not in identifiers, "Rubric identities must be unique simple strings.")
        identifiers.add(point["id"])
        _text(point["description"], "Rubric description", pending=False)
        _text(point["reason"], "Rubric reason", pending=False)
        _integer(point["max_points"], "Rubric maximum", 1, 10000)
        _integer(point["awarded_points"], "Rubric award", 0, point["max_points"])
        _evidence(point["evidence"], sample, "Rubric evidence")
        _require(bool(point["evidence"]), "Every scored rubric point needs explicit material evidence.")
    if value["mode"] == "scored":
        _require(value["max_points"] is not None and value["awarded_points"] is not None and points,
            "A selected scored mode cannot retain missing scores or rubric rows.")
        _require(not value["withheld_reason"].strip() and sum(point["max_points"] for point in points) == value["max_points"]
            and sum(point["awarded_points"] for point in points) == value["awarded_points"], "Scores must exactly match all rubric rows.")
        if decision is not None:
            _require(decision != "undetermined", "Undetermined judgments must withhold numeric scores.")
            expected = value["awarded_points"] == value["max_points"] if decision == "correct" else (
                0 < value["awarded_points"] < value["max_points"] if decision == "partially_correct" else value["awarded_points"] == 0)
            _require(expected, "Decision and score boundaries contradict each other.")
    elif value["mode"] == "withheld":
        _require(value["max_points"] is None and value["awarded_points"] is None and not points
            and value["withheld_reason"].strip() and decision in {None, "undetermined"}, "Withheld scores need a reason and no numeric rubric.")
    else:
        _require(value["max_points"] is None and value["awarded_points"] is None and not points,
            "Choose a scoring mode explicitly before entering numerical scores.")


def validate_package(package):
    _keys(package, {"schema_version", "package_id", "created_at", "kind", "corpus", "corpus_sha256", "reviewer", "sample_reviews", "pair_reviews"}, "Package")
    _require(type(package["schema_version"]) is int and package["schema_version"] == 1 and package["kind"] == PACKAGE_KIND
        and isinstance(package["package_id"], str) and re.fullmatch(r"cookie-semantic-review-[a-f0-9]{32}", package["package_id"]),
        "Unknown package version or identity.")
    created = _timestamp(package["created_at"], "Creation time")
    corpus = package["corpus"]
    _require(isinstance(corpus, dict) and _digest(corpus) == package["corpus_sha256"], "The immutable material checksum changed.")
    _keys(corpus, {"draft_path", "suite_path", "suite_id", "source_kind", "documents", "pairs", "quality_fixture_linkage"}, "Corpus")
    current = load_corpus(corpus["draft_path"], corpus["suite_path"])
    _require(_canonical(current) == _canonical(corpus), "Source bytes, extracted samples or fixture files no longer match this package version.")
    samples = {sample["sample_id"]: sample for pair in current["pairs"] for sample in pair["samples"]}
    _require(len(samples) == 22 and tuple(pair["pair_id"] for pair in current["pairs"]) == PAIR_IDS,
        "The package must retain every one of the 22 samples and eleven pairs.")
    reviewer = package["reviewer"]
    _keys(reviewer, {"id", "name", "professional_background", "reviewed_at"}, "Reviewer")
    for key in ("id", "name", "professional_background"):
        _text(reviewer[key], f"Reviewer {key}")
    reviewed = _timestamp(reviewer["reviewed_at"], "Review time", nullable=True)
    _require(reviewed is None or reviewed >= created, "Review time cannot precede package creation.")
    incomplete = []
    if not all(reviewer[key].strip() for key in ("id", "name", "professional_background")) or reviewed is None:
        incomplete.append("reviewer_identity_background_or_review_time_missing")
    reviews = package["sample_reviews"]
    _require(isinstance(reviews, list) and len(reviews) == 22 and all(isinstance(record, dict) for record in reviews),
        "Sample reviews must retain all 22 records.")
    _require({record.get("sample_id") for record in reviews} == set(samples), "Sample reviews contain missing, duplicate or unknown identities.")
    for review in reviews:
        _keys(review, SAMPLE_KEYS, "Sample review")
        _require(isinstance(review["status"], str) and review["status"] in {"pending", "confirmed"}
            and (review["decision"] is None or isinstance(review["decision"], str) and review["decision"] in DECISIONS)
            and (review["claim_relation"] is None or isinstance(review["claim_relation"], str) and review["claim_relation"] in CLAIM_RELATIONS),
            "Unknown sample review status or decision.")
        _text(review["rationale"], "Sample rationale")
        _integer(review["evaluation_weight"], "Evaluation weight", 1, 100, nullable=True)
        sample = samples[review["sample_id"]]
        _evidence(review["evidence"], sample, "Sample evidence")
        _scoring(review["scoring"], sample, review["decision"])
        evidence_fields = {record["field"] for record in review["evidence"]}
        if review["status"] != "confirmed" or review["decision"] is None or review["claim_relation"] is None \
            or not review["rationale"].strip() or review["evaluation_weight"] is None or review["scoring"]["mode"] is None \
            or not {"source", "answer"} <= evidence_fields:
            incomplete.append(f"{review['sample_id']}: pending decision, rationale, weight, scoring boundary or source/answer evidence")
    pairs = package["pair_reviews"]
    _require(isinstance(pairs, list) and len(pairs) == 11 and all(isinstance(record, dict) for record in pairs)
        and {record.get("pair_id") for record in pairs} == set(PAIR_IDS), "Pair reviews contain missing, duplicate or unknown identities.")
    for review in pairs:
        _keys(review, {"pair_id", "status", "expected_relationship", "rationale"}, "Pair review")
        _require(isinstance(review["status"], str) and review["status"] in {"pending", "confirmed"}
            and (review["expected_relationship"] is None or isinstance(review["expected_relationship"], str)
                and review["expected_relationship"] in PAIR_RELATIONS), "Unknown pair relationship.")
        _text(review["rationale"], "Pair rationale")
        if review["status"] != "confirmed" or review["expected_relationship"] is None or not review["rationale"].strip():
            incomplete.append(f"{review['pair_id']}: pending relationship or rationale")
    return {"state": "draft_incomplete" if incomplete else "self_attested_review_fields_complete", "package_id": package["package_id"],
        "structural_integrity_valid": True, "current_source_bytes_verified": True,
        "pairs": 11, "samples": 22, "review_fields_complete": not incomplete, "incomplete": incomplete,
        "human_identity_verified": False, "semantic_correctness_verified": False, "gold_eligible": False, "model_correctness_rate": None,
        "limitation": "Presence, checksums and quote inclusion do not authenticate a person, infer semantic entailment or certify a gold standard."}


def confirmation_template(package_sha256):
    return {"schema_version": 1, "package_sha256": package_sha256, "reviewer_id": "", "declared_role": None,
        "statement_code": None, "confirmed_at": None, "acknowledgements": {name: False for name in ACKNOWLEDGEMENTS}}


def validate_confirmation(confirmation, package, package_bytes):
    _keys(confirmation, {"schema_version", "package_sha256", "reviewer_id", "declared_role", "statement_code", "confirmed_at", "acknowledgements"}, "Confirmation")
    _require(type(confirmation["schema_version"]) is int and confirmation["schema_version"] == 1
        and confirmation["package_sha256"] == _digest_bytes(package_bytes), "Confirmation must bind the exact current package file bytes.")
    _require(confirmation["declared_role"] == "human_domain_reviewer" and confirmation["statement_code"] == CONFIRMATION_CODE
        and confirmation["reviewer_id"] == package["reviewer"]["id"], "An explicit self-attested human confirmation for the same reviewer is required; agent authorization is not accepted.")
    confirmed = _timestamp(confirmation["confirmed_at"], "Confirmation time")
    _require(confirmed >= _timestamp(package["reviewer"]["reviewed_at"], "Review time"), "Confirmation cannot precede the declared review.")
    _keys(confirmation["acknowledgements"], set(ACKNOWLEDGEMENTS), "Acknowledgements")
    _require(all(value is True for value in confirmation["acknowledgements"].values()),
        "Every explicit human acknowledgement is required; pending template values cannot authorize sealing.")


def _new_partial(output, sources):
    output = checked_path(output)
    partial = checked_path(output.with_name(output.name + ".partial"))
    _require(not output.exists() and not partial.exists(), "Output or partial already exists; old files will not be overwritten or deleted.")
    for source in sources:
        source = checked_path(source, existing=True)
        _require(output != source and not source.is_relative_to(output) and not output.is_relative_to(source)
            and partial != source and not source.is_relative_to(partial), "Output must be separate from every source input.")
    output.parent.mkdir(parents=True, exist_ok=True)
    checked_path(output.parent, existing=True)
    partial.mkdir()
    checked_path(partial, existing=True)
    return output, partial


def _write_new(path, raw):
    path = checked_path(path)
    _require(not path.exists(), "An output file already exists; overwrite is forbidden.")
    with path.open("xb") as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    _require(_read_file(path) == raw, "A written artifact failed its exact byte verification.")
    return {"name": path.name, "bytes": len(raw), "sha256": _digest_bytes(raw)}


def _publish(output, partial, manifest):
    _write_new(partial / "manifest.json", _json_bytes(manifest))
    checked_path(partial, existing=True)
    checked_path(output)
    _require(not output.exists(), "Final output appeared during preparation; publication refused.")
    partial.rename(output)
    checked_path(output, existing=True)


def _failure(partial, error):
    try:
        _write_new(partial / "failure.json", _json_bytes({"state": "failed_partial_not_published", "failed_at": _now(),
            "error_type": type(error).__name__, "message": str(error) if isinstance(error, SemanticReviewError) else "Local artifact creation failed; preserved partial for inspection."}))
    except (OSError, SemanticReviewError):
        pass


def _automatic_output(prefix):
    return DEFAULT_OUTPUT_ROOT / f"{prefix}-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{uuid4().hex[:8]}"


def prepare(*, draft_path=DEFAULT_DRAFT, suite_path=DEFAULT_SUITE, output=None):
    corpus = load_corpus(draft_path, suite_path)
    package = make_package(corpus)
    package_bytes = _json_bytes(package)
    output, partial = _new_partial(output or _automatic_output("pending-review"), [Path(record["path"]) for record in corpus["documents"]])
    try:
        files = [_write_new(partial / "review-package.json", package_bytes),
            _write_new(partial / "human-confirmation.template.json", _json_bytes(confirmation_template(_digest_bytes(package_bytes)))),
            _write_new(partial / "READ-ME.md", REVIEW_INSTRUCTIONS.encode("utf-8"))]
        _require(_canonical(load_corpus(draft_path, suite_path)) == _canonical(corpus), "Source material changed while preparing the package.")
        manifest = {"schema_version": 1, "state": "prepared_pending_human_review", "created_at": _now(),
            "package_id": package["package_id"], "corpus_sha256": package["corpus_sha256"], "files": files,
            "human_identity_verified": False, "semantic_correctness_verified": False, "gold_eligible": False,
            "model_calls": 0, "production_sql_connections": 0, "source_files_modified": False}
        _publish(output, partial, manifest)
    except BaseException as error:
        _failure(partial, error)
        raise
    return {**manifest, "output": str(output), "package": str(output / "review-package.json"),
        "artifacts": [{**record, "path": str(output / record["name"])} for record in files]}


def seal(*, package_path, confirmation_path, output=None):
    package_path = checked_path(package_path, existing=True, file=True)
    confirmation_path = checked_path(confirmation_path, existing=True, file=True)
    package_bytes, confirmation_bytes = _read_file(package_path), _read_file(confirmation_path)
    package, confirmation = _strict_json(package_bytes), _strict_json(confirmation_bytes)
    validation = validate_package(package)
    _require(validation["review_fields_complete"], "The package still has pending or incomplete human review fields; sealing refused.")
    validate_confirmation(confirmation, package, package_bytes)
    sources = [package_path, confirmation_path, *(Path(record["path"]) for record in package["corpus"]["documents"])]
    output, partial = _new_partial(output or _automatic_output("integrity-sealed-review"), sources)
    try:
        files = [_write_new(partial / "review-package.json", package_bytes),
            _write_new(partial / "human-confirmation.json", confirmation_bytes)]
        _require(_read_file(package_path) == package_bytes and _read_file(confirmation_path) == confirmation_bytes,
            "The reviewed package or its confirmation changed during sealing.")
        validate_package(package)
        manifest = {"schema_version": 1, "state": "integrity_sealed_self_attested_review", "sealed_at": _now(),
            "package_id": package["package_id"], "corpus_sha256": package["corpus_sha256"], "files": files,
            "reviewer_declared_id": package["reviewer"]["id"], "human_identity_verified": False,
            "semantic_correctness_verified": False, "gold_eligible": False, "model_correctness_rate": None,
            "model_calls": 0, "production_sql_connections": 0, "source_files_modified": False,
            "confirmation_scope": "Self-attested structured confirmation bound to exact package bytes; not authenticated identity or semantic certification.",
            "limitation": "Checksums freeze what was declared. A domain reviewer must actually review the material; this tool cannot prove that they did or authorize Agent-authored gold."}
        _publish(output, partial, manifest)
    except BaseException as error:
        _failure(partial, error)
        raise
    return {**manifest, "output": str(output), "artifacts": [{**record, "path": str(output / record["name"])} for record in files]}


REVIEW_INSTRUCTIONS = """# 人工语义审阅包（未批准）

请由用户或具备相关领域知识的人实际阅读并填写；Agent 不得替人签确认。
这是离线合成材料，不读取生产课程、成绩、配置，也不调用模型或数据库。

1. `corpus` 保存整份草案、原质量 fixture、外部全文和 11 对/22 个样本。不要编辑。
2. 先将 review-package.json 另存为 D 盘工作副本，再只填写 `reviewer`、`sample_reviews`、`pair_reviews`；原包和 manifest 保留。
   草拟预期供审阅，不是默认正确答案。原 manifest 记录初始空模板的字节，不描述未来工作副本。
3. 每个样本填写 decision、关注命题的 claim_relation、rationale、evaluation_weight(1..100)。
4. 正常评分选 `scoring.mode=scored`，补齐 max_points/awarded_points 和全部 rubric_points；和数及分数边界必须一致。
   无法确定评分选 decision=undetermined、mode=withheld，解释 withheld_reason，数字留 null，rubric_points 留空；待复核不是零分。
5. evidence 的 field 只用 source/question/answer，quote 必须是该样本完整材料中的原话。
   精确引用只证明文字存在，不证明引用支持判断；必须人工读上下文、否定和适用条件。
6. 每对填写 expected_relationship(judgment_changes/judgment_equivalent/evidence_changes/other) 与理由；不只比较分数。
7. 填完后自行记录时区明确的 reviewed_at，并运行 validate。工具不会判断你填写的语义是否正确。
8. 若确实完成审阅，由人另存 human-confirmation.json：更新 package_sha256 为编辑后文件的 SHA256，
   reviewer_id 与包相同，declared_role=human_domain_reviewer，statement_code=self_attested_human_review_of_exact_package，
   confirmed_at 带时区，所有 acknowledgements 由人逐项确认。模板默认 false，不能直接拿去封存。
9. seal 只建立不可覆盖的“完整性封存/自我声明审阅记录”，始终 human_identity_verified=false、
   semantic_correctness_verified=false、gold_eligible=false，不接入现有 benchmark，不发布模型正确率。

文件路径和 SHA256 是版本绑定；原草案或来源改变后，旧包须保留并另行 prepare 新版本。
输出和临时文件在 D 盘；父子目录字节不能重复相加，本机封存不是异机备份。
"""


def main(argv=None):
    parser = argparse.ArgumentParser(description="Offline pending-human semantic-review packages; no SQL, models or gold certification.")
    commands = parser.add_subparsers(dest="command", required=True)
    prepare_parser = commands.add_parser("prepare", help="Preserve complete synthetic material and empty human-review fields.")
    prepare_parser.add_argument("--draft", type=Path, default=DEFAULT_DRAFT)
    prepare_parser.add_argument("--suite", type=Path, default=DEFAULT_SUITE)
    prepare_parser.add_argument("--output", type=Path)
    validate_parser = commands.add_parser("validate", help="Check structure/current-source integrity, not semantic correctness.")
    validate_parser.add_argument("--package", type=Path, required=True)
    validate_parser.add_argument("--require-complete", action="store_true", help="Exit 3 while human-review fields remain pending.")
    seal_parser = commands.add_parser("seal", help="Freeze exact complete declarations plus separately human-entered confirmation; never certify gold.")
    seal_parser.add_argument("--package", type=Path, required=True)
    seal_parser.add_argument("--human-confirmation", type=Path, required=True)
    seal_parser.add_argument("--output", type=Path)
    arguments = parser.parse_args(argv)
    try:
        if arguments.command == "prepare":
            result = prepare(draft_path=arguments.draft, suite_path=arguments.suite, output=arguments.output)
        elif arguments.command == "seal":
            result = seal(package_path=arguments.package, confirmation_path=arguments.human_confirmation, output=arguments.output)
        else:
            package_bytes = _read_file(arguments.package)
            result = validate_package(_strict_json(package_bytes))
            result.update(package_path=str(checked_path(arguments.package, existing=True, file=True)), package_file_sha256=_digest_bytes(package_bytes))
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
        return 3 if arguments.command == "validate" and arguments.require_complete and not result["review_fields_complete"] else 0
    except (OSError, SemanticReviewError, TypeError, KeyError, OverflowError) as error:
        print(json.dumps({"state": "refused", "error_type": type(error).__name__, "message": str(error),
            "human_identity_verified": False, "semantic_correctness_verified": False, "gold_eligible": False}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
