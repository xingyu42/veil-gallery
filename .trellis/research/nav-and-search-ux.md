# 导航、搜索页与标签目录调研与否决方案记录

> 状态：已归纳晋升至正式规范（[nav-and-search.md](../spec/frontend/nav-and-search.md)）。
> 本文保留探索过程中已否决的备选方案与上下文，避免后续重复尝试。

## Current rules (promoted)

- 当前生效的移动端悬浮栏、`/search` 与 `/tags` 顶栏让位及页面布局边界已移至：[nav-and-search.md](../spec/frontend/nav-and-search.md)。

## Rejected approaches

- **移动端大尺寸玻璃胶囊 + 分离式搜索球**（status: `rejected`）：`58px × 356px` + 独立搜索球 + 高饱和度（如 `saturate(190%)`）双层亮边在实机/预览中体积偏大、与 `BackToTop` 抢位，且高饱和透光在浅肤色写真封面上泛出浑浊棕色调。
- **桌面端顶栏与正文双搜索框并存 / 正文搜索框左对齐**（status: `rejected`）：同时展示造成冗余，仅保留顶栏又与“页内独立搜”习惯不符；正文主搜索框确认保持 `md:mx-auto md:max-w-xl` 居中，顶栏在独立搜索页让位。
- **`/search` 外置耦合栏与嵌套分类滚动框**（status: `rejected`）：外置 `匹配分类` / `相关标签` 与底部云及结果重复，且容易将筛选行撑裂为多行；抽屉内不放 `max-h-36` 嵌套滚动条和多余的 `恢复全部分类` 按钮。
- **`/tags` 字号缩放词云与截断式多列表格**（status: `rejected`）：`0.85em–1.55em` 词云视觉杂乱，等宽截断表格会截断中英日混合长标签。

## Evidence & Context

- 相关提交：`72449d7`（`MobileBottomNav`）、`c5109b1`（`/search` 筛选抽屉与顶栏协调）、`65cb22a`（`/tags` 标签目录改造）。
- 视觉与基础规范（配色、零阴影画布、禁用 `·` 与 `→` 等）仍以根目录 `DESIGN.md` 为唯一宿主。
