---
status: accepted
---

# Self-hosted search index on Neon Postgres with ParadeDB pg_search

The upstream API (`veil.ortlinde.com`) exposes no public search or category-filter endpoints (`/v1/galleries` and `/v1/tags` accept only `limit`/`offset`, and `/v1/categories` exposes only 3 of 58 real categories). **Decision:** Build a self-hosted search and catalog index on **Neon Postgres (Free tier, 1 GB storage / 100 CU-hours/mo)** using **ParadeDB `pg_search`** (`chinese_compatible` with `chinese_convert=t2s` for Simplified/Traditional equivalence and BM25 ranking) plus `pg_trgm` for prefix/typo fallback. Index only **Displayable Galleries** (currently ~15k–25k in the dense tail) and all ~159k tags via scheduled **GitHub Actions** direct sync jobs so Vercel's upstream IP quota is untouched. Attach **Gallery Enrichment** (`model_name`, `model_name_cn`, `tags`, `release_time`) via both online read-through writes and low-rate Actions backfill; resolve Chinese↔pinyin model lookup via automatic **Model Alias Expansion** learned from enriched rows rather than a manual synonym table, leaving room to add `pgvector` later on the same table if cross-language semantic search is needed. Clicking any tag now navigates directly to search (`/search?tag=...`), retiring `/api/tag-preview` and 308-redirecting `/tag/[name]`.

## Considered options

- **Pagefind Node API (`addCustomRecord`) + R2 static chunks** — rejected: zero-DB and lowest runtime cost, but cannot accept live read-through Gallery Enrichment writes and has weaker CJK/mixed-script typo & phrase relevance.
- **Self-hosted Meilisearch** — rejected: strong instant search-as-you-type UX, but requires maintaining a dedicated VPS with ≥2 GB RAM to avoid indexing OOM and lacks built-in `t2s` conversion without preprocessing.
- **Upstash Search** — rejected as primary engine: hybrid semantic weighting excels at conceptual cross-language recall, but drifts on exact model names, studio names, and issue numbers (`Vol.447`); tying into an existing Upstash account also risks billing changes if upgraded.
- **Upstash Redis (existing KV)** — rejected: lacks native full-text inverted indexes; scanning or DIY tokenization would exhaust the 500K commands/month free quota.
- **Manual cross-language synonym table** — rejected: high maintenance burden; replaced by automatic Model Alias Expansion and an optional future `pgvector` column.

## Consequences

- Restores full 58-category filtering on `/galleries` and full ~159k tag search on `/tags`, while removing the strict `60/5min` `/v1/tag/{name}/preview` upstream dependency and `rl:tag-preview` bucket.
- Neon's 100 CU-hours/month free compute cap becomes a shared budget that must be protected via CDN caching (`s-maxage=300`), 300ms input debounce, and keeping high-frequency counters (PV, rate limits) in Upstash Redis.
- Neon History Retention should be kept short (e.g., 6 hours) and syncs must use incremental upserts rather than truncate-and-reload to prevent storage bloat.
- When Neon is unconfigured or unavailable, unfiltered `/galleries` falls back to the existing upstream path while `/search` and filtered views show a graceful degraded state.
