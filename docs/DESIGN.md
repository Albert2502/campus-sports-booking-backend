# Campus Sports Booking (backend) — design record

Everything agreed with the owner before implementation started. This is the reference for
what the project *is* and *why*. When a decision here changes, change it here first, with a
dated note on what changed and why.

> **Status:** agreed 2026-11-12. Milestones in §7; progress in `docs/STATUS.md`.

---

## 1. What it is

A web platform where the students and teachers of one university (USV) book campus sports
facilities (halls, courts) without overlaps and under fairness rules. University course project
("Ingineria programelor"), team of two: Galan Albert and Butnariu Alexandru. There are two
repositories: `campus-sports-booking-backend` (Node.js/Express REST API, PostgreSQL) and
`campus-sports-booking-frontend` (React SPA, mobile first). Run locally only (no deployment in
scope). The full background lives in `docs/backend-context.md` and `docs/frontend-context.md`;
the API contract is `docs/openapi.yaml`; the data model is `docs/erd.puml` / `docs/erd.png`.

Sources: Confluence space "Proiect_lab_IP" (techthieves.atlassian.net), Jira project **CB**
"Campus booking" (same site; CB-n = the old TEC-n), Figma prototype
`T0Jv1Xx6X947N9zoyUwLuC` ("Prototip – Rezervare facilități sportive"; pages Utilizator,
Componente, Administrator).

**Precedence:** where the context files and this record differ (they still say "TO CONFIRM"
or "OPEN" for several points decided here), this record wins.

## 2. Names and glossary

| Term | Meaning / notes |
| --- | --- |
| Captain (căpitan) | The user who made a booking. A role of a booking, not an account type. |
| Facility (facilitate) | A hall or court. Status `active`, `maintenance` or `inactive`. |
| Slot (interval) | A time slot of a facility (`time_slots`); availability `free`, `occupied`, `closed`. |
| Opening hours (program) | Per weekday in `facility_hours` (7 days, each open with hours or closed); no rows = no restriction (DESIGN §5, 6; was `facilities.opens_at`–`closes_at` in schema v3). |
| Soft delete | "Dezactivează" = `status = inactive`; there is no hard delete of facilities. |
| Booking rules | The single `booking_rules` row; business limits are read from it, never hard-coded. |
| Planificator | The scheduler (node-cron jobs), not an endpoint. |

UI copy is Romanian; code identifiers, comments and commit messages are English.

---

## 3. Agreed requirements

The business rules and open questions from the context files stand (`docs/backend-context.md`
§5, `docs/frontend-context.md` §5). Open questions (teacher vs student, auctions, exact sanction
rule, refunds, displaced users) stay configurable and are **not** invented. Below: what was
decided on top of them during planning (2026-11-12).

### Facilities (schema v3)

- **Facilities carry description, opening hours, status and images.** *Why:* the Figma admin
  screens show them and the team (Albert + Alexandru) chose to bring the database up to the
  prototype. *Rejected:* implementing only the v2 fields (would leave Figma fields unbacked).
- **`status` enum (`active`, `maintenance`, `inactive`) replaces the `active` boolean.** *Why:*
  one field, no impossible combinations. *Rejected:* a second boolean `under_maintenance`.
- **`maintenance`: the facility stays listed with its badge, its slots show `closed` and nobody
  can book them (`FACILITY_CLOSED`).** `inactive`: hidden from everyone but the admin.
  `facility_closures` stays for dated closures.
- **Price is per hour (`price_per_hour`); `requires_payment` is dropped; price 0 = free.**
  Slot price = slot duration in hours × `price_per_hour`; an open-match place = slot price /
  `total_places`, rounded to 2 decimals. A booking is created `pending` when its price > 0,
  otherwise `confirmed`. *Why:* matches Figma ("Preț / oră") and keeps one source of truth.
  *Rejected:* keeping `price_per_slot`; keeping `requires_payment` next to the price.
- **Opening hours limit students only.** Students and anonymous visitors do not see slots outside
  the opening hours (GET /slots leaves them out); if a student books one by id the answer is
  404 `NOT_FOUND`, as if the slot did not exist. Teachers and admins see and book them. The admin
  may create slots outside the hours. *Rejected:* display-only hours; a dedicated
  `OUTSIDE_OPENING_HOURS` error code.
