"use client";

import { useEffect, useState } from "react";
import { loadLocale, type Locale } from "./lib/i18n";

const COPY: Record<Locale, { title: string; body: string; retry: string }> = {
  fr: {
    title: "Une erreur est survenue",
    body: "L'interface a rencontré un problème inattendu. Vos données sont en sécurité ; rechargez la page pour continuer.",
    retry: "Recharger la page",
  },
  en: {
    title: "Something went wrong",
    body: "The interface hit an unexpected problem. Your data is safe; reload the page to continue.",
    retry: "Reload the page",
  },
};

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [locale, setLocale] = useState<Locale>("fr");

  useEffect(() => {
    setLocale(loadLocale());
    // Keep the failure visible in the console for debugging; the UI
    // itself stays friendly instead of showing the raw exception.
    console.error(error);
  }, [error]);

  const copy = COPY[locale];
  return (
    <main className="auth-shell">
      <div className="state-box" role="alert">
        <h1>{copy.title}</h1>
        <p>{copy.body}</p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            reset();
            window.location.reload();
          }}
        >
          {copy.retry}
        </button>
      </div>
    </main>
  );
}
