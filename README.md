# 登壇 Dengtan · LongCarve Deck

[![pages](https://github.com/2catycm/longcarve-deck/actions/workflows/pages.yml/badge.svg)](https://github.com/2catycm/longcarve-deck/actions/workflows/pages.yml)

> ### ▶ [在浏览器里看它自己讲自己](https://2catycm.github.io/longcarve-deck/)
>
> 那一页就是本引擎的产物(讲稿在 `selfdemo/`,CI 每次 push 后 `build.py` 构建 +
> 过 `qa_smoke.py` 闸门才发布)。其中一页可以动手:点掉 mermaid / KaTeX,当场看
> 产物体积与能力一起掉下去。进去后按 `?` 看键位,按 `e` 进浏览器内编辑器。
>
> **为什么不是 `README.html`**:GitHub 不渲染仓库里的 HTML(github-markup 只认
> `.md` / `.rst` / `.adoc` 之类),`README.html` 会被当源码展示,`raw` 又强制
> `text/plain`。所以 README 留在这里负责**被查**(Ctrl+F、diff、被搜索引擎与 AI
> 读),Pages 那份负责**被讲**。

> *登坛而讲。* 论文讲演用的幻灯片工具,属于 **雕龍 LongCarve** 论文工程体系。
> 家族里 [點睛](https://github.com/2catycm/longcarve-figures) 管论文里的图,
> 本仓管上台讲的那一套。

## 单文件 HTML 幻灯片框架 + 浏览器内编辑器

> 一套**零依赖、单文件、离线可用**的 HTML 演示框架：写几段 `<section class="slide">` 片段，`build.py` 把它们连同主题 / KaTeX / highlight.js / 运行时全部内联进一个 `index.html`。这个文件可以直接 `file://` 双击打开演讲，也可以按 `e` 进入**所见即所得（WYSIWYG）编辑器**手工排版——所有编辑都是纯 Markdown / HTML / data-URL 字符串，存在 `localStorage` 与可导出的 JSON 里，因此**人和 AI 都能编辑**。

## 设计原则

- **零依赖**：无 Node、无框架、无构建期 npm。运行时是三个 vanilla ES module（`deck.js` + `editor.js` + `studio.js`）。
- **单文件**：`build.py` 把主题、KaTeX、highlight.js、字体（base64）、全部 section 都内联进一个 `index.html`。
- **离线 / `file://` 可用**：无 `fetch`、无 CORS、无网络请求，邮件发送或长期归档皆可。
- **AI 可编辑**：内容就是 md / html / data-URL 字符串（DOM + `localStorage` + JSON patch），程序化改写友好。
- **人类 WYSIWYG 可编辑**：`e` 进入编辑模式，拖拽 / 拉伸 / 提升块、缩略图增删排序、导出 standalone HTML。

---

## 长卷鼓励使用的特性（做讲稿时优先用，不是选修）

长卷不是「把字放进 HTML」——下面这些是它相对静态 PPT 的护城河。做新讲稿时逐项对照：

| 特性 | 一句话 | 怎么用 |
|---|---|---|
| **可点引文 → 原文截图** | 页面上每条在文引用都能点开看到 PDF 原文（整页或原句裁片）；**裸鼠标直接点**，不必先拿激光笔 | 在 `cites.toml` 登记一次（`pdf` + `page` 或 `q="原句"`），正文写 `<span class="cite" data-cite-key="键">[来源 §x]</span>`；或就地写 `data-cite-pdf` + `data-cite-q="原句"`，构建期自动定位页码并裁切。见 §4.8 与 `best-practices/CITATION.md` |
| **论文原图直接裁进页面** | `<img data-paper-src="论文.pdf#page=N&clip=l,t,w,h" alt="…">` 构建期用 `pdftoppm`+PIL 裁好、以 data URI 内嵌，不手截图 | `clip` 是页百分比、可省略（整页）；PDF 在 `<deck>/assets/` 或 `deck.toml` 的 `[cite] pdf_dir` 里找 |
| **聚焦式讲法 spotlight** | 一进页内容全在，讲者点哪条哪条亮、其余压暗（推荐默认，顺序不被动画绑死） | `[behavior] fragments = "spotlight"`，见 `best-practices/NAVIGATION.md` |
| **页内交互演示 LCDemo** | 机制 / 参数用 slider、step-through 真演一遍；状态可同步给观众窗口 | `runtime/demo.js` + `DEMO_STATE.md` |
| **图片卡放大** | 讲图时点图弹出可缩放 / 平移的图卡，讲者放大到哪观众看到哪 | 激光笔 `L` + 左键点图，见 §2.2.1 |
| **讲者备注 & 演讲者台** | 每页 `<aside class="notes">`；`P` 打开演讲者台（真身当前页、下一页、备注、计时、观众窗口） | §2.3 |
| **版面门禁 `?audit=1`** | 逐页量渲染后的溢出 / 字号 / 重叠；`qa_smoke.py` 三遍渲染一键自检 | §0 自检 / `qa_smoke.py` |
| **单文件离线交付** | `index.html` 双击即开，引文证据、图片、字体、KaTeX 全部内嵌 | `deck.inline_assets = true` |

> 「可点引文」以前要手跑 `cite_find.py` 再手抄 `#page=&clip=` 百分比（难算易错）。现在优先走**登记表**（`cites.toml`）或**原句自动定位**（`data-cite-q`），构建期解析、`--verify` 体检——别再手抄 clip。

---

## Studio 三栏与统一插件

按 `e` 进入编辑后，`studio.js` 会在 `editor.js` 之上挂一层三栏作者壳：

- 左栏是实时缩略图，可拖拽排序、悬停复制/删除；
- 中间是舞台，拖动/缩放/双击改字仍由原编辑器负责；
- 右栏是设计/插入/备注/检查，命令面板用 `⌘K`，导出菜单在顶栏；
- 旧的浮动工具栏与旋钮面板在 Studio 下隐藏，旋钮改为右栏内联。

主题、模板、版式不是 Deck 自己的商店：`build.py` 从项目最近的
`plugins/catalog.json` 读取已安装插件，再读每个插件根的
`longcarve-plugin.json` 的 `provides.deck`。完整协议（存储卡、事件、Markdown
往返的 lossy 边界）见 **[DECK_PLATFORM.md](DECK_PLATFORM.md)**。

Markdown 简单稿可以双向转换（有损）：

```bash
python3 tools/deck_md.py from-md talk.md --out talks/my-talk --build
python3 tools/deck_md.py to-md talks/my-talk --out talk.md
```

---

## 1. 快速开始

本仓是**引擎**，讲稿是**内容**，两者分离：引擎在仓根（`build.py` / `runtime/` /
`vendor/`），每一场讲演是一个自带 `deck.toml` 的目录（`example/`、`selfdemo/`，或论文仓里的
`talks/<日期>-<主题>/`）。引擎里**不放任何具体讲稿的信息**。

```bash
# 自检：构建 + headless 渲染 + 特性断言 + 编辑器交互自检（无需 npm/pip 安装）
python3 qa_smoke.py

# serve.py 的看板地址解析 / 批注回链单测（不连真看板）
python3 -m unittest discover -s tests

# 构建某一场讲演（生成 <deck>/index.html）
python3 build.py --deck example
python3 build.py --deck selfdemo          # 引擎的自我介绍,就是线上 Pages 那一份
python3 build.py --deck ../../talks/0818-xxx

# 方式一：直接打开（离线，file:// 可用）
xdg-open example/index.html

# 方式二：本地服务（推荐——双窗口同步 + 编辑落盘 + 批注建卡需要同源 http）
python3 serve.py example                # → http://<本机 IP>:8420/index.html（默认绑 0.0.0.0）
python3 serve.py example --port 8000
python3 serve.py example --host 127.0.0.1     # 只想本机可见时显式收窄
```

`--deck` 缺省是引擎旁的 `example/`（自检页）。`qa_smoke.py` 跑**三遍**渲染：一遍验
「build.py 有没有漏内联 / 运行时有没有加载即抛」，一遍带 `?selftest=1` 让 `editor.js`
在页面内跑自己的交互自检（磁吸、对齐、微调、锁定、控制台）——`--dump-dom` 摸不到指针
事件，本机也没有 Playwright，所以这套断言写在页面里、结果写进 `#lcdeck-selftest`。
第三遍带 `?audit=1` 在**固定视口**（`--viewport`，缺省 `1600,900`）量**渲染后的版式**：
每页有没有被 `overflow:hidden` 裁掉、有没有元素跑出舞台、有没有小于 11px 的正文，
结果写进 `#lcdeck-audit`。这是唯一一项看「观众实际会看到什么」的检查，
补上了此前 README 里承认的那个缺口（`scrollHeight` 单独看不够）。
`.katex / svg / .mermaid / .cite / .footnote` 子树豁免字号下限：前三个是渲染内部脚手架，
后两个是主题故意的 `.62em`。
`?selftest=1` 会改动 store 并在结束时清掉本 deck 的 localStorage，**不要对着有价值的
编辑跑它**。

`deck.toml` 必填 `deck.id` 与 `deck.title`，其余（`kicker` / `subtitle` / `notes` / `deco` / `theme` / `title_section` / `inline_assets`）可选：

```toml
[deck]
id = "0818-progedit"          # 存储命名空间，见下方警告
title = "标题页 h1（可带 <span class=\"accent\">…</span>）"
kicker = "组会 · 论文讲解"
subtitle = "副标题"
notes = "标题页的讲者备注"
deco = """
$ make pdfs
  0 warnings"""              # 标题页左下的等宽装饰块；不写就不画
theme = ""                    # "" | atlas | longcarve | longcarve2 | thu | thu-dark | thu-ppt | minimal
title_section = ""            # 可选：相对 deck 目录的封面片段，替换自动生成的标题页（复刻型主题用）
inline_assets = false         # true = 构建时把 <img src="assets/…"> 嵌成 data: URI，index.html 单文件可带走（默认仍随目录分发）
```

> **`deco` 缺省是空的，这是故意的。** 它曾经在 `build.py` 里写死成一段
> `@@ -1,3 +1,3 @@ / - noisy boilerplate / + refined text` —— 那是某一场讲稿
> 用 diff 表达「改写」的构思，结果每份 deck 的封面都替那一场讲了一遍。引擎不持有
> 内容主张：想要这块就自己写，`white-space: pre` 已经给好，多行按原样排。

> **`deck.id` 一经使用不要改。** 它是 `localStorage` / `BroadcastChannel` /
> 观众窗口名的命名空间（`build.py` 写进 `<html data-deck-id>`）。改了它，之前所有
> 浏览器内编辑和画笔标注都会变成孤儿。标题页文案可以随便改，`id` 不行。

`build.py` 会自动收录 `<deck>/sections/*.html`（按文件名排序）与 `runtime/x-*.css`、
`runtime/theme-*.css`，无需改构建脚本；`<deck>/edits.json` 若存在会被烘焙进
`index.html`（`<script id="deck-baked-edits">`），因此浏览器里的编辑能随产物一起分发。

> **双窗口同步提示**：演讲者 + 观众窗口的实时同步走 `BroadcastChannel` / `localStorage` 事件，在**同源 http** 下最可靠；`file://` 下浏览器可能隔离存储导致不同步，故正式演讲建议用 `serve.py`。

---

## 2. 演示模式（Present）

打开即为演示模式。右下角有 `H 快捷键` 提示，按 `H` 打开完整帮助浮层（`?` 也可以，
但它要 Shift，台上不好按，所以 `H` 是主绑定）。

### 2.1 快捷键（与源码逐条核对）

| 键 | 作用 |
|----|------|
| `→` / `Space` / `PageDown` | 下一步（先逐个显示 fragment / 代码步进，全部显示后翻下一页） |
| `←` / `PageUp` | 上一步（先回退 fragment，无可回退时回上一页并全量显示） |
| `Shift+→` / `Shift+←` | **整页跳**：跳过本页剩余 fragment 直奔下 / 上一页（`Shift`+点击、`Shift`+滚轮同理）。离开前把本页补全，`←` 退回来看到的是"讲完的样子" |
| 连打 / 长按 `→`、连点、连滚 | **快进 rush**：340ms 内的连续操作一律不放过渡动画，直接落位；右下角一道短横表示"在连跳"，停手约 0.5s 恢复正常观感（`runtime/x-feel.css`） |
| `Home` | 首页 |
| `End` | 末页（进入时全量显示该页 fragment） |
| `F` | 全屏 / 退出全屏 |
| `L` | 激光笔（工作笔：红点跟随光标并同步到观众窗口；左键**正常交互**——聚焦 / 引文 / 图片 / 演示按钮；**右键翻页**，`Shift`+右键上一页） |
| `I` | 指月（只指不点：玉色光点，所有点击在捕获阶段被吞掉，连演示按钮都点不动；右键仍翻页。适合大范围扫视，或把鼠标交给别人） |
| `Z` | 放大镜（第三支指点工具：圆形镜片放大当前页局部，滚轮调 1.5–6× 倍率，位置与倍率同步到观众窗口；点击同样零交互） |
| `D` | 画笔标注工具（笔 / 荧光 / 箭头 / 矩形 / 椭圆 / 橡皮；`Ctrl/⌘+Z` 撤销） |
| `P` | 演讲者模式（观众窗口内不可用） |
| `O` / `Esc` | 总览网格 overview（演讲者模式开启时 `O` 不触发；`Esc` 优先关演讲者台） |
| `B` / `.` | 黑屏（pause）；再按同键或任意导航键恢复 |
| `W` | 白屏（pause）；黑↔白可互切 |
| `G` | 跳转到第 N 页（弹出输入框，数字 + `Enter`） |
| `/` | 搜索标题（按 `data-title` / 可见文本过滤，`↑`/`↓` 选，`Enter` 跳转） |
| `H` / `?` | 快捷键帮助浮层（`H` / `Esc` / 点击空白关闭；焦点在输入框内时不触发） |
| `E` | 进入 / 退出编辑模式（全局） |
| `T` | 循环切换主题（全局） |
| `#N`（URL hash） | 深链跳转到第 N 页 |

> 帮助浮层里把 `B` `.` `W` 归为“黑屏/白屏”，把 `E`/`T`/`H` 归为“全局”。以上表格来自 `deck.js` 的 `keydown` 分支与帮助 DOM。

### 2.2 鼠标 / 触摸 —— 三种"手"，职责不重叠

台下看不见讲者的鼠标指针，所以「我在指哪」这件事只能由激光笔承担；既然如此，
**交互就该长在激光笔上**，而不是被它禁掉。三种手的分工：

| 手里拿的 | 左键点击 | 翻页 |
|---|---|---|
| **裸鼠标**（没开任何笔） | **不做一般内容交互**（不聚焦、不弹图片卡）；**真控件照常可点**——`a` / `button` / `input` / `[data-goto]`，以及**可点引文 `.cite-evid`**：直接点引文就弹原文佐证卡 | 左键：右侧（>32% 宽）下一页，左侧上一页 |
| **激光笔 `L`**（工作笔，红点同步给观众） | **正常交互**：要点=聚焦高亮 · 引文=弹原文佐证卡 · 图片=放大成卡片 · 演示按钮/滑块=真的推进演示 | **右键**下一页，`Shift`+右键上一页 |
| **指月 `I`** / **放大镜 `Z`**（惰性指点） | **全部吞掉**（`pointerdown`/`mousedown`/`click`/`dblclick` 在捕获阶段就被拦下，连演示按钮也点不动） | 同上，**右键**翻页 |

> 为什么裸鼠标不做一般内容交互：讲演时鼠标常常只是随手放着，误点一下把要点点亮或弹出卡片
> 是纯噪声。**可点引文是例外**——它目标小、意图唯一（点它就是想看来源），所以裸鼠标
> 也能直接点开；一个按下去会翻页而不是运行的演示按钮、或点不开的引文，同样荒谬。

- **滚轮 / 触控板**：滚动翻页（有 30px 阈值 + 420ms 冷却；在 `.scrollable` / `[data-scroll]` 且真的可滚动的元素里滚动不翻页）。
- **触摸滑动**：水平滑动 ≥40px 且比竖直位移更明显时翻页（左滑下一页、右滑上一页）；竖直拖动保留给滚动。
- 三支笔互斥：拿起任一支，另外两支自动放下。

### 2.2.1 图片卡与卡内缩放（只在卡片弹出时生效）

点幻灯片里的图片（**要拿着激光笔 `L`**）→ 弹出**图片卡**（`#deck-imgcard`）；引文佐证卡
（`#deck-cite-pop`，**裸鼠标直接点引文即可**，不需要拿笔）用的是同一套缩放行为：

- **滚轮**：以光标为锚点缩放（×1.12/格，1–8×）
- **`Alt` + 滚轮**：快挡（×1.35/格）——这就是「局部临时放大」的手势
- **拖拽**平移 · **双击** 1×⇄2.5×（落在双击点）· **`0`** 复位 · **`Esc` / 点空白**关闭
- 卡片打开时，方向键 / 空格 / 滚轮**不再翻页**（卡片接管键盘与滚轮），
  关掉卡片后立刻恢复。**没有卡片时滚轮永远是翻页**，幻灯片本身不会被缩放。
- 缩放与平移通过 `imgcard` / `imgzoom` 同步到观众窗口：讲者放大到哪一块，
  投影上就是同一块。

放大镜（`Z`）是另一条路子：它不弹卡、不接管点击语义，只是一枚跟随光标的圆形镜片，
适合「讲着讲着想让大家看清这一小块」；卡片适合「这张图我要讲一会儿」。

### 2.3 演讲者模式（`P`）

一个覆盖全屏的控制台，包含：

- **当前页**——**不是预览，是真身**：那一页保持整视口的布局盒（autofit / 折行 / knobs
  的测量结果与本窗口全屏演示时逐像素一致，与观众窗口走同一套渲染路径，不再是快照），
  只用 `transform: translate() scale()` 缩进控制台的取景框（按视口宽高比等比缩放，
  上下留黑边）。于是 KaTeX / Mermaid / `＋HTML` 里的交互 demo / fragment 状态
  在讲者这边都是**活的**，激光笔、鼠标悬停、点击（cite 弹卡、spotlight 聚焦、
  半屏翻页）也照常可用。页码含 `· 动画 x/N` fragment 进度。
- **下一页**预览；当本页还有 fragment 未走完时，标签变为 `▸ 下一步 · 动画`。
- **讲者备注**（读取该页 `<aside class="notes">` 或编辑器持久化的备注）。
- **计时器**（开始/暂停/继续 + 重置）与**实时时钟**。
- `← 上一页` / `下一页 →` 按钮、`✕ 关闭 (p)`。
- **`🔗 打开观众窗口`**：新开一个 `?audience=1` 窗口——干净的演示视图、不显示控制台。

只有**下一页**与总览网格用 DOM 快照缩放（无 iframe，`file://` 安全）。

指点类手势的坐标一律按**当前页的屏上 rect** 归一化（普通窗口下就是整视口，演讲者
模式下是取景框）：所以在缩小的取景框里指点 / 画笔，观众窗口落在同一处内容上；
半屏翻页的 32% 分界线也跟着取景框走，点控制台自身的按钮与备注区不会翻页。
`html.presenting` 是这套变换的开关，进入编辑模式会自动退出演讲者台
（`__lcDeckExitPresenter()`），编辑器永远拿到 1:1 的像素。

### 2.4 观众窗口同步

演讲者窗口与观众窗口（`?audience=1` 或 `#audience`）通过单条 `BroadcastChannel('lcdeck::' + <deck.id>)`（带 `localStorage` 事件回退）保持同步，协议消息类型：

- `nav`：当前页 index **+ fragment 步数**（逐步动画也同步）。
- `theme`：主题切换。
- `laser` / `lasermove`：指点笔开关（`kind`：`laser` 红点 / `inert` 指月玉色）+ 位置。位置**双通道**：`a = {p, fx, fy}` 是
  **内容锚点**（光标下元素的子节点索引路径 + 元素内部的相对坐标），`x/y` 是当前页
  rect 的相对坐标作兜底。收端优先按锚点在**自己的布局**里反算像素——两窗口宽高比
  不同（讲者 16:10 / 投影 16:9）时，页面是流式布局 + autofit 缩放，同一个 rect 相对
  坐标会落到另一行，锚点则始终落在同一个词上。空白处无元素可锚时退回 `x/y`。
- `spotlight`：点击高亮聚焦的目标（元素路径，`null` = 清除）——讲者点的那一下，
  观众端点亮同一个元素，`has-spotlight` 压暗同步。
- `cite`：引文佐证卡（`spec` = 该 cite 的 `data-cite-src` / `data-cite-img` 值，
  `''` = 关闭）——讲者点开原文佐证，观众看到同一张。
- `pause`：黑屏 / 白屏状态。
- `mag`：放大镜开关 + 倍率 + 位置（位置同样走内容锚点，兜底 rect 相对坐标）。
- `imgcard` / `imgzoom`：图片卡（按元素路径指明是哪张图，`null` = 关闭）与卡内缩放/平移。
- `draw` / `drawlive` / `drawall`：画笔标注（提交后的整页笔迹 / 进行中的实时笔迹 / 清除全部），按 slide key 定位；笔迹坐标同样按当前页 rect 归一化到 0..1000 viewBox。

**为什么不同步鼠标本身**：只有指点笔（`L` / `I`）会在观众端画点，普通鼠标移动不广播。
对不齐的鼠标指针只会让听众分心，而"要指哪"这件事讲者本来就该显式拿起笔 —— 这也正是
把一般内容交互放在激光笔上、而让裸鼠标只翻页的理由（§2.2；可点引文是唯一例外，裸鼠标直接点）。

每个窗口忽略自己发出的消息（`src` 校验 + `applyingRemote` 双保险），不会形成回环。

### 2.5 页内交互演示的同步（LCDemo）

引擎只能同步它知道的状态：页码、fragment 步、主题、指点工具、卡片。一个手写的
页内演示如果把"现在第几步"存在闭包变量里，那个变量对引擎不可见，讲者点了按钮，
投影窗口一动不动 —— 这不是同步逻辑坏了，是**状态不在任何可同步的容器里**。

所以页内演示统一用 `runtime/demo.js` 的 `LCDemo` 组件：状态是一个 JSON 对象，
`render(root, state)` 是纯函数，事件处理器只调 `api.set()`。组件负责重绘 + 广播 +
应用远端状态（不回环），并让**中途打开的窗口追上当前状态**（`demoask` 询问 →
已偏离初值的窗口应答）。它走自己的频道 `lcdeck-demo::<deck.id>`，与上面那条并行。

完整规范（三条铁律、派生量不进 state、装饰性动画的例外、反模式清单）见
**[`DEMO_STATE.md`](DEMO_STATE.md)** —— **做页内动画之前必须读它**。

---

## 3. 编辑模式（按 `E`）

`e` 进入 WYSIWYG 编辑器（deck.js 在编辑时暂停翻页）。文字元素（`h1~h4/p/li/figcaption/.takeaway`）直接 `contenteditable` 就地改。所有改动**自动、防抖持久化**到 `localStorage`，无需手动保存。

### 3.1 顶部工具栏

| 按钮 | 作用 |
|------|------|
| 雕龍 logo | 工具栏最左侧的品牌标识（朱红印章 + 鎏金龍纹 inline SVG + `雕龍 / LONGCARVE` 字标），仅编辑模式可见（`data-editor-chrome=1`，导出与打印时剥离） |
| `👁 透视` | **透视眼**：进入拾取态，悬停高亮组件并显示它的类型，点击弹卡看该组件的**类型 / 锚点 / 代码**（自由块显示作者写的 Markdown/HTML 源码，其余显示去掉编辑脚手架后的 HTML），可复制代码或锚点，`Esc` 退出。见 §3.9 |
| `☝ 批注` | **批注手指**：点组件写一条给 AI 的意见，落盘 + 自动建 board 卡，卡里带该组件的锚点。见 §3.9 |
| `＋Markdown` | 新增一个 Markdown 自由块（内置迷你 md 解析：标题 / 列表 / `**粗**` / `*斜*` / `` `代码` `` / ``` 围栏 / `[链接]()` / `---`），弹出源码编辑面板实时渲染 |
| `＋Image` | 新增图片块（弹窗填 URL / data-URL；也可直接**粘贴图片** → FileReader 转 data-URL 块） |
| `＋HTML` | 新增原始 HTML 块（`innerHTML` 注入，用于 AI 自定义动画 / demo） |
| `＋备注` | 为当前页新增 / 聚焦讲者备注（`<aside class="notes">`，观众不可见） |
| `⌗ 对齐组` `⇤ ⇔ ⇥ ⤒ ⇕ ⤓` | 对齐选中块：选中 1 个=对齐页面，选中 2 个以上=对齐选区包围盒（见 §3.7） |
| `⋯↔` `⋮↕` | 水平 / 垂直等距分布（需选中 3 个以上） |
| `↑层` `↓层` | 置顶 / 置底（写 `model.z`，随导出与导入一起走） |
| `🔒` | 锁定 / 解锁选中块（锁定后不响应拖拽与缩放） |
| `⇧ 提升全部` | 一键全部提升本页（实验，可逐个收回，整批一次撤销）；单个元素提升走悬浮 `⤴` / 右键作者元素「⤴ 提升为自由块」/ 命令面板 / 右侧检查面板「转为自由块」；旧工具栏 `?promoteall=1` 入口保留，见 §3.2 |
| `◀` / `▶` | 上一页 / 下一页（编辑内导航） |
| `▤` | 显示 / 隐藏左侧缩略图栏 |
| 布局下拉 | 设置**当前页**的命名语义布局（见 §5.7） |
| 主题下拉 | 切换主题（Dark-Tech / 雕龍 LongCarve / 清华紫 THU / 清华紫·夜 / 清华·顶边白底 / Minimal，与 `T` 同步） |
| `导出 HTML` | 导出独立的**仅演示** `.html`（烘焙编辑、剥离编辑 chrome，见 §7） |
| `导出 JSON` | 导出编辑补丁 JSON（`store`，见 §8） |
| `导入 JSON` | 导入补丁 JSON（覆盖 `store` 后重载并回到编辑模式） |
| `重置` | 丢弃本 deck 全部编辑（清 `localStorage` 并重载） |
| `✕` | 退出编辑模式（等同 `e`） |

### 3.2 自由块（block）操作

- **拖拽**：指针拖动块到任意位置，持久化 `x/y`。
- **拉伸**：8 个手柄（4 角 + 4 边）；角手柄双轴、边手柄单轴；`nw/n/w` 会同时移动原点；图片块角拖锁定纵横比（按 `Shift` 解锁）。屏幕位移经 stage 缩放换算为幻灯片本地像素。
- **提升（promote）**：把在流内的作者元素“提升”为自由块——原元素变成**不可见但保留占位**的占位符（`.promoted-hidden`，`visibility:hidden`），因此提升瞬间下方内容不会塌陷、autofit 仍按全高测量。提升块以 `type:"html"` 存储，内容在编辑模式下仍可就地改文字。作者元素本身另有 WPS 式直接操控：**单击选中**（`lc-authored-sel` 黄框）、**直接拖动/方向键微调**（写 `store.geo` 的 translate 偏移，不克隆不提升，一次撤销回位）、**双击进入内联改字**（覆盖 `div.thu-t`、`td/th`、`span` 等）；需要自由缩放/图层/对齐时再用提升块（复用自由块的拖动/拉伸/几何输入/HUD 管线）。入口：悬浮 `⤴`、右键作者元素「⤴ 提升为自由块」、命令面板（⌘K）、右侧检查面板「转为自由块」、顶栏 `⇧ 提升全部`。固定尺寸舞台（thu-ppt 复刻型主题）的元素同样可提升。
  - 固定舞台的元素是 `position:absolute` 带内联 `left/top/width/height`，而 `.stage-canvas` 自己还套了一层 `--stage-scale`：提升时坐标/尺寸按该缩放换算进幻灯片本地空间，克隆的 `left/top` 归零、**保留宽高与绝对定位**，并补一个 `scale(--stage-scale)`，所以版式（色带、图片、表格、图表框、字号）与原位一致；裁掉宽高会让 `.thu-fill` 色带塌成 0×0、标题白字消失。
  - 这层缩放是提升当时的快照：**改变视口尺寸**（`--stage-scale` 变化）或换主题后，提升块不会跟着未提升的元素重排——这是自由块 px 坐标模型的既有边界，换尺寸后请逐个检查或用 `⤵` 收回。
- **收回（demote）**：提升块手柄上的 `⤵` 把内容收回流内，恢复原占位元素。
- **全部提升（实验）**：入口已恢复到 Studio：顶栏 `⇧ 提升全部`、命令面板「全部提升本页元素（实验）」、右键作者元素 / 页面空白处「⇧ 全部提升本页（实验）」；旧工具栏 `?promoteall=1` 兼容保留。整批只记一条历史（一次撤销回退）；每块都可 `⤵` 收回。在流式主题上它仍会「把结构搞爆」，原因叠加：
  1. 提升是把克隆节点**重新挂到页级 `.edit-overlay`** 下，凡是依赖祖先链的 CSS（`.cols > .col ul`、`figure img` 的宽度上限……）立刻失配——爆的是**样式作用域**，不是位置；
  2. 块是绝对定位且无碰撞处理，改文字/换测量后会压到下一块（模型现已同时冻结 `w/h`）；
  3. 位置是一次性 px 快照，**换主题**（5 套主题字体度量不同）不会重算；
  4. `promoteAllOnSlide` 只提升最外层元素，于是双栏页整块 `.cols` 变成一个不透明盒子，autofit 的测量基准同时也变了。
  固定尺寸舞台（thu-ppt 复刻型主题）的元素全部是独立绝对定位原语，全部提升后实测版式逐块一致。在流式页上想要自由排版请优先用**命名布局** `layout-*`（§4.7），或用悬浮的 `⤴` 逐个提升并当场检查效果。

### 3.3 块选择 + 剪贴板 + 撤销/重做

**优先级规则（关键）**：当焦点在 `contenteditable` / `textarea` / `input`（即“正在打字”）时，`Cmd/Ctrl + C/X/V/Z/Y` **一律交还浏览器原生文本编辑**，编辑器不拦截。只有在**没有打字**（且对复制/剪切/删除而言，已选中某个自由块）时才触发块级操作：

| 操作 | 键 | 条件 |
|------|----|------|
| 选中对象 | 单击画布上的原生文本框/图片/表格或自由块（双击改字） | 编辑模式；右栏自动切到「检查」并展示对象属性 |
| 追加/跨类型多选 | `Shift` + 单击任意对象（原生与自由块可混选） | 编辑模式；空白处按住拖 ≥5px 为框选（`Shift` 框选为并集） |
| 循环选择 / 全选对象 | `Tab` / `Shift+Tab`；`Cmd/Ctrl + A` | 非打字状态；`Tab` 不跳出画布 |
| 微调位置 | `←↑→↓`（`Shift` 为 10px，屏幕像素） | 非打字、有可移动选中对象（优先于翻页）；立刻 `Ctrl+Z` 一次即可撤回整段连续微调 |
| 复制一份对象 | `Cmd/Ctrl + D` | 有选中对象时复制对象本身（原生对象复制为偏移 +24px 的自由块副本，一次撤销全部撤净）；无选中时才复制整页 |
| 复制 / 剪切 / 粘贴 | `Cmd/Ctrl + C` / `X` / `V` | 非打字、有选中对象/自由块；**支持跨应用与 PPT/WPS 互粘**（见下） |
| 复制整页 / 贴成新页 | `Cmd/Ctrl + C`（**无选中**）→ 粘到 WPS/PPT 或粘回当新页 | 整页多 flavor（960×540pt Office HTML + 纯文本 + 标记）；外部整页/16:9 图片弹出粘贴选择器（见下「整页幻灯片复制粘贴」） |
| 菜单/工具栏粘贴 | 右键「粘贴」或检查面板「粘贴 (⌘V)」 | 异步读系统剪贴板；浏览器限制读权限时请直接按 `Cmd/Ctrl + V` |
| 删除/隐藏 | `Delete` / `Backspace` | 自由块删除；原生图片/无文字形状隐藏（可撤销）；含文字的框与表格不隐藏以保护内容 |
| 格式刷 | 浮动栏/检查面板/右键菜单「格式刷」 | 刷一次自动退出；按住 `Alt` 连续刷；`Esc` 取消 |
| 撤销 | `Cmd/Ctrl + Z` | 原地恢复 DOM 不刷新页面（对 `store` 快照，最多 50 步） |
| 重做 | `Cmd/Ctrl + Shift + Z` 或 `Cmd/Ctrl + Y` | 编辑模式 |
| 分层 Esc | `Esc` | 依次关闭右键菜单 → 取消格式刷 → 退出取色 → 退出改字（保留对象选中）→ 清空选择；**不退出编辑器**（按 `E` 或点「退出编辑」） |

#### 与 PowerPoint / WPS 互相复制粘贴（跨应用剪贴板桥）

浏览器没有 PowerPoint 私有 OLE/DrawingML Shape 二进制流的读写接口，因此互通走系统剪贴板上的开放口味：**富文本 HTML（`text/html` / macOS `public.html`）+ 纯文本 + PNG 图片（`image/png`）+ longcarve 自描述注释 payload（`<!--lcdeck-clip:...-->`）**。

- **longcarve → PPT / WPS / Keynote**：非打字选中对象后按 `Ctrl/Cmd + C` 走**原生 `copy` 事件同步写 `text/html` + `text/plain`**（无需异步剪贴板权限、不弹授权框，稳定落系统剪贴板）。写出的 HTML 已把计算后的字号（`pt`）、颜色、粗体/斜体、对齐内联化，表格带边框和底色，粘进 PPT/WPS 是**可编辑的文字框与表格**，纯文本里不再是代码 JSON。纯单图对象复制只写 `image/png` 位图口味，粘进 PPT 就是干净图片。
- **PPT / WPS / 网页 → longcarve**：非打字直接按 `Ctrl/Cmd + V`（不再劫持外部粘贴！）或右键「粘贴」。解析优先级：
  1. 来自 longcarve 的 marker payload（跨页、跨标签页、跨 deck 粘贴时完整保留自由块模型、样式与相对布局，多对象成组粘贴只记一步撤销）；
  2. 外部富文本 HTML（Office `xmlns` / `<table>` / 富样式标签）：**只要含文字或表格，永远优先于附带的 PNG 预览位图**（修掉旧版把 PPT 文本框粘成一张截图的问题）；自动清洗 Office `mso-*`/`class` 冗余、把 `<p>` 自身内联字号/颜色/粗体下发到文本节点、剥除 `<script>`/事件属性/绝对定位残留；文字段落与 `<table>` 自动拆成独立的文字块与表格块、纵向排开不重叠且可单独拖动，连续粘贴自动避让上一次的文字/表格块（中文纯文本按全角字宽估算框宽避免过度折行），整块粘贴一次 `Ctrl+Z` 全撤净；
  3. 任意非空纯文本（不再要求含 markdown 符号的普通中文句子也能直接粘入，超长按宽度自动分行估算框高）；
  4. 纯图片 Blob（截图、复制图片文件）：按原始宽高比插入，限制在舞台宽 56% / 高 68% 以内并屏幕居中，连续粘贴自动 20px 级联偏移。
- **打字状态（双击改字、`input`/`textarea`）完全放行原生文本粘贴**，外部文字直接进光标处，不会误插浮动块。
- **能力边界（诚实说明）**：PowerPoint 原生 SmartArt、组合矢量形状、动画/切换效果等私有对象模型不能经浏览器剪贴板 100% 无损互转——这类需求请走整页/工程级 **PPTX 导出**（`export_deck.mjs`）。

#### 整页幻灯片复制粘贴（longcarve ⇄ WPS / PowerPoint）

对象级桥之上还有一层**整页剪贴板子系统**：整页可复制出去贴进 WPS/PPT；WPS/PPT（或浏览器里复制的 16:9 整页截图）粘回编辑器时，识别为「整页幻灯片」并弹粘贴选择器，尽量保留文字可编辑。

**复制整页出去**
- 入口：**不选任何对象时按 `Cmd/Ctrl + C`**；右键空白处「复制本页到剪贴板（WPS / PPT）」；命令面板「复制当前页到剪贴板 / 复制当前页为 PNG 图片」；左栏缩略图 `⎘`；`__lcDeckEditor.copySlideToClipboard(i)` / `copySlideAsImage(i)`。
- 多 flavor 写入：`navigator.clipboard.write(ClipboardItem)` 写 `text/html` + `text/plain` + 自定义 MIME `application/x-lcdeck-slide+json`（只在 `ClipboardItem.supports` 存在且允许时附带；写失败自动重试一次**不带**自定义 MIME 的标准口味；异步整条失败再回退隐藏 textarea + `execCommand('copy')`）。Chrome 读回时会丢弃自定义 MIME，没关系——`text/html` 开头带 `<!--lcdeck-slide:<base64>-->` 标记，粘回本编辑器可 100% 还原模型。
- `text/html` 是 **960pt × 540pt 绝对定位的 Office 兼容快照**（`buildOfficeSlideHtml`：标题/段落/表格/图片/色块各一个 `position:absolute` 盒子、字号换算成 pt、字体族去双引号），粘进 WPS/PowerPoint 是可编辑文字框/表格/图片。
- 可选位图：`copySlideAsImage` 用 Canvas 2D 近似重绘整页（1600×900 PNG）写 `image/png`，适合「只要外观」。
- 整页粘贴记为一条历史，`Cmd/Ctrl + Z` 一次撤销。

**粘贴整页进来**（`classifyClipboardParts` 顺序：自家 `lc-slide` → 对象 `lc-objects` → `pptx-file` → `pptx-uri`（仅无 html / 图片 / 有效 payload / slide payload 时）→ 外部 `ext-slide` → `html` → `rtf` → `plain-text` → `image`）
- **自家整页**（marker / 自定义 MIME）：不弹选择器，直接贴成新页（重排块 id，保留 title/layout/knobs/notes 与自由块），文字继续可编辑；toast 带「撤销」。
- **外部整页 HTML**（PowerPoint/WPS/网页版 PPT 的幻灯片复制：960×540pt / 720×405pt 等 16:9 框架 + ≥2 个绝对定位 shape、office 命名空间等，阈值见 `detectExternalSlide`）：弹**粘贴选择器** `#lc-paste-chooser`（Enter=第一项 / Esc 取消 / 数字键选）：① 贴成新页（可编辑）：按归一化几何摆成自由块，文字/表格/颜色字号加粗对齐保留，可用图片内联、不可达图片跳过并 toast；② 贴成新页（整页图片）：外观保真；③ 只贴到当前页：走对象级粘贴；④ 取消。
- **跨主题 / 跨 deck 整页归一化**：整页 payload 新增 `theme`（源 deck 的 `document.documentElement.dataset.theme || ''`）与不依赖源主题 CSS 的 `portable` 便携快照（`srcW:960, srcH:540, originX/Y:0, bg, shapes, notes`；基于复制时的计算样式生成）。便携快照覆盖原生标题/段落/列表（`ul/li`）/表格（`table/tr/td`）/图片/色块填充（含 `thu-fill` 等主题装饰、渐变或 rgba 背景、`clip-path`/`border-radius`），以及 `.edit-overlay` 自由块（图片块、`bgGeom` 背景层、`imgFill`、`rot`/`flipH`/`flipV`、固定 `h`）；元素计算样式内联并相对 `em`/比例化、剥离 class/编辑器 chrome，SVG/KaTeX 保留 raw 结构；样式几何用 `geom:{prst:'css',css}`（`lcGeomCss` 支持）复用既有背景层渲染。字体/行高按**屏幕字号**换算：原生原子 `fsPt = 局部 computed fontSize × atomScale × (960 / canvasScreenW)`（`atomScale` 优先取元素 `screenRect.w / offsetWidth`，内联/旋转回退 `canvas.w / canvas.offsetWidth`），局部 `fsPx` 继续用于 em/相对样式；自由块基准取实际内容容器（单一/首个非图片元素子节点，不用 `.eb-body` 默认 25px/1.5），`fsPt = baseFs × slideLocalScale × kx`，`lineHeight` 取实际容器比例，子元素仍相对 em 序列化；`lcPortableGeomFromEl` 的 `w/h` 用元素**局部盒** `offsetWidth/offsetHeight`，`lcPortableBorderRadiusCss` 按 computed 长语法的 horizontal/vertical 两个 token 解析，避免 border-radius 百分比随主题或缩放漂移。**主题不同时**（`payload.theme !== 当前 dataset.theme` 且有 `portable.shapes`）不再直接插入源主题原始 `.thu-slide/.stage-frame` DOM，而经 `pasteShapeListAsNewSlide` 在目标主题新建可编辑页：流式目标 `padding=0`、`data-lc-page-fit="1"`、`zoom` 为空、16:9 铺满不触发 fit-zoom；thu-ppt 固定舞台目标生成 `.stage-frame/.stage-canvas`、块落在画布内；标题/notes 保留，源 `layout`/`knobs` 仅在目标 deck 确有对应 layout 支持 / `data-knobs` 时套用（fixed-stage 目标不被污染）；toast「已粘贴为新页（第 N 页）· N 个可编辑对象」带撤销，一次 undo 复原页数/状态，`lastClipPaste` 保持 `kind:'lc-slide'` 并附 `portable:true`/`fromTheme`；便携页再复制到别的主题仍保留填充/几何/图片/自由块/notes。**同主题或旧 payload 无 `theme` 字段**时完全走原精确 HTML 插入路径（忽略 `portable`，旧输出/旧 toast/旧 `lastClipPaste` 不变）；同步 `copy` 事件、异步 `copySlideToClipboard`、`text/html` marker、自定义 MIME 与 Office HTML 快照均保持兼容。夹具 `tests/fixtures/clip_cross_theme_fixture.json`（`python3 tests/make_cross_theme_clip_fixture.py` 生成）；探针 `tools/cross_theme_clip_probe.json`（便携快照/流式目标/再复制/legacy/同主题、字体与几何）与 `tools/cross_theme_font_probe.mjs <mtUrl> <exUrl>`（真实 fixed→flow、flow→fixed、归一化再复制三链路的屏幕字号 ±15%、line-height、单行不换行断言）。

- **对象级剪贴板视觉保真（原生 authored 文本/表格，固定舞台 ↔ 流式 / 跨主题 / 同 deck）**：原生对象复制使用 `lcClipOverlayScale(slide, el) = localBoxOf(slide, el).w / el.offsetWidth`（0/NaN 回退 1）把元素局部 CSS px 换算到 1600×900 overlay 空间；固定舞台 `.stage-canvas`（1280）→ overlay（1600）的 1.25× 不再让粘贴文字缩小。原生文本 outer style：`font-size = cs.fontSize × k × 0.75` pt（k=1 保留旧整数 pt，非整数保留 1 位小数，如 midterm `.thu-title` 37.33px ×1.25 → `35pt`）、`line-height` 取 computed 比例（clamp 0.8–3，fallback 1.3）、保留 `text-align`/有效 `white-space`（nowrap/pre-wrap/pre/pre-line/break-spaces）与 `letter-spacing×k`；内联 `cleanInlineCss/cleanInlineCssHtml` 新增可选 `fontScale`（默认 1，Office/PPTX/RTF 等旧调用不变），显式 px/pt 字号同样乘 k。原生 TABLE 走 clip 专用 `nativeTableToClipboardHtml`（`nativeTableToCleanHtml` 与 Office/PPTX 导出保持 byte-for-byte 旧输出）：从 live table/cells 读 computed style，table 用 `border-collapse:collapse;table-layout:fixed;width:100%` + overlay font pt/实际 line-height；col widths 由 live col computed width×k（回退首行 cell localBox）写 overlay px，tr height 由 `localBoxOf(slide,tr).h`（回退 offsetHeight×k）写入；每 cell 保留自己的 font-size pt、line-height 比例、color、font-family、font-weight（th/≥600→700）、background-color（含 opaque `rgb(238, 229, 242)`）、text-align、vertical-align、四向 padding×k、四边 computed border（width×k/style/color，不用统一 #c2c8d0）与 colspan/rowspan；粘贴/undo/toast/`lastClipPaste.kind` 路径不变。夹具/自检：example 与 midterm selftest 各新增 12 条断言（共 241 PASS），`tools/object_fidelity_clip_probe.json`（`CDP_CLIP=1 node tools/cdp_probe.mjs <url> <prefix> tools/object_fidelity_clip_probe.json`，两个 deck 均可跑）。
- **对象级剪贴板富文本与合并单元格（rich inline / merged grid）**：原生 authored 文本与表格单元格的 inner HTML 改走 clipboard-only `nativeRichInlineHtml(rootEl, slide, k)`（沿 live DOM 递归；旧 `cleanInlineCssHtml` / `nativeTableToCleanHtml` / Office·PPTX 路径逐字节不变）：文本节点 escape，保留语义标签与结构（`a/b/strong/i/em/u/s/code/sup/sub/mark/span/br/img/ul/ol/li` 等），剥离 `class/id/data-*/contenteditable/script/style` 与事件属性，隐藏元素跳过；相对父级 `getComputedStyle` 把主题/class 驱动差异内联并按 `lcClipOverlayScale` 的 k 缩放 overlay px：color/font-family/font-weight/font-style/font-size（含显式 inline font-size）、line-height 比例、letter-spacing、text-transform、vertical-align、white-space、opacity、text-decoration-line/style/color/thickness 与 text-underline-offset、background-color（含 rgba）/安全 gradient、四边 border width×k/style/color、border-radius（px×k、百分比保留）、padding 与 margin 四向×k。`<a>` 保留非 `javascript:` 的 href 与 title；`<img>` 保留安全 src（`data:image`/http(s)/blob/相对地址）与 alt，live 盒宽高写入 style（不可见/0 宽回退 computed×k），保留 vertical-align 与圆角；`ul/ol` 作为被选根时保留 `<ul>/<ol>` 容器与嵌套层级，写 computed `list-style-type/list-style-position`、`padding-left×k`、`margin:0` 与 `<ol start>`，`li` 的 margin/padding 按 computed×k，根列表的盒（padding/border/background/radius）留在内层列表避免外包裹双层缩进/边框；非列表外包裹仍为 `<div style="…">` 且保留旧字体 pt/line-height/text-align/white-space/letter-spacing 字段并补 computed `text-decoration-*`/`text-underline-offset`/`text-transform`/`overflow-wrap`/`word-break`/opacity/盒样式。 采集 computed style 期间会同步剥离编辑器选中/行内编辑 chrome 类（`lc-authored-sel`、`lc-inline-editing`，根元素与后代含表格 cell 均覆盖）并在返回前按原 `class` 字符串恢复，避免 `x-studio.css` 的 3px 选中圆角/box-shadow 泄漏到 payload；元素自身 inline/主题声明的真实圆角（如 `border-radius:4px`）保留并按 k 缩放。原生表格 `nativeTableToClipboardHtml` 改为真实网格：`lcClipTableGrid` 按 rowspan/colspan 占位建立占用网格（容忍不规则短行/跨行），`lcClipTableColumnWidths` 优先展开完整 `<colgroup>`（含 `col[span]`，先读 inline width 再回退 computed）并乘 k，否则用单列 cell 的 live overlay 宽平均 + colspan 方程迭代反推未知列，最后归一化到 table 盒宽，输出完整每列 `<col style="width:…px">`；保留每 cell `colspan/rowspan`、逐 tr 实时高度（rowspan 行不重复计高）、独立 font/line-height/color/font-family/weight/bg/text-align/vertical-align/padding×k、四边 per-cell computed border（折叠表格下按浏览器 computed 结果渲染，不统一 #c2c8d0），cell inner 使用同一 rich 序列化，保留合并单元格内 `strong/em/.cite/code/a/img` 等主题样式。边界：SVG/CANVAS/VIDEO/AUDIO/IFRAME/INPUT/BUTTON 等跳过，未知标签降级为 `<span>` 保留子节点；`a` 的 `javascript:` href 被丢弃；表格列宽在没有完整 colgroup 且所有列只被 colspan 覆盖时按剩余宽度均分；折叠表格的 border-width 取 Chrome `getComputedStyle` 值（可能为设备像素取整后的非整数 px）。验证：selftest example/midterm 均 260 PASS（新增 19 条：rich inline/外层 wrapper、列表容器/嵌套/缩进/宽度/paste/undo/ol、合并表格列宽/逐行高/边框/rich cell/paste 几何/undo、`col[span]`、legacy `nativeTableToCleanHtml` + `buildOfficeSlideHtml` 默认样式）；探针 `tools/object_rich_clip_probe.json`（`CDP_CLIP=1 node tools/cdp_probe.mjs <url> <prefix> tools/object_rich_clip_probe.json`，example + midterm 9/9 检查通过）；旧 `object_fidelity_clip_probe.json` / `cross_theme_clip_probe.json` / `clip_probe.json` 回归保持。
- **对象级剪贴板伪元素与视觉特效（pseudo content / shadows / filter / transform）**：同一 clipboard-only rich 路径新增两项保真，旧 `cleanInlineCssHtml` / `nativeTableToCleanHtml` / Office·PPTX 输出逐字节不变。(1) `nativeRichInlineHtml` 递归时在子节点前后合成 `::before`/`::after`：仅处理 computed `position` 为 `static`/`relative`、非 `display:none`/`visibility:hidden|collapse`/`opacity:0`、且 `content` 是纯引号字符串（可相邻拼接、空串/`none`/`normal` 跳过；含 counter/attr/url/非字符串 token 拒绝）的伪元素，输出 escape 后的 `<span style="…">` 文本并走 `lcClipRichStyle` 按 k 缩放字号/margin/opacity/颜色等；绝对/固定定位装饰（如 `.q::before` ❓、h2 下划线、timeline 装饰）明确跳过，不强行重排或改变几何/换行。(2) 特效序列化 `lcClipEffectsCss`：`text-shadow`（非 none 且与父不同或根外层）、`box-shadow`、安全 `filter`（白名单 CSS 函数 `blur/brightness/contrast/drop-shadow/grayscale/hue-rotate/invert/opacity/saturate/sepia` 及参数内 `rgb/rgba/hsl/hsla/calc`；含 `url(`/`expression(`/`javascript:` 或未知函数整条丢弃）、`transform`（computed `matrix()` 保持 a/b/c/d 不变、仅 tx/ty×k；`matrix3d()` 仅 tx/ty/tz×k；通用 `translate*`/`perspective` 的 px×k，`rotate*/skew*/scale*` 原样，未知函数拒绝）与 `transform-origin`（px×k）；颜色、角度、scale 均不缩放。根外层由 `lcClipRootExtras` 承载，后代由 `lcClipRichStyle` 非重复输出（继承同值 text-shadow 不重复），表格 cell 仅在 computed 存在非 none 特效时由 `nativeTableToClipboardHtml` 追加；普通无特效 cell/列表/文本输出与此前一致。保留选中态 chrome 剥离、同 deck paste/单步 undo/toast/`lastClipPaste.kind` 与旧 payload 兼容。验证：selftest example/midterm 均 275 PASS（对象级 +7、便携扩展 +8；累计 275；static/relative string pseudo 合成与缩放、绝对定位伪元素跳过、根/子特效按 k 缩放+颜色/矩阵旋转保持+url() 丢弃、同 deck paste+单步 undo、legacy 表格/cleanInlineCss 输出不变）；新增 `tools/object_extras_clip_probe.json`（`CDP_CLIP=1 node tools/cdp_probe.mjs <url> <prefix> tools/object_extras_clip_probe.json`，example k=1 / midterm k=1.25 均 6/6 checks `ok=true`）。边界：仅纯字符串伪内容（counter/attr 不合成）；伪元素 `display` 未单独输出；未知 filter/transform 函数整条跳过；绝对/固定定位伪装饰不重排。
- **跨主题/跨 deck 便携快照视觉特效与伪元素保真（portable extras）**：仅作用于 `theme` 不同且带 `portable.shapes` 的跨主题整页便携路径；同主题/legacy 精确 HTML 路径、旧 Office/PPTX 输出、对象级 rich 剪贴板路径不改（安全纯 helper 复用 `lcClipSafeFilterCss`/`lcClipPseudoContent`/`lcPortableRelStyle`）。形状根（text/table/fill/img/free-block）在快照新增可选 `fx:{opacity?,textShadow?,boxShadow?,filter?}`：`opacity<0.999` 写数值；`text-shadow`/`box-shadow` 与安全 `filter`（与 `lcClipSafeFilterCss` 同口径白名单，含 `url()`/`expression()`/`javascript:` 或未知函数整条丢弃）的记录长度按 `960×540` 页面 px 换算，粘贴时按目标尺度 `(sr.w/srcW)/sc` 还原为内联 CSS；颜色/角度/scale 不变。**任意 root `transform` 本轮明确不做**（避免与 shape AABB/`rot` 双变换），`fx` 不含 transform 字段。文档内后代（富文本子元素、列表项、free-block 内容元素、table cell）相对父级序列化 `opacity`、`text-shadow`（仅在相对父级 computed 值变化时输出，继承同值不重复）、`box-shadow` 与安全 `filter`，px 长度转成相对该元素 font-size 的 `em`，目标主题/尺度自动还原；table cell 的非 none 特效写入 cell 自身 style；无特效元素输出与原便携 HTML 保持一致。`::before`/`::after` 仅合成纯 quoted string 伪内容（可相邻字符串，HTML 转义为文本、不注入标签；仅 `static`/`relative`，非隐藏且非 `opacity:0`；`absolute`/`fixed`、counter/attr/url/非字符串 token 跳过）；根原子/后代/自由块/table cell 均按 before→子→after 顺序，伪元素样式相对元素内联（颜色、字号、字重、行高、margin/padding/border/radius/背景、opacity 与文字特效，按 em 或页面单位缩放）；**recopy 保真修复**：已物化的伪元素真实 `SPAN` 若 computed padding/margin 非零、有 border/radius 或为 `inline-block/inline-flex/inline-grid`，`lcPortableRelStyle` 也按盒模型输出 `padding/margin/border(-side)/border-radius` 的 em 声明（普通无盒值 span 输出不变）；便携文档序列化 `TABLE` 时始终 pin `font-size:1em`（ratio=1 也不省略），避免目标固定舞台主题 `.slide table{font-size:.82em}` 把 cell 字号与 em 化 text-shadow/box-shadow 整体缩小；table 根伪元素作为 `<table>` 外层同父容器的 `<span>`（避免把 span 合法化进 table；cell 伪元素在 cell 内），根原子 wrapper 与内层 list/table 不重复承载 shadow/透明，free-block 的 `baseEl` 经文档序列化只输出一次；img 形状的根特效在粘贴时用外层 wrapper 承载，再复制时从该 wrapper 读取 fx。跨主题 paste 后页面 computed 样式按目标尺度等价、无 NaN、不泄漏 class/data-eid/portable 字段到可见文本；便携页再次复制（recopy）保持 fx 与伪内容；旧 payload 无 `fx` 字段保持旧输出，legacy/同主题仍忽略 `portable`；单步/多步 undo 恢复页数，`lastClipPaste` 保持 `kind:'lc-slide'` 且跨主题 `portable:true`。验证：example 与 midterm selftest 均 275 PASS（+8 条便携扩展断言：快照字段/尺度、后代/cell/free/伪元素转义与 absolute 跳过、跨主题 paste computed、recopy、旧载荷/legacy/同主题旧输出与 undo）；新增 `tools/portable_extras_clip_probe.json`（`CDP_CLIP=1 node tools/cdp_probe.mjs <url> <prefix> tools/portable_extras_clip_probe.json`，example+midterm 均 5/5 checks `ok=true`，probe 额外校验 recopy 后伪元素 span 的 margin/padding/border 与 cell 字号/阴影屏幕尺度）；新增 `tools/portable_table_recopy_clip_probe.json`（example+midterm 均 7/7 checks：snapshot/paste1/recopy1/paste2/recopy2/paste3/undo，覆盖单表格 kind、root chrome 归一化/参考 table 计算值、cell/fx/pseudo 与单步 undo）；既有 `cross_theme_clip_probe`、`cross_theme_font_probe`、`object_rich/fidelity/extras` 夹具回归通过。边界：root `transform` 不做；`fx.filter`/后代 filter 仅白名单函数，未知/`url()` 整条丢弃；伪内容仅纯字符串且仅 static/relative（counter/attr/url/absolute/fixed 跳过）；伪元素不重放定位偏移，仅内联盒/文字样式；table 根伪元素被放到 table 外层而非真实 table 子节点；跨主题粘贴后的单表格自由块（body → 可选 wrapper DIV → 唯一 TABLE，允许物化 table 根伪元素 SPAN 兄弟、无并列文本/块）再复制保持 `kind:'table'` 形状（位置/尺寸/rot/flip/fixedH/text/fsPt/fontFamily/lineHeight/html；wrapper 根级 opacity/text-shadow/box-shadow/safe filter 记入 shape.fx）；TABLE 根不内联 background/margin/padding/border/border-radius/overflow/box-shadow 主题 chrome（通用 `lcPortableSerializeElement`/`lcPortableRelStyle` 的 TABLE 分支同样剥离；cell 级样式/fx/pseudo/colspan/列宽完整保留），目标主题 table 根计算值与同页同字号参考 plain table 一致，三跳 M↔E 稳定。边界：自由块内表格若与文本/其他块并列或非唯一单表仍走 text 路径，不提升为 table shape；table 根主题 chrome 归一化只覆盖便携表格快照/自由块单表再复制，不改同主题/legacy 精确 HTML、对象级 rich 或 Office/PPTX 路径。
- **16:9 图片（仅位图）**：按尺寸启发式识别。**标准整页尺寸**（960×540、1280×720、1366×768、1600×900、1920×1080、2048×1152、2560×1440、3840×2160）→ 选择器默认「贴成新页（整页图片）」，仍给「只贴到当前页（图片对象）」；**非标准 16:9**（如 WPS 画布内全选的 1768×1004 选区截图）→ 标题「检测到 16:9 图片（可能是整页截图）」，默认「只贴到当前页（图片对象）」，避免复制普通网页图片被劫持成新页。
- **实机现实（重要）**：macOS 版 WPS 教育版复制的剪贴板**只有图片口味**（TIFF/PNG/JPEG 等，无 text/html、RTF、文件 URL）；缩略图 ⌘C = 960×540 PNG，画布内 ⌘A ⌘C = 约 1768×1004 的选区渲染。所以 WPS → longcarve 实际走 `image/png` + 尺寸启发式；HTML 嗅探主要对浏览器间复制 / Windows Office 有效。真实样本归档在 `longcarve-editor-ux/fixtures/wps-real/`。
- **固定舞台与流式主题**：新页由 `createPastedSlideSkeleton` 生成；thu-ppt 固定舞台复制现有 `.stage-frame` 的内联 `--stage-scale/--stage-w/...`；流式主题（example）新页会清掉 padding 并保证整页图片铺满 16:9 而不触发 fit-zoom；归一化整页导入（按 `srcW×srcH` 排版的 PPTX/外部整页、贴成整页图片）在 slide 节点写 `data-lc-page-fit="1"`，`contentNeed` 对其返回 0，flow 主题下保持 `zoom` 为空（fit=1）、块中心归一化不缩放，旋转/裁剪溢出页边按页边界裁切（等同 PowerPoint）；`contentNeed` 只统计 `.edit-block` 外层盒（跳过块内被 `overflow:hidden` 裁剪或旋转的子元素）；落位后检测块屏幕矩形与画布矩形不一致会自动再校正一次。
- **PPTX 文件**（剪贴板里的 `.pptx` 文件，或 `doPasteParts({pptxFile})` / `pasteClipboard()` 读到 `application/vnd.openxmlformats-officedocument.presentationml.presentation` 等 pptx 文件口味）：弹选择器并**纯浏览器解析**（不引第三方库）：
  - ZIP：手读 EOCD / 中央目录 / 本地头，method 0 直取、method 8 用 `DecompressionStream('deflate-raw')`；条目名按 UTF-8 解码；找不到条目/损坏抛可诊断错误。
  - PPTX：`ppt/presentation.xml` 的 `p:sldSz`（EMU÷12700=pt）与 `p:sldIdLst` 顺序经 `presentation.xml.rels` 映射到 `ppt/slides/slideN.xml`（按演示顺序，不按文件名排序）；每页读 `slideN.xml.rels` 把 `p:pic` 的 `r:embed` 解析成 `ppt/media/*` 的 data URL（png/jpeg/gif/svg/webp）；`p:bg` 作页背景；`p:sp` 读 `a:xfrm` 坐标、`txBody` 段落/字号(sz/100pt)/粗斜体/srgbClr/latin/换行、纯填充矩形当 fill 块；`p:graphicFrame` 内 `a:tbl` 生成带列宽/单元格底色/边框/对齐的干净 HTML 表格；`p:grpSp` 按 `a:xfrm`（off/ext/chOff/chExt/rot/flipH/flipV）展平：`fx=gxf.flipH?-1:1, fy=gxf.flipV?-1:1`，子坐标 `q = C + R(gxf.rot) · F · (S·p + Tg − C)`（`S=diag(sx,sy)=diag(w/chW,h/chH)`、`Tg=(x−chX·sx, y−chY·sy)`、`C=(x+w/2,y+h/2)`、`F=diag(fx,fy)`：先缩放/平移、再绕组中心翻转、再绕组中心顺时针旋转 `rot`；组矩阵 `G=Rg·F·S`：`sx'=fx·sx, sy'=fy·sy, tx=x−chX·sx, ty=y−chY·sy, ga=co·sx', gb=si·sx', gc=−si·sy', gd=co·sy'`，`ge=cx+co·fx·(tx−cx)−si·fy·(ty−cy)`，`gf=cy+si·fx·(tx−cx)+co·fy·(ty−cy)`；嵌套 `p:grpSp` 递归复合 `M=A∘G`，内组 off/ext 在外组子坐标空间）；朝向分解 `O_new=O_tf·R(grot)·D(gflip)`：`sign=(tf.flipH XOR tf.flipV)?−1:1`、`rot_new=lcNormRotDeg(tf.rot+sign·gxf.rot)`、`flipH_new=tf.flipH XOR gxf.flipH`、`flipV_new=tf.flipV XOR gxf.flipV`；`lcPptxPlaceXfrm` 有效 `rot=lcNormRotDeg(tf.rot+signTf·xf.rot)`、净翻转 `tf.flipH XOR xf.flipH` / `tf.flipV XOR xf.flipV`（仅 true 写 `flipH/flipV`）、宽高仍按正轴因子 `w=xf.w·kx, h=xf.h·ky`、`x,y`=映射中心−半宽高（round2）；组翻转传播到 text/fill/img(tile+stretch)/table 所有子形状；仅当祖先链无旋转无翻转（`tf.pure`）且组 `rot=0`、`flipH/flipV` 均 false 时走旧平移/缩放公式（逐字节一致）；组 `a:xfrm` 无效（w/h/chW/chH 非正或缺 chOff/chExt）照旧整组跳过；`p:cxnSp` 与图表/SmartArt 计入 skipped；空形状/全透明占位不产生空块。`p:pic` 图片几何/效果：`a:xfrm` 的 `flipH`/`flipV` → `shape.flipH/flipV`（仅 true 时出现）；`p:blipFill/a:srcRect` 的 `l/t/r/b`（1/1000 % → 分数，负值按 0；`l+r>=0.98` 或 `t+b>=0.98` 视为非法忽略、不丢图）→ `shape.crop={l,t,r,b}`（仅任一非 0 时出现）；`a:blip/a:alphaModFix@amt`（1/1000 %，100000=不透明）→ `shape.opacity=clamp(amt/100000,0,1)`（仅 <0.999 时出现）。粘贴渲染：无任何变换时保持原单 `<img width:100%;height:100%;object-fit:contain>` markup 不变；有 crop/flip/opacity 时外包 `position:relative;width:100%;height:100%;overflow:hidden` div，crop 让内层 `<img>` 按可见源区 `vw=1-l-r`、`vh=1-t-b` 拉伸填满（`position:absolute;width:(100/vw)%;height:(100/vh)%;left:-(l/vw*100)%;top:-(t/vh*100)%`，3 位小数，`object-fit:fill`），flipH/flipV 不写进内层 wrapper/img（内层内容永不 scale；`a:tile@flip` 的 pattern 内部镜像仍留在 SVG pattern），改写入 free block model 的可选 `flipH/flipV` 布尔，由外层 `.edit-block` 的 `transform:translate(...) [rotate(rot)] [scaleX(-1)] [scaleY(-1)]` 统一施加（单一来源，`rotate`→`scaleX`→`scaleY`，CSS 右到左应用即 `R(rot)·D(flips)`），裁剪后的可见框同样随外层翻转；opacity 写在 `<img>` 上，外层仍是固定 w/h 的 `fixedH` 块。共用 `blipFill` 解析（`lcPptxBlipFillParse`）：`p:pic` 与 `p:sp` 的 `a:blipFill` 均支持 `a:stretch`，且 `a:stretch` 优先（同有 `a:stretch` 与 `a:tile` 时走 stretch、不输出 tile）；仅 tile-only（无 `a:stretch`）时读 `a:tile` 平铺：`sx/sy`（ST_Percentage，带 `%` → parseFloat/100，否则 /100000；非有限或 ≤0 → 1；clamp 0.01..100，4 位小数）、`tx/ty`（EMU÷12700 → pt，允许负值，2 位小数）、`algn` 白名单 `tl/t/tr/l/ctr/r/bl/b/br`（缺省/未知 → `tl`）、`flip` 白名单 `none/x/y/xy`（缺省/未知 → `none`）；`new Image()` 解码图片 dataURL 取自然像素 `nw/nh`（PNG/JPEG/GIF/WebP；解码失败或 0 尺寸 → `{unsupported:true}`，`p:pic` 计 skipped、`p:sp` 回退旧路径），平铺单元按 96dpi 口径 `w=round2(nw*(1-l-r)*0.75*sx)`、`h=round2(nh*(1-t-b)*0.75*sy)`（无 crop 时 cropW/H=1；w/h ≤0 → `unsupported`），成功时 shape 带 `tile:{sx,sy,tx,ty,algn,w,h,nw,nh}`（`flip!=='none'` 时另带 `flip`）；`p:pic` 与无文字 `p:sp` 带 `tile` 的输出 `kind:'img'`（带 src、可选 crop/flipH/flipV/opacity/geom 与 tile；`p:sp` 的 blipFill（含 tile）仍优先于 solidFill）；**`p:sp` 图片填充 + 文字叠加**：有非空 `txBody` 且 `a:blipFill`（stretch 或 tile-only）有效时仍输出 `kind:'text'`，保留 text/x/y/w/h/fsPt/color/bold/italic/align/font/html/rot/flipH/flipV/isTitle 等字段并新增可选 `imgFill:{src,crop?,opacity?,tile?,geom?}`（`src` 内嵌 data URL；`crop` 仅有效裁剪；`opacity` 仅 <0.999；`tile` 仅 tile-only 路径；`geom` 仅非 rect 预设；形状自身 rot/flipH/flipV 留在 text 顶层、`a:tile@flip` 仅在 `imgFill.tile.flip`；有效 blipFill 优先于 solidFill/gradFill 且 text 不带 `bg`；blipFill 缺失 rel/外链/不可解码时完全回退现有 `solidFill > gradFill > 无 bg` 文本背景逻辑）。粘贴渲染：文本 shape 带 `imgFill` 落为可编辑 html 块，模型保留 `imgFill`（并为 tile/geom 同源比例附带 `imgFillW/imgFillH` 源 pt 盒），`renderBlock` 在 `.edit-block` 下、`.eb-body` 之前创建直接子层 `div.eb-fillbg`（`position:absolute;inset:0;overflow:hidden;pointer-events:none;`），内部复用 `kind:'img'` 图片填充 markup（plain `<img>` / crop 百分比 / opacity / geom `lcGeomCss` / tile `svg.lc-tile` + `<pattern>` 唯一 id，viewBox/origin/cell 与同源 img 块一致），文字 body 设 `position:relative;z-index:1` 位于其上；背景层不在 `.eb-body`、不进入可编辑文本/`model.content`/`innerText`，块固定 h；重渲染幂等（同 `imgFill` 复用现有层/pattern id，去掉 `imgFill` 移除层并清 body 层级样式）；无 `imgFill` 块不出现 `.eb-fillbg` 且旧 DOM/样式逐字节不变。翻转块编辑 counter 仅作用于 `.eb-body`，背景层继续随外层 rot/flip。`buildOfficeSlideHtml` 对带 `imgFill` 的自由块在同一绝对盒（含 rot/flip transform/源布局）内输出背景层 + 文字层（不重复盒/文字）；对象复制 `collectSelectionClipboardPayload` 的 model 保留 `imgFill`，外部 HTML 自包含背景 data URL + 文字，`plain` 仍只含文字；无 `imgFill` 块输出不变。tile img 粘贴渲染：不走 `<img>`，外层 wrapper `position:relative;width:100%;height:100%;overflow:hidden;display:block;` + `lcGeomCss` 的 border-radius/clip-path（不含 flipH/flipV scale；翻转由 `.edit-block` 外层统一施加），`fixedH`；内部 `<svg class="lc-tile" width="100%" height="100%" viewBox="0 0 <p.w> <p.h>" preserveAspectRatio="none">`（opacity<0.999 时写 `opacity:<toFixed(3)>` 到 svg style），`<defs><pattern id="lctpN" patternUnits="userSpaceOnUse" width="<cellW>" height="<cellH>" x="<originX>" y="<originY>">`（模块级递增计数器保证 id 唯一）+ `<rect width="100%" height="100%" fill="url(#lctpN)"/>`；对齐 `ax: l/tl/bl=0, ctr=0.5, r/tr/br=1`，`ay: t/tl/tr=0, ctr=0.5, b/bl/br=1`，`originX=ax*(p.w-tile.w)+tile.tx`、`originY=ay*(p.h-tile.h)+tile.ty`（3 位小数）；pattern cell：flip none → `w×h` 1 个 `<image href=src width=tile.w height=tile.h preserveAspectRatio=none>`，flip x → `2w×h` 2 个（[w,2w] 用 `<g transform="translate(2w 0) scale(-1,1)">` 镜像），flip y → `w×2h` 2 个（`translate(0 2h) scale(1,-1)`），flip xy → `2w×2h` 4 个（正常/水平镜像/垂直镜像/双镜像 `translate(2w 2h) scale(-1,-1)`）；有 crop 时每个 tile 用嵌套 `<svg x y width=tile.w height=tile.h viewBox="l*nw t*nh (1-l-r)*nw (1-t-b)*nh" preserveAspectRatio="none"><image href=src x=0 y=0 width=nw height=nh/></svg>` 裁出源区，无 crop 直接 image；`tile` 异常（w/h 非正）回退普通 `<img>` 旧路径，无 tile 的旧 `<img>` markup 一字不变。预设几何 `lcPptxGeomParse(spPr)`：`prst="ellipse"` → `geom:{prst:'ellipse'}`；`roundRect` 读 `a:avLst/a:gd[@name="adj"]/@fmla` 的 `val N`（缺省 16667，clamp 0..50000，`frac=round(N/100000*10000)/10000`，仅 frac>0 写 `{prst:'roundRect',adj}`）；`rect`/其它/缺省不写 geom；`p:pic` 与 `p:sp` 图片填充/fill 均可带 geom。常见预设几何（`triangle`/`rtTriangle`/`diamond`/`parallelogram`/`trapezoid`/`pentagon`/`hexagon`/`octagon`/`chevron`/`homePlate`/`rightArrow`/`leftArrow`/`upArrow`/`downArrow`/`plus`/`star5`）→ `geom:{prst:'<name>'}`，`flowChartDecision` 映射 `diamond`、`flowChartTerminator` 映射 `roundRect adj=0.5`（stadium）；渲染由 `lcGeomCss` 输出固定顶点集的 `clip-path:polygon(<x% y%>, …)`（同时作用于 img wrapper 与 fill div，列宽/高不参与计算；`rect`/未知预设仍为 null）；渐变 `lcPptxGradFillParse(gradFill, theme)`：`a:gsLst/a:gs` 的 `pos`（0..100000 clamp）收集 `srgbClr`/`schemeClr`/`sysClr`/`prstClr` 颜色（`a:alpha` 1/1000%：缺省/非法/NaN 视为 100000，夹到 0..100000；<5000 跳过；=100000 输出 `#RRGGBB`；5000..99999 输出 `rgba(R, G, B, A)`，R/G/B 整数、逗号后空格，A=`Math.round(alpha*1000)/1000` 去尾零，如 `rgba(255, 0, 0, 0.5)`，99999 四舍五入为 `1`）后按 pos 升序排序；纯色填充 `solidFill` 的 `a:alpha` 与渐变色标共用同一规则（`srgbClr`/`schemeClr`/`sysClr`/`prstClr` 全部生效；覆盖 `p:sp` 无文字 fill 块、文字 shape 背景、blipFill 无效/不支持回退 solidFill 与 solidFill 优先于 gradFill、`p:bg/p:bgPr/a:solidFill`、`p:bg/p:bgRef`、表格 `tcPr/a:solidFill` 底色、`lnB/a:solidFill` 边框、文字 run 颜色；无 alpha 或 alpha=100000 与旧 markup 逐字节一致；<5000 无文字 shape 不产生块、文字 shape 保留文本但无背景、表格底色省略/边框按旧默认回退；页面背景、fill 块、文字底、表格单元格、对象复制 payload/外部 HTML、粘贴/重贴/undo、重渲染幂等均保持 rgba；Office HTML 的 free block 保留 rgba 背景/字色，并仅对 0<alpha<1 的 `border-bottom`/`border-bottom-color: … rgba(...)` 放行，无 alpha 旧输出逐字节不变。`a:lin@ang`（1/60000 度）优先于 `a:path` → CSS `deg=(ang/60000+90) mod 360`（缺 `a:lin` 且无 `a:path` 默认 90deg）；`a:path path="circle"` → `radial-gradient(circle at <cx>% <cy>%, <全部色标>)`，`path="rect"` → `radial-gradient(ellipse farthest-side at <cx>% <cy>%, <全部色标>)`（矩形按 CSS 椭圆近似），`path="shape"`/缺 path/未知 path → 保留全部色标的 `linear-gradient(90deg, …)`；中心读 `a:path/a:fillToRect`（`l/t/r/b`，数值 0..100000 或 `"N%"`，缺失=0，空串/非法/超界则整块回退 50% 50%）按 `cx=(l+1-r)/2`、`cy=(t+1-b)/2` 计算并保留 2 位小数；≥2 个有效色标输出对应 gradient（pos/1000 → %，最多 2 位小数，保留全部色标），仅 1 个有效色标回退纯色（半透明为同一 `rgba(...)`），0 个返回空。Office HTML 的 free block 保留安全纯 CSS `background`（`#hex`/`rgb()`/`rgba()`/`linear-gradient()`/`radial-gradient()`，拒绝 `url(`/引号/反斜杠等）与 `allowBackground` 下的 alpha 边框（仅 0<alpha<1 的 `border-bottom`/`border-bottom-color:…rgba(...)`，无 alpha 旧输出不变），`buildOfficeSlideHtml` 960×540pt 包装层取 canvas computed `backgroundColor`（含纯色半透明 `rgba(...)`）并在 computed `backgroundImage` 为渐变时附加 `background-image:…`（无渐变/纯色旧 markup 逐字节不变）。夹具 `tests/fixtures/clip_solid_alpha_fixture.pptx`（`python3 tests/make_pptx_solid_alpha_fixture.py` 生成：srgb/scheme/sys/prst solidFill alpha、100000/无 alpha/非法/缺失 val/越界 clamp/4999 跳过/99999·12345 舍入、坏 blipFill 回退、solidFill 胜 gradFill、文字底/字色、表格底色/lnB 边框/字色、opaque 对照、bgPr 与 bgRef 页背景）；探针 `tools/pptx_solid_alpha_probe.json`。应用：`p:bg/p:bgPr/a:gradFill` 整页背景输出渐变 CSS（fixed-stage 写 `.stage-canvas`，流式主题写页节点，`hasBg` 正则已匹配 `gradient`）；`p:sp` 无文字且无 solidFill/blipFill 时 gradFill → `kind:'fill'`（`bg:linear-gradient(...)` 或单色回退，可与 geom 叠加）；`p:sp` 有文字且只有 gradFill 时把渐变写入 text 的 `bg`（solidFill 优先级不变）；`p:sp` 无文字无 solidFill 但有 blipFill 仍优先图片。几何渲染：img 带 geom 时 wrapper 追加 `border-radius`（ellipse `50%`；roundRect 按源 `p.w/p.h` 与 adj：`rad=adj*min(w,h)` → `border-radius:${(rad/w*100).toFixed(3)}% / ${(rad/h*100).toFixed(3)}%`），crop/flip/opacity 规则不变；fill 带 geom 时替换原 `border-radius:2px`（ellipse `50%` / roundRect 同百分比），无 geom 保持原 markup 一字不变。夹具 `tests/fixtures/clip_grad_geom_fixture.pptx`（`python3 tests/make_pptx_grad_geom_fixture.py` 生成：16 个 clip-path 预设 fill、flowChartDecision/Terminator、hexagon pic、gradFill（倒序色标+schemeClr+90°/270°/0° 角度、单色标回退、透明色标跳过、径向 circle 保留全部色标）、渐变底文本/纯色文本/无底文本、solidFill 优先对照、rect 对照、solidFill ellipse、roundRect pic、渐变+roundRect/triangle、全透明渐变空形状，4 象限 PNG + theme accent1）；探针 `tools/pptx_grad_geom_probe.json`。夹具 `tests/fixtures/clip_fill_fixture.pptx`（`python3 tests/make_pptx_fill_fixture.py` 生成：roundRect/ellipse pic、sp blipFill+crop/flip/alpha+roundRect、solidFill ellipse/rect/roundRect clamp、roundRect adj=0 pic、tile-only pic → tile img、tile+srcRect crop+alpha+roundRect 组合、文本，4 象限 PNG）；探针 `tools/pptx_fill_probe.json`。夹具 `tests/fixtures/clip_tile_fixture.pptx`（`python3 tests/make_pptx_tile_fixture.py` 生成：sx/sy 缩放、tx/ty 偏移（含负值）、algn tl/ctr/br/t/bl、flip none/x/y/xy、p:pic tile、p:sp 无文字 tile、p:sp 有文字 + tile → text 带 imgFill.tile、tile+stretch 走 stretch 对照、tile+srcRect crop+alpha+roundRect 组合、非等比 sx/sy、越界缩放 clamp、非法属性默认值、tile 胜过 solidFill、文本对照，4 象限 160×90 PNG）；探针 `tools/pptx_tile_probe.json`。`a:xfrm@rot` 形状旋转保真（整页粘贴链路）：`lcPptxXfrmParse` 解析 `a:xfrm@rot`（1/60000° 顺时针）→ `lcNormRotDeg` 归一化到 `[0,360)`、round2；非法/缺省/0/整圈 → `rot:0`（不上 payload）。`p:sp`（text / img 含 tile / fill）、`p:pic`、`p:graphicFrame`（table）payload 仅在非零时写 `rot:<deg>`，未旋转 payload 与旧 markup 不变；`grpSp` 组旋转/翻转传播：`lcPptxGroupTransform`/`lcPptxPlaceXfrm` 按上方组变换几何 `q=C+R·F·(S·p+Tg−C)` 与朝向公式 `O_new=O_tf·R(grot)·D(gflip)`（净 `rot` 归一化、`flipH/flipV` XOR）展平，`rot=0` 且祖先链无旋转无翻转才走旧平移/缩放快路径；祖先组非等比缩放且子形状自身带旋转时按轴因子缩放宽高 + 角度相加近似（不实现剪切）。`pasteShapeListAsNewSlide` 把 `rot`（可选，度，顺时针）与 `flipH/flipV`（可选布尔，仅 true 写入；所有 kind 含 text/fill/img/table）写进 free block model；统一块变换 `lcBlockTransform(model)` = `translate(xpx, ypx)` + 可选 `rotate(<rot>deg)` + 可选 `scaleX(-1)` + 可选 `scaleY(-1)`（顺序 rotate→scaleX→scaleY，CSS 右到左即 `R(rot)·D(flips)`；无 rot 无 flip 时保持旧 `translate(xpx, ypx)` 一字不差；有 rot 或 flip 时写 inline `transform-origin:50% 50%`）；`lcBlockTransformSuffix`/`lcApplyBlockTransform` 同步，`renderBlock`/`attachDrag`/`attachResize`/`paintArranged`/`applyMoveBaseScreen`/`placeModelAtScreen`/`setBlockGeom`/粘贴图片等所有写 `.edit-block` transform 的站点都保留 flip；拖拽（translate 最外层）1:1、旋转块禁磁吸；`collectSelectionClipboardPayload` 深拷贝 model 自动保留 flip（对象复制粘贴/duplicate/undo-redo/重载/Office HTML 单一来源）。`.eb-handle` 反向补偿 `D·R(−rot)`：`transform:scaleX(fx) scaleY(fy) rotate(-<rot>deg)`（按需省略；无 flip 保持旧 `rotate(-<rot>deg)` 字符串，无 rot 无 flip 清空），`.eb-rs` 对称无需反向。缩放：非旋转 flip 块按视觉边交换（flipH 交换 E/W、flipV 交换 N/S，拖视觉边增缩、对边固定，磁吸映射到实际移动的盒边）；旋转/翻转块把指针 delta 投影到局部轴后按 `fx·hx·du` / `fy·hy·dv` 改宽高，用翻转后的局部对边/对角世界锚点（`aw=c0+R(rot)·D(f)·a0`）不动反算新中心（非旋转 flip 仍磁吸，旋转块禁磁吸）。`placeModelAtScreen` 宽度校准用未旋转布局宽（`offsetWidth*slideLocalScale`），中心定位仍按 AABB 中心、`byTopLeft` 按 AABB 左上角。`buildOfficeSlideHtml` 的 free block 有 rot 或 flip 时按未旋转布局尺寸（`offsetWidth*slideLocalScale`）+ AABB 中心（flip 不改 AABB）输出绝对盒，写 `transform:rotate(<deg>deg) scaleX(-1) scaleY(-1);transform-origin:50% 50%;`（按需省略缺失函数），字号换算用 `slideLocalScale`；无 rot 无 flip 输出旧 markup 一字不变。边界：祖先组非等比缩放+子形状自身旋转的剪切按轴因子缩放宽高+角度相加近似；组内文字字号不随组缩放；旋转块磁吸/对齐分布按 AABB 边界。夹具 `tests/fixtures/clip_rot_fixture.pptx`（`python3 tests/make_pptx_rot_fixture.py` 生成：p:pic 30° / -90°→270° / 450°→90° / rot=0 / rot=abc、text 45°、solidFill 90°、blipFill img 120.5°、tile+rot 60°、graphicFrame table 60°、text 对照、grpSp 30° 全页组下子 pic 继承 rot=30 并绕组中心重算位置，4 象限 160×90 PNG）；探针 `tools/pptx_rot_probe.json`。夹具 `tests/fixtures/clip_grp_fixture.pptx`（`python3 tests/make_pptx_grp_fixture.py` 生成：90° 组 text/fill/img、0.5× 缩放+270° 组 fill/tile、嵌套两级组 30°+60° 与子自带 45°、非等比轴缩放+子自带旋转、rot=0 无翻转组 text/table 对照（旧公式逐字节）、组 flipH 传播 text/fill/img/table、flipH+子 rot30→330、flipH+flipV→rot 保持+双 flip、flipH+rot90 顺序、嵌套双 flipH+rot30→rot330 无 flip、flip+非等比缩放、图片自身 flip XOR 组 flip、非法 chExt 跳过、组外对照，4 象限 160×90 PNG）；探针 `tools/pptx_grp_probe.json`。夹具 `tests/fixtures/clip_geom_fixture.pptx`（`python3 tests/make_pptx_geom_fixture.py` 生成：裁剪+翻转+透明+普通+非法裁剪+文本，4 象限 PNG）；探针 `tools/pptx_geom_probe.json`。
  - **自定义几何（`a:custGeom`）**：`lcPptxGeomParse(spPr)` 若 `spPr` 含 `a:custGeom` 子节点则走 `lcPptxCustGeomParse`：成功返回 `{prst:'custom',pts:[[xPct,yPct],…]}`，失败返回 null（粘贴按矩形 `border-radius:2px`，**不回退** `prstGeom`）；无 `custGeom` 时旧 `prstGeom` 逻辑与输出不变。取 `a:custGeom/a:pathLst`：忽略空 `a:path`，要求恰有一个非空 `a:path`；`a:path@w/@h` 必须为正有限数字，否则 null；`a:gdLst` 公式/guide 引用不解析（坐标必须为数字字面量，非数字/`#…` → null）。按顺序解析 path 子命令：`a:moveTo`(1 pt) 起始且仅一次（已开始子路径再 moveTo → null）、`a:lnTo`(1 pt) 追加、`a:cubicBezTo`(3 pts) 从当前点按 t=i/8 (i=1..8) 采 8 点追加、`a:quadBezTo`(2 pts) 按 t=i/6 (i=1..6) 采 6 点追加、`a:arcTo`(wR/hR/stAng/swAng 均为数字；wR/hR>0 且有当前点；角度单位 1/60000°；圆心=当前点−(wR·cos(stAng), hR·sin(stAng))；swDeg=swAng/60000；n=max(2,min(36,ceil(|swDeg|/15)))；按 stAngRad+swRad·i/n (i=1..n) 追加椭圆弧采样)、`a:close` 结束子路径（之后同 path 再出现非空绘制/moveTo → null，重复 close 容错）；其它非空命令、pt 数不对、lnTo 前未 moveTo → null。归一化 `xPct=round2(x/pathW*100)`、`yPct=round2(y/pathH*100)`（按 path@w/h，不按形状 ext）；去重相邻相同点，末点等于首点则去掉末点；少于 3 点或 >400 点 → null。`lcGeomCss` 对 custom（≥3 个有限数字点）输出 `clip-path:polygon(<x>% <y>%, …);`（JS String 数字、无多余尾零；负数/超 100% 原样保留），异常 pts 返回空串；既有 ellipse/roundRect/16 预设/rect 输出逐字节不变。custom 自动作用于 `kind:'fill'` div、`kind:'img'` wrapper、`p:pic`、`p:sp` 文字+blipFill 的 `imgFill.geom`/`.eb-fillbg`（组变换/rot/flip/xfrm 逻辑不变，custGeom 不参与坐标变换）；对象复制/粘贴、整页重贴、重渲染幂等与单步 undo 均保留 custom geom；Office HTML 沿用既有 free-block clean CSS（不新增 clip-path 放行），不产生 NaN/不破坏导出。夹具 `tests/fixtures/clip_cust_geom_fixture.pptx`（`python3 tests/make_pptx_cust_geom_fixture.py` 生成：2 页；直线多边形 / cubic blob / quad / arcTo 半圆 / `p:pic` / 文字+blipFill / rot30 / 组内 custom child / custom 胜 prstGeom / 空 path 忽略，以及多子路径、多 moveTo、guide 引用、缺 path w/h 回退对照与 roundRect/ellipse/triangle/rect 回归）；探针 `tools/pptx_cust_geom_probe.json`。边界：`a:gdLst` 公式/guide 引用不解析（回退矩形）；多子路径/多 path 不拼合；`a:avLst` 自定义参数（roundRect adj 除外）仍未做。
  - **文字形状背景几何（`p:sp` solidFill/gradFill + geom）**：`p:sp` 有文字且无有效 `blipFill` 时，`textBg = solidFill > gradFill` 沿用既有优先级/半透明/渐变规则；若 `lcPptxGeomParse` 得到非 rect geom（ellipse / roundRect 含 adj / 16 预设 / custom），文本 shape payload 额外带 `bg`（背景 CSS 值）、`bgGeom`（同 `lcPptxGeomParse` 结果）、`bgGeomW/bgGeomH`（源形状 pt 盒，供 roundRect 百分比）；无 geom、rect、非法 custom、缺少 geom 或 no-fill 更不带这些字段，沿用旧 content 内联 `background:…`，旧 DOM/旧输出逐字节不变。粘贴映射把 `bg/bgGeom/bgGeomW/bgGeomH` 深拷贝进 free block model 并置固定 h，`content` 只保留文字 div（无 `background:` / `clip-path`）；`renderBlock` 在 `.edit-block` 下、`.eb-body` 之前创建直接子层 `div.eb-bgshape`（`position:absolute;inset:0;pointer-events:none;`），内部 `<div style="width:100%;height:100%;background:<bg>;<lcGeomCss>">`，`clip-path`/`border-radius` 只作用于背景层；`.eb-body` 设 `position:relative;z-index:1` 且无 clip-path，文字保持可编辑、不被裁剪；背景层不进入 `model.content`/`.eb-body`/`innerText`。`imgFill` 优先（旧 `.eb-fillbg` 输出不变）；无 `bgGeom` 无 `imgFill` 的旧文本块不出现 `.eb-bgshape`/`.eb-fillbg` 且 body 无 position/z-index 内联样式；异常/缺失 geom 或非法背景回退矩形层/空层。旋转/翻转由外层 `.edit-block` transform 同时作用于背景层与文字，组变换坐标沿用解析/paste 结果。对象复制 payload/外部 HTML/`plain`、整页复制→贴为新页、整页 payload/strings、重渲染幂等、inline 编辑与单步 undo/redo 均保留 `bg/bgGeom/bgGeomW/bgGeomH`；Office HTML 的 free block 在同一绝对盒内输出背景层（裁剪）+ 未裁剪文字层，不产生 NaN，旧无 geom 块输出不变。夹具 `tests/fixtures/clip_text_bg_geom_fixture.pptx`（`python3 tests/make_pptx_text_bg_geom_fixture.py` 生成：17 个 `p:sp` 文本形状，覆盖 ellipse/roundRect adj/triangle/custom diamond/quad + solidFill/gradFill 半透明、rect/no-fill/非法 custom/缺失 geom 对照、rot30、flipH、组缩放 0.5、blipFill 优先/坏 blip 回退）；探针 `tools/pptx_text_bg_geom_probe.json`。边界：仅覆盖 `p:sp` 有文字且 solidFill/gradFill 的背景几何（图片填充继续走 `imgFill`）；custom 仍不解析 guide 引用/多 path（回退矩形）；`a:avLst` 自定义参数（roundRect adj 除外）仍未做。
  - 选择器状态机：打开即显示「文件：… · 解析中…」，解析中两个插入按钮 disabled、Enter 不误触；完成后显示页 `<select>`（`1 · 标题…`，默认第 1 页；标题优先取标题占位符，否则首个 ≥4 字的文字形状前 24 字，跳过页码域，无文字用 `第 N 页`）+「贴成新页（可编辑）」（所选页）+「插入全部 N 页（可编辑）」（一次历史，整批一次撤销）+「取消」；解析失败在对话框内红字显示原因并 toast，只有「取消」可用。
  - 落位复用与外部整页同一套 `pasteShapeListAsNewSlide`（归一化几何 + 字号换算；thu-ppt 固定舞台写 `.stage-canvas` 背景，流式主题清 padding 且铺满 16:9）；toast「已粘贴为新页（第 X 页）· N 个可编辑对象」；整批插入 toast「已插入 N 页（可编辑）· 共 M 个对象」。
- **Finder / 文件 URL `.pptx` 兜底（`pptx-uri`）**：Finder/Safari 或异步 Clipboard API 有时只给 `.pptx` 的文件 URL、不给文件本体；此时不把文件名/URL 当普通文字粘贴，也不新建页/块，而是写入诊断并 toast。
  - 双通道识别 URI 口味：同步 `readClipboardPartsSync(dt)`（`document paste` 事件）与异步 `pasteClipboard()`（`navigator.clipboard.read()`）都读 `text/uri-list`、`public.file-url`、`text/x-moz-url`（优先序同左；`text/uri-list` 逐行 trim、跳过空行与 `#` 注释，`public.file-url` 同样按行扫描，`text/x-moz-url` 只取首行 URL）。安全 `decodeURIComponent`（非法 `%` 序列保留原串不抛错），只接受 `file:` URI 且路径以 `.pptx` 结尾（大小写不敏感；先剥离 `?query`/`#hash` 再判扩展名，支持中文/空格 percent-encoded 文件名；`uri` 保存原始 trim 串，`name` 取解码后的 basename，空则回退 `演示文稿.pptx`）。非 `file:`（`http:`/`https:`/`//host` 等）与其它扩展名不识别、不劫持。
  - 文件项扫描：`.pptx` File 同时从 `dt.items`（`kind === 'file'` 且 `getAsFile()` 可调用，空 MIME 按文件名 `.pptx` 识别）和 `dt.files` 查找；真实 File 永远优先于 URI 诊断（`pptx-file` 分类先于 `pptx-uri`；文件项/文件列表命中均按 `.pptx` 文件名优先，旧 `presentation|powerpoint` MIME 兼容保留）。
  - URI-only 降级：仅当剪贴板含 `.pptx` 文件 URI、且没有真实 File / `html` / longcarve payload / slide payload / 图片 / 内存模型时，`classifyClipboardParts` 返回 `{kind:'pptx-uri', uri, name}`；`doPasteParts` 不建页/块、不进选择器，记 `lastClipPaste = {kind:'pptx-uri', at, reason:'pptx-uri', uri, name}` 并 toast（`name` 存在时：`检测到「<name>」的 PPTX 文件链接，但浏览器没拿到文件本体，无法直接读取本地路径；请从 Finder 重新复制 PPTX 文件本身，再在编辑器直接按 ⌘V 粘贴。`；无 `name` 时：`检测到 PPTX 文件链接，但浏览器没拿到文件本体，无法直接读取本地路径；请从 Finder 重新复制 PPTX 文件本身，再在编辑器直接按 ⌘V 粘贴。`）。同步 paste 事件的拦截 guard 加入 `!parts.pptxUri`（纯 URI 无 plain 也会被拦截并诊断）；异步 `pasteClipboard()` 把 `pptxUri` 计入非空条件，返回 `false`，且不再叠加通用的「没有可粘贴的内容」toast。
  - 旧行为保持：同时有 `html` / 真实 File / 有效 payload / slide payload / 图片时仍走原优先级（不触发 URI 诊断）；普通 `http(s)` 链接与普通文字仍按 `plain-text` 粘贴；粘贴选择器打开时的 busy 保护、编辑态（`contenteditable` / input / textarea）原生粘贴保护不变。`window.__lcDeckEditor.readClipboardPartsSync` 暴露供调试/验收。
- **静态装饰（页码）不参与对象编辑**：`.thu-pagenum` 以及任意 `[data-lc-static]` 属于页面设计装饰——`assignEids` 编号保持不变（不位移既有 eid/存档），但对象级「可选择/可编辑/可复制」集合统一过滤：`selectAuthored` 返回 `false`（不清空已有选择、不加 `lc-authored-sel`）、`beginTextEdit` 不进入 contenteditable、pointerdown/dblclick 把点击当作空白（清空选择、可起框选、不可拖动）、`selectableObjectsOnActiveSlide` / `marqueeCandidates` 排除、`collectSelectionClipboardPayload` 防御性跳过；`eligiblePromote` 同样返回 `null`（含 start 是静态装饰内部后代的情形）。整页复制不受影响，页码仍作为设计元素保留在新页里。
- **RTF 兜底**（WPS/Word/WordPad 富文本：剪贴板只有 `text/rtf` + `text/plain`，或 `text/html` 产不出可用对象时）：`parseRtfToHtml(rtf)` 为纯函数，返回 `{html, plain, paraCount, colorCount, chars}`，空/非法输入安全返回空不抛错。支持：分组/状态栈 `\b \i \ul \strike \fsN`（半磅→pt）`\cfN`（解析 `\colortbl` 的 `\redN\greenN\blueN;` → `#rrggbb`）`\highlightN`（作背景色）`\plain \pard \ql/\qc/\qr/\qj`；`\par` 分段、`\line` 换行、`\tab` 与 `\cell` 制表符、`\row` 换行（简单表格降级为制表符/换行，不重建 `<table>`）；`\uN` 有符号 16bit（负值 +65536）并按 `\uc` 吞掉 fallback 字符/转义，`\'hh` 按 `\ansicpgN` 字节解码（936→GBK、950→Big5、1252/默认→windows-1252，借 `TextDecoder`，无则 Latin-1），`\\ \{ \} \~ \- \_` 转义；跳过 `fonttbl/colortbl/stylesheet/info/pict/object/header/footer/listtable/...` 目标组与 `{\*\...}` 可忽略组；所有文本 `escapeHtml` 后输出 `<p>`（对齐）+ `<strong>/<em>/<u>/<s>` 与 `font-size:Npt;color:#...` span。**优先级**：`text/html` 仍优先（含外部整页嗅探）；只有 `text/rtf` 没有 html 时在 plain 之前走 `'rtf'` kind；RTF 结果只进对象管线 `doPasteObjects`（单个可编辑 html 块，基础字号按 `slideLocalScale` 适配到约 20px 屏幕字、按 CJK 1em/ASCII 0.58em 估宽并避让上一次文本粘贴，单次 undo、`selectPastedEls`），**不喂给 `detectExternalSlide`**；`pasteClipboard()` 的 `navigator.clipboard.read()` 分支与 `DataTransfer` 路径都会读 `text/rtf`；`document paste` 入口的「有意义剪贴板」guard 用 `rtfParsedOf(parts)` 判断（纯 `text/rtf` 也能被拦截并 `preventDefault`，空/垃圾 RTF 不拦截普通事件）。
- **粘贴选择器键盘与防叠**（普通选择器与 PPTX 选择器一致）：打开时焦点落在对话框容器本身（`tabindex=-1`，不是按钮），因此 Enter=首个可用动作、1-9=第 n 个按钮；焦点在 `select / input / textarea / contenteditable` 内时不劫持 Enter/数字（在下拉里选页按 Enter 不会误粘贴），Esc 仍关闭；焦点在 `button` 上时 Enter/Space 交给原生 click（Tab 到「取消」按 Enter 不会触发第一项）；解析中吞 Enter/数字、失败态仅可取消保持。**选择器已打开时再次粘贴不叠加**：`document paste` 事件、`pasteClipboard()`、`doPasteParts()` 都直接忽略（不重开、不关闭重建节点、不改当前选中的页与解析中状态），仅让对话框闪一下并 toast「请先处理当前粘贴选择器（Enter / Esc）」。
- **跨 tab 真实剪贴板**：同一 Chromium profile 两个 tab（各 `Page.bringToFront` 后再操作）经 OS 剪贴板整页 marker 往返成立（14→15 页、16 个对象、undo 恢复）；headless 下非前台 tab 读写 `navigator.clipboard` 抛 `NotAllowedError` 是浏览器安全模型，不是缺陷（探针需先聚焦对应 tab）。
- **可诊断性**：`window.__lcDeckEditor` 暴露 `copySlideToClipboard / copySlideAsImage / buildCopiedSlidePayload / buildOfficeSlideHtml / rasterizeSlideToPng / readClipboardPartsSync / classifyClipboardParts / detectExternalSlide / pasteSlidePayloadAsNewSlide / pasteExternalSlideAsNewSlide / pasteImageAsSlide / parsePptxBytes / pastePptxSlideAsNewSlide / pastePptxSlidesAsNewSlides / openPasteChooser / openPptxChooser / closePasteChooser / clipboardSlidePayload / lastClipCopy / lastClipPaste / lastPptxParsed / parseRtfToHtml / eligiblePromote`；分类与失败原因写入 `lastClipPaste.reason` 并 toast。`parsePptxBytes(uint8)` 返回 `{slides:[{title,text,bg,shapes,skipped,error?}],count,sizePt:{w,h},size}`，shape 为纯 JSON（图片为 data URL）。
- **翻转块 inline 编辑态**：`flipH` / `flipV`（含 `rot`+flip）的自由块进入 `.eb-body` inline 改字时，只对编辑中的 `.eb-body` 临时施加 counter transform `scaleX(fx) scaleY(fy)` + `transform-origin:50% 50%`（`fx=-1` 当 `flipH`、`fy=-1` 当 `flipV`，按需 `scaleX(-1)` / `scaleY(-1)` / `scaleX(-1) scaleY(-1)`），与外层 `.edit-block` 的 `R(rot)·D(f)` 合成后仅剩 `R(rot)`，故文字、光标与选区方向正常；退出编辑（Esc、点空白、切换选择/换块、保存、`endTextEdit` 等全部路径）立即清除该 style 与 `data-lc-edit-counter` 标记并恢复外层镜像显示；counter 只存在于编辑中的 `.eb-body` 元素 style（不写进 `model.content` / 导出 / Office HTML / copy payload），`model.rot/flipH/flipV` 与几何不变，非翻转块（含仅 `rot`）完全不写 style/属性、旧 DOM 字符串不变；`cleanClone` 会剥离残留 counter 标记。
- **仍未做**：RTF 的字体名保留（只保留字号/颜色/粗斜/下划线/删除线/对齐）、复杂表格重建（降级为制表符/换行）、PPTX 图表/SmartArt/动画/母版背景（计入 skipped，不还原）、祖先组非等比缩放 + 子形状自身旋转的剪切（按轴因子缩放宽高 + 旋转角相加近似，不实现剪切）、组内文字字号不随组缩放、旋转块的磁吸吸附与 AABB 对齐/分布（按 AABB 像素盒）、`a:tile` 平铺单元按 96dpi 自然像素口径估算（不读 OOXML 精确 tile 尺寸）、`a:tile` 图片不可解码/未知格式回退（`p:pic` 计 skipped、`p:sp` 回退旧路径）、链接图片（external）、`a:avLst` 自定义参数（roundRect adj 除外）与自定义几何的 `a:gdLst` 公式/guide 引用、多子路径/多 path 仍不解析（单路径见上）、solidFill 复杂颜色变换（lumMod/lumOff/tint/shade/hueMod/satMod 等忽略，仅 alpha 生效）、表格仅解析 `lnB` 边框（lnT/lnL/lnR/斜线不还原）、未列出的其它预设几何（按矩形处理）、Finder/文件 URL-only 的 `.pptx` 无法读取本地路径/文件本体（仅 `pptx-uri` 诊断 + toast，需复制文件本体后按 ⌘V；非 `file:` URI / 其它扩展名不识别）、真实 WPS 实机回环（需解锁桌面，由主 agent 侧验证）。

### 3.4 讲者备注

`＋备注` 新增；编辑模式下备注成为可编辑 + 可拖拽卡片（拖动只经手柄，避免与光标冲突）。持久化为 `store.slides[sid].notes = { text, x, y }`；退出编辑时会“解包”回纯 `<aside class="notes">…</aside>`（导出/演示中保留但对观众隐藏，仅演讲者台读取）。

### 3.5 缩略图栏（filmstrip）

左侧栏列出所有页：`＋ New slide` 新增、每张卡片可 `复制` / `删除`、点击切换当前页、**HTML5 拖拽重排**（拖到目标卡上半/下半决定插前/插后）。结构变化会标脏，退出编辑时重载让 deck.js 重新捕获页序（页码/导航正确）。

### 3.6 编辑“舞台”（stage）

编辑时当前页被缩放安置进“视口减去顶部工具栏和左侧缩略图栏（+间距）”的自由矩形里，**任何 chrome 都不会遮挡幻灯片**；内容 fit（zoom）先按自然布局测量，再折叠进安置缩放，保证舞台渲染忠实于演示。

### 3.7 磁吸对齐与排列（吸收自 PPTist）

自由块以前是按**原始像素增量**落点的：舞台缩放过的页面里，鼠标走 1px 块要走 1/缩放比 px，所以谁都对不齐、也从来落不到松手的地方。现在：

- **屏幕位移换算**：统一在视口屏幕像素空间测量与吸附，再用每个对象祖先链的真实变换 Jacobian 逆矩阵把屏幕增量换算回其本地 `translate`（或自由块 `model.x/y`），支持嵌套 `scale/zoom` 的模板（如清华模板内层 `1.125` 缩放），混选不同变换对象也能同步移动。
- **磁吸**：拖动时吸附到页面的左/中/右、上/中/下，以及本页**其它块**的左/中/右、上/中/下；命中的轴画一条粉色参考线。阈值 6 本地 px，按住 `Alt` 临时关闭。
- **缩放只吸移动的那条边**：拉东侧手柄时只有右边参与吸附，否则会把锚定的那一侧也拖走。
- **数字读数**：拖动显示 `x, y`，缩放显示 `w × h`（左上角小徽章），下一页要复现同一位置时直接抄。
- **多选**：`Shift` 点选追加。整个选区一起拖，保持相对位置。
- **对齐 / 分布**：选 1 个=对齐页面，选 2 个以上=对齐**选区包围盒**（Office / PPTist 行为）；分布需要 3 个以上，把中线在两端之间等距铺开。
- **方向键微调**：1px，`Shift` 为 10px —— 这是唯一能把块放到精确位置的方式。
- **层级与锁定**：`↑层 / ↓层` 写 `model.z`（不靠 DOM 兄弟顺序，编辑器每次启动都会重建它）；锁定块不响应拖拽缩放。

参考线与读数都是 `[data-editor-chrome]` + 编辑期 `<style>`，导出时一并剥离，不可能出现在交付的 deck 里。

#### 统一对象层（原生 DOM 对象 + 自由块，WPS 风格）

模板里的原生文本框、图片、表格不再只有「检查面板里调数字」，而是和自由块共用一套画布对象层（覆盖层画在 `body` 下 fixed 的 `#lcs-sel-layer`，编辑期 chrome，导出剥离）：

- **选中与手柄**：单击原生对象即选中（蓝色屏幕级选框），单选显示 8 个方向手柄。文本框左右手柄只改宽度换行（锚定边固定）、上下手柄按比例缩字号（锚定边通过屏幕位移补偿保持固定）、角手柄同时改宽度与字号；图片角手柄默认锁宽高比（按住 `Shift` 解锁）；色块改 `w/h`；表格按比例缩放列宽。
- **表格列宽与整表移动**：悬停列边界出现 `col-resize` 光标与粉色虚线，直接拖拽改列宽（同步表宽与 `table-layout:fixed`，持久化在 `tblCols[eid]`，一次撤销还原）；点或拖表格左上方的 `⊞` 把手选中/移动整张表（浮动栏自动避让 `⊞`）。选中单元格时右栏只给列宽和「选中整张表」，不再显示误导性的对象位移。
- **对齐/分布/等尺寸与多选**：Shift 多选（自由块 + 原生跨类型）或框选多选后，整组拖动同步、对齐按钮对选区包围盒生效（1 个对象则对页面），面板提供规整的 3×2 对齐网格与 2×2 等距/等尺寸网格。
- **右键菜单与格式刷**：原生对象右键打开自定义菜单（编辑文字、复制、复制一份、格式刷、恢复原始位置尺寸列宽、对齐等），不弹浏览器默认菜单；格式刷支持文字字号/字重/斜体/颜色，点目标应用。
- **检查面板一致性**：选中对象时「选中对象」属性卡固定排在「当前页信息」折叠卡上方（不再被页面卡片顶下去）；顶栏 `⌘K` 快捷键胶囊固定横排。

### 3.8 每页控制台 knobs（吸收自 dashi-ppt-skill）

值得偷的那个点子：**生成出来的页应该自带作者真正会去拧的旋钮**——显示几个模块、用哪个强调色、重点落在第几块——这样调一页是拖一下滑杆，而不是再让 agent 跑一轮。我们保留自己的架构：旋钮**声明在标记里**，效果只是 CSS 变量 + `data-` 属性，所以演示、导出、打印都直接看到调好的结果，不需要各自的运行时。

作者语法写在 `<section class="slide">` 上：

```html
<section class="slide"
         data-knobs="cols:1-4=3|show:1-6=5|accent:violet,cyan,amber=violet|density:1-3=2|focus:1-5=2">
  <div class="knob-grid" data-knob-count="show" data-knob-focus="focus">
    <div class="kcard">模块 1</div>
    …
  </div>
</section>
```

- `name:min-max=default` → 滑杆；`name:a,b,c=a` → 下拉。
- 效果落在该 `<section>` 上：`--k-<name>: <值>` 与 `data-k-<name>="<值>"`。数字用变量（`repeat(var(--k-cols),1fr)`），离散选项用属性选择器（`[data-k-accent="cyan"]`）。
- `data-knob-count="<knob>"` 的容器只保留前 N 个**元素子节点**，其余加 `.knob-hidden`（`display:none`，所以栅格会真的重排）——这就是「拖滑杆增减模块」。
- `data-knob-focus="<knob>"` 的容器把第 N 个子节点加 `.knob-focused` 点亮、其余压暗（`nth-child()` 吃不了 CSS 变量，所以这一步在 JS 里做）。
- 编辑模式下右下角出现「控制台 · 本页」，每个旋钮一个控件；值写进 `store.slides[sid].knobs`，随 `edits.json` 一起走。
- `runtime/x-knobs.css` 提供开箱可用的 `.knob-grid` / `.kcard` / 5 组风格内配色 / 3 档密度，**它必须随产物内联**（旋钮值变成版式靠它）。配色刻意是个封闭小集合：自由取色是 deck 不再像同一份 deck 的开始。

### 3.9 透视眼 + 批注手指（人 → AI 的闭环）

两个「点一下组件」的工具，共用同一个拾取器与**同一套组件地址**：

```
{ deck, slide: N, slides: M, sid, title, path: [2,0,1], kind, tag, cls, bid }
```

`path` 是从该页 `section.slide` 根节点起的 **childIndex 链**——不随窗口尺寸、
主题、重渲染而变，任何 agent 重新打开这份 deck 都能用
`window.__deckPathEl(slide, path)` 一步下钻回同一个元素。这就是闭环的支点。

- **`👁 透视`（透视眼 / 代码视角）**：悬停时高亮组件并在角标写它的**类型**
  （`页尾结论 takeaway` / `双栏容器 cols` / `在文引用 cite` / `自由块 free block`…），
  点击弹卡显示类型 + 锚点 + 代码。自由块给的是**作者写的 Markdown / HTML 源码**
  （不是渲染后的 DOM）；其余元素给去掉 `contenteditable` / `data-eid` /
  `editable-text` 等编辑脚手架后的 HTML。可复制代码、复制锚点 JSON，或直接
  「就这里提意见 →」转到批注。
- **`☝ 批注`（批注手指）**：点组件写一条给 AI 的意见 + 选优先级（P0/P1/P2），
  提交后：
  1. **先**写进 `store.feedback`（随 `edits.json` 落盘）——人的意见永不因为服务不通而丢；
  2. `POST /__feedback__` 给 `serve.py`：追加 `feedback.jsonl`（耐久记录），
     再调 board API 建卡（`title: 讲稿批注: pN <组件> — <意见前 40 字>`，
     `origin: human_direct`，正文含上面的锚点、当时的文本片段与 HTML）；
  3. 卡号写回该条 feedback，页面上该组件带 `📌 #NN P1` 徽标（下次进编辑模式还在）。
  看板不可达或 `file://` 打开时，状态栏显示「看板不可达，已存本地」，
  条目留 `pending: true`，随导出的 JSON 一起带走。

于是 AI 领卡时看到的不是「第 3 页那个框有点怪」，而是可执行的坐标 + 当时的代码。
建卡走的是 board 的 REST API，所以卡片天然进 `revision_plan/cards/`，
和其它任务卡同一套优先级与流程。

看板地址（`serve.py` 读，优先级从高到低）：`--board-api`、`LC_BOARD_API`、
项目仓的 `revision_plan/.board_runtime.json`（`board.sh` 在非默认端口启动时写的那份）、
`BOARD_PORT`（与 `board.sh` 共用，缺省 8787）；卡片分组用 `--board-group` /
`LC_BOARD_GROUP`（默认 `90_inbox`）。批注卡片会带 `artifact:deck:<id>`、组件锚点，
以及浏览器地址栏给出的「打开讲稿 pN」回链（`file://` 打开时没有可用 URL，只留锚点）。
`serve.py` 默认绑 `0.0.0.0`（讲演常常要用另一台机器/手机打开），端口默认 `8420`。

---

### 3.9 dashi 版式库（构建期 SSR 吸收）

上游 dashi-ppt-skill 有 12 套主题 × 1020 个成品版式（封面、大数字、目录、产业链、桑基图、排行榜…）。
这是真资产，值得拿；难点在于它们是 **React 组件**，而本引擎运行时是 vanilla + DOM 即真源。

做法：`tools/dashi-absorb.mjs` 在**构建期**用 `react-dom/server` 把选定版式渲染成静态 HTML，
连同上游 `THEME_CSS` 一起写进 `runtime/x-dashi.css`（`x-*.css` 自动内联，无需改 build.py）。
**产物里没有 React**，react/react-dom 只是 `devDependencies`。

为什么不把 React 打进 `dist/deps.js` 让版式在运行时渲染：

1. theme01 一套运行时就 560KB，12 套全带会让每份讲稿多出数 MB，而 React 只在首屏有用。
2. 编辑器是 DOM 即真源（按 `e` 直接 contenteditable）。React 一旦接管这些节点，
   重渲染会覆盖用户的手改——这一条不可调和。

```bash
node tools/dashi-absorb.mjs --list                       # 列出 84 个版式及其可调控件
node tools/dashi-absorb.mjs --layout theme01_page001 \
     --layout theme01_page010 \
     --out example/sections/02-dashi.html --css runtime/x-dashi.css
```

- 生成的 `<section class="slide dashi-slide">` 里是一块固定 1920×1080 的 `.dashi-stage`，
  等比缩进 `.dashi-frame`。缩放比例由 `deck.js` §17 用 ResizeObserver 写进 `--dashi-scale`，
  取 `min(w/1920, h/1080)`——**不能纯 CSS 算**，`scale()` 要无单位数而 `calc(100cqw/1920)` 得到的是长度。
- **knob 映射与其代价（诚实说明）**：上游 `controls[]` 是 React props，静态 HTML 没法「改 prop 重渲染」。
  所以把同一版式在该控件各取值下的渲染结果**全部内联**，用 CSS 按 `data-k-*` 只显示命中那份，
  于是 §3.8 的控制台可以直接拖它。代价是该页体积随取值个数线性增长，因此**每个版式只挑一个主控件**
  做成可调（优先「数量」类，其次主题色），其余用 `defaultProps` 定死。这是有意的取舍：
  宁可一个真能拖的旋钮，不要五个长得像旋钮的装饰。
- 上游取值可能是 `#5b8def` 这类十六进制，会和 `data-knobs` 的 `|,=` 分隔符打架，对外统一编号为 `v0/v1/…`。
- 取用范围、上游 commit、AGPL 传染后果记在 `vendor/dashi/PROVENANCE.md`。**引入它使本仓整体为 AGPL-3.0。**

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
  <ul><li>要点 <span class="cite" data-cite-key="paper-32">[Paper §3.2, Eq. 5]</span></li></ul>
  <p class="takeaway">👉 一句话结论</p>
  <aside class="notes">讲者备注（观众不可见）</aside>
</section>
```

`data-title` 用于页码标题、总览、搜索。主题提供的可用 class：`.cols .col .cite .takeaway .kpi .kpi-num .badge .eq .two .note .q`。

写了 `data-cite-key` 的引文在 `deck.toml` 里配上 `[cite] pdf_dir = "…"` 和同名 `<deck>/cites.toml` 条目（见 §4.8），构建时自动变成可点证据。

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

### 4.6 Mermaid（已接线）

```html
<pre class="mermaid">
flowchart LR
  A[sections/*.html] --> B[build.py]
  B --> C[index.html]
</pre>
```

`build.py` 通过 `vendor_mermaid_js()` 内联 `vendor/mermaid/mermaid.min.js`，`deck.js`
的 `renderMermaidIn()` 把 `<pre class="mermaid">` / `<div class="mermaid">` /
` ```mermaid `（mini-md 产出的 `code.language-mermaid`）转成 inline SVG（离线、无网络
请求），换主题时 `reRenderMermaid()` 按主题明暗重渲染。

### 4.7 命名布局

在片段里给 `<section>` 加 `layout-<name>` 类（或在编辑器布局下拉里选），由 `x-layouts.css` 用 grid/flex 排版：`layout-default / two-cols / image-left / image-right / center / quote / section / statement / cover`。布局类落在 DOM 节点上，演示与导出都自动保留。

### 4.8 引文约定：可点开看原文（低负担写法）

**硬性规则**：每页至少一条在文引用 `<span class="cite">[来源, 定位]</span>`，例：
`[ProX §3.1, Eq. 2]`、`[RefineX Table 2]`、`[某篇二手解读; verify]`。缩写在该场讲演
自己的 `SOURCES.md` 里定义（引擎不认识任何具体论文），细则见 `SPEC.md` 硬性规则一。

**强烈鼓励：引文可点开 → 弹原文截图**（点一下看到 PDF 上的原页 / 原句裁片）。推荐按负担从低到高这样写：

1. **登记表 + 键（首选）**：在 `<deck>/cites.toml` 登记一次，正文只写键；同一来源在多页复用不用复制 spec：

   ```toml
   # deck.toml
   [cite]
   pdf_dir = "../../bibliographies/papers/pdfs"   # 可选；PDF 也可直接放 <deck>/assets/

   # cites.toml —— 一个 [键] 一条来源
   [lora-41]
   pdf = "hu2022lora.pdf"
   q = "During training, W0 is frozen and does not receive gradient updates"   # 原句：自动定位页码并裁切
   # page = 4                 # 或者只给页码（整页截图），q 与 page 二选一
   ```

   ```html
   <span class="cite" data-cite-key="lora-41">[LoRA §4.1]</span>
   ```

2. **就地原句**（不求复用、不想动 TOML）：`data-cite-pdf` + `data-cite-q`，构建期自己搜页码并裁 clip：

   ```html
   <span class="cite" data-cite-pdf="hu2022lora.pdf" data-cite-q="During training, W0 is frozen">[LoRA §4.1]</span>
   ```

3. **自动绑定（零属性）**：若 `cites.toml` 里某条写了 `label = "[LoRA §4.1]"`，正文里文字完全相同的
   `<span class="cite">[LoRA §4.1]</span>` 会自动挂上证据，连 `data-cite-key` 都不用写。
4. **需要精确定位时**才手写 `data-cite-src="paper.pdf#page=9&clip=l,t,w,h"`（`clip` 是页百分比），
   或 `data-cite-img="assets/shots/table2.png"`（现成截图）。百分比可用 `tools/cite_find.py`
   查一句原文直接产出，但通常前三种写法就够了。

- 构建时 `build.py` 打印 `cites: resolved N cite(s)`；写错键 / 找不到原句会打 `WARNING: cite: …` 并在
  `python3 tools/cite_find.py --verify <deck>` 里报成坏引文（退出码 1，可挂上台前检查；`--strict` 连裸引文一起拦）。
- 运行时：带证据的引文自动加上虚线下划线（thu-ppt 复刻主题同样生效且不改变版面），**裸鼠标直接点**就弹
  原文佐证卡（`Esc` / 点空白关闭，卡内可缩放平移，讲者窗口与观众窗口同步）；不需要先拿激光笔 `L`。
- 论文原图不要手截图：`<img data-paper-src="paper.pdf#page=3&clip=5,30,90,40" alt="Fig. 3">` 构建期裁好内嵌。
- 细则与进阶见 `best-practices/CITATION.md`。

---

## 5. 主题

内置 7 套，`T` 循环、编辑器主题下拉、观众窗口跟随同步。`data-theme` 值与顺序：

| `data-theme` | 名称 | 文件 |
|--------------|------|------|
| `""`（空） | Dark-Tech（默认） | `runtime/theme.css`（基础主题，始终存在） |
| `atlas` | Atlas 纸本（浅色）**← 新讲稿默认** | `runtime/theme-atlas.css` |
| `longcarve` | 雕龍 LongCarve（墨石朱丹，深色） | `runtime/theme-longcarve.css` |
| `longcarve2` | 雕龍 2.0 金石留白（宣纸亮底，日间版） | `runtime/theme-longcarve2.css` |
| `thu` | 清华紫 THU（浅色） | `runtime/theme-thu.css` |
| `thu-dark` | 清华紫·夜 | `runtime/theme-thu-dark.css` |
| `thu-ppt` | 清华·顶边白底（固定舞台复刻，浅色） | `runtime/theme-thu-ppt.css` |
| `minimal` | Minimal（浅色） | `runtime/theme-minimal.css` |

循环顺序：`'' → atlas → longcarve → longcarve2 → thu → thu-dark → thu-ppt → minimal`（`editor.js` 里的 `THEMES`）。主题选择持久化在 `store.theme`。

**默认值语义**（`build.py: load_config`）：`deck.toml` 里**没有** `theme` 这一行 → 用作者默认 `atlas`；要旧家族气质写 `theme = "longcarve"`，写成 `theme = ""` → 明确选择 Dark-Tech 基础主题。两者不等价：老讲稿写的是显式 `""`，不会被默认值悄悄改掉长相。

`longcarve2`（雕龍 2.0 · 金石留白）是同一气质的**日间版**：宣纸米白底 + 墨黑正文，朱砂（`#b8321f`）只落在印章、界线与收口，石青（`#2f5f6e`）作次色；阴影一律 inset（字压进纸里而不是浮在上面），标题左侧悬挂朱砂印方块、下方界线故意向左越出版心，封面右下一枚旋转 3.5° 的空心大印。适用场合是**亮房间的大教室、偏亮的投影仪、以及打印讲义**——深色底在这些场景会糊成一片。字体只用系统必然有的思源宋 / 宋体族，单文件离线是硬约束，不允许任何 webfont 外链。

`longcarve` 是本引擎的自家主题：碑石墨底 + 朱红（`#c8482f`）主色 + 鎏金（`#d9a441`）副色，界格纹理、阴刻（inset）面板、印章式 `.badge`、裱框式配图。编辑界面工具栏最左侧的**雕龍印章 logo**（inline SVG，见 §3.1）与它同源。

`thu-ppt`（清华·顶边白底）是**固定舞台复刻型主题**，用来原样复刻 THU-PPT-Theme v3「顶边白底 16:9」的 pptx（紫页眉带 + 右上校徽 + 紫色底栏 + 出处与页码）。它与其它主题的写法不同：

- 每页是一个固定 1280×720 的绝对定位舞台：`<div class="stage-frame" data-stage-w="1280" data-stage-h="720"><div class="stage-canvas thu-stage">…</div></div>`；`runtime/x-stage.css` 给容器，`deck.js §17` 用 ResizeObserver 量出可用区域并写 `--stage-scale / --stage-x / --stage-y`（等比缩放 + 居中）。
- 元素 class 只有几个：`.thu-fill`（纯色块）、`.thu-pic`（图片）、`.thu-t`（文本框，`<h2 class="thu-t thu-title">` 可作页标题）、`.thu-table`（pptx 表格）、`.thu-chartbox`（内联 SVG 图表）。坐标 / 字号 / 颜色全写在内联 style 上，主题只负责归零基础主题的干扰样式。
- 该主题隐藏 runtime 自带的进度条 / 页码，页码是幻灯片自己的 `.thu-pagenum`。
- 通常配 `deck.title_section = "cover.html"`：自动标题页的形状和舞台封面不同，用一段手写封面替换它（`build.py` 的 `title_section`，若该文件放在 `sections/` 里也会被排除出 glob）。
- **从 pptx 生成**：`python3 tools/pptx_to_thu_ppt.py 答辩.pptx --out <deck-dir> [--id ID] [--title T]`。读版式里的静态装饰与占位符定义、幻灯片的占位符 / 文本框 / 表格 / 图表（柱状、折线）与 notesSlide，逐页写成上述结构；重建时清空 `sections/*.html` 与旧 `assets/`。
- **导出回 pptx**：`python3 tools/thu_ppt_to_pptx.py --deck <deck-dir> [-o out.pptx] [--charts svg|png|none] [--chrome PATH] [--scale 2] [--no-notes]`。上面那些 class 逐个映射回原生 OOXML：`.thu-fill`→纯色 `<p:sp>`、`.thu-pic`→`<p:pic>`、`.thu-t`→文本框（字体 Microsoft YaHei / Cambria Math、粗斜体、对齐、行距按 `spcPct = line-height / 1.2` 反算、多段 `<p>`、`.thu-pagenum` 写成 `slidenum` 域）、`.thu-table`→原生 `a:tbl`（列宽/行高/边框/底色/内边距/对齐）、`.thu-chartbox`→`<p:pic>` 嵌 SVG（`asvg:svgBlip`）+ 无头 Chrome 栅格化的透明 PNG 回退、`aside.notes`→ notesSlide（Notes 段 + Sources 段）。固定 1280×720 舞台（1px = 9525 EMU），主题/notesMaster 的样板 XML 在 `tools/thu_ppt_template/`。默认输出 `<deck-dir>/<deck.id>.pptx`。

**加新主题**：在 `runtime/` 放一个 `theme-<x>.css`——`build.py` 会自动内联（`theme-*.css` 通配）。规则请 scope 在 `[data-theme=<x>]` 下，并只用主题的 CSS 变量（`--ink --accent --bg-* --line --font-serif …`）以兼容布局 / fragment / 代码步进等特性。若要让它进入 `T` 循环和下拉，需在 `editor.js` 的 `THEMES` 与工具栏下拉列表里加一项；深浅色还要在 `build.py` 的 hljs 亮色 scope 与 `deck.js` 的 mermaid 明暗映射里登记（浅色主题才需要）。

---

## 6. 构建与导出

### 6.1 `build.py` 流程

`python3 build.py --deck <dir>` 生成 `<dir>/index.html`：

1. 读 `<dir>/deck.toml`（缺失或缺 `id`/`title` 直接报错退出 2，并打印最小模板）。
2. 读 `runtime/theme.css`（基础）+ 所有 `runtime/theme-*.css`（备用主题）+ 所有 `runtime/x-*.css`（drawing / layouts / codestep / stage 等特性）。
3. 内联 KaTeX CSS（把 `fonts/*.woff2` 全部 base64 成 data-URL，删掉 woff/ttf 回退，保证离线）+ KaTeX JS。
4. 内联 highlight.js（github-dark 为全局默认，github 亮色 scope 到 `thu`/`minimal`）+ JS，以及 mermaid JS。
5. 内联 `print.css`（`@media print` 一页一张）。
6. 由 `deck.toml` 生成标题页（若配了 `deck.title_section` 且文件存在，则改用该片段作为第 1 页），按文件名顺序拼入 `<dir>/sections/*.html`。
7. `<dir>/edits.json` 若存在且是合法 JSON，烘焙成 `<script type="application/json" id="deck-baked-edits">`（非法 JSON 只告警、不阻断）。
8. 组装：`<html lang="zh" data-deck-id="<deck.id>">`、`<head>` 里各 `<style>`，`<body>` 里全部 slide + 脚本——**先 KaTeX/hljs/mermaid（classic script 定义全局），再 `editor.js`，最后 `deck.js`**（编辑器先重建结构，deck.js 再捕获最终 slide 集）。

图片保持相对路径（`<img src="assets/…">`），需与 `index.html` 一起分发。

### 6.2 导出 standalone HTML（编辑器 `导出 HTML`）

克隆当前 live 文档（编辑与结构已在 DOM 里），**剥离编辑 chrome**（`[data-editor-chrome="1"]`、工具栏 / 缩略图 / 面板）、去掉 `contenteditable`、并把所有 `.fragment` 相关类清掉——即 fragment / 代码步进**烘焙为静态全显**的可读副本。输出 `<slug>.present.html`（仅演示，无编辑能力）。

### 6.3 打印 / PDF

浏览器 `Ctrl/⌘ + P` → 打印 / 另存 PDF。`print.css` 保证一页一张、去除 chrome。

### 6.4 vendor 目录
`vendor/` 存放被内联的第三方库（都是本地文件，构建期读入）：`katex/`（js + css + woff2 字体）、`hljs/`（js + 明/暗主题 css）、`mermaid/`（js，见 §4.6）。

### 6.5 GitHub Pages 自动部署 + 单文件 HTML 的线上版本自检

一套「模板 + 可复用工作流 + 生成器」，让任意仓库里的 longcarve deck 跟着 git 走 CI/CD 发 Pages，并且**本地打开的单文件 `index.html` 会自动切到线上最新版**：

1. **给 deck 配线上地址**：`deck.toml` 写 `pages_url = "https://<owner>.github.io/<repo>/<deck>/"`，或构建时传 `--pages-url`。`build.py` 每次构建都会在 HTML 里嵌入 `<script type="application/json" id="deck-release">`（`deck` / `release` / `slides` / `pages_url`）；`release` 默认取当前 UTC 时间 `YYYYMMDDTHHMMSSZ`，可用 `--release` 或 `$DECK_RELEASE` 固定（CI 里所有 deck 用同一个戳）。
2. **运行时自检（`runtime/deck.js §18`）**：打开页面时若 `pages_url` 非空，4 秒超时内 `fetch(<pages_url>/latest.json?t=…)`（`cache: 'no-store'`）。线上 `release` 比本地新 → 底部 toast 提示并 `location.replace(<pages_url>/?lc-online=1#N)` 切到线上副本（保留 `#N` 页码；`lc-online=1` 防止来回跳）；否则、以及离线 / 404 / CORS 失败 → 静默留在本地。`?audit=1`、`?export=1`、`?edit=1`、`#audience`、编辑模式不做检查。
3. **站点生成器**：`python3 tools/pages.py --root pages --out _site --base-url https://<owner>.github.io/<repo> --site-title "…"`。自动发现 `--root` 下所有含 `deck.toml` 的目录，在临时副本里逐个调 `build.py`（不弄脏工作区），把产物写到 `_site/<rel>/index.html` + `assets/`，并写 `_site/<rel>/latest.json`（`deck/title/release/slides/pages_url/path`）、`_site/decks.json` 和最简入口页 `_site/index.html`。
   若 deck 用 `cites.toml` / `data-cite-key` 引文、而构建机（CI）上没有论文 PDF：在本机跑一次 `python3 tools/cite_find.py --write-lock <deck>` 生成 `cites.lock.json`，连同 `assets/cite-cache/` 一起提交；CI 构建时 `build.py` 按 lock 还原 `data-cite-src`、从 cite-cache 取本机渲染好的截图内嵌（无需 PDF、无需 poppler）。
   若 deck 目录里**已提交单文件 `index.html`**（例如构建要读本机论文库的 `[cite]` / `cites.toml` 引文，CI 上没有 PDF），则跳过构建、把这份 html 原样部署，`latest.json` 的 `release`/`pages_url`/`slides` 取自它内嵌的 `deck-release` —— 也就是「html 随源文件一起 git 维护，CI 只负责发布」的模式。
4. **CI 模板**：把 `templates/pages.yml` 复制到调用方仓库的 `.github/workflows/pages.yml`（`uses: 2catycm/longcarve-deck/.github/workflows/deck-pages.yml@v0.4.3`，`with: pages_root: pages, engine_ref: v0.4.3`），调用方顶层给 `permissions: {contents: read, pages: write, id-token: write}`，Pages 的 Source 选 GitHub Actions。之后每次 push `pages/**` 或该 workflow 文件，可复用工作流 `.github/workflows/deck-pages.yml` 会 checkout 调用方 + checkout 指定 `engine_ref` 的引擎到 `.lc-engine` → 跑 `tools/pages.py` → `configure-pages` / `upload-pages-artifact` / `deploy-pages`。`deploy: false` 只构建不部署；引擎仓若转私有，给调用方加 `secrets.engine_token`（`secrets: engine_token`）。

线上目录：`<base>/`（入口页 + `decks.json`）、`<base>/<deck>/index.html`、`<base>/<deck>/latest.json`。本地旧文件 → 线上新版本的方向自动生效：CI 每次构建戳都比之前的文件新。

---

## 7. 目录结构 + 持久化 / 数据格式

```
deck/                         # ← 引擎（本仓）
├── build.py                  # 构建器：deck.toml + sections → 单文件 index.html
├── serve.py                  # 本地服务(默认 0.0.0.0:8420)；PUT /__save_edits__ → edits.json
│                             #   POST /__feedback__ → feedback.jsonl + board 建卡(批注手指)
│                             #   /api/deck/storage + /api/deck/assets/* → 文件/Board 数据面/索引卡
├── deck_store.py             # 三种存储后端：file（默认）/ plugin-data / board-card
├── qa_smoke.py               # headless 自检：构建 + 渲染 + 特性断言 + ?selftest=1 交互自检
├── tools/pptx_to_thu_ppt.py  # pptx → thu-ppt 固定舞台 deck 的逐页复刻转换器（标准库）
├── tools/thu_ppt_to_pptx.py  # thu-ppt 固定舞台 deck → 原生 pptx 导出器（图表用无头 Chrome 栅格化 PNG 回退）
├── tools/thu_ppt_template/   # 导出器用的 theme / notesMaster / presProps / tableStyles 样板 XML
├── tools/pages.py            # 多 deck → GitHub Pages 站点（_site/<deck>/index.html + latest.json + decks.json + 入口页）
├── SPEC.md                   # 讲稿目录形状 + 幻灯片片段作者契约（讲稿无关）
├── DEMO_STATE.md             # 页内交互演示的状态规范（LCDemo）——做动画前必读
├── best-practices/           # ← 制作风格总纲（做新讲稿前先读这里）
│   ├── README.md             #   默认值(主题=雕龍/聚焦式)、一页一论点、装不下就拆页
│   ├── PATTERNS.md           #   页型模板：Q 页 / 图页 / 演示页 / 对照页 + 可复制片段
│   └── NAVIGATION.md         #   两种讲法(聚焦式 / 动画式)的取舍与键位设计取舍
├── runtime/
│   ├── deck.js               # 演示运行时（导航/fragment/演讲者/同步/画笔/…）
│   ├── editor.js             # 编辑模式运行时（WYSIWYG）
│   ├── demo.js               # 页内演示的状态组件 LCDemo（内联在 sections 之前）
│   ├── theme.css             # 基础主题（Dark-Tech）
│   ├── theme-longcarve.css   # 家族默认（雕龍 · 墨石朱丹，深色）
│   ├── theme-longcarve2.css  # 雕龍 2.0 · 金石留白（宣纸亮底，日间版）
│   ├── theme-thu.css / theme-thu-dark.css / theme-minimal.css  # 其余备用主题
│   ├── theme-thu-ppt.css     # 清华·顶边白底：固定 1280×720 舞台复刻主题
│   ├── x-stage.css           # 固定舞台容器 .stage-frame / .stage-canvas（配合 deck.js §17）
│   ├── x-layouts.css / x-codestep.css / x-draw.css             # 特性样式（自动内联）
│   ├── x-feel.css        # 翻页快进 + 激光笔滑行的手感层（见 §2.1 与 best-practices/NAVIGATION.md）
│   ├── x-knobs.css       # 每页控制台的版式钩子（必须内联，见 §3.8）
│   └── print.css             # 打印/PDF
├── vendor/                   # katex / hljs / mermaid（构建期内联源）
├── .github/workflows/pages.yml  # CI：构建 selfdemo/ + 过闸门 → 发 GitHub Pages
├── .github/workflows/deck-pages.yml  # 可复用工作流(workflow_call)：给任意仓库的 pages/ 建站并部署 Pages
├── templates/pages.yml       # 调用方模板：复制到 <repo>/.github/workflows/pages.yml
├── selfdemo/                 # ← 引擎的自我介绍讲稿（线上 Pages 就是它的产物）
└── example/                  # ← 一场「讲演」的形状（这一份是引擎自检页）
    ├── deck.toml             # 必填 id/title；标题页与命名空间的唯一来源
    ├── sections/*.html       # 内容片段（按名排序自动收录）
    ├── assets/               # 图片等相对资源
    ├── edits.json            # 浏览器内编辑落盘（gitignore；构建时烘焙进产物）
    └── index.html            # 构建产物（gitignore，4~5 MB）
```

### 持久化 key

全部以 `deck.toml` 的 **`deck.id`** 为命名空间（由 `<html data-deck-id>` 传给运行时；
手写的老 `index.html` 没有该属性时回退到标题页 h1 的 slug）：

- **编辑补丁**：`localStorage["lcdeck-edits::" + <deck.id>]`
- **画笔标注**：`localStorage["lcdeck-drawings::" + <deck.id>]`（独立 key，不碰编辑 store）
- **跨窗口同步**：`localStorage["lcdeck-sync::" + <deck.id>]`（`BroadcastChannel('lcdeck::' + <deck.id>)` 的回退通道）
- **撤销历史**：`sessionStorage["lcdeck-hist::" + <deck.id>]`
- **观众窗口名**：`lcdeck-audience::<deck.id>`

### 编辑 JSON patch 结构（`store`）

```jsonc
{
  "version": 2,
  "deckId": "<deck.toml 的 deck.id —— 稳定命名空间>",
  "deckTitle": "<标题页 h1 文本，仅供显示/老版本兼容>",
  "theme": "" | "longcarve" | "longcarve2" | "thu" | "thu-dark" | "thu-ppt" | "minimal",
  "order": ["<sid>", …] | undefined,        // 完整页序；undefined = 自然顺序
  "created": { "<sid>": "<outerHTML>" },     // 仅新建/复制的页保存 HTML
  "slides": {
    "<sid>": {
      "layout": "default|two-cols|image-right|…",   // 命名布局
      "knobs":  { "<knob 名>": 3 | "cyan" },         // 每页控制台的旋钮值 (§3.8)
      "texts":  { "<eid>": "<innerHTML 覆盖>" },     // 就地文本编辑
      "blocks": [                                     // 自由块
        { "id","type":"markdown|image|html",
          "content"|"src", "x","y","w","h",
          "z": 0, "locked": false,                    // 层级与锁定 (§3.7)
          "promoted": "<pid>" }                       // 若为提升块
      ],
      "notes": { "text":"<innerHTML>", "x","y" },     // 讲者备注
      "promoted": { "<pid>": "<block id>" }           // 被隐藏的原始元素
    }
  }
}
```

稳定 id：build.py 产出的页按初始 DOM 序得 `data-sid = "b0","b1"…`；新建/复制页得 `"n<base36>"`（HTML 存 `created`）；文本元素得 `data-eid = "<sid>:<n>"`；可提升元素得 `data-pid = "<sid>:p<n>"`。删除内建页 = 从 `order` 里省略。所有持久化**自动、按 `deck.id`** 隔离，无手动保存。

`serve.py` 起服务时，编辑器可以 `PUT /__save_edits__` 把这份 store 落成
`<deck>/edits.json`；下次 `build.py` 会把它烘焙进 `index.html`，于是产物自带编辑。

`serve.py` 还提供三种可选存储（默认 `file`，右栏「存储 · 本 deck」可切换）：

- `file`：只写 `<deck>/edits.json`，与旧行为一致；
- `plugin-data`：写 Board `/api/plugins/deck/data/…`，同时保留本地副本供构建读取；
  断网时返回 `{ok:true, fallback:"file"}`，编辑器显示“已写本地缓存”；
- `board-card`：在 `plugin-data` 之上建一张隐藏索引卡（`kind: doc` + `deck_asset: true`
  元数据，`gtd: someday`），不伪造 Board 的 `deck_asset` 枚举。

`/api/deck/assets/*` 支持 GET/PUT/DELETE；单文件 8 MiB；Board 侧删除走
`DELETE /api/plugins/deck/data/*`。文件始终是构建读取的权威副本，Board 是同步面。

---

## 8. 与 reveal.js / Slidev / PPTist / dashi 的关系

本框架已原生实现 reveal.js 的多数核心（fragments / overview / pause / 搜索 / swipe / 演讲者台 / PDF），并从 Slidev 选择性借鉴了命名布局、代码行步进、画笔批注等好点子。**单文件即托管即离线**与**浏览器内 WYSIWYG 拖拽编辑器**（Slidev 明确没有 GUI 编辑器）是它的独家之处。

关于依赖的立场在 2026-08 变过一次：早先坚持「零依赖、不引入 Node」，后来判断这是把手段当目的了——npm 生态里成熟的东西（KaTeX、highlight.js、mermaid、pptxgenjs）自己重写一遍只会更差且会落后。现在的规矩是**有效依赖**：构建期可以用 Node / Vite / React，但**产物必须仍是单文件、`file://` 可开、离线可用**。Vite 只负责把第三方依赖打成 `dist/deps.js`，HTML 组装仍归 `build.py`（见 §2）。

2026-08 定向吸收了两处别人做得更专业的地方：

- **[PPTist](https://github.com/pipipi-pikachu/PPTist)（Vue3 在线 PPT 编辑器）** — 它的强项是**编辑体验**。吸收了：磁性对齐 + 参考线、屏幕位移按舞台缩放换算、拖动/缩放数字读数、多选 + 对齐 + 等距分布、层级、锁定、方向键微调（§3.7）。**没有**吸收它的画布式元素模型（形状/线条/表格/图表/富文本工具栏/PPTX 导入导出）：那要一个 Vue 运行时和一套自己的元素 schema，和我们「DOM 即真源 + 单文件」的路线正面冲突。
- **[dashi-ppt-skill](https://github.com/chuspeeism/dashi-ppt-skill)（AI agent 出网页 PPT，AGPL-3.0）** — 它的强项是**生成之后怎么改**，以及**版式库的厚度**。吸收了两件事：
  - 每页自带控制台（滑杆/下拉调模块数量、列数、风格内配色、密度、页面重点，§3.8）。
  - **12 主题 × 1020 版式库**（§3.9）。当前落地 theme01 的 84 个版式，由 `tools/dashi-absorb.mjs` 在构建期用 `react-dom/server` 渲染成静态 HTML/CSS，运行时不含 React。来源与裁剪口径见 `vendor/dashi/PROVENANCE.md`。

  > 更正一处旧判断：本节此前写「版式库是内容资产不是引擎能力，不该吸收」，以及「PPTX 导出在它那边是专有组件」。两条都是错的。版式库是**可复用资产**，把它变成引擎能吃的形状正是引擎的活；而上游的 `scripts/export-pptx.mjs` 用的是开源 pptxgenjs，并非专有组件（那是把 Kimi 的 WASM 写出器错记到了 dashi 头上）。PPTX 导出现已自行实现，见 §2 的 `export_deck.mjs`（一页一图，理由同处）。

## 由来与许可

从一篇 AAAI 投稿工作区里抽出的通用部分(2026-08,复制式抽取),原名 RePro Deck。
它曾被用来搭概念图的一个中间版本,但最终进论文的图走的是 HTML + html2pdf 那条路,
所以本仓现在的定位是**讲演**,不是论文制图。

本仓整体按 **AGPL-3.0** 发布（根 `LICENSE`）。这不是随手选的：`vendor/dashi/` 来自
AGPL-3.0 的 dashi-ppt-skill，copyleft 会传染到整个作品。只要那份版式库还在，就无法
退回更宽松的许可；换许可的前提是完整移除它（清单见 `vendor/dashi/PROVENANCE.md`）。

第三方运行时各自许可归其作者：

- [KaTeX](https://github.com/KaTeX/KaTeX) (MIT) 含 woff2 字体
- [highlight.js](https://github.com/highlightjs/highlight.js) (BSD-3-Clause)
- [mermaid](https://github.com/mermaid-js/mermaid) (MIT)
- [pptxgenjs](https://github.com/gitbrent/PptxGenJS) (MIT)，仅 `.pptx` 导出时用
- [dashi-ppt-skill](https://github.com/chuspeeism/dashi-ppt-skill) (**AGPL-3.0**)，见上

`runtime/theme-thu*.css` 是按某高校视觉规范配的主题,换场合请自行替换配色。
