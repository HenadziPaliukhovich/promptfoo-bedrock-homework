# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Goal

1. A small self-hosted ticket triage service that uses a free local model (`src/`).
2. The homework it grew from: evaluate an AI Support Classifier using Promptfoo and corporate Amazon Bedrock Claude.

## Project Overview

This is a **Promptfoo evaluation project** that tests an AI support ticket classifier. The system uses Claude Haiku 4.5 (via AWS Bedrock) to analyze incoming support messages and classify them by category (BUG, BILLING, FEATURE, QUESTION) and priority (CRITICAL, HIGH, LOW).

## Source Files

- `homework_requirements.md` — **Source of truth** for business rules. Specifies category definitions, priority levels, and edge cases (e.g., sarcasm should not inflate priority, feature requests are always LOW priority).

- `tests.csv` — Test input and expected outputs. Format: `user_message, expected_category, expected_priority`

- `tests-holdout.csv` — Held-out test set in the same format, run with `promptfooconfig.holdout.yaml`. Label it only by `homework_requirements.md`, and never copy its messages into `prompt.txt` or tune the prompt on them.

- `prompt.txt` — The prompt under test (the LLM prompt for the support classifier).

- `prompt-improved.txt` — First prompt that follows `homework_requirements.md`; kept for comparison.

- `prompt.txt`, `tests.csv` and `promptfooconfig.yaml` are the submitted homework: keep them unchanged.

- `prompt-triage.txt` — The prompt of the service and of `npm run classify`. Tune it on `tests-dev.csv` only, then run `npm run gate`.

- `tests-dev.csv` — Development set for the triage prompt and the review rules.

- `tests-holdout-2.csv` — Second held-out set. The same rules as for `tests-holdout.csv`: only for a final measurement, never for tuning.

- `quality-gate.json` — Limits of `npm run gate`. Do not lower them to get a change through; explain the regression first.

- `src/` — The service. `classifier.mjs` is the one classification core for service, CLI and evaluation. No npm dependencies at run time. `db.mjs`: never change a released migration, add a new step.

- `promptfooconfig.local.yaml`, `promptfooconfig.local.improved.yaml` — The two prompts on a free local Ollama model. Never report these results as Bedrock results.

- `scripts/` — `classify`, `eval-local`, `summary`, `gate` and the offline check. Everything is tested in `test/` against a fake Ollama server.

- `promptfooconfig.yaml` — Promptfoo configuration, Bedrock provider settings, and assertion configuration.

## Common Commands

**Free and local (Ollama):**
```bash
npm run -s classify -- "message"
npm run eval:local
npm run eval:local:improved
npm run eval:triage          # the service's classifier on the final sets
npm run gate                 # the service's classifier on tests-dev.csv, fails on regression
npm run validate && npm test # CHROME_PATH=... for the test of the web page
```

**The service without a model:**
```bash
node test/fake-ollama.mjs 11435
OLLAMA_BASE_URL=http://127.0.0.1:11435 npm start
```

**Run the evaluation on Bedrock (paid):**
```bash
promptfoo eval
```

**View results in browser:**
```bash
promptfoo view
```

**Environment Setup:**
- AWS credentials must be configured (Bedrock access in us-east-1)
- `.env` or `.env.local` can be used for AWS configuration if needed (see `.gitignore`)

## GitHub Workflow

- **Before changing files:** explain the plan and list files to be changed.
- **Work on non-main branches:** create feature branches for all work.
- **Commit discipline:** use small, logical commits with Conventional Commit messages.
- **Before each commit:** run `git status` and `git diff` to review changes.
- **Never commit:** secrets, AWS credentials, tokens, `.env` files, or corporate configuration.
- **Never force-push:** preserve branch history.
- **Amending published commits:** requires explicit approval.
- **Push and PRs:** require explicit approval before proceeding.
- **After completing a task:** propose a commit message and wait for approval.
- **Root-cause first:** do not change expected CSV values merely to make an evaluation pass; analyze failures first.

## Service Rules

- Ticket text is personal data from strangers: never log it, never put it into an error message, never insert it as HTML.
- Never report results of the local model as Bedrock results or the other way round.

## Bedrock Safety

- **No unprompted external calls:** do not run `promptfoo eval`, invoke Bedrock, or make paid external calls without explicit approval.
- **Show intent before eval:** before running an eval, display the intended command and expected number of model calls.
- **Credentials from environment only:** use AWS credentials only from the terminal environment or AWS profile, never from repository files.

## Validation

- **Static validation:** validate YAML/static configuration where possible before commits.
- **Post-eval analysis:** after an eval, record pass/fail results and analyze failures before modifying prompt or tests.
