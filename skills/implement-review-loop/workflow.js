export const meta = {
  name: "implement-review-loop",
  description:
    "Implement a change, then review, triage and rework until approved or escalated",
  whenToUse:
    "Started by the implement-review-loop skill, which supplies args",
  phases: [
    { title: "Implement", detail: "local commits only", model: "sonnet" },
    {
      title: "Review",
      detail: "whole diff, prior outcome carried forward",
      model: "opus",
    },
    {
      title: "Triage",
      detail: "dispositions, reconcile with reviewer, record decisions",
      model: "fable",
    },
    {
      title: "Commits",
      detail: "reshape history to the reviewer's commit plan",
      model: "sonnet",
    },
  ],
};

// args: { repo, baseRef, defaultBranch, taskId, task, decisionsPath, rubricPath, configPath?, settledPaths?, startAt? }
// taskId is the tracker's id for the task (a bead id), or "none" for a free-text task.
// configPath is the repo's review-loop config; empty when the repo has none.
// settledPaths lists records of settled decisions (design docs, plans), highest precedence first.
const {
  repo,
  baseRef,
  defaultBranch,
  taskId,
  task,
  decisionsPath,
  rubricPath,
  configPath,
  settledPaths = [],
  startAt,
} = args;
// A cost backstop only; triage's trend call decides when the loop stops converging.
const MAX_CYCLES = 6;
const MAX_RECONCILE_ROUNDS = 2;

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["approve", "approve with comments", "rework"],
    },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description:
              "stable short id, e.g. F1; reuse ids of carried-forward findings",
          },
          title: { type: "string" },
          smell: { type: "string" },
          refs: { type: "string" },
          observation: { type: "string" },
          risk: { type: "string" },
          question: { type: "string" },
          blocking: {
            type: "boolean",
            description:
              "true when you would hold the PR for it; false for a comment worth leaving but not worth another round",
          },
        },
        required: [
          "id",
          "title",
          "smell",
          "refs",
          "observation",
          "risk",
          "question",
          "blocking",
        ],
      },
    },
    commitPlan: {
      type: "array",
      description:
        "how a reviewer would want the branch's history to read, for the code as it stands now",
      items: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description:
              "commit subject in the repo config's format (or the repo's history), with the task id when the format calls for one",
          },
          contents: {
            type: "string",
            description:
              "which changes belong in it: files, or hunks where a file splits across commits",
          },
        },
        required: ["message", "contents"],
      },
    },
  },
  required: ["verdict", "summary", "findings", "commitPlan"],
};

const TRIAGE_SCHEMA = {
  type: "object",
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          findingId: { type: "string" },
          disposition: {
            type: "string",
            enum: ["fix", "accept", "defer", "pushback", "escalate"],
          },
          reasoning: { type: "string" },
          instruction: {
            type: "string",
            description: "for fix: what the implementer should do",
          },
          argument: {
            type: "string",
            description: "for pushback: the case to put to the reviewer",
          },
          mechanical: {
            type: "boolean",
            description:
              "for fix: fully specified, and no behavior change or only a trivially local one",
          },
        },
        required: ["findingId", "disposition", "reasoning"],
      },
    },
    trend: {
      type: "string",
      enum: ["converging", "flapping", "scope growing"],
      description: "where the loop is heading, judged across all cycles so far",
    },
    trendEvidence: { type: "string" },
    skipFinalReview: {
      type: "boolean",
      description:
        "true when every fix is mechanical, so the branch is approved after this rework without another review",
    },
    freshReview: { type: "boolean" },
    decisionsRecorded: { type: "boolean" },
    escalationReport: {
      type: "string",
      description: "markdown, only when something is escalated",
    },
  },
  required: [
    "decisions",
    "trend",
    "trendEvidence",
    "freshReview",
    "decisionsRecorded",
  ],
};

const RECONCILE_SCHEMA = {
  type: "object",
  properties: {
    replies: {
      type: "array",
      items: {
        type: "object",
        properties: {
          findingId: { type: "string" },
          stance: { type: "string", enum: ["concede", "hold", "revise"] },
          reply: { type: "string" },
        },
        required: ["findingId", "stance", "reply"],
      },
    },
  },
  required: ["replies"],
};

const setting = `Repo: ${repo} (current branch; default branch ${defaultBranch}). Task id: ${taskId}. Decisions file: ${decisionsPath}.
Rubric: ${rubricPath}. Repo config: ${configPath ? `${configPath} (its checks, commit format and rules override your defaults)` : "none; take checks and commit format from the repo's CI config and history"}.${
  settledPaths.length
    ? `
