---
name: backend-loop
description: Implement a backend change, have a separate test author write its unit tests (sending test friction back to the code first), then review code and tests in parallel until both reviewers approve or triage escalates to Dan. Use when Dan says "/dans-ai-primitives:backend-loop" or asks to build something "with the backend loop". Takes a beads (bd) issue id or a free-text task. Works in any language: checks, commit format and the unit-test bar come from the repo's `.claude/review-loop.md`. Ends with local commits and never pushes.
argument-hint: <bead id or task> [repo path]
---

# Dan's backend loop

Running this skill is Dan's opt-in to the Workflow tool for this run.

This is the `implement-review-loop` with unit tests as their own lane. The loop has five roles, defined as agents:

- `loop-implementer` (Sonnet) writes the production code, and no unit tests.
- `test-author` (Sonnet) reads the code and writes every unit test. It never edits production code.
- `senior-reviewer` (Opus) reviews the code against Dan's code rubric.
- `test-reviewer` (Opus) reviews the tests against Dan's test rubric.
- `review-triage` (Fable) rules on friction claims and decides what to do with each review finding.

The loop lives in `workflow.js`, next to this file. It runs in this order:

1. **Implement.** Production code only.
2. **Tests, with the friction loop.** The test author covers the code. Where a test can't be written without contorting it, the author stops and reports a friction claim instead: where in the code, which knot, and the test it would have had to write. Triage rules on each claim: `restructure` or `delete` (the implementer changes the code), `write` (the claim is rejected; the author may appeal once), `defer` (the friction is in older code) or `escalate`. This repeats until the author raises no claim. Friction is settled before any review starts.
3. **Review.** The code reviewer and the test reviewer run in parallel.
4. **Triage and rework.** Triage gives each fix one owner. The implementer takes the code fixes, then the test author always runs again, because tests follow the code.
5. **Commits.** The history is reshaped to the code reviewer's commit plan.

Two rubrics drive it:

- The code rubric is `${CLAUDE_PLUGIN_ROOT}/rubrics/code-rubric.md`, the same one the implement-review loop uses.
- The test rubric is `${CLAUDE_PLUGIN_ROOT}/rubrics/test-rubric.md`. It sets out what a good set of unit tests looks like and the smells that point at deeper problems, most of them in the code. The test author writes by it, the test reviewer reviews by it, and triage judges by it.

To change what the loop cares about, edit those files. Integration tests are outside this loop.

## The repo config

The repo config is the same file the implement-review loop reads: `<repo>/.claude/review-loop.md`. The template is `${CLAUDE_PLUGIN_ROOT}/templates/review-loop.md`. This loop also reads its optional **Unit tests** section: the coverage command and the repo's layers. The bar is set by the test rubric and is not configurable: 100% line coverage of code that matters, and 100% branch coverage as a goal held without pedantry. Which code must be covered is not configurable: the test rubric defines "code that matters", and the test author and test reviewer judge it from the code.

If the repo has no config, the loop still runs: agents take checks from CI config and the commit format from history, and add no trailers. Tell Dan the config is missing and offer to write one from the template. If the config exists but has no Unit tests section, say which defaults applied.

## 1. Gather inputs

- **Repo:** the given path, or the current directory. It must be a git checkout. Read its config (above).
- **Task:**
  - If the argument is a bead id (`bd show <id> --json` succeeds in the repo), use the bead as the task. Build the task text from its title, description, acceptance criteria, design and notes, plus the parent epic's title and description for context.
    - If the bead is closed, or is blocked by an open bead (`bd show` lists its dependencies), stop and tell Dan.
    - Claim it: `bd update <id> --claim`.
  - Otherwise, use the argument as the task text. If the repo uses beads (it has a `.beads/` folder), file it first: `bd create --type=task --title=... --description=<the task text>`, then claim it, so the run and its follow-ups have an id. Without beads, the task id is `none`.
