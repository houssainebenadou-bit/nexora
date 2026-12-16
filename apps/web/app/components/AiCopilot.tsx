"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loader2, Send, Sparkles, Wrench } from "lucide-react";
import { api, errorMessage, type AiAnswer, type AiFigure, type AiStatus } from "../lib/api";
import { formatMoney, formatNumber } from "../lib/format";
import { Badge, ErrorBanner, Panel, type SectionProps } from "./ui";

type Status = "gemini" | "not_configured" | "unknown";

function formatFigure(locale: SectionProps["locale"], figure: AiFigure): string {
  if (figure.unit === "MAD") return formatMoney(locale, figure.value);
  if (figure.unit === "%") return `${formatNumber(locale, figure.value)} %`;
  return formatNumber(locale, figure.value);
}

export default function AiCopilot({ d, locale }: SectionProps) {
  const [status, setStatus] = useState<Status>("unknown");
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<AiAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setStatusError(null);
    try {
      const res = await api.aiStatus();
      setAiStatus(res);
      setStatus(res.mode === "gemini" ? "gemini" : "not_configured");
    } catch (err) {
      setStatus("unknown");
      setStatusError(errorMessage(err, d));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const askQuestion = useCallback(
    async (raw: string) => {
      const q = raw.trim();
      if (!q || asking) return;
      setQuestion(q);
      setAsking(true);
      setError(null);
      setResult(null);
      try {
        const res = await api.aiAsk(q, locale);
        setResult(res);
        if (res.mode === "gemini") setStatus("gemini");
        if (res.mode === "not_configured") setStatus("not_configured");
      } catch (err) {
        setError(errorMessage(err, d));
      } finally {
        setAsking(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [asking, locale],
  );

  function ask(e: FormEvent) {
    e.preventDefault();
    void askQuestion(question);
  }

  const followUps = result?.suggestedQuestions ?? [];
  const initialSuggestions = followUps.length > 0 ? [] : d.ai.suggestions;

  return (
    <div className="stack">
      <Panel
        title={d.ai.title}
        action={
          status === "gemini" ? (
            <Badge tone="green">{d.ai.statusGemini}</Badge>
          ) : status === "not_configured" ? (
            <Badge tone="amber">{d.ai.statusNotConfigured}</Badge>
          ) : (
            <Badge tone="muted">{d.ai.statusUnknown}</Badge>
          )
        }
      >
        <div className="ai-hero">
          <span className="ai-hero-icon">
            <Sparkles size={20} aria-hidden />
          </span>
          <p className="muted-text">{d.ai.subtitle}</p>
        </div>

        {statusError ? (
          <ErrorBanner
            message={`${d.ai.loadError} ${statusError}`}
            retryLabel={d.common.retry}
            onRetry={() => void loadStatus()}
          />
        ) : null}
        {status === "not_configured" ? (
          <div className="banner banner-info" role="status">
            {d.ai.notConfiguredMessage}
          </div>
        ) : null}

        <p className="muted-text ai-language-note">{d.ai.languageNote}</p>
        {aiStatus && aiStatus.tools.length > 0 ? (
          <div className="ai-tools">
            <span className="field-label">
              <Wrench size={13} aria-hidden /> {d.ai.toolsAvailable}
            </span>
            <div className="chip-row">
              {aiStatus.tools.map((tool) => (
                <span key={tool} className="chip chip-static mono">
                  {tool}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {initialSuggestions.length > 0 ? (
          <div className="ai-suggestions">
            <span className="field-label">{d.ai.suggestionsTitle}</span>
            <div className="chip-row">
              {initialSuggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip"
                  onClick={() => void askQuestion(s)}
                  disabled={asking}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <form className="ai-form" onSubmit={ask}>
          <label className="field">
            <span className="field-label">{d.ai.questionLabel}</span>
            <textarea
              className="input textarea"
              rows={3}
              required
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={d.ai.questionPlaceholder}
            />
          </label>
          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={asking || !question.trim()}
            >
              {asking ? (
                <Loader2 size={15} aria-hidden className="spin" />
              ) : (
                <Send size={15} aria-hidden />
              )}
              {asking ? d.ai.asking : d.ai.ask}
            </button>
          </div>
        </form>

        {error ? <ErrorBanner message={error} /> : null}

        {result ? (
          <div className="ai-answer" aria-live="polite">
            <h3>{d.ai.answerTitle}</h3>
            {result.mode === "gemini" && result.answer ? (
              <div className="ai-answer-body">{result.answer}</div>
            ) : result.mode === "not_configured" ? (
              <p className="muted-text">{result.message ?? d.ai.notConfiguredMessage}</p>
            ) : (
              <p className="muted-text">{result.message ?? d.ai.unavailableMessage}</p>
            )}

            {result.figures.length > 0 ? (
              <div className="ai-figures">
                <span className="field-label">{d.ai.figuresTitle}</span>
                <div className="chip-row">
                  {result.figures.map((figure) => (
                    <span key={figure.key} className="figure-chip">
                      <span className="figure-chip-label">{figure.label}</span>
                      <strong>{formatFigure(locale, figure)}</strong>
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {result.toolsUsed.length > 0 || result.language || result.model ? (
              <div className="ai-meta">
                {result.toolsUsed.length > 0 ? (
                  <span className="ai-meta-item">
                    <Wrench size={13} aria-hidden /> {d.ai.toolsUsed} :{" "}
                    {result.toolsUsed.join(", ")}
                  </span>
                ) : null}
                {result.language ? (
                  <Badge tone="gold">
                    {d.ai.answerLanguage} : {d.ai.languages[result.language]}
                  </Badge>
                ) : null}
                {result.model ? (
                  <span className="ai-meta-item mono">
                    {d.ai.model} : {result.model}
                  </span>
                ) : null}
              </div>
            ) : null}

            {followUps.length > 0 ? (
              <div className="ai-suggestions ai-followups">
                <span className="field-label">{d.ai.followUpsTitle}</span>
                <div className="chip-row">
                  {followUps.map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="chip"
                      onClick={() => void askQuestion(s)}
                      disabled={asking}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <p className="disclaimer">{d.ai.disclaimer}</p>
      </Panel>
    </div>
  );
}
