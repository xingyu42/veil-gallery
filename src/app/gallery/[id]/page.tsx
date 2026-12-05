import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { getGallery } from "@/lib/api";
import GalleryBookmarkButton from "@/components/GalleryBookmarkButton";
import GalleryImages from "@/components/GalleryImages";
import GalleryViewTracker from "@/components/GalleryViewTracker";
import TagPill from "@/components/TagPill";
import { parseGalleryTitle } from "@/lib/gallery-title";
import {
  cleanGalleryTags,
  scheduleGalleryEnrichment,
  updateExistingEnrichmentFromDetail,
  upsertGalleryEnrichmentFromDetail,
} from "@/lib/search-enrichment";
import type { GalleryDetail, GalleryListItem } from "@/lib/types";
import type { Metadata } from "next";
import { describeUpstreamError, getErrorMessage } from "@/lib/upstream-error";

export const revalidate = 3600;

const getCachedGallery = cache((id: string) => getGallery(id));

interface Props {
  params: Promise<{ id: string }>;
}

function getUniqueModels(gallery: GalleryDetail): string[] {
  const seen = new Set<string>();
  const models: string[] = [];
  for (const raw of [gallery.model_name_cn, gallery.model_name]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(trimmed);
  }
  return models;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  try {
    const gallery = await getCachedGallery(id);
    return {
      title: gallery.title || `图集 #${id}`,
      description: `${gallery.category ? `${gallery.category} ` : ""}${gallery.image_count} 张图片`,
    };
  } catch {
    return { title: "图集" };
  }
}

export default async function GalleryPage({ params }: Props) {
  const { id } = await params;
  let gallery = null;
  let error: string | null = null;

  try {
    gallery = await getCachedGallery(id);
  } catch (caught) {
    const message = getErrorMessage(caught, "加载失败");
    if (message.includes("404")) notFound();
    error = message;
  }

  if (!gallery && !error) notFound();

  if (gallery) {
    const loadedGallery = gallery;
    scheduleGalleryEnrichment(async () => {
      const saved = await upsertGalleryEnrichmentFromDetail(loadedGallery);
      if (
        !saved &&
        !(
          typeof loadedGallery.uploaded_images === "number" &&
          Number.isFinite(loadedGallery.uploaded_images) &&
          loadedGallery.uploaded_images <= 0
        )
      ) {
        await updateExistingEnrichmentFromDetail(loadedGallery);
      }
    });
  }

  const models = gallery ? getUniqueModels(gallery) : [];
  const displayTags = gallery
    ? cleanGalleryTags(gallery.tags, gallery.title)
    : [];
  const parsed = gallery
    ? parseGalleryTitle(gallery.title, gallery.series_number)
    : null;
  const brandIssueLabel = parsed
    ? [parsed.brand, parsed.issue].filter(Boolean).join(" ")
    : "";
  const bookmarkItem: GalleryListItem | null = gallery
    ? {
        id: gallery.id,
        title: gallery.title,
        series_number: gallery.series_number,
        category: gallery.category,
        image_count: gallery.image_count,
        uploaded_images: gallery.uploaded_images,
        status: gallery.status,
        updated_at: gallery.updated_at,
        cover:
          gallery.cover ??
          (gallery.cover_image_id
            ? {
                image_id: gallery.cover_image_id,
                width: null,
                height: null,
                orientation: null,
              }
            : null),
      }
    : null;

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-12 pt-4 sm:px-6 sm:pt-5">
      {error && (
        <div className="mb-6 rounded-xl border border-status-danger/30 bg-status-danger/10 px-4 py-3 text-center text-sm text-status-danger">
          {describeUpstreamError(
            error,
            "当前访问较繁忙，请稍后再试"
          )}
        </div>
      )}

      {gallery && parsed && bookmarkItem && (
        <>
          <GalleryViewTracker
            id={gallery.id}
            title={gallery.title}
            coverId={gallery.cover?.image_id ?? gallery.cover_image_id ?? 0}
            category={gallery.category}
            imageCount={gallery.image_count}
          />
          <div className="mb-6 border-b border-border/70 pb-5">
            <div className="mb-3 flex items-center justify-between gap-3">
              <Link
                href="/"
                className="-ml-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-1.5 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground"
              >
                <ChevronLeft
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>返回发现</span>
              </Link>
              <GalleryBookmarkButton gallery={bookmarkItem} />
            </div>

            <h1
              title={gallery.title}
              className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl"
            >
              {parsed.primaryTitle}
            </h1>

            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-muted">
              {brandIssueLabel && (
                <span className="rounded-md bg-surface px-2.5 py-1 text-muted">
                  {brandIssueLabel}
                </span>
              )}
              <span className="rounded-md bg-surface px-2.5 py-1 tabular-nums text-subtle">
                {gallery.image_count}P
              </span>
              {gallery.category && (
                <Link
                  href={`/?category=${encodeURIComponent(gallery.category)}`}
                  className="rounded-md bg-surface px-2.5 py-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                >
                  {gallery.category}
                </Link>
              )}
              {models.map((model) => (
                <Link
                  key={model}
                  href={`/search?q=${encodeURIComponent(model)}`}
                  className="rounded-md bg-surface px-2.5 py-1 text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
                >
                  模特 {model}
                </Link>
              ))}
            </div>

            {displayTags.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {displayTags.map((tag) => (
                  <TagPill key={tag} name={tag} />
                ))}
              </div>
            )}
          </div>

          <GalleryImages gallery={gallery} />
        </>
      )}
    </div>
  );
}
