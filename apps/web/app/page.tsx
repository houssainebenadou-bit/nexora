"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart3,
  Boxes,
  Briefcase,
  CircleUserRound,
  CheckCircle2,
  Globe,
  Loader2,
  LogOut,
  FileText,
  Menu,
  Settings as SettingsIcon,
  ShoppingCart,
  Sparkles,
  TrendingUp,
  Truck,
  Undo2,
  Users,
  Wallet,
  X,
} from "lucide-react";
import Auth from "./components/Auth";
import Overview from "./components/Overview";
import Inventory from "./components/Inventory";
import Sales from "./components/Sales";
import Customers from "./components/Customers";
import AiCopilot from "./components/AiCopilot";
import Settings from "./components/Settings";
import Procurement from "./components/Procurement";
import Invoices from "./components/Invoices";
import Treasury from "./components/Treasury";
import Reports from "./components/Reports";
import Notifications from "./components/Notifications";
import Pwa from "./components/Pwa";
import Returns from "./components/Returns";
import Hr from "./components/Hr";
import Account from "./components/Account";
import { OfflineIndicator, OfflineShell, useQueue } from "./components/Offline";
import { Badge, type SectionId } from "./components/ui";
import {
  ApiError,
  api,
  canManage,
  errorMessage,
  setAccessToken,
  setSessionHandlers,
  type Organization,
  type Session,
} from "./lib/api";
import { dictionaries, loadLocale, saveLocale, type Locale } from "./lib/i18n";
import {
  clearOfflineData,
  isOnline,
  refreshCatalogueCache,
  syncQueue,
} from "./lib/offline";

type Section = SectionId;

