/** The page and its API. Localhost only. */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, watch, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG, SKIP, looksLikeTest } from "./project.mjs";
import { runJest, runNode, runVitest } from "./run.mjs";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const FIRST_PORT = 4319;

export async function startServer(project, { port = null, log = console.log } = {}) {
  const ROOT = project.root;
  const { config } = project;
  // Reviews and planned tests are decisions worth committing; the last run can always be redone.
  const DATA = join(ROOT, ".test-visualizer");
  const CACHE = existsSync(join(ROOT, "node_modules")) ? join(ROOT, "node_modules/.cache/test-visualizer") : join(tmpdir(), `test-visualizer-${createHash("sha256").update(ROOT).digest("hex").slice(0, 12)}`);

  function load(dir, name, fallback) {
    const p = join(dir, name);
    if (!existsSync(p)) return fallback;
    return JSON.parse(readFileSync(p, "utf8"));
  }
  function save(dir, name, value) {
    mkdirSync(dir, { recursive: true });
    const p = join(dir, name);
    writeFileSync(`${p}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(`${p}.tmp`, p);
  }
  function decisions(name, fallback) {
    try {
      return load(DATA, name, fallback);
    } catch (e) {
      throw new Error(`.test-visualizer/${name} is damaged, so it was left alone: ${e.message}`);
    }
  }
  const reviews = decisions("reviews.json", {}); // test id → { status, note, hash, at }
  let ideas = decisions("planned.json", []); // [{ id, title, expected, file, at }]
  let last = { at: null, files: {}, coverage: null, coverageAt: null };
  try {
    last = load(CACHE, "last-run.json", last);
  } catch {
    // a damaged cache is the same as no run yet
  }
  let running = null; // what's being run, for the page
  let runError = "";
  let watchError = "";

  await project.refresh();

  const key = (path, title) => [...path, title].join(" › ");

  function snapshot() {
    return {
      project: project.name, root: ROOT, running,
      runError: [runError, watchError, ...project.problems].filter(Boolean).join("\n\n"),
      ranAt: last.at, coverageAt: last.coverageAt, coverage: last.coverage, coveredFolders: config.coverage, ideas,
      files: project.files.map((f) => {
        const run = last.files[f.file];
        const pool = [...(run?.tests ?? [])];
        return {
          ...f,
          runError: run?.error ?? "",
          tests: f.tests.map((t) => {
            // Same name; a test.each row's name differs, so those are found by line.
            let results = [];
            const i = pool.findIndex((r) => key(r.path, r.title) === key(t.path, t.title));
            if (i >= 0) results = pool.splice(i, 1);
            else if (t.table) results = pool.filter((r) => r.line === t.line);
            const changed = results.length > 0 && run.hashes?.[t.id] !== t.hash;
            const statuses = results.map((r) => r.status);
            const status = !results.length ? (t.todo ? "todo" : t.skip ? "skipped" : "unknown") : statuses.includes("failed") ? "failed" : statuses.every((s) => s === "passed") ? "passed" : t.todo ? "todo" : "skipped";
            const review = reviews[t.id];
            return {
              ...t, status, stale: changed,
              duration: results.reduce((n, r) => n + (r.duration ?? 0), 0),
              message: results.map((r) => r.message).filter(Boolean).join("\n\n"),
              review: review ? { ...review, changed: review.hash !== t.hash } : null,
            };
          }),
        };
      }),
    };
  }

  const clients = new Set();
  let pushTimer;
  function push() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      const msg = `data: ${JSON.stringify(snapshot())}\n\n`;
      for (const c of clients) c.write(msg);
    }, 40);
  }

  async function run(only) {
    if (running) return;
    running = only || "all";
    runError = "";
    push();
    const files = project.files;
    const hashes = Object.fromEntries(files.map((f) => [f.file, Object.fromEntries(f.tests.map((t) => [t.id, t.hash]))]));
    try {
      const picked = only ? files.filter((f) => f.file === only) : files;
      const by = (runner) => picked.filter((f) => f.runner === runner).map((f) => f.file);
      const options = { file: only, coverage: config.coverage };
      // One runner failing to start shouldn't hide the others' results.
      const settled = await Promise.allSettled([
        by("jest").length ? runJest(ROOT, options) : { files: {} },
        by("vitest").length ? runVitest(ROOT, options) : { files: {} },
        runNode(ROOT, by("node"), config.nodeArgs),
      ]);
      runError = settled.filter((r) => r.status === "rejected").map((r) => String(r.reason.message ?? r.reason)).join("\n\n");
      const done = settled.filter((r) => r.status === "fulfilled").map((r) => r.value);
      const got = Object.assign({}, ...done.map((r) => r.files));
      const coverage = done.some((r) => r.coverage) ? done.flatMap((r) => r.coverage ?? []) : null;
      for (const [f, r] of Object.entries(got)) r.hashes = hashes[f] ?? {};
      const now = new Date().toISOString();
      last = {
        at: now,
        files: only ? { ...last.files, ...got } : got,
        coverage: coverage ?? last.coverage,
        coverageAt: coverage ? now : last.coverageAt,
      };
      save(CACHE, "last-run.json", last);
    } catch (e) {
      runError = String(e.message ?? e);
    }
    running = null;
    push();
  }

  // Re-read the tests when one changes, and ask the runners again when files come or go.
  let parseTimer;
  let relist = false;
  let refreshing = false;
  function changed(type, name) {
    if (type === "rename" || name === "package.json" || name === CONFIG || /^(jest|vitest|vite)\.config\./.test(name)) relist = true;
    clearTimeout(parseTimer);
    parseTimer = setTimeout(update, 200);
  }
  async function update() {
    if (refreshing) return void (parseTimer = setTimeout(update, 300));
    refreshing = true;
    try {
      if (relist) {
        relist = false;
        await project.refresh();
      } else project.parse();
      watchError = "";
    } catch (e) {
      watchError = `Couldn't read the tests: ${e.message}`;
    }
    refreshing = false;
    push();
  }
  const relevant = (path) => looksLikeTest(path) || path.split("/").slice(0, -1).some((d) => config.helperFolders.includes(d));
  const lost = () => {
    watchError = "Stopped watching the project (was the folder moved?). Restart the app.";
    push();
  };
  // Folder by folder, so node_modules isn't watched.
  const watched = new Set();
  const watchers = [];
  function watchFolder(dir) {
    if (watched.has(dir)) return;
    watched.add(dir);
    const w = watch(join(ROOT, dir), { recursive: true }, (type, name) => {
      const path = name && `${dir}/${name.replaceAll("\\", "/")}`;
      if (path && !path.split("/").some((d) => SKIP.has(d)) && relevant(path)) changed(type, path);
    });
    watchers.push(w);
    w.on("error", () => (existsSync(join(ROOT, dir)) ? lost() : watched.delete(dir)));
  }
  const watchFolders = () => {
    for (const e of readdirSync(ROOT, { withFileTypes: true })) if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith(".")) watchFolder(e.name);
  };
  watchFolders();
  const top = watch(ROOT, (type, name) => {
    if (!name || name.startsWith(".") || SKIP.has(name)) return;
    if (!existsSync(ROOT)) return lost();
    if (type === "rename") watchFolders();
    if (relevant(name) || name === "package.json" || name === CONFIG || /^(jest|vitest|vite)\.config\./.test(name) || (type === "rename" && watched.has(name))) changed(type, name);
  });
  watchers.push(top);
  top.on("error", lost);

  const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };
  const body = (req) =>
    new Promise((done, fail) => {
      let s = "";
      req.on("data", (d) => {
        s += d;
        if (s.length > 100_000) {
          fail(new Error("Too large"));
          req.destroy();
        }
      });
      req.on("end", () => done(s ? JSON.parse(s) : {}));
      req.on("error", fail);
    });
  const words = (v, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");

  const server = createServer(async (req, res) => {
    const send = (code, value) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value));
    try {
      // Only this page may talk to the server: no other site, and no other host name pointed at it.
      const host = req.headers.host ?? "";
      if (host !== `localhost:${at}` && host !== `127.0.0.1:${at}`) return send(403, { error: "Wrong host" });
      const url = new URL(req.url, `http://${host}`);
      if (req.method === "POST") {
        if (req.headers.origin !== `http://${host}` || !String(req.headers["content-type"]).startsWith("application/json")) return send(403, { error: "Wrong origin" });
        const b = await body(req);
        if (url.pathname === "/api/run") {
          if (b.file && !project.files.some((f) => f.file === b.file)) return send(404, { error: "No such test file" });
          run(b.file || null);
          return send(202, {});
        }
        if (url.pathname === "/api/review") {
          const t = project.files.flatMap((f) => f.tests).find((x) => x.id === b.id);
          if (!t) return send(404, { error: "No such test" });
          if (!["good", "fix", ""].includes(b.status)) return send(400, { error: "Unknown status" });
          if (!b.status) delete reviews[t.id];
          else reviews[t.id] = { status: b.status, note: words(b.note), hash: t.hash, at: new Date().toISOString() };
          save(DATA, "reviews.json", reviews);
          push();
          return send(200, {});
        }
        if (url.pathname === "/api/idea") {
          if (b.remove) ideas = ideas.filter((i) => i.id !== b.remove);
          else {
            const idea = { title: words(b.title, 300), expected: words(b.expected), file: words(b.file, 300) };
            if (!idea.title || !idea.expected) return send(400, { error: "Say what it tests and what should happen" });
            ideas = [{ id: randomUUID(), ...idea, at: new Date().toISOString() }, ...ideas];
          }
          save(DATA, "planned.json", ideas);
          push();
          return send(200, {});
        }
        return send(404, {});
      }
      if (url.pathname === "/api/state") return send(200, snapshot());
      if (url.pathname === "/api/live") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!["index.html", "style.css", "app.js", "favicon.svg"].includes(name)) return send(404, {});
      res.writeHead(200, { "content-type": TYPES[extname(name)], "cache-control": "no-cache" }).end(readFileSync(join(PUBLIC, name)));
    } catch (e) {
      if (!res.headersSent) send(400, { error: String(e.message ?? e) });
    }
  });
  let at = port ?? FIRST_PORT;
  const listen = () =>
    new Promise((ok, fail) => {
      server.once("error", fail);
      server.listen(at, "127.0.0.1", () => (server.off("error", fail), ok()));
    });
  for (;;) {
    try {
      await listen();
      break;
    } catch (e) {
      if (e.code !== "EADDRINUSE") throw e;
      if (port !== null) for (const w of watchers) w.close();
      if (port !== null) throw new Error(`Port ${port} is in use.`);
      if (++at > FIRST_PORT + 50) throw new Error(`Ports ${FIRST_PORT} to ${at - 1} are all in use. Pick one with --port.`);
    }
  }
  log(`Test Visualizer → http://localhost:${at}\nReading ${ROOT}`);
  const close = () => {
    for (const w of watchers) w.close();
    clearTimeout(parseTimer);
    clearTimeout(pushTimer);
    server.close();
    server.closeAllConnections();
  };
  return { port: at, close };
}