- **Several images per facility (`facility_images`), uploaded to the backend's disk.** JPG/PNG,
  ≤ 5 MB, ≤ 5 per facility; the first image (lowest `position`) is the thumbnail; files are
  served from `/uploads`. *Rejected:* image URLs only (Figma shows drag-and-drop upload); a single
  image column.
- **No hard delete of facilities.** "Dezactivează" sets `status = inactive`, "Reactivează" sets
  it back. *Why:* bookings and reports reference facilities; a delete would cascade into history.
  *Rejected:* DELETE restricted to unused facilities.
- **GET /facilities filters with `status` = `active` (default) | `maintenance` | `inactive` |
  `all`;** values other than `active` are admin-only. *Rejected:* a separate admin route.
- **Facility search ("Caută facilitate") is client-side** (name and location, diacritics
  ignored). *Why:* a handful of facilities; no contract change. *Rejected:* a `q` parameter.

### Process

- **Lab 6 first (skeleton + facilities CRUD with images, FE↔BE demo), then the MVP from Jira
  CB.** Albert sets up both repos and the first steps; then Alexandru joins.
  *Changed 2026-11-20:* the minimal setup arrives with Alexandru's login and main page branch
  (§5, "Decided during implementation", 1).
- **One branch per task, `feature/CB-<n>-<slug>`, PR into `main`, reviewed by the teammate.**
  PRs are opened only after asking. The planning docs use `feature/CB-1-planning-docs`.
  *Changed 2026-11-20:* a branch may group several tasks when they ship together, with one
  commit per step (§5, "Decided during implementation", 2).
- **Jira is updated directly** (the import CSV is no longer maintained). `docs/openapi.yaml` in
  the repos is the canonical contract; the Confluence attachment mirrors it.
- **Coding style: Google JavaScript style, enforced with current tools.** ESLint 10 flat config
  (`@eslint/js` recommended + prefer-const, no-var, eqeqeq, camelcase) and Prettier configured to
  Google formatting (2 spaces, single quotes, 80 columns, semicolons, trailing commas), plus
  `eslint-config-prettier`. *Rejected:* `eslint-config-google` (last release 2019, eslintrc only,
  uses rules ESLint 9 removed); pinning ESLint 8 (end of life).
- **Node.js 24 LTS** (`engines >=24`, `.nvmrc`), falling back to `>=22` only if 24 cannot be
  installed in the dev container.

### Non-negotiables

- Business limits come from `booking_rules`; money amounts are computed on the server.
- The API enforces permissions; hiding UI elements is never the only protection.
- Errors always use the `Error` body (`code`, `message` in Romanian, optional `details`).
- No secrets or `.env` in git; `.env.example` with placeholders only.
- No mock data or fallbacks in app code to make something look like it works.

---

## 4. Architecture

### Stack

Node.js 24 + Express 5 (JavaScript, CommonJS), PostgreSQL 16, Sequelize 6 + `pg`,
`sequelize-cli` for migrations/seeders, `zod` for validation (same shapes as openapi),
`swagger-ui-express` + `yaml` serving `docs/openapi.yaml` at `/api/docs`, `helmet`, `cors`,
`morgan`, `dotenv`, `multer` 2 (image upload), Jest + Supertest on a separate test database,
nodemon. Later (MVP): `jsonwebtoken`, `bcrypt`, `express-rate-limit`, `node-cron`, `nodemailer`,
`qrcode`. Exact versions are pinned when each package is added; every package is checked on npm
first.

### Structure

Three layers per module, as in the team's component diagram: **routes → controllers → services
→ repositories**. Controllers parse/validate and call a service; services hold business rules;
repositories hold the Sequelize queries. No business logic in controllers, no SQL in services.

```
src/  app.js  server.js  config/  routes/  controllers/  services/  repositories/
      models/  middleware/ (validation, errors; auth later)  jobs/ (later)
db/   schema.sql  seed.sql        uploads/ (gitignored)
tests/   docs/
```

