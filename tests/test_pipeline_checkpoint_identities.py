"""Pin checkpoint identities before splitting the LLM modules.

These are characterization tests: the digests below are the identities the
current code actually produces. They exist so a refactor that silently moves
code, changes hashed bytes, or changes the gateway module path fails loudly
instead of invalidating (or wrongly reusing) historical checkpoints.

The implementation fingerprints are computed over LF-normalized bytes because
``.gitattributes`` forces ``eol=lf`` in the index while a Windows checkout may
still hold CRLF. The committed bytes are therefore the LF version, and every
checkout must produce the same digest for the same revision.
"""

import hashlib
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from backend.shared.llm import LiteLLMCompletionGateway
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    LiteLLMKnowledgeCardGenerator,
)
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    R26_SEMANTIC_IMPLEMENTATION_FINGERPRINT,
    LiteLLMNoteGenerator,
)
from backend.video_summary.infrastructure.llm.litellm_summarizer import (
    LiteLLMCompletionSummarizer,
)
from backend.video_summary.infrastructure.llm.litellm_transcript_enhancer import (
    LiteLLMTranscriptEnhancer,
    _chunk_segments,
)
from backend.video_summary.infrastructure.llm.note_checkpoint_compat import (
    R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT,
)
from backend.video_summary.infrastructure.llm.practice_generator import (
    ConfiguredPracticeGenerator,
)
from backend.video_summary.library.models import (
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoTranscriptDTO,
)


ROOT = Path(__file__).resolve().parents[1]
TEST_ROOT = ROOT / ".cache" / "tests"
VIDEO = VideoAsset(Path("characterization-video.mp4"), "课程", 20.0)
TRANSCRIPT = Transcript("zh", [TranscriptSegment(0.0, 20.0, "定义、例子和关键步骤。")])
GATEWAY = SimpleNamespace(cache_identity="offline|endpoint|model|high")
SUMMARY_MODULE = "backend.video_summary.infrastructure.llm.litellm_summarizer"
KC_MODULE = "backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator"
TE_MODULE = "backend.video_summary.infrastructure.llm.litellm_transcript_enhancer"
PRACTICE_MODULE = "backend.video_summary.infrastructure.llm.practice_generator"
NOTE_MODULE = "backend.video_summary.infrastructure.llm.litellm_note_generator"


def _completion_stub(*args, **kwargs):
    raise AssertionError("characterization tests never call the provider")


def _lf_fingerprint(paths):
    """Mirror ``implementation_fingerprint`` but hash the committed LF bytes.

    Keep this normalization: raw (CRLF) bytes differ per checkout while the
    committed LF bytes do not. If someone drops it, the source-set assertions
    still pass, so add an explicit raw-vs-LF check before removing this.
    """
    digest = hashlib.sha256()
    for filename in paths:
        digest.update(Path(filename).read_bytes().replace(b"\r\n", b"\n"))
        digest.update(b"\0")
    return digest.hexdigest()


def _lf_patch(module):
    return patch(f"{module}.implementation_fingerprint", side_effect=_lf_fingerprint)


def _paths(mock, call=-1):
    return [Path(path).resolve() for path in mock.call_args_list[call].args[0]]


