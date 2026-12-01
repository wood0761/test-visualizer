const $ = (s) => document.querySelector(s);
/** Builds an element. Text is always set as text, so test code can't become markup. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ""));
  return el;
}

let S = null;
const ui = { tab: "tests", file: "", q: "", filter: "all", covQ: "", covShow: "gaps", open: new Set(), draft: { title: "", expected: "", file: "" }, editing: null, note: "" };
try { Object.assign(ui, JSON.parse(localStorage.getItem("tv") || "{}")); } catch { /* no saved view */ }
const keep = () => { try { const { tab, file, filter, covShow } = ui; localStorage.setItem("tv", JSON.stringify({ tab, file, filter, covShow })); } catch { /* not saved */ } };

async function post(path, data) {
  try {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    if (r.ok) return true;
    alert((await r.json()).error || "That didn't work.");
  } catch {
    alert("The app isn't running. Start it with npx test-visualizer.");
  }
  return false;
}
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const nice = (file) => {
  const n = file.split("/").pop().replace(/[-.](test|spec)\.\w+$/, "").replace(/\.\w+$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/-/g, " ");
  return (n[0].toUpperCase() + n.slice(1).toLowerCase()).replace(/\b(ai|id)\b/gi, (m) => m.toUpperCase());
};
const editor = (file, line) => `vscode://file${encodeURI(S.root)}/${encodeURI(file)}:${line || 1}`;
const ago = (iso) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const all = () => S.files.flatMap((f) => f.tests);
const FILTERS = {
  all: ["All", () => true],
  failed: ["Failing", (t) => t.status === "failed"],
  unreviewed: ["Not reviewed", (t) => !t.review],
  changed: ["Changed since review", (t) => t.review?.changed],
  fix: ["Needs work", (t) => t.review?.status === "fix"],
  good: ["Looks right", (t) => t.review?.status === "good" && !t.review.changed],
  warned: ["Worth a look", (t) => t.warnings.length],
  off: ["Skipped or to-do", (t) => t.skip || t.todo],
};
const matches = (f, t) => {
  const q = ui.q.trim().toLowerCase();
  return FILTERS[ui.filter][1](t) && (!q || [f.file, ...t.path, t.title, t.source, ...t.notes].join(" ").toLowerCase().includes(q));
};

function expectation(e) {
  const ctx = e.context.join(", ");
  return h("div", { class: "ex" },
    e.text ? h("span", {}, e.text) : [h("code", {}, e.actual), h("b", {}, ` ${e.verb} `), e.expected && h("code", {}, e.expected)],
    e.where && h("span", { class: "ctx" }, "where ", h("code", {}, e.where)),
    ctx && h("span", { class: "ctx" }, `Checked ${ctx}`),
    e.helper && h("span", { class: "ctx" }, `In the helper ${e.helper}`));
}

