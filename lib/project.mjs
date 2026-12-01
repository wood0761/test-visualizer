/** Finds the project, its settings, and its test files. */
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { ANSI, exec, jsonIn, rel } from "./util.mjs";

export const CONFIG = "test-visualizer.config.json";

/** The nearest folder at or above `from` with a package.json. */
export function findRoot(from) {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return realpathSync(dir);
    if (dir === dirname(dir)) throw new Error(`No package.json in ${resolve(from)} or any folder above it.`);
  }
}

/** The project's own TypeScript, so this package needs no dependencies. */
export function loadTypeScript(root) {
  for (const from of [join(root, "package.json"), import.meta.url]) {
    let ts;
    try {
      ts = createRequire(from)("typescript");
    } catch {
      continue;
    }
    if (typeof ts.createSourceFile === "function") return ts;
  }
  throw new Error("Test Visualizer reads your tests with TypeScript (JavaScript tests too), and couldn't find a version it can use.\nInstall it with: npm install --save-dev typescript@6");
}

/** Optional settings: { coverage: [folders], helperFolders: [names], helpers: { expectX: "{1} is shown" }, nodeArgs: [] } */
export function loadConfig(root) {
  const p = join(root, CONFIG);
  let c = {};
  if (existsSync(p)) {
    try {
      c = JSON.parse(readFileSync(p, "utf8"));
    } catch (e) {
      throw new Error(`${CONFIG} isn't valid JSON: ${e.message}`);
    }
  }
  const strings = (k, fallback) => {
    if (c[k] === undefined) return fallback;
    if (!Array.isArray(c[k]) || c[k].some((x) => typeof x !== "string")) throw new Error(`${CONFIG}: "${k}" must be a list of strings.`);
    return c[k];
  };
  const helpers = c.helpers ?? {};
  if (typeof helpers !== "object" || Array.isArray(helpers) || Object.values(helpers).some((x) => typeof x !== "string")) throw new Error(`${CONFIG}: "helpers" must map names to sentences.`);
  return { coverage: strings("coverage", []), helperFolders: strings("helperFolders", ["testing", "test-utils", "__helpers__", "helpers"]), nodeArgs: strings("nodeArgs", []), helpers };
}

/** Where a test runner the project declares is installed: its command-line script, or null. */
export function runnerBin(root, name) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const declared = pkg.dependencies?.[name] || pkg.devDependencies?.[name] || Object.values(pkg.scripts ?? {}).some((s) => new RegExp(`(^|[\\s/])${name}(\\s|$)`).test(s));
  if (!declared) return null;
  // Looked up by folder because a package's "exports" can hide its package.json.
  for (let dir = root; ; dir = dirname(dir)) {
    const home = join(dir, "node_modules", name);
    if (existsSync(join(home, "package.json"))) {
      const { bin } = JSON.parse(readFileSync(join(home, "package.json"), "utf8"));
      return join(home, typeof bin === "string" ? bin : bin[name]);
    }
    if (dir === dirname(dir)) return null;
  }
}

export const SKIP = new Set(["node_modules", "ios", "android", "dist", "build", "coverage", "vendor"]);
const CODE = /\.[cm]?[jt]sx?$/;
const LOOKS_LIKE_TEST = /[.\-_](test|spec)\.[cm]?[jt]sx?$/;
export const looksLikeTest = (path) => CODE.test(path) && !/\.d\.[cm]?ts$/.test(path) && (LOOKS_LIKE_TEST.test(path) || /(^|\/)(__tests__|tests?)\//.test(path));

function walk(root) {
  const out = [];
  const visit = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        // A nested node_modules or package is someone else's tests.
        if (!SKIP.has(e.name) && !e.name.startsWith(".")) visit(path);
      } else if (looksLikeTest(path)) out.push(path);
    }
  };
  visit("");
  return out;
}

const USES_NODE_TEST = /(from\s*|require\(\s*|import\s*)["']node:test["']/;

/**
 * Every test file and what runs it. Jest and Vitest are asked, so their own settings decide; the
 * rest are files that import node:test. Returns { files: [{ file, runner }], problems: [text] }.
 */
export async function discover(root) {
  const files = new Map();
  const problems = [];
  const found = walk(root);
  const isNode = new Set(found.filter((f) => USES_NODE_TEST.test(readFileSync(join(root, f), "utf8"))));
  let any = false;
  for (const [name, args] of [["jest", ["--listTests", "--json", "--passWithNoTests"]], ["vitest", ["list", "--filesOnly", "--json"]]]) {
    const bin = runnerBin(root, name);
    if (!bin) continue;
    any = true;
    const r = await exec([bin, ...args], root);
    const list = jsonIn(r.stdout);
    if (Array.isArray(list)) {
      for (const x of list) {
        const file = rel(root, typeof x === "string" ? x : x.file);
        if (!file.startsWith("../") && !files.has(file) && !isNode.has(file)) files.set(file, name);
      }
    } else {
      const label = name === "jest" ? "Jest" : "Vitest";
      problems.push(`${label} couldn't list its tests, so they were found by file name instead.\n${(r.stderr || r.err?.message || "").replace(ANSI, "").slice(-1200)}`);
      for (const f of found) if (!isNode.has(f) && !files.has(f) && LOOKS_LIKE_TEST.test(f)) files.set(f, name);
    }
  }
  for (const f of isNode) if (!files.has(f)) files.set(f, "node");
  // With no runner installed, still show files named like tests; they can be read but not run.
  if (!any) for (const f of found) if (!files.has(f) && LOOKS_LIKE_TEST.test(f)) files.set(f, "none");
  return { files: [...files].map(([file, runner]) => ({ file, runner })).sort((a, b) => a.file.localeCompare(b.file)), problems };
}

/** Resolves an import in a test to a file in the project, using tsconfig/jsconfig paths. Null for packages. */
export function makeResolver(ts, root) {
  let options = {};
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const p = join(root, name);
    if (!existsSync(p)) continue;
    const { config } = ts.readConfigFile(p, ts.sys.readFile);
    // No file scan: only the options are wanted.
    if (config) options = ts.parseJsonConfigFileContent(config, { ...ts.sys, readDirectory: () => [] }, root, undefined, p).options;
    break;
  }
  options = { ...options, allowJs: true, resolveJsonModule: true, moduleResolution: ts.ModuleResolutionKind.Bundler ?? ts.ModuleResolutionKind.NodeJs, module: ts.ModuleKind.ESNext };
  const cache = ts.createModuleResolutionCache(root, (x) => x, options);
  return (spec, from) => {
    const hit = ts.resolveModuleName(spec, join(root, from), options, ts.sys, cache).resolvedModule;
    if (!hit || hit.isExternalLibraryImport) return null;
    const file = rel(root, hit.resolvedFileName);
    return file.startsWith("../") || /(^|\/)node_modules\//.test(file) ? null : file;
  };
}