All routes live under `/api/v1`. CORS allows the Vite dev origin.

### Data model

`db/schema.sql` (v3) and `db/seed.sql` are the first migration and the seeder, applied as they
are through `sequelize-cli`. Sequelize models mirror the tables and never `sync()` the schema.
Special constraints stay in SQL: one active booking per slot (partial unique index), no
overlapping slots per facility (exclusion constraint), payment belongs to exactly one of
booking/sanction, opening hours both-or-neither and `closes_at > opens_at`.

### Key flows

- Facilities CRUD (Lab 6): GET /sports, GET /facilities (status filter), GET/PATCH
  /facilities/{id}, POST /facilities, POST/DELETE facility images. Auth does not exist yet in
  Lab 6, so admin-only routes are open with `TODO(CB-8)`; CB-8 adds `requireRole('admin')`.
  *Changed 2026-11-20:* CB-8 arrived with the login branch (§5, 1), so the admin-only
  facility routes use `requireAuth` + `requireRole('admin')` from the start.
- Booking, payment, cancellation, scheduler: per the MVP Jira tasks (CB-21 … CB-37).

---

## 5. Decisions

### Ruled during planning

1. **schema.sql/seed.sql edited in place to v3 (one-time exception).** The context said to use
   them as they are; nothing is built or deployed yet, so the team accepted editing them
   directly instead of adding a migration. Future changes go in new migrations. Not open to
   override silently.
2. **Seed corrections made with v3:** booking 2 (free facility) is `confirmed` instead of
   `pending` (it would have been released by the 10-minute hold job and contradicts the
   contract); the open-match place payment is 4.29 (60 / 14) instead of 10.00; Dan's
   `blocked_until` equals his sanction's `ends_at` instead of NULL. Volei is the facility in
   `maintenance` (as in Figma).
3. **Local database:** docker-compose with PostgreSQL 16 for the team (extended to the whole
   app on 2026-11-27, §5 item 10); the cloud dev container
   uses its locally installed PostgreSQL 16 (no Docker there).
4. **ERD rendering:** `docs/erd.puml` uses `!pragma layout smetana` so it renders with the
   PlantUML jar alone (no Graphviz).

### Decided during implementation

1. **Login and main page before the rest of M1, with the setup they need (2026-11-20).**
   Alexandru asked for the login page and the main page while `main` held only the planning
   docs, so branch `feature/CB-7-login-and-home-api` brings the minimal setup with them: CB-2
   configs, CB-3 Express server, CB-4 database, then CB-7, CB-8, CB-9 and the facilities list
   from CB-14. The rest of M1 (CB-14 details and CRUD, CB-44) builds on this setup instead of
   redoing it. *Rejected:* waiting for the setup from Albert (blocks the pages); building on
   the `demo/login-booking` branch (it skips this design: no Sequelize, cors or Swagger).
2. **Commit rules for task branches (2026-11-20).** Message
   `feat(<Jira task name>):CB-<n> -- <short description>`, several small commits per branch
   (one per step), no source file over 600 lines in a commit. `package-lock.json` is the
   exception: npm generates it and it stays in git so everybody installs the same versions.
   Each repo gets one PR into `main` for Albert's review. *Rejected:* leaving the lockfile
   out of git (installs would drift between us).
3. **The institutional email domain is configuration (2026-11-20).** `POST /auth/login`
   accepts only emails ending in `@ALLOWED_EMAIL_DOMAIN` (`.env`; `campus.test` for the seed
   accounts), otherwise 400 `VALIDATION_ERROR` on `email`. A wrong password and an unknown
   email both answer 401 `INVALID_CREDENTIALS` in the same time (bcrypt runs against a dummy
   hash). *Rejected:* hard-coding `usv.ro` (the seed accounts could not sign in).
