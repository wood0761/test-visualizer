/**
 * Reads a test file's syntax tree and describes each test: what it's called, what it expects, the setup it
 * relies on, and which app files it uses. Nothing is guessed: every line comes from the test's own code.
 */
import { createHash } from "node:crypto";

// matcher → [reads as, reads as after .not]
const VERBS = {
  toBe: ["is", "is not"],
  toEqual: ["equals", "does not equal"],
  toStrictEqual: ["equals exactly", "does not equal exactly"],
  toMatchObject: ["includes these fields", "does not include these fields"],
  toBeNull: ["is null", "is not null"],
  toBeUndefined: ["is undefined", "is not undefined"],
  toBeDefined: ["is defined", "is not defined"],
  toBeTruthy: ["is truthy", "is not truthy"],
  toBeFalsy: ["is falsy", "is not falsy"],
  toContain: ["contains", "does not contain"],
  toContainEqual: ["contains", "does not contain"],
  toHaveLength: ["has length", "does not have length"],
  toHaveProperty: ["has the property", "does not have the property"],
  toMatch: ["matches", "does not match"],
  toBeCloseTo: ["is close to", "is not close to"],
  toBeGreaterThan: ["is greater than", "is not greater than"],
  toBeGreaterThanOrEqual: ["is at least", "is not at least"],
  toBeLessThan: ["is less than", "is not less than"],
  toBeLessThanOrEqual: ["is at most", "is not at most"],
  toThrow: ["throws", "does not throw"],
  toBeInstanceOf: ["is an instance of", "is not an instance of"],
  toHaveBeenCalled: ["was called", "was not called"],
  toHaveBeenCalledTimes: ["was called this many times", "was not called this many times"],
  toHaveBeenCalledWith: ["was called with", "was not called with"],
};
const ASSERT = {
  equal: "is", strictEqual: "is", deepEqual: "equals", deepStrictEqual: "equals",
  notEqual: "is not", notStrictEqual: "is not", notDeepEqual: "does not equal",
  match: "matches", doesNotMatch: "does not match", throws: "throws", rejects: "rejects with", ok: "is truthy",
};
/** "{1} is in the top {2}" with a helper's arguments filled in; {0} is the first. */
const fill = (sentence, args) => sentence.replace(/\{(\d+)\}/g, (_, i) => args[i] ?? "");

const clean = (s) => s.replace(/\s+/g, " ").trim();
const dedent = (s) => {
  const lines = s.split("\n");
  const pad = Math.min(...lines.slice(1).filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return Number.isFinite(pad) ? [lines[0], ...lines.slice(1).map((l) => l.slice(pad))].join("\n") : s;
};
const commentText = (s) => clean(s.replace(/^\/\*+|\*+\/$/g, "").replace(/^\s*(\*|\/\/+) ?/gm, " ").replace(/[─═]{2,}/g, " "));

const sourceFile = (ts, file, text) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JSX : ts.ScriptKind.TS);

/** The project files a file imports: [{ file, names }]. */
export function importsOf(ts, file, text, resolveImport) {
  const out = new Map();
  for (const s of sourceFile(ts, file, text).statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause || s.importClause.isTypeOnly) continue;
    const named = s.importClause.namedBindings;
    const names = named && ts.isNamedImports(named) ? named.elements.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text) : ["*"];
    const target = names.length ? resolveImport(s.moduleSpecifier.text, file) : null;
    if (target) out.set(target, [...(out.get(target) ?? []), ...names]);
  }
  return [...out].map(([f, names]) => ({ file: f, names: [...new Set(names)].sort() }));
}

