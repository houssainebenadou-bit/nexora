import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LOCALE_STORAGE_KEY,
  dictionaries,
  en,
  fr,
  loadLocale,
  saveLocale,
} from "../app/lib/i18n";

function leafPaths(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") return [prefix];
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, child]) => leafPaths(child, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [`${prefix}!<${typeof value}>`];
}

function stubStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dictionaries", () => {
  it("fr and en expose exactly the same keys", () => {
    expect(leafPaths(en).sort()).toEqual(leafPaths(fr).sort());
  });

  it("every leaf is a non-empty string in both locales", () => {
    for (const dict of [fr, en]) {
      const leaves: string[] = [];
      const walk = (value: unknown) => {
        if (typeof value === "string") leaves.push(value);
        else if (value && typeof value === "object")
          Object.values(value).forEach(walk);
      };
      walk(dict);
      expect(leaves.length).toBeGreaterThan(500);
      expect(leaves.every((leaf) => leaf.trim().length > 0)).toBe(true);
    }
  });

  it("dictionaries map points at the fr/en objects", () => {
    expect(dictionaries.fr).toBe(fr);
    expect(dictionaries.en).toBe(en);
  });
});

describe("locale persistence", () => {
  it("defaults to fr without a window (SSR)", () => {
    expect(loadLocale()).toBe("fr");
  });

  it("reads a saved en locale", () => {
    stubStorage({ [LOCALE_STORAGE_KEY]: "en" });
    expect(loadLocale()).toBe("en");
  });

  it("falls back to fr for missing or unknown values", () => {
    stubStorage();
    expect(loadLocale()).toBe("fr");
    stubStorage({ [LOCALE_STORAGE_KEY]: "darija" });
    expect(loadLocale()).toBe("fr");
  });

  it("saveLocale writes under the storage key and round-trips", () => {
    const store = stubStorage();
    saveLocale("en");
    expect(store.get(LOCALE_STORAGE_KEY)).toBe("en");
    expect(loadLocale()).toBe("en");
    saveLocale("fr");
    expect(loadLocale()).toBe("fr");
  });

  it("storage failures never throw (private mode)", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
      },
    });
    expect(loadLocale()).toBe("fr");
    expect(() => saveLocale("en")).not.toThrow();
  });
});
