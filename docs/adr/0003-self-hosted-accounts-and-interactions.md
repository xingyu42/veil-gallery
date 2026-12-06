---
status: accepted
---

# Self-hosted accounts and member interactions on Neon Postgres and Upstash Redis

Veil Gallery needs persistent **Member** accounts for **Bookmark**, **Like**, and **View History** to replace its unreleased client-side `localStorage` bookmark store (`src/lib/saved-galleries.ts`) while keeping public browsing cacheable and free of external identity lock-in. **Decision:** Build self-hosted Member authentication directly on the existing **Neon Postgres** (`@neondatabase/serverless` raw SQL, no ORM or external Auth SaaS) and **Upstash Redis** stack. Authenticate with ASCII `username` + Node native `crypto.scrypt` password hashes + `SHA-256`-hashed opaque session tokens in Neon `user_sessions` (`HttpOnly; Secure; SameSite=Lax` 30-day sliding cookie), fronted by a ~10-minute Redis session read cache explicitly evicted on logout, logout-all, password change/reset, and account deletion. Registration is open and protected by Upstash Redis rate limits; email binding is **optional** (with an explicit warning that an unbound account cannot recover forgotten passwords) and uses **Resend** (Vercel Marketplace integration via native `fetch`, gracefully hidden when unconfigured) with hashed single-use 6-digit codes for email verification and password recovery. Interactions are strictly gallery-level: private **Bookmark**, public **Like** (authoritative in `user_likes`, cached for Visitors, contributing `+5` vs `+1` view weight to existing `/popular` Redis ZSETs as **Composite Popularity Score** with window-matched rollback on unlike or deletion), and private deduplicated **View History** (capped at 500 per Member, pauseable, without per-image progress). Interaction tables store zero duplicated gallery metadata (`JOIN galleries` on read, triggering server-side read-through enrichment on rare miss — never trusting client-submitted metadata to populate public `galleries`), and public SSR/ISR routes (especially `/gallery/[id]` with `revalidate = 3600`) remain strictly cookie-free while hydrating Member state client-side via `/api/me/*` and `/api/galleries/[id]/engagement`.

## Considered options

- **Hosted Auth SaaS (Clerk / Auth0 / Supabase Auth)** — rejected: acceptable-use / content-policy risk for an adult-leaning photo catalog, external vendor lock-in, and unnecessary hosted MAU limits or third-party bundle overhead.
- **Auth framework + ORM (Auth.js / Better Auth + Prisma / Drizzle)** — rejected: introduces an extra dependency and abstraction layer solely for a compact raw-SQL codebase (`@neondatabase/serverless`) with straightforward session and credential rules.
- **Stateless JWT sessions** — rejected: cannot guarantee immediate server-side revocation on logout-all-devices, password change/reset, or account deletion without maintaining a revocation check that negates statelessness.
- **Duplicating gallery title/cover snapshots into each interaction table** — rejected: multiplies row footprint against Neon's 1 GB Free tier and causes stale cover/title drift against synced catalog metadata.
- **Reading session cookies inside SSR/ISR Server Components** — rejected: opts `/gallery/[id]` out of Next.js ISR (`revalidate = 3600`), degrading CDN cache hit rates and spiking Neon/upstream traffic per page view.
- **Mandatory email signup or offline recovery codes without email** — rejected: forcing email adds friction to open registration, whereas unremembered offline recovery codes are routinely lost whenever a user forgets their password.
- **Per-image / scroll-based reading progress** — rejected: generates continuous write churn against Neon's 100 CU-hours/month compute cap and adds fragile jump logic across lazily paginated image batches.

## Consequences

- `src/lib/saved-galleries.ts` (`localStorage` bookmarks) is retired completely with no client-to-cloud migration path required.
- Search/catalog indexing and Member accounts share Neon Free tier's 1 GB storage and 100 CU-hours/month compute budget; Redis session read caching, Redis `gallery:likes:{id}` caching for Visitors, gallery-level-only history writes, and cookie-free SSR are mandatory invariants.
- Outbound email verification and password reset via Resend require `RESEND_API_KEY` and a verified custom sender domain (`EMAIL_FROM`); omitting them gracefully disables email UI without breaking local development or core username/password accounts.
- `/popular` Redis ZSETs (`gallery:pv*`) now track **Composite Popularity Score** (`+1` deduplicated view, `+5` active Like, clamped `>= 0` on rollback), while Postgres `user_likes` remains the source of truth for public like counts.
- When Neon is unavailable or throttled, account and personal interaction endpoints degrade gracefully with restrained Chinese copy and zero backend jargon while leaving public **Visitor** browsing unobstructed.
