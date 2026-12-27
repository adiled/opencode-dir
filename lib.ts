import { Database } from "./db.js"
import { resolve, join, isAbsolute, relative } from "path"
import { existsSync, realpathSync, readFileSync, writeFileSync, rmSync, statSync, type Stats } from "fs"
import { execSync } from "child_process"
import { homedir } from "os"
import {
  UserError,
  toError,
  reportError,
  reportUnexpected,
  getVersion,
  getOpencodeVersion,
  refreshOpencodeVersion,
  resetOpencodeVersionCache,
  meetsMinVersion,
  MIN_OPENCODE_VERSION,
} from "./lib.common.js"

export { UserError, toError, getVersion, getOpencodeVersion, refreshOpencodeVersion, resetOpencodeVersionCache, MIN_OPENCODE_VERSION, meetsMinVersion, reportError }

let pluginLoaderInitialized = false
export function initPluginGuard() { pluginLoaderInitialized = true }
function assertPluginLoaderInitialized() {
  if (!pluginLoaderInitialized && typeof process !== "undefined" && !process.env.OPENCODE_DIR_TEST) {
    throw new Error(
      "opencode-dir functions must be called from within the opencode plugin system. " +
      "Direct imports from test harnesses or standalone scripts are not supported.",
    )
  }
}

const OWNER_ONLY_FILE_MODE = 0o600

export interface Override {
  oldDir: string
  newDir: string
}

export function loadOverrides(path: string): Map<string, Override> {
  try {
    const entries = JSON.parse(readFileSync(path, "utf-8")) as [string, Override][]
    return new Map(entries)
  } catch {
    return new Map()
  }
}

export function persistOverrides(path: string, map: Map<string, Override>) {
  writeFileSync(path, JSON.stringify([...map.entries()]), { mode: OWNER_ONLY_FILE_MODE })
}

export interface UpdateResult {
  updated: boolean
  from?: string
  to?: string
  error?: string
}

const OPENCODE_PLUGIN_CACHE_PATH_SEGMENTS = ["opencode", "packages", "opencode-dir@latest"] as const

function invalidateArboristPluginCache() {
  const cacheBase = resolve(
    process.env.XDG_CACHE_HOME || resolve(homedir(), ".cache"),
    ...OPENCODE_PLUGIN_CACHE_PATH_SEGMENTS,
  )
  try { rmSync(resolve(cacheBase, "node_modules"), { recursive: true, force: true }) } catch {}
  try { rmSync(resolve(cacheBase, "package-lock.json"), { force: true }) } catch {}
}

const UPDATE_CHECK_TIMEOUT_MS = 5000

export async function checkForUpdate(): Promise<UpdateResult> {
  const currentVersion = getVersion()
  if (currentVersion === "unknown") return { updated: false }

  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT_MS)

    const res = await fetch("https://registry.npmjs.org/opencode-dir/latest", {
      signal: controller.signal,
    })
    clearTimeout(timeout)

    if (!res.ok) return { updated: false }

    const data = (await res.json()) as { version?: string }
    const latestVersion = data.version
    if (!latestVersion) return { updated: false }

    const newerVersionAvailable = !meetsMinVersion(currentVersion, latestVersion)
    if (!newerVersionAvailable) return { updated: false }

    invalidateArboristPluginCache()

    return { updated: true, from: currentVersion, to: latestVersion }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    const isExpectedOfflineAbort = msg.includes("abort")
    if (!isExpectedOfflineAbort) {
      void reportError(new Error(`Update check failed: ${msg}`))
    }
    return { updated: false, error: msg }
  }
}


function cachePathInGitDir(gitDir: string): string {
  return join(gitDir, "opencode")
}

function writeCachedProjectId(gitDir: string, projectId: string) {
  try {
    writeFileSync(cachePathInGitDir(gitDir), projectId)
  } catch {}
}

function readCachedProjectId(gitDir: string): string | null {
  try {
    const cacheFile = cachePathInGitDir(gitDir)
    if (existsSync(cacheFile)) {
      const cached = readFileSync(cacheFile, "utf-8").trim()
      if (cached) return cached
    }
  } catch {}
  return null
}