class PipelineCheckpointIdentityTests(unittest.TestCase):
    def test_gateway_cache_identity_locks_module_path_and_qualname(self):
        gateway = LiteLLMCompletionGateway(
            provider="offline",
            model="model",
            api_key="key",
            base_url="https://endpoint/v1",
            reasoning_effort="high",
            completion_fn=_completion_stub,
            acompletion_fn=_completion_stub,
        )
        # The module path is part of every pipeline checkpoint's `gateway`
        # field. A split must keep this string stable via a shim.
        self.assertEqual(
            gateway.cache_identity,
            "backend.shared.llm.litellm_gateway|LiteLLMCompletionGateway"
            "|offline|https://endpoint/v1|model|high",
        )

    def test_summary_checkpoint_identity(self):
        summarizer = LiteLLMCompletionSummarizer(
            GATEWAY,
            context_window_tokens=100000,
            reserved_output_tokens=10000,
            direct_summary_threshold_ratio=0.8,
        )
        with patch(
            f"{SUMMARY_MODULE}.video_fingerprint",
            return_value="characterization-video-fingerprint",
        ), _lf_patch(SUMMARY_MODULE) as fingerprint:
            identity = summarizer._checkpoint_identity(VIDEO, TRANSCRIPT)
        self.assertEqual(
            identity,
            "5d0707110ffbca158c25f99b70e1c005ad2bd85d354a51592175fa12ce699cca",
        )
        # Source set from litellm_summarizer.py:117-120
        self.assertEqual(
            [path.name for path in _paths(fingerprint)],
            ["litellm_summarizer.py", "summary.py", "schemas.py", "renderers.py"],
        )

    def test_knowledge_card_checkpoint_identity(self):
        TEST_ROOT.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix="identities-") as directory:
            frames = []
            for index in range(2):
                path = Path(directory) / f"frame-{index}.jpg"
                path.write_bytes(f"frame-bytes-{index}".encode("ascii"))
                frames.append(path)
            transcript = VideoTranscriptDTO(
                "series",
                "video",
                "完整课程",
                20,
                [TranscriptSegmentDTO(0, 20, "定义、例子和关键步骤。")],
            )
            generator = LiteLLMKnowledgeCardGenerator(
                GATEWAY,
                context_window_tokens=50000,
                reserved_output_tokens=4096,
            )
            with _lf_patch(KC_MODULE) as fingerprint:
                identity = generator._checkpoint_identity({
                    "title": transcript.title,
                    "transcript": transcript,
                    "visual_frame_paths": frames,
                    "visual_mode": "frames",
                })
        self.assertEqual(
            identity,
            "886e9ce6496a135f19e8f2bdb7910b39ff279a0ba87014ee9373ae8695869426",
        )
        # Source set from litellm_knowledge_card_generator.py:338-344
        self.assertEqual(
            [path.name for path in _paths(fingerprint)],
            [
                "litellm_knowledge_card_generator.py",
                "knowledge_cards.py",
                "knowledge_card_sources.py",
                "markdown_body.py",
                "litellm_gateway.py",
                "gateway_support.py",
            ],
        )

    def test_transcript_enhance_checkpoint_identity(self):
        enhancer = LiteLLMTranscriptEnhancer(GATEWAY, chunk_concurrency=1)
        with _lf_patch(TE_MODULE) as fingerprint:
            identity = enhancer._checkpoint_identity(
                VIDEO, TRANSCRIPT, _chunk_segments(TRANSCRIPT.segments)
            )
        self.assertEqual(
            identity,
            "66f927d9aae0174ec065bdffa54f9f22fe0e027f6c813958810b49de14bac6a3",
        )
        # Source set from litellm_transcript_enhancer.py:234-237
        self.assertEqual(
            [path.name for path in _paths(fingerprint)],
            [
                "litellm_transcript_enhancer.py",
                "schemas.py",
                "litellm_gateway.py",
                "gateway_support.py",
            ],
        )

    def test_practice_checkpoint_identity(self):
        generator = ConfiguredPracticeGenerator(ROOT)
        data = {
            "options": {
                "question_count": 3,
                "difficulty": "intermediate",
                "question_types": ["single_choice"],
            },
            "source_version": 1,
            "source": {"title": "控制课程", "segments": [{"text": "source"}]},
        }
        settings = SimpleNamespace(
            openai=SimpleNamespace(
                provider="offline",
                base_url="https://endpoint/v1",
                model="model",
            ),
            agent_context=SimpleNamespace(reasoning_effort="high"),
        )
        with _lf_patch(PRACTICE_MODULE) as fingerprint:
            identity = generator._cache_identity(data, settings)
        self.assertEqual(
            identity,
            "14f48bbdf852ac760b819308b19ec6f64f57e98dc415ea54abf59ba7a7f9be80",
        )
        # Source set from practice_generator.py:375-381
        self.assertEqual(
            [path.name for path in _paths(fingerprint)],
            [
                "practice_generator.py",
                "contracts.py",
                "service.py",
                "question_quality.py",
                "litellm_gateway.py",
                "gateway_support.py",
            ],
        )

    def test_note_semantic_fingerprints_and_legacy_admission_stay_closed(self):
        generator = LiteLLMNoteGenerator(GATEWAY)
        arguments = {
            "transcript": VideoTranscriptDTO(
                "series",
                "video",
                "完整课程",
                20,
                [TranscriptSegmentDTO(0, 20, "定义、例子和关键步骤。")],
            ),
            "summary": None,
            "visual_context": VideoAiNoteVisualContextDTO(frames=[]),
            "template": "detailed",
            "multimodal_enabled": False,
            "note_visual_mode": "off",
            "note_max_images": 0,
            "note_image_min_gap_seconds": 5,
        }
        with _lf_patch(NOTE_MODULE) as fingerprint:
            current, r26 = generator._semantic_implementation_fingerprints()
            generator._semantic_implementation_snapshot = (current, r26)
            identities = generator._checkpoint_identities(arguments)
        self.assertEqual(
            current,
            "fc7e4796e6bbef2e7ebf2d00146663e84c9a384a2f2db46d48ed7f4efab64787",
        )
        self.assertEqual(
            r26,
            "54a62905139cecdd63452baefa13c6792d051cbeef2f9e684aa7887646672296",
        )
        # Both frozen constants predate the sources they claim to attest, so
        # they match no checked-in byte layout. Real calls therefore emit only
        # the current identity and never admit the legacy r26 shape.
        self.assertNotEqual(r26, R26_SEMANTIC_IMPLEMENTATION_FINGERPRINT)
        self.assertNotEqual(r26, R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT)
        self.assertEqual(
            identities,
            ("9760311577dd7e05e2a664af1254edead798b7b3285c1666cb96540b11bc13d1",),
        )
        self.assertNotIn(R26_SEMANTIC_IMPLEMENTATION_FINGERPRINT, identities)
        self.assertNotIn(R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT, identities)
        # r26 set from litellm_note_generator.py:1569-1576; current prepends
        # the generator itself and appends note_images.py.
        self.assertEqual(
            [path.name for path in _paths(fingerprint, 0)],
            [
                "litellm_note_generator.py",
                "notes.py",
                "note_quality_review.py",
                "ai_notes.py",
                "markdown_citations.py",
                "markdown_body.py",
                "models.py",
                "summary.py",
                "visual_frame_pool.py",
                "note_images.py",
                "note_support.py",
            ],
        )
        self.assertEqual(
            [path.name for path in _paths(fingerprint, 1)],
            [
                "notes.py",
                "note_quality_review.py",
                "ai_notes.py",
                "markdown_citations.py",
                "markdown_body.py",
                "models.py",
                "summary.py",
                "visual_frame_pool.py",
            ],
        )


if __name__ == "__main__":
    unittest.main()
