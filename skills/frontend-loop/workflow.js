export const meta = {
  name: "frontend-loop",
  description:
    "Implement a frontend change, write unit tests with a friction loop, then review code, tests and behavior at each screen size in parallel until approved or escalated",
  whenToUse: "Started by the frontend-loop skill, which supplies args",
  phases: [
    {
      title: "Implement",
      detail: "production code only, loads at the story's sizes, local commits",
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
      detail: "code, tests and behavior at each size, reviewed in parallel",
      model: "opus",
    },
    {
      title: "Triage",
      detail: "dispositions and owners, look notes, reconcile, record decisions",
      model: "fable",
    },
    {
      title: "Commits",
      detail: "reshape history to the code reviewer's commit plan",
      model: "sonnet",
    },
  ],
};

// args: { repo, baseRef, defaultBranch, taskId, task, decisionsPath, rubricPath, testRubricPath, frontendRubricPath, shotsDir, configPath?, stylePath?, boards?, sizes?, sizesSource?, settledPaths?, startAt? }
// taskId is the tracker's id for the task (a bead id), or "none" for a free-text task.
// rubricPath is the code rubric; testRubricPath is the unit-test rubric; frontendRubricPath is the frontend rubric.
// configPath is the repo's review-loop config; empty when the repo has none.
// stylePath is the repo's style file, where taste lives; empty when the repo has none.
// boards is the story's wireframe boards and references, as text; empty when the task names none.
// sizes lists the story's screen sizes as { name, width, height }; one behavior reviewer runs per size, and none when it is empty.
// sizesSource is "task", "config" (the config's defaults) or "none".
// shotsDir is a directory outside the repo where behavior reviewers write screenshots.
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
  frontendRubricPath,
  shotsDir,
  configPath,
  stylePath,
  boards,
  sizes = [],
  sizesSource = "task",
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

const BEHAVIOR_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: VERDICT,
    summary: {
      type: "string",
      description:
        "what you drove and at which size, which server you ran against (real, or the fake and for which states), and what you could not reach",
    },
    blocked: {
      type: "string",
      description:
        "set only when you could not review at all for a reason that is not this branch's code: no way to start the app or its server, no browser to drive, missing seed data. Say what you tried and what failed. An app that the branch broke is a blocking finding, not this.",
    },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ...FINDINGS.items.properties,
          smell: {
            type: "string",
            description:
              "the frontend rubric smell it falls under, or the kind of mismatch: flow, state, layout or look",
          },
          refs: {
            type: "string",
            description:
              "the screen and the step where it shows; add file:line when you traced it to the code",
          },
          cites: {
            type: "string",
            description:
              "what the finding rests on: a board by name, the task text quoted, a frontend rubric smell, or a style-file entry quoted with its heading. A finding with nothing to cite is not a finding.",
          },
          screenshots: {
            type: "array",
            description: "absolute paths of the screenshots that show it",
            items: { type: "string" },
          },
        },
        required: [...FINDINGS.items.required, "cites", "screenshots"],
      },
    },
    screenshots: {
      type: "array",
      description:
        "every screenshot you kept from this pass, for the report's screenshot pack",
      items: {
        type: "object",
        properties: {
          path: { type: "string", description: "absolute path" },
          shows: {
            type: "string",
            description: "the screen and state, and the board it matches if any",
          },
        },
        required: ["path", "shows"],
      },
    },
  },
  required: ["verdict", "summary", "findings", "screenshots"],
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
              "render to reach a rule",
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
            enum: ["fix", "accept", "defer", "pushback", "escalate", "look note"],
            description:
              '"look note" exists only in this loop: a finding about look or taste that cites no entry in the repo\'s style file. It is not reworked; it goes in the final report for Dan.',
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
              "for fix: fully specified, and no behavior change or only a trivially local one. Never true for a fix to a behavior finding.",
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

