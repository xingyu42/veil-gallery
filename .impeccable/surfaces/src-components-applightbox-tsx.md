---
version: 1
slug: "src-components-applightbox-tsx"
primary_target: "src/components/AppLightbox.tsx"
related_targets: ["src/app/gallery/[id]/page.tsx", "src/components/GalleryImages.tsx"]
---

# Surface Brief: Lightbox (`AppLightbox`)

- **Scope**: `src/components/AppLightbox.tsx`, `src/app/gallery/[id]/page.tsx`, `src/components/GalleryImages.tsx`
- **Mode**: `experience`
- **Audience & Job**: 中文写真浏览者在 70P–100P 长套图中高清连看、滚轮缩放审视细节、胶片条快跳与边看图边查标签/尺寸。

## Direction contract

- **THESIS**: 彻底告别像“独立三栏网页”的通栏实底框架，将灯箱重塑为覆盖于原图集墙之上的 **85% 深炭黑毛玻璃悬浮浮层**：底层画廊隐约透出建立空间层级、点击周边空白处即关，四角与底部仅保留高克制的悬浮胶囊岛，兼顾滚轮无级缩放、0ms 按键切图与右上悬浮信息卡。
- **OWN-WORLD**: 锁定 `.theme-dark` 语义暗色调并保持 `.yarl__portal` 透明，舞台背景采用 `85%` `--background` 叠加 `blur(16px)` 毛玻璃，四角悬浮胶囊与底部悬浮胶片岛使用 `bg-surface/85` 与 `rgba(255,255,255,0.08)` 细边框，`1.75` 线宽 Lucide 图标与 `tabular-nums` 等宽真实计数。
- **STORY**: 访客点开照片瞬间感受到画面浮现于原摄影墙之上（而不是切走去另一个页面）；滚轮直接无级放大、点击空白处或按 `Esc` 轻盈退回图集墙，点击或键控 `I` 展开右上悬浮信息卡边翻图边看尺寸与标签。
- **FIRST VIEWPORT**: 85% 深黑毛玻璃画布透出底层摄影墙；左上悬浮标题+真实计数胶囊（`Mei Ko  1 / 88`），右上悬浮操作胶囊（`- 100% +`、胶片条开关、原图外链、信息卡开关、关闭），左右 `76px` 安全边距内悬浮 `44px` 圆形翻页钮，底部居中自适应宽度悬浮胶片岛（`max-w-[min(88vw,860px)]`），桌面端右上悬浮 `320px` 圆角信息卡（从触发处缩放展开）。
- **FORM**: 悬浮毛玻璃看图浮层（继承 "The Unframed Contact Wall" 视觉系统），`seed: none (pinned)` "悬浮毛玻璃灯箱：背景 85% 深黑毛玻璃隐约透出底层画廊（点空白处可关），拆掉通栏线，改为四角悬浮胶囊 + 底部居中悬浮胶片岛 + 右上悬浮信息卡"
- **FINISH**: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
