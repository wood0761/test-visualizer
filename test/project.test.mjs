import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { discover, findRoot, loadConfig } from "../lib/project.mjs";
import { openProject } from "../lib/tests.mjs";
import { runNode } from "../lib/run.mjs";
import { startServer } from "../lib/server.mjs";

const HERE = fileURLToPath(new URL("..", import.meta.url));
const BIN = join(HERE, "bin/test-visualizer.mjs");

/** A project in a temporary folder, with this package's TypeScript unless told otherwise. */
function fixture(files, { typescript = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tv-fixture-")));
  for (const [path, text] of Object.entries({ "package.json": "{}", ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === "string" ? text : JSON.stringify(text));
  }
  mkdirSync(join(root, "node_modules"), { recursive: true });
  if (typescript) symlinkSync(join(HERE, "node_modules/typescript"), join(root, "node_modules/typescript"));
  return root;
}
const NODE = `import { test, describe } from "node:test"; import assert from "node:assert/strict"; import { add } from "#x/add"; import { helper } from "../testing/h.mjs";
describe("math", () => { test("adds", () => { helper(); assert.equal(add(1, 2), 3); }); test("fails", () => { assert.equal(add(1, 2), 4); }); test("later", { todo: true }); test("not now", { skip: true }, () => {}); });
test("adds", () => { assert.ok(add(0, 1)); });`;
const nodeProject = {
  "package.json": { type: "module", imports: { "#x/*": "./src/*.mjs" } },
  "tsconfig.json": { compilerOptions: { paths: { "#x/*": ["./src/*"] } } },
  "src/add.mjs": "export const add = (a, b) => a + b;",
  "src/deep.mjs": "export const deep = 1;",
  "testing/h.mjs": `import { deep } from "../src/deep.mjs"; export const helper = () => deep;`,
  "test/math.test.mjs": NODE,
  "test/fixtures.mjs": "export const notATest = 1;",
  "node_modules/dep/x.test.mjs": NODE,
  ".claude/worktree/y.test.mjs": NODE,
};
/** A stand-in for a runner: an installed package whose command prints what we say. */
const fakeRunner = (name, script) => ({ [`node_modules/${name}/package.json`]: { name, bin: { [name]: "cli.cjs" } }, [`node_modules/${name}/cli.cjs`]: script });

test("the project is the nearest folder with a package.json", () => {
  const root = fixture({ "a/b/c.txt": "" });
  assert.equal(findRoot(join(root, "a/b")), root);
});

test("node:test files are found by their import, not in node_modules or dot folders", async () => {
  const { files } = await discover(fixture(nodeProject));
  assert.deepEqual(files, [{ file: "test/math.test.mjs", runner: "node" }]);
});

test("the runner's own list decides; node:test files stay with node", async () => {
  const root = fixture({
    ...fakeRunner("jest", `console.log("noise"); console.log(JSON.stringify([__dirname.replace("/node_modules/jest", "") + "/a/odd-name.js"]))`),
    "package.json": { devDependencies: { jest: "1" } },
    "a/odd-name.js": "test('x', () => {})", "a/ignored.test.js": "test('x', () => {})", "a/n.test.mjs": NODE,
  });
  assert.deepEqual((await discover(root)).files, [{ file: "a/n.test.mjs", runner: "node" }, { file: "a/odd-name.js", runner: "jest" }]);
});

test("a runner that can't list its tests says why, and files are found by name", async () => {
  const root = fixture({ ...fakeRunner("jest", `console.error("bad config"); process.exit(1)`), "package.json": { scripts: { test: "jest --ci" } }, "a.test.js": "" });
  const { files, problems } = await discover(root);
  assert.deepEqual(files, [{ file: "a.test.js", runner: "jest" }]);
  assert.match(problems[0], /Jest couldn't list[^]*bad config/);
});

test("a runner that's installed but not the project's own is left alone", async () => {
  const root = fixture({ ...fakeRunner("jest", "process.exit(1)"), "a.test.js": "" });
  assert.deepEqual(await discover(root), { files: [{ file: "a.test.js", runner: "none" }], problems: [] });
});

test("tests show the app files they use through path aliases and helpers", async () => {
  const p = openProject(fixture(nodeProject));
  await p.refresh();
  const uses = p.files[0].tests[0].uses;
  assert.deepEqual(uses.map((u) => [u.file, u.helper, u.via]).sort(), [["src/add.mjs", false, undefined], ["src/deep.mjs", false, "testing/h.mjs"], ["testing/h.mjs", true, undefined]]);
});

test("bad settings are reported, not ignored", () => {
  assert.throws(() => loadConfig(fixture({ "test-visualizer.config.json": "{" })), /isn't valid JSON/);
  assert.throws(() => loadConfig(fixture({ "test-visualizer.config.json": { coverage: "lib" } })), /"coverage" must be a list/);
});

test("node:test results carry their suites, and a crash is an error for its file", async () => {
  const root = fixture({ ...nodeProject, "test/crash.test.mjs": `import "node:test"; throw new Error("boom");` });
  const { files } = await runNode(root, ["test/math.test.mjs", "test/crash.test.mjs"]);
  assert.deepEqual(files["test/math.test.mjs"].tests.map((t) => [t.path.join(), t.title, t.status]), [["math", "adds", "passed"], ["math", "fails", "failed"], ["math", "later", "todo"], ["math", "not now", "skipped"], ["", "adds", "passed"]]);
  assert.equal(files["test/crash.test.mjs"].tests.length, 0);
  assert.notEqual(files["test/crash.test.mjs"].error, "");
});

test("the command: --json, and a clear message without TypeScript or a project", () => {
  const out = JSON.parse(execFileSync(process.execPath, [BIN, fixture(nodeProject), "--json"]).toString());
  assert.equal(out.files[0].tests.length, 5);
  // Run from a copy, so this package's own TypeScript isn't found.
  const copy = realpathSync(mkdtempSync(join(tmpdir(), "tv-copy-")));
  for (const d of ["bin", "lib", "public"]) execFileSync("cp", ["-R", join(HERE, d), copy]);
  writeFileSync(join(copy, "package.json"), `{"type":"module"}`);
  const r = spawnSync(process.execPath, [join(copy, "bin/test-visualizer.mjs"), fixture(nodeProject, { typescript: false }), "--json"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /npm install --save-dev typescript/);
  assert.equal(spawnSync(process.execPath, [BIN, "/", "--json"]).status, 1);
});

test("the page: nothing runs or is written until asked; runs, marks and new files work", async (t) => {
  const root = fixture(nodeProject);
  const { close, port } = await startServer(openProject(root), { log: () => {} });
  t.after(close);
  const base = `http://localhost:${port}`;
  const state = async () => (await fetch(`${base}/api/state`)).json();
  const post = (path, body, origin = base) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
  const until = async (ok) => {
    for (let i = 0; i < 100; i++) {
      const s = await state();
      if (ok(s)) return s;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail("timed out");
  };
  let s = await state();
  assert.equal(s.ranAt, null);
  assert.deepEqual(s.files[0].tests.map((x) => x.status), ["unknown", "unknown", "todo", "skipped", "unknown"]);
  assert.ok(!existsSync(join(root, ".test-visualizer")) && !existsSync(join(root, "node_modules/.cache")));

  assert.equal((await post("/api/run", {}, "http://evil.example")).status, 403);
  await post("/api/run", {});
  s = await until((x) => x.ranAt && !x.running);
  assert.deepEqual(s.files[0].tests.map((x) => x.status), ["passed", "failed", "todo", "skipped", "passed"]);
  assert.ok(existsSync(join(root, "node_modules/.cache/test-visualizer/last-run.json")));

  await post("/api/review", { id: s.files[0].tests[0].id, status: "good" });
  assert.equal(Object.keys(JSON.parse(readFileSync(join(root, ".test-visualizer/reviews.json"), "utf8"))).length, 1);

  // A second project gets the next port, and shares nothing.
  const other = await startServer(openProject(fixture(nodeProject)), { log: () => {} });
  t.after(other.close);
  await assert.rejects(startServer(openProject(root), { port, log: () => {} }), /in use/);
  assert.notEqual(other.port, port);
  assert.equal((await (await fetch(`http://localhost:${other.port}/api/state`)).json()).files[0].tests[0].review, null);

  writeFileSync(join(root, "src/new.test.mjs"), `import { test } from "node:test"; test("new", () => {});`);
  s = await until((x) => x.files.length === 2);
  assert.equal(s.files[0].file, "src/new.test.mjs");
});