const sizeText = (s) => `${s.name} (${s.width} x ${s.height})`;
const sizesText = sizes.length
  ? `${sizes.map(sizeText).join(", ")}; ${sizesSource === "config" ? "these are the repo config's defaults, because the task names none" : "named by the task"}`
  : "none named by the task or the repo config";

const setting = `Repo: ${repo} (current branch; default branch ${defaultBranch}). Task id: ${taskId}. Decisions file: ${decisionsPath}.
Code rubric: ${rubricPath}. Test rubric: ${testRubricPath}. Frontend rubric: ${frontendRubricPath}. Repo config: ${configPath ? `${configPath} (its checks, commit format and rules override your defaults)` : "none; take checks and commit format from the repo's CI config and history"}.
This is a frontend change. The frontend rubric applies on top of the code rubric and the test rubric: read it along with whichever of those your role reads. The rubrics are common to every repo and hold no taste. What the app looks like and how it moves is set by the repo's style file: ${stylePath || "none, so no finding about look can cite one"}. The config's "Frontend" section, if it has one, says how to start the app and its server with seed data, how to start the fake server, and the base URL. Its "Checks" section carries the mechanical checks (type check, lint, build).
The story's boards and references: ${boards || "none named by the task"}. The story's screen sizes: ${sizesText}.
This loop never changes the backend or the server, and it writes no browser or end-to-end tests to commit.
This loop splits the work: the implementer writes production code and no unit tests, and a test author owns every unit test. Which code must be covered is defined by the test rubric ("code that matters"), never by config: judge it from the code. The config's "Unit tests" section, if it has one, gives the coverage command. The bar is fixed: 100% line coverage of code that matters, and 100% branch coverage as the goal, without pedantry about branches that decide nothing. Production code that only the tests would use is never added, except an injected clock. Integration tests are outside this loop.${
  settledPaths.length
    ? `
Settled records, binding, highest precedence first, all above the decisions file: ${settledPaths.join(", ")}. Read them before the code. Code that contradicts one is a blocking finding that cites the section; triage fixes it toward the record or escalates it, and never accepts, defers or records a decision against it. Where the records are silent on something the change had to decide, the reviewer notes it as a non-blocking "design gap" finding.`
    : ""
}`;
const diffCmd = `git -C ${repo} diff ${baseRef}...HEAD (commits: git -C ${repo} log ${baseRef}..HEAD)`;
const bigNote = `In this loop a change is big, and so escalates, only when it moves or reshapes a boundary that already exists on ${defaultBranch}. Restructuring code this branch added is your call.`;
const noTests = `A test author owns the unit tests in this loop: write none. If a unit test now fails or no longer applies because of your change, report it with file:line and leave it; the test author updates the tests after you. Skip test runs that fail only for that reason, and say which.`;
const frontNote = `Frontend: keep state logic apart from the components, so that a component renders a decision made somewhere else. Before you hand off, on top of the config's checks, check only that the app builds, loads ${sizes.length ? `at each of the story's sizes (${sizes.map(sizeText).join(", ")})` : "(the story has no sizes, so at the browser's default)"} and is not plainly broken: a blank page, a crash on load, an error in the console at startup. Start it as the config's "Frontend" section says, and stop whatever you started. Do not click through the app and do not check flows against the boards: verifying the UI is the behavior reviewers' job, and they run after you. Never edit the server or backend. If part of the task can't be done without a server change, don't work around it: do what you can and report the gap in your final message under the heading "Server change needed".`;
const authorNote = `Frontend: the frontend rubric's test smells apply on top of the test rubric. No snapshot tests, and no assertions on markup (class names, position in the tree, test-only ids). Test state logic without rendering anything. Component tests check what a person would see, and find things the way a person would. Write no browser or end-to-end tests.
This loop has a seventh knot, "render to reach a rule": a rule (a decision the code makes) that can only be tested by rendering a component. It means logic is tangled into the view. Claim it as friction against the code, and don't write the rendering test.`;

