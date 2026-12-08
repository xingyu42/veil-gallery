# 导航、搜索与标签目录规范

> 状态：已生效契约（`72449d7`、`c5109b1`、`65cb22a` 已提交）。
> 相关调研与已否决方案历史见：[nav-and-search-ux.md](../../research/nav-and-search-ux.md)。

## 1. 移动端底部悬浮导航栏 (`MobileBottomNav`)

- 统一使用单枚 4-tab 悬浮胶囊（`发现 / 热门 / 搜索 / 我的`），尺寸 `h-[50px]`、`max-w-[296px]`，样式复用 [globals.css](../../../src/app/globals.css) 中的 `.veil-liquid-glass` 与 `.veil-liquid-lens`（[MobileBottomNav.tsx](../../../src/components/MobileBottomNav.tsx)）。
- 通过 `--mobile-nav-offset`（显隐切换 `3.125rem` / `0px`）联动 `BackToTop`；向下累计滚动 `160px` 收起，向上累计滚动 `120px`（或回到顶部 `<= 16px`）恢复，同时忽略 `< 4px` 反向微抖与页面底部回弹。
- 访问 `/tags` 时保持 `搜索` tab 高亮，点击可回到 `/search`。

## 2. 独立搜索页（`/search`、`/tags`）与顶栏协调

- 当页面自身承载主搜索框时（`pathname === "/search"` 或 `pathname?.startsWith("/tags")`）：
  - 全局 [Header.tsx](../../../src/components/Header.tsx) 通过 `isSearchPage` 隐藏桌面端中间的 `<form role="search">`，并用 `<div className="hidden md:block" aria-hidden="true" />` 占位以维持 `md:grid-cols-[1fr_minmax(0,28rem)_1fr]` 零位移。
  - 页面自身主搜索框保留在正文区：`< md` 吸顶，`md+` 居中（`md:mx-auto md:max-w-xl`），并接管 `/` 与 `Ctrl/Cmd+K` 快捷键。

## 3. `/search` 筛选边界

- 顶部仅保留主搜索框 + `筛选` 触发按钮、单行下划线排序标签及精简总数（`共 N 套` / `找到 N 套`）；仅在存在已选分类或标签时显示单行横向已选条件条（[SearchClient.tsx](../../../src/components/SearchClient.tsx)）。
- 筛选面板复用 `ModalDialog`（`< 768px` 使用 `placement="bottom"`，`>= 768px` 使用 `placement="center"`）；内部分类平铺展示并用 `更多分类` 切换，不加嵌套滚动条或冗余恢复按钮，也不再外置 `匹配分类` / `相关标签` 耦合栏。

## 4. `/tags` 标签目录边界

- 移动端不渲染顶部 `< 返回` 按钮，页头仅保留吸顶/居中的标签搜索框与单行下划线排序标签（`图集最多 / 名称排序`）（[TagsCloud.tsx](../../../src/components/TagsCloud.tsx)、[tags/page.tsx](../../../src/app/tags/page.tsx)）。
- 标签列表统一使用 `min-h-9` `#标签名  计数` 圆角表面胶囊（`rounded-full bg-surface`，计数 `font-mono tabular-nums`），不使用按计数缩放字号的词云或等宽截断表格。
