# UI 交互验收清单

每次新增或修改交互控件、浮层、导航栏或带异步水合的页面后，除运行单测与类型检查外，需在真实浏览器中以**已登录态**和**未登录态**各走查一遍以下检查项。

## 1. 滚动与浮层定位

- [ ] **滚动后 `sticky` 导航栏不消失**：在长页面（如 `/gallery/[id]`、`/`、`/search`）向下滚动至少 600px，分别打开账号胶囊下拉、登录弹窗（`ModalDialog`）、下拉选择器（`SelectDropdown`），顶部导航栏始终固定在视口顶部 `y = 0`。
- [ ] **锁滚动无横向抖动**：打开模态弹窗或 `SelectDropdown` 时，页面内容与瀑布流/图片排版宽度变化为 `0`（不出现滚动条占位叠加导致的 8–10px 缩窄重排），且整页无横向滚动条。
- [ ] **全局溢出传播规则 intact**：`html` 不声明 `overflow` / `overflow-x`（横向裁剪仅写在 `body`），确保 `body[data-scroll-locked]` 正常传播至视口。

## 2. 浮层动效与合成细节

- [ ] **统一组件封装**：弹窗一律使用 `ModalDialog`（前台 `default` / 管理台 `admin`），下拉选择使用 `SelectDropdown`，不手写重复遮罩与关闭逻辑。
- [ ] **浮层锚点不缩放**：作为 Popper/Dropdown/Select 锚点的触发按钮不加 `active:scale-*`，避免 `pointerdown` 测量偏移造成菜单位置跳变；改用 `data-[state=open]` 高亮与箭头旋转反馈。
- [ ] **无毛玻璃叠加闪烁**：带 `opacity` / `transform` 进场动画的下拉面板使用纯不透明背景（`bg-surface`），不叠加 `backdrop-blur-*`，在亮色图片上方打开时无先闪亮后恢复现象。
- [ ] **原点感知与无障碍**：下拉面板以触发点为变换原点（`--radix-*-transform-origin`），弹窗居中缩放，关闭态自动 `pointer-events: none`，并在 `prefers-reduced-motion: reduce` 下退化为纯淡入淡出。

## 3. 刷新、水合与请求防重

- [ ] **导航栏零位移**：桌面端（`md+`）刷新页面或登录/退出切换时，中间搜索框水平位置保持 `0px` 偏移。
- [ ] **账号态无闪烁**：已登录用户刷新任意公开 ISR 页面时，右上角不闪现“登录”按钮，直接恢复账号胶囊；退出或会话失效后立即清除本地提示并切回“登录”。
- [ ] **互动计数不闪 `–` 且无重复请求**：刷新图集详情页 `/gallery/[id]` 时，点赞/收藏栏直接回显上次计数与状态（不闪 `–`），Network 面板中 `GET /api/galleries/:id/engagement` 与 `GET /api/auth/me` 各自只发 **1 次**，不会因认证态落定而中断重发。

## 4. 导航流转与视觉一致性

- [ ] **管理后台往返路径**：从任意前台页（如 `/gallery/[id]`、`/search?q=...`、`/me?tab=...`）进入 `/admin`，切换后台栏目或刷新后台后再点击“返回前台”，准确回到进入前的原页面；新标签直接打开 `/admin` 时回退到 `/`。
- [ ] **明暗主题与亮图对比**：在暗色与亮色主题下检查浮层边框、文字对比度、阴影层次以及窄屏边距（`collisionPadding` 不贴边裁切）。

## 5. 自动化门禁

- [ ] `npm test` 全部通过（含 `tests/app/account-boundaries.test.ts` 架构边界与文案约束）。
- [ ] `npx tsc --noEmit` 零错误。
- [ ] `npx eslint` 对改动文件零错误、零告警。