const implementPrompt = () => `${setting}
Implement this task on the current branch:
---
${task}
---
${noTests}
${frontNote}
Read the decisions file first if it exists.`;

const reworkPrompt = (fixes) => `${setting}
Rework pass. Implement these fix instructions, plus what your lane says they make necessary, committing them however reads best (the history is rewritten after approval):
${JSON.stringify(fixes, null, 2)}
${noTests}
${frontNote}
Read the decisions file first. Before you change anything, record git rev-parse HEAD, and start your final message with "Start: <that sha>".`;

const frictionReworkPrompt = (rulings) => `${setting}
Friction rework. The test author could not test parts of this branch's code without contorting the test, and triage ruled that the code should change. Implement these rulings. "restructure" reshapes the code as instructed without changing its behavior; "delete" removes code that can't be reached:
${JSON.stringify(rulings, null, 2)}
${noTests}
${frontNote}
Read the decisions file first. Before you change anything, record git rev-parse HEAD, and start your final message with "Start: <that sha>".`;

const authorPrompt = (reason, fixes, rulings) => `${setting}
${reason}
The code to cover is the production code this branch changes: ${diffCmd}.
The task the code implements:
---
${task}
---
${authorNote}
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
Friction triage, round ${round}. The test author read the production code this branch changes and reports that it could not test parts of it without contorting the test. Rule on each claim as the "Friction claims" section of your instructions says; that section applies in this loop too. Read the frontend rubric as well as the test rubric.
This loop adds one knot to the six you know, "render to reach a rule": a rule that can only be tested by rendering a component. It is the frontend rubric's "Logic in the view" smell seen from the tests. When the claim is right, rule restructure: the rule moves into the state logic, where it can be tested without rendering. A claim whose only fix is a change to the server is escalated: this loop never changes the backend.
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
Review against the code rubric and the frontend rubric's code smells. A finding about look or taste must cite an entry in the repo's style file; without one it isn't a finding.
A test reviewer reviews the unit tests at the same time, against the test rubric. Leave the tests to it: raise no finding about how a test is written, and skip the code rubric's test smells. Do still check each acceptance criterion against the code.
${sizes.length ? "A behavior reviewer per screen size runs the app at the same time and compares it with the story's boards. Leave that to them: don't start the app or a browser." : "No behavior review runs in this cycle, because the story has no screen sizes. Don't start the app or a browser to make up for it; review the diff."}
${
  history.length
    ? `Prior review outcome (carry it forward; do not start fresh-eyed). Each finding with its triage disposition:
${JSON.stringify(history, null, 2)}
Check each "fix" landed as instructed and keep its id. Do not re-raise accept, defer or look note items unless the new code makes them wrong.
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
Review against the test rubric and the frontend rubric's test smells (snapshots, assertions on markup). A rule tested only by rendering a component is friction against the code: point at the code. This loop commits no browser or end-to-end tests, so their absence is not a gap, and one that was committed is a finding.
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
Check each "fix" landed as instructed and keep its id. Do not re-raise accept, defer or look note items unless the new code or tests make them wrong.
Raise a new finding only for a rubric smell or a coverage gap. Do not raise wording or naming nits on lines the last rework just wrote.`
    : "This is a fresh-eyed review."
}
Apply the decisions file if it exists. Mark each finding blocking or not. Verdict "approve" when nothing remains worth changing, "approve with comments" when every finding is non-blocking, and "rework" when any is blocking.`;

