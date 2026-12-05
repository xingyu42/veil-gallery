# Veil Gallery

Proxied gallery browsing and self-hosted catalog discovery over an upstream photo API, with Edge image delivery and shared upstream quota.

## Language

### Image Delivery

**Canonical Image URL**:
The image request identity `/api/image/{id}` with no cache-busting query. Only this URL may hold a successful long-lived image response.
_Avoid_: busted URL, retry URL, variant URL

**Cache Key Fragmentation**:
Multiple browser/CDN entries for the same logical image because temporary query variants were stored as distinct success keys, leaving the Canonical Image URL cold.
_Avoid_: cache pollution (too vague), multi-key success

**Same-URL Retry**:
A client re-request of a failed image that always uses the Canonical Image URL (no `?r=` or equivalent).
_Avoid_: cache-bust retry (as primary success path), hard refresh

**Reload Generation**:
A client-only counter (or nonce) used to remount the image element after a manual retry. It must never be appended to the Canonical Image URL as a cache-busting query.
_Avoid_: attempt (when it implied `?r=`), cache buster, retry query

**Negative Cache**:
A short-lived non-success entry on an image URL meant to dampen stampede against Edge/upstream after failures or missing objects. Policy is **status-split**: steady misses (e.g. missing object) may stay negative-cached longer; transient gateway failures must not block Same-URL Retry.
_Avoid_: error cache (ambiguous with application error pages), soft fail cache, one-size negative TTL

**Steady Miss**:
A non-success image outcome expected to remain true for a while (prototype: object not uploaded / 404). Legitimate target of longer Negative Cache.
_Avoid_: hard failure, permanent error (404 may later become 200 when upstream uploads)

**Transient Image Failure**:
A non-success image outcome that may clear quickly (prototype: gateway timeout, bad gateway, brief upstream blip). Must remain compatible with Same-URL Retry without cache-busting.
_Avoid_: soft error, flaky load (UI-only phrasing)

### Search & Indexing

**Displayable Gallery**:
An upstream gallery with at least one uploaded image and a valid cover image, making it viewable by visitors. Excludes un-uploaded placeholder galleries.
_Avoid_: available gallery, clean gallery, valid gallery

**Gallery Summary**:
The lightweight listing attributes of a gallery provided by the upstream gallery list feed (title, category, cover, uploaded image count, and update timestamp).
_Avoid_: gallery metadata, list row

**Gallery Enrichment**:
Extended gallery attributes available only from single-gallery or single-image upstream responses — model names (Latin and Chinese), tag list, and release time — attached to a gallery progressively.
_Avoid_: gallery metadata, detail cache, extra fields

**Image Metadata**:
Per-image attributes presented in the lightbox sidebar (dimensions, orientation, parent gallery reference, tags, image ID, and position).
_Avoid_: metadata (unqualified), gallery metadata

**Hybrid Tag Filter**:
A gallery tag filter that matches both explicit tags from Gallery Enrichment and phrase hits against a gallery's title or category, so un-enriched galleries remain discoverable by tag.
_Avoid_: fuzzy tag filter, fallback tag search

**Model Alias Expansion**:
Automatic query expansion that links a Chinese model name to its corresponding Latin/pinyin name learned from already-enriched galleries, without maintaining a manual synonym table.
_Avoid_: synonym table, manual mapping

### Member & Interactions

**Visitor**:
An unauthenticated reader browsing Veil Gallery publicly without signing in.
_Avoid_: guest, anonymous user, unlogged user

**Member**:
A registered reader signed in to a Veil Gallery account with access to private Bookmarks, public Likes, and personal View History.
_Avoid_: user (when ambiguous with Visitor), account holder, subscriber

**Bookmark**:
A private gallery-level save in a Member's personal collection, visible only to that Member and excluded from public popularity rankings.
_Avoid_: favorite, saved item, star, like

**Like**:
A public gallery-level endorsement from a Member that appears in their personal liked list, increments the gallery's public like count, and boosts its Composite Popularity Score.
_Avoid_: upvote, heart, bookmark, favorite

**View History**:
A private, gallery-level chronological log of Displayable Galleries a Member has opened, deduplicated per gallery and optionally paused by the Member.
_Avoid_: watch history, browsing log, reading progress

**Composite Popularity Score**:
A time-windowed ranking signal combining deduplicated gallery views and active Member Likes (weighted higher than a single view) to order the Popular boards.
_Avoid_: PV score, hot score, view count, like rank

**Administrator**:
A privileged Member authorized to inspect system health, manage Member accounts and open registration, moderate catalog visibility, adjust Popular boards, and review Audit Logs.
_Avoid_: superuser, root, moderator, staff

**Hidden Gallery**:
A gallery concealed from public browsing, search, Popular boards, direct detail pages, and Member personal lists by an Administrator without modifying the upstream source.
_Avoid_: deleted gallery, banned gallery, soft-deleted item

**Audit Log**:
A chronological record of administrative actions taken on Member accounts, site controls, catalog visibility, or Popular boards.
_Avoid_: activity feed, debug log, access log