Settled records, binding, highest precedence first, all above the decisions file: ${settledPaths.join(", ")}. Read them before the code. Code that contradicts one is a blocking finding that cites the section; triage fixes it toward the record or escalates it, and never accepts, defers or records a decision against it. Where the records are silent on something the change had to decide, the reviewer notes it as a non-blocking "design gap" finding.`
    : ""
}`;
const diffCmd = `git -C ${repo} diff ${baseRef}...HEAD (commits: git -C ${repo} log ${baseRef}..HEAD)`;

const reviewPrompt = (history) => `${setting}
Review the whole branch diff: ${diffCmd}.
The task being implemented:
---
${task}
---
${
  history.length
    ? `Prior review outcome (carry it forward; do not start fresh-eyed). Each finding with its triage disposition:
${JSON.stringify(history, null, 2)}
Check each "fix" landed as instructed and keep its id. Do not re-raise accept/defer items unless the new code makes them wrong.
Raise a new finding only for behavior, correctness or a rubric smell. Do not raise wording or naming nits on lines the last rework just wrote: if one matters, put it in the check of the fix it belongs to.`
    : "This is a fresh-eyed review."
}
Apply the decisions file if it exists. Mark each finding blocking or not. Verdict "approve" when nothing remains worth changing, "approve with comments" when every finding is non-blocking, and "rework" when any is blocking.
Also give a commitPlan, covering only the commits that can still be rewritten: those after the newest pushed commit or merge commit, whichever is later. If there are none, return an empty commitPlan. The plan is how that part of the history should read, ignoring how the work was actually committed. Each commit is one change a reviewer can understand on its own, in an order where each builds on the last. Follow the repo's history for granularity (git log on ${defaultBranch}). Fewer is better: a fix and its follow-ups are one commit, and tests go with the code they test.`;

const triagePrompt = (review, history, reconcile, cycle) => `${setting}
This is review cycle ${cycle}.
The task:
---
${task}
---
Review to triage:
${JSON.stringify(review, null, 2)}
${history.length ? `Earlier cycles (review findings and your dispositions):\n${JSON.stringify(history, null, 2)}` : ""}
${
  reconcile
    ? `You pushed back on some findings; the reviewer replied:
${JSON.stringify(reconcile.replies, null, 2)}
Your previous dispositions: ${JSON.stringify(reconcile.previous, null, 2)}
${reconcile.final ? "This is the final round: no pushback disposition is allowed now. Settle each yourself." : "Push back again only where the reply misses your point."}`
    : ""
}
Implementation so far: ${diffCmd}.
${
  review.verdict === "approve with comments"
    ? `The reviewer approved with non-blocking comments. For each, decide whether it is worth the implementer's time (fix) or crosses into pedantry (accept, saying why). Don't push back: the reviewer already approved. Your fixes are applied without another review, after a scope check.\n`
    : ""
}Judge the trend across all cycles and give your evidence. If it is "flapping" or "scope growing", write the escalationReport. Set skipFinalReview only when every fix is mechanical.
Record decisions in the decisions file only when no pushback remains and nothing is escalated; set decisionsRecorded accordingly. If you escalate, write the escalationReport.`;

const reconcilePrompt = (review, pushbacks) => `${setting}
You reviewed this branch (${diffCmd}). Your review:
${JSON.stringify(review, null, 2)}
Triage pushed back on these findings:
${JSON.stringify(pushbacks, null, 2)}
For each, verify triage's argument against the code and reply: concede (drop it), hold (it stands, say why), or revise (restate it narrower).`;

const implementPrompt = () => `${setting}
Implement this task on the current branch:
---
${task}
---
Read the decisions file first if it exists.`;

const reworkPrompt = (fixes) => `${setting}
Rework pass. Implement these fix instructions, plus what your lane says they make necessary, committing them however reads best (the history is rewritten after approval):
${JSON.stringify(fixes, null, 2)}
Read the decisions file first. Before you change anything, record git rev-parse HEAD, and start your final message with "Start: <that sha>".`;

const SCOPE_SCHEMA = {
  type: "object",
  properties: {
    inScope: { type: "boolean" },
    outOfScope: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ref: { type: "string", description: "file:line" },
          change: { type: "string" },
        },
        required: ["ref", "change"],
      },
    },
  },
  required: ["inScope", "outOfScope"],
};