// rework is null for a full pass, or { fixes, reports } for a re-check after a rework.
const behaviorReviewPrompt = (size, dir, history, rework) => `${setting}
Behavior review at one size: ${sizeText(size)}. Set the browser's viewport to exactly ${size.width} x ${size.height}. ${sizes.length > 1 ? "Other behavior reviewers cover the story's other sizes at the same time: stay at yours, and don't stop or restart an app or server you didn't start." : ""}
The task being implemented:
---
${task}
---
Run the app as the repo config's "Frontend" section says: the real server with seed data by default, and the fake server only for states the real one can't be pushed into, such as a stale write or a dropped stream. Drive the story's flows at your size and compare what you see with the story's boards and the repo's style file.
Write every screenshot under ${dir} (create it; it is outside the repo) and nowhere else. Change no file in the repo.
${
  rework
    ? `This is a re-check, not a full pass. ${
        history.length
          ? `Your earlier findings, each with its triage disposition:
${JSON.stringify(history, null, 2)}`
          : "You raised no findings at this size before."
      }
The last rework was told to make these fixes:
${JSON.stringify(rework.fixes, null, 2)}
Its reports, in order (the first line of the first names the commit the rework started from; git -C ${repo} diff <that sha>..HEAD shows everything it changed):
---
${rework.reports.join("\n---\n")}
---
Re-check only the screens, states and boards the rework touched, plus each of your own earlier findings. Check each "fix" landed as instructed and keep its id. An item accepted only as a duplicate of another size's finding was fixed under that finding: re-check it at your size too. Do not re-raise other accept, defer or look note items unless the rework makes them wrong. Raise a new finding only on what the rework touched.`
    : `This is a full pass: every flow and state the story names, at your size.${
        history.length
          ? `
