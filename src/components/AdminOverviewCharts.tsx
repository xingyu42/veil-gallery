"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type {
  AdminActivityPoint,
  AdminCatalogBreakdown,
  AdminCategoryShare,
  AdminGalleryFilter,
  AdminOverviewResponse,
} from "@/lib/account-types";

type ActivitySeriesMode = "all" | "likes" | "bookmarks" | "views" | "users";

const SERIES_MODES: ReadonlyArray<{
  key: ActivitySeriesMode;
  label: string;
}> = [
  { key: "all", label: "全部" },
  { key: "likes", label: "点赞" },
  { key: "bookmarks", label: "收藏" },
  { key: "views", label: "浏览" },
  { key: "users", label: "注册" },
];

const CHART_WIDTH = 640;
const CHART_HEIGHT = 210;
const PAD_LEFT = 36;
const PAD_RIGHT = 14;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;
const PLOT_W = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_H = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length === 3) {
    return `${parts[1]}-${parts[2]}`;
  }
  return isoDate;
}

function formatPercent(part: number, total: number): string {
  if (total <= 0) return "0.0%";
  const pct = Math.min(100, Math.max(0, (part / total) * 100));
  return `${pct.toFixed(1)}%`;
}

function niceAxisMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 4;
  if (rawMax <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawMax));
  const normalized = rawMax / magnitude;
  if (normalized <= 1.2) return Math.ceil(1.2 * magnitude);
  if (normalized <= 2) return 2 * magnitude;
  if (normalized <= 4) return 4 * magnitude;
  if (normalized <= 5) return 5 * magnitude;
  if (normalized <= 8) return 8 * magnitude;
  return 10 * magnitude;
}

function xForIndex(index: number, count: number): number {
  if (count <= 1) return PAD_LEFT + PLOT_W / 2;
  return PAD_LEFT + (index / (count - 1)) * PLOT_W;
}

function yForValue(value: number, axisMax: number): number {
  const safeMax = Math.max(1, axisMax);
  const clamped = Math.max(0, value);
  return PAD_TOP + PLOT_H - (clamped / safeMax) * PLOT_H;
}

function buildPolylinePoints(values: number[], axisMax: number): string {
  if (values.length === 0) return "";
  return values
    .map(
      (val, idx) =>
        `${xForIndex(idx, values.length).toFixed(1)},${yForValue(val, axisMax).toFixed(1)}`
    )
    .join(" ");
}

