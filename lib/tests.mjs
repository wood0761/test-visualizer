/** The project's tests, read from its code. */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { importsOf, parseTests } from "./parse.mjs";
import { discover, loadConfig, loadTypeScript, makeResolver } from "./project.mjs";

export function openProject(root) {
  const ts = loadTypeScript(root);
  const config = loadConfig(root);
  const resolveImport = makeResolver(ts, root);
  const isHelper = (file) => file.split("/").slice(0, -1).some((d) => config.helperFolders.includes(d));
  let listed = [];

  /** Test helpers stand between a test and the app code; follow them one step. */
  function throughHelpers(uses) {
    const out = uses.map((u) => ({ ...u, helper: isHelper(u.file) }));
    for (const u of out.filter((x) => x.helper))
      for (const i of importsOf(ts, u.file, readFileSync(join(root, u.file), "utf8"), resolveImport))
        if (!out.some((x) => x.file === i.file)) out.push({ ...i, via: u.file, helper: isHelper(i.file) });
    return out;
  }

  const project = {
    root, config, name: basename(root), files: [], problems: [],
    /** Reads the test files again. */
    parse() {
      project.files = listed.map(({ file, runner }) => {
        try {
          const parsed = parseTests(ts, file, readFileSync(join(root, file), "utf8"), { resolveImport, helpers: config.helpers });
          parsed.tests.forEach((t) => (t.uses = throughHelpers(t.uses)));
          return { ...parsed, runner };
        } catch (e) {
          return { file, runner, intro: "", mocks: [], tests: [], error: String(e.message ?? e) };
        }
      });
    },
    /** Asks the runners which files are tests, then reads them. */
    async refresh() {
      const d = await discover(root);
      listed = d.files;
      project.problems = d.problems;
      project.parse();
    },
  };
  return project;
}
