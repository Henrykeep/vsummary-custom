from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class PracticeIssueService:
    repository: Any
