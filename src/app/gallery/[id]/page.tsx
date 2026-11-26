import Link from "next/link";
import { notFound } from "next/navigation";
import { getGallery } from "@/lib/api";
import GalleryImages from "@/components/GalleryImages";
import GalleryViewTracker from "@/components/GalleryViewTracker";
import TagPill from "@/components/TagPill";
import {
  cleanGalleryTags,
  scheduleGalleryEnrichment,
  updateExistingEnrichmentFromDetail,
  upsertGalleryEnrichmentFromDetail,
} from "@/lib/search-enrichment";
import type { GalleryDetail } from "@/lib/types";
import type { Metadata } from "next";
import { describeUpstreamError, getErrorMessage } from "@/lib/upstream-error";

export const revalidate = 3600;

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
    const gallery = await getGallery(id);
    return {
      title: gallery.title || `图集 #${id}`,
      description: `${gallery.category || ""} · ${gallery.image_count} 张图片`,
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
    gallery = await getGallery(id);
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

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12">
      {error && (
        <div className="mb-8 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-center text-sm text-status-danger">
          {describeUpstreamError(
            error,
            "源站接口限流，请稍后再试（约 30 分钟）"
          )}
        </div>
      )}

      {gallery && (
        <>
          <GalleryViewTracker
            id={gallery.id}
            title={gallery.title}
            coverId={gallery.cover?.image_id ?? gallery.cover_image_id ?? 0}
            category={gallery.category}
            imageCount={gallery.image_count}
          />
          <div className="mb-8">
            <Link
              href="/galleries"
              className="mb-4 inline-block text-sm text-subtle transition hover:text-accent"
            >
              ← 返回图集列表
            </Link>
            <h1 className="font-serif text-2xl tracking-wide text-foreground sm:text-3xl">
              {gallery.title}
            </h1>
            {(gallery.category || models.length > 0) && (
              <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
                {gallery.category && (
                  <Link
                    href={`/galleries?category=${encodeURIComponent(gallery.category)}`}
                    className="rounded-full border border-border bg-card px-3 py-1 transition hover:border-accent/60 hover:bg-accent/10 hover:text-accent"
                  >
                    {gallery.category}
                  </Link>
                )}
                {models.map((model) => (
                  <Link
                    key={model}
                    href={`/search?q=${encodeURIComponent(model)}`}
                    className="rounded-full border border-border bg-card px-3 py-1 text-foreground transition hover:border-accent/60 hover:bg-accent/10 hover:text-accent"
                  >
                    模特：{model}
                  </Link>
                ))}
              </div>
            )}
            {displayTags.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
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
