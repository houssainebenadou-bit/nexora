"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Download, Loader2, MailCheck, Trash2 } from "lucide-react";
import { ApiError, errorMessage, type Session } from "../lib/api";
import { Badge, ErrorBanner, Field, Panel, type SectionProps } from "./ui";

/**
 * Account page: email verification status + resend, personal data
 * export (JSON download) and password-confirmed account deletion.
 *
 * These endpoints have no api.ts client yet, so they are called
 * directly with the session access token (same base URL convention
 * as lib/api.ts). If the token was refreshed in the background the
 * session prop carries the new one.
 */
const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api").replace(
  /\/+$/,
  "",
);

interface BlockingOrganization {
  organizationId: string;
  organizationName: string;
  memberCount: number;
}

class AccountApiError extends ApiError {
  organizations: BlockingOrganization[] = [];
}

async function accountRequest<T>(
  accessToken: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      credentials: "include",
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${accessToken}`,
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError("network", 0, true);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let organizations: BlockingOrganization[] = [];
    try {
      const parsed = (await res.json()) as {
        message?: string | string[];
        organizations?: BlockingOrganization[];
      };
      if (Array.isArray(parsed.message)) message = parsed.message.join(" · ");
      else if (typeof parsed.message === "string" && parsed.message) {
        message = parsed.message;
      }
      if (Array.isArray(parsed.organizations)) {
        organizations = parsed.organizations;
      }
    } catch {
      // keep HTTP status message
    }
    const error = new AccountApiError(message, res.status);
    error.organizations = organizations;
    throw error;
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface AccountProps extends SectionProps {
  session: Session;
  /** Called after the account is deleted: return to the login screen. */
  onAccountDeleted: () => void;
}

export default function Account({
  d,
  notify,
  session,
  onAccountDeleted,
}: AccountProps) {
  const accessToken = session.accessToken;
  const [emailVerified, setEmailVerified] = useState<boolean | null>(
    (session.user as { emailVerified?: boolean }).emailVerified ?? null,
  );
  const [resending, setResending] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<BlockingOrganization[]>([]);

  // Fresh verification status (the session payload may predate the
  // verification link being redeemed in another tab).
  const loadStatus = useCallback(async () => {
    try {
      const me = await accountRequest<{ user: { emailVerified?: boolean } }>(
        accessToken,
        "/auth/me",
      );
      if (typeof me.user.emailVerified === "boolean") {
        setEmailVerified(me.user.emailVerified);
      }
    } catch {
      // Keep the session value; the panels below still work.
    }
  }, [accessToken]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function resendVerification() {
    if (resending) return;
    setResending(true);
    setError(null);
    try {
      const result = await accountRequest<{
        emailVerified: boolean;
        sent: boolean;
      }>(accessToken, "/auth/resend-verification", {
        method: "POST",
        body: {},
      });
      if (result.emailVerified) {
        setEmailVerified(true);
        notify(d.auth.verifyDone);
      } else if (result.sent) {
        notify(d.auth.verifyResent);
      } else {
        setError(d.auth.verifyUndelivered);
      }
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setResending(false);
    }
  }

  async function exportData() {
    if (exporting) return;
    setExporting(true);
    setError(null);
    try {
      const data = await accountRequest<unknown>(accessToken, "/account/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "nexora-account-export.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setExporting(false);
    }
  }

  async function deleteAccount(e: FormEvent) {
    e.preventDefault();
    if (deleting) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    setDeleting(true);
    setError(null);
    setBlocking([]);
    try {
      await accountRequest(accessToken, "/account", {
        method: "DELETE",
        body: { password },
      });
      onAccountDeleted();
    } catch (err) {
      if (err instanceof AccountApiError && err.organizations.length > 0) {
        setBlocking(err.organizations);
      }
      setError(errorMessage(err, d));
      setConfirmingDelete(false);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="stack">
      {error ? <ErrorBanner message={error} /> : null}

      <Panel title={d.account.emailTitle}>
        <p className="muted-text">
          {session.user.email}{" "}
          {emailVerified === null ? null : emailVerified ? (
            <Badge tone="green">{d.account.emailVerified}</Badge>
          ) : (
            <Badge tone="amber">{d.account.emailNotVerified}</Badge>
          )}
        </p>
        {emailVerified === false ? (
          <>
            <p className="muted-text">{d.auth.verifyNotice}</p>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={resendVerification}
              disabled={resending}
            >
              {resending ? (
                <Loader2 size={16} aria-hidden className="spin" />
              ) : (
                <MailCheck size={16} aria-hidden />
              )}
              {resending ? d.auth.verifyResending : d.auth.verifyResend}
            </button>
          </>
        ) : null}
      </Panel>

      <Panel title={d.account.exportTitle}>
        <p className="muted-text">{d.account.exportHint}</p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={exportData}
          disabled={exporting}
        >
          {exporting ? (
            <Loader2 size={16} aria-hidden className="spin" />
          ) : (
            <Download size={16} aria-hidden />
          )}
          {exporting ? d.account.exporting : d.account.exportButton}
        </button>
      </Panel>

      <Panel title={d.account.deleteTitle}>
        <p className="muted-text">{d.account.deleteHint}</p>
        {blocking.length > 0 ? (
          <div className="banner banner-error" role="alert">
            <span>
              {d.account.deleteBlocked}{" "}
              {blocking.map((org) => org.organizationName).join(", ")}
            </span>
          </div>
        ) : null}
        <form className="auth-form" onSubmit={deleteAccount}>
          <Field label={d.account.deletePassword} required>
            <input
              className="input"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setConfirmingDelete(false);
              }}
            />
          </Field>
          {confirmingDelete ? (
            <p className="disclaimer" role="alert">
              {d.account.deleteConfirm}
            </p>
          ) : null}
          <div className="form-actions">
            <button
              type="submit"
              className="btn btn-danger-ghost"
              disabled={deleting || password.length === 0}
            >
              {deleting ? (
                <Loader2 size={16} aria-hidden className="spin" />
              ) : (
                <Trash2 size={16} aria-hidden />
              )}
              {deleting
                ? d.account.deleting
                : confirmingDelete
                  ? d.account.deleteConfirmButton
                  : d.account.deleteButton}
            </button>
            {confirmingDelete ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setConfirmingDelete(false)}
                disabled={deleting}
              >
                {d.common.cancel}
              </button>
            ) : null}
          </div>
        </form>
      </Panel>
    </div>
  );
}
