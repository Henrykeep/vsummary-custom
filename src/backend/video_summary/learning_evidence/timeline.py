"""Pure, read-only construction of learning evidence from already saved records.

A knowledge target is identified by its saved source anchors and public learning
objective.  That makes the identifier stable when the same practice content is
regenerated, while a changed objective or a changed source anchor produces a new
target instead of overwriting the old relation.  Families keep those versions
together so the API can explain what changed without inventing a mastery score.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import json
import math
import unicodedata

from backend.video_summary.practice.reviews import bind_review_answers, describe_review_question, index_review_questions, review_question_is_readable


RETENTION_INTERVAL = timedelta(hours=24)
EXCERPT_LENGTH = 120
PROMPT_EXCERPT_LENGTH = 240


def _utc(value):
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


def _iso(value):
    value = _utc(value)
    return value.isoformat() if value is not None else None


def _normalized(value):
    if not isinstance(value, str):
        return ""
    return " ".join(unicodedata.normalize("NFKC", value).split())


def _excerpt(value, length=EXCERPT_LENGTH):
    value = _normalized(value)
    return value if len(value) <= length else value[:length] + "…"


def _digest(value):
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _anchors(question, series_id, video_id):
    result = []
    citations = question.get("citations")
    if not isinstance(citations, list):
        return result
    for citation in citations:
        slots = citation.get("slots") if isinstance(citation, dict) else None
        if not isinstance(slots, list):
            continue
        for slot in slots:
            if not isinstance(slot, dict) or slot.get("target_type") != "video":
                continue
            if slot.get("series_id") not in (None, series_id) or slot.get("video_id") not in (None, video_id):
                continue
            start, end = slot.get("start_seconds"), slot.get("end_seconds")
            text = slot.get("text")
            if (not _number(start) or not _number(end) or start < 0 or end < start
                    or not isinstance(text, str) or not text.strip()):
                continue
            quote = _normalized(text)
            if not quote:
                continue
            result.append({"start": round(float(start), 3), "end": round(float(end), 3), "quote": quote})
    unique = {(anchor["start"], anchor["end"], anchor["quote"]): anchor for anchor in result}
    return [unique[key] for key in sorted(unique)]


def _public_anchor(anchor):
    return {"start_seconds": anchor["start"], "end_seconds": anchor["end"],
        "quote_excerpt": _excerpt(anchor["quote"]), "quote_sha256": hashlib.sha256(anchor["quote"].encode("utf-8")).hexdigest()}


def question_identity(series_id, video_id, set_id, question):
    """Return the stable target/family identity, or None for an unreadable question."""
    if not review_question_is_readable(question):
        return None
    objective = _normalized(question.get("learning_objective"))
    anchors = _anchors(question, series_id, video_id)
    if objective and anchors:
        target_id = "kt_" + _digest([series_id, video_id, objective,
            [[anchor["start"], anchor["end"], anchor["quote"]] for anchor in anchors]])[:24]
        family_id = "kf_" + _digest([series_id, video_id, objective])[:24]
        link_status = "source"
    else:
        target_id = "ktq_" + _digest([series_id, video_id, set_id, question["id"]])[:24]
        family_id = None
        link_status = "question_only"
    return {"target_id": target_id, "family_id": family_id, "objective": _normalized(question.get("learning_objective")),
        "anchors": anchors, "link_status": link_status}


def _evidence(question, attempt, answer_row, stale, practice):
    evidence = describe_review_question(question, answer_row, stale=stale, attempt_status="succeeded",
        grading_version=None, source_version=practice["source_version"])
    identity = question_identity(practice["series_id"], practice["video_id"], practice["set_id"], question)
    anchors = [_public_anchor(anchor) for anchor in identity["anchors"]] if identity is not None else []
    created_at = _utc(attempt.get("created_at"))
    return {"kind": "attempt", "set_id": practice["set_id"], "question_id": question["id"],
        "attempt_id": attempt["id"], "job_id": attempt.get("job_id"), "source_version": practice["source_version"],
        "question_type": question.get("type", "short_answer"), "created_at": _iso(created_at),
        "assessment_status": evidence["assessment_status"], "score": evidence["score"],
        "max_score": question.get("max_score"), "grading_version": None,
        "anchors": anchors, "stale": bool(stale), "reliable": False,
        "navigation": {"set_id": practice["set_id"], "question_id": question["id"],
            "attempt_id": attempt["id"], "source_version": practice["source_version"]}}


def _issue_evidence(issue):
    return {"kind": "issue", "issue_id": issue["id"], "set_id": issue["set_id"], "question_id": issue["question_id"],
        "attempt_id": issue.get("attempt_id"), "target": issue.get("target"), "state": issue.get("state", "pending"),
        "source_version": issue.get("source_version"), "created_at": _iso(issue.get("created_at")), "reliable": False,
        "navigation": {"issue_id": issue["id"], "set_id": issue["set_id"], "question_id": issue["question_id"],
            "attempt_id": issue.get("attempt_id")}}


def _read_evidence(group, marks, progress):
    result = []
    seen = set()
    anchors = group["anchors"]
    if not anchors:
        return result
    starts = [anchor["start"] for anchor in anchors]
    ends = [anchor["end"] for anchor in anchors]
    for mark in marks:
        mark_id = mark.get("id")
        if mark_id in seen:
            continue
        start, end = mark.get("start_seconds"), mark.get("end_seconds")
        quote = _normalized(mark.get("quote"))
        overlap = (start is not None and end is not None
            and any(start <= anchor["end"] and end >= anchor["start"] for anchor in anchors))
        contained = bool(quote) and any(quote in anchor["quote"] or anchor["quote"] in quote for anchor in anchors)
        if not (overlap or contained):
            continue
        seen.add(mark_id)
        result.append({"kind": "reading_mark", "mark_id": mark_id, "mark_kind": mark.get("kind"),
            "video_id": mark.get("video_id"), "title": _excerpt(mark.get("title") or ""),
            "source_kind": mark.get("source_kind"), "source_version": mark.get("source_version"),
            "quote_excerpt": _excerpt(quote), "start_seconds": start, "end_seconds": end,
            "created_at": _iso(mark.get("created_at")), "reliable": True,
            "navigation": {"mark_id": mark_id, "video_id": mark.get("video_id"),
                "start_seconds": start, "end_seconds": end}})
    record = progress
    if record is not None:
        position = record.get("position_seconds")
        completed = record.get("completed") is True
        passed = completed or (_number(position) and position >= max(ends))
        if passed:
            result.append({"kind": "learning_progress", "video_id": record.get("video_id"),
                "position_seconds": position, "completed": completed,
                "last_studied_at": _iso(record.get("last_studied_at")),
                "source_version": record.get("source_version"),
                "source_current": record.get("source_version") == record.get("current_source_version"),
                "reliable": True,
                "navigation": {"video_id": record.get("video_id"), "position_seconds": position}})
    result.sort(key=lambda item: (item.get("created_at") or item.get("last_studied_at") or "", item["kind"],
        item.get("mark_id") or ""))
    return result


def _anchor_diff(old, new):
    old_map = {(anchor["start"], anchor["end"]): anchor for anchor in old["anchors"]}
    new_map = {(anchor["start"], anchor["end"]): anchor for anchor in new["anchors"]}
    added = [_public_anchor(new_map[key]) for key in sorted(set(new_map) - set(old_map))]
    removed = [_public_anchor(old_map[key]) for key in sorted(set(old_map) - set(new_map))]
    changed = []
    for key in sorted(set(old_map) & set(new_map)):
        if old_map[key]["quote"] != new_map[key]["quote"]:
            changed.append({"start_seconds": key[0], "end_seconds": key[1],
                "before": _public_anchor(old_map[key]), "after": _public_anchor(new_map[key])})
    return {"from_target_id": old["target_id"], "to_target_id": new["target_id"],
        "source_version": {"from": old["source_versions_max"], "to": new["source_versions_max"]},
        "objective_changed": old["objective"] != new["objective"],
        "added_anchors": added, "removed_anchors": removed, "changed_anchors": changed}


def _apply_family_history(groups):
    families = {}
    for target in groups.values():
        if target["family_id"] is not None:
            families.setdefault(target["family_id"], []).append(target)
    for members in families.values():
        members.sort(key=lambda item: (item["source_versions_max"], item["first_seen_at"], item["target_id"]))
        for index, target in enumerate(members):
            successor = members[index + 1] if index + 1 < len(members) else None
            predecessor = members[index - 1] if index > 0 else None
            target["superseded"] = successor is not None
            target["superseded_by"] = successor["target_id"] if successor is not None else None
            target["changes_to_successor"] = _anchor_diff(target, successor) if successor is not None else None
            target["changes_from_predecessor"] = _anchor_diff(predecessor, target) if predecessor is not None else None


def _has_evidence(target):
    return any((target["attempts"], target["issues"], target["read"], target["applied"],
        target["practice_evidence"], target["stale_evidence"]))


def _apply_anchor_peers(groups):
    peers = {}
    for target in groups.values():
        if target["link_status"] != "source" or not _has_evidence(target):
            continue
        key = (target["video_id"],
            tuple((anchor["start"], anchor["end"], anchor["quote"]) for anchor in target["anchors"]))
        peers.setdefault(key, []).append(target)
    for members in peers.values():
        for target in members:
            related = [other for other in members
                if other is not target and other["objective"] != target["objective"]]
            related.sort(key=lambda item: (item["first_seen_at"] or datetime.min.replace(tzinfo=timezone.utc),
                item["target_id"]))
            target["same_anchor_targets"] = [{"target_id": item["target_id"],
                "objective_excerpt": _excerpt(item["objective"]), "first_seen_at": _iso(item["first_seen_at"]),
                "source_version": item["source_versions_max"]} for item in related]


def build_timeline(*, practices, reading_marks, progress, issues):
    """Aggregate saved practice, reading and pending-review rows without any write."""
    groups = {}
    instance_targets = {}
    variant_candidates = []
    pending_issue_keys = set()
    pending_attempt_keys = set()

    for practice in practices:
        questions = practice["questions"] if isinstance(practice["questions"], list) else []
        indexed = index_review_questions(questions)
        if not indexed:
            continue
        stale = practice["source_version"] != practice["current_source_version"]
        bound_attempts = []
        for attempt in practice["attempts"]:
            if not isinstance(attempt.get("result"), dict):
                continue
            bound = bind_review_answers(questions, attempt.get("answers"), attempt["result"])
            if bound is not None:
                bound_attempts.append((attempt, bound))
        for number, question in enumerate(questions, 1):
            identity = question_identity(practice["series_id"], practice["video_id"], practice["set_id"], question)
            if identity is None:
                continue
            target = groups.setdefault(identity["target_id"], {
                "target_id": identity["target_id"], "family_id": identity["family_id"],
                "objective": identity["objective"], "link_status": identity["link_status"],
                "anchors": identity["anchors"], "question_excerpt": _excerpt(question.get("prompt"), PROMPT_EXCERPT_LENGTH),
                "series_id": practice["series_id"], "series_title": practice["series_title"],
                "video_id": practice["video_id"], "video_title": practice["video_title"],
                "current_source_version": practice["current_source_version"],
                "instances": [], "attempts": [], "issues": [], "applied": [],
                "read": [], "source_versions": set(), "first_seen_at": None})
            first_seen = _utc(practice["set_created_at"])
            target["first_seen_at"] = first_seen if target["first_seen_at"] is None else min(target["first_seen_at"], first_seen)
            target["source_versions"].add(practice["source_version"])
            target["instances"].append({"set_id": practice["set_id"], "question_id": question["id"],
                "number": number, "stale": stale, "source_version": practice["source_version"]})
            instance_targets[(practice["set_id"], question["id"])] = identity["target_id"]
            for attempt, bound in bound_attempts:
                evidence = _evidence(question, attempt, bound.get(question["id"]), stale, practice)
                evidence["question_number"] = number
                target["attempts"].append(evidence)
                if (evidence["assessment_status"] == "consolidated"
                        and evidence["question_type"] == "short_answer"
                        and not stale and identity["link_status"] == "source"):
                    variant = question.get("variant")
                    origin = practice.get("variant_origin")
                    if (isinstance(variant, dict) and isinstance(variant.get("focus_ids"), list)
                            and isinstance(origin, dict) and isinstance(origin.get("points"), list)):
                        variant_candidates.append({"set_id": practice["set_id"], "question_id": question["id"],
                            "attempt_id": attempt["id"], "evidence": evidence, "variant": variant,
                            "origin": origin, "stale": stale})

    for issue in issues:
        target_id = instance_targets.get((issue["set_id"], issue["question_id"]))
        if target_id is None:
            continue
        pending_issue_keys.add((issue["set_id"], issue["question_id"]))
        if issue.get("attempt_id") is not None:
            pending_attempt_keys.add((issue["set_id"], issue["question_id"], issue["attempt_id"]))
        groups[target_id]["issues"].append(_issue_evidence(issue))

    for candidate in variant_candidates:
        origin = candidate["origin"]
        if origin.get("source_version") != candidate["evidence"]["source_version"]:
            continue
        if ((candidate["set_id"], candidate["question_id"]) in pending_issue_keys
                or (candidate["set_id"], candidate["question_id"], candidate["attempt_id"]) in pending_attempt_keys):
            continue
        for focus_id in candidate["variant"]["focus_ids"]:
            if not isinstance(focus_id, str) or ":" not in focus_id:
                continue
            origin_question_id = focus_id.split(":", 1)[0]
            origin_target_id = instance_targets.get((origin.get("set_id"), origin_question_id))
            if origin_target_id is None or groups[origin_target_id]["link_status"] != "source":
                continue
            if (origin.get("set_id"), origin_question_id) in pending_issue_keys:
                continue
            origin_attempt_id = origin.get("attempt_id")
            if (origin.get("set_id"), origin_question_id, origin_attempt_id) in pending_attempt_keys:
                continue
            evidence = dict(candidate["evidence"])
            evidence.update({"kind": "applied", "origin_set_id": origin.get("set_id"),
                "origin_question_id": origin_question_id, "focus_id": focus_id,
                "scenario": _excerpt(candidate["variant"].get("scenario") or "")})
            groups[origin_target_id]["applied"].append(evidence)

    marks_by_video = {}
    for mark in reading_marks:
        marks_by_video.setdefault(mark.get("video_id"), []).append(mark)
    progress_by_video = {record.get("video_id"): record for record in progress}

    for target in groups.values():
        target["read"] = _read_evidence(target, marks_by_video.get(target["video_id"], []),
            progress_by_video.get(target["video_id"]))
        explained, pending, practice_evidence, stale_evidence = [], [], [], []
        applied = []
        for evidence in target["attempts"]:
            key = (evidence["set_id"], evidence["question_id"])
            attempt_key = (evidence["set_id"], evidence["question_id"], evidence["attempt_id"])
            suppressed = key in pending_issue_keys or attempt_key in pending_attempt_keys
            if evidence["stale"]:
                evidence["reliable"] = False
                stale_evidence.append(evidence)
                continue
            status = evidence["assessment_status"]
            if suppressed:
                evidence["reliable"] = False
                evidence.update({"reason": "pending_review"})
                pending.append(evidence)
            elif status == "needs_review":
                evidence["reliable"] = False
                pending.append(evidence)
            elif (status == "consolidated" and evidence["question_type"] == "short_answer"
                    and target["link_status"] == "source"):
                evidence["reliable"] = True
                explained.append(evidence)
            elif status in {"consolidated", "weak"}:
                evidence["reliable"] = False
                evidence["counts_as_explanation"] = False
                practice_evidence.append(evidence)
        for evidence in target["applied"]:
            if evidence["stale"]:
                continue
            evidence["reliable"] = True
            applied.append(evidence)
        pending.extend(target["issues"])
        explained.sort(key=lambda item: (item["created_at"] or "", item["attempt_id"]))
        retention = []
        if len(explained) >= 2:
            first = explained[0]
            later = next((item for item in explained[1:]
                if _utc(datetime.fromisoformat(item["created_at"])) - _utc(datetime.fromisoformat(first["created_at"]))
                    >= RETENTION_INTERVAL), None)
            if later is not None:
                elapsed = (_utc(datetime.fromisoformat(later["created_at"]))
                    - _utc(datetime.fromisoformat(first["created_at"])))
                retention.append({"kind": "retention", "elapsed_hours": round(elapsed.total_seconds() / 3600, 2),
                    "first_attempt": first["navigation"], "later_attempt": later["navigation"],
                    "question_ids": [first["question_id"], later["question_id"]], "reliable": True})
        unique_applied = {}
        for evidence in applied:
            unique_applied[(evidence["attempt_id"], evidence["focus_id"])] = evidence
        target["states"] = {"read": target["read"], "explained_once": explained,
            "applied_in_new_scenario": [unique_applied[key] for key in sorted(unique_applied)],
            "retained_next_day": retention, "pending_review": pending}
        target["stale_evidence"] = stale_evidence
        target["practice_evidence"] = practice_evidence
        target["source_versions_max"] = max(target["source_versions"])
        stale_flags = [instance["stale"] for instance in target["instances"]]
        target["source_status"] = ("stale" if all(stale_flags) else "mixed" if any(stale_flags) else "current")
        times = []
        for evidence in target["attempts"] + target["issues"]:
            value = evidence.get("created_at")
            if value is not None:
                times.append(datetime.fromisoformat(value))
        for evidence in target["read"]:
            value = evidence.get("last_studied_at") or evidence.get("created_at")
            if value is not None:
                times.append(datetime.fromisoformat(value))
        target["last_evidence_at"] = max(times, default=None)

    _apply_family_history(groups)
    _apply_anchor_peers(groups)
    for target in groups.values():
        target.setdefault("superseded", False)
        target.setdefault("superseded_by", None)
        target.setdefault("changes_to_successor", None)
        target.setdefault("changes_from_predecessor", None)
        target.setdefault("same_anchor_targets", [])

    result = []
    for target in groups.values():
        result.append({"target_id": target["target_id"], "family_id": target["family_id"],
            "link_status": target["link_status"], "objective": target["objective"],
            "question_excerpt": target["question_excerpt"],
            "series_id": target["series_id"], "series_title": target["series_title"],
            "video_id": target["video_id"], "video_title": target["video_title"],
            "source_version": target["source_versions_max"],
            "source_versions": sorted(target["source_versions"]),
            "current_source_version": target["current_source_version"],
            "source_status": target["source_status"],
            "first_seen_at": _iso(target["first_seen_at"]),
            "last_evidence_at": _iso(target["last_evidence_at"]),
            "anchors": [_public_anchor(anchor) for anchor in target["anchors"]],
            "states": target["states"], "stale_evidence": target["stale_evidence"],
            "practice_evidence": target["practice_evidence"],
            "superseded": target["superseded"], "superseded_by": target["superseded_by"],
            "changes_to_successor": target["changes_to_successor"],
            "changes_from_predecessor": target["changes_from_predecessor"],
            "same_anchor_targets": target["same_anchor_targets"]})
    result.sort(key=lambda item: (item["first_seen_at"], item["target_id"]), reverse=True)
    return result
