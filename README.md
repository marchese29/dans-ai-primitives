# dans-ai-primitives

Skills, agents, workflows and rubrics for working with AI coding agents.  It's a Claude Code plugin.

## Install

```
/plugin install dans-ai-primitives --marketplace marchese29/dans-ai-primitives
```

## What's in here

* `skills/` - three loops that implement a change and review it until the reviewers approve: `implement-review-loop`, `backend-loop` and `frontend-loop`.  Each one has its workflow script next to it.
* `agents/` - the implementer, test author, reviewers and triage that the loops use.
* `rubrics/` - what the reviewers review by: code, unit tests and frontend.
* `templates/` - the per-repo config the loops read, which goes at `.claude/review-loop.md` in your repo.

None of this has been run from the plugin yet, so expect rough edges.

## License

MIT
