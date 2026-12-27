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

/** Canonical absolute path (symlinks resolved), like opencode's FS.resolve. */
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

/** Hosts for which opencode treats repository paths as case-insensitive. */
const CASE_INSENSITIVE_HOSTS = new Set([
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "dev.azure.com",
  "ssh.dev.azure.com",
  "vs-ssh.visualstudio.com",
])

/**
 * Mirrors opencode's Project remote normalization:
 * `https://github.com/a/b.git` and `git@github.com:a/b.git` both become
 * `github.com/a/b`. Paths are lowercased for case-insensitive hosts.
 */
export function v2NormalizeGitRemote(remote: string): string | undefined {
  const value = remote.trim()
  if (!value) return undefined

  let host = ""
  let path = ""
  let parsed: URL | undefined
  try {
    parsed = new URL(value)
  } catch {}

  if (parsed) {
    if (parsed.protocol === "file:") return undefined
    host = parsed.hostname
    path = parsed.pathname
  } else {
    const match = /^([^@/:]+@)?([^/:]+):(.+)$/.exec(value)
    if (!match) return undefined
    host = match[2]!
    path = match[3]!
  }

  const lowerHost = host.toLowerCase()
  const caseInsensitive = CASE_INSENSITIVE_HOSTS.has(lowerHost)
  const stripGit = caseInsensitive ? /\.git\/?$/i : /\.git\/?$/
  const normalizedPath = path.replace(/^\/+/, "").replace(stripGit, "").replace(/\/+$/, "")
  if (!lowerHost || !normalizedPath) return undefined
  return `${lowerHost}/${caseInsensitive ? normalizedPath.toLowerCase() : normalizedPath}`
}

function readCache(directory: string): string | undefined {
  try {
    const value = readFileSync(join(directory, "opencode"), "utf-8").trim()
    // Mirrors opencode's cache validation: reject control characters.
    // eslint-disable-next-line no-control-regex
    if (value && !/[\u0000-\u001f\u007f]/.test(value)) return value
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

  const cached = readCache(commonDir)
  const remote = run("git", ["remote", "get-url", "origin"], top)?.trim()
  const normalizedRemote = remote ? v2NormalizeGitRemote(remote) : undefined
  const rootCommits = run("git", ["rev-list", "--max-parents=0", "HEAD"], top)
  const rootCommit = rootCommits
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort()[0]

  // Precedence mirrors opencode's Project.resolve: origin remote first, then
  // the `<common-git-dir>/opencode` cache file (content used verbatim), then
  // the first root commit, then a hash of the canonical worktree directory.
  const id =
    (normalizedRemote ? sha1(`git-remote:${normalizedRemote}`) : undefined) ??
    cached ??
    rootCommit ??
    v2DirectoryProjectId(worktree)

  return { id, worktree, vcs: "git", cacheDir: commonDir }
}

function resolveHgProject(root: string, hgDir: string): V2ProjectResolution {
  const cached = readCache(hgDir)
  const output = run(
    "hg",
    ["log", "-r", "roots(all())", "-T", "{node}\n"],
    root,
    { ...process.env, HGPLAIN: "1" },
  )
  const rootNode = output
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort()[0]

  const id = cached ?? rootNode ?? v2DirectoryProjectId(root)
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

/**
 * Resolves and registers the project the same way opencode V2 does.
 * Returns the project plus the git/hg cache directory to update, if any.
 */
export function ensureV2Project(db: V2ProjectDb, dir: string): V2ProjectResolution {
  const project = resolveV2Project(dir)
  const existing = db.query("SELECT id FROM project WHERE id = ?").get(project.id)
  if (existing) return project

  const now = Date.now()
  // Mirrors opencode's project upsert: never touch an existing row's
  // worktree; only backfill a missing vcs label (e.g. a project that was
  // first created as a plain directory before any commit existed).
  db.run(
    `INSERT INTO project (id, worktree, vcs, time_created, time_updated, time_active, sandboxes)
     VALUES (?, ?, ?, ?, ?, ?, '[]')
     ON CONFLICT(id) DO UPDATE SET vcs = excluded.vcs
     WHERE excluded.vcs IS NOT NULL AND (vcs IS NULL OR vcs = '')`,
    [project.id, project.worktree, project.vcs, now, now, now],
  )
  return project
}
