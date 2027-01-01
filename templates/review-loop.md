# Review loop config: <repo name>

<!--
Copy to <repo>/.claude/review-loop.md and fill in. Every agent in the
implement-review-loop reads this file. Delete a section the repo doesn't
need; the agents fall back to their defaults for anything missing.
-->

## Checks

Scoped checks, run between changes on the files touched (`<files>` is the changed source files, `<tests>` the test files that cover them):

- `<linter> <files>`
- `<formatter --check> <files>`
- `<type checker> <files>`
- `<test runner> <tests>`

End gates, run once before the implementer reports. These are what CI runs:

- `<gate 1>`
- `<gate 2>`

## Unit tests

Optional, and read only by the backend-loop. Neither the bar nor which code must be covered is set here: the test rubric fixes both (100% line coverage of "code that matters", branch coverage as the goal) and the agents judge them.

- Coverage command: `<command that reports uncovered lines and branches for named test files>`
- Layers: <the repo's layers and which ones are neighbors, so "stay in your layer" is unambiguous>

## Frontend

Optional, and read only by the frontend-loop. Neither the rubrics nor the coverage bar are set here: the rubrics are common to every repo, and the test rubric fixes the bar. Taste (what the app looks like and how it moves) is not in a rubric; it lives in the style file named below. Type check, lint and build belong in the Checks section above.

- Style file: `<path to the repo's theme, reference screens and style notes, wherever this repo keeps them>`
- Default sizes, used when a task names none (keep them to one class of form factor):
  - `<name>`: `<width> x <height>`
- Start the server with seed data: `<command>`
- Start the app: `<command>`
- Start the fake server, if there is one: `<command>`, for <the states the real server can't be pushed into, for example a stale write or a dropped stream>
- Base URL: `<url>`
- Side by side: <how several instances can run at once, for example a port argument and a data directory per instance. One behavior reviewer runs per size, all at the same time; without this they share one app and one set of seed data>

## Commits

- Subject format: <for example "conventional commits with the task id: `fix(api): proj-12 <what>`", or "imperative sentence, no prefix">.
- Body: <for example "bullets for what changed, when the subject isn't enough">.
- Required trailers, in this order, on every commit:
  - `<Trailer: value>`

## Branches

- Pattern: `<prefix>/<task id>-<short-slug>`

## Decisions file

- Default: `<path, may use <task id>>`

## Settled records

Optional. Files every agent treats as binding settled decisions, above the decisions file, highest precedence first (for example a design doc).

- `<path>`

## Never commit

- `<path or glob>`

## Rubric notes

How the rubric's smells read in this repo. For example, which null the "Drowning in NULL" smell means, and what "parse at the edge" means here (which library or type).

- <note>

## Project rules

Rules the reviewer treats as part of the rubric for this repo, and triage may not accept away without escalating.

- <rule>

## Tool notes

- <for example "run `env -u GITHUB_TOKEN gh ...`">

## Related repos

- `<path>`: <what it is and when to read it>
