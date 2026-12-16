"use client";

import { useState, type FormEvent } from "react";
import { Globe, KeyRound, Loader2 } from "lucide-react";
import { api, errorMessage, type Session } from "../lib/api";
import type { Dict, Locale } from "../lib/i18n";
import { ErrorBanner, Field } from "./ui";

const DEMO_EMAIL = "demo@nexora.local";
const DEMO_PASSWORD = "Demo1234!";

export default function Auth({
  d,
  locale,
  onLocaleChange,
  onAuthenticated,
  notice,
}: {
  d: Dict;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onAuthenticated: (session: Session) => void;
  notice: string | null;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const session =
        mode === "login"
          ? await api.login({ email: email.trim(), password })
          : await api.register({
              fullName: fullName.trim(),
              email: email.trim(),
              password,
              organizationName: organizationName.trim(),
            });
      onAuthenticated(session);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setSubmitting(false);
    }
  }

  function switchMode(next: "login" | "register") {
    setMode(next);
    setError(null);
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <div className="auth-top">
          <div className="brand">
            <span className="brand-mark" aria-hidden>
              N
            </span>
            <span className="brand-name">{d.appName}</span>
          </div>
          <div className="language-toggle" role="group" aria-label={d.settings.languageTitle}>
            <Globe size={15} aria-hidden />
            <button
              type="button"
              className={`btn btn-small ${locale === "fr" ? "btn-primary" : "btn-ghost"}`}
              onClick={() => onLocaleChange("fr")}
              aria-pressed={locale === "fr"}
            >
              FR
            </button>
            <button
              type="button"
              className={`btn btn-small ${locale === "en" ? "btn-primary" : "btn-ghost"}`}
              onClick={() => onLocaleChange("en")}
              aria-pressed={locale === "en"}
            >
              EN
            </button>
          </div>
        </div>

        <h1 className="auth-title">
          {mode === "login" ? d.auth.welcomeBack : d.auth.createAccount}
        </h1>
        <p className="muted-text">
          {mode === "login" ? d.auth.loginSubtitle : d.auth.registerSubtitle}
        </p>

        {notice ? (
          <div className="banner banner-info" role="status">
            {notice}
          </div>
        ) : null}
        {error ? <ErrorBanner message={error} /> : null}

        <form className="auth-form" onSubmit={submit}>
          {mode === "register" ? (
            <>
              <Field label={d.auth.fullName} required>
                <input
                  className="input"
                  required
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </Field>
              <Field label={d.auth.organizationName} required>
                <input
                  className="input"
                  required
                  autoComplete="organization"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                />
              </Field>
            </>
          ) : null}
          <Field label={d.common.email} required>
            <input
              className="input"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label={d.auth.password} required>
            <input
              className="input"
              type="password"
              required
              minLength={mode === "register" ? 8 : undefined}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
          {mode === "register" ? <p className="disclaimer">{d.auth.passwordHint}</p> : null}
          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            {submitting ? <Loader2 size={16} aria-hidden className="spin" /> : null}
            {mode === "login"
              ? submitting
                ? d.auth.loggingIn
                : d.auth.login
              : submitting
                ? d.auth.registering
                : d.auth.register}
          </button>
        </form>

        {mode === "login" ? (
          <div className="demo-box">
            <div className="demo-head">
              <KeyRound size={15} aria-hidden />
              <strong>{d.auth.demoTitle}</strong>
            </div>
            <p className="muted-text">{d.auth.demoHint}</p>
            <p className="mono demo-credentials">
              {DEMO_EMAIL} / {DEMO_PASSWORD}
            </p>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={() => {
                setEmail(DEMO_EMAIL);
                setPassword(DEMO_PASSWORD);
              }}
            >
              {d.auth.demoFill}
            </button>
          </div>
        ) : null}

        <p className="auth-switch">
          {mode === "login" ? d.auth.noAccount : d.auth.haveAccount}{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => switchMode(mode === "login" ? "register" : "login")}
          >
            {mode === "login" ? d.auth.goRegister : d.auth.goLogin}
          </button>
        </p>
      </div>
    </main>
  );
}
