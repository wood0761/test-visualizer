# Test Visualizer

Your project's code coverage on one page: what it tests, what it expects, whether it passes, and what it's missing.

```bash
npm install --save-dev test-visualizer
npx test-visualizer
```

It finds the project from the nearest `package.json`, so there's nothing to set up. It has no dependencies; it reads your tests with the project's own TypeScript (version 5 or 6). JavaScript-only projects need it too: `npm install --save-dev typescript@6`. Node 22 or newer.

## What it finds

| Runner    | How tests are found                              | Run | Coverage                                  |
| --------- | ------------------------------------------------ | --- | ----------------------------------------- |
| Jest      | `jest --listTests`, so your Jest settings decide | Yes | Yes                                       |
| Vitest    | `vitest list`, so your Vitest settings decide    | Yes | With `@vitest/coverage-v8` or `-istanbul` |
| node:test | test files that import `node:test`               | Yes | No                                        |

Other runners (Playwright, Cypress, Mocha, other languages) aren't supported. A test made while the tests run, such as a node:test subtest or one in a loop, isn't listed separately.

## The page

- **Tests:** read from the test code, so a new test shows up when its file is saved. Mark each one "Looks right" or "Needs work"; the mark says so if the test or its setup in that file changes later. Changes to shared helper files don't count.
- **Coverage:** files and the functions no test runs. Covered means the code ran, not that a test checked its result.
- **Planned:** tests you want, in plain words, ready to copy as a request for Claude.

**Starting it runs none of your tests.** They run when you click Run, with whatever your tests do: if they reach a real database, so will this. Finding tests does load your Jest or Vitest settings.

## Files

- `.test-visualizer/` holds your marks and planned tests. Commit it to share them. It's made the first time you save one.
- The last run is kept in `node_modules/.cache/test-visualizer/`.

Nothing else in the project is written, apart from what your own tests write.

## Commands

```
test-visualizer [folder]     open the page
  --port <n>                 use this port (default: 4319, or the next free one)
  --json                     print the tests as JSON, without running them
```

The page is served on localhost only.

## Settings (optional)

`test-visualizer.config.json`, next to `package.json`. Restart after changing it.

```json
{
	"coverage": ["app", "lib"],
	"helperFolders": ["testing"],
	"helpers": { "expectInTop": "{1} is in the top {2}" },
	"nodeArgs": ["--import", "tsx"]
}
```

- `coverage`: folders to measure. Otherwise your runner's own settings are used, or every source file.
- `helperFolders`: folder names that hold test helpers. A test that uses one is shown as using the app files the helper imports.
- `helpers`: how to read your own `expectX(…)` functions. `{1}` is the second argument. The first is shown as what the test is given, unless the sentence uses `{0}`.
- `nodeArgs`: extra arguments for `node --test`.

## License

MIT
