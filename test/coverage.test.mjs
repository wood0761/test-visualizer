import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { summarize } from "../lib/run.mjs";

test("arrow functions assigned to a variable are named, and inline callbacks are left out", () => {
  const dir = mkdtempSync(join(tmpdir(), "tv-coverage-"));
  try {
    const path = join(dir, "a.ts");
    const source = [
      "export const plain = () => 1;",
      "const typed: (n: number) => number =",
      "  async (n) => n;",
      "const list = [1].map((n) => n);",
      "function named() {}",
    ];
    writeFileSync(path, source.join("\n"));
    const fn = (name, line, text) => {
      const start = { line, column: source[line - 1].indexOf(text) };
      return { name, decl: { start, end: start }, loc: { start, end: start } };
    };
    const map = { [path]: { path, statementMap: {}, s: {}, f: { 0: 0, 1: 2, 2: 1, 3: 0 }, fnMap: {
      0: fn("(anonymous_0)", 1, "() =>"),
      1: fn("(anonymous_1)", 3, "async"),
      2: fn("(anonymous_2)", 4, "(n) =>"),
      3: fn("named", 5, "named"),
    } } };
    assert.deepEqual(summarize(map, dir)[0].fns, [
      { name: "plain", line: 1, hits: 0 },
      { name: "typed", line: 3, hits: 2 },
      { name: "named", line: 5, hits: 0 },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
