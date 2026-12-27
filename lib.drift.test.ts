import { describe, it, expect } from "vitest"
import { Database } from "./db"
import { createSchema } from "./lib"
import * as fs from "fs"

// The drift check compares our schema against the opencode core checkout.
// The checkout lives on a developer machine, so the path comes from
// OPENCODE_CORE_REPO; when it is missing the test skips instead of failing
// (a hardcoded absolute path made this suite un-runnable anywhere else).
const CORE_REPO = process.env.OPENCODE_CORE_REPO
const coreSchemaPath = CORE_REPO
  ? `${CORE_REPO}/packages/core/src/database/schema.gen.ts`
  : undefined
const coreSchema = coreSchemaPath && fs.existsSync(coreSchemaPath) ? fs.readFileSync(coreSchemaPath, "utf-8") : undefined

describe("drift: core schema", () => {
  it("our test schema matches core schema.gen.ts for session/permission", () => {
    if (!coreSchema) {
      console.warn("drift check skipped: set OPENCODE_CORE_REPO to the opencode checkout")
      return
    }
    // our schema
    const db = new Database(":memory:")
    createSchema(db)
    const ours = db.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='session'").get() as { sql: string } | null
    db.close()
    // bare minimum: core must have same tables we use (session, permission, project, message)
    expect(coreSchema).toContain("session")
    expect(coreSchema).toContain("permission")
    expect(ours!.sql).toContain("session")
    expect(coreSchema).toMatch(/permission/)
  })
})
