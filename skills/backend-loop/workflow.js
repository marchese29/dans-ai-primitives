export const meta = {
  name: "backend-loop",
  description:
    "Implement, write unit tests with a friction loop, then review code and tests in parallel until approved or escalated",
  whenToUse: "Started by the backend-loop skill, which supplies args",
  phases: [
    {
      title: "Implement",
      detail: "production code only, local commits",
      model: "sonnet",
    },
    {
      title: "Tests",
      detail: "unit tests, or friction claims against the code",
      model: "sonnet",
    },
    {
      title: "Friction",
      detail: "triage rules on each friction claim",
      model: "fable",
    },
    {
      title: "Review",
      detail: "code and tests reviewed in parallel",
      model: "opus",
    },
    {
      title: "Triage",
      detail: "dispositions and owners, reconcile, record decisions",
      model: "fable",
    },
    {
      title: "Commits",
      detail: "reshape history to the code reviewer's commit plan",
      model: "sonnet",
    },
  ],
};

// args: { repo, baseRef, defaultBranch, taskId, task, decisionsPath, rubricPath, testRubricPath, configPath?, settledPaths?, startAt? }
// taskId is the tracker's id for the task (a bead id), or "none" for a free-text task.
// rubricPath is the code rubric; testRubricPath is the unit-test rubric.
// configPath is the repo's review-loop config; empty when the repo has none.
// settledPaths lists records of settled decisions (design docs, plans), highest precedence first.
// startAt: "tests" skips implementation; "review" skips implementation and test writing.
const {
  repo,
  baseRef,
  defaultBranch,
  taskId,
  task,
  decisionsPath,
  rubricPath,
  testRubricPath,
  configPath,
  settledPaths = [],
  startAt,
} = args;
// Cost backstops only; triage's trend calls decide when a loop stops converging.
const MAX_CYCLES = 6;
const MAX_FRICTION_ROUNDS = 4;
const MAX_RECONCILE_ROUNDS = 2;

const FINDINGS = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description:
          "stable short id, e.g. F1; reuse ids of carried-forward findings exactly as given",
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
};
const VERDICT = {
  type: "string",
  enum: ["approve", "approve with comments", "rework"],
};

const CODE_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: VERDICT,
    summary: { type: "string" },
    findings: FINDINGS,
    commitPlan: {
      type: "array",
      description:
        "how a reviewer would want the branch's history to read, for the code and tests as they stand now",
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

const TEST_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: VERDICT,
    summary: { type: "string" },
    findings: FINDINGS,
  },
  required: ["verdict", "summary", "findings"],
};

const AUTHOR_SCHEMA = {
  type: "object",
  properties: {
    summary: {
      type: "string",
      description:
        'starts with "Start: <sha>", then what was written or changed, by test file and commit, and the verification commands with their results',
    },
    claims: {
      type: "array",
      description: "friction claims; empty when every test could be written plainly",
      items: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description:
              "K1, K2, ...; continue after the highest id in the rulings so far",
          },
          refs: { type: "string", description: "file:line of the code" },
          knot: {
            type: "string",
            enum: [
              "mock past the neighbor",
              "reach into privates",
              "unreachable branch",
              "mock the data",
              "setup dwarfs the assertion",
              "wait on real time",
            ],
          },
          attemptedTest: {
            type: "string",
            description:
              "the contorted test you would have had to write; shown here, never committed",
          },
          why: {
            type: "string",
            description: "what about the code's structure causes the knot",
          },
        },
        required: ["id", "refs", "knot", "attemptedTest", "why"],
      },
    },
    coverage: {
      type: "object",
      properties: {
        command: { type: "string" },
        result: { type: "string" },
        uncovered: {
          type: "array",
          items: {
            type: "object",
            properties: {
              ref: { type: "string", description: "file:line or line range; for a branch, the line and which side was not taken" },
              reason: {
                type: "string",
                description:
                  "an open claim id, a deferred ruling, a suspected bug, plumbing/scaffolding the rubric says doesn't matter (say which), or, for a branch only, a side that decides nothing",
              },
            },
            required: ["ref", "reason"],
          },
        },
      },
      required: ["command", "result", "uncovered"],
    },
  },
  required: ["summary", "claims", "coverage"],
};