function buildAreaPath(values: number[], axisMax: number): string {
  if (values.length === 0) return "";
  const baseline = PAD_TOP + PLOT_H;
  const coords = values.map((val, idx) => ({
    x: xForIndex(idx, values.length),
    y: yForValue(val, axisMax),
  }));
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  const linePart = coords
    .map(
      (pt, idx) =>
        `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
    )
    .join(" ");
  return `${linePart} L ${last.x.toFixed(1)} ${baseline.toFixed(1)} L ${first.x.toFixed(1)} ${baseline.toFixed(1)} Z`;
}

/**
 * 14-day UTC+8 activity trend chart supporting multi-series comparison and single-series focus.
 */
export function AdminActivityTrendChart({
  series,
}: {
  series: AdminActivityPoint[];
}) {
  const [mode, setMode] = useState<ActivitySeriesMode>("all");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const likesGradId = useId();
  const monoGradId = useId();

  const count = series.length;
  const activeIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < count
      ? hoveredIdx
      : count > 0
        ? count - 1
        : null;
  const activePoint = activeIdx !== null ? series[activeIdx]! : null;

  const totals = series.reduce(
    (acc, item) => ({
      users: acc.users + item.users,
      bookmarks: acc.bookmarks + item.bookmarks,
      likes: acc.likes + item.likes,
      views: acc.views + item.views,
    }),
    { users: 0, bookmarks: 0, likes: 0, views: 0 }
  );

  const selectedTotal =
    mode === "all"
      ? totals.users + totals.bookmarks + totals.likes + totals.views
      : totals[mode];

  const hasAnyData = selectedTotal > 0;

  let peakEntry: { date: string; value: number } | null = null;
  for (const pt of series) {
    const val =
      mode === "all"
        ? pt.users + pt.bookmarks + pt.likes + pt.views
        : pt[mode];
    if (!peakEntry || val >= peakEntry.value) {
      peakEntry = { date: pt.date, value: val };
    }
  }

  const rawMax =
    count === 0
      ? 0
      : Math.max(
          ...series.map((pt) =>
            mode === "all"
              ? Math.max(pt.users, pt.bookmarks, pt.likes, pt.views)
              : pt[mode]
          )
        );
  const axisMax = niceAxisMax(rawMax);
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    value: Math.round(axisMax * ratio),
    y: PAD_TOP + PLOT_H * (1 - ratio),
  }));

  const xTickIndices =
    count <= 1
      ? count === 1
        ? [0]
        : []
      : count <= 5
        ? series.map((_, idx) => idx)
        : Array.from(
            new Set([
              0,
              Math.floor((count - 1) / 3),
              Math.floor(((count - 1) * 2) / 3),
              count - 1,
            ])
          );

  const likesValues = series.map((pt) => pt.likes);
  const bookmarksValues = series.map((pt) => pt.bookmarks);
  const usersValues = series.map((pt) => pt.users);
  const viewsValues = series.map((pt) => pt.views);
  const barWidth =
    count > 0 ? Math.max(6, Math.min(20, (PLOT_W / Math.max(1, count)) * 0.42)) : 12;

  const singleValues =
    mode === "likes"
      ? likesValues
      : mode === "bookmarks"
        ? bookmarksValues
        : mode === "views"
          ? viewsValues
          : usersValues;

  const singleColor = mode === "likes" ? "var(--saved)" : "var(--foreground)";
  const singleGrad =
    mode === "likes" ? `url(#${likesGradId})` : `url(#${monoGradId})`;

  return (
    <section className="flex h-full flex-col p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium text-foreground">
              近 14 天活跃趋势
            </h3>
            <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] leading-none text-subtle">
              UTC+8
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted">
            <span>
              区间累计{" "}
              <strong className="font-medium text-foreground">
                {selectedTotal.toLocaleString()}
              </strong>{" "}
              次事件
            </span>
            {hasAnyData && peakEntry && (
              <span className="font-mono text-[11px] text-subtle">
                单日峰值 {formatShortDate(peakEntry.date)}（
                <span className="text-foreground">
                  {peakEntry.value.toLocaleString()}
                </span>
                ）
              </span>
            )}
          </div>
        </div>

        <div
          className="inline-flex flex-wrap items-center gap-0.5 rounded-md border border-border bg-surface/60 p-0.5"
          role="group"
          aria-label="活跃趋势指标切换"
        >
          {SERIES_MODES.map((opt) => {
            const active = mode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(opt.key)}
                className={`rounded-[4px] px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
                  active
                    ? "bg-foreground text-background"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-y border-border py-2 text-xs">
        <span className="font-mono text-[11px] tabular-nums text-muted">
          {activePoint ? activePoint.date : "近 14 天"}
        </span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-muted">
            <span
              className="h-2 w-2 rounded-full bg-saved"
              aria-hidden="true"
            />
            <span>点赞</span>
            <strong className="font-medium text-foreground">
              {(activePoint?.likes ?? 0).toLocaleString()}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted">
            <span
              className="h-2 w-2 rounded-full bg-foreground/75"
              aria-hidden="true"
            />
            <span>收藏</span>
            <strong className="font-medium text-foreground">
              {(activePoint?.bookmarks ?? 0).toLocaleString()}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted">
            <span
              className="h-2 w-2 rounded-sm bg-foreground/45 ring-1 ring-inset ring-foreground/20"
              aria-hidden="true"
            />
            <span>浏览</span>
            <strong className="font-medium text-foreground">
              {(activePoint?.views ?? 0).toLocaleString()}
            </strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted">
            <span
              className="h-2 w-2 rounded-full border border-foreground bg-transparent"
              aria-hidden="true"
            />
            <span>注册</span>
            <strong className="font-medium text-foreground">
              {(activePoint?.users ?? 0).toLocaleString()}
            </strong>
          </span>
        </div>
      </div>

      <div className="relative mt-3 flex-1">
        <svg
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          className="h-[210px] w-full overflow-visible"
          role="img"
          aria-label="近 14 天站点活跃趋势图"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <defs>
            <linearGradient id={likesGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--saved)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--saved)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id={monoGradId} x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="var(--foreground)"
                stopOpacity="0.16"
              />
              <stop
                offset="100%"
                stopColor="var(--foreground)"
                stopOpacity="0"
              />
            </linearGradient>
          </defs>

          {yTicks.map((tick) => (
            <g key={tick.y}>
              <line
                x1={PAD_LEFT}
                y1={tick.y}
                x2={CHART_WIDTH - PAD_RIGHT}
                y2={tick.y}
                stroke="var(--border)"
                strokeWidth="1"
                strokeDasharray={tick.value === 0 ? undefined : "2 4"}
              />
              <text
                x={PAD_LEFT - 8}
                y={tick.y + 3.5}
                textAnchor="end"
                fill="var(--subtle)"
                fontSize="10"
                className="font-mono tabular-nums"
              >
                {tick.value}
              </text>
            </g>
          ))}

          {count > 0 && hasAnyData && mode === "all" && (
            <>
              {series.map((pt, idx) => {
                const x = xForIndex(idx, count) - barWidth / 2;
                const y = yForValue(pt.views, axisMax);
                const h = Math.max(0, PAD_TOP + PLOT_H - y);
                return (
                  <rect
                    key={`bar-${pt.date}`}
                    x={x}
                    y={y}
                    width={barWidth}
                    height={h}
                    rx="2"
                    fill="var(--foreground)"
                    fillOpacity={activeIdx === idx ? 0.36 : 0.28}
                  />
                );
              })}

              <path
                d={buildAreaPath(likesValues, axisMax)}
                fill={`url(#${likesGradId})`}
              />
              <polyline
                fill="none"
                stroke="var(--saved)"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={buildPolylinePoints(likesValues, axisMax)}
              />

              <polyline
                fill="none"
                stroke="var(--foreground)"
                strokeOpacity="0.78"
                strokeWidth="1.75"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={buildPolylinePoints(bookmarksValues, axisMax)}
              />

              <polyline
                fill="none"
                stroke="var(--foreground)"
                strokeOpacity="0.55"
                strokeWidth="1.5"
                strokeDasharray="3 3"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={buildPolylinePoints(usersValues, axisMax)}
              />
            </>
          )}

          {count > 0 && hasAnyData && mode !== "all" && (
            <>
              <path d={buildAreaPath(singleValues, axisMax)} fill={singleGrad} />
              <polyline
                fill="none"
                stroke={singleColor}
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={buildPolylinePoints(singleValues, axisMax)}
              />
              {series.map((pt, idx) => (
                <circle
                  key={`pt-${pt.date}`}
                  cx={xForIndex(idx, count)}
                  cy={yForValue(singleValues[idx]!, axisMax)}
                  r={activeIdx === idx ? 4 : 2.5}
                  fill="var(--background)"
                  stroke={singleColor}
                  strokeWidth="1.75"
                />
              ))}
            </>
          )}

          {activeIdx !== null && activePoint && hasAnyData && (
            <g>
              <line
                x1={xForIndex(activeIdx, count)}
                y1={PAD_TOP}
                x2={xForIndex(activeIdx, count)}
                y2={PAD_TOP + PLOT_H}
                stroke="var(--foreground)"
                strokeOpacity="0.22"
                strokeWidth="1"
              />
              {mode === "all" && (
                <>
                  <circle
                    cx={xForIndex(activeIdx, count)}
                    cy={yForValue(activePoint.likes, axisMax)}
                    r="3.5"
                    fill="var(--saved)"
                    stroke="var(--background)"
                    strokeWidth="1.5"
                  />
                  <circle
                    cx={xForIndex(activeIdx, count)}
                    cy={yForValue(activePoint.bookmarks, axisMax)}
                    r="3"
                    fill="var(--foreground)"
                    stroke="var(--background)"
                    strokeWidth="1.5"
                  />
                </>
              )}
            </g>
          )}

          {xTickIndices.map((idx) => (
            <text
              key={`x-${series[idx]!.date}`}
              x={xForIndex(idx, count)}
              y={CHART_HEIGHT - 8}
              textAnchor={
                idx === 0 ? "start" : idx === count - 1 ? "end" : "middle"
              }
              fill="var(--subtle)"
              fontSize="10"
              className="font-mono tabular-nums"
            >
              {formatShortDate(series[idx]!.date)}
            </text>
          ))}

          {count > 0 &&
            series.map((pt, idx) => {
              const step = count > 1 ? PLOT_W / (count - 1) : PLOT_W;
              const cx = xForIndex(idx, count);
              const rectX = Math.max(PAD_LEFT, cx - step / 2);
              const rectW = Math.min(CHART_WIDTH - PAD_RIGHT - rectX, step);
              return (
                <rect
                  key={`hit-${pt.date}`}
                  x={rectX}
                  y={PAD_TOP}
                  width={Math.max(1, rectW)}
                  height={PLOT_H}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${pt.date} 点赞 ${pt.likes} 收藏 ${pt.bookmarks} 浏览 ${pt.views} 注册 ${pt.users}`}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onFocus={() => setHoveredIdx(idx)}
                  onBlur={() => setHoveredIdx(null)}
                  className="cursor-crosshair"
                />
              );
            })}
        </svg>

        {!hasAnyData && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-muted">
              近 14 天暂无成员与互动记录
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Catalog enrichment & visibility proportion view with segmented bar and tag summary.
 */
export function AdminCatalogCoverageCard({
  metrics,
  breakdown,
  onSelectGalleryFilter,
}: {
  metrics: AdminOverviewResponse["metrics"];
  breakdown?: AdminCatalogBreakdown;
  onSelectGalleryFilter?: (filter: AdminGalleryFilter) => void;
}) {
  const enriched =
    breakdown?.displayableEnriched ??
    Math.min(metrics.galleriesDisplayable, metrics.galleriesEnriched);
  const unenriched =
    breakdown?.displayableUnenriched ??
    Math.max(0, metrics.galleriesDisplayable - enriched);
  const hidden = breakdown?.hidden ?? metrics.galleriesHidden;
  const totalCatalog = enriched + unenriched + hidden;
  const enrichmentPct = formatPercent(enriched, metrics.galleriesDisplayable);

  const segments: ReadonlyArray<{
    key: "enriched" | "unenriched" | "hidden";
    label: string;
    count: number;
    share: string;
    widthPct: number;
    barClass: string;
    dotClass: string;
    drillFilter?: AdminGalleryFilter;
  }> = [
    {
      key: "enriched",
      label: "已富化可展示",
      count: enriched,
      share: formatPercent(enriched, totalCatalog),
      widthPct: totalCatalog > 0 ? (enriched / totalCatalog) * 100 : 0,
      barClass: "bg-foreground",
      dotClass: "bg-foreground",
    },
    {
      key: "unenriched",
      label: "待富化可展示",
      count: unenriched,
      share: formatPercent(unenriched, totalCatalog),
      widthPct: totalCatalog > 0 ? (unenriched / totalCatalog) * 100 : 0,
      barClass: "bg-status-warning/80",
      dotClass: "bg-status-warning",
      drillFilter: "unenriched",
    },
    {
      key: "hidden",
      label: "已屏蔽图集",
      count: hidden,
      share: formatPercent(hidden, totalCatalog),
      widthPct: totalCatalog > 0 ? (hidden / totalCatalog) * 100 : 0,
      barClass: "bg-status-danger/80",
      dotClass: "bg-status-danger",
      drillFilter: "hidden",
    },
  ];

  return (
    <section className="flex h-full flex-col justify-between p-5 sm:p-6">
      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-foreground">
            图集富化与可见度
          </h3>
          <span className="font-mono text-[11px] tabular-nums text-subtle">
            共 {totalCatalog.toLocaleString()} 套
          </span>
        </div>

        <div className="mt-4 flex items-baseline gap-2.5">
          <span className="text-3xl font-semibold tracking-tight tabular-nums text-foreground">
            {enrichmentPct}
          </span>
          <span className="text-xs text-muted">可展示图集已完成富化</span>
        </div>

        <div
          className="mt-4 flex h-2 w-full gap-0.5 overflow-hidden rounded-sm bg-surface"
          role="img"
          aria-label={`图集状态分布：已富化 ${enriched}，待富化 ${unenriched}，已屏蔽 ${hidden}`}
        >
          {segments.map((seg) =>
            seg.widthPct > 0 ? (
              <div
                key={seg.key}
                style={{ width: `${seg.widthPct}%` }}
                className={`h-full ${seg.barClass}`}
              />
            ) : null
          )}
        </div>

        <div className="mt-4 divide-y divide-border/60">
          {segments.map((seg) => {
            const inner = (
              <>
                <span className="flex items-center gap-2 text-muted transition-colors duration-150 ease-[var(--ease-out)] group-hover:text-foreground">
                  <span
                    className={`h-2 w-2 rounded-full ${seg.dotClass}`}
                    aria-hidden="true"
                  />
                  <span>{seg.label}</span>
                </span>
                <span className="flex items-center gap-2 tabular-nums">
                  <strong className="font-medium text-foreground">
                    {seg.count.toLocaleString()}
                  </strong>
                  <span className="w-11 text-right font-mono text-[11px] text-subtle">
                    {seg.share}
                  </span>
                  {onSelectGalleryFilter && seg.drillFilter && (
                    <ChevronRight
                      className="h-3.5 w-3.5 text-subtle opacity-60 transition-transform duration-150 ease-[var(--ease-out)] group-hover:translate-x-0.5 group-hover:text-foreground group-hover:opacity-100"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                </span>
              </>
            );

            if (onSelectGalleryFilter && seg.drillFilter) {
              const targetFilter = seg.drillFilter;
              return (
                <div key={seg.key}>
                  <button
                    type="button"
                    onClick={() => onSelectGalleryFilter(targetFilter)}
                    className="group -mx-2 flex w-[calc(100%+16px)] items-center justify-between gap-3 rounded px-2 py-2 text-left text-xs transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface/60 focus-visible:-outline-offset-2"
                  >
                    {inner}
                  </button>
                </div>
              );
            }

            return (
              <div
                key={seg.key}
                className="flex items-center justify-between gap-3 py-2 text-xs"
              >
                {inner}
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs">
        <span className="text-muted">全量标签</span>
        <span className="font-mono font-medium tabular-nums text-foreground">
          {metrics.tagsTotal.toLocaleString()}
        </span>
      </div>
    </section>
  );
}

/**
 * Ranked horizontal bar chart for the top 8 displayable gallery categories.
 */
export function AdminCategoryBreakdownChart({
  categories,
  displayableTotal,
}: {
  categories: AdminCategoryShare[];
  displayableTotal: number;
}) {
  const maxCount =
    categories.length > 0 ? Math.max(...categories.map((c) => c.count), 1) : 1;

  return (
    <section className="flex h-full flex-col p-5 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">热门分类分布</h3>
        <span className="font-mono text-[11px] text-subtle">Top 8</span>
      </div>

      {categories.length === 0 ? (
        <div className="flex flex-1 items-center justify-center py-10 text-xs text-muted">
          暂无分类统计数据
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {categories.map((item, idx) => {
            const barPct = Math.max(2, (item.count / maxCount) * 100);
            const share = formatPercent(item.count, displayableTotal);
            return (
              <div key={item.category} className="group space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="w-5 shrink-0 font-mono text-[11px] tabular-nums text-subtle">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="truncate font-medium text-foreground">
                      {item.category}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 tabular-nums">
                    <span className="font-medium text-foreground">
                      {item.count.toLocaleString()}
                    </span>
                    <span className="w-11 text-right font-mono text-[11px] text-subtle">
                      {share}
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-sm bg-surface">
                  <div
                    style={{ width: `${barPct}%` }}
                    className={`h-full transition-colors duration-150 ease-[var(--ease-out)] ${
                      idx === 0
                        ? "bg-foreground"
                        : "bg-foreground/55 group-hover:bg-foreground/85"
                    }`}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * Member account health & site interaction composition view.
 */
export function AdminMemberHealthCard({
  metrics,
}: {
  metrics: AdminOverviewResponse["metrics"];
}) {
  const usersTotal = metrics.usersTotal;
  const activeUsers = Math.max(0, usersTotal - metrics.usersDisabled);
  const verifiedPct = formatPercent(metrics.usersVerifiedEmail, usersTotal);
  const activePct = formatPercent(activeUsers, usersTotal);
  const verifiedWidth =
    usersTotal > 0
      ? Math.min(100, (metrics.usersVerifiedEmail / usersTotal) * 100)
      : 0;
  const activeWidth =
    usersTotal > 0 ? Math.min(100, (activeUsers / usersTotal) * 100) : 0;

  const interactionsTotal =
    metrics.likesTotal + metrics.bookmarksTotal + metrics.viewHistoryTotal;
  const interactionParts = [
    {
      key: "likes",
      label: "公开点赞",
      count: metrics.likesTotal,
      share: formatPercent(metrics.likesTotal, interactionsTotal),
      widthPct:
        interactionsTotal > 0
          ? (metrics.likesTotal / interactionsTotal) * 100
          : 0,
      barClass: "bg-saved",
      dotClass: "bg-saved",
    },
    {
      key: "bookmarks",
      label: "私密收藏",
      count: metrics.bookmarksTotal,
      share: formatPercent(metrics.bookmarksTotal, interactionsTotal),
      widthPct:
        interactionsTotal > 0
          ? (metrics.bookmarksTotal / interactionsTotal) * 100
          : 0,
      barClass: "bg-foreground/80",
      dotClass: "bg-foreground/80",
    },
    {
      key: "history",
      label: "观看历史",
      count: metrics.viewHistoryTotal,
      share: formatPercent(metrics.viewHistoryTotal, interactionsTotal),
      widthPct:
        interactionsTotal > 0
          ? (metrics.viewHistoryTotal / interactionsTotal) * 100
          : 0,
      barClass: "bg-muted/50",
      dotClass: "bg-muted/60",
    },
  ];

  return (
    <section className="flex h-full flex-col justify-between p-5 sm:p-6">
      <div>
        <h3 className="text-sm font-medium text-foreground">
          成员质量与互动构成
        </h3>

        <div className="mt-4 space-y-3.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted">邮箱验证率</span>
              <span className="flex items-center gap-2 tabular-nums">
                <span className="text-subtle">
                  {metrics.usersVerifiedEmail.toLocaleString()} /{" "}
                  {usersTotal.toLocaleString()}
                </span>
                <strong className="font-mono text-[11px] font-medium text-foreground">
                  {verifiedPct}
                </strong>
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-sm bg-surface">
              <div
                style={{ width: `${verifiedWidth}%` }}
                className="h-full bg-foreground"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted">账号正常率</span>
              <span className="flex items-center gap-2 tabular-nums">
                {metrics.usersDisabled > 0 && (
                  <span className="text-[11px] text-status-danger">
                    已停用 {metrics.usersDisabled.toLocaleString()}
                  </span>
                )}
                <strong className="font-mono text-[11px] font-medium text-foreground">
                  {activePct}
                </strong>
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-sm bg-surface">
              <div
                style={{ width: `${activeWidth}%` }}
                className="h-full bg-foreground/75"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-5 border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-foreground">互动构成</span>
          <span className="font-mono text-[11px] tabular-nums text-subtle">
            累计 {interactionsTotal.toLocaleString()}
          </span>
        </div>

        <div
          className="mt-3 flex h-2 w-full gap-0.5 overflow-hidden rounded-sm bg-surface"
          role="img"
          aria-label={`互动构成：点赞 ${metrics.likesTotal}，收藏 ${metrics.bookmarksTotal}，观看历史 ${metrics.viewHistoryTotal}`}
        >
          {interactionParts.map((part) =>
            part.widthPct > 0 ? (
              <div
                key={part.key}
                style={{ width: `${part.widthPct}%` }}
                className={`h-full ${part.barClass}`}
              />
            ) : null
          )}
        </div>

        <div className="mt-3 grid grid-cols-3 divide-x divide-border border-t border-border pt-3">
          {interactionParts.map((part, idx) => (
            <div
              key={part.key}
              className={
                idx === 0
                  ? "pr-2.5"
                  : idx === 1
                    ? "px-2.5"
                    : "pl-2.5"
              }
            >
              <div className="flex items-center gap-1.5 text-[11px] text-muted">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${part.dotClass}`}
                  aria-hidden="true"
                />
                <span className="truncate">{part.label}</span>
              </div>
              <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                {part.count.toLocaleString()}
              </div>
              <div className="font-mono text-[11px] tabular-nums text-subtle">
                {part.share}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
