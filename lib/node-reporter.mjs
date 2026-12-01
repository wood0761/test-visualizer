/** Reporter for `node --test`: one JSON line per test, with the suites it's in. */
export default async function* reporter(source) {
  const open = []; // names of the tests and suites started, by nesting
  for await (const e of source) {
    if (e.type === "test:start") {
      open.length = e.data.nesting;
      open[e.data.nesting] = e.data.name;
      continue;
    }
    if (e.type !== "test:pass" && e.type !== "test:fail") continue;
    const { name, file, line, details, skip, todo, nesting } = e.data;
    if (details?.type === "suite") continue;
    const cause = details?.error?.cause ?? details?.error;
    const status = skip !== undefined && skip !== false ? "skipped" : todo !== undefined && todo !== false ? "todo" : e.type === "test:pass" ? "passed" : "failed";
    yield `${JSON.stringify({ name, path: open.slice(0, nesting), file, line, status, duration: details?.duration_ms, message: cause ? String(cause.message ?? cause) : "" })}\n`;
  }
}
