import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { readFileSync, mkdtempSync, rmSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { execFileSync } from "child_process"
import { tmpdir } from "os"

const root = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"))

let scratch: string

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "opencode-dir-packaging-"))
})

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

function packTarball(): string {
  const out = execFileSync("npm", ["pack", "--pack-destination", scratch, "--silent"], {
    cwd: root,
    encoding: "utf-8",
  }).trim()
  return join(scratch, out.split("\n").pop()!.trim())
}

function installTarball(tarball: string): void {
  execFileSync("tar", ["xzf", tarball, "--strip-components=1"], { cwd: scratch })
  execFileSync("npm", ["install", "--no-save", "--no-package-lock"], {
    cwd: scratch,
    stdio: "ignore",
  })
}

describe("packaging (issues #22/#23) — ships, installs and LOADS", () => {
  it("lib.protocol.ts is in the published file set", () => {
    expect(pkg.files).toContain("lib.protocol.ts")
  })

  it("tarball actually contains every runtime source file", () => {
    const tarball = packTarball()
    const listing = execFileSync("tar", ["tzf", tarball], { encoding: "utf-8" })
    for (const f of ["package/index.ts", "package/lib.ts", "package/lib.common.ts", "package/lib.protocol.ts", "package/lib.vault.ts", "package/db.ts"]) {
      expect(listing).toContain(f)
    }
    installTarball(tarball)
  }, 120_000)

  it("installed package type-checks under nodenext (opencode's resolution)", () => {
    const out = execFileSync("npx", ["tsc", "--noEmit",
      "--module", "nodenext", "--moduleResolution", "nodenext",
      "--target", "esnext", "--skipLibCheck", "index.ts"], {
      cwd: scratch, stdio: "pipe", encoding: "utf-8",
    })
    expect(out).toBe("")
  }, 60_000)

  it("installed package LOADS and registers the plugin (server + setup)", () => {
    execFileSync("npx", ["tsc", "--module", "nodenext", "--moduleResolution", "nodenext",
      "--target", "esnext", "--skipLibCheck", "--outDir", "out", "index.ts"], {
      cwd: scratch, stdio: "ignore",
    })
    const script = `import('./out/index.js').then(m=>{const d=m.default;` +
      `console.log(JSON.stringify({id:d.id, server:typeof d.server, setup:typeof d.setup}))` +
      `}).catch(e=>{console.error('LOAD_FAILED:'+e.message); process.exit(1)})`
    const out = execFileSync("node", ["-e", script], { cwd: scratch, encoding: "utf-8" })
    const shape = JSON.parse(out.trim())
    expect(shape.id).toBe("opencode-dir")
    expect(shape.server).toBe("function")
    expect(shape.setup).toBe("function")
  }, 60_000)

  it("stays lean: heavy packages are dev-only, not shipped to consumers", () => {
    const deps = Object.keys(pkg.dependencies ?? {})
    expect(deps.sort()).toEqual(["@opentui/solid", "solid-js"])
    expect(pkg.dependencies?.effect).toBeUndefined()
    expect(pkg.dependencies?.["@opencode-ai/plugin"]).toBeUndefined()
  })

  it("cold-load graph stays small (vault + db are dynamic imports)", () => {
    const src = readFileSync(join(scratch, "index.ts"), "utf-8")
    const staticImports = [...src.matchAll(/^import[^\n]*from "(\.[^"]*)"/gm)].map((m) => m[1])
    expect(staticImports).not.toContain("./lib.vault.js")
    expect(staticImports).not.toContain("./db.js")
    expect(staticImports).not.toContain("./lib.v2.js")
    expect(staticImports).not.toContain("./lib.protocol.js")
    expect(src).toMatch(/^import type \{ Plugin \} from "@opencode-ai\/plugin";$/m)
  })

  it("all 5 slash commands register from the installed package", async () => {
    const mod = await import(join(scratch, "out", "index.js"))
    const plugin = await mod.default.server({ tui: { showToast: (): { catch: () => void; } => ({ catch: (): void => {} }) } })
    const input = { command: {} as Record<string, { description: string; template: string }> }
    await plugin.config!(input)
    expect(Object.keys(input.command).sort()).toEqual(
      ["add-dir", "cd", "mv", "remove-dir", "vault"].sort(),
    )
  })
})
