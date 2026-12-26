# Running the service

## Install

A server with Docker (Compose 2.24 or newer), 6 GB of free memory and 10 GB of disk. A graphics card is not needed.

```bash
git clone https://github.com/HenadziPaliukhovich/promptfoo-bedrock-homework.git triage
cd triage
docker compose up -d --build
docker compose exec triage node src/admin.mjs user add anna    # prints the password
```

The page is at <http://localhost:8080>, on this machine only. The first start downloads the model (2.5 GB); `docker compose logs -f model` shows the progress. You can add tickets before it is there: they wait.

If ollama.com is blocked in your network, run `./deploy/load-model.sh` while the service is running. It takes the same model from Docker Hub.

## HTTPS for the team

Tickets and passwords must not travel unencrypted. On a server with a public name:

1. Point the name (for example `triage.example.com`) at the server and open ports 80 and 443.
2. `echo "TRIAGE_DOMAIN=triage.example.com" >> .env`
3. `docker compose -f compose.yaml -f compose.https.yaml up -d --build`

Caddy gets and renews the certificate. To avoid typing both files each time, add `COMPOSE_FILE=compose.yaml:compose.https.yaml` to `.env`.

With another reverse proxy: forward to `127.0.0.1:8080`, set `TRIAGE_HTTPS=1` and `TRIAGE_TRUST_PROXY=1` in `.env`, and make the proxy **overwrite or append to** `X-Forwarded-For`; its last entry is used to limit failed logins. Allow request times of 130 seconds.

## Users and keys

```bash
docker compose exec triage node src/admin.mjs           # all commands
docker compose exec triage node src/admin.mjs user reset anna
docker compose exec triage node src/admin.mjs user remove anna
docker compose exec triage node src/admin.mjs key add helpdesk
docker compose exec triage node src/admin.mjs key list    # with the last use
```

All users have the same rights. Passwords (scrypt), sessions and keys are stored as hashes; a key or a generated password is shown only once. A session ends after 12 hours without use. After 10 failed logins from an address or 20 for a name within 15 minutes, further attempts wait.

## Settings

Put them into `.env` and run `docker compose up -d` again. A wrong value stops the start with a message.

| Variable | Default | |
|---|---|---|
| `TRIAGE_PUBLISH_PORT` | 8080 | Port on this machine, localhost only |
| `TRIAGE_DOMAIN` | | Name for `compose.https.yaml` |
| `TRIAGE_MODEL` | `qwen3:4b-instruct-2507-q4_K_M` | Any Ollama model that answers without thinking aloud first. Run `npm run gate` before you change it. |
| `TRIAGE_MODEL_THREADS` | 0 | CPU threads, 0 = Ollama decides. If other programs keep the CPU busy, a smaller number is **much** faster. |
| `TRIAGE_MODEL_TIMEOUT_SECONDS` | 180 | Per attempt; a ticket has three |
| `TRIAGE_REVIEW_BELOW_PERCENT` | 99 | Answers with a lower probability go to a person. The model is usually too sure of itself, so the limit is high. 0 = never, 100 = nearly always. |
| `TRIAGE_RETENTION_DAYS` | 90 | Tickets are deleted after this many days, 0 = never |
| `TRIAGE_KEEP_BACKUPS` | 7 | Daily backups to keep, 0 = no automatic backups |
| `TRIAGE_MAX_QUEUE` | 10000 | More waiting tickets are refused with 429 |
| `OLLAMA_MEMORY` | 6g | Memory limit of the model |

Without Docker (`npm start`, Node 22.22.2 or newer) there are also `TRIAGE_HOST` (127.0.0.1), `TRIAGE_PORT` (8080), `TRIAGE_DATA_DIR` (`./data`), `OLLAMA_BASE_URL` (`http://localhost:11434`), `TRIAGE_HTTPS` and `TRIAGE_TRUST_PROXY` (0 or 1).

## Backups

The service writes a checked copy of the database to `backups` in the data volume once a day and keeps the last 7. They are on the same disk, so copy them elsewhere:

```bash
docker compose exec triage node src/admin.mjs backup          # one more, now
docker compose cp triage:/data/backups ./triage-backups
```

Restore:

```bash
docker compose stop triage
docker compose run --rm triage node src/admin.mjs backup list
docker compose run --rm triage node src/admin.mjs restore triage-2026-12-26T03-16-02-761Z.db
docker compose up -d
```

The replaced database stays in the volume as `triage.db.before-restore-...` until you delete it.

## Upgrade

```bash
git pull
docker compose up -d --build
```

The database is migrated at the start. A newer database is refused by an older program, so write a backup before an upgrade if you may want to go back.

## Personal data

- Ticket text stays on your server: the model runs in the `ollama` container and nothing is sent to a cloud. Everybody with a user or a key can read all tickets.
- The log has times, routes, IDs, labels and names of users and keys, but no ticket text, search words or passwords.
- Tickets older than `TRIAGE_RETENTION_DAYS` are deleted and overwritten in the file. **Backups still contain them** until they rotate out, by default 7 days later; the same is true for a ticket that you delete by hand.
- Exported test cases contain the customers' words. Remove personal data before you commit them, and measure them only with `npm run gate -- --tests FILE`: promptfoo itself treats text such as `{{...}}` and `file://...` in a test file as instructions.

## When something is wrong

| | |
|---|---|
| "The model is not available" | `docker compose ps`, then `docker compose logs ollama model`. Tickets wait and continue by themselves. |
| Tickets take very long | The CPU is busy: set `TRIAGE_MODEL_THREADS` below the number of cores. The first ticket after a pause takes longer because the model is loaded. |
| A ticket is "not classified" | The model failed three times. Label it by hand or press "Try again"; the log has the reason under its number. If the model fails on everything, only the first ticket fails and the rest waits. |
| Nobody can sign in | `user reset NAME`, see above. |

`docker compose logs triage` prints one JSON object per line. For monitoring use `/healthz` and `/readyz`.
