#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import ts from "typescript"

const RULE =
  "Annotate every named function and method with an explicit return type."

const trackedTypeScriptSources = execFileSync(
  "git",
  ["ls-files", "--", "*.ts", "*.tsx"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((path) => path && !path.startsWith("dist/"))

let total = 0
for (const path of trackedTypeScriptSources) {
  const text = readFileSync(path, "utf8")
  const sf = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const missing = []
  const inspect = (node, fn, name) => {
    if (fn && !fn.type) {
      const line = sf.getLineAndCharacterOfPosition(fn.getStart(sf)).line + 1
      missing.push({ line, name: name || "<anonymous>" })
    }
  }

  const walk = (node) => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node)
    ) {
      inspect(node, node, node.name?.getText(sf))
    } else if (
      ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertyAssignment(node)
    ) {
      const init = node.initializer
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
        inspect(node, init, node.name.getText(sf))
      }
    }
    ts.forEachChild(node, walk)
  }
  walk(sf)

  for (const { line, name } of missing.sort((a, b) => a.line - b.line)) {
    console.log(`${path}:${line}: ${name}`)
    total++
  }
}

if (total > 0) {
  console.error(`\n${total} function(s) missing explicit return types. ${RULE}`)
  process.exit(1)
}
console.log(`return-types: clean. ${RULE}`)
