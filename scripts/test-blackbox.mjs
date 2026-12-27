// Opt-in meat test runner: `npm run test:blackbox -- --v1|--v2`.
// blackbox.test.ts requires an explicit runtime flag; this sets
// BLACKBOX_RUNTIME (which flips the vitest exclude) and forwards the flag.
const flag = process.argv.find((a) => a === "--v1" || a === "--v2") ?? "--v2"
const runtime = flag.slice(2)
const { spawnSync } = await import("child_process")
const r = spawnSync(
  "npx",
  ["vitest", "run", "blackbox.test.ts", "--", flag],
  { stdio: "inherit", env: { ...process.env, BLACKBOX_RUNTIME: runtime } },
)
process.exit(r.status ?? 1)
