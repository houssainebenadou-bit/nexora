import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    """No test may depend on (or leak) a real key/token from the environment."""
    for name in (
        "GEMINI_API_KEY",
        "GEMINI_MODEL",
        "GEMINI_FALLBACK_MODELS",
        "AI_INTERNAL_TOKEN",
    ):
        monkeypatch.delenv(name, raising=False)
