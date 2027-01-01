export const meta = {
  name: "implement-review-light",
  description:
    "Light track: Sonnet implements, Opus does one plain review, up to two reworks, else promote to the full loop",
  whenToUse:
    "Low-stakes changes (scaffolding, types, config). Started by the skill or a phase workflow, which supply args",
  phases: [
    { title: "Implement", detail: "local commits only", model: "sonnet" },
    { title: "Review", detail: "plain review, no rubric", model: "opus" },
  ],
};

// args: { repo, baseRef, defaultBranch, taskId, task, configPath?, settledPaths?, decisionsPath? }
// No triage, no reconcile, no commit restructuring, no decisions-file entries.
// Returns outcome "approved", "promote" (run the full loop with startAt "review") or "failed".
const {
  repo,
  baseRef,
  defaultBranch,
  taskId,
  task,
  configPath,
  settledPaths = [],
  decisionsPath,
} = args;
const MAX_REWORKS = 2;

const LIGHT_REVIEW_SCHEMA = {
  type: "object",
  properties: {
    verdict: {
      type: "string",
      enum: ["approve", "rework", "promote"],
      description:
        "promote when a finding questions the approach or contradicts a settled record, or the change turns out to deserve full scrutiny",
    },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          refs: { type: "string", description: "file:line" },
          fix: { type: "string", description: "what the implementer should do" },
        },
        required: ["title", "refs", "fix"],
      },
    },
  },
  required: ["verdict", "summary", "findings"],
};

const setting = `Repo: ${repo} (current branch; default branch ${defaultBranch}). Task id: ${taskId}.
Repo config: ${configPath || "none; take checks and commit format from the repo's CI config and history"}.${
  settledPaths.length
    ? `\nSettled records, binding, highest precedence first: ${settledPaths.join(", ")}.`
    : ""
}${decisionsPath ? `\nDecisions file (binding, read only): ${decisionsPath}.` : ""}`;
const diffCmd = `git -C ${repo} diff ${baseRef}...HEAD (commits: git -C ${repo} log ${baseRef}..HEAD)`;

const implementPrompt = () => `${setting}
Light track: this change was judged low-stakes. Implement this task on the current branch:
---
${task}
---
Read the settled records first. There is no review rubric on this track: write clean code by the repo config, and run its end gates before you report.`;

const reviewPrompt = (round) => `${setting}
Read-only: never edit, commit or push.
Light review ${round} of the whole branch diff: ${diffCmd}.
The task:
---
${task}
---
This is a plain code review, not a rubric review. Check only that:
- each acceptance criterion is met and tested;
- there are no bugs;
- nothing contradicts the settled records or the decisions file;
- commits follow the repo config's format and trailers.
Skip style, naming and anything a linter catches.
Verdict "approve" when nothing blocks; "rework" with findings when something does; "promote" when a finding questions the approach or contradicts a settled record, or the change is not as low-stakes as it was judged.`;

const reworkPrompt = (findings) => `${setting}
Rework pass on the light track. Fix these review findings and nothing else, as new commits:
${JSON.stringify(findings, null, 2)}
Run the repo config's end gates before you report.`;

phase("Implement");
let implReport = await agent(implementPrompt(), {
  label: "implement",
  phase: "Implement",
  agentType: "dans-ai-primitives:loop-implementer",
});
if (!implReport) return { outcome: "failed", stage: "implement" };

const reviews = [];
for (let round = 1; ; round++) {
  const review = await agent(reviewPrompt(round), {
    label: `light review ${round}`,
    phase: "Review",
    model: "opus",
    schema: LIGHT_REVIEW_SCHEMA,
  });
  if (!review) return { outcome: "failed", stage: `review ${round}`, reviews, implReport };
  reviews.push(review);
  if (review.verdict === "approve") return { outcome: "approved", round, reviews, implReport };
  if (review.verdict === "promote")
    return { outcome: "promote", reason: review.summary, reviews, implReport };
  if (round > MAX_REWORKS)
    return {
      outcome: "promote",
      reason: `still rework after ${MAX_REWORKS} rounds`,
      reviews,
      implReport,
    };
  implReport = await agent(reworkPrompt(review.findings), {
    label: `rework ${round}`,
    phase: "Implement",
    agentType: "dans-ai-primitives:loop-implementer",
  });
  if (!implReport) return { outcome: "failed", stage: `rework ${round}`, reviews };
}