Earlier findings at your size and their triage dispositions, so you don't re-raise what is settled (accept, defer and look note items stay settled unless the code now makes them wrong):
${JSON.stringify(history, null, 2)}`
          : ""
      }`
}
Every finding must cite what it rests on: a board, the task text, the frontend rubric, or an entry in the style file. A finding about look or taste that cites no style-file entry will not be reworked; raise it only as non-blocking, and say plainly that it cites none. A state the story has no board for, or boards that disagree, is a non-blocking finding that says the story is under-specified. If the app needs something from the server that the server doesn't do, say so as a finding; nobody in this loop changes the server.
Apply the decisions file if it exists. Mark each finding blocking or not. Verdict "approve" when nothing remains worth changing, "approve with comments" when every finding is non-blocking, and "rework" when any is blocking. List every screenshot you kept in screenshots, including those of screens that are right: they go to Dan as the screenshot pack. If you could not review at all for a reason that isn't this branch's code, set blocked and say why.`;

const triagePrompt = (review, history, reconcile, cycle) => `${setting}
This is review cycle ${cycle}. ${review.behavior.length ? "Several" : "Two"} reviews ran in parallel: "code" (ids start C-) from the code reviewer against the code rubric, "tests" (ids start T-) from the test reviewer against the test rubric${review.behavior.length ? `, and "behavior", one review per screen size (ids start B1-, B2-, ...) from behavior reviewers who ran the app and compared it with the story's boards and the repo's style file` : ""}. Read all three rubrics: code, test and frontend.${review.behavior.length ? "" : " No behavior review ran, because the story has no screen sizes."}
The task:
---
${task}
---
Reviews to triage:
${JSON.stringify(
  {
    code: review.code,
    tests: review.tests,
    behavior: review.behavior.map((b) => ({
      size: b.size,
      verdict: b.verdict,
      summary: b.summary,
      findings: b.findings,
    })),
  },
  null,
  2,
)}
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
Frontend rules for this loop, on top of your instructions:
- Look and taste. Taste is in no rubric; it lives in the repo's style file. A finding about what the app looks like or how it moves, from any reviewer, goes to rework only when it cites an entry in the style file and the entry says what the finding claims: read the entry and check. One that cites no entry${stylePath ? "" : " (and this repo has no style file, so none can)"} is neither reworked nor argued: give it the disposition "look note", which exists only in this loop. Write its reasoning for Dan: what was seen, where, at which size, with the screenshot paths. Record nothing about it in the decisions file. A finding that rests on a board, the task text or a frontend rubric smell is not a look finding, and you triage it as usual.
- Server. A finding that can only be fixed by changing the server or backend is escalated, however small the change: this loop never changes the backend. Say in the escalationReport what the server would have to do. Don't give the implementer a fix that works around the gap.
- Behavior findings. Each must cite a board, the task text, the frontend rubric or a style-file entry: check the cite. One that is real gets a fix and an owner like any other finding, usually the implementer. A fix for a behavior finding is never mechanical, because what it changes on screen has to be looked at again.
- Duplicates. The same defect may be reported at more than one size, or by a behavior reviewer and the code reviewer. Give the fix to one finding and accept the others, with reasoning that names the finding carrying the fix, and record nothing in the decisions file for them.
- Under-specified story. A state with no board, or boards that disagree, is not something to guess at: escalate it when the code can't be judged without an answer, and otherwise accept it with that reason.
${bigNote}
${
  review.verdict === "approve with comments"
    ? `Every reviewer approved, some with non-blocking comments. For each, decide whether it is worth the owner's time (fix) or crosses into pedantry (accept, saying why), or is a look note. Don't push back: the reviewers already approved. Your fixes are applied without another review, after a scope check.\n`
    : ""
}Judge the trend across all cycles and give your evidence. If it is "flapping" or "scope growing", write the escalationReport. Set skipFinalReview only when every fix is mechanical.
Record decisions in the decisions file only when no pushback remains and nothing is escalated; set decisionsRecorded accordingly. If you escalate, write the escalationReport.`;

const reconcilePrompt = (which, review, pushbacks) => `${setting}
You reviewed this branch's ${which} (${diffCmd}). Your review:
${JSON.stringify(review, null, 2)}
Triage pushed back on these findings:
${JSON.stringify(pushbacks, null, 2)}
For each, verify triage's argument against what you reviewed (the code, or for a behavior review your screenshots, the boards and the style file; run the app again only if you can't tell without it) and reply: concede (drop it), hold (it stands, say why), or revise (restate it narrower).`;

const scopeCheckPrompt = (fixes, reports) => `${setting}
Read-only check: never edit, commit or push, and don't start the app. A rework pass was told to implement these fix instructions, plus what they make necessary. The implementer took the production-code fixes and the test author took the test fixes:
${JSON.stringify(fixes, null, 2)}
Their reports, in order (the first line of the first report names the commit the pass started from):
---
${reports.join("\n---\n")}
---
Diff the rework: git -C ${repo} diff <start sha>..HEAD. List every change the instructions don't call for, such as a different argument, an extra caller touched, or changed behavior elsewhere. Supporting edits an instruction implies (imports, types, test fixtures, lint fixes) are in scope. So are the consequences of the rework's own change: unit tests updated by the test author to follow the changed code, comments it made stale, code it left unused, and diff noise it removed. For production code these count only when listed under the implementer's "Done beyond the instructions". A production-code change made by the test author is never in scope. Neither is any change to the server or backend, or a committed browser or end-to-end test. inScope is true only when the list is empty.`;

const restructurePrompt = (plan) => `${setting}
The branch is approved. Rewrite its local history to match this commit plan:
${JSON.stringify(plan, null, 2)}
If work landed after the plan was written, fold it into the planned commit that owns the code; tests go with the code they test. If two planned commits can't be separated and still build, merge them and say so.
1. Record the approved tip: git rev-parse HEAD.
2. Only commits after ${baseRef} that are on no remote may be rewritten (check with git branch -r --contains). If any of them are already pushed, rewrite only the commits after the last pushed one, and say so; never anything that would need a force push. Never rewrite or flatten a merge commit: start after the newest merge commit or pushed commit, whichever is later, and plan only the commits after it.
3. git reset --soft to that point, then git reset to unstage, and build each planned commit in order. Stage files with git add <paths>; to split a file across commits, stage hunks with git diff <file> > patch, edit the patch, git apply --cached patch. No interactive git.
4. Verify git diff <approved tip> HEAD is empty. If it isn't, git reset --hard <approved tip> and report the failure.
The decisions file is uncommitted triage output, not part of the plan. If it is inside the repo, copy it outside the repo before step 3 and restore it after step 4, so a hard reset can't lose it. Never stage it in a planned commit.
The tree doesn't change in this pass, so don't start the app.
Report the new git log ${baseRef}..HEAD --oneline and the approved tip SHA.`;

