# 講席 Jiangxi · LongCarve Deck

> *讲席者,讲学之座。* 论文讲演用的幻灯片工具,属于 **雕龍 LongCarve** 论文工程体系。
> 家族里 [點睛](https://github.com/2catycm/longcarve-figures) 管论文里的图,
> 本仓管上台讲的那一套。

## 单文件 HTML 幻灯片框架 + 浏览器内编辑器

> 一套**零依赖、单文件、离线可用**的 HTML 演示框架：写几段 `<section class="slide">` 片段，`build.py` 把它们连同主题 / KaTeX / highlight.js / 运行时全部内联进一个 `index.html`。这个文件可以直接 `file://` 双击打开演讲，也可以按 `e` 进入**所见即所得（WYSIWYG）编辑器**手工排版——所有编辑都是纯 Markdown / HTML / data-URL 字符串，存在 `localStorage` 与可导出的 JSON 里，因此**人和 AI 都能编辑**。

## 设计原则

- **零依赖**：无 Node、无框架、无构建期 npm。运行时是两个 vanilla ES module（`deck.js` + `editor.js`）。
- **单文件**：`build.py` 把主题、KaTeX、highlight.js、字体（base64）、全部 section 都内联进一个 `index.html`。
- **离线 / `file://` 可用**：无 `fetch`、无 CORS、无网络请求，邮件发送或长期归档皆可。
- **AI 可编辑**：内容就是 md / html / data-URL 字符串（DOM + `localStorage` + JSON patch），程序化改写友好。
- **人类 WYSIWYG 可编辑**：`e` 进入编辑模式，拖拽 / 拉伸 / 提升块、缩略图增删排序、导出 standalone HTML。

---

## 1. 快速开始

```bash
# 方式一：直接打开（离线，file:// 可用）
xdg-open deck/index.html          # 或浏览器里拖入该文件

# 方式二：本地服务（推荐——演讲者/观众双窗口同步需要同源 http）
cd deck && python3 -m http.server 8000
#  → http://localhost:8000/index.html

# 重建 index.html（改了 sections/ 或 runtime/ 之后）
python3 deck/build.py
```

`build.py` 会自动收录 `sections/*.html`（按文件名排序）与 `runtime/x-*.css`、`runtime/theme-*.css`，无需改构建脚本。

> **双窗口同步提示**：演讲者 + 观众窗口的实时同步走 `BroadcastChannel` / `localStorage` 事件，在**同源 http** 下最可靠；`file://` 下浏览器可能隔离存储导致不同步，故正式演讲建议用 `python3 -m http.server`。

---

## 2. 演示模式（Present）

打开即为演示模式。右下角有 `? 快捷键` 提示，按 `?` 打开完整帮助浮层。

### 2.1 快捷键（与源码逐条核对）

| 键 | 作用 |
|----|------|
| `→` / `Space` / `PageDown` | 下一步（先逐个显示 fragment / 代码步进，全部显示后翻下一页） |
| `←` / `PageUp` | 上一步（先回退 fragment，无可回退时回上一页并全量显示） |
| `Home` | 首页 |
| `End` | 末页（进入时全量显示该页 fragment） |
| `F` | 全屏 / 退出全屏 |
| `L` | 激光笔（红点跟随光标，位置同步到观众窗口） |
| `D` | 画笔标注工具（笔 / 荧光 / 箭头 / 矩形 / 椭圆 / 橡皮；`Ctrl/⌘+Z` 撤销） |
| `P` | 演讲者模式（观众窗口内不可用） |
| `O` / `Esc` | 总览网格 overview（演讲者模式开启时 `O` 不触发；`Esc` 优先关演讲者台） |
| `B` / `.` | 黑屏（pause）；再按同键或任意导航键恢复 |
| `W` | 白屏（pause）；黑↔白可互切 |
| `G` | 跳转到第 N 页（弹出输入框，数字 + `Enter`） |
| `/` | 搜索标题（按 `data-title` / 可见文本过滤，`↑`/`↓` 选，`Enter` 跳转） |
| `?` | 快捷键帮助浮层（`?` / `Esc` / 点击空白关闭） |
| `E` | 进入 / 退出编辑模式（全局） |
| `T` | 循环切换主题（全局） |
| `#N`（URL hash） | 深链跳转到第 N 页 |

> 帮助浮层里把 `B` `.` `W` 归为“黑屏/白屏”，把 `E`/`T`/`?` 归为“全局”。以上表格来自 `deck.js` 的 `keydown` 分支与帮助 DOM。

### 2.2 鼠标 / 触摸

- **点击**：屏幕右侧（>32% 宽度处）下一页，左侧（<32%）上一页；点击链接不翻页。
- **滚轮 / 触控板**：滚动翻页（有 30px 阈值 + 420ms 冷却；在 `.scrollable` / `[data-scroll]` 且真的可滚动的元素里滚动不翻页）。
- **触摸滑动**：水平滑动 ≥40px 且比竖直位移更明显时翻页（左滑下一页、右滑上一页）；竖直拖动保留给滚动。

### 2.3 演讲者模式（`P`）

一个覆盖全屏的控制台，包含：

- **当前页**大预览 + 页码（含 `· 动画 x/N` fragment 进度）。
- **下一页**预览；当本页还有 fragment 未走完时，标签变为 `▸ 下一步 · 动画`。
- **讲者备注**（读取该页 `<aside class="notes">` 或编辑器持久化的备注）。
- **计时器**（开始/暂停/继续 + 重置）与**实时时钟**。
- `← 上一页` / `下一页 →` 按钮、`✕ 关闭 (p)`。
- **`🔗 打开观众窗口`**：新开一个 `?audience=1` 窗口——干净的演示视图、不显示控制台。

预览用 DOM 快照缩放（无 iframe，`file://` 安全）。

### 2.4 观众窗口同步

演讲者窗口与观众窗口（`?audience=1` 或 `#audience`）通过单条 `BroadcastChannel('repro-deck')`（带 `localStorage` 事件回退）保持同步，协议消息类型：

- `nav`：当前页 index **+ fragment 步数**（逐步动画也同步）。
- `theme`：主题切换。
- `laser` / `lasermove`：激光笔开关 + 归一化坐标（跨窗口尺寸对齐）。
- `pause`：黑屏 / 白屏状态。
- `draw` / `drawlive` / `drawall`：画笔标注（提交后的整页笔迹 / 进行中的实时笔迹 / 清除全部），按 slide key 定位。

每个窗口忽略自己发出的消息（`src` 校验 + `applyingRemote` 双保险），不会形成回环。

---

## 3. 编辑模式（按 `E`）

`e` 进入 WYSIWYG 编辑器（deck.js 在编辑时暂停翻页）。文字元素（`h1~h4/p/li/figcaption/.takeaway`）直接 `contenteditable` 就地改。所有改动**自动、防抖持久化**到 `localStorage`，无需手动保存。

### 3.1 顶部工具栏

| 按钮 | 作用 |
|------|------|
| `＋Markdown` | 新增一个 Markdown 自由块（内置迷你 md 解析：标题 / 列表 / `**粗**` / `*斜*` / `` `代码` `` / ``` 围栏 / `[链接]()` / `---`），弹出源码编辑面板实时渲染 |
| `＋Image` | 新增图片块（弹窗填 URL / data-URL；也可直接**粘贴图片** → FileReader 转 data-URL 块） |
| `＋HTML` | 新增原始 HTML 块（`innerHTML` 注入，用于 AI 自定义动画 / demo） |
| `＋备注` | 为当前页新增 / 聚焦讲者备注（`<aside class="notes">`，观众不可见） |
| `⇧ 全部提升` | 把当前页所有可提升的作者元素一次性提升为自由拖拽块（PowerPoint 式自由排版） |
| `◀` / `▶` | 上一页 / 下一页（编辑内导航） |
| `▤` | 显示 / 隐藏左侧缩略图栏 |
| 布局下拉 | 设置**当前页**的命名语义布局（见 §5.7） |
| 主题下拉 | 切换主题（Dark-Tech / 清华紫 THU / 清华紫·夜 / Minimal，与 `T` 同步） |
| `导出 HTML` | 导出独立的**仅演示** `.html`（烘焙编辑、剥离编辑 chrome，见 §7） |
| `导出 JSON` | 导出编辑补丁 JSON（`store`，见 §8） |
| `导入 JSON` | 导入补丁 JSON（覆盖 `store` 后重载并回到编辑模式） |
| `重置` | 丢弃本 deck 全部编辑（清 `localStorage` 并重载） |
| `✕` | 退出编辑模式（等同 `e`） |

### 3.2 自由块（block）操作

- **拖拽**：指针拖动块到任意位置，持久化 `x/y`。
- **拉伸**：8 个手柄（4 角 + 4 边）；角手柄双轴、边手柄单轴；`nw/n/w` 会同时移动原点；图片块角拖锁定纵横比（按 `Shift` 解锁）。屏幕位移经 stage 缩放换算为幻灯片本地像素。
- **提升（promote）**：把在流内的作者元素“提升”为自由块——原元素变成**不可见但保留占位**的占位符（`.promoted-hidden`，`visibility:hidden`），因此提升瞬间下方内容不会塌陷、autofit 仍按全高测量。提升块以 `type:"html"` 存储，内容在编辑模式下仍可就地改文字。
- **收回（demote）**：提升块手柄上的 `⤵` 把内容收回流内，恢复原占位元素。
- **全部提升**：见工具栏 `⇧ 全部提升`（只提升最外层可提升元素，避免嵌套重复捕获）。

### 3.3 块选择 + 剪贴板 + 撤销/重做

**优先级规则（关键）**：当焦点在 `contenteditable` / `textarea` / `input`（即“正在打字”）时，`Cmd/Ctrl + C/X/V/Z/Y` **一律交还浏览器原生文本编辑**，编辑器不拦截。只有在**没有打字**（且对复制/剪切/删除而言，已选中某个自由块）时才触发块级操作：

| 操作 | 键 | 条件 |
|------|----|------|
| 选中块 | 单击块（点击激活的文本体不算选中，是放光标） | 编辑模式 |
| 复制 | `Cmd/Ctrl + C` | 非打字、已选块 |
| 剪切 | `Cmd/Ctrl + X` | 非打字、已选块 |
| 粘贴 | `Cmd/Ctrl + V` | 非打字、剪贴板有块（粘到当前页，偏移 +24px） |
| 删除 | `Delete` / `Backspace` | 非打字、已选块 |
| 撤销 | `Cmd/Ctrl + Z` | 编辑模式（对 `store` 快照，最多 50 步；结构变化会重载让 deck.js 重新捕获） |
| 重做 | `Cmd/Ctrl + Shift + Z` 或 `Cmd/Ctrl + Y` | 编辑模式 |
| 清除选择 | `Esc`（有选中时先清选择，再按才退出编辑） | 编辑模式 |

### 3.4 讲者备注

`＋备注` 新增；编辑模式下备注成为可编辑 + 可拖拽卡片（拖动只经手柄，避免与光标冲突）。持久化为 `store.slides[sid].notes = { text, x, y }`；退出编辑时会“解包”回纯 `<aside class="notes">…</aside>`（导出/演示中保留但对观众隐藏，仅演讲者台读取）。

### 3.5 缩略图栏（filmstrip）

左侧栏列出所有页：`＋ New slide` 新增、每张卡片可 `复制` / `删除`、点击切换当前页、**HTML5 拖拽重排**（拖到目标卡上半/下半决定插前/插后）。结构变化会标脏，退出编辑时重载让 deck.js 重新捕获页序（页码/导航正确）。

### 3.6 编辑“舞台”（stage）

编辑时当前页被缩放安置进“视口减去顶部工具栏和左侧缩略图栏（+间距）”的自由矩形里，**任何 chrome 都不会遮挡幻灯片**；内容 fit（zoom）先按自然布局测量，再折叠进安置缩放，保证舞台渲染忠实于演示。

---

## 4. 内容作者指南（写 `sections/*.html`）

每个 section 文件是若干 `<section class="slide">` 片段。**不要**写 `<html>/<head>/<body>/<style>/<script>`——只写幻灯片片段，`build.py` 负责其余。约定见 `deck/SPEC.md`。

### 4.1 幻灯片骨架

```html
<section class="slide" data-title="简短标题">
  <h2>本页的唯一核心信息</h2>
  <div class="cols">                    <!-- 可选双栏 -->
    <div class="col">…</div>
    <div class="col"><figure><img src="assets/fig2.png" alt=""><figcaption>Fig. 2 …</figcaption></figure></div>
  </div>
  <ul><li>要点 <span class="cite">[RePro §3.2, Eq. 5]</span></li></ul>
  <p class="takeaway">👉 一句话结论</p>
  <aside class="notes">讲者备注（观众不可见）</aside>
</section>
```

`data-title` 用于页码标题、总览、搜索。主题提供的可用 class：`.cols .col .cite .takeaway .kpi .kpi-num .badge .eq .two .note .q`。

### 4.2 Fragments（逐步显示）

任意元素加 `class="fragment"` 即在步进中逐个显示。变体（再加一个类）：

| 类 | 效果 |
|----|------|
| `fragment`（默认） | 淡入 |
| `fragment fade-out` | 先显示，轮到它这步时淡出 |
| `fragment fade-up` | 从下方淡入上移 |
| `fragment grow` | 放大淡入 |
| `fragment highlight-red` | 显示时变红（`--danger`） |
| `fragment highlight-current-red` | 仅当前步变红 |

- `data-fragment-index="N"`：相同 N 的 fragment**同步显示**（成组）；不写则按 DOM 顺序。fragment 隐藏用 `opacity/transform`（**不用** `display:none`），因此隐藏时仍占布局，autofit 一次测全高、步进间不跳动。
- 编辑模式下所有 fragment 强制全显，方便排版。

### 4.3 代码行步进

```html
<pre data-line-steps="1|2-4|5|all"><code class="language-python">…</code></pre>
```

管道 `|` 分隔的每组是一个前进步；每组是行号 / 范围（`a-b`）的逗号列表，或关键字 `all`；行号从 1 开始。代码块按 DOM 位置汇入本页统一步进时间线（与 fragment 交错）。步进只切 class（`.is-active`/`.hl-dim`，dim 是降透明度而非隐藏），不改布局。（由 `x-codestep.css` 提供样式，`build.py` 自动内联。）

### 4.4 数学（KaTeX）

行内：`$…$` 或 `\(…\)`；块级：`$$…$$` 或 `\[…\]`。deck.js 在 render 前把公式渲染进 DOM（供 autofit 测高，导出后离线仍显示）。块公式惯用 `.eq` 盒子；行内可用 `.m`。**不含 `$` / `\(` / `\[` 的旧式 unicode 公式**不会被触碰。

### 4.5 代码高亮

Markdown 围栏 ``` ```lang ``` 或直接 `<pre><code class="language-x">…</code></pre>`，由内联的 highlight.js 渲染（默认 github-dark 主题，浅色主题自动切 github 亮色）。

### 4.6 Mermaid（尚未接线）

`vendor/mermaid/mermaid.min.js` 已随仓库 vendored，但当前 `build.py` **未**内联它、运行时也**未**处理 ` ```mermaid ` 块——即**目前不支持** mermaid 渲染。要启用需在 `build.py` 增加内联并在运行时加渲染逻辑（对标 KaTeX 的接入方式）。

### 4.7 命名布局

在片段里给 `<section>` 加 `layout-<name>` 类（或在编辑器布局下拉里选），由 `x-layouts.css` 用 grid/flex 排版：`layout-default / two-cols / image-left / image-right / center / quote / section / statement / cover`。布局类落在 DOM 节点上，演示与导出都自动保留。

### 4.8 引文约定

**硬性规则**：每页至少一条在文引用 `<span class="cite">[来源, 定位]</span>`，例：`[RePro §3.1, Eq. 2]`、`[RePro Table 2]`、`[墨韵解读; verify]`。

---

## 5. 主题

内置 4 套，`T` 循环、编辑器主题下拉、观众窗口跟随同步。`data-theme` 值与顺序：

| `data-theme` | 名称 | 文件 |
|--------------|------|------|
| `""`（空） | Dark-Tech（默认） | `runtime/theme.css`（基础主题，始终存在） |
| `thu` | 清华紫 THU（浅色） | `runtime/theme-thu.css` |
| `thu-dark` | 清华紫·夜 | `runtime/theme-thu-dark.css` |
| `minimal` | Minimal（浅色） | `runtime/theme-minimal.css` |

循环顺序：`'' → thu → thu-dark → minimal`（`deck.js`/`editor.js` 里的 `THEMES`）。主题选择持久化在 `store.theme`。

**加新主题**：在 `runtime/` 放一个 `theme-<x>.css`——`build.py` 会自动内联（`theme-*.css` 通配）。规则请 scope 在 `[data-theme=<x>]` 下，并只用主题的 CSS 变量（`--ink --accent --bg-* --line --font-serif …`）以兼容布局 / fragment / 代码步进等特性。若要让它进入 `T` 循环和下拉，需在 `deck.js` / `editor.js` 的 `THEMES` 与工具栏下拉列表里加一项。

---

## 6. 构建与导出

### 6.1 `build.py` 流程

`python3 deck/build.py` 生成 `deck/index.html`：

1. 读 `runtime/theme.css`（基础）+ 所有 `runtime/theme-*.css`（备用主题）+ 所有 `runtime/x-*.css`（drawing / layouts / codestep 等特性）。
2. 内联 KaTeX CSS（把 `fonts/*.woff2` 全部 base64 成 data-URL，删掉 woff/ttf 回退，保证离线）+ KaTeX JS。
3. 内联 highlight.js（github-dark 为全局默认，github 亮色 scope 到 `thu`/`minimal`）+ JS。
4. 内联 `print.css`（`@media print` 一页一张）。
5. 生成标题页，按文件名顺序拼入 `sections/*.html`。
6. 组装：`<head>` 里各 `<style>`，`<body>` 里全部 slide + 三个脚本——**先 KaTeX/hljs（classic script 定义全局），再 `editor.js`，最后 `deck.js`**（编辑器先重建结构，deck.js 再捕获最终 slide 集）。

图片保持相对路径（`<img src="assets/…">`），需与 `index.html` 一起分发。

### 6.2 导出 standalone HTML（编辑器 `导出 HTML`）

克隆当前 live 文档（编辑与结构已在 DOM 里），**剥离编辑 chrome**（`[data-editor-chrome="1"]`、工具栏 / 缩略图 / 面板）、去掉 `contenteditable`、并把所有 `.fragment` 相关类清掉——即 fragment / 代码步进**烘焙为静态全显**的可读副本。输出 `<slug>.present.html`（仅演示，无编辑能力）。

### 6.3 打印 / PDF

浏览器 `Ctrl/⌘ + P` → 打印 / 另存 PDF。`print.css` 保证一页一张、去除 chrome。

### 6.4 vendor 目录

`deck/vendor/` 存放被内联的第三方库（都是本地文件，构建期读入）：`katex/`（js + css + woff2 字体）、`hljs/`（js + 明/暗主题 css）、`mermaid/`（已 vendored 但当前未接线，见 §4.6）。

---

## 7. 目录结构 + 持久化 / 数据格式

```
deck/
├── build.py              # 构建器：内联主题+KaTeX+hljs+print+sections → index.html
├── index.html            # 构建产物（单文件，可 file:// 打开）
├── SPEC.md               # 幻灯片片段作者契约
├── sections/*.html       # 内容片段（按名排序自动收录）
├── assets/               # 图片等相对资源
├── runtime/
│   ├── deck.js           # 演示运行时（导航/fragment/演讲者/同步/画笔/…）
│   ├── editor.js         # 编辑模式运行时（WYSIWYG）
│   ├── theme.css         # 基础主题（Dark-Tech）
│   ├── theme-thu.css / theme-thu-dark.css / theme-minimal.css  # 备用主题
│   ├── x-layouts.css / x-codestep.css / x-draw.css             # 特性样式（自动内联）
│   └── print.css         # 打印/PDF
├── vendor/               # katex / hljs / mermaid（构建期内联源）
└── qa_*.mjs / qa/        # headless 校验脚本
```

### 持久化 key

- **编辑补丁**：`localStorage["repro-deck-edits::" + <deck 标题>]`（标题取自 `.slide.title h1`）。
- **画笔标注**：`localStorage["repro-deck-drawings::" + <deck 标题>]`（独立 key，不碰编辑 store）。
- **跨窗口同步**：`localStorage["repro-deck-sync"]`（BroadcastChannel 的回退通道）。
- **撤销历史**：`sessionStorage["repro-deck-hist::" + <deck 标题>]`。

### 编辑 JSON patch 结构（`store`）

```jsonc
{
  "version": 2,
  "deckTitle": "<稳定 deck 标识（标题页 h1）>",
  "theme": "" | "thu" | "thu-dark" | "minimal",
  "order": ["<sid>", …] | undefined,        // 完整页序；undefined = 自然顺序
  "created": { "<sid>": "<outerHTML>" },     // 仅新建/复制的页保存 HTML
  "slides": {
    "<sid>": {
      "layout": "default|two-cols|image-right|…",   // 命名布局
      "texts":  { "<eid>": "<innerHTML 覆盖>" },     // 就地文本编辑
      "blocks": [                                     // 自由块
        { "id","type":"markdown|image|html",
          "content"|"src", "x","y","w","h",
          "promoted": "<pid>" }                       // 若为提升块
      ],
      "notes": { "text":"<innerHTML>", "x","y" },     // 讲者备注
      "promoted": { "<pid>": "<block id>" }           // 被隐藏的原始元素
    }
  }
}
```

稳定 id：build.py 产出的页按初始 DOM 序得 `data-sid = "b0","b1"…`；新建/复制页得 `"n<base36>"`（HTML 存 `created`）；文本元素得 `data-eid = "<sid>:<n>"`；可提升元素得 `data-pid = "<sid>:p<n>"`。删除内建页 = 从 `order` 里省略。所有持久化**自动、按 deck 标题**去重，无手动保存。

---

## 8. 与 reveal.js / Slidev 的关系

本框架已原生实现 reveal.js 的多数核心（fragments / overview / pause / 搜索 / swipe / 演讲者台 / PDF），并从 Slidev 选择性借鉴了命名布局、代码行步进、画笔批注等好点子——但坚持**零依赖、单文件、离线**路线，不引入 Node / Vue / 引擎。其独家护城河是**单文件即托管即离线**与**浏览器内 WYSIWYG 拖拽编辑器**（Slidev 明确没有 GUI 编辑器）。完整对标与移植取舍见 `presenter/doc/slidev-comparison.md`，reveal 对齐工作流见 `presenter/doc/reveal-parity-workflow.md`。
```



## 由来与许可

从一篇 AAAI 投稿工作区里抽出的通用部分(2026-08,复制式抽取),原名 RePro Deck。
它曾被用来搭概念图的一个中间版本,但最终进论文的图走的是 HTML + html2pdf 那条路,
所以本仓现在的定位是**讲演**,不是论文制图。

`vendor/` 下内联了第三方运行时,各自许可归其作者:

- [KaTeX](https://github.com/KaTeX/KaTeX) (MIT) 含 woff2 字体
- [highlight.js](https://github.com/highlightjs/highlight.js) (BSD-3-Clause)

`runtime/theme-thu*.css` 是按某高校视觉规范配的主题,换场合请自行替换配色。