function resolveAndCacheInitialCommit(dir: string, gitDir: string): string | null {
  try {
    const output = execSync("git rev-list --max-parents=0 --all", {
      cwd: dir,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "ignore"],
    })
    const commits = output.split("\n").filter(Boolean).map((x) => x.trim()).sort()
    const id = commits[0] ?? null
    if (id) writeCachedProjectId(gitDir, id)
    return id
  } catch {
    return null
  }
}

export function getInitialCommit(dir: string): string | null {
  const gitDir = join(dir, ".git")
  if (!existsSync(gitDir)) return null
  return readCachedProjectId(gitDir) ?? resolveAndCacheInitialCommit(dir, gitDir)
}

const STABLE_OPENCODE_CHANNELS = new Set(["latest", "beta", "prod"])

function resolveDbOverride(dbOverride: string | undefined, dataDir: string): string | undefined {
  if (!dbOverride) return undefined
  if (dbOverride === ":memory:") return dbOverride
  if (isAbsolute(dbOverride)) return dbOverride
  return resolve(dataDir, dbOverride)
}

function databaseFileNameForChannel(channel: string): string {
  if (STABLE_OPENCODE_CHANNELS.has(channel) || process.env.OPENCODE_DISABLE_CHANNEL_DB) {
    return "opencode.db"
  }
  const safe = channel.replace(/[^a-zA-Z0-9._-]/g, "-")
  return `opencode-${safe}.db`
}

export function getDbPath(): string {
  const homeDir = process.env.HOME || process.env.USERPROFILE || homedir()
  const dataDir = resolve(
    process.env.XDG_DATA_HOME || resolve(homeDir, ".local", "share"),
    "opencode",
  )

  return resolveDbOverride(process.env.OPENCODE_DB, dataDir)
    ?? resolve(dataDir, databaseFileNameForChannel(process.env.OPENCODE_CHANNEL ?? "latest"))
}

function assertValidDb(db: Database, fn: string): void {
  if (!db || typeof db.query !== "function" || typeof db.run !== "function") {
    throw new Error(
      `opencode-dir: invalid database instance passed to ${fn}. ` +
      "The plugin must be called from within the opencode plugin system.",
    )
  }
}

export function hasSchema(db: Database): boolean {
  assertValidDb(db, "hasSchema")
  const row = db
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='session'")
    .get() as { name: string } | null | undefined
  return !!row
}



export function createSchema(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project (
      id TEXT PRIMARY KEY,
      worktree TEXT NOT NULL,
      vcs TEXT,
      name TEXT,
      icon_url TEXT,
      icon_color TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      time_initialized INTEGER,
      sandboxes TEXT NOT NULL DEFAULT '[]',
      commands TEXT
    );
    CREATE TABLE IF NOT EXISTS session (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      workspace_id TEXT,
      parent_id TEXT,
      slug TEXT NOT NULL,
      directory TEXT NOT NULL,
      title TEXT NOT NULL,
      version TEXT NOT NULL,
      share_url TEXT,
      summary_additions INTEGER,
      summary_deletions INTEGER,
      summary_files INTEGER,
      summary_diffs TEXT,
      revert TEXT,
      permission TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      time_compacting INTEGER,
      time_archived INTEGER
    );
    CREATE TABLE IF NOT EXISTS message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      data TEXT NOT NULL
    );
  `)
}

export function gitRoot(dir: string): string {
  try {
    const out = execSync("git rev-parse --show-toplevel", {
      cwd: dir,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "ignore"],
    })
    const root = out.trim()
    return root ? realpathSync(root) : dir
  } catch {
    return dir
  }
}

function canonicalProjectWorktree(projectId: string, worktree: string): string {
  return projectId === "global" ? "/" : gitRoot(worktree)
}

export function ensureProject(db: Database, projectId: string, worktree: string) {
  if (db.query("SELECT id FROM project WHERE id = ?").get(projectId)) return
  const real = canonicalProjectWorktree(projectId, worktree)

  const now = Date.now()
  db.run(
    `INSERT INTO project (id, worktree, time_created, time_updated, sandboxes)
     VALUES (?, ?, ?, ?, '[]')`,
    [projectId, real, now, now],
  )
}

function hasPermissionTable(db: Database): boolean {
  try {
    const row = db.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='permission'`).get() as { name: string } | null
    return !!row
  } catch { return false }
}

function hasPathColumn(db: Database): boolean {
  try {
    const cols = db.query(`PRAGMA table_info(session)`).all() as { name: string }[]
    return cols.some((c) => c.name === "path")
  } catch { return false }
}

