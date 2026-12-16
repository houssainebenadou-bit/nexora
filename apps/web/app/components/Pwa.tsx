"use client";

import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import type { Dict } from "../lib/i18n";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "nexora-pwa-install-dismissed";

/**
 * Registers the service worker (production only) and shows a dismissible
 * install prompt when the browser offers one. The service worker never
 * caches API responses — see public/sw.js.
 */
export default function Pwa({ d }: { d: Dict }) {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Registration failure (e.g. insecure origin) must not break the app.
      });
    }
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    } catch {
      setDismissed(false);
    }
    function onBeforeInstall(e: Event) {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    }
    function onInstalled() {
      setInstallEvent(null);
    }
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!installEvent || dismissed) return null;

  async function install() {
    if (!installEvent) return;
    await installEvent.prompt();
    const choice = await installEvent.userChoice.catch(() => null);
    if (choice?.outcome === "accepted") setInstallEvent(null);
  }

  function dismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // storage unavailable: dismissal lasts for this session only
    }
  }

  return (
    <div className="pwa-prompt" role="dialog" aria-label={d.pwa.installTitle}>
      <span className="brand-mark" aria-hidden>
        N
      </span>
      <div className="mini-main">
        <span className="mini-title">{d.pwa.installTitle}</span>
        <span className="mini-sub">{d.pwa.installHint}</span>
      </div>
      <button type="button" className="btn btn-primary btn-small" onClick={() => void install()}>
        <Download size={14} aria-hidden /> {d.pwa.install}
      </button>
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={dismiss}
        aria-label={d.pwa.dismiss}
      >
        <X size={14} aria-hidden /> {d.pwa.dismiss}
      </button>
    </div>
  );
}
