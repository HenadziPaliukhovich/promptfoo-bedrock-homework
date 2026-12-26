# Changelog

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
