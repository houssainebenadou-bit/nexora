"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Building2, Globe, LogOut, UserPlus, UserMinus } from "lucide-react";
import {
  api,
  canManage,
  errorMessage,
  isOwner,
  type Member,
  type Organization,
  type Role,
  type Session,
} from "../lib/api";
import type { Locale } from "../lib/i18n";
import { formatDate } from "../lib/format";
import { Badge, EmptyState, ErrorBanner, Field, Loading, Panel, type SectionProps } from "./ui";
import { AuditLog, BackupPanel, OrgLegalSettings } from "./SettingsAdmin";

export interface SettingsProps extends SectionProps {
  session: Session;
  onLocaleChange: (locale: Locale) => void;
  onLogout: () => void;
  onSwitchOrganization: (organizationId: string) => Promise<void>;
  onOrganizationRenamed: (organization: Organization) => void;
}

const ALL_ROLES: Role[] = ["OWNER", "ADMIN", "MEMBER", "VIEWER"];

export default function Settings({
  d,
  locale,
  role,
  organizationId,
  notify,
  session,
  onLocaleChange,
  onLogout,
  onSwitchOrganization,
  onOrganizationRenamed,
}: SettingsProps) {
  const manage = canManage(role);
  const owner = isOwner(role);

  const [organization, setOrganization] = useState<Organization | null>(null);
  const [orgName, setOrgName] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<Role>("MEMBER");
  const [addingMember, setAddingMember] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [org, memberRows] = await Promise.all([api.organization(), api.members()]);
      setOrganization(org);
      setOrgName(org.name);
      setMembers(memberRows);
    } catch (err) {
      setError(errorMessage(err, d));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submitRename(e: FormEvent) {
    e.preventDefault();
    if (renaming || !orgName.trim()) return;
    setRenaming(true);
    setRenameError(null);
    try {
      const updated = await api.updateOrganization(orgName.trim());
      setOrganization(updated);
      onOrganizationRenamed(updated);
      notify(d.settings.organizationRenamed);
    } catch (err) {
      setRenameError(errorMessage(err, d));
    } finally {
      setRenaming(false);
    }
  }

  async function submitAddMember(e: FormEvent) {
    e.preventDefault();
    if (addingMember) return;
    setAddingMember(true);
    setMemberError(null);
    try {
      await api.addMember({ email: memberEmail.trim(), role: memberRole });
      setMemberEmail("");
      setMemberRole("MEMBER");
      notify(d.settings.memberAdded);
      await load();
    } catch (err) {
      setMemberError(errorMessage(err, d));
    } finally {
      setAddingMember(false);
    }
  }

  async function changeRole(member: Member, nextRole: Role) {
    if (busyUserId) return;
    setBusyUserId(member.userId);
    setMemberError(null);
    try {
      await api.updateMemberRole(member.userId, nextRole);
      notify(d.settings.roleUpdated);
      await load();
    } catch (err) {
      setMemberError(errorMessage(err, d));
    } finally {
      setBusyUserId(null);
    }
  }

  async function removeMember(member: Member) {
    if (busyUserId) return;
    if (!window.confirm(d.settings.confirmRemoveMember)) return;
    setBusyUserId(member.userId);
    setMemberError(null);
    try {
      await api.removeMember(member.userId);
      notify(d.settings.memberRemoved);
      await load();
    } catch (err) {
      setMemberError(errorMessage(err, d));
    } finally {
      setBusyUserId(null);
    }
  }

  async function switchOrg(organizationId: string) {
    if (switching || organizationId === session.organization.id) return;
    setSwitching(true);
    try {
      await onSwitchOrganization(organizationId);
    } finally {
      setSwitching(false);
    }
  }

  if (loading && !organization) return <Loading label={d.common.loading} />;

  return (
    <div className="stack">
      {error ? (
        <ErrorBanner
          message={`${d.settings.loadError} ${error}`}
          retryLabel={d.common.retry}
          onRetry={() => void load()}
        />
      ) : null}

      <div className="grid-2">
        <Panel title={d.settings.organizationTitle}>
          {renameError ? <ErrorBanner message={renameError} /> : null}
          <div className="org-summary">
            <span className="metric-icon">
              <Building2 size={17} aria-hidden />
            </span>
            <div>
              <div className="mini-title">{organization?.name ?? session.organization.name}</div>
              <div className="mini-sub">
                {d.settings.organizationSlug} : {organization?.slug ?? session.organization.slug}
              </div>
            </div>
          </div>

          {session.memberships.length > 1 ? (
            <Field label={d.auth.switchOrganization}>
              <select
                className="input"
                value={session.organization.id}
                disabled={switching}
                onChange={(e) => void switchOrg(e.target.value)}
              >
                {session.memberships.map((m) => (
                  <option key={m.organizationId} value={m.organizationId}>
                    {m.organizationName} — {d.roles[m.role]}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          {owner ? (
            <form className="form-card form-card-plain" onSubmit={submitRename}>
              <Field label={d.settings.organizationName} required>
                <input
                  className="input"
                  required
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                />
              </Field>
              <div className="form-actions">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={renaming || !orgName.trim() || orgName.trim() === organization?.name}
                >
                  {renaming ? d.common.saving : d.settings.renameOrganization}
                </button>
              </div>
            </form>
          ) : (
            <p className="muted-text">{d.settings.ownerOnlyRename}</p>
          )}
        </Panel>

        <div className="stack">
          <Panel title={d.settings.languageTitle}>
            <div className="language-toggle" role="group" aria-label={d.settings.languageTitle}>
              <Globe size={16} aria-hidden />
              <button
                type="button"
                className={`btn ${locale === "fr" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => onLocaleChange("fr")}
                aria-pressed={locale === "fr"}
              >
                {d.settings.languageFr}
              </button>
              <button
                type="button"
                className={`btn ${locale === "en" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => onLocaleChange("en")}
                aria-pressed={locale === "en"}
              >
                {d.settings.languageEn}
              </button>
            </div>
          </Panel>

          <Panel title={d.settings.sessionTitle}>
            <dl className="session-details">
              <div>
                <dt>{d.settings.signedInAs}</dt>
                <dd>
                  {session.user.fullName} · {session.user.email}
                </dd>
              </div>
              <div>
                <dt>{d.auth.currentOrganization}</dt>
                <dd>{session.organization.name}</dd>
              </div>
              <div>
                <dt>{d.settings.currentRole}</dt>
                <dd>
                  <Badge tone="gold">{d.roles[role]}</Badge>
                </dd>
              </div>
            </dl>
            <button type="button" className="btn btn-ghost btn-danger-ghost" onClick={onLogout}>
              <LogOut size={15} aria-hidden /> {d.auth.logout}
            </button>
          </Panel>
        </div>
      </div>

      <Panel title={d.settings.membersTitle}>
        {memberError ? <ErrorBanner message={memberError} /> : null}

        {manage ? (
          <form className="form-card" onSubmit={submitAddMember}>
            <h3>{d.settings.addMemberTitle}</h3>
            <p className="muted-text">{d.settings.addMemberHint}</p>
            <div className="form-grid">
              <Field label={d.common.email} required>
                <input
                  className="input"
                  type="email"
                  required
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                />
              </Field>
              <Field label={d.common.role} required>
                <select
                  className="input"
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value as Role)}
                >
                  {ALL_ROLES.filter((r) => r !== "OWNER" || owner).map((r) => (
                    <option key={r} value={r}>
                      {d.roles[r]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={addingMember}>
                <UserPlus size={15} aria-hidden />
                {addingMember ? d.common.saving : d.settings.addMember}
              </button>
            </div>
          </form>
        ) : null}

        {members.length === 0 ? (
          <EmptyState message={d.common.none} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{d.common.name}</th>
                  <th>{d.common.email}</th>
                  <th>{d.common.role}</th>
                  <th>{d.settings.memberSince}</th>
                  <th className="actions-col">{d.common.actions}</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const isSelf = m.userId === session.user.id;
                  return (
                    <tr key={m.userId}>
                      <td>
                        {m.fullName}
                        {isSelf ? <span className="muted-text"> ({d.settings.you})</span> : null}
                      </td>
                      <td>{m.email}</td>
                      <td>
                        {owner && !isSelf ? (
                          <select
                            className="input select-inline"
                            value={m.role}
                            disabled={busyUserId === m.userId}
                            aria-label={`${d.common.role} — ${m.fullName}`}
                            onChange={(e) => void changeRole(m, e.target.value as Role)}
                          >
                            {ALL_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {d.roles[r]}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <Badge tone={m.role === "OWNER" ? "gold" : "muted"}>{d.roles[m.role]}</Badge>
                        )}
                      </td>
                      <td>{formatDate(locale, m.joinedAt)}</td>
                      <td className="actions-col">
                        {manage && !isSelf ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-small btn-danger-ghost"
                            onClick={() => void removeMember(m)}
                            disabled={busyUserId === m.userId}
                          >
                            <UserMinus size={14} aria-hidden /> {d.settings.removeMember}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <OrgLegalSettings
        d={d}
        locale={locale}
        role={role}
        organizationId={organizationId}
        notify={notify}
        onOrganizationRenamed={onOrganizationRenamed}
      />
      <AuditLog d={d} locale={locale} role={role} organizationId={organizationId} notify={notify} />
      <BackupPanel d={d} locale={locale} role={role} organizationId={organizationId} notify={notify} />
    </div>
  );
}