- **Branch:** if the repo is on its default branch, fetch and create a branch from the latest `origin/<default>`, named by the config's pattern. Without one, use `<git user's first name, lowercased>/<task id>-<short-slug>`.
- **Base ref:** `git merge-base HEAD origin/<default>`.
- **Decisions file:**
  - If the config gives a default, use it and tell Dan which file it is. Otherwise ask Dan, offering `<repo>/docs/decisions/<task id>.md`.
  - If the file already exists, tell Dan it does. Its entries bind the loop.
  - If you create it, create it empty. Never seed it with decisions; only triage records them.
  - A decisions file inside the repo is committed by the workflow as the last commit; one outside it never is.

## 2. Run the workflow

Call Workflow with:

- `scriptPath`: `${CLAUDE_SKILL_DIR}/workflow.js`;
- `args`: `{ repo, baseRef, defaultBranch, taskId, task, decisionsPath, rubricPath, testRubricPath, configPath }`.
  - `rubricPath` is `${CLAUDE_PLUGIN_ROOT}/rubrics/code-rubric.md`. `testRubricPath` is `${CLAUDE_PLUGIN_ROOT}/rubrics/test-rubric.md`. `configPath` is the repo config, or `""` if there is none.
  - `settledPaths` lists the files named in the config's **Settled records** section, as absolute paths, highest precedence first. Every agent treats them as binding, above the decisions file. Leave it out if the config has none.
  - To start on a branch that already has its production code, add `startAt: "tests"`: the loop skips implementation and begins with the test author.
  - To start on a branch that already has code and tests, such as an open PR, add `startAt: "review"`. For a PR, `baseRef` is the merge-base with the PR's base branch.

The path and ref values must be absolute.

It runs in the background. Tell Dan it has started, with the repo, branch, task id and decisions file, and wait for the completion notification.

## 3. Report the outcome

Report by the workflow's `outcome`:

- **approved:**
  - list the commits (`git log <baseRef>..HEAD --oneline`). By now these follow the code reviewer's commit plan, not the working commits. If `restructured` reports a failure, say so: the history was left as committed. Report `decisionsCommit` the same way;
  - say in one line what now works;
  - give the coverage result (`coverage.command`, `coverage.result`) and every line left uncovered, with its reason;
  - list the decisions triage recorded, each marked "decided by triage" so Dan can overrule any of them.
- **approved without final review:** same as approved. This is a normal outcome: say in one line that the last rework was not reviewed, and why. It got there one of two ways: both reviewers approved with non-blocking comments and triage picked the ones worth doing, or triage called every fix mechanical. List the fixes with triage's reasons, and the comments triage dropped as pedantry. A Sonnet scope check confirmed the rework changed only what the fixes called for. The loop never skips the review when a friction restructure changed production code after the last review.
- **settled by triage:** same as approved. Add that triage accepted or deferred every remaining finding, and list them with its reasons.
- **escalated:**
  - name the reason: an approach or behavior change, a friction claim that needs one, triage's trend call in review or in the friction loop (flapping or scope growing, with its evidence), or a backstop (6 review cycles, 4 friction rounds);
  - show the triage `escalationReport` in full. It is written for someone who hasn't seen the code, so don't shorten it;
  - add the commits made so far. If the decisions file is in the repo and has changes, say they are uncommitted;
  - stop and wait for Dan.
- **failed:** name the stage that died and what its last output said.

In every case:

- Say plainly whether the implementer's and the test author's verification passed. If anything failed, include its output.
- Summarize the friction loop from `frictionRounds`: how many rounds, and each claim in one line with its knot, `file:line` and ruling. Say so when there were none. Friction that ended in `restructure` or `delete` changed the code's shape before review, and Dan should be able to see where.

## 4. Update the tracker

Only when the task has a bead id:

- **Deferred findings:** file each finding whose last disposition is `defer` (across `cycles`) as a bead: `bd create --type=task --priority=3 --deps discovered-from:<task id> --title=<finding title> --description=<observation, risk and triage's reasoning, with file:line>`.
- **Deferred friction:** file each friction claim whose last ruling is `defer` (across `frictionRounds`) the same way. The title names the code and the knot; the description carries the claim's `why`, the contorted test, triage's reasoning, and the lines left uncovered because of it.
- List the new ids in the report.
- **Approved or settled:** `bd update <id> --append-notes "Backend loop: <outcome> at <tip sha>, <n> review cycles, <m> friction rounds."` Leave the bead open and claimed: it closes when the branch merges. Give Dan the command (`bd close <id>`) for then.
- **Escalated:** `bd update <id> --append-notes "Backend loop escalated: <headline>"` and `bd label add <id> human`, so it shows in `bd human list`.
- **Failed:** append the failed stage to the notes; leave the claim so Dan can see the work started.

## Never

- Never push, open PRs or post anywhere.
- Never run `bd dolt push` or other tracker sync; local bead updates are the whole tracker footprint.
