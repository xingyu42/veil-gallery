---
name: Veil Gallery
description: 面向中英日多语种写真图库的纯粹现代数字原生瀑布流系统，默认深炭黑画布，支持明暗切换、原生画幅排版与悬停扫帧快览。
colors:
  charcoal-canvas: "#0f0f10"
  pure-white: "#ffffff"
  surface-dark: "#18181b"
  surface-dark-hover: "#232328"
  surface-light: "#f4f4f5"
  surface-light-hover: "#e4e4e7"
  ink-light: "#f4f4f6"
  ink-dark: "#111113"
  muted-dark: "#a1a1aa"
  muted-light: "#52525b"
  subtle-dark: "#868690"
  subtle-light: "#6b6b74"
  placeholder-dark: "#19191d"
  placeholder-light: "#f1f1f3"
  saved-crimson: "#e5484d"
  saved-crimson-light: "#dc2626"
typography:
  title:
    fontFamily: "Archivo, PingFang SC, Hiragino Sans GB, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: "0em"
  body:
    fontFamily: "Archivo, PingFang SC, Hiragino Sans GB, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  label:
    fontFamily: "Archivo, PingFang SC, Hiragino Sans GB, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0em"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.4
    letterSpacing: "0em"
rounded:
  md: "6px"
  lg: "12px"
  full: "9999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink-light}"
    textColor: "{colors.charcoal-canvas}"
    rounded: "{rounded.full}"
    padding: "8px 16px"
  button-primary-hover:
    backgroundColor: "{colors.muted-dark}"
  card-cover:
    backgroundColor: "{colors.placeholder-dark}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.lg}"
  input-search:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.full}"
    height: "36px"
    padding: "0 16px 0 36px"
  nav-tab:
    textColor: "{colors.muted-dark}"
    padding: "0 0 4px 0"
  nav-tab-active:
    textColor: "{colors.ink-light}"
    padding: "0 0 4px 0"
---

# Design System: Veil Gallery

## Overview

**Creative North Star: "The Unframed Contact Wall"**

Veil Gallery 是一个纯数字原生的高清写真目录与浏览体验。设计系统将界面本身压至绝对克制的后台位置：取消营销 Hero 横幅、暖米金模板装饰以及一切物理道具隐喻，让真实人像与商业写真封面从第一像素起占据超过 90% 的首屏视口。

系统在静止态追求极度干净——无边框、无投影、无压字渐变蒙层，只在图片下方保留由前端标题解析器拆解出的单一模特/作品名与等宽页数；当鼠标悬停或触屏访问时，才即时浮现厂牌刊号微标、本地收藏按钮与悬停横扫套内多帧的轻量交互层。

**Key Characteristics:**
- 默认深炭黑 `#0f0f10` 画布衬托肤色与高饱和商业封面，保留纯白 `#ffffff` 一键切换
- 尊重封面原生纵横比（解码后动态回流的最短列瀑布流），桌面端高达 5 列、移动端紧凑 2 列
- 静动分离的信息层：静止看画面，悬停横扫内页、一键本地收藏

## Colors

全站仅使用纯粹的中性黑白灰与单一功能性收藏红，把全部色彩表现力让渡给摄影作品本身。

### Primary
- **Ink Light / Dark Accent** (`#f4f4f6` 暗色模式 / `#111113` 亮色模式): 用于主导航激活态、主要操作按钮填充、键盘焦点环及选中态文字。
- **Saved Crimson** (`#e5484d` 暗色模式 / `#dc2626` 亮色模式): 全站唯一彩色语义标记，专门用于已收藏图集的书签填充与顶栏收藏角标点亮。

### Neutral
- **Charcoal Canvas** (`#0f0f10`): 默认主画布底色，深沉不发蓝、不偏暖，避免干扰人像白平衡。
- **Pure White Canvas** (`#ffffff`): 亮色主题画布底色。
- **Surface / Hover** (`#18181b` → `#232328` 暗色；`#f4f4f5` → `#e4e4e7` 亮色): 搜索框、空态卡片与错误提示容器底色。
- **Muted / Subtle** (`#a1a1aa` / `#868690` 暗色；`#52525b` / `#6b6b74` 亮色): 次级导航、频道未选中项、页数微标与次要说明文字（均满足 WCAG AA 对比度）。
- **Placeholder** (`#19191d` 暗色 / `#f1f1f3` 亮色): 图片解码前的等比骨架占位底色。

### Named Rules
**The Zero-Tint Canvas Rule.** 画布、边框与普通控件绝不使用香槟金、暖米白或装饰性彩色；除收藏态书签（Saved Crimson）与常规状态提示外，界面不与写真照片争夺色彩。

## Typography

**Body & UI Font:** `Archivo`, `"PingFang SC"`, `"Hiragino Sans GB"`, `"Microsoft YaHei"`, `ui-sans-serif`, `system-ui`, `sans-serif`
**Mono Font:** `JetBrains Mono`, `ui-monospace`, `monospace`

**Character:** 摒弃 `Playfair Display` 与高频 AI 默认字体 `Geist`，选用线条干净锐利的 `Archivo` 搭配系统中文黑体，在混合中、英、日标题与数字刊号下保持稳定清晰的阅读密度。

