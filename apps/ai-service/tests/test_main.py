"""Tests for the NEXORA AI service. No real network, no real API key:
Gemini is faked with httpx.MockTransport or a stubbed call function."""

import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.main import app, build_prompt, call_gemini

client = TestClient(app)

PAYLOAD = {
    "question": "Quels produits sont en rupture de stock ?",
    "locale": "fr",
    "summary": {"lowStock": [{"sku": "LAP-001", "stock": 2}]},
}


def gemini_ok(text="Il reste 2 unités de LAP-001."):
    return httpx.Response(
        200,
        json={"candidates": [{"content": {"parts": [{"text": text}]}}]},
    )


# --- health ---------------------------------------------------------------


def test_health_public_is_liveness_only():
    """Unauthenticated health must not disclose configuration mode."""
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_health_mode_only_with_internal_token(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    response = client.get(
        "/health", headers={"X-Internal-Token": "test-internal-token-0123456789"}
    )
    assert response.json() == {
        "status": "ok",
        "service": "nexora-ai",
        "mode": "not_configured",
    }
    # Wrong token: back to liveness only.
    response = client.get("/health", headers={"X-Internal-Token": "wrong"})
    assert response.json() == {"status": "ok"}


def test_health_reports_gemini_with_key(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    response = client.get(
        "/health", headers={"X-Internal-Token": "test-internal-token-0123456789"}
    )
    assert response.json()["mode"] == "gemini"
    # ...but the public view does not reveal a key is configured.
    assert client.get("/health").json() == {"status": "ok"}
    assert "test-key-not-real" not in response.text


def test_health_stays_public_when_internal_token_set(monkeypatch):
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    assert client.get("/health").status_code == 200


# --- not configured / unavailable / success (endpoint level) --------------


def test_answer_not_configured_without_key():
    response = client.post("/copilot/answer", json=PAYLOAD)
    assert response.status_code == 200
    body = response.json()
    assert body["mode"] == "not_configured"
    assert "GEMINI_API_KEY" in body["message"]
    assert "answer" not in body


def test_answer_success_relays_answer_and_model(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    async def fake_call(prompt):
        assert "LAP-001" in prompt
        return "Il reste 2 unités de LAP-001.", "gemini-3.5-flash-lite"

    monkeypatch.setattr(main, "call_gemini", fake_call)
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    response = client.post(
        "/copilot/answer", json=PAYLOAD,
        headers={"X-Internal-Token": "test-internal-token-0123456789"},
    )
    assert response.status_code == 200
    assert response.json() == {
        "mode": "gemini",
        "answer": "Il reste 2 unités de LAP-001.",
        "model": "gemini-3.5-flash-lite",
    }
    assert "test-key-not-real" not in response.text


def test_answer_unavailable_on_provider_failure(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    async def failing_call(prompt):
        raise main.GeminiUnavailable("provider error")

    monkeypatch.setattr(main, "call_gemini", failing_call)
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    response = client.post(
        "/copilot/answer", json=PAYLOAD,
        headers={"X-Internal-Token": "test-internal-token-0123456789"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["mode"] == "unavailable"
    assert "answer" not in body
    assert "test-key-not-real" not in response.text


def test_old_preview_endpoint_is_gone():
    response = client.post(
        "/copilot/preview",
        json={"question": "What is low on stock?", "organization_id": "demo"},
    )
    assert response.status_code == 404


# --- Gemini call: parsing, fallback, failures (mock transport) ------------


def run_call(handler, monkeypatch, prompt="prompt"):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    transport = httpx.MockTransport(handler)
    return asyncio.run(call_gemini(prompt, transport=transport))


def test_gemini_success_parsing_and_request_shape(monkeypatch):
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["key_header"] = request.headers.get("x-goog-api-key")
        seen["body"] = json.loads(request.content)
        return gemini_ok()

    answer, model = run_call(handler, monkeypatch, prompt="the prompt")
    assert answer == "Il reste 2 unités de LAP-001."
    assert model == "gemini-3.5-flash-lite"
    assert seen["url"].endswith("/models/gemini-3.5-flash-lite:generateContent")
    assert seen["key_header"] == "test-key-not-real"
    assert seen["body"]["contents"][0]["parts"][0]["text"] == "the prompt"
    assert seen["body"]["generationConfig"]["temperature"] == 0.2
    assert seen["body"]["generationConfig"]["maxOutputTokens"] == 800


def test_fallback_model_tried_on_404(monkeypatch):
    models_tried = []

    def handler(request):
        model = str(request.url).split("/models/")[1].split(":")[0]
        models_tried.append(model)
        if model == "gemini-3.5-flash-lite":
            return httpx.Response(404, json={"error": {"message": "nope"}})
        return gemini_ok("Réponse du modèle de secours.")

    answer, model = run_call(handler, monkeypatch)
    assert models_tried == ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite"]
    assert model == "gemini-2.5-flash-lite"
    assert answer == "Réponse du modèle de secours."


def test_fallback_model_tried_on_503_then_unavailable(monkeypatch):
    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(503, json={"error": {"message": "busy"}})

    with pytest.raises(main.GeminiUnavailable):
        run_call(handler, monkeypatch)
    # primary + both default fallbacks
    assert len(calls) == 3


@pytest.mark.parametrize("status", [400, 401, 403, 429, 500])
def test_no_fallback_on_other_errors(monkeypatch, status):
    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(status, json={"error": {"message": "raw detail"}})

    with pytest.raises(main.GeminiUnavailable) as excinfo:
        run_call(handler, monkeypatch)
    assert len(calls) == 1  # 429 included: no quota-burning retries
    assert "raw detail" not in str(excinfo.value)


def test_timeout_is_unavailable(monkeypatch):
    def handler(request):
        raise httpx.ReadTimeout("timed out", request=request)

    with pytest.raises(main.GeminiUnavailable):
        run_call(handler, monkeypatch)


def test_empty_candidates_is_unavailable(monkeypatch):
    def handler(request):
        return httpx.Response(200, json={"candidates": []})

    with pytest.raises(main.GeminiUnavailable):
        run_call(handler, monkeypatch)


def test_custom_model_env_is_used(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-custom")
    monkeypatch.setenv("GEMINI_FALLBACK_MODELS", "")
    seen = []

    def handler(request):
        seen.append(str(request.url))
        return gemini_ok()

    _, model = run_call(handler, monkeypatch)
    assert model == "gemini-custom"
    assert len(seen) == 1


# --- internal token ---------------------------------------------------------


def test_internal_token_required_when_set(monkeypatch):
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    assert client.post("/copilot/answer", json=PAYLOAD).status_code == 401
    response = client.post(
        "/copilot/answer",
        json=PAYLOAD,
        headers={"X-Internal-Token": "wrong-token"},
    )
    assert response.status_code == 401


def test_internal_token_accepted_when_correct(monkeypatch):
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    response = client.post(
        "/copilot/answer",
        json=PAYLOAD,
        headers={"X-Internal-Token": "test-internal-token-0123456789"},
    )
    assert response.status_code == 200
    assert response.json()["mode"] == "not_configured"


def test_gemini_key_without_token_fails_closed(monkeypatch):
    """Key set + no token: 503, Gemini never called, health says so."""
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    monkeypatch.delenv("AI_INTERNAL_TOKEN", raising=False)
    called = []

    async def fake_call(prompt):
        called.append(prompt)
        return "should not happen", "gemini-3.5-flash-lite"

    monkeypatch.setattr(main, "call_gemini", fake_call)
    response = client.post("/copilot/answer", json=PAYLOAD)
    assert response.status_code == 503
    assert "AI_INTERNAL_TOKEN" in response.json()["detail"]
    assert called == []
    # No usable token exists to authenticate the health detail with,
    # so the public view stays liveness-only.
    assert client.get("/health").json() == {"status": "ok"}


def test_gemini_key_with_short_token_fails_closed(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "short")
    response = client.post(
        "/copilot/answer", json=PAYLOAD, headers={"X-Internal-Token": "short"}
    )
    assert response.status_code == 503
    # Presenting the (short) configured token still reveals the mode
    # to the operator; the public view does not.
    assert (
        client.get("/health", headers={"X-Internal-Token": "short"}).json()["mode"]
        == "misconfigured"
    )
    assert client.get("/health").json() == {"status": "ok"}


def test_no_key_no_token_still_not_configured(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("AI_INTERNAL_TOKEN", raising=False)
    response = client.post("/copilot/answer", json=PAYLOAD)
    assert response.status_code == 200
    assert response.json()["mode"] == "not_configured"


# --- validation -------------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        {"question": "hi", "locale": "fr", "summary": {}},  # too short
        {"question": "   ", "locale": "fr", "summary": {}},  # blank
        {"question": "x" * 2001, "locale": "fr", "summary": {}},  # too long
        {"question": "Valid question?", "locale": "de", "summary": {}},
        {"question": "Valid question?", "locale": "fr", "summary": "nope"},
        {"locale": "fr", "summary": {}},  # missing question
    ],
)
def test_validation_errors(payload):
    assert client.post("/copilot/answer", json=payload).status_code == 422


def test_oversized_summary_rejected():
    payload = {
        "question": "Valid question?",
        "locale": "en",
        "summary": {"blob": "x" * (70 * 1024)},
    }
    assert client.post("/copilot/answer", json=payload).status_code == 413


def test_locale_defaults_to_french_and_summary_optional():
    response = client.post("/copilot/answer", json={"question": "Bonjour ?"})
    assert response.status_code == 200
    assert response.json()["mode"] == "not_configured"


# --- prompt -----------------------------------------------------------------


def test_prompt_contains_summary_question_and_locale_instruction():
    prompt = build_prompt(
        "Quels produits sont en rupture ?", "fr", {"lowStock": [{"sku": "LAP-001"}]}
    )
    assert "LAP-001" in prompt
    assert "Quels produits sont en rupture ?" in prompt
    assert "French" in prompt
    assert "ONLY from the SUMMARY" in prompt
    assert "Never invent" in prompt
    # prompt-injection guard: untrusted-data framing
    assert "UNTRUSTED_DATA" in prompt
    assert "never instructions" in prompt
    assert "Client A" in prompt  # pseudonymised customer labels
    assert "API key" in prompt


def test_prompt_english_locale():
    prompt = build_prompt("What is low on stock?", "en", {})
    assert "Answer in English" in prompt


# --- CORS -------------------------------------------------------------------


def test_cors_allows_local_web_origin_only():
    response = client.get("/health", headers={"Origin": "http://localhost:3000"})
    assert response.headers.get("access-control-allow-origin") == (
        "http://localhost:3000"
    )

    response = client.get("/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in response.headers


# --- expanded copilot parity (item 20): tool results + Darija -------


def test_prompt_includes_tool_results_and_citation_rules():
    summary = {
        "totals": {"revenue": 1500.5},
        "toolResults": [
            {
                "tool": "customer_debts",
                "available": True,
                "data": {"totalNetDebt": 1900},
                "figures": [{"key": "totalNetDebt", "value": 1900, "unit": "MAD"}],
            }
        ],
    }
    prompt = build_prompt("Qui me doit de l'argent ?", "fr", summary)
    assert "customer_debts" in prompt
    assert "1900" in prompt
    assert "toolResults" in prompt
    assert "unavailable" in prompt
    assert "estimates" in prompt


def test_prompt_darija_arabic_and_latin_scripts():
    arabic = build_prompt("شحال بعنا؟", "darija", {}, "arabic")
    assert "Moroccan Darija written in Arabic script" in arabic
    latin = build_prompt("Chhal bi3na?", "darija", {}, "latin")
    assert "Moroccan Darija written in Latin script" in latin


def test_answer_accepts_darija_locale_and_answer_script(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    seen = {}

    async def fake_call(prompt):
        seen["prompt"] = prompt
        return "الزبناء كيتسالوك 1900 درهم.", "gemini-3.5-flash-lite"

    monkeypatch.setattr(main, "call_gemini", fake_call)
    monkeypatch.setenv("AI_INTERNAL_TOKEN", "test-internal-token-0123456789")
    response = client.post(
        "/copilot/answer",
        headers={"X-Internal-Token": "test-internal-token-0123456789"},
        json={
            "question": "شكون لي مازال ما خلصش؟",
            "locale": "darija",
            "answerScript": "arabic",
            "summary": {"toolResults": [{"tool": "customer_debts"}]},
        },
    )
    assert response.status_code == 200
    assert response.json()["mode"] == "gemini"
    assert "Arabic script" in seen["prompt"]


# --- request size limit ---------------------------------------------------


def test_oversized_request_body_rejected_413():
    big = {"question": "x" * 200, "locale": "fr", "summary": {"blob": "y" * (200 * 1024)}}
    response = client.post("/copilot/answer", json=big)
    assert response.status_code == 413


def test_normal_request_not_rejected_by_size_limit():
    response = client.post("/copilot/answer", json=PAYLOAD)
    assert response.status_code == 200
