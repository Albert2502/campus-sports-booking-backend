# Status

Where the project actually stands, kept up to date as milestones land and issues get fixed.
`docs/DESIGN.md` is the decision record and changes rarely; this file changes often.

_Last updated: 2026-12-14._

## Current work

_None._

## Milestones

| | Scope | Status |
| --- | --- | --- |
| **M0** | Planning: docs, schema v3, contract update, Jira sync (done 2026-11-12: CB-2, 4, 14, 15, 21, 30 edited; CB-44, 45, 46 created) | Done 2026-11-13 (PR #1 merged; openapi also on Confluence "Document swagger", attachment v2) |
| **M1** | Lab 6: CB-2 repo setup, CB-3 Express server, CB-4 database, CB-14 facilities API, CB-44 facility images API | Done 2026-11-27: CB-2, CB-3 (PR #2, 2026-11-20); CB-4 (docker-compose PR #8); CB-14 (PR #6); CB-44 (reviewed in PR #7, merged into `main` by PR #11). Done out of order, ahead of M1: CB-7, CB-8, CB-9 (PR #2), CB-47, CB-49, CB-10 (PRs #3–#5, 2026-11-20) |
| **M2** | MVP backend tasks from Jira CB (planned after M1) | In progress: CB-15 slots API (PR #9, merged 2026-11-27); CB-35, CB-36 users administration (PR #10, merged 2026-11-27); CB-25 rules API, CB-21 POST /bookings, CB-22 slot hold and release job, CB-23 GET /bookings and GET /bookings/{id}, CB-24 captain's cancellation, CB-37 admin's cancellation (PRs #14–#19, merged 2026-12-11); CB-30 payments with a simulated processor (2026-12-13) |

## Bugs found and fixed

- **Tests, CB-24:** now and then every test of a file failed at once. Cause: `beforeAll`
  rebuilds the test database, which takes about 4 s and sometimes more than Jest's default
  5 s hook timeout. Fix: `testTimeout` 30 s in `package.json`.

## Open issues

- `docs/openapi.yaml`: `location` is not marked `nullable` in `Facility` and `FacilityInput`,
  but the API accepts `null` / `''` and returns `null` for an empty location (the admin
  screen sends `null`). Fix the contract, then sync it to the frontend.
- `docs/openapi.yaml` has 5 lint errors and 6 warnings under `redocly lint` (`nullable-type-sibling` ×3, `struct` ×2, missing 4XX on 4 operations, no license, example server). They were already in the team's original file; the v3 edits added none. To fix in a separate change once the team agrees.
- Merged feature branches stay on GitHub (the dev container cannot delete remote branches); delete them on GitHub when convenient.

## Still to do

- Tokens stay valid after a password change until they expire (DESIGN §5, 4); invalidating
  them needs a password version in `users` (a migration), not planned yet.
- No rate limit yet on `POST /auth/login`, `POST /users/me/password` and
  `POST /auth/password-reset` (anyone can make the app email a known address repeatedly)
  (`express-rate-limit` is in the planned stack, DESIGN §4).
- `APP_URL` falls back to `http://localhost:5173`; a deployment would have to set it, or
  reset links would point to localhost (no deployment is planned).
- `POST /slots` (admin creates slots) is in the contract but not in CB-15; until it
  exists, local slots come from `npm run db:dev-slots` (DESIGN §5, 7).
- Expired sanctions do not reopen accounts by themselves: `users.status` stays `blocked`
  after `ends_at` until an admin lifts the sanction (no job yet; `lift_method = expired` is
  unused). `POST /bookings` already treats a past `blocked_until` as not blocked.
- `GET /users/me/sanctions` (blocked profile) is in the contract but not part of CB-36.
- A confirmed booking (free slot) gets no QR code or email yet: `TODO(CB-31)` in
  `src/services/bookings.service.js`; CB-31 and CB-32 add them.
- `GET /slots` shows a pending booking whose hold has expired as `occupied` until the job's
  next run (at most a minute); `POST /bookings` already treats that slot as free.
- Payments use a simulated processor (`TODO(CB-29)` in `src/services/payment-processor.js`,
  DESIGN §5, 17): nobody is charged; CB-29 plugs in the real provider.
- A confirmed paid booking gets no QR code or email yet: `TODO(CB-31)` in
  `src/services/booking-payment.service.js`.
- `TODO(CB-29)` in `src/services/booking-cancel.service.js`: the admin's cancellation marks
  the payments `refunded` but asks no provider for the money, because there is none yet.
- `TODO(CB-32)` in `src/services/notifications.service.js`: a failed cancellation email is
  only logged; CB-32 adds retries and templates.
- The `openapi.yaml` changes for bookings (status codes, list, detail and cancel rules) must be
  copied to the frontend repo's contract.

## Not yet verified

- `docker/date-initiale.sql` and `docker/cont-nou.sql` (2026-12-14) were run with psql on the
  local PostgreSQL (accounts log in through the API, a second run and a duplicate email are
  refused), not inside the `db` container; the install steps in
  `docs/Manual de utilizare v1.0.docx` were not run with Docker.
- Docker setup (CB-52): not built in the dev container (no Docker). The owner ran the local
  stack on 2026-11-27 and logged in as admin after `db:demo`; image upload through nginx was
  not reported. The Pangolin `docker-compose.yml` was not run. To check locally:
  `docker compose -f docker-compose-alt.yml up -d --build`, then
  `docker compose -f docker-compose-alt.yml exec api npm run db:demo`, log in on
  http://localhost:8080 and upload an image.
- `docker-compose.yml` (CB-4): Docker is not available in the dev container, so the file was
  only checked as YAML; `docker compose up -d` and `npm run db:reset` against it were not run.
  To check locally: `docker compose -f docker-compose-alt.yml up -d db`, `npm run db:reset`,
  `npm test`.
- Image type is checked by the file's first bytes only (JPG / PNG signature); a file that
  starts like an image but is not a valid one is stored. Decoding images would need an image
  library (a new dependency), not planned.
- `/uploads` keeps helmet's `Cross-Origin-Resource-Policy: same-origin`: images load because
  the frontend reaches the API through the Vite proxy (same origin). A frontend on another
  origin would need that header relaxed for `/uploads`.
- `GET /slots` speed ("under 500 ms", CB-15) was measured only on the dev data: 14 days
  (689 slots) in about 12 ms, one day in about 3 ms. No test checks it.
- Two admins blocking or unblocking the same account at once: the row lock on `users` is
  reasoned through, not covered by a concurrency test.
- The release job was checked by calling it from the tests and by its next run time; it
  was not watched running under `npm run dev`.
- Real delivery of the reset email through Ethereal: the dev container cannot open SMTP
  connections. To check locally: put an Ethereal inbox in `.env` (`SMTP_*`), request a
  reset for `ana@campus.test` and open the message on https://ethereal.email.
- Seed corrections (DESIGN §5.2) are checked only by `npm run db:reset` (migrations, then
  `db/seed.sql`) and by querying the data; no application code reads them yet.
- Migration 2's `down` was run once on the dev data (hours copied back from the first open
  day); it is not covered by the automated tests.