const scopeCheckPrompt = (fixes, report) => `${setting}
Read-only check: never edit, commit or push. A rework pass was told to implement these fix instructions, plus what they make necessary:
${JSON.stringify(fixes, null, 2)}
Its report (its first line names the commit it started from):
---
${report}
---
Diff the rework: git -C ${repo} diff <start sha>..HEAD. List every change the instructions don't call for, such as a different argument, an extra caller touched, or changed behavior elsewhere. Supporting edits an instruction implies (imports, types, test fixtures, lint fixes) are in scope. So are the consequences of the rework's own change: specs for behavior it added or changed, comments it made stale, code it left unused, and diff noise it removed. These count only when listed under the report's "Done beyond the instructions". inScope is true only when the list is empty.`;

const restructurePrompt = (plan) => `${setting}
The branch is approved. Rewrite its local history to match this commit plan:
${JSON.stringify(plan, null, 2)}
If work landed after the plan was written, fold it into the planned commit that owns the code. If two planned commits can't be separated and still build, merge them and say so.
1. Record the approved tip: git rev-parse HEAD.
2. Only commits after ${baseRef} that are on no remote may be rewritten (check with git branch -r --contains). If any of them are already pushed, rewrite only the commits after the last pushed one, and say so; never anything that would need a force push. Never rewrite or flatten a merge commit: start after the newest merge commit or pushed commit, whichever is later, and plan only the commits after it.
3. git reset --soft to that point, then git reset to unstage, and build each planned commit in order. Stage files with git add <paths>; to split a file across commits, stage hunks with git diff <file> > patch, edit the patch, git apply --cached patch. No interactive git.
4. Verify git diff <approved tip> HEAD is empty. If it isn't, git reset --hard <approved tip> and report the failure.
The decisions file is uncommitted triage output, not part of the plan. If it is inside the repo, copy it outside the repo before step 3 and restore it after step 4, so a hard reset can't lose it. Never stage it in a planned commit.
Report the new git log ${baseRef}..HEAD --oneline and the approved tip SHA.`;

const decisionsCommitPrompt = () => `${setting}
The branch is approved and its history is final. If the decisions file is inside the repo and has uncommitted changes, commit only that file, as one commit on top, in the repo's commit format (for example "docs: record review decisions for ${taskId}"). Touch nothing else. If it is outside the repo or unchanged, do nothing and say so.
Report the commit SHA, or why there is none.`;

const history = [];
const cycles = [];

// A decisions file kept in the repo is committed once, after the history is final.
const decisionsInRepo = decisionsPath.startsWith(`${repo.replace(/\/$/, "")}/`);

// The tree is final once approved or settled; only the history gets reshaped.
const finish = async (result) => {
  let restructured = "nothing to restructure";
  if (result.review.commitPlan.length) {
    restructured =
      (await agent(restructurePrompt(result.review.commitPlan), {
        label: "restructure commits",
        phase: "Commits",
        agentType: "dans-ai-primitives:loop-implementer",
      })) || "failed: history left as committed";
  }
  if (!decisionsInRepo) return { ...result, restructured };
  const decisionsCommit =
    (await agent(decisionsCommitPrompt(), {
      label: "commit decisions",
      phase: "Commits",
      agentType: "dans-ai-primitives:loop-implementer",
    })) || "failed: decisions file left uncommitted";
  return { ...result, restructured, decisionsCommit };
};

// startAt: "review" runs the loop on a branch that is already implemented.
let implReport =
  "Already implemented before this run; the loop started at review.";
if (startAt !== "review") {
  phase("Implement");
  implReport = await agent(implementPrompt(), {
    label: "implement",
    phase: "Implement",
    agentType: "dans-ai-primitives:loop-implementer",
  });
  if (!implReport) return { outcome: "failed", stage: "implement" };
}