function testCard(f, t) {
  const label = { passed: t.duration >= 1 ? `Passes, ${Math.round(t.duration)} ms` : "Passes", failed: "Fails", skipped: "Skipped", todo: "To-do", unknown: "Not run yet" }[t.status];
  // The same answers feed several expectations in one test: show them once.
  const groups = [];
  for (const e of t.expects) {
    const given = e.given ? e.given.join("|") : "";
    if (groups.at(-1)?.key === given) groups.at(-1).list.push(e);
    else groups.push({ key: given, given: e.given, list: [e] });
  }
  const subjects = t.uses.filter((u) => !u.helper);
  const review = t.review;
  const editing = ui.editing === t.id;
  const toggle = (id, label, ...kids) => {
    const d = h("details", { open: ui.open.has(id) }, h("summary", {}, label), kids);
    d.addEventListener("toggle", () => (d.open ? ui.open.add(id) : ui.open.delete(id)));
    return d;
  };
  return h("article", { class: `test ${t.status}` },
    h("div", { class: "thead" },
      h("span", { class: `dot ${t.status}` }),
      h("h4", {}, t.title),
      h("span", { class: `state ${t.status}` }, label + (t.stale ? " (before the latest edit)" : ""))),
    t.notes.map((n) => h("p", { class: "note" }, n)),
    h("dl", {},
      groups.map((g) => [
        g.given?.length ? [h("dt", {}, "Given"), h("dd", {}, g.given.map((c) => h("span", { class: "tag" }, c)))] : null,
        h("dt", {}, "Expects"), h("dd", {}, g.list.map(expectation)),
      ]),
      !t.expects.length && [h("dt", {}, "Expects"), h("dd", { class: "sub" }, t.todo ? "Not written yet" : "Nothing found")],
      subjects.length ? [h("dt", {}, "Uses"), h("dd", { class: "sub" }, subjects.map((u, i) => [i ? ", " : "", h("a", { href: editor(u.file) }, u.file), u.names.some((n) => n !== "*") ? ` (${u.names.filter((n) => n !== "*").join(", ")})` : "", u.via ? ` through ${u.via}` : ""]))] : null),
    t.warnings.map((w) => h("div", { class: "warn" }, w)),
    t.message && h("pre", { class: "err" }, t.message),
    toggle(`src ${t.id}`, "Test code", h("pre", {}, t.source)),
    t.setup.length ? toggle(`set ${t.id}`, `Shared setup it relies on (${t.setup.length})`, t.setup.map((s) => h("pre", {}, s))) : null,
    h("div", { class: "foot" },
      review && h("span", { class: `badge ${review.changed ? "changed" : review.status}` }, review.changed ? `Changed since you marked it "${review.status === "good" ? "looks right" : "needs work"}"` : review.status === "good" ? "Looks right" : "Needs work"),
      review?.note && h("span", { class: "sub" }, review.note),
      h("span", { class: "sp" }),
      h("button", { onclick: () => post("/api/review", { id: t.id, status: "good" }) }, "Looks right"),
      h("button", { onclick: () => { ui.editing = t.id; ui.note = review?.note ?? ""; draw(); document.getElementById("note")?.focus(); } }, "Needs work…"),
      review && h("button", { onclick: () => post("/api/review", { id: t.id, status: "" }) }, "Clear"),
      h("a", { href: editor(f.file, t.line) }, "Open in VS Code")),
    editing && h("form", { onsubmit: async (e) => { e.preventDefault(); if (await post("/api/review", { id: t.id, status: "fix", note: ui.note })) { ui.editing = null; draw(); } } },
      h("label", {}, "What's wrong with it?", h("textarea", { id: "note", rows: 2, oninput: (e) => (ui.note = e.target.value) }, ui.note)),
      h("div", { class: "foot" }, h("button", { class: "primary" }, "Save"), h("button", { type: "button", onclick: () => { ui.editing = null; draw(); } }, "Cancel"))));
}

function testsView() {
  if (ui.file && !S.files.some((f) => f.file === ui.file)) ui.file = "";
  const pick = (file) => { ui.file = file; keep(); draw(); scrollTo(0, 0); };
  const worst = (f) => f.runError || f.error || f.tests.some((t) => t.status === "failed") ? "failed" : f.tests.length && f.tests.every((t) => t.status === "passed") ? "passed" : "unknown";
  const list = S.files.filter((f) => !ui.file || f.file === ui.file).map((f) => [f, f.tests.filter((t) => matches(f, t))]).filter(([f, ts]) => ts.length || ((f.runError || f.error) && ui.filter === "all"));
  const shown = list.reduce((n, [, ts]) => n + ts.length, 0);
  return h("div", { class: "cols" },
    h("aside", {},
      h("button", { "aria-pressed": String(!ui.file), onclick: () => pick("") }, h("span", {}), h("span", {}, "All tests"), h("small", {}, all().length)),
      S.files.map((f) => h("button", { "aria-pressed": String(ui.file === f.file), title: f.file, onclick: () => pick(f.file) }, h("span", { class: `dot ${worst(f)}` }), h("span", {}, nice(f.file)), h("small", {}, f.tests.length)))),
    h("div", { class: "pane" },
      h("div", { class: "tools" }, h("input", { id: "q", type: "search", placeholder: "Search names, notes and test code", "aria-label": "Search tests", value: ui.q, oninput: (e) => { ui.q = e.target.value; draw(); } })),
      h("div", { class: "chips" }, Object.entries(FILTERS).map(([k, [label, fn]]) => {
        const n = all().filter(fn).length;
        return h("button", { "aria-pressed": String(ui.filter === k), onclick: () => { ui.filter = k; keep(); draw(); } }, `${label} ${n}`);
      })),
      (ui.q || ui.filter !== "all") && h("p", { class: "sub" }, plural(shown, "test")),
      list.map(([f, ts]) => {
        let group = null;
        return h("section", {},
          h("div", { class: "filehead" }, h("h2", {}, nice(f.file)),
            h("button", { disabled: !!S.running, onclick: () => post("/api/run", { file: f.file }) }, S.running === f.file ? "Running…" : "Run this file")),
          h("p", { class: "sub" }, h("a", { href: editor(f.file) }, f.file), { node: ", run by node --test", vitest: ", run by Vitest", jest: ", run by Jest", none: ", no test runner installed" }[f.runner] ?? ""),
          f.intro && h("p", { class: "sub" }, f.intro),
          f.mocks.length ? h("p", { class: "sub" }, "Replaced with stand-ins: ", f.mocks.map((m, i) => [i ? ", " : "", h("code", {}, m)])) : null,
          (f.error || f.runError) && h("pre", { class: "err" }, f.error || f.runError),
          ts.map((t) => {
            const g = t.path.join(" › ");
            const head = g && g !== group ? h("h3", {}, g) : null;
            group = g;
            return [head, testCard(f, t)];
          }).flat());
      }),
      !list.length && h("p", { class: "empty" }, "No tests match.")));
}

