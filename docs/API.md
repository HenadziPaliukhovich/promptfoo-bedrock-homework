# HTTP API

All addresses start with `/api/v1`. Send the key with every request:

```
Authorization: Bearer triage_...
```

Create a key with `docker compose exec triage node src/admin.mjs key add NAME`. The name appears in the tickets that the key adds. Bodies are JSON in UTF-8.

## Classify one ticket

```bash
curl https://triage.example.com/api/v1/classify \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"text": "The invoice PDF does not open", "external_id": "HD-1042"}'
```

| Field | |
|---|---|
| `text` | Required, up to 20,000 characters. Put the subject in front of the message. The model reads the first 6,000 characters. |
| `external_id` | Optional, up to 200 characters: the ID in your helpdesk. **If a ticket with this ID exists, it is returned unchanged** and nothing is classified, so repeating a request is safe. To classify a new text under the same ID, delete the ticket first. |
| `wait_seconds` | Optional, 0 to 120, default 60: how long the request waits for the model. |

Answer `200` when the model has finished:

```json
{
  "id": 17,
  "external_id": "HD-1042",
  "text": "The invoice PDF does not open",
  "source": "api:helpdesk",
  "created_at": "2026-12-26T03:18:55.892Z",
  "status": "done",
  "error": null,
  "category": "BILLING",
  "priority": "HIGH",
  "needs_review": false,
  "review_reasons": [],
  "model": { "name": "qwen3:4b-instruct-2507-q4_K_M", "category": "BILLING", "priority": "HIGH", "confidence": 0.998 },
  "reviewed_at": null,
  "reviewed_by": null
}
```

- `category` and `priority` are the labels to use: the model's, or a person's after a review. They are `null` while the ticket waits and when the model failed.
- `status`: `queued`, `running`, `done` or `failed`.
- `needs_review`: a person should look at it. Reasons: `uncertain` (low probability, or the model needed a second attempt; then `confidence` is `null`), `instructions` (the text talks to the classifier), `long` (cut for the model).
- `confidence` is the probability the model gave to its answer. A high value does not mean that the answer is right, see the measurements in the README.

Answer `202` with the same body and `status: "queued"` or `"running"` if the time is over. The ticket stays in the queue; ask `GET /tickets/ID` later. Single tickets overtake batches.

## Everything else

| Request | |
|---|---|
| `POST /tickets` | A batch: `{"tickets": [{"text": "...", "external_id": "..."}]}`, 1 to 1000 tickets and 8 MB. Answers `202` with the `id` of each ticket and a `batch` ID. Either all are accepted or none. |
| `GET /tickets/ID` | One ticket. |
| `GET /tickets` | `{"total", "offset", "limit", "tickets"}`. Parameters: `view` (`all`, `review`, `reviewed`, `corrected`, `waiting`), `status`, `category`, `priority`, `source`, `days`, `q` (search), `sort` (`newest`, `oldest`, `priority`), `offset`, `limit` (up to 200). |
| `GET /tickets.csv` | The same selection as CSV, without paging. A cell that a spreadsheet would run as a formula gets a leading `'`. |
| `PATCH /tickets/ID` | A person's decision: `{"category": "BUG", "priority": "LOW"}`. `FEATURE` and `QUESTION` are always stored as `LOW`. |
| `DELETE /tickets/ID/review` | Takes the decision back. |
| `POST /tickets/ID/retry` | Classifies a failed ticket again. |
| `DELETE /tickets/ID` | Deletes a ticket. |
| `DELETE /batches/BATCH` | Deletes all tickets of a batch. |
| `GET /test-cases.csv` | Reviewed tickets in the format of `tests.csv`. `?only=corrected` for those where the model was wrong. |
| `GET /status` | Queue length, estimated time, state of the model, how often the model was right in reviewed tickets. |

Without a key: `GET /healthz` (the process runs) and `GET /readyz` (`503` while Ollama or the model is missing; tickets are still accepted).

## Errors

```json
{ "error": { "code": "invalid_request", "message": "\"text\" must be a string that is not empty." } }
```

| Status | |
|---|---|
| 400, 413, 415 | The request is wrong or too large. Repeating it does not help. |
| 401 | The key is missing or not valid. |
| 404, 405, 409 | No such ticket or address; not possible in this state. |
| 429 | Too many waiting tickets or failed logins. Wait as long as `Retry-After` says. |
| 500 | A fault in the service; the log has the details. |
