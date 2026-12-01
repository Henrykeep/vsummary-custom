"""Exercise real practice/review routes against memory-only synthetic data."""

from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import traceback
from unittest.mock import patch
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
OUTPUT_ROOT = ROOT / ".cache/quality-tests/cookie-retention-20261122/contract-bridge"
NODE = Path("C:/Program Files/nodejs/node.exe")
ESBUILD = ROOT / "src/frontend/node_modules/esbuild/lib/main.js"
KIND = "synthetic_engineering_contract_only"
OWNER = {"workspace_id": "workspace-1", "actor_id": "student-1"}
OTHER_OWNER = {"workspace_id": "workspace-1", "actor_id": "other-student"}
DUE = "2020-01-02T09:30:00+08:00"
sys.dont_write_bytecode = True


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def digest(value):
    return hashlib.sha256(value).hexdigest()


def write_json(path, value):
    with path.open("xb") as stream:
        stream.write(json_bytes(value))


def output_directory(value):
    requested = Path(value)
    if not requested.is_absolute() or ".." in requested.parts:
        raise ValueError("Use an explicit absolute output path without '..'.")
    allowed = OUTPUT_ROOT.resolve()
    resolved = requested.resolve()
    if resolved == allowed or not resolved.is_relative_to(allowed) or resolved.drive.lower() != "d:":
        raise ValueError(f"A new child directory beneath {allowed} on D: is required.")
    for ancestor in (requested, *requested.parents):
        if not ancestor.exists():
            continue
        metadata = ancestor.lstat()
        if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & 0x400:
            raise ValueError("Output paths cannot contain symlinks or Windows reparse points.")
    if resolved.exists():
        raise ValueError("Output already exists; choose a new run directory, never overwrite evidence.")
    resolved.mkdir(parents=True)
    temporary = resolved / "tmp"
    temporary.mkdir()
    os.environ.update(TEMP=str(temporary), TMP=str(temporary), PYTHONDONTWRITEBYTECODE="1",
        NODE_COMPILE_CACHE=str(resolved / "node-compile-cache"), NO_COLOR="1")
    return resolved


def source_hashes():
    paths = [
        "src/backend/api/routes/practice.py",
        "src/backend/api/routes/reviews.py",
        "src/backend/video_summary/infrastructure/persistence/practice_repository.py",
        "src/backend/video_summary/infrastructure/persistence/review_repository.py",
        "src/backend/video_summary/practice/reviews.py",
        "src/backend/video_summary/practice/review_contracts.py",
        "src/backend/video_summary/practice/service.py",
        "src/backend/video_summary/practice/contracts.py",
        "src/frontend/packages/workspace-ui/src/workspace/model/reviewApi.js",
        "src/frontend/packages/workspace-ui/src/workspace/model/reviewRecall.js",
        "src/frontend/packages/workspace-ui/src/workspace/model/readerPreferencesApi.js",
        "src/frontend/packages/workspace-ui/src/workspace/model/practiceQuestionTypes.js",
        "src/frontend/packages/workspace-ui/src/workspace/model/useReviewQueue.js",
        "src/frontend/packages/workspace-ui/src/workspace/model/useReviewRecall.js",
        "src/frontend/packages/workspace-ui/src/workspace/ui/views/ReviewScheduleControls.jsx",
        "tests/test_practice.py",
        "tests/test_learning_reviews.py",
        "tools/practice_frontend_contract_bridge.py",
        "tools/practice_frontend_contract_bridge.mjs",
    ]
    return {str(ROOT / relative): {"bytes": (ROOT / relative).stat().st_size,
        "sha256": digest((ROOT / relative).read_bytes())} for relative in paths}


