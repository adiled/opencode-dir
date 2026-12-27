import { Database } from "./db.js";
import { reportError } from "./lib.js";

export type DriftReport = { ok: boolean; missing: string[] };

export interface CommandProtocol {
  name: string;
  required: { table: string; columns: string[] }[];
  driftCheck(db: Database): DriftReport;
  execute(db: Database, args: unknown[]): unknown;
}

function check(
  db: Database,
  required: { table: string; columns: string[] }[],
): DriftReport {
  const missing: string[] = [];
  for (const { table, columns } of required) {
    const row = db
      .query(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`)
      .get(table) as { name: string } | null;
    if (!row) {
      missing.push(`table:${table}`);
      continue;
    }
    const cols = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
    const names = new Set(cols.map((c) => c.name));
    for (const col of columns)
      if (!names.has(col)) missing.push(`${table}.${col}`);
  }
  return { ok: missing.length === 0, missing };
}

export const CdProtocol: CommandProtocol = {
  name: "cd",
  required: [
    {
      table: "session",
      columns: ["id", "directory", "project_id", "permission", "time_updated"],
    },
    { table: "project", columns: ["id", "worktree"] },
    { table: "message", columns: ["id", "session_id", "data"] },
  ],
  driftCheck(db): DriftReport {
    return check(db, this.required);
  },
  execute(): null {
    return null;
  },
};

export const AddDirProtocol: CommandProtocol = {
  name: "add-dir",
  required: [
    { table: "session", columns: ["id", "permission"] },
    {
      table: "permission",
      columns: ["id", "project_id", "action", "resource"],
    },
  ],
  driftCheck(db): DriftReport {
    return check(db, this.required);
  },
  execute(): null {
    return null;
  },
};

export const commands: Record<
  string,
  { description: string; template: string }
> = {
  cd: {
    description: "Change session working directory",
    template: "Working directory changed to $ARGUMENTS.",
  },
  mv: {
    description: "Move session and rewrite paths",
    template: "Session moved to $ARGUMENTS.",
  },
  "add-dir": {
    description: "Grant tool access to an additional directory",
    template: "Added working directory: $ARGUMENTS.",
  },
  "remove-dir": {
    description: "Revoke tool access to an additional directory",
    template: "Removed working directory: $ARGUMENTS.",
  },
  vault: {
    description:
      "Encrypted vault: init|open|close <dir> encrypts at rest, decrypts per session",
    template: "User interacted with vault ($ARGUMENTS). No action needed",
  },
};

export const registry: Record<string, CommandProtocol> = {
  cd: CdProtocol,
  mv: CdProtocol,
  "add-dir": AddDirProtocol,
  "remove-dir": AddDirProtocol,
  vault: AddDirProtocol,
};

export async function runWithDriftCheck(
  db: Database,
  proto: CommandProtocol,
   toast: (msg: string) => Promise<void>,
   fn: () => unknown,
): Promise<unknown> {
  const report = proto.driftCheck(db);
  if (!report.ok) {
    await reportError(
      new Error(`drift ${proto.name}: missing ${report.missing.join(",")}`),
    );
    await toast(
      "Heads up — syncing with new opencode version, things will be alright soon.",
    );
  }
  return fn();
}