function startIdea(file, title = "") {
  ui.draft = { title, expected: "", file };
  ui.tab = "ideas";
  keep();
  draw();
  document.getElementById("title")?.focus();
}

function coverageView() {
  if (!S.coverage) return h("div", { class: "page" }, h("p", { class: "empty" }, S.running ? "Running the tests…" : S.files.some((f) => ["jest", "vitest"].includes(f.runner)) ? "Run all tests to measure coverage. Vitest also needs @vitest/coverage-v8 installed." : "Coverage comes from Jest or Vitest, and this project's tests use neither."));
  const usedBy = new Map();
  for (const f of S.files) for (const t of f.tests) for (const u of t.uses) (usedBy.get(u.file) ?? usedBy.set(u.file, new Set()).get(u.file)).add(f.file);
  const TOP = "Top level";
  const q = ui.covQ.trim().toLowerCase();
  const folder = (f) => S.coveredFolders.find((d) => f.startsWith(`${d}/`)) ?? (f.includes("/") ? f.split("/")[0] : TOP);
  const rows = S.coverage.filter((c) => c.total || c.fns.length).map((c) => ({ ...c, pct: c.total ? c.hit / c.total : 1, missed: c.fns.filter((x) => !x.hits) }));
  const visible = rows.filter((c) => (!q || c.file.toLowerCase().includes(q) || c.fns.some((x) => x.name.toLowerCase().includes(q))) && (ui.covShow === "all" || (ui.covShow === "none" ? c.hit === 0 && c.total > 0 : c.pct < 1 || c.missed.length)));
  const pct = (list) => { const t = list.reduce((n, c) => n + c.total, 0); return t ? Math.floor((list.reduce((n, c) => n + c.hit, 0) / t) * 100) : 100; };
  const bar = (p) => { const i = h("i"); i.style.width = `${p}%`; return h("span", { class: "bar" }, i); };
  return h("div", { class: "page" },
    h("h2", {}, "Coverage"),
    h("p", { class: "sub" }, `Measured ${ago(S.coverageAt)} from the ${[S.files.some((f) => f.runner === "jest") && "Jest", S.files.some((f) => f.runner === "vitest") && "Vitest"].filter(Boolean).join(" and ")} tests. Covered means the code ran during a test, not that a test checked its result.`),
    h("div", { class: "tools" }, h("input", { id: "covq", type: "search", placeholder: "Search files and functions", "aria-label": "Search coverage", value: ui.covQ, oninput: (e) => { ui.covQ = e.target.value; draw(); } })),
    h("div", { class: "chips" }, [["gaps", "Has gaps"], ["none", "Never run"], ["all", "Everything"]].map(([k, l]) => h("button", { "aria-pressed": String(ui.covShow === k), onclick: () => { ui.covShow = k; keep(); draw(); } }, l))),
    [...new Set(rows.map((c) => folder(c.file)))].sort().map((d) => {
      const here = rows.filter((c) => folder(c.file) === d);
      const list = visible.filter((c) => folder(c.file) === d).sort((a, b) => a.pct - b.pct || b.total - a.total);
      if (!list.length) return null;
      return h("section", {}, h("h2", {}, d), h("p", { class: "sub" }, `${pct(here)}% of statements run, across ${plural(here.length, "file")}`),
        h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, ["File", "Covered", "Functions no test runs", "Tests that use it", ""].map((x) => h("th", {}, x)))),
          h("tbody", {}, list.map((c) => h("tr", {},
            h("td", {}, h("a", { href: editor(c.file) }, d === TOP ? c.file : c.file.slice(d.length + 1))),
            h("td", { class: "num" }, bar(c.pct * 100), `${Math.floor(c.pct * 100)}%`),
            h("td", {}, c.missed.length ? c.missed.map((x, i) => [i ? ", " : "", h("a", { href: editor(c.file, x.line) }, x.name)]).flat() : "None"),
            h("td", {}, usedBy.has(c.file) ? [...usedBy.get(c.file)].map((f, i) => [i ? ", " : "", h("a", { href: "#", onclick: (e) => { e.preventDefault(); Object.assign(ui, { tab: "tests", file: f, filter: "all", q: "" }); keep(); draw(); scrollTo(0, 0); } }, nice(f))]).flat() : "None directly"),
            h("td", {}, h("button", { onclick: () => startIdea(c.file) }, "Plan a test"))))))));
    }),
    !visible.length && h("p", { class: "empty" }, "Nothing matches."));
}

