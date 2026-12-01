import { execFile } from "node:child_process";
import { relative, sep } from "node:path";

export const ANSI = /\u001b\[[0-9;]*m/g;
/** A path relative to the project, with forward slashes everywhere. */
export const rel = (root, file) => relative(root, file).split(sep).join("/");

export const exec = (args, cwd) =>
  new Promise((done) => {
    // CI=1 stops Jest and Vitest writing new snapshots. NODE_TEST_CONTEXT would change node:test's output.
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    execFile(process.execPath, args, { cwd, maxBuffer: 1 << 28, timeout: 300_000, env: { ...env, CI: "1" } }, (err, stdout, stderr) => done({ err, stdout, stderr }));
  });

/** The first JSON value in some output that may have other lines around it. */
export function jsonIn(text) {
  for (const candidate of [text, ...text.split("\n").reverse()]) {
    try {
      const v = JSON.parse(candidate);
      if (v && typeof v === "object") return v;
    } catch {
      // not this one
    }
  }
  return null;
}