4. **In-app password change next to the email reset (2026-11-20, CB-49).** The profile's
   "Schimbă parola" needs a change for signed-in users, which the contract did not have, so
   `POST /users/me/password` was added (current + new password, 204). A wrong current
   password answers 422 `WRONG_PASSWORD` (a business rule, like the other 422 codes); invalid
   data answers 400. New passwords have 8–72 **bytes**: bcrypt ignores what comes after 72
   bytes, so longer ones are refused instead of silently cut (`src/validation/password.js`,
   shared with the reset in CB-10). Blocked accounts may change their password. Tokens
   issued before the change stay valid until they expire (8 h): the JWT carries no password
   version. *Rejected:* only the email reset (the owner wanted both); invalidating old
   tokens now (needs a migration with a password version, a separate task).
5. **Password reset by email (2026-11-20, CB-10).** As in openapi.yaml: the reset token is
   a JWT valid 1 hour, signed with `JWT_SECRET` + the user's current password hash, so it
   stops working once the password changes, with no table for used tokens. The email (nodemailer,
   SMTP from `.env`; Ethereal in development) links to `APP_URL/resetare-parola?token=...`.
   `POST /auth/password-reset` answers 202 for any well-formed email and sends without
   waiting, so known and unknown emails answer alike; a failed send is logged, not
   retried (the user can ask again). Blocked accounts can reset too, as they can change the
   password (§5, 4). The new hash is written only if the old one is unchanged, so a link
   works once even under simultaneous requests. Tests always use nodemailer's JSON transport, even
   when `.env` has SMTP settings. *Rejected:* a `password_resets` table (the contract asks
   for none); awaiting the send (timing reveals which emails exist); logging the link
   instead of sending it (owner's choice).
6. **Facility details from Figma, through migration 2 (2026-11-24, CB-14).** The Figma
   facility form (frame "Admin – Facilități", drawer) has more than schema v3: opening hours
   per weekday with a "closed" switch, a minimum booking length, amenities ("Dotări") and a
   maintenance reason. The owner chose to store all four:
   - `facility_hours (facility_id, weekday 1–7 = Mon–Sun, is_closed, opens_at, closes_at)`:
     a facility has either all 7 days (open with hours, or closed) or none, which means no
     restriction. It replaces `facilities.opens_at` / `closes_at`; the migration copies them
     to all 7 days, then drops them. The opening-hours rule of §3 applies per weekday.
   - `facilities.min_booking_minutes`: 30, 60, 90 or 120 (default 60).
   - `facilities.amenities`: array of the enum `facility_amenity` (vestiare, nocturna, dus,
     echipament, parcare), the fixed list from Figma; a new option means a small migration.
   - `facilities.maintenance_note`: optional text shown with "În mentenanță". It exists only
     while the status is `maintenance`: sending one with another status answers 400, and
     leaving maintenance clears it (owner's choice, so an old reason never reappears).
   The change is a new migration (schema.sql stays v3). seed.sql has to match, because the
   seeder runs after all migrations, so it is edited to fill the new fields instead of
   `opens_at` / `closes_at` — a second, deliberate exception to "seed as-is". *Rejected:*
   keeping `opens_at` / `closes_at` as default hours with per-day exceptions (two places to
   read hours from); folding everything into a schema.sql v4 (the v3 edit was a one-time
   exception); free-text amenities and durations (Figma shows fixed choices).
7. **Slots for the calendar: GET /slots and GET /slots/{slotId} (2026-11-26, CB-15).**
   Built on `feature/CB-14-facilities-api`, because the opening-hours rule reads
   `facility_hours` from migration 2. One SQL query computes the availability:
   `closed` when the facility is in `maintenance` or a `facility_closures` row overlaps the
   slot, even if the slot has a booking; otherwise `occupied` when a booking is `pending`,
   `confirmed` or `checked_in`; otherwise `free`. Visibility follows §3 by role (students
   and visitors: only inside the opening hours; inactive facilities: admin only), and
   GET by id answers 404 for a slot the caller may not see. Days and times are local
   (Europe/Bucharest): `date` runs from local midnight to midnight (default: today),
   `fromTime` / `toTime` compare the local start and end. `date` excludes `from` / `to`;
   `from` and `to` come together and span at most 31 days. `POST /slots` (admin) is not
   part of CB-15. For local data, `npm run db:dev-slots` fills the next 14 days with slots
   as long as the facility's minimum booking length, inside its opening hours (08:00–22:00
   without hours), skipping overlaps; it is not part of `db:reset`, so the tests keep the
   seed. *Rejected:* Sequelize models with includes (availability needs EXISTS checks and
   local day boundaries); computing slots on the fly from the opening hours (bookings
   reference `time_slots` rows); adding the generated slots to seed.sql (fixed rows go
   stale, and the tests rely on the seed as it is).
8. **Users administration: list, details, blocking and unblocking (2026-11-26, CB-35,
   CB-36).** Numbered after §5, 6–7, which are on the open facilities and slots branches.
   - `GET /users` (admin): sorted by name, then id. `q` searches name and email without
     regard to case, literally (`%` and `_` match only themselves); diacritics count. One
     query per page computes the `UserProfile` figures (bookings this month, no-shows); a
     page past the end returns no items and the real total.
   - Blocking, `POST /users/{userId}/sanctions` (admin): one transaction with the user's
     row locked. 404 for an unknown user; 403 `FORBIDDEN` for an admin's account (an admin
     could otherwise lock the others out); 409 `ALREADY_BLOCKED` while a sanction is active
     (not lifted, and no end or an end in the future). `endsAt` defaults to now +
     `ban_months` (PostgreSQL date arithmetic, so 31 August + 6 months is the end of
     February) and `fineAmount` to `unban_fine_amount`; `users.status = blocked` and
     `blocked_until = endsAt` are written in the same transaction.
   - Unblocking, `PATCH /sanctions/{sanctionId}` with `lifted: true` (admin): any sanction
     not lifted yet, even one past its end, because no job reopens accounts yet and an
     expired sanction must not leave an account stuck. The account becomes `active`, or
     stays blocked until the latest end of its other active sanctions. A lifted one
     answers 409 `ALREADY_LIFTED`.
   - `ALREADY_BLOCKED` and `ALREADY_LIFTED` were added to the contract's error codes.
   *Rejected:* 409 for blocking an admin (a permission rule, not a state conflict); a
   query per user for the figures (21 queries for a page of 20); refusing to lift an
   expired sanction (the account would stay blocked with no way out).
