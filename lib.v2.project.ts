import { createHash } from "crypto"
import { execFileSync } from "child_process"
import { existsSync, readFileSync, realpathSync } from "fs"
import { dirname, join, resolve } from "path"

export interface V2ProjectResolution {
  id: string
  worktree: string
  vcs: string | null
  cacheDir: string | null
}

export interface V2ProjectDb {
  query(sql: string): {
    get(...args: unknown[]): unknown
  }
  run(sql: string, args?: unknown[]): { changes: number }
}

function sha1(value: string): string {
  return createHash("sha1").update(value).digest("hex")
}

export function canonical(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

export function v2DirectoryProjectId(dir: string): string {
  return sha1(`directory:${canonical(dir)}`)
}

const CASE_INSENSITIVE_REMOTE_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "dev.azure.com",
  "ssh.dev.azure.com",
  "vs-ssh.visualstudio.com",
])

function parseGitRemote(remote: string): { host: string; path: string } | undefined {
  const value = remote.trim()
  if (!value) return undefined

  let parsed: URL | undefined
  try {
    parsed = new URL(value)
  } catch {}

  if (parsed) {
    if (parsed.protocol === "file:") return undefined
    return { host: parsed.hostname, path: parsed.pathname }
  }

  const match = /^([^@/:]+@)?([^/:]+):(.+)$/.exec(value)
  if (!match) return undefined
  return { host: match[2]!, path: match[3]! }
}

function normalizeGitRemotePath(path: string, caseInsensitiveHost: boolean): string {
  const stripGitSuffix = caseInsensitiveHost ? /\.git\/?$/i : /\.git\/?$/
  return path.replace(/^\/+/, "").replace(stripGitSuffix, "").replace(/\/+$/, "")
}

export function v2NormalizeGitRemote(remote: string): string | undefined {
  const parsedRemote = parseGitRemote(remote)
  if (!parsedRemote) return undefined

  const lowerHost = parsedRemote.host.toLowerCase()
  const caseInsensitive = CASE_INSENSITIVE_REMOTE_HOSTS.has(lowerHost)
  const normalizedPath = normalizeGitRemotePath(parsedRemote.path, caseInsensitive)
  if (!lowerHost || !normalizedPath) return undefined
  return `${lowerHost}/${caseInsensitive ? normalizedPath.toLowerCase() : normalizedPath}`
}

function containsControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function readCachedProjectId(directory: string): string | undefined {
  try {
    const value = readFileSync(join(directory, "opencode"), "utf-8").trim()
    if (value && !containsControlCharacters(value)) return value
  } catch {}
  return undefined
}

function run(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): string | undefined {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      env,
    })
  } catch {
    return undefined
  }
}

function firstSortedNonEmptyLine(output: string | undefined): string | undefined {
  return output
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort()[0]
}

function resolveGitProjectId(
  normalizedRemote: string | undefined,
  cachedProjectId: string | undefined,
  rootCommit: string | undefined,
  worktree: string,
): string {
  return normalizedRemote
    ? sha1(`git-remote:${normalizedRemote}`)
    : cachedProjectId ?? rootCommit ?? v2DirectoryProjectId(worktree)
}

function resolveGitProject(root: string): V2ProjectResolution {
  const commonOut = run("git", ["rev-parse", "--git-common-dir"], root)?.trim()
  const gitDirOut = run("git", ["rev-parse", "--git-dir"], root)?.trim()
  const topOut = run("git", ["rev-parse", "--show-toplevel"], root)?.trim()

  const commonDir = resolve(root, commonOut || ".git")
  const gitDir = resolve(root, gitDirOut || commonOut || ".git")
  const top = resolve(root, topOut || ".")

  let worktree = top
  if (gitDir !== commonDir) {
    const listed = run("git", ["worktree", "list", "--porcelain"], top) ?? ""
    const main = listed.split(/\r?\n/).find((line) => line.startsWith("worktree "))
    if (main) worktree = resolve(main.slice("worktree ".length).trim())
  }

  const cachedProjectId = readCachedProjectId(commonDir)
  const remote = run("git", ["remote", "get-url", "origin"], top)?.trim()
  const normalizedRemote = remote ? v2NormalizeGitRemote(remote) : undefined
  const rootCommit = firstSortedNonEmptyLine(run("git", ["rev-list", "--max-parents=0", "HEAD"], top))
  const id = resolveGitProjectId(normalizedRemote, cachedProjectId, rootCommit, worktree)

  return { id, worktree, vcs: "git", cacheDir: commonDir }
}

function resolveHgProject(root: string, hgDir: string): V2ProjectResolution {
  const cachedProjectId = readCachedProjectId(hgDir)
  const output = run(
    "hg",
    ["log", "-r", "roots(all())", "-T", "{node}\n"],
    root,
    { ...process.env, HGPLAIN: "1" },
  )
  const rootNode = firstSortedNonEmptyLine(output)

  const id = cachedProjectId ?? rootNode ?? v2DirectoryProjectId(root)
  return { id, worktree: resolve(root), vcs: "hg", cacheDir: resolve(hgDir) }
}

export function resolveV2Project(dir: string): V2ProjectResolution {
  const target = canonical(dir)
  let current = target
  for (;;) {
    const gitMarker = join(current, ".git")
    if (existsSync(gitMarker)) return resolveGitProject(current)
    const hgMarker = join(current, ".hg")
    if (existsSync(hgMarker)) return resolveHgProject(current, hgMarker)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return {
    id: v2DirectoryProjectId(target),
    worktree: target,
    vcs: null,
    cacheDir: null,
  }
}

const INSERT_PROJECT_OR_BACKFILL_VCS_SQL = `INSERT INTO project (id, worktree, vcs, time_created, time_updated, time_active, sandboxes)
     VALUES (?, ?, ?, ?, ?, ?, '[]')
     ON CONFLICT(id) DO UPDATE SET vcs = excluded.vcs
     WHERE excluded.vcs IS NOT NULL AND (vcs IS NULL OR vcs = '')`

export function ensureV2Project(db: V2ProjectDb, dir: string): V2ProjectResolution {
  const project = resolveV2Project(dir)
  const existing = db.query("SELECT id FROM project WHERE id = ?").get(project.id)
  if (existing) return project

  const now = Date.now()
  db.run(INSERT_PROJECT_OR_BACKFILL_VCS_SQL, [project.id, project.worktree, project.vcs, now, now, now])
  return project
}
