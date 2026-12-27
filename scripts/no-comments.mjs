#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ts from "typescript";

const RULE =
  "Reflect what's commented into code naming, structure and control flow instead.";
const DIRECTIVE =
  /^@(?:jsxImportSource\s+\S+|jsx|ts-nocheck|ts-check|ts-ignore|ts-expect-error)$/;

function isCompilerDirective(raw) {
  const directiveBody = raw.startsWith("//")
    ? raw.slice(2).trim()
    : raw
        .replace(/^\/\*+/, "")
        .replace(/\*+\/$/, "")
        .replace(/^\s*\*?/gm, "")
        .trim();
  return DIRECTIVE.test(directiveBody);
}

function parseCommentTrivia(text, scriptKind) {
  const file = ts.createSourceFile(
    "",
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const seen = new Set();
  const found = [];

  const collect = (pos, end) => {
    if (seen.has(pos)) return;
    seen.add(pos);
    const raw = text.slice(pos, end);
    if (isCompilerDirective(raw)) return;
    const line = file.getLineAndCharacterOfPosition(pos).line + 1;
    found.push({ line, text: raw.replace(/\s+/g, " ").slice(0, 100) });
  };

  const walk = (node) => {
    ts.forEachLeadingCommentRange(text, node.getFullStart(), collect);
    ts.forEachTrailingCommentRange(text, node.getEnd(), collect);
    ts.forEachChild(node, walk);
  };

  walk(file);
  ts.forEachLeadingCommentRange(text, text.length, collect);
  return found.sort((a, b) => a.line - b.line);
}

const trackedTypeScriptSources = execFileSync(
  "git",
  ["ls-files", "--", "*.ts", "*.tsx"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((path) => path && !path.startsWith("dist/"));

let total = 0;
for (const path of trackedTypeScriptSources) {
  const text = readFileSync(path, "utf8");
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  for (const { line, text: snippet } of parseCommentTrivia(text, kind)) {
    console.log(`${path}:${line}: ${snippet}`);
    total++;
  }
}

if (total > 0) {
  console.error(`\n${total} comment(s) found. ${RULE}`);
  process.exit(1);
}
console.log(`no-comments: clean. ${RULE}`);