type SessionPermissionRule = { permission: string; pattern: string; action?: string }

function externalDirectoryPattern(dir: string): string {
  return dir + "/*"
}

function hasExternalDirectoryAllowRule(rules: unknown[], pattern: string): boolean {
  return rules.some(
    (r) =>
      (r as SessionPermissionRule).permission === "external_directory" &&
      (r as SessionPermissionRule).pattern === pattern,
  )
}

function withExternalDirectoryAllowRule(rules: unknown[], pattern: string): string {
  if (!hasExternalDirectoryAllowRule(rules, pattern)) {
    rules.push({ permission: "external_directory", pattern, action: "allow" })
  }
  return JSON.stringify(rules)
}

function computeSessionPathWithinWorktree(
  projectWorktree: string | undefined,
  targetDir: string,
): string | null {
  if (!projectWorktree) return null
  const rel = relative(projectWorktree, targetDir).replaceAll("\\", "/")
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null
  return rel
}

function findSavedExternalDirectoryPermission(
  db: Database,
  projectId: string,
  pattern: string,
): { id: string } | null {
  return db
    .query(
      `SELECT id FROM permission WHERE project_id = ? AND action = 'external_directory' AND resource = ?`,
    )
    .get(projectId, pattern) as { id: string } | null
}

function insertSavedExternalDirectoryPermission(db: Database, projectId: string, pattern: string) {
  const id = `per_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`
  const now = Date.now()
  db.run(
    `INSERT INTO permission (id, project_id, action, resource, time_created, time_updated) VALUES (?, ?, 'external_directory', ?, ?, ?)`,
    [id, projectId, pattern, now, now],
  )
}

export function updateSession(
  db: Database,
  sessionId: string,
  newDir: string,
  newProjectId: string,
): number {
  const pattern = externalDirectoryPattern(newDir)
  const permission = withExternalDirectoryAllowRule(getSessionPermissions(db, sessionId), pattern)
  const hasPermTable = hasPermissionTable(db)
  const hasPathCol = hasPathColumn(db)
  const projectRow = db
    .query("SELECT worktree FROM project WHERE id = ?")
    .get(newProjectId) as { worktree?: string } | null
  const subpath = computeSessionPathWithinWorktree(projectRow?.worktree, newDir)
  let changes = 0
  const tx = db.transaction(() => {
    changes = db.run(
      hasPathCol
        ? `UPDATE session SET directory = ?, project_id = ?, path = ?, permission = ?, time_updated = ? WHERE id = ?`
        : `UPDATE session SET directory = ?, project_id = ?, permission = ?, time_updated = ? WHERE id = ?`,
      hasPathCol
        ? [newDir, newProjectId, subpath, permission, Date.now(), sessionId]
        : [newDir, newProjectId, permission, Date.now(), sessionId],
    ).changes
    if (changes > 0 && hasPermTable && !findSavedExternalDirectoryPermission(db, newProjectId, pattern)) {
      insertSavedExternalDirectoryPermission(db, newProjectId, pattern)
    }
  })
  tx()
  return changes
}

export function isGenerating(db: Database, sessionId: string): boolean {
  const rows = db
    .query("SELECT data FROM message WHERE session_id = ?")
    .all(sessionId) as { data: string }[]

  for (const row of rows) {
    try {
      const data = JSON.parse(row.data)
      if (data.role === "assistant" && data.time?.created !== undefined && data.time?.completed === undefined) {
        return true
      }
    } catch {
      continue
    }
  }
  return false
}

export async function waitForSettled(
  db: Database,
  sessionId: string,
  cancel: () => Promise<unknown>,
  timeoutMs = 20000,
): Promise<boolean> {
  if (!isGenerating(db, sessionId)) return true
  void cancel().catch(() => {})
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 200))
    if (!isGenerating(db, sessionId)) return true
  }
  return false
}


