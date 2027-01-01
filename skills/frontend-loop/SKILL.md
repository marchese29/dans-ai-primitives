---
name: frontend-loop
description: Implement a frontend change, have a separate test author write its unit tests (sending test friction back to the code first), then review code, tests and the running app at each screen size in parallel until every reviewer approves or triage escalates to Dan. Use when Dan says "/dans-ai-primitives:frontend-loop" or asks to build something "with the frontend loop". Takes a beads (bd) issue id or a free-text task that names its wireframe boards and screen sizes. Checks, commit format, the style file and how to start the app come from the repo's `.claude/review-loop.md`. Ends with local commits and a screenshot pack, and never pushes.
argument-hint: <bead id or task> [repo path]
---

# Dan's frontend loop

Running this skill is Dan's opt-in to the Workflow tool for this run.

This is the `backend-loop` adapted for frontend work. Its shape is the same. What changes: something in the loop runs the app and looks at it, and matters of taste stay in the repo, where a reviewer can cite them. The loop has six roles, defined as agents:

- `loop-implementer` (Sonnet) writes the production code, and no unit tests. It keeps state logic apart from the components.
- `test-author` (Sonnet) reads the code and writes every unit test. It never edits production code.
- `senior-reviewer` (Opus) reviews the code against Dan's code rubric and the frontend rubric.
- `test-reviewer` (Opus) reviews the tests against Dan's test rubric and the frontend rubric.
- `behavior-reviewer` (Opus) runs the app and drives the story's flows at one screen size, against the story's boards and the repo's style file. One runs per size. It is read-only.
- `review-triage` (Fable) rules on friction claims and decides what to do with each review finding.

The loop lives in `workflow.js`, next to this file. It runs in this order:

