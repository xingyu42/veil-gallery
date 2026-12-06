import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function listFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...listFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

describe("Account & Personal Library architectural boundaries", () => {
  it("retires legacy localStorage bookmarks and GalleryBookmarkButton completely", () => {
    expect(existsSync(resolve(ROOT, "src/lib/saved-galleries.ts"))).toBe(
      false
    );
    expect(
      existsSync(resolve(ROOT, "src/components/GalleryBookmarkButton.tsx"))
    ).toBe(false);

    const srcFiles = listFiles(resolve(ROOT, "src"));
    for (const file of srcFiles) {
      const src = readFileSync(file, "utf8");
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      expect(src, `${rel} must not reference saved-galleries`).not.toContain(
        "saved-galleries"
      );
      expect(src, `${rel} must not reference useSavedGalleries`).not.toContain(
        "useSavedGalleries"
      );
      expect(
        src,
        `${rel} must not reference GalleryBookmarkButton`
      ).not.toContain("GalleryBookmarkButton");
    }
  });

  it("keeps /gallery/[id] strictly cookie-free with 3600s ISR and /me free of cookies/headers", () => {
    const galleryPageSrc = readFileSync(
      resolve(ROOT, "src/app/gallery/[id]/page.tsx"),
      "utf8"
    );
    expect(galleryPageSrc).toContain("export const revalidate = 3600");
    expect(galleryPageSrc).not.toMatch(/\bcookies\b|\bheaders\b/);
    expect(galleryPageSrc).not.toMatch(
      /from\s+["']next\/headers["']/
    );

    const mePageSrc = readFileSync(resolve(ROOT, "src/app/me/page.tsx"), "utf8");
    expect(mePageSrc).not.toMatch(/\bcookies\b|\bheaders\b/);
    expect(mePageSrc).not.toMatch(/from\s+["']next\/headers["']/);
  });

  it("prevents client modules and pure account-types from importing server-only modules or Node builtins", () => {
    const forbiddenImportRe =
      /from\s+["'](?:@\/lib\/(?:db|redis|auth-crypto|auth-session|auth-csrf|auth-http|auth-verification|account-schema|email-resend|admin-bootstrap|admin-auth|admin-audit|admin-users|site-controls|admin-catalog|gallery-hidden|related-galleries)|\.\/(?:db|redis|auth-crypto|auth-session|auth-csrf|auth-http|auth-verification|account-schema|email-resend|admin-bootstrap|admin-auth|admin-audit|admin-users|site-controls|admin-catalog|gallery-hidden|related-galleries)|next\/server|next\/headers|node:[^"']+)["']/;

    const clientSafeModules = [
      resolve(ROOT, "src/lib/account-types.ts"),
      resolve(ROOT, "src/lib/admin-client.ts"),
      resolve(ROOT, "src/lib/admin-sidebar.ts"),
      resolve(ROOT, "src/lib/cover-ratio.ts"),
      resolve(ROOT, "src/lib/dom-helpers.ts"),
      resolve(ROOT, "src/lib/feed-scroll-cache.ts"),
      resolve(ROOT, "src/lib/gallery-reading-mode.ts"),
      resolve(ROOT, "src/lib/in-app-navigation.ts"),
      resolve(ROOT, "src/lib/interactions-client.ts"),
      resolve(ROOT, "src/lib/lightbox-filmstrip.ts"),
      resolve(ROOT, "src/lib/lightbox-layout.ts"),
      resolve(ROOT, "src/lib/lightbox-touch-containment.ts"),
      resolve(ROOT, "src/lib/lightbox-zoom.ts"),
      resolve(ROOT, "src/lib/me-client.ts"),
      resolve(ROOT, "src/lib/popular-periods.ts"),
      resolve(ROOT, "src/lib/search-history.ts"),
      resolve(ROOT, "src/lib/search-jump.ts"),
      resolve(ROOT, "src/lib/use-me-collection.ts"),
      resolve(ROOT, "src/lib/use-shift-range-selection.ts"),
    ];

    for (const file of listFiles(resolve(ROOT, "src"))) {
      const src = readFileSync(file, "utf8");
      if (/^["']use client["'];/m.test(src)) {
        clientSafeModules.push(file);
      }
    }

    expect(clientSafeModules.length).toBeGreaterThanOrEqual(8);

    for (const file of clientSafeModules) {
      const src = readFileSync(file, "utf8");
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      expect(src, `${rel} must not import server/node modules`).not.toMatch(
        forbiddenImportRe
      );
    }
  });

  it("guards /admin with stealth notFound() and noindex robots metadata", () => {
    const adminPageSrc = readFileSync(
      resolve(ROOT, "src/app/admin/page.tsx"),
      "utf8"
    );
    expect(adminPageSrc).toContain("resolveServerAdmin");
    expect(adminPageSrc).toContain("notFound");
    expect(adminPageSrc).toMatch(/index:\s*false/);
    expect(adminPageSrc).toMatch(/follow:\s*false/);
  });

  it("keeps all /me and account UI copy free of backend/engineering jargon", () => {
    const jargonRe =
      /Neon|Postgres|Redis|API|源站|数据库|索引|Cookie|已上传图片|接口/;

    const uiFiles = [
      "src/app/me/page.tsx",
      "src/app/popular/page.tsx",
      "src/components/InfinitePopular.tsx",
      "src/components/PopularPeriodPicker.tsx",
      "src/components/MeClient.tsx",
      "src/components/MeSettingsPanel.tsx",
      "src/components/AuthModal.tsx",
      "src/components/AuthProvider.tsx",
      "src/components/Header.tsx",
      "src/components/MobileBottomNav.tsx",
      "src/components/BackToTop.tsx",
      "src/components/Footer.tsx",
      "src/components/PasswordInput.tsx",
      "src/components/InteractionsProvider.tsx",
      "src/components/MasonryGrid.tsx",
      "src/components/GalleryCard.tsx",
      "src/components/HomeFeed.tsx",
      "src/components/HomeCategoryPicker.tsx",
      "src/components/InfiniteGalleries.tsx",
      "src/components/ModalDialog.tsx",
      "src/components/SearchClient.tsx",
      "src/components/SearchHistoryDropdown.tsx",
      "src/components/TagAutocompleteInput.tsx",
      "src/components/GalleryBackButton.tsx",
      "src/components/GalleryEngagementBar.tsx",
      "src/components/GalleryImages.tsx",
      "src/components/GalleryViewTracker.tsx",
      "src/components/RelatedGalleries.tsx",
      "src/components/AdminMembersTab.tsx",
      "src/components/AdminCatalogTab.tsx",
      "src/components/AdminBatchActionBar.tsx",
      "src/components/AdminOverviewCharts.tsx",
      "src/components/AdminStatusPill.tsx",
      "src/components/AdminStickyTableWrap.tsx",
      "src/components/ToasterProvider.tsx",
      "src/lib/account-types.ts",
      "src/lib/admin-client.ts",
      "src/lib/admin-sidebar.ts",
      "src/lib/dom-helpers.ts",
      "src/lib/feed-scroll-cache.ts",
      "src/lib/gallery-reading-mode.ts",
      "src/lib/in-app-navigation.ts",
      "src/lib/lightbox-filmstrip.ts",
      "src/lib/lightbox-layout.ts",
      "src/lib/lightbox-touch-containment.ts",
      "src/lib/lightbox-zoom.ts",
      "src/lib/me-client.ts",
      "src/lib/popular-periods.ts",
      "src/lib/search-history.ts",
      "src/lib/search-jump.ts",
      "src/lib/use-shift-range-selection.ts",
    ];

    for (const rel of uiFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} contains forbidden engineering jargon`).not.toMatch(
        jargonRe
      );
    }
  });

  it("exports all 7 standard HTTP methods on every /api/admin/**/route.ts and includes [...slug] catch-all for stealth-404 parity", () => {
    const adminApiDir = resolve(ROOT, "src/app/api/admin");
    const routeFiles = listFiles(adminApiDir).filter((file) =>
      file.replace(/\\/g, "/").endsWith("/route.ts")
    );

    expect(routeFiles.length).toBeGreaterThanOrEqual(15);
    expect(
      existsSync(resolve(adminApiDir, "[...slug]/route.ts"))
    ).toBe(true);

    const requiredMethods = [
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "HEAD",
      "OPTIONS",
    ] as const;

    for (const file of routeFiles) {
      const src = readFileSync(file, "utf8");
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      for (const method of requiredMethods) {
        const exportRe = new RegExp(
          `export\\s+(?:async\\s+function|const)\\s+${method}\\b`
        );
        expect(
          src,
          `${rel} must explicitly export ${method} to prevent stealth-404 method fingerprinting`
        ).toMatch(exportRe);
      }
    }
  });

  it("enforces Canonical Image URL across src/ with no ?r= cache-busting query", () => {
    const cacheBustUrlRe = /\/api\/image\/[^"'\s`]*\?[^"'\s`]*\br=/;
    const srcFiles = listFiles(resolve(ROOT, "src"));
    for (const file of srcFiles) {
      const src = readFileSync(file, "utf8");
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      expect(
        src,
        `${rel} must not append ?r= cache-busting query to Canonical Image URL`
      ).not.toMatch(cacheBustUrlRe);
    }

    const imageUrlSrc = readFileSync(
      resolve(ROOT, "src/lib/image-url.ts"),
      "utf8"
    );
    expect(imageUrlSrc).toContain("return `/api/image/${id}`;");
    expect(imageUrlSrc).not.toContain("?r=");
  });

  it("enforces zero upstream imports on /api/gallery/[id]/related and clean UI copy on RelatedGalleries", () => {
    const relatedRouteSrc = readFileSync(
      resolve(ROOT, "src/app/api/gallery/[id]/related/route.ts"),
      "utf8"
    );
    const relatedLibSrc = readFileSync(
      resolve(ROOT, "src/lib/related-galleries.ts"),
      "utf8"
    );
    const upstreamImportRe = /from\s+["'](?:@\/lib\/(?:api|upstream)|\.\/(?:api|upstream))["']/;

    expect(relatedRouteSrc).toContain('export const runtime = "nodejs"');
    expect(relatedRouteSrc).not.toMatch(upstreamImportRe);
    expect(relatedLibSrc).not.toMatch(upstreamImportRe);
    expect(relatedLibSrc).not.toMatch(/\bfetch\s*\(/);

    const relatedUiSrc = readFileSync(
      resolve(ROOT, "src/components/RelatedGalleries.tsx"),
      "utf8"
    );
    const galleryPageSrc = readFileSync(
      resolve(ROOT, "src/app/gallery/[id]/page.tsx"),
      "utf8"
    );
    for (const [label, src] of [
      ["src/components/RelatedGalleries.tsx", relatedUiSrc],
      ["src/app/gallery/[id]/page.tsx", galleryPageSrc],
    ] as const) {
      expect(src, `${label} must not use · or → in UI`).not.toMatch(/[·→]/);
      expect(
        src,
        `${label} must not include unapproved follow/subscribe copy`
      ).not.toMatch(/关注|追更|订阅/);
    }
  });
});
