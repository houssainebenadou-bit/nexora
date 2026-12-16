import { defineConfig } from "vitest/config";

/**
 * Frontend unit tests (tests/): pure/isolatable logic only — the API
 * client (fetch mocked), i18n dictionaries/locale persistence and the
 * offline queue/sync (IndexedDB faked in-memory). No DOM needed.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