1. **Implement.** Production code only. Before handing off, the implementer checks that the app builds, loads at the story's sizes and is not plainly broken, and no more. It does not click through the app: verifying the UI is the reviewers' job.
2. **Tests, with the friction loop.** The same as the backend loop, with one more knot: a rule that can only be tested by rendering a component. That means logic is tangled into the view, so it goes back to the code as friction. Triage rules on each claim: `restructure` or `delete` (the implementer changes the code), `write` (the claim is rejected; the author may appeal once), `defer` or `escalate`. Friction is settled before any review starts.
3. **Review.** The code reviewer, the test reviewer and one behavior reviewer per size all run in parallel, and triage waits for all of them. Each behavior reviewer runs the app against the real server with seed data (the fake server only for states the real one can't be pushed into), and takes screenshots. The first cycle is a full pass; after a rework it re-checks only what the fixes touched, plus its own earlier findings.
4. **Triage and rework.** Triage gives each fix one owner. The implementer takes the code fixes, then the test author always runs again, because tests follow the code.
5. **Commits.** The history is reshaped to the code reviewer's commit plan.

Three rubrics drive it:

- The code rubric is `${CLAUDE_PLUGIN_ROOT}/rubrics/code-rubric.md`.
- The test rubric is `${CLAUDE_PLUGIN_ROOT}/rubrics/test-rubric.md`.
- The frontend rubric is `${CLAUDE_PLUGIN_ROOT}/rubrics/frontend-rubric.md`. It covers only what the other two don't: the smells that show up because there is a screen involved.

The rubrics are common to every repo and are not configurable. To change what the loop cares about, edit those files.

## Taste, and the look check

Taste is never in a rubric. What the app looks like and how it moves is the repo's call, and it lives in the repo's style file, which the repo config points to. Two rules follow:

- **A finding about look has to cite the style file.** Triage sends a look finding to rework only when it cites an entry there. One that cites none is not reworked and not argued. It becomes a **look note** in the final report, for Dan.
- **The look check is outside the loop.** The loop never waits on a person. It ends with commits and a screenshot pack, so Dan can look whenever the surrounding process asks him to: every story at first, then less often. When Dan rejects a look, the answer goes into the repo's style file as a note, where the next reviewer can cite it. That edit is Dan's, not this loop's.

Two more things this loop never does:

- **It never changes the backend.** A finding or a friction claim that needs a server change is escalated. So is a task that can't be done without one.
- **It commits no browser or end-to-end tests.** They are this loop's version of integration tests: not us, not yet. The behavior reviewers' driver scripts are throwaway and stay outside the repo.

## The repo config

The repo config is the same file the other loops read: `<repo>/.claude/review-loop.md`. The template is `${CLAUDE_PLUGIN_ROOT}/templates/review-loop.md`. This loop also reads two optional sections:

- **Unit tests:** the coverage command and the repo's layers. The bar is set by the test rubric and is not configurable: 100% line coverage of code that matters, and 100% branch coverage as a goal held without pedantry.
- **Frontend:** the style file, the default sizes, how to start the app and the server with seed data, how to start the fake server if there is one, the base URL, and how several instances run side by side.

The mechanical checks (type check, lint, build) come from the config's **Checks** section, so no reviewer spends judgment on them.

If the repo has no config, the loop still runs: agents take checks from CI config and the commit format from history, and add no trailers. Tell Dan the config is missing and offer to write one from the template. If the config has no Frontend section, tell Dan before starting: the behavior reviewers have no start commands, and will most likely fail to run the app.

## 1. Gather inputs

- **Repo:** the given path, or the current directory. It must be a git checkout. Read its config (above).
- **Task:**
  - If the argument is a bead id (`bd show <id> --json` succeeds in the repo), use the bead as the task. Build the task text from its title, description, acceptance criteria, design and notes, plus the parent epic's title and description for context.
    - If the bead is closed, or is blocked by an open bead (`bd show` lists its dependencies), stop and tell Dan.
    - Claim it: `bd update <id> --claim`.
  - Otherwise, use the argument as the task text. If the repo uses beads (it has a `.beads/` folder), file it first: `bd create --type=task --title=... --description=<the task text>`, then claim it, so the run and its follow-ups have an id. Without beads, the task id is `none`.
- **Story inputs,** read from the task. Never invent them.
  - **Boards:** the wireframe boards and references the task names, as text (names, paths or links, with what each is). If it names none, pass `""` and tell Dan: the behavior reviewers then have only the task text and the style file to judge against.
  - **Sizes:** the screen sizes the task names, each as `{ name, width, height }`, with `sizesSource: "task"`. A story keeps to one class of form factor; if the task names sizes from more than one, tell Dan before starting and run them all.
    - If the task names none, use the config's default sizes, with `sizesSource: "config"`.
    - If the config has none either, pass `sizes: []` and `sizesSource: "none"`. The loop then skips the behavior review, logs why, and returns `behaviorSkipped`. Tell Dan before starting, and again in the report.
  - **Style file:** the path from the config's Frontend section, absolute, or `""` if there is none. Without one, every look finding becomes a look note.
- **Screenshot directory:** a new, empty directory outside the repo, for example `<system temp dir>/frontend-loop/<task id>-<short-slug>`. If it already exists with files in it, pick another name. Create it.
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
- `args`: `{ repo, baseRef, defaultBranch, taskId, task, decisionsPath, rubricPath, testRubricPath, frontendRubricPath, configPath, stylePath, boards, sizes, sizesSource, shotsDir }`.
  - `rubricPath` is `${CLAUDE_PLUGIN_ROOT}/rubrics/code-rubric.md`. `testRubricPath` is `${CLAUDE_PLUGIN_ROOT}/rubrics/test-rubric.md`. `frontendRubricPath` is `${CLAUDE_PLUGIN_ROOT}/rubrics/frontend-rubric.md`. `configPath` is the repo config, or `""` if there is none.
  - `stylePath`, `boards`, `sizes` and `sizesSource` are the story inputs above. `shotsDir` is the screenshot directory.
  - `settledPaths` lists the files named in the config's **Settled records** section, as absolute paths, highest precedence first. Every agent treats them as binding, above the decisions file. Leave it out if the config has none.
  - To start on a branch that already has its production code, add `startAt: "tests"`: the loop skips implementation and begins with the test author.
  - To start on a branch that already has code and tests, such as an open PR, add `startAt: "review"`. For a PR, `baseRef` is the merge-base with the PR's base branch.

The path and ref values must be absolute.

It runs in the background. Tell Dan it has started, with the repo, branch, task id, decisions file, sizes (and where they came from) and screenshot directory, and wait for the completion notification.

## 3. Report the outcome

Report by the workflow's `outcome`:

- **approved:**
  - list the commits (`git log <baseRef>..HEAD --oneline`). By now these follow the code reviewer's commit plan, not the working commits. If `restructured` reports a failure, say so: the history was left as committed. Report `decisionsCommit` the same way;
  - say in one line what now works;
  - give the coverage result (`coverage.command`, `coverage.result`) and every line left uncovered, with its reason;
  - list the decisions triage recorded, each marked "decided by triage" so Dan can overrule any of them.
- **approved without final review:** same as approved. This is a normal outcome: say in one line that the last rework was not reviewed, and why. It got there one of two ways: every reviewer approved with non-blocking comments and triage picked the ones worth doing, or triage called every fix mechanical. List the fixes with triage's reasons, and the comments triage dropped as pedantry. A Sonnet scope check confirmed the rework changed only what the fixes called for. The loop never skips the review when a friction restructure changed production code after the last review, or when any fix answered a behavior finding. Say that the screenshot pack predates this last rework.
- **settled by triage:** same as approved. Add that triage accepted or deferred every remaining finding, or turned it into a look note, and list them with its reasons.
- **escalated:**
  - name the reason: an approach or behavior change, a server change this loop won't make, an under-specified story, a friction claim that needs one of those, triage's trend call in review or in the friction loop (flapping or scope growing, with its evidence), or a backstop (6 review cycles, 4 friction rounds);
  - show the triage `escalationReport` in full. It is written for someone who hasn't seen the code, so don't shorten it;
  - add the commits made so far. If the decisions file is in the repo and has changes, say they are uncommitted;
  - stop and wait for Dan.
- **failed:** name the stage that died and what its last output said. When `blocked` is set, a behavior reviewer could not run the app for a reason that isn't the branch's code: show its text in full. It usually means the config's Frontend section is missing or wrong.

In every case:

- Say plainly whether the implementer's and the test author's verification passed, including the implementer's check that the app builds and loads at the story's sizes. If anything failed, include its output.
- If `implReport` has a "Server change needed" section, show it. Nobody in this loop acted on it.
- Summarize the friction loop from `frictionRounds`: how many rounds, and each claim in one line with its knot, `file:line` and ruling. Say so when there were none. Friction that ended in `restructure` or `delete` changed the code's shape before review, and Dan should be able to see where.
- **Sizes.** Say which sizes the behavior review ran at and where they came from (`sizes`, `sizesSource`). If `behaviorSkipped` is set, say plainly that nobody ran the app, and why.
- **Screenshot pack.** Always include it, under its own heading, from `screenshotPack`: for each size, the screenshot paths with what each shows, full pass first, then the re-checks by cycle. A re-check's screenshot of a screen replaces the earlier one of the same screen. This is what Dan uses for the look check, so list paths in full and don't summarize them away. If there are none, say so.
- **Look notes.** Always include a "Look notes" heading, from `lookNotes`: each finding about look that cited no style-file entry, with the size, what was seen, the screenshot paths and triage's reasoning. Nothing was done about them. Say "None" when there are none.

## 4. Update the tracker

Only when the task has a bead id:

- **Deferred findings:** file each finding whose last disposition is `defer` (across `cycles`) as a bead: `bd create --type=task --priority=3 --deps discovered-from:<task id> --title=<finding title> --description=<observation, risk and triage's reasoning, with file:line>`.
- **Deferred friction:** file each friction claim whose last ruling is `defer` (across `frictionRounds`) the same way. The title names the code and the knot; the description carries the claim's `why`, the contorted test, triage's reasoning, and the lines left uncovered because of it.
- List the new ids in the report.
- **Look notes get no bead.** They are Dan's to read and decide on.
- **Approved or settled:** `bd update <id> --append-notes "Frontend loop: <outcome> at <tip sha>, <n> review cycles, <m> friction rounds, <k> look notes. Screenshots: <screenshot directory>."` Leave the bead open and claimed: it closes when the branch merges. Give Dan the command (`bd close <id>`) for then.
- **Escalated:** `bd update <id> --append-notes "Frontend loop escalated: <headline>"` and `bd label add <id> human`, so it shows in `bd human list`.
- **Failed:** append the failed stage to the notes; leave the claim so Dan can see the work started.

## Never

- Never push, open PRs or post anywhere.
- Never run `bd dolt push` or other tracker sync; local bead updates are the whole tracker footprint.
- Never edit a rubric or the repo's style file as part of a run.
- Never wait on Dan for a look check, and never ask him for one: report the screenshot pack and the look notes, and stop.
