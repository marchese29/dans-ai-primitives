---
name: implement-review-loop
description: Implement a change, then loop through review, triage and rework until the reviewer approves or triage escalates to Dan. Use when Dan says "/dans-ai-primitives:implement-review-loop" or asks to implement something "with the review loop". Takes a beads (bd) issue id or a free-text task. Works in any language: checks, commit format and branch naming come from the repo's `.claude/review-loop.md`. Ends with local commits and never pushes.
argument-hint: <bead id or task> [repo path]
---

# Dan's implement-review loop

Running this skill is Dan's opt-in to the Workflow tool for this run.

The loop has three roles, defined as agents:

- `loop-implementer` (Sonnet) writes the code.
- `senior-reviewer` (Opus) reviews it against Dan's rubric.
- `review-triage` (Fable) decides what to do with each finding.

The loop lives in `workflow.js`, next to this file.

The code rubric, `${CLAUDE_PLUGIN_ROOT}/rubrics/code-rubric.md`, is the core of the loop. It sets out Dan's review taste: what good looks like, and the smells that point to deeper problems. The reviewer reviews by it, and triage judges findings by it. To change what the loop cares about, edit that file. Language-specific wording for one repo goes in that repo's config instead.

## The repo config

Everything repo-specific lives in `<repo>/.claude/review-loop.md`, which every agent reads. The template, `${CLAUDE_PLUGIN_ROOT}/templates/review-loop.md`, lists its sections:

- **Checks:** scoped checks (on changed files) and end gates (what CI runs).
- **Commits:** subject format and required trailers.
- **Branches:** the naming pattern.
- **Decisions file:** the default path.
- **Never commit:** paths that must stay out of commits.
- **Rubric notes:** how the rubric's smells read in this repo's language.
- **Tool notes** and **related repos**, if any.

If the repo has no config, the loop still runs: agents take checks from CI config and the commit format from history, and add no trailers. Tell Dan the config is missing and offer to write one from the template.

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
- `args`: `{ repo, baseRef, defaultBranch, taskId, task, decisionsPath, rubricPath, configPath }`.
  - `rubricPath` is `${CLAUDE_PLUGIN_ROOT}/rubrics/code-rubric.md`. `configPath` is the repo config, or `""` if there is none.
  - `settledPaths` lists the files named in the config's **Settled records** section, as absolute paths, highest precedence first. The reviewer, triage and implementer treat them as binding, above the decisions file. Leave it out if the config has none.
  - **Light track:** if Dan asks for a light run (or the bead has a `review:light` label), use `${CLAUDE_SKILL_DIR}/light.js` instead, with `{ repo, baseRef, defaultBranch, taskId, task, configPath, settledPaths, decisionsPath }`. Sonnet implements and Opus does one plain review (criteria, bugs, settled records; no rubric), with up to two reworks. No triage, no history restructuring, no decisions entries. If it returns `promote`, tell Dan why and run `workflow.js` with `startAt: "review"` on the same branch.
  - To run the loop on a branch that's already implemented, such as an open PR, add `startAt: "review"`. For a PR, `baseRef` is the merge-base with the PR's base branch.

The path and ref values must be absolute.

It runs in the background. Tell Dan it has started, with the repo, branch, task id and decisions file, and wait for the completion notification.

## 3. Report the outcome

Report by the workflow's `outcome`:

- **approved:**
  - list the commits (`git log <baseRef>..HEAD --oneline`). By now these follow the reviewer's commit plan, not the implementer's working commits. If `restructured` reports a failure, say so: the history was left as committed. Report `decisionsCommit` the same way;
  - say in one line what now works;
  - list the decisions triage recorded, each marked "decided by triage" so Dan can overrule any of them.
- **approved without final review:** same as approved. Say plainly that the last rework was not reviewed. It got there one of two ways: the reviewer approved with non-blocking comments and triage picked the ones worth doing, or triage called every fix mechanical. List the fixes with triage's reasons, and the comments triage dropped as pedantry. A Sonnet scope check confirmed the rework changed only what the fixes called for; when it finds anything else, the loop reviews as usual instead.
- **settled by triage:** same as approved. Add that triage accepted or deferred every remaining finding, and list them with its reasons.
- **escalated:**
  - name the reason: an approach or behavior change, triage's trend call (flapping or scope growing, with its evidence), or the cycle backstop;
  - show the triage `escalationReport` in full. It is written for someone who hasn't seen the code, so don't shorten it;
  - add the commits made so far. If the decisions file is in the repo and has changes, say they are uncommitted;
  - stop and wait for Dan.
- **failed:** name the stage that died and what its last output said.

In every case, say plainly whether the implementer's verification passed. If anything failed, include its output.

## 4. Update the tracker

Only when the task has a bead id:

- **Deferred findings:** file each finding whose last disposition is `defer` (across `cycles`) as a bead: `bd create --type=task --priority=3 --deps discovered-from:<task id> --title=<finding title> --description=<observation, risk and triage's reasoning, with file:line>`. List the new ids in the report.
- **Approved or settled:** `bd update <id> --append-notes "Review loop: <outcome> at <tip sha>, <n> cycles."` Leave the bead open and claimed: it closes when the branch merges. Give Dan the command (`bd close <id>`) for then.
- **Escalated:** `bd update <id> --append-notes "Review loop escalated: <headline>"` and `bd label add <id> human`, so it shows in `bd human list`.
- **Failed:** append the failed stage to the notes; leave the claim so Dan can see the work started.

## Never

- Never push, open PRs or post anywhere.
- Never run `bd dolt push` or other tracker sync; local bead updates are the whole tracker footprint.
