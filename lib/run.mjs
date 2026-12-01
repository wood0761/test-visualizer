/** Runs the project's tests and returns results and coverage. Reports go to a temporary folder. */
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runnerBin } from "./project.mjs";
import { ANSI, exec, jsonIn, rel } from "./util.mjs";

const REPORTER = fileURLToPath(new URL("./node-reporter.mjs", import.meta.url));
const EXT = "{js,jsx,mjs,cjs,ts,tsx,mts,cts}";
// What to measure when neither this app's settings nor the project's say.
const NOT_APP = ["**/{node_modules,ios,android,dist,build,coverage,vendor,__tests__,__mocks__,test,tests,testing}/**", "**/.*/**", `**/*[.-]{test,spec}.${EXT}`, `**/*.config.${EXT}`, "**/*.d.ts"];
const measured = (folders) => (folders.length ? folders.map((d) => `${d}/**/*.${EXT}`) : [`**/*.${EXT}`]);

export async function runJest(root, { file, coverage = [] } = {}) {
  const bin = runnerBin(root, "jest");
  return withReport("Jest", root, !file, async (tmp, out) => {
    const args = [bin, "--json", `--outputFile=${out}`, "--testLocationInResults"];
    if (file) args.push("--coverage=false", "--runTestsByPath", join(root, file));
    else {
      args.push("--coverage", `--coverageDirectory=${tmp}`, "--coverageReporters=json");
      const own = coverage.length ? null : jsonIn((await exec([bin, "--showConfig"], root)).stdout);
      if (!own?.globalConfig?.collectCoverageFrom?.length) {
        for (const g of measured(coverage)) args.push(`--collectCoverageFrom=${g}`);
        if (!coverage.length) for (const g of NOT_APP) args.push(`--collectCoverageFrom=!${g}`);
      }
    }
    return exec(args, root);
  });
}

export async function runVitest(root, { file, coverage = [] } = {}) {
  const bin = runnerBin(root, "vitest");
  // Coverage needs a separate package; without it the tests still run.
  const canCover = !file && hasPackage(root, ["@vitest/coverage-v8", "@vitest/coverage-istanbul"]);
  return withReport("Vitest", root, canCover, (tmp, out) => {
    const args = [bin, "run", "--reporter=json", `--outputFile=${out}`, "--includeTaskLocation"];
    if (file) args.push("--coverage.enabled=false", file);
    else if (canCover) {
      args.push("--coverage.enabled", `--coverage.reportsDirectory=${join(tmp, "coverage")}`, "--coverage.reporter=json", "--coverage.reportOnFailure");
      for (const g of coverage.length ? measured(coverage) : []) args.push(`--coverage.include=${g}`);
    } else args.push("--coverage.enabled=false");
    return exec(args, root);
  }, "coverage/");
}

function hasPackage(root, names) {
  return names.some((n) => {
    try {
      readFileSync(join(root, "node_modules", n, "package.json"));
      return true;
    } catch {
      return false;
    }
  });
}

/** Jest and Vitest write the same report shape. */
async function withReport(label, root, wantCoverage, go, sub = "") {
  const tmp = mkdtempSync(join(tmpdir(), "test-visualizer-"));
  try {
    const out = join(tmp, "results.json");
    const r = await go(tmp, out);
    let json;
    try {
      json = JSON.parse(readFileSync(out, "utf8"));
    } catch {
      throw new Error(`${label} didn't finish: ${(r.stderr || r.err?.message || "").replace(ANSI, "").slice(-2000)}`);
    }
    const real = realpathSync(root);
    const files = {};
    for (const f of json.testResults) {
      files[rel(real, f.name)] = {
        error: f.assertionResults.length ? "" : (f.message ?? "").replace(ANSI, ""),
        tests: f.assertionResults.map((a) => ({
          path: a.ancestorTitles.filter(Boolean), title: a.title, line: a.location?.line, status: a.status, duration: a.duration,
          message: (a.failureMessages ?? []).join("\n").replace(ANSI, ""),
        })),
      };
    }
    let coverage = null;
    if (wantCoverage) {
      try {
        coverage = summarize(JSON.parse(readFileSync(join(tmp, `${sub}coverage-final.json`), "utf8")), real);
      } catch {
        // coverage is left out if it wasn't written
      }
    }
    return { files, coverage };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Coverage calls arrow functions anonymous. If one is assigned to a variable, this finds its name in the source. */
function assignedName(lines, at) {
  if (!lines || !at) return "";
  const before = [...lines.slice(Math.max(0, at.line - 6), at.line - 1), (lines[at.line - 1] ?? "").slice(0, at.column)].join("\n");
  return before.match(/\b(?:const|let|var)\s+([\w$]+)\s*(?::(?:=>|[^=;])*)?=\s*$/)?.[1] ?? "";
}

export function summarize(map, root) {
  return Object.values(map)
    .map((c) => {
      let lines;
      try {
        lines = readFileSync(c.path, "utf8").split("\n");
      } catch {
        // names can't be looked up
      }
      const s = Object.keys(c.statementMap);
      return {
        file: rel(root, c.path),
        total: s.length,
        hit: s.filter((k) => c.s[k] > 0).length,
        fns: Object.entries(c.fnMap)
          .map(([k, f]) => ({ name: f.name.startsWith("(anonymous") ? assignedName(lines, f.decl?.start) : f.name, line: (f.decl ?? f.loc).start.line, hits: c.f[k] }))
          // What's left without a name is an inline callback.
          .filter((f) => f.name && f.name !== "(empty-report)"),
      };
    })
    .sort((a, b) => a.file.localeCompare(b.file));
}

export async function runNode(root, list, nodeArgs = []) {
  const files = {};
  for (const f of list) {
    const r = await exec([...nodeArgs, "--test", `--test-reporter=${REPORTER}`, "--test-reporter-destination=stdout", join(root, f)], root);
    const tests = [];
    for (const l of r.stdout.split("\n")) {
      try {
        const t = JSON.parse(l);
        // A file that crashes is reported as one failed test named after the file.
        if (t.file && t.name !== join(root, f) && t.name !== f) tests.push({ path: t.path ?? [], title: t.name, line: t.line, status: t.status, duration: t.duration, message: (t.message ?? "").replace(ANSI, "") });
        else if (t.status === "failed" && !tests.length) files[f] = { error: (t.message || "This file crashed").replace(ANSI, ""), tests };
      } catch {
        // not a result line
      }
    }
    if (tests.length || !files[f]) files[f] = { error: tests.length ? "" : (r.stderr || "No results").replace(ANSI, ""), tests };
  }
  return { files };
}