class ContractBridge:
    def __init__(self, fixture, fixtures, models, context_type, event):
        self.fixture = fixture
        self.fixtures = fixtures
        self.models = models
        self.context_type = context_type
        self.event = event
        self.responses = {}
        self.assertions = []
        self.cases = {"queues": [], "schedules": [], "focuses": [], "recalls": [], "removals": [],
            "presentation_refusals": []}
        self.saved_attempts = {}
        self.saved_sources = {}
        self.saved_questions = {}
        self.model_inputs = []
        self.grade_mode = "mixed"
        self.source_text = fixtures.SOURCE_TEXT + "\n" + "\n".join(
            f"合成材料段落 {index:03d}：实际输出与目标值比较，再按偏差调节控制量。\n"
            "```python\nerror = target - measured\ncontrol = previous_control + error\n```\n"
            "数据列：输出 y₂；目标 r²；温度 20.5℃；记录符号 α、β、→、🍪。"
            for index in range(1, 181)) + "\n完整合成课程材料尾部：不能遗漏这段。"
        self.source_text_v2 = self.source_text + "\n第二来源版本的完整合成材料尾部。"

    def require(self, label, condition):
        self.assertions.append({"name": label, "passed": bool(condition)})
        if not condition:
            raise AssertionError(label)

    def request(self, label, method, url, *, body=None, params=None, status=200):
        self.require(f"{label}: unique HTTP evidence label", label not in self.responses)
        before = (self.fixture.generator.generate.await_count, self.fixture.generator.grade.await_count)
        statements = []

        def record_sql(connection, cursor, statement, parameters, context, many):
            statements.append(statement)

        if method == "GET":
            self.event.listen(self.fixture.engine, "before_cursor_execute", record_sql)
        try:
            response = self.fixture.client.request(method, url, json=body, params=params)
        finally:
            if method == "GET":
                self.event.remove(self.fixture.engine, "before_cursor_execute", record_sql)
        actual = response.json() if response.content else None
        path = response.request.url.path
        query = response.request.url.query.decode("ascii")
        self.responses[label] = {"method": method, "path": path + ("?" + query if query else ""),
            "request": deepcopy(body), "status": response.status_code, "body": actual,
            "sql_statement_count": len(statements)}
        self.require(f"{label}: real HTTP status {status}", response.status_code == status)
        if method == "GET":
            self.require(f"{label}: GET executed only SELECT statements",
                all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
            self.require(f"{label}: GET did not call fake or real generators", before == (
                self.fixture.generator.generate.await_count, self.fixture.generator.grade.await_count))
        return actual

    def queue(self, label, *, view="queue", due="all", set_id=None):
        filters = {"view": view, "due": due, "limit": 100}
        if set_id is not None:
            filters["set_id"] = set_id
        body = self.request(label, "GET", "/api/reviews", params=filters)
        scope = {"workspace_id": self.fixture.context.workspace_id, "actor_id": self.fixture.context.actor_id}
        self.require(f"{label}: queue confirms current owner", body["scope"] == scope)
        for item in body["items"]:
            self.require(f"{label}: public question does not reveal saved answers {item['question_id']}",
                not {"reference_answer", "correct_option_ids", "rubric", "sources"}.intersection(item["question"])
                and "answer" not in item)
        self.cases["queues"].append({"name": label, "response": label, "scope": scope, "filters": filters})
        return body

    def item(self, queue, question_id):
        matches = [item for item in queue["items"] if item["question_id"] == question_id]
        self.require(f"find one actual queue item {question_id}", len(matches) == 1)
        return matches[0]

    def set_record(self, label, set_id):
        return self.request(label, "GET", f"{self.fixture.base}/{set_id}")

    def attempt_record(self, label, set_id, attempt_id):
        result = self.request(label, "GET", f"{self.fixture.base}/{set_id}/attempts/{attempt_id}")
        saved = self.saved_attempts.get(attempt_id)
        if saved is not None:
            expected = {answer["question_id"]: answer["answer"] for answer in saved["answers"]}
            self.require(f"{label}: GET preserves every complete saved answer",
                {answer["question_id"]: answer["answer"] for answer in result["answers"]} == expected)
        return result

    def focus(self, label, set_response, attempt_response):
        practice = self.responses[set_response]["body"]
        attempt = self.responses[attempt_response]["body"]
        body = self.request(label, "GET", f"{self.fixture.base}/{practice['id']}/review-focus",
            params={"attempt_id": attempt["id"]})
        self.cases["focuses"].append({"name": label, "response": label, "set_response": set_response,
            "attempt_response": attempt_response, "scope": deepcopy(OWNER)})
        return body

    def schedule(self, label, method, item, body, *, status=None):
        response = self.request(label, method, "/api/reviews" if method == "POST" else f"/api/reviews/{item['id']}",
            body=body, status=status or (201 if method == "POST" else 200))
        if status == 409 and isinstance(response.get("detail"), dict) and "current" in response["detail"]:
            self.cases["schedules"].append({"name": label, "response": label, "current_conflict": True,
                "item": deepcopy(item), "scope": deepcopy(OWNER), "expected": None})
        elif status is None:
            expected = {"purpose": body.get("purpose", item["purpose"]),
                "origin_attempt_id": body.get("attempt_id", item["origin_attempt_id"]),
                "source_version": item["source_version"]}
            self.cases["schedules"].append({"name": label, "response": label, "item": deepcopy(item),
                "scope": deepcopy(OWNER), "expected": expected})
        return response

    def scope_request(self):
        return {"expected_workspace_id": OWNER["workspace_id"], "expected_actor_id": OWNER["actor_id"]}

    def add_body(self, item, purpose):
        return {"set_id": item["set_id"], "question_id": item["question_id"], "attempt_id": item["attempt_id"],
            "purpose": purpose, "due_at": DUE, **self.scope_request()}

    def date_body(self, saved, *, purpose=None, attempt_id=None):
        result = {"due_at": "2020-01-03T00:00:00Z", "expected_version": saved["version"], **self.scope_request()}
        if purpose is not None:
            result.update(purpose=purpose, attempt_id=attempt_id)
        return result

    def fake_generate(self, data, *, before_review=None):
        self.model_inputs.append({"operation": "fake_generate", "set_id": data["set_id"],
            "source_version": data["source_version"], "source": deepcopy(data["source"])})
        return self.fixtures._mixed_generation_payload(data) if data["options"].get("question_types") \
            else self.fixtures._generation_payload(data)

    def fake_grade(self, data, *, before_grade=None):
        self.model_inputs.append({"operation": "fake_grade", "set_id": data["set_id"],
            "attempt_id": data["attempt_id"], "source_version": data["source_version"],
            "source": deepcopy(data["source"]), "answers": deepcopy(data["answers"])})
        payload = self.fixtures._grade_payload(data)
        first_question = data["questions"][0]["id"]
        for answer in payload["answers"]:
            weak = self.grade_mode == "weak" or self.grade_mode == "mixed" and answer["question_id"] == first_question
            for point in answer["rubric_scores"]:
                point["earned_points"] = 5 if weak else 10
                point["evidence_quote"] = "比较实际输出和目标值"
                point["grounding"]["sources"][0]["quote"] = self.fixtures.SOURCE_TEXT
            answer["missing_points"] = ["补充比较与调节的关系。"] if weak else []
        return self.fixtures._independently_graded(data, payload)

    def generate(self, label, *, choices=False):
        body = {"request_id": str(uuid4()), "question_count": 3}
        if choices:
            body["question_types"] = ["short_answer", "single_choice", "multiple_choice"]
        receipt = self.request(f"{label}_generate_receipt", "POST", self.fixture.base + "/generate", body=body, status=202)
        self.fixture._run_job(receipt["job_id"])
        practice = self.set_record(f"{label}_set_unanswered", receipt["set_id"])
        with self.fixture.sessions() as session:
            stored = session.get(self.models.PracticeSet, practice["id"])
            snapshot = deepcopy(stored.source_snapshot)
            self.saved_questions[practice["id"]] = deepcopy(stored.questions)
        expected_source = self.source_text_v2 if choices else self.source_text
        self.require(f"{label}: complete long source snapshot persisted", snapshot["segments"][0]["text"] == expected_source)
        self.saved_sources[practice["id"]] = snapshot
        return practice

    def answers(self, practice, sequence):
        result = []
        for index, question in enumerate(practice["questions"], 1):
            question_type = question.get("type", "short_answer")
            content = {"single_choice": "A", "multiple_choice": "A,C"}.get(question_type)
            if content is None:
                content = f"作答版本 {sequence}，题目 {index}：比较实际输出和目标值，再进行负反馈调节。\r\n" + "\n".join(
                    f"解释 {paragraph:02d}：先测量实际输出，再比较目标，最后根据偏差调节。α、β、y₂、r²、🍪。\n"
                    "```python\nerror = target - measured\ncontrol = previous_control + error\n```"
                    for paragraph in range(1, 36)) + f"\n原始作答完整尾部：版本 {sequence} / 题目 {index}。"
                self.require(f"answer {sequence}/{index}: exceeds quote limit but not answer limit", 2000 < len(content) <= 10000)
            result.append({"question_id": question["id"], "answer": content})
        return result

    def submit(self, label, practice, sequence, *, finish=True):
        answers = self.answers(practice, sequence)
        receipt = self.request(f"{label}_submit", "POST", f"{self.fixture.base}/{practice['id']}/attempts",
            body={"request_id": str(uuid4()), "answers": answers}, status=202)
        with self.fixture.sessions() as session:
            stored = deepcopy(session.get(self.models.PracticeAttempt, receipt["attempt_id"]).answers)
        self.require(f"{label}: complete original submission persisted before grading",
            {answer["question_id"]: answer["answer"] for answer in stored} == {
                answer["question_id"]: answer["answer"] for answer in answers})
        self.saved_attempts[receipt["attempt_id"]] = {"set_id": practice["id"], "answers": stored, "result": None}
        if finish:
            self.finish(receipt)
        return receipt

    def finish(self, receipt):
        self.fixture._run_job(receipt["job_id"])
        with self.fixture.sessions() as session:
            self.saved_attempts[receipt["attempt_id"]]["result"] = deepcopy(
                session.get(self.models.PracticeAttempt, receipt["attempt_id"]).result)

    def recall(self, label, item, set_response, attempt_response, *, historical=False):
        attempt = self.responses[attempt_response]["body"]
        answer = next(answer for answer in attempt["answers"] if answer["question_id"] == item["question_id"])
        self.cases["recalls"].append({"name": label, "item": deepcopy(item), "scope": deepcopy(OWNER),
            "set_response": set_response, "attempt_response": attempt_response, "historical": historical,
            "expected": {"answer": answer["answer"], "feedback": answer.get("feedback", ""),
                "reference_answer": answer.get("reference_answer", ""), "citations": answer.get("citations", [])}})

    def unchanged(self, label):
        with self.fixture.sessions() as session:
            for set_id, snapshot in self.saved_sources.items():
                self.require(f"{label}: source {set_id} unchanged", session.get(self.models.PracticeSet, set_id).source_snapshot == snapshot)
                self.require(f"{label}: original question presentation {set_id} unchanged",
                    session.get(self.models.PracticeSet, set_id).questions == self.saved_questions[set_id])
            for attempt_id, snapshot in self.saved_attempts.items():
                attempt = session.get(self.models.PracticeAttempt, attempt_id)
                self.require(f"{label}: original answer/result {attempt_id} unchanged",
                    attempt.answers == snapshot["answers"] and attempt.result == snapshot["result"])

    def presentation_refusals(self, practice, removed_item, queued_item, attempt_response):
        original_questions = self.saved_questions[practice["id"]]
        question_ids = {removed_item["question_id"], queued_item["question_id"]}
        for kind in ("prompt_type", "prompt_blank", "objective_type", "option_text_type", "option_text_blank",
                "option_id_type", "conflicting_question_type", "maximum_boolean"):
            label = f"presentation_{kind}"
            damaged = deepcopy(original_questions)
            for question in damaged:
                if question["id"] not in question_ids:
                    continue
                if kind == "prompt_type":
                    question["prompt"] = ["invalid prompt container"]
                elif kind == "prompt_blank":
                    question["prompt"] = "   "
                elif kind == "objective_type":
                    question["learning_objective"] = {"invalid": "objective"}
                elif kind == "option_text_type":
                    question["options"][0]["text"] = {"invalid": "option text"}
                elif kind == "option_text_blank":
                    question["options"][0]["text"] = "   "
                elif kind == "option_id_type":
                    question["options"][0]["id"] = ["A"]
                elif kind == "conflicting_question_type":
                    question["question_type"] = "short_answer"
                else:
                    question["max_score"] = True
            before = (self.fixture.generator.generate.await_count, self.fixture.generator.grade.await_count)
            with self.fixture.sessions.begin() as session:
                saved = session.get(self.models.LearningReviewItem, queued_item["id"])
                before_row = (saved.purpose, saved.origin_attempt_id, saved.source_version, saved.due_at, saved.row_version)
                session.get(self.models.PracticeSet, practice["id"]).questions = damaged
            try:
                queue_response = f"{label}_queue"
                retention_response = f"{label}_retention"
                public_queue = self.queue(queue_response, set_id=practice["id"])
                public_retention = self.queue(retention_response, view="retention", set_id=practice["id"])
                self.require(f"{label}: damaged presentation is absent from actual queues",
                    not question_ids.intersection(item["question_id"] for item in public_queue["items"])
                    and not question_ids.intersection(item["question_id"] for item in public_retention["items"]))
                post_response, patch_response = f"{label}_new_post_refused", f"{label}_explicit_patch_refused"
                self.schedule(post_response, "POST", removed_item, self.add_body(removed_item, "retention"), status=409)
                self.schedule(patch_response, "PATCH", queued_item,
                    self.date_body(queued_item, purpose="retention", attempt_id=queued_item["attempt_id"]), status=409)
                set_response = f"{label}_historical_set"
                self.set_record(set_response, practice["id"])
                self.cases["presentation_refusals"].append({"name": label, "queue_response": queue_response,
                    "retention_response": retention_response, "post_response": post_response, "patch_response": patch_response,
                    "set_response": set_response, "attempt_response": attempt_response, "item": deepcopy(queued_item),
                    "scope": deepcopy(OWNER), "question_ids": sorted(question_ids),
                    "recall_presentation_rejected": kind in {"prompt_type", "prompt_blank", "option_text_type", "option_text_blank", "option_id_type"}})
                with self.fixture.sessions() as session:
                    saved = session.get(self.models.LearningReviewItem, queued_item["id"])
                    self.require(f"{label}: refused write keeps the saved review row unchanged",
                        (saved.purpose, saved.origin_attempt_id, saved.source_version, saved.due_at, saved.row_version) == before_row)
                    self.require(f"{label}: refused POST creates no new review row", session.scalar(
                        self.models.select(self.models.LearningReviewItem.id).where(
                            self.models.LearningReviewItem.set_id == practice["id"],
                            self.models.LearningReviewItem.question_id == removed_item["question_id"])) is None)
                self.require(f"{label}: damaged-presentation validation does not invoke any model", before == (
                    self.fixture.generator.generate.await_count, self.fixture.generator.grade.await_count))
            finally:
                with self.fixture.sessions.begin() as session:
                    session.get(self.models.PracticeSet, practice["id"]).questions = deepcopy(original_questions)
            self.unchanged(f"after restored synthetic presentation {kind}")

    def run(self):
        with self.fixture.sessions.begin() as session:
            session.get(self.models.TranscriptSegment, "segment-1").text = self.source_text
        self.fixture.generator.generate.side_effect = self.fake_generate
        self.fixture.generator.grade.side_effect = self.fake_grade
        self.require("source fixture exceeds 20 KiB and retains explicit tail", len(self.source_text.encode("utf-8")) > 20480)
        practice = self.generate("original")
        set_id = practice["id"]
        self.queue("unanswered_weak", view="weak")
        self.queue("unanswered_retention", view="retention")
        original = self.submit("original", practice, 1)
        self.set_record("original_set_graded", set_id)
        self.attempt_record("original_attempt_graded", set_id, original["attempt_id"])
        weak = self.queue("original_weak", view="weak")
        retention = self.queue("original_retention_candidates", view="retention")
        self.require("mixed fake grades expose one weak and two consolidated candidates", len(weak["items"]) == 1 and len(retention["items"]) == 2)
        initial_focus = self.focus("original_focus_unqueued", "original_set_graded", "original_attempt_graded")
        self.require("initial weak focus is explicitly unqueued", len(initial_focus["points"]) == 1 and initial_focus["points"][0]["queued"] is False)
        weak_item, retention_item = weak["items"][0], retention["items"][0]
        weak_id, retention_id = weak_item["question_id"], retention_item["question_id"]
        remediation = self.schedule("add_remediation", "POST", weak_item, self.add_body(weak_item, "remediation"))
        retained = self.schedule("add_retention", "POST", retention_item, self.add_body(retention_item, "retention"))
        replay = self.schedule("replay_retention", "POST", retention_item, self.add_body(retention_item, "retention"))
        self.require("POST replay returns exact saved receipt without new version", replay == retained)
        active_queue = self.queue("both_active_queue")
        active_item = self.item(active_queue, retention_id)
        self.require("active retention uses exact original attempt", active_item["schedule_active"] and active_item["origin_attempt_id"] == original["attempt_id"])
        self.queue("active_due_queue", due="due")
        self.queue("active_upcoming_queue", due="upcoming")
        focus = self.focus("original_focus_remediation", "original_set_graded", "original_attempt_graded")
        self.require("queued focus names remediation and its actual origin", focus["points"][0]["queued_purpose"] == "remediation"
            and focus["points"][0]["queued_origin_attempt_id"] == original["attempt_id"])
        self.recall("original_active_recall", active_item, "original_set_graded", "original_attempt_graded")
        pending = self.submit("pending", practice, 2, finish=False)
        self.set_record("pending_set", set_id)
        self.attempt_record("pending_attempt", set_id, pending["attempt_id"])
        pending_origin = self.attempt_record("pending_original_history", set_id, original["attempt_id"])
        self.require("pending attempt leaves original HTTP history identical", pending_origin == self.responses["original_attempt_graded"]["body"])
        pending_queue = self.queue("pending_queue")
        pending_item = self.item(pending_queue, retention_id)
        self.require("pending attempt explicitly pauses retention", pending_item["attempt_id"] == pending["attempt_id"]
            and pending_item["assessment_status"] == "pending" and not pending_item["schedule_active"] and not pending_item["retention_eligible"])
        self.queue("pending_retention", view="retention")
        self.queue("pending_due", due="due")
        self.focus("pending_latest_focus", "pending_set", "pending_attempt")
        self.focus("pending_historical_focus", "pending_set", "pending_original_history")
        retained = self.schedule("pending_date_only", "PATCH", pending_item, self.date_body(retained))
        self.require("date-only mutation cannot revive pending retention", not retained["schedule_active"] and retained["origin_attempt_id"] == original["attempt_id"])
        replay = self.schedule("pending_old_post_replay", "POST", retention_item, self.add_body(retention_item, "retention"))
        self.require("pending old POST is idempotent and paused", replay == retained)
        self.schedule("pending_rebind_refused", "PATCH", pending_item,
            self.date_body(retained, purpose="retention", attempt_id=pending["attempt_id"]), status=409)
        self.recall("pending_original_record_recall", active_item, "pending_set", "pending_original_history", historical=True)
        self.grade_mode = "correct"
        self.finish(pending)
        self.set_record("new_complete_set", set_id)
        self.attempt_record("new_complete_attempt", set_id, pending["attempt_id"])
        self.attempt_record("new_complete_original_history", set_id, original["attempt_id"])
        new_queue = self.queue("new_complete_queue")
        self.queue("new_complete_retention", view="retention")
        newer_item = self.item(new_queue, retention_id)
        self.require("new complete result does not silently change retention origin", newer_item["retention_eligible"]
            and not newer_item["schedule_active"] and newer_item["origin_attempt_id"] == original["attempt_id"])
        self.schedule("new_complete_post_conflict", "POST", newer_item, self.add_body(newer_item, "retention"), status=409)
        retained = self.schedule("new_complete_date_only", "PATCH", newer_item, self.date_body(retained))
        self.require("date-only cannot rebind a newer completed attempt", not retained["schedule_active"])
        rebind_body = self.date_body(retained, purpose="retention", attempt_id=pending["attempt_id"])
        retained = self.schedule("new_complete_explicit_rebind", "PATCH", newer_item, rebind_body)
        self.require("explicit CAS rebind activates exact requested origin", retained["schedule_active"]
            and retained["origin_attempt_id"] == pending["attempt_id"] and retained["version"] == 4)
        self.schedule("new_complete_stale_version", "PATCH", newer_item, rebind_body, status=409)
        correct_weak_item = self.item(new_queue, weak_id)
        incomplete = self.date_body(remediation)
        self.schedule("purpose_without_attempt_refused", "PATCH", correct_weak_item, dict(incomplete, purpose="retention"), status=422)
        self.schedule("attempt_without_purpose_refused", "PATCH", correct_weak_item, dict(incomplete, attempt_id=pending["attempt_id"]), status=422)
        remediation = self.schedule("remediation_to_retention", "PATCH", correct_weak_item,
            self.date_body(remediation, purpose="retention", attempt_id=pending["attempt_id"]))
        converted_queue = self.queue("converted_active_queue")
        rebound_item = self.item(converted_queue, retention_id)
        self.recall("rebound_active_recall", rebound_item, "new_complete_set", "new_complete_attempt")
        self.recall("historical_original_recall", active_item, "new_complete_set", "new_complete_original_history", historical=True)
        self.unchanged("after explicit purpose and baseline conversions")
        self.grade_mode = "weak"
        third = self.submit("third_weak", practice, 3)
        self.set_record("third_weak_set", set_id)
        self.attempt_record("third_weak_attempt", set_id, third["attempt_id"])
        third_queue = self.queue("third_weak_retention", view="retention")
        third_item = self.item(third_queue, weak_id)
        focus = self.focus("third_weak_focus_retention", "third_weak_set", "third_weak_attempt")
        self.require("weak focus distinguishes paused retention from remediation", any(point["queued"]
            and point["queued_purpose"] == "retention" and point["queued_origin_attempt_id"] == pending["attempt_id"] for point in focus["points"]))
        remediation = self.schedule("weak_retention_date_only", "PATCH", third_item, self.date_body(remediation))
        self.require("date-only cannot turn weak retention into remediation", not remediation["schedule_active"] and remediation["purpose"] == "retention")
        remediation = self.schedule("retention_to_remediation", "PATCH", third_item,
            self.date_body(remediation, purpose="remediation", attempt_id=third["attempt_id"]))
        self.require("explicit weak conversion activates remediation", remediation["schedule_active"] and remediation["purpose"] == "remediation")
        self.queue("converted_weak_queue")
        self.queue("converted_weak_candidates", view="weak")
        rolling = self.submit("rolling_weak", practice, 4)
        self.set_record("rolling_weak_set", set_id)
        self.attempt_record("rolling_weak_attempt", set_id, rolling["attempt_id"])
        self.attempt_record("rolling_remediation_original_history", set_id, third["attempt_id"])
        rolling_queue = self.queue("rolling_remediation_queue")
        rolling_item = self.item(rolling_queue, weak_id)
        self.require("rolling remediation keeps older origin with a newer reliable weak attempt",
            rolling_item["purpose"] == "remediation" and rolling_item["assessment_status"] == "weak"
            and rolling_item["origin_attempt_id"] == third["attempt_id"] and rolling_item["attempt_id"] == rolling["attempt_id"]
            and rolling_item["origin_attempt_id"] != rolling_item["attempt_id"] and rolling_item["schedule_active"])
        remediation = self.schedule("rolling_remediation_date_only", "PATCH", rolling_item, self.date_body(remediation))
        self.require("rolling date-only remediation receipt remains active without replacing its old origin",
            remediation["schedule_active"] and remediation["origin_attempt_id"] == third["attempt_id"]
            and remediation["purpose"] == "remediation")
        self.queue("rolling_remediation_after_date")
        self.focus("rolling_weak_focus", "rolling_weak_set", "rolling_weak_attempt")
        self.unchanged("after rolling weak remediation date-only receipt")
        with self.fixture.sessions.begin() as session:
            grade_job = session.get(self.models.Job, rolling["job_id"])
            exact_payload = deepcopy(grade_job.request_payload)
            grade_job.request_payload = dict(exact_payload, attempt_id=str(uuid4()))
        null_queue = self.queue("null_latest_queue")
        null_retention = self.queue("null_latest_retention", view="retention")
        self.require("actual null latest response is pending and safely paused", len(null_queue["items"]) == 2
            and all(item["attempt_id"] is None and item["assessment_status"] == "pending"
                and not item["schedule_active"] and not item["retention_eligible"] and not item["is_due"] for item in null_queue["items"]))
        self.require("null latest retains saved retention identity", len(null_retention["items"]) == 1
            and null_retention["items"][0]["origin_attempt_id"] == pending["attempt_id"])
        self.queue("null_latest_due", due="due")
        self.set_record("null_latest_set", set_id)
        self.attempt_record("null_latest_original_history", set_id, original["attempt_id"])
        self.attempt_record("null_latest_retention_origin_history", set_id, pending["attempt_id"])
        self.request("null_latest_attempt_refused", "GET", f"{self.fixture.base}/{set_id}/attempts/{rolling['attempt_id']}", status=404)
        self.request("null_latest_focus_refused", "GET", f"{self.fixture.base}/{set_id}/review-focus",
            params={"attempt_id": rolling["attempt_id"]}, status=404)
        remediation = self.schedule("null_latest_date_only", "PATCH", self.item(null_queue, weak_id), self.date_body(remediation))
        self.require("null latest date receipt remains paused without guessing", not remediation["schedule_active"])
        self.unchanged("after synthetic terminal job payload mismatch")
        with self.fixture.sessions.begin() as session:
            session.get(self.models.Job, rolling["job_id"]).request_payload = exact_payload
            session.get(self.models.Video, "video-1").content_version = 2
            session.get(self.models.Transcript, "video-1").content_version = 2
            session.add(self.models.TranscriptSegment(id="segment-v2", video_id="video-1", content_version=2,
                ordinal=0, start_ms=0, end_ms=60000, text=self.source_text_v2))
        stale_queue = self.queue("stale_source_queue")
        self.queue("stale_source_retention", view="retention")
        self.queue("stale_source_due", due="due")
        self.require("source changes pause every saved item", all(item["assessment_status"] == "stale"
            and not item["schedule_active"] and not item["is_due"] for item in stale_queue["items"]))
        retained = self.schedule("stale_source_date_only", "PATCH", self.item(stale_queue, retention_id), self.date_body(retained))
        self.require("stale receipt retains original source and purpose", not retained["schedule_active"]
            and retained["source_version"] == 1 and retained["purpose"] == "retention")
        self.set_record("stale_source_set", set_id)
        self.attempt_record("stale_source_origin_history", set_id, pending["attempt_id"])
        self.attempt_record("stale_source_original_history", set_id, original["attempt_id"])
        self.attempt_record("stale_source_latest_history", set_id, rolling["attempt_id"])
        self.focus("stale_source_focus", "stale_source_set", "stale_source_latest_history")
        self.recall("stale_source_original_baseline_recall", rebound_item, "stale_source_set", "stale_source_origin_history", historical=True)
        self.unchanged("after source changes and stale HTTP projections")
        self.grade_mode = "correct"
        choice_practice = self.generate("choice_v2", choices=True)
        choice_attempt = self.submit("choice_v2", choice_practice, 5)
        self.set_record("choice_v2_set", choice_practice["id"])
        self.attempt_record("choice_v2_attempt", choice_practice["id"], choice_attempt["attempt_id"])
        choice_candidates = self.queue("choice_v2_candidates", view="retention", set_id=choice_practice["id"])
        self.require("mixed real set yields all three question types", {item["question"]["type"] for item in choice_candidates["items"]}
            == {"short_answer", "single_choice", "multiple_choice"})
        choice_saved = []
        for index, item in enumerate(choice_candidates["items"], 1):
            choice_saved.append(self.schedule(f"choice_v2_save_{index}", "POST", item, self.add_body(item, "retention")))
        choice_queue = self.queue("choice_v2_active_queue", view="retention", set_id=choice_practice["id"])
        self.focus("choice_v2_focus", "choice_v2_set", "choice_v2_attempt")
        for index, item in enumerate(choice_queue["items"], 1):
            self.recall(f"choice_v2_recall_{index}", item, "choice_v2_set", "choice_v2_attempt")
        own_item = next(item for item in choice_queue["items"] if item["question"]["type"] == "single_choice")
        own_saved = next(saved for saved in choice_saved if saved["id"] == own_item["id"])
        presentation_item = next(item for item in choice_queue["items"] if item["question"]["type"] == "multiple_choice")
        wrong_scope = dict(self.add_body(own_item, "retention"), expected_actor_id=OTHER_OWNER["actor_id"])
        self.schedule("changed_owner_post_refused", "POST", own_item, wrong_scope, status=403)
        self.schedule("changed_owner_patch_refused", "PATCH", own_item,
            dict(self.date_body(own_saved), expected_actor_id=OTHER_OWNER["actor_id"]), status=403)
        self.fixture.context = self.context_type(OTHER_OWNER["workspace_id"], OTHER_OWNER["actor_id"], "synthetic-other-owner")
        self.require("other owner has empty actual queue", self.queue("other_owner_empty_queue")["items"] == [])
        self.request("other_owner_set_refused", "GET", f"{self.fixture.base}/{set_id}", status=404)
        self.request("other_owner_attempt_refused", "GET", f"{self.fixture.base}/{set_id}/attempts/{original['attempt_id']}", status=404)
        self.request("other_owner_focus_refused", "GET", f"{self.fixture.base}/{set_id}/review-focus",
            params={"attempt_id": original["attempt_id"]}, status=404)
        other_patch = self.request("other_owner_receipt_refused", "PATCH", f"/api/reviews/{own_item['id']}",
            body=dict(self.date_body(own_saved), expected_actor_id=OTHER_OWNER["actor_id"]), status=404)
        self.require("other owner cannot see private conflict receipt", "current" not in json.dumps(other_patch))
        self.fixture.context = self.context_type(OWNER["workspace_id"], OWNER["actor_id"], "synthetic-original-owner")
        delete_params = {"expected_version": own_saved["version"], **self.scope_request()}
        removed = self.request("scoped_remove", "DELETE", f"/api/reviews/{own_item['id']}", params=delete_params)
        self.cases["removals"].append({"name": "scoped_remove", "response": "scoped_remove", "item": deepcopy(own_item), "scope": deepcopy(OWNER)})
        self.require("synthetic scoped remove confirms exact version", removed["removed"] is True and removed["version"] == own_item["version"])
        self.queue("choice_v2_after_remove", view="retention", set_id=choice_practice["id"])
        self.attempt_record("choice_v2_history_after_remove", choice_practice["id"], choice_attempt["attempt_id"])
        self.presentation_refusals(choice_practice, own_item, presentation_item, "choice_v2_attempt")
        self.unchanged("final every original source, submission and grade")
        for index, model_input in enumerate(self.model_inputs, 1):
            self.require(f"fake invocation {index}: entire source reaches generation or grading",
                model_input["source"] == self.saved_sources[model_input["set_id"]])
            if model_input["operation"] == "fake_grade":
                submitted = {answer["question_id"]: answer["answer"] for answer in self.saved_attempts[model_input["attempt_id"]]["answers"]}
                self.require(f"fake invocation {index}: every submitted model answer is exact and complete",
                    all(answer["answer"] == submitted[answer["question_id"]] for answer in model_input["answers"]))
        return {"schema_version": 1, "fixture_kind": KIND, "scope": deepcopy(OWNER), "other_scope": deepcopy(OTHER_OWNER),
            "responses": self.responses, "cases": self.cases, "python_assertions": self.assertions,
            "materials": {"sources": self.saved_sources, "questions": self.saved_questions,
                "attempts": self.saved_attempts, "fake_model_inputs": self.model_inputs},
            "counts": {"http_requests": len(self.responses), "python_assertions": len(self.assertions),
                "fake_generation_calls": self.fixture.generator.generate.await_count,
                "fake_grading_calls": self.fixture.generator.grade.await_count, "real_model_calls": 0,
                "persistent_databases_opened": 0, "service_operations": 0, "components_installed": 0}}


def produce_contract():
    sys.path.insert(0, str(ROOT / "src"))
    sys.path.insert(0, str(ROOT))
    import httpx
    import sqlalchemy
    from sqlalchemy.engine import make_url

    original_engine = sqlalchemy.create_engine

    def memory_engine(url, *arguments, **keywords):
        parsed = make_url(url)
        if parsed.drivername not in {"sqlite", "sqlite+pysqlite"} or parsed.database not in {None, "", ":memory:"}:
            raise RuntimeError("Contract bridge refuses persistent or non-SQLite databases.")
        return original_engine(url, *arguments, **keywords)

    def refuse_network(*arguments, **keywords):
        raise RuntimeError("Contract bridge refuses real network transports and model calls.")

    with patch.object(sqlalchemy, "create_engine", side_effect=memory_engine), \
            patch.object(httpx.HTTPTransport, "handle_request", side_effect=refuse_network), \
            patch.object(httpx.AsyncHTTPTransport, "handle_async_request", side_effect=refuse_network):
        from tests import test_practice as fixtures
        from tests.test_learning_reviews import ReviewApiTests
        from backend.core.context import WorkspaceContext
        from backend.video_summary.infrastructure.llm.practice_generator import ConfiguredPracticeGenerator
        from backend.video_summary.infrastructure.persistence import models, practice_models, review_models

        fixture_models = type("SyntheticModels", (), {"Job": models.Job, "Video": models.Video,
            "Transcript": models.Transcript, "TranscriptSegment": models.TranscriptSegment,
            "PracticeSet": practice_models.PracticeSet, "PracticeAttempt": practice_models.PracticeAttempt,
            "LearningReviewItem": review_models.LearningReviewItem, "select": staticmethod(sqlalchemy.select)})
        fixture = ReviewApiTests()
        try:
            with patch.object(fixtures, "create_engine", side_effect=memory_engine), \
                    patch.object(ConfiguredPracticeGenerator, "_complete", side_effect=refuse_network):
                fixture.setUp()
                if make_url(fixture.engine.url).database not in {None, "", ":memory:"}:
                    raise RuntimeError("Fixture is not using an in-memory database.")
                return ContractBridge(fixture, fixtures, fixture_models, WorkspaceContext, sqlalchemy.event).run()
        finally:
            fixture.doCleanups()


def run_node(output, node):
    if not node.is_file() or not ESBUILD.is_file():
        raise ValueError("Reuse the existing Node/esbuild installation; this tool never installs it.")
    bundle = output / "frontend-contract.bundle.mjs"
    configuration = {"entryPoints": [str(ROOT / "tools/practice_frontend_contract_bridge.mjs")],
        "outfile": str(bundle), "bundle": True, "platform": "node", "format": "esm", "target": "node20",
        "metafile": True, "absWorkingDir": str(ROOT), "logLevel": "silent"}
    code = "const esbuild = require(process.argv[1]); const result = esbuild.buildSync(JSON.parse(process.argv[2])); process.stdout.write(JSON.stringify({version: esbuild.version, metafile: result.metafile}));"
    built = subprocess.run([str(node), "-e", code, str(ESBUILD), json.dumps(configuration)], cwd=ROOT,
        capture_output=True, text=True, encoding="utf-8", timeout=120)
    (output / "esbuild.stderr.log").write_text(built.stderr, encoding="utf-8")
    if built.returncode:
        (output / "esbuild.stdout.log").write_text(built.stdout, encoding="utf-8")
        raise RuntimeError(f"Existing esbuild failed with exit {built.returncode}; see the D: logs.")
    build_info = json.loads(built.stdout)
    write_json(output / "esbuild-metafile.json", build_info)
    completed = subprocess.run([str(node), str(bundle), str(output / "http-contract.json"),
        str(output / "frontend-results.json")], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=120)
    (output / "frontend.stdout.log").write_text(completed.stdout, encoding="utf-8")
    (output / "frontend.stderr.log").write_text(completed.stderr, encoding="utf-8")
    version = subprocess.run([str(node), "--version"], capture_output=True, text=True, encoding="utf-8", timeout=30)
    return {"exit_code": completed.returncode, "esbuild_version": build_info["version"],
        "node": {"path": str(node), "version": version.stdout.strip(), "bytes": node.stat().st_size},
        "bundle": {"path": str(bundle), "bytes": bundle.stat().st_size, "sha256": digest(bundle.read_bytes())}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, help="New absolute D: child directory for synthetic run evidence.")
    parser.add_argument("--node", type=Path, default=NODE, help="Existing Node executable; no installation is performed.")
    arguments = parser.parse_args()
    output = output_directory(arguments.output)
    manifest = {"schema_version": 1, "fixture_kind": KIND, "started_at": datetime.now(timezone.utc).isoformat(),
        "output_directory": str(output), "status": "failed", "source_inputs": source_hashes(),
        "real_model_calls": 0, "components_installed": [], "persistent_databases_opened": 0,
        "service_operations": 0, "limitations": ["Not human-reviewed semantic gold or model accuracy evidence.",
            "SQLite memory-only engineering contract; not a MySQL locking or live-service test.",
            "No real user data, production configuration, database, model, download, installation or service operation.",
            "C: growth was not audited. A pre-existing C: Node executable is only reused, never installed or moved."]}
    exit_code = 1
    try:
        payload = produce_contract()
        write_json(output / "http-contract.json", payload)
        manifest["backend_counts"] = payload["counts"]
        manifest["frontend_run"] = run_node(output, arguments.node)
        frontend = json.loads((output / "frontend-results.json").read_text(encoding="utf-8"))
        manifest["frontend_counts"] = frontend["counts"]
        manifest["source_inputs_unchanged"] = source_hashes() == manifest["source_inputs"]
        if not manifest["source_inputs_unchanged"]:
            raise RuntimeError("Source inputs changed during the run; rerun in a new evidence directory.")
        if manifest["frontend_run"]["exit_code"] != 0 or frontend["counts"]["failed"]:
            raise RuntimeError("Actual frontend contract checks failed; see frontend-results.json.")
        manifest["status"] = "passed"
        exit_code = 0
    except Exception as error:
        manifest["error"] = {"type": type(error).__name__, "message": str(error)}
        (output / "failure.log").write_text(traceback.format_exc(), encoding="utf-8")
    finally:
        manifest["finished_at"] = datetime.now(timezone.utc).isoformat()
        manifest["artifacts"] = [{"path": str(path), "bytes": path.stat().st_size,
            "sha256": digest(path.read_bytes())} for path in sorted(output.iterdir()) if path.is_file()]
        write_json(output / "manifest.json", manifest)
    print(json.dumps({"status": manifest["status"], "output_directory": str(output),
        "backend_counts": manifest.get("backend_counts"), "frontend_counts": manifest.get("frontend_counts"),
        "error": manifest.get("error")}, ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
