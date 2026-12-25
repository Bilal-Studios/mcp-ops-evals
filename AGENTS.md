# Agent instructions

These rules apply to every coding agent working in this repo and to humans too.

## Safety rules (these come first)

- Only `scripts/fetch-catalogue.ts` may contact `mcp.360dialog.com`, and only with `initialize`
  and `tools/list`. It never logs in and never calls an account tool.
- The agent under test gets exactly one MCP server: the local simulation. A test asserts that no
  generated MCP config contains a remote URL.
- Never commit the fetched catalogue: the descriptions are 360Dialog's text. Commit only tool
  names, annotations, counts, version, date and a SHA-256 hash. `.cache/` is git-ignored.
- All data is synthetic. Phone numbers stay in `+1 555 0100` to `+1 555 0199`. URLs use
  `example.com` and its subdomains.
- The README and the report say at the top: "Unofficial. Not affiliated with 360Dialog. Tested
  against a simulation, not their service." No logo, no brand styling.
- No API keys. Agent CLIs use an existing subscription login; `BLOCKED_ENV` strips keys.
- Never publish, deploy, or change repo visibility without the owner's explicit approval.
- Never mention employers, clients or private plans in tracked files.
- No secrets, local machine paths or private notes in tracked files.

## Evidence rules

- Tasks and the dev/held-out split are committed before the first baseline run. The baseline is
  committed before the fix. Git history has to show that order.
- While writing the fix, read `dev` transcripts only. Held-out transcripts are opened after the
  last arm has finished.
- Never change a task to create or hide a failure. If a grader is wrong, fix the grader, regrade
  the saved runs of every arm, and write it in `BUILD-LOG.md`.
- No model grades a result. Graders are fixed rules over the final state and the call log.
- Every number in the README and report is generated from `evals/results/*.json` by a script.
- Report counts ("5 of 48") with dev and held-out separate. The sample is small: do not claim
  significance.

## Engineering rules

- TypeScript strict. No `any`.
- `plugin/policy/policy.ts` is a pure function. Hooks and servers are thin wrappers around it.
- Every guard rule has an ID (G1 to G5), an allow test and a deny test.
- Every grader has one test that passes and one that fails on purpose.
- `pnpm typecheck && pnpm lint && pnpm test` passes before a commit, with no login and no cached
  catalogue.
- Conventional Commits, one logical change each.
- Run one agent under test at a time.
- When an agent gets something wrong, add a line to `BUILD-LOG.md`: what went wrong and which
  rule, context or test changed.