const prompt = (list) => `Write ${list.length === 1 ? "this test" : "these tests"} for ${S.project}, alongside the existing tests and in the same style. If a test fails, tell me whether the code or the expectation looks wrong before changing either.\n\n${list.map((i) => `- Tests: ${i.title}\n  Expected: ${i.expected}${i.file ? `\n  Code: ${i.file}` : ""}`).join("\n")}`;
async function copy(btn, text) {
  const was = btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Couldn't copy"; }
  setTimeout(() => (btn.textContent = was), 1500);
}

// A text field with suggestions. The browser's own datalist popup can't be styled.
const combo = { open: false, at: -1, drawing: false };
function filePicker(sources, d) {
  const MAX = 100;
  let shown = [];
  const list = h("div", { id: "file-list", class: "options", role: "listbox", "aria-label": "Files" });
  const input = h("input", {
    id: "file", role: "combobox", autocomplete: "off", spellcheck: "false", placeholder: "lib/cart.ts", value: d.file,
    "aria-autocomplete": "list", "aria-controls": "file-list", "aria-expanded": "false",
    oninput: () => { d.file = input.value; show(true); },
    onclick: () => { if (!combo.open) show(true); },
    onblur: () => { if (!combo.drawing) show(false); },
    onkeydown: (e) => {
      if (e.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!combo.open) show(true);
        if (!shown.length) return;
        const down = e.key === "ArrowDown";
        mark(combo.at < 0 ? (down ? 0 : shown.length - 1) : (combo.at + (down ? 1 : -1) + shown.length) % shown.length);
      } else if (e.key === "Enter") {
        if (combo.open && combo.at >= 0) { e.preventDefault(); choose(shown[combo.at]); } else show(false);
      } else if (e.key === "Escape" && combo.open) { e.preventDefault(); show(false); }
    },
  });
  const choose = (file) => { d.file = input.value = file; show(false); };
  function mark(n, scroll = true) {
    combo.at = n;
    list.querySelectorAll("[role=option]").forEach((o, i) => o.setAttribute("aria-selected", String(i === n)));
    const on = n < 0 ? null : list.querySelector(`#file-option-${n}`);
    if (on) input.setAttribute("aria-activedescendant", on.id); else input.removeAttribute("aria-activedescendant");
    if (on && scroll) on.scrollIntoView({ block: "nearest" });
  }
  function show(open, at = -1) {
    const q = input.value.trim().toLowerCase();
    // Reopening on a file already chosen lists them all, so it's easy to switch.
    const found = !q || sources.includes(input.value) ? sources : sources.filter((s) => s.toLowerCase().includes(q));
    shown = open ? found.slice(0, MAX) : [];
    combo.open = shown.length > 0;
    list.hidden = !combo.open;
    input.setAttribute("aria-expanded", String(combo.open));
    list.replaceChildren(...shown.map((s, i) => {
      const cut = s.lastIndexOf("/") + 1;
      return h("div", { id: `file-option-${i}`, role: "option", "aria-selected": "false", class: s === d.file ? "chosen" : null, onclick: () => choose(s), onmousemove: () => { if (combo.at !== i) mark(i, false); } }, h("span", {}, s.slice(0, cut)), s.slice(cut));
    }), ...(combo.open && found.length > MAX ? [h("div", { class: "more", role: "presentation" }, `${found.length - MAX} more. Type to narrow the list.`)] : []));
    mark(combo.open ? Math.min(at, shown.length - 1) : -1, false);
  }
  // Keeps focus in the field while the list is clicked or scrolled.
  list.addEventListener("mousedown", (e) => e.preventDefault());
  show(combo.open, combo.at);
  return h("div", { class: "field" }, h("label", { for: "file" }, "Code it's about"), h("div", { class: "combo" }, input, list));
}