/** resolveImport(specifier, fromFile) gives a project file or null; helpers maps expectX names to sentences. */
export function parseTests(ts, file, text, { resolveImport = () => null, helpers = {} } = {}) {
  const src = sourceFile(ts, file, text);
  const line = (pos) => src.getLineAndCharacterOfPosition(pos).line + 1;
  const str = (n) => (n && ts.isStringLiteralLike(n) ? n.text : n ? clean(n.getText(src)) : "");
  const each = (n, fn) => ts.forEachChild(n, fn);
  const isFn = (n) => n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n));

  const imports = new Map(); // local name → { file, name }
  const asserts = new Map(); // local name → node:assert method, for `import { equal } from "node:assert"`
  const mocks = [];
  /** const/function declarations directly inside a block, by name. */
  function declarations(statements) {
    const out = new Map();
    for (const s of statements) {
      if (ts.isFunctionDeclaration(s) && s.name) out.set(s.name.text, { node: s, value: s });
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations) {
          const isConst = !!(s.declarationList.flags & ts.NodeFlags.Const);
          if (ts.isIdentifier(d.name)) out.set(d.name.text, { node: s, value: d.initializer, isConst });
          else for (const e of d.name.elements) if (e.name && ts.isIdentifier(e.name)) out.set(e.name.text, { node: s, value: undefined, isConst });
        }
    }
    return out;
  }
  for (const s of src.statements) {
    if (ts.isImportDeclaration(s) && s.importClause) {
      if (/^(node:)?assert(\/strict)?$/.test(s.moduleSpecifier.text)) {
        const named = s.importClause.namedBindings;
        if (s.importClause.name) asserts.set(s.importClause.name.text, "assert");
        if (named && ts.isNamespaceImport(named)) asserts.set(named.name.text, "assert");
        if (named && ts.isNamedImports(named)) for (const e of named.elements) asserts.set(e.name.text, ["strict", "default"].includes((e.propertyName ?? e.name).text) ? "assert" : (e.propertyName ?? e.name).text);
      }
      const target = resolveImport(s.moduleSpecifier.text, file);
      if (!target) continue;
      const c = s.importClause;
      if (c.name) imports.set(c.name.text, { file: target, name: "default" });
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) imports.set(c.namedBindings.name.text, { file: target, name: "*" });
      if (c.namedBindings && ts.isNamedImports(c.namedBindings))
        for (const e of c.namedBindings.elements)
          if (!c.isTypeOnly && !e.isTypeOnly) imports.set(e.name.text, { file: target, name: (e.propertyName ?? e.name).text });
    }
    if (ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && /^(jest|vi)\.(mock|doMock)$/.test(s.expression.expression.getText(src))) mocks.push(str(s.expression.arguments[0]));
  }

  /** test / it / describe / suite calls, including .skip, .todo, .only, .each(...)(...) and .skipIf(...)(...) */
  function testCall(n) {
    if (!ts.isCallExpression(n)) return null;
    let callee = n.expression;
    let table = false;
    if (ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee)) {
      const inner = ts.isCallExpression(callee) ? callee.expression : callee.tag;
      if (!ts.isPropertyAccessExpression(inner) || !["each", "for", "skipIf", "runIf"].includes(inner.name.text)) return null;
      table = ["each", "for"].includes(inner.name.text);
      callee = inner.expression;
    }
    const mods = [];
    while (ts.isPropertyAccessExpression(callee)) {
      mods.push(callee.name.text);
      callee = callee.expression;
    }
    if (!ts.isIdentifier(callee)) return null;
    const m = callee.text.match(/^([xf]?)(test|it|describe|suite)$/);
    if (!m || mods.some((x) => !["skip", "only", "todo", "failing", "fails", "concurrent", "sequential"].includes(x))) return null;
    // node:test and Vitest take options before the function: test("name", { skip: true }, fn)
    const options = n.arguments[1] && ts.isObjectLiteralExpression(n.arguments[1]) ? n.arguments[1].properties : [];
    const on = (name) => mods.includes(name) || options.some((p) => ts.isPropertyAssignment(p) && p.name.getText(src) === name && p.initializer.kind !== ts.SyntaxKind.FalseKeyword);
    return { kind: ["describe", "suite"].includes(m[2]) ? "describe" : "test", skip: m[1] === "x" || on("skip"), todo: on("todo"), only: m[1] === "f" || on("only"), table };
  }

  const bodyOf = (call) => [...call.arguments].find(isFn);

  function comments(node) {
    const found = new Map();
    const add = (r) => r && found.set(r.pos, commentText(text.slice(r.pos, r.end)));
    const visit = (n) => {
      for (const r of ts.getLeadingCommentRanges(text, n.getFullStart()) ?? []) if (r.pos >= node.getStart(src)) add(r);
      for (const r of ts.getTrailingCommentRanges(text, n.getEnd()) ?? []) if (r.end <= node.getEnd()) add(r);
      each(n, visit);
    };
    visit(node);
    const out = [];
    let lastLine = -2;
    for (const [pos, words] of [...found].sort((a, b) => a[0] - b[0])) {
      if (!words) continue;
      const at = line(pos);
      if (at === lastLine + 1 && out.length) out[out.length - 1] += ` ${words}`;
      else out.push(words);
      lastLine = at;
    }
    return out;
  }

  /** A helper's input as "key: value" chips where they can be read off the code. */
  function chips(node, lookup, depth = 0) {
    if (!node || depth > 4) return [];
    if (ts.isIdentifier(node)) {
      const d = lookup(node.text);
      return d?.value && d.isConst && ts.isObjectLiteralExpression(d.value) ? chips(d.value, lookup, depth + 1) : [node.text];
    }
    if (!ts.isObjectLiteralExpression(node)) return [clean(node.getText(src))];
    const all = node.properties.flatMap((p) => {
      if (ts.isSpreadAssignment(p)) return ts.isIdentifier(p.expression) ? chips(p.expression, lookup, depth + 1) : [`…${clean(p.expression.getText(src))}`];
      if (ts.isPropertyAssignment(p)) {
        if (ts.isObjectLiteralExpression(p.initializer)) return chips(p.initializer, lookup, depth + 1);
        const v = ts.isArrayLiteralExpression(p.initializer) ? p.initializer.elements.map(str).join(", ") : str(p.initializer);
        return [`${str(p.name).replace(/_/g, " ")}: ${v}`];
      }
      return [clean(p.getText(src))];
    });
    const byKey = new Map();
    for (const c of all) byKey.set(c.includes(": ") ? c.split(": ")[0] : c, c);
    return [...byKey.values()];
  }

  function assertion(n) {
    if (!ts.isCallExpression(n)) return null;
    const callee = n.expression;
    if (ts.isIdentifier(callee) && /^expect[A-Z]/.test(callee.text)) return { type: "scenario", name: callee.text, args: [...n.arguments] };
    if (ts.isIdentifier(callee) && asserts.has(callee.text) && asserts.get(callee.text) !== "assert") {
      const name = asserts.get(callee.text);
      return { type: "expect", actual: n.arguments[0], verb: ASSERT[name] ?? name, args: [...n.arguments].slice(1, 2) };
    }
    const isAssert = (x) => (ts.isIdentifier(x) && (x.text === "assert" || asserts.get(x.text) === "assert")) || (ts.isPropertyAccessExpression(x) && (x.name.text === "assert" || (x.name.text === "strict" && isAssert(x.expression))));
    if (ts.isIdentifier(callee) && isAssert(callee)) return { type: "expect", actual: n.arguments[0], verb: "is truthy", args: [] };
    if (!ts.isPropertyAccessExpression(callee)) return null;
    if (isAssert(callee.expression))
      return { type: "expect", actual: n.arguments[0], verb: ASSERT[callee.name.text] ?? callee.name.text, args: [...n.arguments].slice(1, 2) };
    let inner = callee.expression;
    let not = false;
    let wait = "";
    while (ts.isPropertyAccessExpression(inner)) {
      if (inner.name.text === "not") not = true;
      else if (inner.name.text === "resolves") wait = "resolves, and ";
      else if (inner.name.text === "rejects") wait = "rejects, and ";
      else return null;
      inner = inner.expression;
    }
    if (!ts.isCallExpression(inner) || !ts.isIdentifier(inner.expression) || inner.expression.text !== "expect") return null;
    const v = VERBS[callee.name.text];
    return { type: "expect", actual: inner.arguments[0], verb: wait + (v ? v[not ? 1 : 0] : (not ? "not " : "") + callee.name.text), args: [...n.arguments] };
  }

  const tests = [];

  function describeTest(call, info, path, scopes) {
    const body = bodyOf(call);
    const fnBody = isFn(body) ? body.body : null;
    const inner = fnBody && ts.isBlock(fnBody) ? declarations(fnBody.statements) : new Map();
    const lookup = (name) => {
      if (inner.has(name)) return inner.get(name);
      for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return scopes[i].get(name);
    };
    const expects = [];
    const used = new Map(); // app file → names
    const setup = new Map(); // setup statement node → source
    const note = (target) => {
      if (!used.has(target.file)) used.set(target.file, new Set());
      used.get(target.file).add(target.name);
    };

    /** A loop over a list written out in the test always runs, so it isn't a condition. */
    const alwaysRuns = (n) => {
      if (n && ts.isIdentifier(n)) n = lookup(n.text)?.value;
      while (n && (ts.isAsExpression(n) || ts.isParenthesizedExpression(n))) n = n.expression;
      return !!n && ts.isArrayLiteralExpression(n) && n.elements.length > 0;
    };

    function collect(node, context, helper, seen) {
      if (ts.isTypeNode(node)) return;
      const a = assertion(node);
      if (a) {
        const base = { line: line(node.getStart(src)), code: dedent(node.getText(src)), context: [...context], helper };
        if (a.type === "scenario") {
          // A sentence from the project's settings; its first argument is what it's given unless the sentence uses {0}.
          const say = Object.hasOwn(helpers, a.name) ? helpers[a.name] : null;
          const given = say && !say.includes("{0}") ? { given: chips(a.args[0], lookup) } : {};
          expects.push({ ...base, ...given, text: say ? fill(say, a.args.map(str)) : `${a.name}(${a.args.map(str).join(", ")})` });
        } else {
          let rootId = a.actual;
          while (rootId && (ts.isPropertyAccessExpression(rootId) || ts.isElementAccessExpression(rootId) || ts.isCallExpression(rootId) || ts.isNonNullExpression(rootId))) rootId = rootId.expression;
          const local = rootId && ts.isIdentifier(rootId) ? inner.get(rootId.text) : null;
          const where = local?.isConst && local.value && !isFn(local.value) ? `${rootId.text} = ${dedent(local.value.getText(src))}` : null;
          expects.push({ ...base, actual: a.actual ? dedent(a.actual.getText(src)) : "", verb: a.verb, expected: a.args.map((x) => dedent(x.getText(src))).join(", "), where });
        }
      }
      if (ts.isIdentifier(node)) {
        const p = node.parent;
        const isName = (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node);
        if (!isName) {
          const d = lookup(node.text);
          if (d && !inner.has(node.text) && !seen.has(d.node)) {
            seen.add(d.node);
            setup.set(d.node, dedent(d.node.getText(src)));
            collect(d.node, context, node.text, seen);
          } else if (!d && imports.has(node.text)) note(imports.get(node.text));
        }
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" && node.arguments[0]) {
        const f = resolveImport(str(node.arguments[0]), file);
        if (f) {
          const binding = ts.isVariableDeclaration(node.parent) && ts.isObjectBindingPattern(node.parent.name) ? node.parent.name.elements.map((e) => (e.propertyName ?? e.name).getText(src)) : ["*"];
          binding.forEach((name) => note({ file: f, name }));
        }
      }
      let next = context;
      let sure = false;
      if (ts.isForOfStatement(node)) sure = alwaysRuns(node.expression);
      if (ts.isForOfStatement(node)) next = [...context, `for each ${clean(node.initializer.getText(src).replace(/^(const|let) /, ""))} of ${clean(node.expression.getText(src))}`];
      else if (ts.isForStatement(node) || ts.isWhileStatement(node) || ts.isForInStatement(node)) next = [...context, clean(text.slice(node.getStart(src), node.statement.getStart(src)))];
      else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "forEach") next = [...context, `for each of ${clean(node.expression.expression.getText(src))}`];
      else if (ts.isIfStatement(node)) next = [...context, `if ${clean(node.expression.getText(src))}`];
      if (next !== context && !sure) unsure.add(next.at(-1));
      each(node, (c) => collect(c, next, helper, seen));
    }
    const unsure = new Set();
    if (fnBody) collect(fnBody, [], null, new Set());

    const source = dedent(call.getText(src));
    const setupList = [...setup].sort((a, b) => a[0].pos - b[0].pos).map((x) => x[1]);
    const warnings = [];
    if (info.only) warnings.push("Marked .only, so other tests in this file don't run");
    if (!info.todo && !info.skip) {
      if (!expects.length) warnings.push("No expectations found, so it can only fail by crashing");
      else if (expects.every((e) => e.context.some((c) => unsure.has(c)))) warnings.push("Every expectation is inside a loop or condition, so it passes if that never runs");
    }
    const title = str(call.arguments[0]);
    tests.push({
      id: `${file} › ${[...path, title].join(" › ")}`,
      title, path, line: line(call.getStart(src)),
      skip: info.skip, todo: info.todo, table: info.table,
      notes: comments(call), expects, source, setup: setupList, warnings,
      uses: [...used].map(([f, names]) => ({ file: f, names: [...names].sort() })),
      hash: createHash("sha256").update([source, ...setupList].join("\0")).digest("hex").slice(0, 16),
    });
  }

  function walk(node, path, scopes, skip) {
    const info = testCall(node);
    if (info?.kind === "test") return describeTest(node, { ...info, skip: info.skip || skip }, path, scopes);
    if (info?.kind === "describe") {
      const fn = bodyOf(node);
      const decls = isFn(fn) && ts.isBlock(fn.body) ? declarations(fn.body.statements) : new Map();
      if (isFn(fn)) each(fn.body, (c) => walk(c, [...path, str(node.arguments[0])], [...scopes, decls], skip || info.skip));
      return;
    }
    each(node, (c) => walk(c, path, scopes, skip));
  }
  walk(src, [], [declarations(src.statements)], false);

  // Two tests with the same name would share one review mark; number the later ones.
  const seen = new Map();
  for (const t of tests) {
    const n = (seen.get(t.id) ?? 0) + 1;
    seen.set(t.id, n);
    if (n > 1) {
      t.id += ` (${n})`;
      t.warnings.push("Another test in this file has the same name");
    }
  }
  const head = ts.getLeadingCommentRanges(text, 0)?.[0];
  const intro = head && text.slice(head.pos, head.end).startsWith("/**") ? commentText(text.slice(head.pos, head.end)) : "";
  return { file, intro, mocks, tests };
}
