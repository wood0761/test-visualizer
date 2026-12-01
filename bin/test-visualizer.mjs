#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { findRoot } from "../lib/project.mjs";
import { openProject } from "../lib/tests.mjs";

const HELP = `Shows every test in this project: what it tests, what it expects, and what isn't covered.

  test-visualizer [folder]     open the page (the nearest package.json at or above the folder)
    --port <n>                 use this port (default: 4319, or the next free one)
    --json                     print the tests as JSON and exit, without running them
    --help, --version

Tests run only when you click Run.`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" } },
  });
  if (values.help) console.log(HELP);
  else if (values.version) console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  else {
    if (positionals.length > 1) throw new Error("Give one folder at most.");
    const port = values.port === undefined ? null : Number(values.port);
    if (port !== null && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error("--port must be a number from 1 to 65535.");
    const project = openProject(findRoot(positionals[0] ?? process.cwd()));
    if (values.json) {
      await project.refresh();
      for (const p of project.problems) console.error(p);
      const files = project.files.map(({ file, runner, error, tests }) => ({
        file, runner, ...(error ? { error } : {}),
        tests: tests.map(({ title, path, line, skip, todo, uses, warnings }) => ({ title, path, line, skip, todo, uses, warnings })),
      }));
      // Not process.exit: it can cut off a long print to a pipe.
      console.log(JSON.stringify({ project: project.name, files }, null, 2));
    } else {
      const { startServer } = await import("../lib/server.mjs");
      await startServer(project, { port });
    }
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