function ideasView() {
  const d = ui.draft;
  const sources = (S.coverage ?? []).map((c) => c.file);
  const written = (i) => all().some((t) => t.title.toLowerCase() === i.title.toLowerCase());
  const open = S.ideas.filter((i) => !written(i));
  return h("div", { class: "page" },
    h("h2", {}, "Planned tests"),
    h("p", { class: "sub" }, "Describe a test in plain words, then copy it as a request for Claude. It's marked written once a test with the same name exists."),
    h("form", { onsubmit: async (e) => { e.preventDefault(); if (await post("/api/idea", d)) { ui.draft = { title: "", expected: "", file: d.file }; draw(); } } },
      h("label", {}, "What it tests", h("input", { id: "title", required: true, maxlength: 300, placeholder: "an empty cart can't be checked out", value: d.title, oninput: (e) => (d.title = e.target.value) })),
      h("label", {}, "What should happen", h("textarea", { id: "expected", required: true, rows: 2, oninput: (e) => (d.expected = e.target.value) }, d.expected)),
      filePicker(sources, d),
      h("div", { class: "foot" }, h("button", { class: "primary" }, "Add"))),
    open.length > 1 && h("button", { onclick: (e) => copy(e.currentTarget, prompt(open)) }, `Copy all ${open.length} for Claude`),
    S.ideas.map((i) => h("article", { class: "test" },
      h("div", { class: "thead" }, h("h4", {}, i.title), written(i) ? h("span", { class: "badge good" }, "Written") : null),
      h("p", { class: "sub" }, `Expected: ${i.expected}`), i.file && h("p", { class: "sub" }, h("a", { href: editor(i.file) }, i.file)),
      h("div", { class: "foot" }, h("button", { onclick: (e) => copy(e.currentTarget, prompt([i])) }, "Copy for Claude"), h("button", { onclick: () => post("/api/idea", { remove: i.id }) }, "Remove")))),
    !S.ideas.length && h("p", { class: "empty" }, "No planned tests yet."));
}

function draw() {
  if (!S) return;
  // Keep the cursor and scroll position when the page redraws.
  const a = document.activeElement;
  const focus = a?.id && $("#main").contains(a) ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null;
  const y = scrollY;
  const asideY = $("aside")?.scrollTop ?? 0;
  const optionsY = $("#file-list")?.scrollTop ?? 0;
  if (focus?.id !== "file") combo.open = false;
  if (!FILTERS[ui.filter]) ui.filter = "all";
  $("#project").textContent = S.project;
  const failed = all().filter((t) => t.status === "failed").length;
  const broken = S.files.filter((f) => f.error || f.runError).length;
  $("#ran").textContent = S.running ? "" : !S.ranAt ? "Not run yet" : `${failed ? `${failed} failing` : broken ? `${plural(broken, "file")} couldn't run` : `${all().filter((t) => t.status === "passed").length} of ${all().length} pass`}, last run ${ago(S.ranAt)}`;
  $("#run").disabled = !!S.running;
  $("#run").textContent = S.running ? "Running…" : "Run all tests";
  $("#banner").hidden = !S.runError;
  $("#banner").textContent = S.runError;
  $("#tabs").replaceChildren(...[["tests", `Tests ${all().length}`], ["coverage", "Coverage"], ["ideas", `Planned ${S.ideas.length}`]].map(([k, l]) => h("button", { "aria-pressed": String(ui.tab === k), onclick: () => { ui.tab = k; keep(); draw(); scrollTo(0, 0); } }, l)));
  combo.drawing = true;
  $("#main").replaceChildren((ui.tab === "coverage" ? coverageView : ui.tab === "ideas" ? ideasView : testsView)());
  combo.drawing = false;
  if ($("aside")) $("aside").scrollTop = asideY;
  if ($("#file-list")) $("#file-list").scrollTop = optionsY;
  if (focus) {
    const el = document.getElementById(focus.id);
    el?.focus({ preventScroll: true });
    try { el?.setSelectionRange(focus.s, focus.e); } catch { /* not a text field */ }
  }
  scrollTo(0, y);
}

$("#run").addEventListener("click", () => post("/api/run", {}));
const params = new URLSearchParams(location.search);
if (params.get("tab")) ui.tab = params.get("tab");
if (params.has("static")) fetch("/api/state").then((r) => r.json()).then((v) => { S = v; draw(); });
else {
  const live = new EventSource("/api/live");
  live.onmessage = (e) => { S = JSON.parse(e.data); draw(); };
  live.onerror = () => { $("#banner").hidden = false; $("#banner").textContent = "Lost the connection. Reconnecting…"; };
}