export function rewriteMessages(
  db: Database,
  sessionId: string,
  oldDir: string,
  newDir: string,
): { total: number; rewritten: number; skipped: number } {
  const messages = db
    .query("SELECT id, data FROM message WHERE session_id = ?")
    .all(sessionId) as { id: string; data: string }[]

  let rewritten = 0
  let skipped = 0
  const update = db.prepare("UPDATE message SET data = ? WHERE id = ?")
  const tx = db.transaction(() => {
    for (const msg of messages) {
      const data = JSON.parse(msg.data)
      if (data.role === "assistant" && data.time?.created !== undefined && data.time?.completed === undefined) {
        skipped++
        continue
      }
      let changed = false

      if (data.path) {
        if (data.path.cwd === oldDir) {
          data.path.cwd = newDir
          changed = true
        }
        if (data.path.root === oldDir) {
          data.path.root = newDir
          changed = true
        }
      }

      if (changed) {
        update.run(JSON.stringify(data), msg.id)
        rewritten++
      }
    }
  })
  tx()

  return { total: messages.length, rewritten, skipped }
}

function stripTextBeforeLastWindowsDriveRoot(value: string): string {
  for (let i = value.length - 3; i >= 0; i--) {
    if (/[A-Za-z]/.test(value[i]!) && value[i + 1] === ":" && (value[i + 2] === "\\" || value[i + 2] === "/")) {
      return value.slice(i)
    }
  }
  return value
}

