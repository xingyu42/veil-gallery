---
status: accepted
---

# Self-hosted stealth admin console on Member authentication and Neon/Redis

Veil Gallery needs a lightweight operator console (`/admin`) for inspecting Neon/Redis/Resend service health and catalog sync status, moderating **Member** risk (pausing open registration, forcing logout, banning/unbanning, deleting accounts), concealing broken or unwanted galleries (**Hidden Gallery**), patrolling `/popular` rankings, and reviewing an **Audit Log** — without introducing external admin SaaS or extra login credentials. **Decision:** Reuse existing Member `vg_session` authentication and initialize a single fixed `admin` account (`role = 'admin'`, `must_change_password = TRUE`) with a cryptographically random 20-character one-time password inserted idempotently via `WHERE NOT EXISTS` during `npm run db:migrate` (plus an idempotent Node-runtime startup fallback in `src/instrumentation.ts`), printing the initial password once in logs, displaying an urgent in-app password-change banner until updated, and supporting recovery via bound Resend email reset or local CLI `npm run admin:reset-password`. Non-admins and **Visitor**s receive stealth HTTP 404 (`notFound()` / `{ error: "Not Found" }`) across `/admin` and `/api/admin/*`. Catalog hiding stores `galleries.hidden_at` directly inside `DISPLAYABLE_GALLERY_SQL` + a Redis `gallery:hidden` cache + `revalidatePath`, preserving `hidden_at` across upstream syncs while keeping `/gallery/[id]` strictly cookie-free (`revalidate = 3600`). Operational switches (`registration_paused`) live in `sync_state` fronted by a 60s Redis cache, `admin_audit_logs` is bounded to the newest 1,000 rows, and `/admin` uses manual refresh (zero polling) to protect Neon's 100 CU-hours/month Free tier.

## Considered options

- **Environment-variable admin allowlist (`ADMIN_USERNAMES`)** — rejected per operator preference: requires pre-registering an account and redeploying env vars before admin access exists, whereas first-boot `admin` works immediately on fresh databases while `admin` stays reserved against public registration.
- **Separate hardcoded `/admin/login` password** — rejected: adds a second brute-force surface, forfeits email password recovery, and prevents attributing Audit Log entries cleanly to a Member account.
- **Hard-deleting unwanted galleries from Neon `galleries`** — rejected: scheduled GitHub Actions syncs would immediately re-insert upstream galleries, whereas `galleries.hidden_at` persists across `UPSERT`s and remains reversible.
- **External hosted admin panel or live auto-polling dashboard** — rejected: unnecessary vendor/framework overhead and continuous Neon compute burn against the 100 CU-hours/month cap.

## Consequences

- `users` gains `role`, `must_change_password`, `disabled_at`, and `disabled_reason`; banned accounts are rejected at login (`403`) and excluded in `getSession`, while banning optionally cleans and rolls back public Likes and **Composite Popularity Score**.
- `galleries.hidden_at` extends `DISPLAYABLE_GALLERY_SQL`, automatically concealing **Hidden Gallery** entries from discovery feeds, category filters, `/search`, `/popular`, `/gallery/[id]` (404), PV beacons, and Member bookmark/like/history lists without leaking database details.
- Initial `admin` bootstrap password appears only in the migration or initial Node server log; binding an email or keeping local CLI access for `npm run admin:reset-password` provides recovery when deployed on Vercel Serverless.
