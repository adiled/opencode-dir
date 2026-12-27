import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    exclude: process.env.BLACKBOX_RUNTIME
      ? ["node_modules/**", "dist/**"]
      : ["node_modules/**", "dist/**", "blackbox.test.ts"],
  },
})
