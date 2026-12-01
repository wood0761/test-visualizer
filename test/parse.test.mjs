import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { parseTests } from "../lib/parse.mjs";

const parse = (code, options, file = "__tests__/sample-test.ts") => parseTests(ts, file, code, options).tests;

test("reads names, groups and expectations", () => {
  const [t] = parse(`describe("math", () => { it("adds", () => { const x = add(1, 2); expect(x.sum).not.toBe(4); }); });`);
  assert.deepEqual([t.path, t.title], [["math"], "adds"]);
  assert.equal(t.expects[0].actual, "x.sum");
  assert.equal(t.expects[0].verb, "is not");
  assert.equal(t.expects[0].expected, "4");
  assert.equal(t.expects[0].where, "x = add(1, 2)");
});

test("finds expectations inside local helpers", () => {
  const [t] = parse(`const check = (v) => { expect(v).toBeNull(); }; test("a", () => { check(1); });`);
  assert.equal(t.expects[0].helper, "check");
  assert.equal(t.setup.length, 1);
});

test("the project's own expectX helpers read as its sentences, and later answers replace earlier ones", () => {
  const [t] = parse(`const base = { underside: "gills", traits: { cap_color: ["red"] } }; test("a", () => { expectInTop({ ...base, traits: { cap_color: ["tan"] } }, "X y", 3); });`, { helpers: { expectInTop: "{1} is in the top {2}" } });
  assert.equal(t.expects[0].text, "X y is in the top 3");
  assert.deepEqual(t.expects[0].given, ["underside: gills", "cap color: tan"]);
});

test("warns about no expectations and loops that may not run, but not loops over a written-out list", () => {
  const [none, maybe, sure] = parse(`
    test("none", () => { go(); });
    test("maybe", () => { for (const x of load()) expect(x).toBe(1); });
    test("sure", () => { for (const x of [1, 1]) expect(x).toBe(1); });`);
  assert.equal(none.warnings.length, 1);
  assert.equal(maybe.warnings.length, 1);
  assert.equal(sure.warnings.length, 0);
});

test("the review hash changes when shared setup changes", () => {
  const code = (n) => `const base = ${n}; test("a", () => { expect(base).toBe(1); });`;
  assert.notEqual(parse(code(1))[0].hash, parse(code(2))[0].hash);
});

test("skip, todo and each", () => {
  const [a, b, c] = parse(`describe.skip("g", () => { it("a", () => { expect(1).toBe(1); }); }); test.todo("b"); test.each([1])("c %i", (n) => { expect(n).toBe(1); });`);
  assert.deepEqual([a.skip, b.todo, c.table], [true, true, true]);
});

test("a helper without a sentence is shown as its call, and {0} uses the first argument", () => {
  const code = `test("a", () => { expectShown("x", 2); });`;
  assert.equal(parse(code)[0].expects[0].text, "expectShown(x, 2)");
  const [e] = parse(code, { helpers: { expectShown: "{0} shows {1} times" } })[0].expects;
  assert.deepEqual([e.text, e.given], ["x shows 2 times", undefined]);
});

test("node:test and Vitest forms: options before the function, suite, skipIf", () => {
  const [a, b, c, d] = parse(`suite("g", () => { test("a", { skip: true }, () => { assert.equal(1, 1); }); }); it("b", { timeout: 5 }, async () => { expect(1).toBe(1); }); test.skipIf(x)("c", () => { expect(1).toBe(1); }); test("d", { todo: "later" });`);
  assert.deepEqual([a.path, a.skip, b.expects.length, b.skip, c.title, c.table, d.todo], [["g"], true, 1, false, "c", false, true]);
});

test("assertions imported by name or under another name", () => {
  const [t] = parse(`import check, { deepEqual as same } from "node:assert/strict"; import { strict } from "node:assert"; test("a", (t) => { same(x, 1); check.equal(y, 2); strict.ok(z); t.assert.match(s, /q/); });`);
  assert.deepEqual(t.expects.map((e) => `${e.actual} ${e.verb} ${e.expected}`.trim()), ["x equals 1", "y is 2", "z is truthy", "s matches /q/"]);
});

test("JSX in a .js file and generics in a .ts file both parse", () => {
  assert.equal(parse(`test("a", () => { expect(<A b="c" />).toBe(1); });`, {}, "a.test.js")[0].expects[0].actual, '<A b="c" />');
  assert.equal(parse(`test("a", () => { expect(<string>x).toBe(1); });`)[0].expects.length, 1);
});