### Hierarchy
- **Title (Card Caption)** (`500` / `400`, `13px`, `line-height: 1.35`): 图集卡片下方单行截断的模特/主标题。
- **Body / Nav** (`400`–`500`, `14px` 顶栏 / `13px` 频道条, `line-height: 1.4`): 顶部主导航与横向无边框频道切换。
- **Label / Counter** (`500`, `11px`, `tabular-nums`): 图集页数（`88P`）、扫帧计数（`3 / 88P`）与厂牌刊号浮层。

### Named Rules
**The Tabular Count Rule.** 所有页数（`88P`）、帧数（`3 / 88P`）与收藏计数一律启用 `tabular-nums`，确保不同长度数字右对齐且悬停扫帧时不产生横向抖动。

## Layout

- **Max Container Width:** `1800px`（`max-w-[1800px]`），左右内边距 `12px`（移动端）至 `24px`（`sm:` 以上），宽屏下充分释放画布空间。
- **Header:** `56px`（`h-14`）吸顶单行半透明导航栏（`bg-header backdrop-blur-xl`），内置左品牌/精简 3 项主导航（`发现`、`热门`、`标签`）、居中搜索框、右收藏入口与明暗切换。
- **Channel Strip:** 紧贴顶栏的极薄横向频道条（`最新`、`已收藏`、前 8 项分类、永久可达的 `全部分类` 展开面板及桌面端右侧 `#标签` 快捷链接），移动端支持隐藏滚动条的横向滑动，超出前 8 项的当前选中分类会自动保留在频道条中。
- **Masonry Grid (`MasonryGrid`):** 最短列算法分配，桌面宽屏（容器宽度 `>= 1360px`）5 列、标准桌面（`>= 1024px`）4 列、平板（`>= 640px`）3 列、手机 2 列；列间距 `10px` / `14px` / `16px`，列内垂直间距 `14px` / `20px`。

## Elevation & Depth

**The Flat-By-Default Rule.** 整个图集流与页面容器默认零阴影（`box-shadow: none`）、零卡片边框；层次通过纯粹的画布留白与轻微的明暗表面差（`--surface`、`--placeholder`）区分。唯一使用叠加层的是吸顶导航（`backdrop-blur-xl`）与悬停态临时浮于照片之上的局部提示徽章（`bg-black/65 backdrop-blur-sm`）。

## Shapes

- **Gallery Covers:** `12px` 圆角（`rounded-xl`），`overflow-hidden`，无边框；严格遵循显式宽高或解码后 `naturalWidth / naturalHeight`（钳位至 `[0.52, 1.85]`），禁止对封面强裁固定比例。
- **Pill Controls (`9999px`):** 仅用于搜索输入框、圆形书签/主题按钮与空态操作按钮。
- **Micro Badges (`6px`):** 用于悬停态的帧数角标（`2 / 88P`）与底部厂牌刊号微标（`rounded-md`）。

## Components

### Buttons
- **Shape:** 主行动按钮与圆形图标按钮均采用 `rounded-full`（`9999px`），仅在按压 `:active` 时施加 `scale(0.95)` 微反馈（`duration-150`）。
- **Bookmark Button:** `32px × 32px` 圆形浮层按钮，位于 `<article>` 右上角（独立于 `<Link>` 之外，避免交互元素嵌套）；桌面静止态隐藏（已收藏保持显示），触屏及 `< 768px` 视口保持 `opacity-85` 可见。

### Channel Tabs
- **Style:** 无边框、无背景胶囊的纯文本切换项，选中态底部显示 `1.5px` 实线指示条。

### GalleryCard（Signature Component）
- **Resting:** 原生比例图片 + 底部单行 `primaryTitle` 与右对齐 `tabular-nums` 页数；无静止黑色渐变蒙层，无 `scale-105` 缩放。
- **Hover Frame Scrubber:** 鼠标进入超过 `160ms` 后按需拉取 `/api/gallery/[id]/images?limit=6` 并预加载，随后根据指针横向位置切换内页帧，顶部显示分段 2px 进度条与左上角帧号，左下角显示去中点拼接的厂牌与刊号（如 `YiTuYu Vol.8077`）。

### Inputs
- **Search Input:** 高度 `36px`（`h-9`），无边框实底 `bg-surface` 胶囊，`pl-9 pr-4`，键盘聚焦由全局 `2px solid var(--foreground)` `:focus-visible` 焦点环清晰指示。

## Do's and Don'ts

### Do:
- **Do** 通过 `parseGalleryTitle` 拆解厂牌、刊号与模特名，在卡片底部优先展示干净的模特/主标题。
- **Do** 在缺少封面尺寸元数据时通过图片 `onLoad` 实测 `naturalWidth / naturalHeight` 回流瀑布流。
- **Do** 遵守 `GLOSSARY.md` 的 Canonical Image URL（`/api/image/[id]`）与 Same-URL Retry 规范。

### Don't:
- **Don't** 在首页或列表页重新引入居中 Hero 横幅、全大写英文眉标、暖米金光晕或统计数字墙。
- **Don't** 在静止写真封面上覆盖黑色渐变蒙层或压字，也不要将 `<button>` 嵌套在 `<Link>` 内部。
- **Don't** 使用 `·`（中点）强行拼接元数据、在链接上追加 `→` 箭头，或在前台暴露「公开 API」「已上传图片」等后端实现术语。
