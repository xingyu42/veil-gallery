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

<!-- impeccable:design-map -->
Name: Veil Gallery
Colors: primary: ink-light #f4f4f6; neutral: charcoal-canvas #0f0f10; primary: saved-crimson #e5484d; neutral: pure-white #ffffff
Fonts: Archivo (title, body, label); JetBrains Mono (mono)
Spacing: xs 6px, sm 10px, md 16px, lg 24px
Radius: md 6px, lg 12px, full 9999px
North Star: "The Unframed Contact Wall"
Rules:
- The Zero-Tint Canvas Rule. 画布、边框与普通控件绝不使用香槟金、暖米白或装饰性彩色；除收藏态书签（Saved Crimson）与常规状态提示外，界面不与写真照片争夺色彩。
- The Tabular Count Rule. 所有页数（`88P`）、帧数（`3 / 88P`）与收藏计数一律启用 `tabular-nums`，确保不同长度数字右对齐且悬停扫帧时不产生横向抖动。
- The Flat-By-Default Rule. 整个图集流与页面容器默认零阴影（`box-shadow: none`）、零卡片边框；层次通过纯粹的画布留白与轻微的明暗表面差（`--surface`、`--placeholder`）区分。唯一使用叠加层的是吸顶导航（`backdrop-blu...
Don't:
- Don't 在首页或列表页重新引入居中 Hero 横幅、全大写英文眉标、暖米金光晕或统计数字墙。
- Don't 在静止写真封面上覆盖黑色渐变蒙层或压字，也不要将 `<button>` 嵌套在 `<Link>` 内部。
- Don't 使用 `·`（中点）强行拼接元数据、在链接上追加 `→` 箭头，或在前台暴露「公开 API」「已上传图片」等后端实现术语。
Do:
- Do 通过 `parseGalleryTitle` 拆解厂牌、刊号与模特名，在卡片底部优先展示干净的模特/主标题。
- Do 在缺少封面尺寸元数据时通过图片 `onLoad` 实测 `naturalWidth / naturalHeight` 回流瀑布流。
- Do 遵守 `GLOSSARY.md` 的 Canonical Image URL（`/api/image/[id]`）与 Same-URL Retry 规范。
Map: GLOSSARY.md
Full: .impeccable/design-full.md (read a section when you need its detail)
