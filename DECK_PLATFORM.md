# LongCarve Deck 平台协议 v2

> 这份文档回答一个问题：Deck 为什么不是「又一个 HTML 幻灯片模板」，以及它怎样和
> Board 共用同一套插件生态，而不长成第二个应用商店。

## 1. 不可退让的设计约束

1. **人和 agent 编辑同一份文档。** 权威形态是语义 HTML：`section.slide` + 真标题 +
   真列表 + 真代码 + `aside.notes`。不是截图，不是 JSON 画布，也不是只能由某个
   框架重新生成的虚拟 DOM。
2. **AI 写的 HTML/JS 必须可局部接管。** 自由块保留原始 HTML/Markdown；Studio 的
   拖动、缩放、图层、锁定、复制只改位置与包裹层，不重写块内代码。
3. **工业级演讲面。** 演讲者模式、激光笔、聚光灯、计时器、批注、键盘导航、深链、
   导出，是引擎能力，不是「让 agent 自己写一段 JS」。
4. **单文件、离线、`file://` 可开。** 构建期可以有 Node/Vite，产物必须是一个
   HTML；运行时不依赖 CDN、后端或登录。
5. **Deck 不拥有第二个插件商店。** 主题、模板、版式、动画、导出器与 Board 的
   UI/HTTP/CLI 插件共用项目根目录的 `plugins/catalog.json` 和每个插件根目录的
   `longcarve-plugin.json`。安装面不同，注册表相同。

## 2. 统一插件注册表

项目根目录：

```text
<project>/
├── plugins/
│   └── catalog.json          # 唯一商店：Board 与 Deck 都读它
├── longcarve/                # vendored/pinned 插件副本
│   ├── board/
│   └── deck/
└── talks/my-talk/            # 一个 deck
    ├── deck.toml
    ├── sections/*.html
    └── index.html            # build.py 产物
```

`plugins/catalog.json` 的每条 entry 至少包含：

```json
{
  "id": "deck",
  "title": "登壇 · Deck",
  "repository": "2catycm/longcarve-deck",
  "revision": "<commit-or-tag>",
  "path": "longcarve/deck",
  "capabilities": ["幻灯片", "导出"]
}
```

插件根目录的 `longcarve-plugin.json` 用 `provides` 声明安装面。Board 认识的
`ui.nav` / `ui.entry` / `http.openapi` / `cli` / `python` / `mcp` 保持不变；
Deck 新增 `provides.deck`，两者可以在同一个 manifest 里共存：

```json
{
  "schema_version": 1,
  "id": "my-animations",
  "title": "动效包",
  "provides": {
    "deck": {
      "schema": 1,
      "themes": [
        {"id": "atlas-2", "title": "Atlas 2", "css": "themes/atlas-2.css"}
      ],
      "templates": [
        {"id": "big-stat", "title": "大数字", "html": "templates/big-stat.html"}
      ],
      "blocks": [
        {"id": "counter", "title": "计数器", "html": "blocks/counter.html"}
      ],
      "storage": {
        "default": "file",
        "optional": [
          {"adapter": "plugin-data", "endpoint": "/api/plugins/deck/data/", "local_cache": true},
          {"adapter": "board-card", "card_kind": "doc",
           "card_metadata": {"deck_asset": true}, "visible_by_default": false}
        ]
      }
    },
    "ui": {"nav": [{"label": "动效包", "path": "/plugins/anim"}]}
  }
}
```

### 发现顺序

`build.py` 的 `discover_deck_plugins(deck_dir)`：

1. 先读引擎自带的 `longcarve-plugin.json`（`source: builtin`），保证任何机器上
   裸引擎也能构建；
2. 从 deck 目录向上找最近的 `plugins/catalog.json`，只读已安装且 `path` 存在的
   entry；
3. 只消费 `provides.deck`，按插件 `id` 去重，内置优先；
4. 第三方主题 CSS 追加到 `<style id="deck-plugin-themes">`；模板/版式 HTML 写入
   `<script type="application/json" id="deck-plugin-registry">`，供 Studio 渲染；