const decisionsCommitPrompt = () => `${setting}
The branch is approved and its history is final. If the decisions file is inside the repo and has uncommitted changes, commit only that file, as one commit on top, in the repo's commit format (for example "docs: record review decisions for ${taskId}"). Touch nothing else, and don't start the app. If it is outside the repo or unchanged, do nothing and say so.
Report the commit SHA, or why there is none.`;

const history = [];
const cycles = [];
// Every friction claim of the run, each under its latest ruling.
const frictionHistory = [];
const frictionRounds = [];
// Look findings that cite no style-file entry, each under its latest disposition. Never reworked; reported to Dan.
const lookNotes = [];
// Screenshots from every behavior review, by size and cycle.
const screenshotPack = [];
let implReport = "Already implemented before this run.";
let author = null;

const behaviorSkipped = sizes.length
  ? null
  : "behavior review skipped: neither the task nor the repo config names a screen size";
const state = () => ({
  cycles,
  frictionRounds,
  implReport,
  lookNotes,
  screenshotPack,
  sizes,
  sizesSource,
  behaviorSkipped,
});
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
          reason: "friction needs an approach, behavior or server change",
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

if (behaviorSkipped) log(behaviorSkipped);

if (!startAt) {
  phase("Implement");
  implReport = await agent(implementPrompt(), {
    label: "implement",
    phase: "Implement",
    agentType: "dans-ai-primitives:loop-implementer",
  });
  if (!implReport) return { outcome: "failed", stage: "implement", ...state() };
}
if (startAt !== "review") {
  const t = await writeTests(
    "first pass",
    "Write the unit tests for this branch's production code. No unit tests have been written for it in this run; existing tests for code the branch changed are yours to update.",
    [],
  );
  if (!t.ok) return { ...t.result, ...state() };
}

// Ids are prefixed so the reviews can't collide and triage's decisions map back.
const tag = (review, prefix) => ({
  ...review,
  findings: review.findings.map((f) =>
    f.id.startsWith(prefix) ? f : { ...f, id: `${prefix}${f.id}` },
  ),
});
const carried = (source) => history.filter((h) => h.source === source);
const behaviorSource = (size) => `behavior at ${size.name}`;
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
const shotsRoot = shotsDir.replace(/\/$/, "");