const APPEAL_SCHEMA = {
  type: "object",
  properties: {
    appeals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claimId: { type: "string" },
          appeal: {
            type: "boolean",
            description: "false accepts triage's ruling",
          },
          argument: {
            type: "string",
            description:
              "for an appeal: what in the code triage's reasoning missed",
          },
        },
        required: ["claimId", "appeal"],
      },
    },
  },
  required: ["appeals"],
};

const TREND = {
  type: "string",
  enum: ["converging", "flapping", "scope growing"],
  description: "where the loop is heading, judged across all rounds so far",
};

const FRICTION_SCHEMA = {
  type: "object",
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claimId: { type: "string" },
          disposition: {
            type: "string",
            enum: ["restructure", "delete", "write", "defer", "escalate"],
          },
          reasoning: { type: "string" },
          instruction: {
            type: "string",
            description:
              "restructure or delete: what the implementer should do. write: how the test can be written plainly",
          },
        },
        required: ["claimId", "disposition", "reasoning"],
      },
    },
    trend: TREND,
    trendEvidence: { type: "string" },
    escalationReport: {
      type: "string",
      description: "markdown, only when something is escalated",
    },
  },
  required: ["decisions", "trend", "trendEvidence"],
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
          owner: {
            type: "string",
            enum: ["implementer", "test author"],
            description:
              "for fix: implementer for production code, test author for tests",
          },
          instruction: {
            type: "string",
            description: "for fix: what the owner should do",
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
    trend: TREND,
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

const setting = `Repo: ${repo} (current branch; default branch ${defaultBranch}). Task id: ${taskId}. Decisions file: ${decisionsPath}.
Code rubric: ${rubricPath}. Test rubric: ${testRubricPath}. Repo config: ${configPath ? `${configPath} (its checks, commit format and rules override your defaults)` : "none; take checks and commit format from the repo's CI config and history"}.
This loop splits the work: the implementer writes production code and no unit tests, and a test author owns every unit test. Which code must be covered is defined by the test rubric ("code that matters"), never by config: judge it from the code. The config's "Unit tests" section, if it has one, gives the coverage command. The bar is fixed: 100% line coverage of code that matters, and 100% branch coverage as the goal, without pedantry about branches that decide nothing. Production code that only the tests would use is never added, except an injected clock. Integration tests are outside this loop.${
  settledPaths.length
    ? `
Settled records, binding, highest precedence first, all above the decisions file: ${settledPaths.join(", ")}. Read them before the code. Code that contradicts one is a blocking finding that cites the section; triage fixes it toward the record or escalates it, and never accepts, defers or records a decision against it. Where the records are silent on something the change had to decide, the reviewer notes it as a non-blocking "design gap" finding.`
    : ""
}`;
const diffCmd = `git -C ${repo} diff ${baseRef}...HEAD (commits: git -C ${repo} log ${baseRef}..HEAD)`;
const bigNote = `In this loop a change is big, and so escalates, only when it moves or reshapes a boundary that already exists on ${defaultBranch}. Restructuring code this branch added is your call.`;
const noTests = `A test author owns the unit tests in this loop: write none. If a unit test now fails or no longer applies because of your change, report it with file:line and leave it; the test author updates the tests after you. Skip test runs that fail only for that reason, and say which.`;

const implementPrompt = () => `${setting}
Implement this task on the current branch:
---
${task}
---
${noTests}
Read the decisions file first if it exists.`;

const reworkPrompt = (fixes) => `${setting}
Rework pass. Implement these fix instructions, plus what your lane says they make necessary, committing them however reads best (the history is rewritten after approval):
${JSON.stringify(fixes, null, 2)}
${noTests}
Read the decisions file first. Before you change anything, record git rev-parse HEAD, and start your final message with "Start: <that sha>".`;

const frictionReworkPrompt = (rulings) => `${setting}
Friction rework. The test author could not test parts of this branch's code without contorting the test, and triage ruled that the code should change. Implement these rulings. "restructure" reshapes the code as instructed without changing its behavior; "delete" removes code that can't be reached:
${JSON.stringify(rulings, null, 2)}
${noTests}
Read the decisions file first. Before you change anything, record git rev-parse HEAD, and start your final message with "Start: <that sha>".`;

const authorPrompt = (reason, fixes, rulings) => `${setting}
${reason}
The code to cover is the production code this branch changes: ${diffCmd}.
The task the code implements:
---
${task}
---
${
  rulings.length
    ? `Friction claims so far, each with triage's ruling. The rulings are final: act on them, and don't raise those claims again.
${JSON.stringify(rulings, null, 2)}`
    : ""
}
${
  fixes.length
    ? `Triage's fix instructions for the tests, from review:
${JSON.stringify(fixes, null, 2)}`
    : ""
}
Read the decisions file first if it exists. Before you change anything, record git rev-parse HEAD, and start your summary with "Start: <that sha>".
Commit the tests that have no friction. Report each knot as a claim; never commit a contorted test. Run coverage, lines and branches, and list every uncovered line and branch in the files the branch changed, with its reason.`;

const appealPrompt = (rejected) => `${setting}
Change no files in this pass. You raised friction claims, and triage rejected these: it ruled that the tests can be written plainly, and said how.
${JSON.stringify(rejected, null, 2)}
For each, check triage's reasoning against the code (${diffCmd}). Appeal only where the reasoning misses something you can show in the code, and say what. Otherwise accept. You get one appeal per claim; after it, triage's answer stands.`;

const frictionPrompt = (author, rulings, round, appeal) => `${setting}
Friction triage, round ${round}. The test author read the production code this branch changes and reports that it could not test parts of it without contorting the test. Rule on each claim as the "Friction claims" section of your instructions says.
The task:
---
${task}
---
Claims:
${JSON.stringify(author.claims, null, 2)}
${rulings.length ? `Earlier claims and your rulings:\n${JSON.stringify(rulings, null, 2)}` : ""}
${
  appeal
    ? `The test author appealed some of your "write" rulings:
${JSON.stringify(appeal.appeals, null, 2)}
Your previous rulings: ${JSON.stringify(appeal.previous, null, 2)}
Rule again on the appealed claims and repeat the rest unchanged. This answer stands.`
    : ""
}
Implementation so far: ${diffCmd}.
${bigNote}
Judge the friction trend across all rounds and give your evidence. If it is "flapping" or "scope growing", or you escalate a claim, write the escalationReport. Record every "defer" ruling in the decisions file under "Deferred"; record nothing else from this pass.`;

const codeReviewPrompt = (history) => `${setting}
Review the whole branch diff: ${diffCmd}.
The task being implemented:
---
${task}
---
A test reviewer reviews the unit tests at the same time, against the test rubric. Leave the tests to it: raise no finding about how a test is written, and skip the code rubric's test smells. Do still check each acceptance criterion against the code.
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

const testReviewPrompt = (history, author, deferred) => `${setting}
Review the unit tests this branch adds or changes: ${diffCmd}. Read the production code they cover first.
The task being implemented:
---
${task}
---
A code reviewer reviews the production code at the same time, against the code rubric. Raise a finding against the code only when a test is contorted because of how the code is built.
${
  author
    ? `The test author's coverage report:
${JSON.stringify(author.coverage, null, 2)}`
    : "There is no coverage report from this run: run the coverage command yourself on the named test files."
}
${deferred.length ? `Friction triage deferred these; the code they name may stay uncovered:\n${JSON.stringify(deferred, null, 2)}` : ""}
${
  history.length
    ? `Prior review outcome (carry it forward; do not start fresh-eyed). Each finding with its triage disposition:
${JSON.stringify(history, null, 2)}
Check each "fix" landed as instructed and keep its id. Do not re-raise accept/defer items unless the new code or tests make them wrong.
Raise a new finding only for a rubric smell or a coverage gap. Do not raise wording or naming nits on lines the last rework just wrote.`
    : "This is a fresh-eyed review."
}
Apply the decisions file if it exists. Mark each finding blocking or not. Verdict "approve" when nothing remains worth changing, "approve with comments" when every finding is non-blocking, and "rework" when any is blocking.`;

const triagePrompt = (review, history, reconcile, cycle) => `${setting}
This is review cycle ${cycle}. Two reviews ran in parallel: "code" (ids start C-) from the code reviewer against the code rubric, and "tests" (ids start T-) from the test reviewer against the test rubric. Read both rubrics.
The task:
---
${task}
---
Reviews to triage:
${JSON.stringify({ code: review.code, tests: review.tests }, null, 2)}
${history.length ? `Earlier cycles (review findings and your dispositions):\n${JSON.stringify(history, null, 2)}` : ""}
${frictionHistory.length ? `Friction claims and your rulings from the test-writing stage:\n${JSON.stringify(frictionHistory, null, 2)}` : ""}
${
  reconcile
    ? `You pushed back on some findings; the reviewers replied:
${JSON.stringify(reconcile.replies, null, 2)}
Your previous dispositions: ${JSON.stringify(reconcile.previous, null, 2)}
${reconcile.final ? "This is the final round: no pushback disposition is allowed now. Settle each yourself." : "Push back again only where the reply misses your point."}`
    : ""
}
Implementation so far: ${diffCmd}.
This loop has a test author, so give every fix an owner: "implementer" for production code, "test author" for tests. A test finding caused by the code's structure goes to the implementer. After any code fix the test author updates the tests to follow the code, so don't write a separate test fix for that.
${bigNote}
${
  review.verdict === "approve with comments"
    ? `Both reviewers approved, with non-blocking comments. For each, decide whether it is worth the owner's time (fix) or crosses into pedantry (accept, saying why). Don't push back: the reviewers already approved. Your fixes are applied without another review, after a scope check.\n`
    : ""
}Judge the trend across all cycles and give your evidence. If it is "flapping" or "scope growing", write the escalationReport. Set skipFinalReview only when every fix is mechanical.
Record decisions in the decisions file only when no pushback remains and nothing is escalated; set decisionsRecorded accordingly. If you escalate, write the escalationReport.`;

const reconcilePrompt = (which, review, pushbacks) => `${setting}
You reviewed this branch's ${which} (${diffCmd}). Your review:
${JSON.stringify(review, null, 2)}
Triage pushed back on these findings:
${JSON.stringify(pushbacks, null, 2)}
For each, verify triage's argument against the code and reply: concede (drop it), hold (it stands, say why), or revise (restate it narrower).`;

const scopeCheckPrompt = (fixes, reports) => `${setting}
Read-only check: never edit, commit or push. A rework pass was told to implement these fix instructions, plus what they make necessary. The implementer took the production-code fixes and the test author took the test fixes:
${JSON.stringify(fixes, null, 2)}
Their reports, in order (the first line of the first report names the commit the pass started from):
---
${reports.join("\n---\n")}
---
Diff the rework: git -C ${repo} diff <start sha>..HEAD. List every change the instructions don't call for, such as a different argument, an extra caller touched, or changed behavior elsewhere. Supporting edits an instruction implies (imports, types, test fixtures, lint fixes) are in scope. So are the consequences of the rework's own change: unit tests updated by the test author to follow the changed code, comments it made stale, code it left unused, and diff noise it removed. For production code these count only when listed under the implementer's "Done beyond the instructions". A production-code change made by the test author is never in scope. inScope is true only when the list is empty.`;

const restructurePrompt = (plan) => `${setting}
The branch is approved. Rewrite its local history to match this commit plan:
${JSON.stringify(plan, null, 2)}
If work landed after the plan was written, fold it into the planned commit that owns the code; tests go with the code they test. If two planned commits can't be separated and still build, merge them and say so.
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
// Every friction claim of the run, each under its latest ruling.
const frictionHistory = [];
const frictionRounds = [];
let implReport = "Already implemented before this run.";
let author = null;

const state = () => ({ cycles, frictionRounds, implReport });
const deferredFriction = () =>
  frictionHistory.filter((c) => c.ruling && c.ruling.disposition === "defer");

// A decisions file kept in the repo is committed once, after the history is final.
const decisionsInRepo = decisionsPath.startsWith(`${repo.replace(/\/$/, "")}/`);

// The tree is final once approved or settled; only the history gets reshaped.
const finish = async (result) => {
  let restructured = "nothing to restructure";
  if (result.review.code.commitPlan.length) {
    restructured =
      (await agent(restructurePrompt(result.review.code.commitPlan), {
        label: "restructure commits",
        phase: "Commits",
        agentType: "dans-ai-primitives:loop-implementer",
      })) || "failed: history left as committed";
  }
  const done = { ...result, ...state(), coverage: author && author.coverage };
  if (!decisionsInRepo) return { ...done, restructured };
  const decisionsCommit =
    (await agent(decisionsCommitPrompt(), {
      label: "commit decisions",
      phase: "Commits",
      agentType: "dans-ai-primitives:loop-implementer",
    })) || "failed: decisions file left uncommitted";
  return { ...done, restructured, decisionsCommit };
};

// The test author writes or updates the tests. Friction goes to triage, and
// code rulings go to the implementer, until the author raises no claim.
// Returns { ok: true, reports, codeChanged } or { ok: false, result }.
const writeTests = async (label, reason, fixes) => {
  const reports = [];
  let codeChanged = false;
  for (let round = 1; ; round++) {
    const out = await agent(authorPrompt(reason, fixes, frictionHistory), {
      label: `tests ${label}${round > 1 ? `.${round}` : ""}`,
      phase: "Tests",
      agentType: "dans-ai-primitives:test-author",
      schema: AUTHOR_SCHEMA,
    });
    if (!out)
      return {
        ok: false,
        result: { outcome: "failed", stage: `tests ${label}.${round}` },
      };
    author = out;
    reports.push(out.summary);
    if (!out.claims.length) return { ok: true, reports, codeChanged };

    const backstop = round > MAX_FRICTION_ROUNDS;
    let triage = await agent(
      `${frictionPrompt(out, frictionHistory, round, null)}${
        backstop
          ? `\nThe friction loop has hit its backstop of ${MAX_FRICTION_ROUNDS} rounds with claims still open. Escalate: explain in escalationReport why it is not converging and what approach change might fix it.`
          : ""
      }`,
      {
        label: `friction ${label}.${round}${backstop ? " (not converging)" : ""}`,
        phase: "Friction",
        agentType: "dans-ai-primitives:review-triage",
        schema: FRICTION_SCHEMA,
      },
    );
    if (backstop || !triage) {
      frictionRounds.push({ label, round, claims: out.claims, triage });
      return {
        ok: false,
        result: triage
          ? { outcome: "escalated", reason: "friction not converging", triage }
          : { outcome: "failed", stage: `friction ${label}.${round}` },
      };
    }

    // The author may appeal each rejected claim once; triage then rules again.
    const rejected = triage.decisions.filter((d) => d.disposition === "write");
    let appeals = [];
    if (rejected.length) {
      const reply = await agent(appealPrompt(rejected), {
        label: `appeal ${label}.${round}`,
        phase: "Tests",
        agentType: "dans-ai-primitives:test-author",
        schema: APPEAL_SCHEMA,
      });
      appeals = reply ? reply.appeals.filter((a) => a.appeal) : [];
    }
    if (appeals.length) {
      const again = await agent(
        frictionPrompt(out, frictionHistory, round, {
          appeals,
          previous: triage.decisions,
        }),
        {
          label: `friction ${label}.${round} (appeal)`,
          phase: "Friction",
          agentType: "dans-ai-primitives:review-triage",
          schema: FRICTION_SCHEMA,
        },
      );
      if (!again)
        return {
          ok: false,
          result: {
            outcome: "failed",
            stage: `friction ${label}.${round} (appeal)`,
          },
        };
      triage = again;
    }

    frictionRounds.push({ label, round, claims: out.claims, appeals, triage });
    for (const c of out.claims) {
      const entry = {
        ...c,
        ruling: triage.decisions.find((d) => d.claimId === c.id) || null,
      };
      const i = frictionHistory.findIndex((h) => h.id === c.id);
      if (i === -1) frictionHistory.push(entry);
      else frictionHistory[i] = entry;
    }
    if (triage.trend !== "converging")
      return {
        ok: false,
        result: {
          outcome: "escalated",
          reason: `friction not converging: ${triage.trend}`,
          triage,
        },
      };
    if (triage.decisions.some((d) => d.disposition === "escalate"))
      return {
        ok: false,
        result: {
          outcome: "escalated",
          reason: "friction needs an approach or behavior change",
          triage,
        },
      };

    const rulings = triage.decisions.filter(
      (d) => d.disposition === "restructure" || d.disposition === "delete",
    );
    log(
      `friction ${label}.${round}: ${out.claims.length} claim(s), ${rulings.length} to the implementer, ${appeals.length} appealed`,
    );
    if (rulings.length) {
      const report = await agent(frictionReworkPrompt(rulings), {
        label: `restructure ${label}.${round}`,
        phase: "Implement",
        agentType: "dans-ai-primitives:loop-implementer",
      });
      if (!report)
        return {
          ok: false,
          result: { outcome: "failed", stage: `restructure ${label}.${round}` },
        };
      implReport = report;
      codeChanged = true;
    }
  }
};

if (!startAt) {
  phase("Implement");
  implReport = await agent(implementPrompt(), {
    label: "implement",
    phase: "Implement",
    agentType: "dans-ai-primitives:loop-implementer",
  });
  if (!implReport) return { outcome: "failed", stage: "implement" };
}
if (startAt !== "review") {
  const t = await writeTests(
    "first pass",
    "Write the unit tests for this branch's production code. No unit tests have been written for it in this run; existing tests for code the branch changed are yours to update.",
    [],
  );
  if (!t.ok) return { ...t.result, ...state() };
}

// Ids are prefixed so the two reviews can't collide and triage's decisions map back.
const tag = (review, prefix) => ({
  ...review,
  findings: review.findings.map((f) =>
    f.id.startsWith(prefix) ? f : { ...f, id: `${prefix}${f.id}` },
  ),
});
const carried = (source) => history.filter((h) => h.source === source);

let fresh = true;
for (let cycle = 1; ; cycle++) {
  const [codeRaw, testRaw] = await parallel([
    () =>
      agent(codeReviewPrompt(fresh ? [] : carried("code")), {
        label: `code review ${cycle}${fresh ? " (fresh)" : ""}`,
        phase: "Review",
        agentType: "dans-ai-primitives:senior-reviewer",
        schema: CODE_REVIEW_SCHEMA,
      }),
    () =>
      agent(
        testReviewPrompt(
          fresh ? [] : carried("tests"),
          author,
          deferredFriction(),
        ),
        {
          label: `test review ${cycle}${fresh ? " (fresh)" : ""}`,
          phase: "Review",
          agentType: "dans-ai-primitives:test-reviewer",
          schema: TEST_REVIEW_SCHEMA,
        },
      ),
  ]);
  if (!codeRaw || !testRaw)
    return {
      outcome: "failed",
      stage: `${codeRaw ? "test" : "code"} review ${cycle}`,
      ...state(),
    };
  const verdicts = [codeRaw.verdict, testRaw.verdict];
  const review = {
    verdict: verdicts.includes("rework")
      ? "rework"
      : verdicts.every((v) => v === "approve")
        ? "approve"
        : "approve with comments",
    code: tag(codeRaw, "C-"),
    tests: tag(testRaw, "T-"),
  };
  if (review.verdict === "approve") {
    return finish({ outcome: "approved", cycle, review });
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
      ...state(),
    };
  }

  let triage = await agent(triagePrompt(review, history, null, cycle), {
    label: `triage ${cycle}`,
    phase: "Triage",
    agentType: "dans-ai-primitives:review-triage",
    schema: TRIAGE_SCHEMA,
  });
  if (!triage)
    return { outcome: "failed", stage: `triage ${cycle}`, review, ...state() };
  const codeIds = new Set(review.code.findings.map((f) => f.id));
  for (let round = 1; round <= MAX_RECONCILE_ROUNDS; round++) {
    const pushbacks = triage.decisions.filter(
      (d) => d.disposition === "pushback",
    );
    if (
      !pushbacks.length ||
      triage.decisions.some((d) => d.disposition === "escalate")
    )
      break;
    // Each pushback goes back to the reviewer who raised the finding.
    const sides = [
      {
        which: "production code",
        review: review.code,
        agentType: "dans-ai-primitives:senior-reviewer",
        pushbacks: pushbacks.filter((p) => codeIds.has(p.findingId)),
      },
      {
        which: "unit tests",
        review: review.tests,
        agentType: "dans-ai-primitives:test-reviewer",
        pushbacks: pushbacks.filter((p) => !codeIds.has(p.findingId)),
      },
    ].filter((s) => s.pushbacks.length);
    const replies = (
      await parallel(
        sides.map(
          (s) => () =>
            agent(reconcilePrompt(s.which, s.review, s.pushbacks), {
              label: `reconcile ${cycle}.${round} (${s.which})`,
              phase: "Triage",
              agentType: s.agentType,
              schema: RECONCILE_SCHEMA,
            }),
        ),
      )
    )
      .filter(Boolean)
      .flatMap((r) => r.replies);
    triage = await agent(
      triagePrompt(
        review,
        history,
        {
          replies,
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
        ...state(),
      };
  }

  cycles.push({ cycle, review, triage });
  if (triage.trend !== "converging") {
    return {
      outcome: "escalated",
      reason: `not converging: ${triage.trend}`,
      review,
      triage,
      ...state(),
    };
  }
  if (triage.decisions.some((d) => d.disposition === "escalate")) {
    return {
      outcome: "escalated",
      reason: "approach or behavior change",
      review,
      triage,
      ...state(),
    };
  }
  const fixes = triage.decisions.filter((d) => d.disposition === "fix");
  // Carry each finding forward once, under its latest review and disposition.
  for (const [source, side] of [
    ["code", review.code],
    ["tests", review.tests],
  ]) {
    for (const f of side.findings) {
      const entry = {
        ...f,
        source,
        triage: triage.decisions.find((d) => d.findingId === f.id) || null,
      };
      const i = history.findIndex((h) => h.id === f.id);
      if (i === -1) history.push(entry);
      else history[i] = entry;
    }
  }
  const commentsOnly = review.verdict === "approve with comments";
  if (!fixes.length) {
    return finish({
      outcome: commentsOnly ? "approved" : "settled by triage",
      cycle,
      review,
      triage,
    });
  }
  fresh = triage.freshReview;
  // A fix with no owner is treated as production code, so it is never applied unreviewed by the wrong lane.
  const testFixes = fixes.filter((d) => d.owner === "test author");
  const codeFixes = fixes.filter((d) => d.owner !== "test author");
  log(
    `cycle ${cycle}: ${codeFixes.length} fix(es) to the implementer, ${testFixes.length} to the test author${fresh ? ", fresh review next" : ""}`,
  );
  const reports = [];
  if (codeFixes.length) {
    const report = await agent(reworkPrompt(codeFixes), {
      label: `rework ${cycle}`,
      phase: "Implement",
      agentType: "dans-ai-primitives:loop-implementer",
    });
    if (!report)
      return {
        outcome: "failed",
        stage: `rework ${cycle}`,
        review,
        triage,
        ...state(),
      };
    implReport = report;
    reports.push(report);
  }
  // Tests follow the code: the test author runs after every rework.
  const t = await writeTests(
    `update ${cycle}`,
    codeFixes.length
      ? "The implementer just reworked the production code after review. Update the unit tests to follow the code as it now stands: fix tests the rework broke, cover what it added, and delete tests for code that is gone."
      : "Review asked for changes to the unit tests only. Apply the fix instructions below; the production code has not changed.",
    testFixes,
  );
  if (!t.ok) return { ...t.result, review, ...state() };
  reports.push(...t.reports);
  const allMechanical = fixes.every((d) => d.mechanical);
  // A friction restructure during the update is unreviewed code, so it always gets a review.
  if (
    (commentsOnly || (triage.skipFinalReview && allMechanical)) &&
    !t.codeChanged
  ) {
    // An unreviewed rework must still do only what it was told.
    const scope = await agent(scopeCheckPrompt(fixes, reports), {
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
      });
    }
    log(
      `cycle ${cycle}: ${scope ? "rework went out of scope" : "scope check failed"}, reviewing`,
    );
  }
  if (fresh) history.length = 0;
}
