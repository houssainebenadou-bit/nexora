"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Globe, KeyRound, Loader2, MailCheck } from "lucide-react";
import { ApiError, api, errorMessage, type Session } from "../lib/api";
import type { Dict, Locale } from "../lib/i18n";
import { ErrorBanner, Field } from "./ui";

const DEMO_EMAIL = "demo@nexora.local";
const DEMO_PASSWORD = "Demo1234!";

/**
 * Public auth endpoints (forgot/reset/verify) have no api.ts client
 * yet, so they are called directly here. Same base URL convention as
 * lib/api.ts. Authenticated resend uses the optional accessToken prop.
 */
const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api").replace(
  /\/+$/,
  "",
);

async function publicPost<T>(
  path: string,
  body: unknown,
  accessToken?: string | null,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network", 0, true);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const parsed = (await res.json()) as { message?: string | string[] };
      if (Array.isArray(parsed.message)) message = parsed.message.join(" · ");
      else if (typeof parsed.message === "string" && parsed.message) {
        message = parsed.message;
      }
    } catch {
      // keep HTTP status message
    }
    throw new ApiError(message, res.status);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

type AuthMode = "login" | "register" | "forgot" | "reset" | "verify";

export default function Auth({
  d,
  locale,
  onLocaleChange,
  onAuthenticated,
  notice,
  accessToken,
  emailVerified,
}: {
  d: Dict;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  onAuthenticated: (session: Session) => void;
  notice: string | null;
  /**
   * Optional: when the caller already holds a session (e.g. it renders
   * Auth for an unverified user), the verify notice can resend the
   * verification email. Without it, resend lives on the Account page.
   */
  accessToken?: string | null;
  emailVerified?: boolean;
}) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [fullName, setFullName] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [verifyState, setVerifyState] = useState<"checking" | "done" | "invalid">(
    "checking",
  );
  const [resending, setResending] = useState(false);
  const [needsVerification, setNeedsVerification] = useState(false);
  const verifyStarted = useRef(false);

  // Emailed links land on /?resetToken=… or /?verifyToken=…
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reset = params.get("resetToken");
    const verify = params.get("verifyToken");
    if (reset) {
      setResetToken(reset);
      setMode("reset");
      window.history.replaceState(null, "", window.location.pathname);
    } else if (verify && !verifyStarted.current) {
      verifyStarted.current = true;
      setMode("verify");
      setVerifyState("checking");
      window.history.replaceState(null, "", window.location.pathname);
      publicPost("/auth/verify-email", { token: verify })
        .then(() => setVerifyState("done"))
        .catch(() => setVerifyState("invalid"));
    }
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    setInfo(null);
    try {
      if (mode === "forgot") {
        await publicPost("/auth/forgot-password", { email: email.trim() });
        setInfo(d.auth.forgotSent);
        return;
      }
      if (mode === "reset") {
        if (!resetToken) {
          setError(d.auth.resetInvalid);
          return;
        }
        await publicPost("/auth/reset-password", {
          token: resetToken,
          password,
        });
        setPassword("");
        setResetToken(null);
        setMode("login");
        setInfo(d.auth.resetDone);
        return;
      }
      if (mode === "register") {
        // No session before email verification: the API answers a
        // generic message either way; land on login with guidance.
        await api.register({
          fullName: fullName.trim(),
          email: email.trim(),
          password,
          organizationName: organizationName.trim(),
        });
        setPassword("");
        setMode("login");
        setInfo(d.auth.registerVerifySent);
        return;
      }
      const session = await api.login({ email: email.trim(), password });
      onAuthenticated(session);
    } catch (err) {
      if (mode === "login" && err instanceof ApiError && err.status === 403) {
        // Correct password, unverified email: offer a fresh link.
        setNeedsVerification(true);
        setError(d.auth.verifyRequired);
      } else if (mode === "reset" && err instanceof ApiError && err.status === 400) {
        setError(d.auth.resetInvalid);
      } else {
        setError(errorMessage(err, d));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function resendVerificationPublic() {
    if (resending || !email.trim()) return;
    setResending(true);
    setError(null);
    setInfo(null);
    try {
      await publicPost("/auth/resend-verification-public", {
        email: email.trim(),
      });
      setInfo(d.auth.registerVerifySent);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setResending(false);
    }
  }

  async function resendVerification() {
    if (!accessToken || resending) return;
    setResending(true);
    setError(null);
    setInfo(null);
    try {
      const result = await publicPost<{ emailVerified: boolean; sent: boolean }>(
        "/auth/resend-verification",
        {},
        accessToken,
      );
      setInfo(
        result.emailVerified
          ? d.auth.verifyDone
          : result.sent
            ? d.auth.verifyResent
            : d.auth.verifyUndelivered,
      );
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setResending(false);
    }
  }

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
    setInfo(null);
  }

  const title =
    mode === "login"
      ? d.auth.welcomeBack
      : mode === "register"
        ? d.auth.createAccount
        : mode === "forgot"
          ? d.auth.forgotTitle
          : mode === "reset"
            ? d.auth.resetTitle
            : d.auth.verifyTitle;
  const subtitle =
    mode === "login"
      ? d.auth.loginSubtitle
      : mode === "register"
        ? d.auth.registerSubtitle
        : mode === "forgot"
          ? d.auth.forgotSubtitle
          : mode === "reset"
            ? d.auth.resetSubtitle
            : null;

  const showVerifyNotice =
    Boolean(accessToken) && emailVerified === false && mode === "login";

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

        <h1 className="auth-title">{title}</h1>
        {subtitle ? <p className="muted-text">{subtitle}</p> : null}

        {notice ? (
          <div className="banner banner-info" role="status">
            {notice}
          </div>
        ) : null}
        {info ? (
          <div className="banner banner-success" role="status">
            {info}
          </div>
        ) : null}
        {error ? <ErrorBanner message={error} /> : null}
        {needsVerification && mode === "login" ? (
          <div className="banner banner-info" role="status">
            <MailCheck size={16} aria-hidden />
            <span>{d.auth.verifyNotice}</span>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={resendVerificationPublic}
              disabled={resending}
            >
              {resending ? d.auth.verifyResending : d.auth.verifyResend}
            </button>
          </div>
        ) : null}

        {showVerifyNotice ? (
          <div className="banner banner-info" role="status">
            <MailCheck size={16} aria-hidden />
            <span>{d.auth.verifyNotice}</span>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={resendVerification}
              disabled={resending}
            >
              {resending ? d.auth.verifyResending : d.auth.verifyResend}
            </button>
          </div>
        ) : null}

        {mode === "verify" ? (
          <div className="auth-form">
            {verifyState === "checking" ? (
              <p className="muted-text" role="status">
                <Loader2 size={16} aria-hidden className="spin" />{" "}
                {d.auth.verifyChecking}
              </p>
            ) : verifyState === "done" ? (
              <div className="banner banner-success" role="status">
                {d.auth.verifyDone}
              </div>
            ) : (
              <>
                <ErrorBanner message={d.auth.verifyInvalid} />
                <p className="muted-text">{d.auth.verifyResendHint}</p>
              </>
            )}
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => switchMode("login")}
            >
              {d.auth.backToLogin}
            </button>
          </div>
        ) : (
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
            {mode !== "reset" ? (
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
            ) : null}
            {mode !== "forgot" ? (
              <Field
                label={mode === "reset" ? d.auth.newPassword : d.auth.password}
                required
              >
                <input
                  className="input"
                  type="password"
                  required
                  minLength={mode === "login" ? undefined : 8}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
            ) : null}
            {mode === "register" || mode === "reset" ? (
              <p className="disclaimer">{d.auth.passwordHint}</p>
            ) : null}
            {mode === "login" ? (
              <p className="auth-switch">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => switchMode("forgot")}
                >
                  {d.auth.forgotPassword}
                </button>
              </p>
            ) : null}
            <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
              {submitting ? <Loader2 size={16} aria-hidden className="spin" /> : null}
              {mode === "login"
                ? submitting
                  ? d.auth.loggingIn
                  : d.auth.login
                : mode === "register"
                  ? submitting
                    ? d.auth.registering
                    : d.auth.register
                  : mode === "forgot"
                    ? submitting
                      ? d.auth.forgotSending
                      : d.auth.forgotSubmit
                    : submitting
                      ? d.auth.resetSubmitting
                      : d.auth.resetSubmit}
            </button>
          </form>
        )}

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

        {mode === "login" || mode === "register" ? (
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
        ) : mode === "forgot" || mode === "reset" ? (
          <p className="auth-switch">
            <button
              type="button"
              className="link-button"
              onClick={() => switchMode("login")}
            >
              {d.auth.backToLogin}
            </button>
          </p>
        ) : null}
      </div>
    </main>
  );
}