let fresh = true;
// What the last rework was told and reported, so behavior reviewers re-check only that.
let lastRework = null;
for (let cycle = 1; ; cycle++) {
  const fullPass = fresh || !lastRework;
  // All reviews land together: triage needs every verdict at once.
  const [codeRaw, testRaw, ...behaviorRaw] = await parallel([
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
    ...sizes.map(
      (size, i) => () =>
        agent(
          behaviorReviewPrompt(
            size,
            `${shotsRoot}/${slug(size.name) || `size-${i + 1}`}/cycle-${cycle}`,
            fresh ? [] : carried(behaviorSource(size)),
            fullPass ? null : lastRework,
          ),
          {
            label: `behavior review ${cycle} at ${size.name}${fullPass ? " (full)" : " (re-check)"}`,
            phase: "Review",
            agentType: "dans-ai-primitives:behavior-reviewer",
            schema: BEHAVIOR_REVIEW_SCHEMA,
          },
        ),
    ),
  ]);
  const deadBehavior = behaviorRaw.findIndex((b) => !b);
  if (!codeRaw || !testRaw || deadBehavior !== -1)
    return {
      outcome: "failed",
      stage: !codeRaw
        ? `code review ${cycle}`
        : !testRaw
          ? `test review ${cycle}`
          : `behavior review ${cycle} at ${sizes[deadBehavior].name}`,
      ...state(),
    };
  const behavior = behaviorRaw.map((b, i) => ({
    size: sizes[i].name,
    ...tag(b, `B${i + 1}-`),
  }));
  for (const b of behavior) {
    screenshotPack.push({
      size: b.size,
      cycle,
      pass: fullPass ? "full" : "re-check",
      screenshots: b.screenshots,
    });
  }
  // A reviewer that could not run the app reviewed nothing; its verdict means nothing.
  const blocked = behavior.find((b) => b.blocked);
  if (blocked)
    return {
      outcome: "failed",
      stage: `behavior review ${cycle} at ${blocked.size} (could not run the app)`,
      blocked: blocked.blocked,
      ...state(),
    };
  const verdicts = [
    codeRaw.verdict,
    testRaw.verdict,
    ...behavior.map((b) => b.verdict),
  ];
  const review = {
    verdict: verdicts.includes("rework")
      ? "rework"
      : verdicts.every((v) => v === "approve")
        ? "approve"
        : "approve with comments",
    code: tag(codeRaw, "C-"),
    tests: tag(testRaw, "T-"),
    behavior,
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
  // Every review of the cycle, with where its findings are carried and who answers a pushback.
  const sides = [
    {
      source: "code",
      which: "production code",
      review: review.code,
      agentType: "dans-ai-primitives:senior-reviewer",
    },
    {
      source: "tests",
      which: "unit tests",
      review: review.tests,
      agentType: "dans-ai-primitives:test-reviewer",
    },
    ...review.behavior.map((b, i) => ({
      source: behaviorSource(sizes[i]),
      which: `behavior at ${b.size}`,
      review: b,
      agentType: "dans-ai-primitives:behavior-reviewer",
    })),
  ];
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
    const asked = sides
      .map((s) => {
        const ids = new Set(s.review.findings.map((f) => f.id));
        return { ...s, pushbacks: pushbacks.filter((p) => ids.has(p.findingId)) };
      })
      .filter((s) => s.pushbacks.length);
    const replies = (
      await parallel(
        asked.map(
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
  // Look notes are kept whatever happens next, so an escalation report carries them too.
  for (const s of sides) {
    for (const f of s.review.findings) {
      const d = triage.decisions.find((x) => x.findingId === f.id);
      const i = lookNotes.findIndex((n) => n.id === f.id);
      if (d && d.disposition === "look note") {
        const note = { ...f, source: s.source, cycle, reasoning: d.reasoning };
        if (i === -1) lookNotes.push(note);
        else lookNotes[i] = note;
      } else if (d && i !== -1) {
        lookNotes.splice(i, 1);
      }
    }
  }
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
      reason: "approach, behavior or server change",
      review,
      triage,
      ...state(),
    };
  }
  const fixes = triage.decisions.filter((d) => d.disposition === "fix");
  // Carry each finding forward once, under its latest review and disposition.
  for (const s of sides) {
    for (const f of s.review.findings) {
      const entry = {
        ...f,
        source: s.source,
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
    `cycle ${cycle}: ${codeFixes.length} fix(es) to the implementer, ${testFixes.length} to the test author, ${lookNotes.length} look note(s) so far${fresh ? ", fresh review next" : ""}`,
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
  lastRework = { fixes, reports };
  const allMechanical = fixes.every((d) => d.mechanical);
  // A fix to a behavior finding changes what is on screen, so it is always looked at again.
  const behaviorIds = new Set(
    review.behavior.flatMap((b) => b.findings.map((f) => f.id)),
  );
  const behaviorFixed = fixes.some((d) => behaviorIds.has(d.findingId));
  // A friction restructure during the update is unreviewed code, so it always gets a review.
  if (
    (commentsOnly || (triage.skipFinalReview && allMechanical)) &&
    !t.codeChanged &&
    !behaviorFixed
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