5. 缺文件只 warning，不让 deck 构建失败。离线优先高于「插件必须全在」。

这就是「自动发现」的边界：**构建期不联网**。在线搜索/安装属于 Board 的插件
商店（catalog 的 `repository` / `revision`），Deck 只消费安装结果。这样同一个
deck 在没网的答辩现场仍然能打开。

## 3. Studio：编辑壳，不是第二个编辑器

`runtime/studio.js` 是 `editor.js` 之上的适配层：

- 左栏缩略图是真实 slide 的克隆，只用于预览与拖拽排序；`liveSlides()` 会排除
  `#lc-studio` 内的克隆，避免缩略图污染文档模型。
- 右栏「设计 / 插入 / 备注 / 检查」直接调用编辑器的 `applyTheme()`、
  `setSlideLayout()`、`insertSlideNode()`、`notesModel()`、`save()`，不另造状态。
- `#lc-studio` 本身 `pointer-events:none`，只有面板接收事件；舞台点击仍然落到
  slide，所以拖动块、双击改字、框选都不受影响。
- 旧浮动工具栏、旧 filmstrip、旧 `#deck-knobs` 在 Studio 模式下隐藏；旋钮改为
  右栏内联滑杆，不再盖住舞台。
- 演讲模式与导出 HTML 完全不包含 Studio DOM（`data-editor-chrome`）。

命名版式与模板都走同一套 `layout-*` / `section.slide` 契约，因此 Markdown
转换器、插件模板和手写 HTML 可以混用。

## 4. 存储：文件权威，Board 是可选同步面

Deck 的默认存储仍是文件：

```text
deck.toml + sections/*.html + index.html + edits.json
```

`edits.json` 是构建读取的权威副本；`build.py` 在构建时把它烘焙进 `index.html`。
Board 不是替代品，而是跨设备、跨 agent 的可选同步面。`serve.py` 提供三种模式：

| 模式 | 写到哪里 | 说明 |
| --- | --- | --- |
| `file`（默认） | `<deck>/<path>` | 与旧行为完全一致；`file://` 也能用 |
| `plugin-data` | Board `/api/plugins/deck/data/<path>` | 同时保留本地缓存；离线自动回退 |
| `board-card` | `plugin-data` + 一张隐藏索引卡 | 卡是 `kind: doc` + `deck_asset: true` 元数据，不是新枚举 |

端点：

```text
GET    /api/deck/storage            当前模式、Board 地址、可用模式
PUT    /api/deck/storage            {"mode":"file|plugin-data|board-card"}，写 .deck-storage.json
GET    /api/deck/assets/<path>      读资产（远端优先，404/离线回退本地缓存）
PUT    /api/deck/assets/<path>      写资产（8 MiB，Board 写失败时回退本地）
DELETE /api/deck/assets/<path>      删资产（Board 数据面 DELETE；本地缓存同步删除）
```

约定：

- 文件始终是权威副本；Board 数据面是同步目标，不是唯一副本。切换模式不迁移、
  不删除本地文件。
- `plugin-data` 写入返回 `sha256`；Deck 用它做 `content_hash` 去重与漂移检测。
- `board-card` 只建**索引卡**：`kind: doc`、`gtd: someday`、`deck_asset: true`
  元数据；二进制仍走 `plugin-data`。Board 目前没有 `deck_asset` 枚举，不伪造。
- `source_path` 指回仓库文件；卡默认不在任务视图出现，只通过 Board 搜索/资产
  视图出现。不是所有配置都进卡：`deck.toml`、主题、构建参数仍留在文件里。
- Board 离线时 `PUT` 返回 `{ok:true, fallback:"file"}`，编辑器显示“已写本地缓存”；
  下次保存重试远端。`GET` 在远端 404/离线时回退本地缓存，并带 `X-Deck-Cache: local`。
- 删除后索引卡保留为审计记录（正文标记 deleted）；数据面文件已删除。

