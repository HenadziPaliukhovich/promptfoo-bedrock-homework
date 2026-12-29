# Changelog

## Unreleased

### Security

- `npm run gate -- --tests FILE` and `eval-local` treat the messages of a test file only as text. Update before you measure exported tickets.
- The limit of failed logins per user is applied more strictly.
- The text check finds markers of the model's message format and no longer takes seconds on some long texts. The markers are also defused before the model sees them.
- A broken answer of Ollama is no longer quoted in the log and in the ticket's error.

### Fixed

- If the model fails on everything, for example because it does not fit into memory, the queue waits and the page says why. Before, every waiting ticket was marked as failed.
- `TRIAGE_HTTPS` and `TRIAGE_TRUST_PROXY` in `.env` reach the container without `compose.https.yaml`.
- A restore that runs out of disk space leaves the current database in place.
- The quality gate and the summary fail if there are no results, and never read the file of an earlier run.
- "Try again" works when the address of the page has a wrong filter.
- An answer with unusable probabilities goes to a person.
- When two people work through the same list, a ticket that a colleague has decided or deleted no longer stays open as if nothing had happened.
- "Undo" after changing an earlier decision brings that decision back instead of removing the review, and the list shows the new labels at once.
- While the model is missing, the page says that it is not downloaded yet, and a new reason replaces the old one.
- `npm run gate -- --tests FILE` keeps the text of long tickets in its results.
- "Next" and "Previous" start at the top of the page, and the warnings of a CSV import are no longer cut off.
- After signing in again, a prepared import is still there without the old error message.

## 2.0.0 - 2026-12-26

From an evaluation project to a service that a support team can run.

### Added

- Ticket triage service: JSON API, web page, queue in front of a local model, SQLite storage, users, API keys, daily backups, retention. No npm packages are needed to run it.
- Docker Compose files for the service with Ollama, and for HTTPS.
- `prompt-triage.txt`, a new prompt for the local model, and a classifier that sends doubtful and suspicious tickets to a person.
- `tests-dev.csv` (112 tickets) for work on the prompt, and `tests-holdout-2.csv` (58) for the final measurement.
- `npm run gate`: fails if the classifier gets worse than `quality-gate.json`.
- Reviewed tickets can be exported as test cases.
- `classify --details`: probability of the answer and reasons for a review.

### Changed

- `npm run classify` uses the service's classifier. The output is the same. `--prompt prompt-improved.txt` gives the old behaviour.
- promptfoo and js-yaml are development dependencies now.

The submitted homework (`prompt.txt`, `tests.csv`, `promptfooconfig.yaml`) is unchanged.

## 1.0.0

The homework: a prompt, two test sets, promptfoo configurations for Bedrock and for a local model, `classify` and `summary`.
