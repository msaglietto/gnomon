# Gnomon

A gnomon (Greek γνώμων, "one who knows, indicator") is the pin of a sundial: its shadow shows how far things have moved. This GitHub Action does that for a pull request. It posts **one comment** per PR and keeps it updated:

| | This PR | Base (`3f9c2a1`) | Change |
|---|--:|--:|--:|
| Line coverage | 80.00% (4 / 5) | 60.00% | +20.00 pp ▲ |
| Changed lines covered | 66.7% (2 / 3) | | |
| Tests | 241 passed, 2 skipped | 238 passed, 2 skipped | +3 tests |
| Test time | 12.41 s | 12.07 s | +0.34 s ▲ |
| Size `bundle` | 5.9 KB (2.1 KB gzip) | 4.9 KB (1.8 KB gzip) | +1.0 KB ▲ (+20.5%) |
| Diff | 2 files, +4 / −1 | | |
| New TODOs | 1 | | |

Below the table, two collapsible lists: the changed files with their uncovered changed lines (linked), and the TODO/FIXME/HACK/XXX lines the PR adds.

It works with any language. Gnomon never runs your tests; your CI writes the reports and Gnomon reads them:

- **Coverage:** LCOV or Cobertura XML.
- **Test results:** JUnit XML, or the Dart/Flutter JSON reporter.
- **Size:** any files or directories, raw and gzip.

Every section is optional. With no inputs at all you still get the diff stats and new TODOs.

## Setup

Run the same job on pull requests **and** on pushes to your default branch. The push run saves the baseline the PRs compare against.

```yaml
on:
  pull_request:
  push:
    branches: [master]

permissions:
  contents: read
  pull-requests: write # to post the comment
  actions: read # to fetch the baseline artifact

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      # ... install, then run tests writing coverage + results (see recipes)
      - uses: msaglietto/gnomon@v1
        if: ${{ !cancelled() }} # still report when tests fail
        with:
          coverage: coverage/lcov.info
          test-results: junit.xml
          size: dist
```

Until the first push to the default branch runs, PR comments say "No baseline yet" and show this PR's numbers alone.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `coverage` | | Coverage reports, one path or glob per line (`**` works). Several reports are merged. |
| `test-results` | | Test result files, one path or glob per line. |
| `size` | | Build outputs to weigh, one per line: `dist`, `dist/*.js`, or `label=path-or-glob`. |
| `id` | `default` | Name of this report. Give each Gnomon step in a repo its own `id`; each gets its own comment and baseline. |
| `comment` | `true` | `false` writes the report to the job summary only. |
| `todo-pattern` | `\b(TODO\|FIXME\|HACK\|XXX)\b` | Regex for added lines listed as new TODOs. |
| `fail-under-changed` | | Fail the step when changed-line coverage is below this percent. |
| `max-coverage-drop` | | Fail the step when line coverage drops more than this many points. |
| `baseline-branch` | default branch | Branch whose pushes save the baseline. |
| `baseline-retention-days` | `90` | Days to keep each baseline artifact. `0` uses the repository setting. |
| `github-token` | `github.token` | Token for reading the PR diff and writing the comment. |

Outputs: `coverage`, `coverage-delta`, `changed-coverage`, `tests-failed`.

The report always goes to the job summary too, so PRs from forks (read-only token, no comment) still show it.

## Recipes

Verified means a real report from that tool is in `test/fixtures` and the tests parse it.

**Vitest** (JUnit verified). Install `@vitest/coverage-v8`. Set `coverage.include` (e.g. `['src/**']`) so files no test imports still count.

```yaml
- run: pnpm vitest run --coverage --coverage.reporter=lcov --reporter=default --reporter=junit --outputFile.junit=junit.xml
- uses: msaglietto/gnomon@v1
  with:
    coverage: coverage/lcov.info
    test-results: junit.xml
```

**pnpm monorepo.** Each package writes its own `coverage/lcov.info` with package-relative paths. Gnomon resolves them against each report's own directory, so a glob is enough:

```yaml
coverage: packages/*/coverage/lcov.info
```

**Flutter / Dart** (verified).

```yaml
- run: flutter test --coverage --file-reporter json:test-results.json
- uses: msaglietto/gnomon@v1
  with:
    coverage: coverage/lcov.info
    test-results: test-results.json
```

**Python / pytest** (verified, both LCOV and Cobertura).

```yaml
- run: pytest --cov=mypkg --cov-report=lcov:lcov.info --junitxml=junit.xml
```

**Rust.** [`cargo-llvm-cov`](https://github.com/taiki-e/cargo-llvm-cov) for coverage. For test results, `cargo nextest` with a JUnit path set in `.config/nextest.toml` (`[profile.ci.junit] path = "junit.xml"`; the file lands in `target/nextest/ci/junit.xml`).

```yaml
- run: cargo llvm-cov nextest --profile ci --lcov --output-path lcov.info
- uses: msaglietto/gnomon@v1
  with:
    coverage: lcov.info
    test-results: target/nextest/ci/junit.xml
```

**Zig, C, C++** (used in zygos). Run the test binaries under [kcov](https://github.com/SimonKagstrom/kcov), which writes Cobertura: `coverage: kcov-out/**/cobertura.xml`. Build Zig tests with `use_llvm = true` so kcov can read the debug info. kcov is in apt from Ubuntu 26.04.

**Node's built-in runner** (this repo's own CI):

```yaml
- run: >-
    node --test --experimental-test-coverage
    --test-reporter=spec --test-reporter-destination=stdout
    --test-reporter=lcov --test-reporter-destination=lcov.info
    --test-reporter=junit --test-reporter-destination=junit.xml
```

## How the numbers are computed

- **Line coverage** counts lines the coverage tool marks executable. Branch data is ignored. The same file in several reports has its hits summed.
- **Changed lines covered** counts the executable lines this PR adds, taken from GitHub's PR diff. Files missing from the coverage report are left out.
- **Baseline:** pushes to the default branch save a small JSON snapshot twice: in the Actions cache (fast, no extra permission) and as a workflow artifact named `gnomon-baseline-<id>`. A PR takes the snapshot of its base commit, or the newest one on that branch. It reads the cache first. GitHub drops cache entries nobody used for 7 days, so in a quiet repo the cache misses and the PR reads the artifact, which lasts `baseline-retention-days`. If the default branch gets no push for longer than that, the next PR says "No baseline yet". The comment says when the baseline commit differs from the PR's base.
- **Size** sums every matched file, raw and gzip level 9.

## Development

```sh
pnpm install
pnpm test   # node:test, with real reports from each tool in test/fixtures
pnpm check  # tsc over the JSDoc types
```

No runtime dependencies: the action runs `src/main.mjs` with the runner's `node` (18 or newer).

## Troubleshooting

- **No comment, report only in the job summary:** the job needs `pull-requests: write`. PRs from forks always get a read-only token.
- **"No baseline yet" after merging:** check the push run on the default branch for the "Save baseline" steps, and that the job has `actions: read` (needed to read the artifact once the cache entry is gone).
- **A file is missing from coverage:** most tools only report files a test loaded. Configure the tool to include all source files (Vitest: `coverage.include`).
