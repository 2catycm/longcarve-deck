# 幻灯片内交互演示的状态规范（LCDemo）

> 给**未来做动画的 AI agent** 看的一页规范。做交互演示的 slide 只有一条硬要求:
> **状态不许活在闭包里, 必须交给 `LCDemo`。** 照做, 演讲者/观众双窗口同步就是免费的。

## 为什么有这条规范

deck 的演讲者视图和观众窗口是两个独立的 window, 靠一条 BroadcastChannel 同步。
引擎同步的是它自己知道的东西: 页码 `idx`、fragment 步 `fragStep`、主题、激光、
聚光灯、引文卡、图片卡、放大镜。

一个手写的演示如果把"现在第几步"存在闭包变量 `var step = 0` 里, 这个变量对引擎
是不可见的 —— 演讲者点了按钮, 只有他自己那个 window 的 DOM 变了, 投影出去的画面
一动不动。这不是同步逻辑有 bug, 是**状态根本不在任何可同步的容器里**。

所以规范不是"记得同步一下", 而是"没有地方可以放不同步的状态"。

## 组件

`runtime/demo.js`(由 `build.py` 作为 classic script 内联在 sections **之前**,
所以 slide 里的 `<script>` 可以直接调用)。它自己开一条 `lcdeck-demo::<deckId>`
频道, 与 `deck.js` 的 `lcdeck::<deckId>` 并行, 互不解析对方的消息。

```js
LCDemo('<slide 的 id>', {
  state:  { /* 初始状态: 只放 JSON 值 */ },
  render: function (root, s, api) { /* 纯函数: 只读 s, 只写 DOM */ },
  wire:   function (root, api)    { /* 只绑一次事件: 只调 api.set / api.reset */ }
});
```

- `api.set(patch)` — 合并 → 重绘 → 广播。**改状态的唯一入口。**
- `api.reset()` — 回到初始 state 并广播。
- `api.state` — 当前状态(读)。**不要直接赋值字段**, 那样不会重绘也不会广播。
- 远端来的状态: 组件替换 `api.state` 后调 `render`, 期间广播被抑制, 不会回环。
- 晚开的窗口启动时发一次 `demoask`, 已经动过的窗口把当前状态回给它 —— 中途打开
  投影窗也能对上。

## 三条铁律

1. **所有会变的东西都进 `state`, 且必须 JSON 可序列化**(数字/字符串/布尔/数组/
   纯对象)。DOM 节点、函数、`Map`、闭包计数器、`Date` 对象一律不行 —— 它们过不了
   `JSON.stringify`, 也就过不了那条频道。
2. **`render` 必须是幂等全量重绘**: 同一个 `state` 必须画出同一个画面, 且不依赖
   "上一帧画成了什么"。累积式的 `classList.add` 要么先清干净再重放, 要么改成
   `classList.toggle(cls, 条件)`。
3. **事件处理器只改状态, 不改 DOM**。并且第一行永远是 `e.stopPropagation()` ——
   否则点击冒泡到引擎会被当成"点空白翻页"。

## 派生量不进 state

能从状态算出来的东西一律现算, 不要存。例: 滑窗演示的 state 是
`{win, size, ov, ra}`, 归并后的全局程序 `kept` 是它们的纯函数, 每次 render 重算。
如果把 `kept` 也存进 state, 就有了两份真相, 迟早对不上。

## 装饰性动画的例外

由 `render` 自己起的、**终态完全由 state 决定**的短动画(淡入、逐条点亮、CSS
transition)不必进 state: 两端各播一遍, 收敛到同一帧。但要在 render 开头撤掉上一
帧留下的 timer(把它们挂在 `api._timers` 上), 否则快速连点会让两帧动画打架。

反过来, 只要动画的**终态取决于用户后续操作**(暂停在哪、播到第几帧才停), 那就是
状态, 必须进 `state`。

## 反模式清单

| 不要 | 改成 |
| --- | --- |
| `var step = 0` + `step++` | `api.set({step: api.state.step + 1})` |
| `if (window.__fooInit) return` 自建防重入 | `LCDemo` 本身幂等, 重复 define 不重复绑事件 |
| `el.classList.add('on')` 直接在事件里改 DOM | 状态里加字段, 由 `render` 决定 class |
| 读 `input.value` 当真相 | 值来自 state, `render` 里回写 `input.value`(受控组件) |
| `while (cur <= target) runNext()` 靠重复调用推进 | 直接 `api.set({cur: target + 1})` |
| 状态存 DOM 属性(`dataset.on`)再读回来 | 存在 state; `dataset` 只作为 render 的输出 |

`dataset` 的唯一正当用途: `render` 把**派生出来的界限**写给 wire 用, 例如
`root.dataset.swN = ws.length` 让"下一窗"知道上界。真相仍在 state。

## 自检

```bash
python3 build.py --deck <deck>      # demo.js 会内联在 sections 之前
python3 qa_smoke.py --deck <deck>   # 0 JS error 是底线
```

双窗口手测: 开两个窗口(其中一个可以是 `#audience`), 在 A 里点几步, B 应当立刻画出
同一帧; 然后刷新 B, B 应当**追上** A 的当前状态而不是回到第 0 步。

已按本规范改造的样例(可直接抄): `talks/0818-progedit/sections/` 里的
`05-locate-ultrax.html`(选项卡)、`17b-demo-sliding-window.html`(滑块 + 步进 +
纯函数派生)、`20-demo-program-exec.html`(步数重放)、`21-demo-hier-mapping.html`
(步进 + 装饰 timer)。