let fresh = true;
for (let cycle = 1; ; cycle++) {
  const review = await agent(reviewPrompt(fresh ? [] : history), {
    label: `review ${cycle}${fresh ? " (fresh)" : ""}`,
    phase: "Review",
    agentType: "dans-ai-primitives:senior-reviewer",
    schema: REVIEW_SCHEMA,
  });
  if (!review)
    return { outcome: "failed", stage: `review ${cycle}`, cycles, implReport };
  if (review.verdict === "approve") {
    return finish({ outcome: "approved", cycle, review, cycles, implReport });
  }
  if (cycle > MAX_CYCLES) {
    const esc = await agent(
      `${triagePrompt(review, history, null, cycle)}
The loop has hit its backstop of ${MAX_CYCLES} rework cycles without approval. Escalate: explain in escalationReport why it is not converging and what approach change might fix it.`,
      {
        label: "triage (not converging)",
        phase: "Triage",
        agentType: "dans-ai-primitives:review-triage",
        schema: TRIAGE_SCHEMA,
      },
    );
    return {
      outcome: "escalated",
      reason: "not converging",
      review,
      triage: esc,
      cycles,
      implReport,
    };
  }

  let triage = await agent(triagePrompt(review, history, null, cycle), {
    label: `triage ${cycle}`,
    phase: "Triage",
    agentType: "dans-ai-primitives:review-triage",
    schema: TRIAGE_SCHEMA,
  });
  if (!triage)
    return {
      outcome: "failed",
      stage: `triage ${cycle}`,
      review,
      cycles,
      implReport,
    };
  for (let round = 1; round <= MAX_RECONCILE_ROUNDS; round++) {
    const pushbacks = triage.decisions.filter(
      (d) => d.disposition === "pushback",
    );
    if (
      !pushbacks.length ||
      triage.decisions.some((d) => d.disposition === "escalate")
    )
      break;
    const reconcile = await agent(reconcilePrompt(review, pushbacks), {
      label: `reconcile ${cycle}.${round}`,
      phase: "Triage",
      agentType: "dans-ai-primitives:senior-reviewer",
      schema: RECONCILE_SCHEMA,
    });
    triage = await agent(
      triagePrompt(
        review,
        history,
        {
          replies: reconcile ? reconcile.replies : [],
          previous: triage.decisions,
          final: round === MAX_RECONCILE_ROUNDS,
        },
        cycle,
      ),
      {
        label: `triage ${cycle}.${round}`,
        phase: "Triage",
        agentType: "dans-ai-primitives:review-triage",
        schema: TRIAGE_SCHEMA,
      },
    );
    if (!triage)
      return {
        outcome: "failed",
        stage: `triage ${cycle}.${round}`,
        review,
        cycles,
        implReport,
      };
  }

  cycles.push({ cycle, review, triage });
  if (triage.trend !== "converging") {
    return {
      outcome: "escalated",
      reason: `not converging: ${triage.trend}`,
      review,
      triage,
      cycles,
      implReport,
    };
  }
  if (triage.decisions.some((d) => d.disposition === "escalate")) {
    return {
      outcome: "escalated",
      reason: "approach or behavior change",
      review,
      triage,
      cycles,
      implReport,
    };
  }
  const fixes = triage.decisions.filter((d) => d.disposition === "fix");
  // Carry each finding forward once, under its latest review and disposition.
  for (const f of review.findings) {
    const entry = {
      ...f,
      triage: triage.decisions.find((d) => d.findingId === f.id) || null,
    };
    const i = history.findIndex((h) => h.id === f.id);
    if (i === -1) history.push(entry);
    else history[i] = entry;
  }
  const commentsOnly = review.verdict === "approve with comments";
  if (!fixes.length) {
    return finish({
      outcome: commentsOnly ? "approved" : "settled by triage",
      cycle,
      review,
      triage,
      cycles,
      implReport,
    });
  }
  fresh = triage.freshReview;
  log(
    `cycle ${cycle}: ${fixes.length} fix(es) to the implementer${fresh ? ", fresh review next" : ""}`,
  );
  implReport = await agent(reworkPrompt(fixes), {
    label: `rework ${cycle}`,
    phase: "Implement",
    agentType: "dans-ai-primitives:loop-implementer",
  });
  if (!implReport)
    return {
      outcome: "failed",
      stage: `rework ${cycle}`,
      review,
      triage,
      cycles,
    };
  const allMechanical = fixes.every((d) => d.mechanical);
  if (commentsOnly || (triage.skipFinalReview && allMechanical)) {
    // An unreviewed rework must still do only what it was told.
    const scope = await agent(scopeCheckPrompt(fixes, implReport), {
      label: `scope check ${cycle}`,
      phase: "Review",
      model: "sonnet",
      schema: SCOPE_SCHEMA,
    });
    if (scope && scope.inScope) {
      log(
        `cycle ${cycle}: ${commentsOnly ? "comments applied" : "every fix mechanical"} and in scope, final review skipped`,
      );
      return finish({
        outcome: "approved without final review",
        cycle,
        review,
        triage,
        scope,
        cycles,
        implReport,
      });
    }
    log(
      `cycle ${cycle}: ${scope ? "rework went out of scope" : "scope check failed"}, reviewing`,
    );
  }
  if (fresh) history.length = 0;
}
