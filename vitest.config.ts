import { defineConfig } from "vitest/config"

// blackbox.test.ts is a meat test: it launches a real opencode server and
// needs an explicit runtime flag (--v1/--v2). It stays out of the default
// run so `npm test` (and CI) exercise only the portable suites; run it via
// `npm run test:blackbox -- --v2` (the BLACKBOX flag flips this exclude off).
export default defineConfig({
  test: {
    exclude: process.env.BLACKBOX_RUNTIME
      ? ["node_modules/**", "dist/**"]
      : ["node_modules/**", "dist/**", "blackbox.test.ts"],
  },
})