`serve.py` 读取 `--storage` / `LC_DECK_STORAGE` / `<deck>/.deck-storage.json`，
默认 `file`；`--board-api` / `LC_BOARD_API` / 项目 `.board_runtime.json` 解析
Board 地址，`--board-token` / `LC_BOARD_TOKEN` 只在服务端转发，不写进 deck。

## 5. 事件与插件通信

Deck 暴露一个最小的 `postMessage` / DOM CustomEvent 总线，命名空间为
`lc.deck`：

```text
lc.deck.slide.change      { deckId, index, sid }
lc.deck.selection.change  { deckId, sid, blockId, type }
lc.deck.theme.change      { deckId, theme }
lc.deck.asset.insert      { deckId, sid, assetId, assetType }
lc.deck.export.request    { deckId, format }
```

Board 侧对应 `lc.board.*`。跨插件通信的规则：

- 同一页面内用 `window.dispatchEvent(new CustomEvent(...))`；
- 跨 iframe 用 `postMessage`，`targetOrigin` 必须显式，不接 `*`；
- 事件只传 ID 与最小 payload，资产内容走存储 adapter；
- 插件不得假设另一个插件一定存在；没有监听者时事件静默失败。

本版只实现了 Studio 生命周期钩子（`window.__lcDeckStudio`）和 manifest 的
`events` 声明；完整总线与 Board 桥接是下一张卡。

## 6. Markdown ↔ Deck

`tools/deck_md.py` 是明确**有损**的桥：

```bash
# Markdown -> deck source（可选立即 build）
python3 tools/deck_md.py from-md talk.md --out talks/my-talk --build

# 已构建 deck -> Markdown
python3 tools/deck_md.py to-md talks/my-talk --out talk.md
```

保留：标题、段落、有序/无序列表、引用、围栏代码、图片、页边界、`<!-- layout: ... -->`、
`<!-- notes: ... -->`、`{{cite: ...}}` 与简单行内强调。

丢失：自由定位 HTML/JS 块、事件处理器、fragment/动画、knob 状态、任意
`data-*` 钩子、嵌入组件。`to-md` 在文件头写注释，避免把转换结果误当成原作。

这条桥的定位是「简单叙事稿」的快速入口/出口，不是 Deck 的权威格式。需要局部
交互、动画或自由排版时，回到 `sections/*.html` 与 Studio。

## 7. 导出

- **HTML**：`exportHtml()` 生成 standalone 文件；Studio 不进入产物。
- **PDF**：浏览器打印或 `export_deck.mjs`（一页一图）。
- **PPTX**：`export_deck.mjs` 用 `pptxgenjs`，一页一图。它是 CLI 能力，不在
  浏览器里假装可离线生成；Studio 的导出菜单会复制命令并说明。
- **edits.json**：只存编辑补丁（主题、版式、自由块、knob、备注），可导入恢复；
  与源 HTML 分离，避免把编辑器状态写回内容文件。

## 8. 本版状态与下一张卡

已实现：

- Atlas 纸本主题、12 个语义模板、5 个命名版式；
- Studio 三栏壳、缩略图排序/复制/删除、命令面板、导出菜单、浮动块工具条、
  右栏内联旋钮、备注同步；
- `longcarve-plugin.json` 的 `provides.deck`；`build.py` 从项目 catalog 发现
  已安装插件并注入主题/模板；
- `tools/deck_md.py` 的 Markdown 双向有损转换；
- `serve.py` + `deck_store.py` 的 file / plugin-data / board-card 三后端，
  `DELETE /api/deck/assets/*` 与离线回退；
- Studio 右栏“存储 · 本 deck”切换器；QA 增加 Studio shell / 缩略图计数 / 旋钮检查。

下一张卡（不假装已完成）：

- Board 侧 `deck_asset` 卡片 adapter 与默认隐藏视图；
- 插件在线搜索/安装（复用 Board 商店，不另建 registry）；
- 动画引擎/导出器插件的显式 JS 沙箱与签名策略；
- PPTX 浏览器按钮与构建队列；
- Markdown 往返的 stable-id 与更多块类型。
