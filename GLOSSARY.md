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