export default function Page() {
  const [locale, setLocale] = useState<Locale>("fr");
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("overview");
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  // Round 4: session restore failed due to network (not 401) -> offline shell.
  const [offlineRestore, setOfflineRestore] = useState(false);
  const [retryingRestore, setRetryingRestore] = useState(false);
  const [customerFocus, setCustomerFocus] = useState<string | null>(null);
  const [returnOrderFocus, setReturnOrderFocus] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  const d = dictionaries[locale];

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const changeLocale = useCallback((next: Locale) => {
    setLocale(next);
    saveLocale(next);
  }, []);

  useEffect(() => {
    setLocale(loadLocale());
  }, []);
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = `${dictionaries[locale].appName} | ${dictionaries[locale].tagline}`;
  }, [locale]);

  useEffect(() => {
    setSessionHandlers({
      onSessionRefreshed: (refreshed) => setSession(refreshed),
      onUnauthorized: () => {
        if (sessionRef.current) {
          setAuthNotice(dictionaries[loadLocale()].auth.sessionExpired);
        }
        setSession(null);
        setOfflineRestore(false);
        setSection("overview");
      },
    });
  }, []);

  const restoreSession = useCallback(async () => {
    setRetryingRestore(true);
    try {
      const restored = await api.refresh();
      setSession(restored);
      setOfflineRestore(false);
    } catch (err) {
      setSession(null);
      // Distinguish "offline" from "unauthorized": a network failure must
      // not force the login screen when cached data + a sync queue exist
      // on this device. A 401 still goes straight to login.
      setOfflineRestore(err instanceof ApiError && err.isNetwork);
    } finally {
      setRestoring(false);
      setRetryingRestore(false);
    }
  }, []);

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

  // Email-verification link opened while already signed in: Auth only
  // redeems ?verifyToken= when unauthenticated, so redeem it here.
  useEffect(() => {
    if (!session) return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("verifyToken");
    // Strip BOTH emailed tokens from the URL immediately on read, so
    // they never linger in history/screenshots/referrers. A reset
    // token opened while signed in is simply discarded here (the
    // reset flow itself lives on the signed-out Auth screen, which
    // strips it the same way).
    if (!token && !params.get("resetToken")) return;
    params.delete("verifyToken");
    params.delete("resetToken");
    const qs = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (qs ? `?${qs}` : ""));
    if (!token) return;
    void fetch(`${(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api").replace(/\/+$/, "")}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then((res) => {
        const dict = dictionaries[loadLocale()];
        notify(res.ok ? dict.auth.verifyDone : dict.auth.verifyInvalid);
        if (res.ok) {
          setSession((prev) =>
            prev ? { ...prev, user: { ...prev.user, emailVerified: true } } : prev,
          );
        }
      })
      .catch(() => notify(dictionaries[loadLocale()].auth.verifyInvalid));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user.id]);

  const organizationId = session?.organization.id ?? null;
  const queue = useQueue(organizationId);

  // On sign-in / organization switch: refresh the offline catalogue cache
  // and replay anything queued offline for this organization.
  useEffect(() => {
    if (!organizationId || !isOnline()) return;
    void refreshCatalogueCache(organizationId);
    void syncQueue(organizationId).then((result) => {
      const dict = dictionaries[loadLocale()];
      if (result.failed > 0) notify(dict.offline.syncFailedSome);
      else if (result.synced > 0)
        notify(dict.offline.syncDone.replace("{synced}", String(result.synced)));
    });
  }, [organizationId, notify]);

  // Auto-sync when connectivity returns.
  useEffect(() => {
    if (!organizationId) return;
    function onOnline() {
      void refreshCatalogueCache(organizationId as string);
      void syncQueue(organizationId as string).then((result) => {
        const dict = dictionaries[loadLocale()];
        if (result.failed > 0) notify(dict.offline.syncFailedSome);
        else if (result.synced > 0)
          notify(dict.offline.syncDone.replace("{synced}", String(result.synced)));
      });
    }
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [organizationId, notify]);

  const handleAuthenticated = useCallback((next: Session) => {
    setAuthNotice(null);
    setOfflineRestore(false);
    setSession(next);
    setSection("overview");
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      setAccessToken(null);
    }
    // Shared-device hygiene: wipe the IndexedDB catalogue snapshot
    // and queued mutations so the next user cannot see/replay them.
    await clearOfflineData();
    setSession(null);
    setSection("overview");
    setMenuOpen(false);
  }, []);

  const handleSwitchOrganization = useCallback(async (organizationId: string) => {
    setSwitchError(null);
    try {
      const next = await api.switchOrganization(organizationId);
      setSession(next);
      setSection("overview");
    } catch (err) {
      setSwitchError(errorMessage(err, dictionaries[loadLocale()]));
    }
  }, []);

  const handleOrganizationRenamed = useCallback((organization: Organization) => {
    setSession((prev) =>
      prev
        ? {
            ...prev,
            organization,
            memberships: prev.memberships.map((m) =>
              m.organizationId === organization.id
                ? { ...m, organizationName: organization.name }
                : m,
            ),
          }
        : prev,
    );
  }, []);

  // Hooks must run unconditionally before any early return: declaring
  // this after the restoring/login returns changed the hook count when
  // a session appeared and crashed the authenticated shell.
  const navigate = useCallback((next: Section) => {
    setCustomerFocus(null);
    setReturnOrderFocus(null);
    setSection(next);
    setMenuOpen(false);
  }, []);

  const openCustomer = useCallback((customerId: string) => {
    setReturnOrderFocus(null);
    setCustomerFocus(customerId);
    setSection("customers");
    setMenuOpen(false);
  }, []);

  const createReturn = useCallback((orderId: string) => {
    setCustomerFocus(null);
    setReturnOrderFocus(orderId);
    setSection("returns");
    setMenuOpen(false);
  }, []);

  if (restoring) {
    return (
      <main className="auth-shell">
        <div className="state-box" role="status" aria-live="polite">
          <Loader2 className="spin" size={24} aria-hidden />
          <span>{d.auth.restoring}</span>
        </div>
      </main>
    );
  }

  if (!session && offlineRestore) {
    return (
      <>
        <OfflineShell
          d={d}
          locale={locale}
          retrying={retryingRestore}
          onRetry={() => void restoreSession()}
          onGoLogin={() => setOfflineRestore(false)}
        />
        <Pwa d={d} />
      </>
    );
  }

  if (!session) {
    return (
      <>
      <Auth
        d={d}
        locale={locale}
        onLocaleChange={changeLocale}
        onAuthenticated={handleAuthenticated}
        notice={authNotice}
      />
      <Pwa d={d} />
      </>
    );
  }

  const navItems: { id: Section; label: string; icon: typeof BarChart3 }[] = [
    { id: "overview", label: d.nav.overview, icon: BarChart3 },
    { id: "inventory", label: d.nav.inventory, icon: Boxes },
    { id: "sales", label: d.nav.sales, icon: ShoppingCart },
    { id: "customers", label: d.nav.customers, icon: Users },
    { id: "procurement", label: d.nav.procurement, icon: Truck },
    { id: "invoices", label: d.nav.invoices, icon: FileText },
    { id: "returns", label: d.nav.returns, icon: Undo2 },
    // Treasury/reports expose margin & profit figures (finance:read,
    // MEMBER+); HR exposes salaries (ADMIN/OWNER only). Hide those
    // sections instead of letting the API 403 inside them.
    ...(session.role !== "VIEWER"
      ? [
          { id: "treasury" as Section, label: d.nav.treasury, icon: Wallet },
          { id: "reports" as Section, label: d.nav.reports, icon: TrendingUp },
        ]
      : []),
    { id: "ai", label: d.nav.ai, icon: Sparkles },
    ...(canManage(session.role)
      ? [{ id: "hr" as Section, label: d.nav.hr, icon: Briefcase }]
      : []),
    { id: "account", label: d.nav.account, icon: CircleUserRound },
    { id: "settings", label: d.nav.settings, icon: SettingsIcon },
  ];

  const sectionMeta: Record<Section, { title: string; subtitle: string }> = {
    overview: { title: d.overview.title, subtitle: d.overview.subtitle },
    inventory: { title: d.inventory.title, subtitle: d.inventory.subtitle },
    sales: { title: d.sales.title, subtitle: d.sales.subtitle },
    customers: { title: d.customers.title, subtitle: d.customers.subtitle },
    procurement: { title: d.procurement.title, subtitle: d.procurement.subtitle },
    invoices: { title: d.invoices.title, subtitle: d.invoices.subtitle },
    returns: { title: d.returns.title, subtitle: d.returns.subtitle },
    treasury: { title: d.treasury.title, subtitle: d.treasury.subtitle },
    reports: { title: d.reports.title, subtitle: d.reports.subtitle },
    ai: { title: d.ai.title, subtitle: d.ai.subtitle },
    hr: { title: d.hr.title, subtitle: d.hr.subtitle },
    account: { title: d.account.title, subtitle: d.account.subtitle },
    settings: { title: d.settings.title, subtitle: d.settings.subtitle },
  };

  const sectionProps = {
    d,
    locale,
    role: session.role,
    organizationId: session.organization.id,
    notify,
    onNavigate: navigate,
    onOpenCustomer: openCustomer,
    onCreateReturn: createReturn,
  };
  const sectionKey = `${section}-${session.organization.id}-${customerFocus ?? ""}-${returnOrderFocus ?? ""}`;

  return (
    <div className="shell">
      <aside className={`sidebar${menuOpen ? " sidebar-open" : ""}`}>
        <div className="sidebar-head">
          <div className="brand">
            <span className="brand-mark" aria-hidden>
              N
            </span>
            <span className="brand-name">{d.appName}</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-small sidebar-close"
            onClick={() => setMenuOpen(false)}
            aria-label={d.nav.closeMenu}
          >
            <X size={16} aria-hidden />
          </button>
        </div>

        <div className="workspace-box">
          <span className="workspace-label">{d.auth.currentOrganization}</span>
          <span className="workspace-name">{session.organization.name}</span>
          <Badge tone="gold">{d.roles[session.role]}</Badge>
        </div>

        <nav aria-label={d.nav.mainNav} className="main-nav">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item${section === item.id ? " nav-item-active" : ""}`}
              onClick={() => navigate(item.id)}
              aria-current={section === item.id ? "page" : undefined}
            >
              <item.icon size={17} aria-hidden />
              <span>{item.label}</span>
              {item.id === "sales" && queue.length > 0 ? (
                <span
                  className="nav-badge"
                  aria-label={d.offline.pendingCount.replace(
                    "{count}",
                    String(queue.length),
                  )}
                >
                  {queue.length}
                </span>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-user">
            <span className="sidebar-user-name">{session.user.fullName}</span>
            <span className="sidebar-user-email">{session.user.email}</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-block"
            onClick={() => void handleLogout()}
          >
            <LogOut size={15} aria-hidden /> {d.auth.logout}
          </button>
        </div>
      </aside>
      {menuOpen ? (
        <button
          type="button"
          className="sidebar-scrim"
          aria-label={d.nav.closeMenu}
          onClick={() => setMenuOpen(false)}
        />
      ) : null}

      <div className="content">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-ghost btn-small menu-button"
              onClick={() => setMenuOpen(true)}
              aria-label={d.nav.menu}
            >
              <Menu size={18} aria-hidden />
            </button>
            <div>
              <h1>{sectionMeta[section].title}</h1>
              <p className="topbar-subtitle">{sectionMeta[section].subtitle}</p>
            </div>
          </div>
          <div className="topbar-actions">
            <OfflineIndicator d={d} />
            <Notifications
              d={d}
              locale={locale}
              onNavigate={navigate}
              organizationId={session.organization.id}
            />
            {session.memberships.length > 1 ? (
              <select
                className="input select-inline"
                value={session.organization.id}
                aria-label={d.auth.switchOrganization}
                onChange={(e) => void handleSwitchOrganization(e.target.value)}
              >
                {session.memberships.map((m) => (
                  <option key={m.organizationId} value={m.organizationId}>
                    {m.organizationName} — {d.roles[m.role]}
                  </option>
                ))}
              </select>
            ) : null}
            <div className="language-toggle" role="group" aria-label={d.settings.languageTitle}>
              <Globe size={15} aria-hidden />
              <button
                type="button"
                className={`btn btn-small ${locale === "fr" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => changeLocale("fr")}
                aria-pressed={locale === "fr"}
              >
                FR
              </button>
              <button
                type="button"
                className={`btn btn-small ${locale === "en" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => changeLocale("en")}
                aria-pressed={locale === "en"}
              >
                EN
              </button>
            </div>
          </div>
        </header>

        {switchError ? (
          <div className="banner banner-error" role="alert">
            {switchError}
          </div>
        ) : null}

        <main key={sectionKey}>
          {section === "overview" ? <Overview {...sectionProps} /> : null}
          {section === "inventory" ? <Inventory {...sectionProps} /> : null}
          {section === "sales" ? <Sales {...sectionProps} /> : null}
          {section === "customers" ? (
            <Customers {...sectionProps} initialCustomerId={customerFocus} />
          ) : null}
          {section === "procurement" ? <Procurement {...sectionProps} /> : null}
          {section === "invoices" ? <Invoices {...sectionProps} /> : null}
          {section === "returns" ? (
            <Returns {...sectionProps} initialOrderId={returnOrderFocus} />
          ) : null}
          {section === "treasury" ? <Treasury {...sectionProps} /> : null}
          {section === "reports" ? <Reports {...sectionProps} /> : null}
          {section === "ai" ? <AiCopilot {...sectionProps} /> : null}
          {section === "hr" ? <Hr {...sectionProps} /> : null}
          {section === "account" ? (
            <Account
              {...sectionProps}
              session={session}
              onAccountDeleted={() => {
                setAccessToken(null);
                setSession(null);
                setSection("overview");
              }}
            />
          ) : null}
          {section === "settings" ? (
            <Settings
              {...sectionProps}
              session={session}
              onLocaleChange={changeLocale}
              onLogout={() => void handleLogout()}
              onSwitchOrganization={handleSwitchOrganization}
              onOrganizationRenamed={handleOrganizationRenamed}
            />
          ) : null}
        </main>

        <footer className="app-footer">
          {d.appName} · {d.tagline}
        </footer>
      </div>

      <Pwa d={d} />
      {toast ? (
        <div className="toast" role="status" aria-live="polite">
          <CheckCircle2 size={16} aria-hidden />
          <span>{toast}</span>
        </div>
      ) : null}
    </div>
  );
}