export function resolveTargetDir(targetPath: string): string {
  const home = process.env.HOME || process.env.USERPROFILE || homedir()
  const unquoted = targetPath.trim().replace(/^["']|["']$/g, "").replace(/["']/g, "")
  const expandedHome = unquoted.replace(/^~/, home)
  const cleaned = stripTextBeforeLastWindowsDriveRoot(expandedHome)
  const isWinAbs = /^[A-Za-z]:[\\/]/.test(cleaned)
  const dir = isWinAbs ? cleaned.replace(/\//g, "\\") : resolve(cleaned)

  let st: Stats | null = null
  try {
    st = statSync(dir)
  } catch {}
  if (!st) {
    throw new UserError(`Directory does not exist: ${dir}`)
  }
  if (!st.isDirectory()) {
    throw new UserError(`Not a directory: ${dir}`)
  }
  return dir
}

export function resolveTarget(targetPath: string): { dir: string; projectId: string } {
  const dir = resolveTargetDir(targetPath)
  const projectId = getInitialCommit(dir) ?? "global"
  return { dir, projectId }
}

export function getSessionInfo(
  db: Database,
  sessionId: string,
): { directory: string; projectId: string } | null {
  const row = db
    .query("SELECT directory, project_id FROM session WHERE id = ?")
    .get(sessionId) as { directory: string; project_id: string } | null
  if (!row) return null
  return { directory: row.directory, projectId: row.project_id }
}

export function getCurrentDirectory(db: Database, sessionId: string): string | null {
  const rows = db
    .query("SELECT data FROM message WHERE session_id = ? ORDER BY rowid ASC LIMIT 10")
    .all(sessionId) as { data: string }[]

  for (const row of rows) {
    try {
      const data = JSON.parse(row.data)
      if (data.path?.cwd) return data.path.cwd
    } catch {
      continue
    }
  }

  return null
}

export function getSessionPermissions(db: Database, sessionId: string): unknown[] {
  const row = db
    .query("SELECT permission FROM session WHERE id = ?")
    .get(sessionId) as { permission: string | null } | null
  if (!row || !row.permission) return []
  try {
    return JSON.parse(row.permission)
  } catch {
    return []
  }
}

export function removeDirPermission(db: Database, sessionId: string, dir: string): number {
  const pattern = externalDirectoryPattern(dir)
  const info = getSessionInfo(db, sessionId)
  const hasPermTable = hasPermissionTable(db)
  let legacyRemoved = 0
  let savedRemoved = 0
  const tx = db.transaction(() => {
    const existing = getSessionPermissions(db, sessionId)
    const filtered = existing.filter(
      (r) =>
        !((r as SessionPermissionRule).permission === "external_directory" &&
          (r as SessionPermissionRule).pattern === pattern),
    )
    legacyRemoved = existing.length - filtered.length
    if (legacyRemoved > 0) {
      db.run(`UPDATE session SET permission = ?, time_updated = ? WHERE id = ?`, [
        JSON.stringify(filtered),
        Date.now(),
        sessionId,
      ])
    }
    if (info && hasPermTable) {
      const res = db.run(
        `DELETE FROM permission WHERE project_id = ? AND action = 'external_directory' AND resource = ?`,
        [info.projectId, pattern],
      )
      savedRemoved = res.changes
    }
  })
  tx()
  const totalRemoved = Math.max(legacyRemoved, savedRemoved)
  return totalRemoved > 0 ? totalRemoved : 0
}

function isWithinSessionProject(
  sessionDirectory: string,
  projectWorktree: string | undefined,
  dir: string,
): boolean {
  return dir === sessionDirectory || dir === projectWorktree
}

function repairMirroredExternalDirectoryPermission(
  db: Database,
  sessionId: string,
  projectId: string,
  pattern: string,
  existing: unknown[],
  hasLegacyRule: boolean,
  hasSavedRule: boolean,
  hasPermTable: boolean,
) {
  const tx = db.transaction(() => {
    if (!hasLegacyRule) {
      existing.push({ permission: "external_directory", pattern, action: "allow" })
      db.run(`UPDATE session SET permission = ?, time_updated = ? WHERE id = ?`, [
        JSON.stringify(existing),
        Date.now(),
        sessionId,
      ])
    }
    if (!hasSavedRule && hasPermTable) {
      insertSavedExternalDirectoryPermission(db, projectId, pattern)
    }
  })
  tx()
}

export function appendDirPermission(db: Database, sessionId: string, dir: string): number {
  const pattern = externalDirectoryPattern(dir)
  const info = getSessionInfo(db, sessionId)
  if (!info) return 0
  const own = db
    .query("SELECT worktree FROM project WHERE id = ?")
    .get(info.projectId) as { worktree?: string } | null
  if (isWithinSessionProject(info.directory, own?.worktree, dir)) return -1
  const hasPermTable = hasPermissionTable(db)
  const existing = getSessionPermissions(db, sessionId)
  const alreadyLegacy = hasExternalDirectoryAllowRule(existing, pattern)
  let alreadySaved = false
  if (hasPermTable) {
    try {
      alreadySaved = !!findSavedExternalDirectoryPermission(db, info.projectId, pattern)
    } catch {}
  }
  if (alreadyLegacy && alreadySaved) return -1
  if (alreadyLegacy || alreadySaved) {
    repairMirroredExternalDirectoryPermission(
      db, sessionId, info.projectId, pattern, existing, alreadyLegacy, alreadySaved, hasPermTable,
    )
    return -1
  }

  let changes = 0
  const tx = db.transaction(() => {
    existing.push({ permission: "external_directory", pattern, action: "allow" })
    changes = db.run(`UPDATE session SET permission = ?, time_updated = ? WHERE id = ?`, [
      JSON.stringify(existing),
      Date.now(),
      sessionId,
    ]).changes
    if (changes > 0 && hasPermTable) {
      insertSavedExternalDirectoryPermission(db, info.projectId, pattern)
    }
  })
  tx()
  return changes === 0 ? 0 : changes
}

export interface ExecResult {
  result: string
  status?: "ok" | "info" | "error"
  oldDir?: string
  newDir?: string
}

function buildMoveResultLines(
  db: Database,
  sessionId: string,
  currentDir: string,
  newDir: string,
  projectId: string,
  rewriteMessageHistory: boolean,
): string[] {
  if (!rewriteMessageHistory) {
    return [`Session directory changed: ${currentDir} -> ${newDir}`, `Project: ${projectId}`]
  }
  const { total, rewritten, skipped } = rewriteMessages(db, sessionId, currentDir, newDir)
  const skippedNote = skipped > 0 ? `, ${skipped} skipped (in-flight turn)` : ""
  return [
    `Session moved: ${currentDir} -> ${newDir}`,
    `Project: ${projectId}`,
    `Messages: ${rewritten}/${total} rewritten${skippedNote}`,
  ]
}

export function execMove(
  sessionId: string,
  targetPath: string,
  rewrite: boolean,
  db?: Database,
): ExecResult {
  assertPluginLoaderInitialized()
  const owned = !db
  try {
    const { dir, projectId } = resolveTarget(targetPath)
    if (!db) {
      db = new Database(getDbPath())
    }

    if (!hasSchema(db)) {
      const msg =
        "opencode database does not contain expected tables. " +
        "The plugin may be opening a stale or wrong database file " +
        `(${getDbPath()}). Ensure opencode has been started at least once.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    const session = getSessionInfo(db, sessionId)
    if (!session) {
      const msg = `session ${sessionId} not found in database.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    const currentDir = getCurrentDirectory(db, sessionId) ?? session.directory
    if (dir === currentDir) {
      return { result: `Already in ${dir} - no change needed.`, status: "info" }
    }

    if (isGenerating(db, sessionId)) {
      const msg =
        "Session is currently generating a response - refusing to move it mid-turn.\n" +
        "Abort the running turn (Esc) or wait for it to complete, then run the command again."
      return { result: msg, status: "error" }
    }

    ensureProject(db, projectId, dir)
    const changes = updateSession(db, sessionId, dir, projectId)
    if (changes === 0) {
      const msg = `session ${sessionId} not found after update.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    writeCachedProjectId(join(dir, ".git"), projectId)

    const lines = buildMoveResultLines(db, sessionId, currentDir, dir, projectId, rewrite)
    lines.push("", `Tools will now operate in ${dir} for this session.`)

    return { oldDir: currentDir, newDir: dir, result: lines.join("\n") }
  } catch (e) {
    const err = toError(e)
    reportUnexpected(toError(err))
    return {
      result: err instanceof UserError ? err.message : "opencode-dir database operation failed - the plugin may need updating.",
      status: "error",
    }
  } finally {
    if (owned && db) db.close()
  }
}

export function execRemoveDir(
  sessionId: string,
  targetPath: string,
  db?: Database,
): ExecResult {
  assertPluginLoaderInitialized()
  let dir: string
  try {
    dir = resolveTarget(targetPath).dir
  } catch (e: unknown) {
    const err = toError(e)
    reportUnexpected(toError(err))
    return { result: err.message, status: "error" }
  }

  const owned = !db
  try {
    if (!db) {
      db = new Database(getDbPath())
    }

    if (!hasSchema(db)) {
      const msg =
        "opencode database does not contain expected tables. " +
        "The plugin may be opening a stale or wrong database file " +
        `(${getDbPath()}). Ensure opencode has been started at least once.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    const session = getSessionInfo(db, sessionId)
    if (!session) {
      const msg = `session ${sessionId} not found in database.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    const rowsRemoved = removeDirPermission(db, sessionId, dir)
    if (rowsRemoved === 0) {
      return { result: `Directory ${dir} is not currently granted in this session.`, status: "info" }
    }

    return {
      result: [
        `Removed directory: ${dir}`,
        `Tools can no longer access files under ${dir} for this session.`,
      ].join("\n"),
    }
  } catch (e) {
    const err = toError(e)
    reportUnexpected(toError(err))
    return {
      result: err instanceof UserError ? err.message : "opencode-dir database operation failed - the plugin may need updating.",
      status: "error",
    }
  } finally {
    if (owned && db) db.close()
  }
}

export function execAddDir(
  sessionId: string,
  targetPath: string,
  db?: Database,
): ExecResult {
  assertPluginLoaderInitialized()
  let dir: string
  try {
    dir = resolveTarget(targetPath).dir
  } catch (e: unknown) {
    const err = toError(e)
    reportUnexpected(toError(err))
    return { result: err.message, status: "error" }
  }

  const owned = !db
  try {
    if (!db) {
      db = new Database(getDbPath())
    }

    if (!hasSchema(db)) {
      const msg =
        "opencode database does not contain expected tables. " +
        "The plugin may be opening a stale or wrong database file " +
        `(${getDbPath()}). Ensure opencode has been started at least once.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    const session = getSessionInfo(db, sessionId)
    if (!session) {
      const msg = `session ${sessionId} not found in database.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    const status = appendDirPermission(db, sessionId, dir)
    if (status === -1) {
      return { result: `Directory ${dir} is already accessible in this session.`, status: "info" }
    }
    if (status === 0) {
      const msg = `session ${sessionId} not found in database.`
      void reportError(new Error(msg))
      return { result: msg, status: "error" }
    }

    return {
      result: [
        `Added directory: ${dir}`,
        `Tools can now access files under ${dir} for this session.`,
      ].join("\n"),
    }
  } catch (e) {
    const err = toError(e)
    reportUnexpected(toError(err))
    return {
      result: err instanceof UserError ? err.message : "opencode-dir database operation failed - the plugin may need updating.",
      status: "error",
    }
  } finally {
    if (owned && db) db.close()
  }
}