9. **One time zone for days and hours: Europe/Bucharest (2026-11-27).** The app serves one
   campus in Romania, so "today", calendar days and the hours of slots are Romanian local time
   (`env.timeZone` in the backend, a constant in the frontend's `src/lib/dates.js`), whatever
   the time zone of the server or of the visitor's device. `date` in `GET /slots` is a
   Romanian calendar day; timestamps in the API stay ISO 8601 with an offset, and daylight
   saving time is handled by the time zone rules, not by fixed offsets. Owner's decision.
   *Rejected:* the device's time zone (a visitor abroad would see days that differ from the
   API's `date`); UTC days (a day would start at 02:00 or 03:00 local time).
10. **The whole app runs with Docker Compose (2026-11-27).** The backend's compose file
   starts PostgreSQL 16, the API (its own image; migrations run on start)
   and the frontend (built from `../campus-sports-booking-frontend`, served by nginx, which
   proxies `/api` and `/uploads` to the API). The test data is loaded only by hand with
   `docker compose exec api npm run db:demo` (seed, dev passwords, dev slots). Owner's
   decision. Two files, same stack: `docker-compose.yml` runs it behind Pangolin
   (https://ip.albertgalan.ro), with no published port and the frontend on the external
   `pangolin_frontend` network as `campus-sports-web`; `docker-compose-alt.yml` runs it
   locally, with the app, the API and PostgreSQL published on 127.0.0.1 (owner's decision:
   the default file is the one the owner deploys). Changes planning item 3, "docker-compose
   with PostgreSQL 16": the database alone starts with
   `docker compose -f docker-compose-alt.yml up -d db`.
   *Rejected:* seeding automatically on start (the owner wants it manual; a seed that runs
   on every start would also clash with real data); a compose file in each repo (one file
   starts everything, and the frontend has no service of its own to run without the API).
11. **Rules: GET /rules and PUT /rules (2026-12-09, CB-25).** GET is public; PUT (admin)
   takes the whole `Rules` object, as in the contract, and overwrites the single
   `booking_rules` row. The rules are read on every request, so a change applies to the
   next booking without a restart. *Rejected:* PATCH with partial fields (the contract has
   PUT with all fields required); caching the rules (a change would apply late).
12. **Creating a booking, POST /bookings (2026-12-09, CB-21).** One transaction, with the
   user's row and then the slot's row locked (`FOR UPDATE`), in this order of checks:
   blocked account (403 `ACCOUNT_BLOCKED`, with `blockedUntil` and the fine of the active
   sanction); slot unknown or not visible to the caller (404, DESIGN §3: students outside
   the opening hours, non-admins on inactive facilities); monthly limit (422
   `MONTHLY_LIMIT_REACHED`); facility not `active` or a closure over the slot (409
   `FACILITY_CLOSED`, also for the admin on an inactive facility); slot already started (422
   `SLOT_IN_PAST`); slot occupied (409 `SLOT_TAKEN`); team (404 unknown, 403 when the user
   is neither its captain nor a member, 422 `SPORT_MISMATCH`); `totalPlaces` (default the
   facility's capacity; more answers 400). Then the booking is created `pending` when the
   slot's price > 0, otherwise `confirmed` with `confirmed_at`, and the captain is added to
   `booking_participants` as `joined`, so `joinedPlaces` counts them.
   - The monthly limit counts the bookings of the **slot's local month**, from
     `v_monthly_bookings` (pending, confirmed, checked-in, no-show), so a booking for next
     month uses next month's allowance, as the profile's `bookingsThisMonth` does.
   - A block whose `blocked_until` has passed no longer stops a booking (no job reopens
     accounts yet, §5, 8).
   - `details.auctionAvailable` is true when the slot has an auction still open
     (`auction_closes_at` in the future); auctions themselves are not in the MVP.
   - The slot is locked in its own statement before it is read: under READ COMMITTED, a
     single `SELECT ... FOR UPDATE` re-checks only the locked row, and its subqueries would
     miss a booking committed while it waited. Checked by a test with 8 simultaneous
     requests (one 201, seven 409); with the single statement the test fails.
   *Rejected:* the current month for the limit (a student could book every day of next
   month on the last day of this one); relying on the unique index alone (the second
   request would get a 500 instead of `SLOT_TAKEN`); letting any user book with any team.
13. **Temporary hold, the release job (2026-12-09, CB-22).** A pending booking holds its
   slot `env.bookingHoldMinutes` (10) minutes from `created_at`; it is a constant, not a
   `booking_rules` column, because the contract fixes it at 10 and a new column needs a
   migration. A node-cron job (`src/jobs/release-expired-holds.js`, started by
   `server.js`, not by `app.js`, so the tests never schedule it) runs every minute
   with `noOverlap` and marks expired pending bookings `released`; confirmed ones are never
   touched. POST /bookings also releases the expired holds of the slot it books, so a slot
   is bookable as soon as its hold ends, without waiting for the job. A failed run is
   logged (node-cron would only emit an event). `node-cron` 4.6 is added for this, as
   planned in §4. *Rejected:* `setInterval` (the stack names node-cron); a
   `booking_rules.hold_minutes` column (migration, and the contract says 10).
14. **Listing and reading bookings (2026-12-09, CB-23).** `GET /bookings` shows a user the
   bookings where they are captain or an `invited`/`joined` player; the admin sees all of
   them, and `userId` (admin only, otherwise 403) narrows to one user in the same sense.
   `upcoming` = the slot has not ended (soonest first), `past` = ended (latest first),
   `all` = latest first; `status` and `facilityId` filter further; pages as in §6.
   `GET /bookings/{id}` is for the admin, the captain and invited or joined players (403
   for others, 404 for an unknown id); the admin and the captain see every payment, a
   player only their own. A payment's `purpose` is `booking` when the captain paid it and
   `open_match_place` otherwise. `freeCancelUntil` is given only for pending and confirmed
   bookings. *Rejected:* showing every payment to every player (other players' payments
   are not theirs to see); `upcoming` by start time (a game in progress would vanish from
   "Viitoare").
15. **Cancelling by the captain (2026-12-10, CB-24).** `POST /bookings/{id}/cancel`, in one
   transaction with the booking's row locked: 404 unknown, 403 anyone but the captain, 409
   `ALREADY_CANCELLED` for a `cancelled` or `released` booking, then 422
   `CANCEL_WINDOW_PASSED` when somebody's payment was accepted (as the contract says; what
   happens to paid bookings is still open), when the booking is checked in or a no-show, or
   when less than `free_cancel_hours` are left. A blocked captain can cancel. The answer is
   the `BookingDetail`, so the client sees the new state without another request.
   - The invited and joined players get an email (nodemailer, sent without waiting), each
     recorded in `notifications` (`booking_cancelled`) once sent. A failed email is logged
     and does not undo the cancellation. Retries and templates are CB-32.
   *Rejected:* a separate code for paid bookings (the contract names
   `CANCEL_WINDOW_PASSED`); only writing to `notifications` (its `sent_at` would claim an
   email that nobody got).
16. **The admin cancels any booking (2026-12-10, CB-37).** The same endpoint: for the admin,
   `reason` is required (400 `VALIDATION_ERROR` on `reason`), also for their own bookings,
   and neither the 4-hour limit nor a payment stops them; only a `cancelled` or `released`
   booking answers 409. `bookings.cancelled_by` keeps the admin, and in the same
   transaction every accepted payment, other players' too, becomes `refunded` with
   `refunded_at`. Asking the provider for the money comes with the provider (CB-29); until
   then nobody is really charged. The captain and the players get the cancellation email,
   with the reason. *Rejected:* a separate admin endpoint (the contract has one); refusing
   to cancel checked-in or no-show bookings (the contract says any booking, at any time).
17. **Paying a booking with a simulated processor (2026-12-13, CB-30).**
   `POST /bookings/{id}/payments`, captain only (403 otherwise; paying a place in an open
   match comes with the teams work). One transaction on the locked booking row, so two
   payments cannot both succeed. The amount is the slot's price, computed on the server.
   - **No real provider yet (owner's decision):** `src/services/payment-processor.js` stands
     in for it (`TODO(CB-29)`): the token `tok_test_decline` is declined, any other token is
     accepted. Every attempt is saved in `payments` (`accepted` or `declined`).
   - **Accepted:** the booking becomes `confirmed` (`confirmed_at`); 201 `{payment, booking}`.
     The QR code and the email come with CB-31 / CB-32.
   - **Declined (changed 2026-12-13, owner's decision):** 402 `PAYMENT_DECLINED` and the
     booking **stays `pending`** until its hold expires, so the user can retry or cancel
     (`POST /bookings/{id}/cancel`). The contract and CB-30 first said a decline releases the
     slot at once; that left no way to retry.
   - Already confirmed → 409 `ALREADY_PAID`; cancelled, released or no-show → 409
     `ALREADY_CANCELLED`; a pending booking whose hold expired before the job ran is released
     here, then 409 `ALREADY_CANCELLED`.
   *Rejected:* a frontend-only "payment accepted" page (the booking would still expire after
   the hold); releasing the slot on a decline (no retry).

---

## 6. Interface / client

REST + JSON, camelCase fields, ISO 8601 dates with time zone, pagination with `page`/`pageSize`
→ `{items, meta}`. The contract is `docs/openapi.yaml`; it is changed first, then the code.

---

## 7. Milestones

| | Scope |
| --- | --- |
| **M0** | Planning: docs, schema v3, contract update, Jira sync. |
| **M1** | Lab 6: CB-2 repo setup, CB-3 Express server, CB-4 database, CB-14 facilities API (+ status filter, soft delete), CB-44 facility images API. |
| **M2** | MVP (Jira CB): auth CB-7…10, slots CB-15, bookings CB-21…25, payments/QR/email CB-29…32, admin CB-35…37, tests CB-40, docs CB-43. Planned in detail after M1. |

**Gate for M1:** `npm run lint` and `npm test` pass; `db:reset` rebuilds the database from
scratch; the frontend admin Facilities screen creates, edits, deactivates and uploads images
against this API locally.
