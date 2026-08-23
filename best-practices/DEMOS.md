# 演示页:复杂机制用交互小程序讲,不要用静态图

这是本框架相对 AI PPT 工具**唯一的护城河**:能在页面里让听众看着机制跑一遍。
凡是"三段流水线""窗口滑过去""参数一大一小结果不同""改之前 vs 改之后",都应该
是演示页而不是一张图。默认倾向:**能做成演示的就做成演示**。

硬规范在 `DEMO_STATE.md`(状态必须交给 `LCDemo`,否则演讲者窗口动了投影不动)。
这份只讲**选哪种演示 + 从哪抄**。

## 可运行参照

`example/sections/03-demo.html` —— 步进 + 滑块 + 纯函数派生量,三条铁律各体现一遍。
`python3 build.py --deck example` 打开就能点。要新做一页演示,**从它复制**,改数据和
render 的画法,不要从零写。

真实讲稿里更成熟的四个(`talks/0818-progedit/sections/`):

- `05-locate-ultrax.html` — 选项卡切换(state 只有一个 `tab`)
- `17b-demo-sliding-window.html` — 滑块 + 步进 + 归并结果是纯函数
- `20-demo-program-exec.html` — 按步重放一段程序的执行
- `21-demo-hier-mapping.html` — 逐段点亮 + 装饰性 timer 的正确挂法

## 三种够用的形态

**步进式(step-through)** —— 机制是"一步接一步"时用。state 就一个 `step`,
`render` 按 `step` 决定每个元素的 class。最后一步的按钮改成「重置」,方便返场重讲。

**参数滑块(slider)** —— 想说明"这个数调大调小结果不同"时用。滑块是**受控组件**:
真相在 `state.thr`,`render` 里回写 `input.value`;不要读 `input.value` 当真相,
否则远端窗口同步过来画面不对。

**前后对照(before/after)** —— 想说明"改动本身"时用。同一段内容两份,用一个
`state.side` 或一个位置百分比切换/擦除。比左右并排两张截图强得多,因为观众的眼睛
不用来回扫。

## 做的时候容易踩的四件事

1. **事件处理器第一行 `e.stopPropagation()`**。忘了这行,点按钮会冒泡到引擎被当成
   "点空白翻页",演示刚开始就翻页走了。
2. **`render` 幂等**:用 `classList.toggle(cls, 条件)` 或者先清空再重画,不要累积
   `add`。远端同步过来的是完整 state,靠"上一帧画成什么"的逻辑一定错。
3. **派生量不进 state**:能算的现算。存了就有两份真相,迟早对不上。
4. **别自建防重入**(`if (window.__fooInit) return`):`LCDemo` 本身幂等。

## 与讲法的配合

演示页天然是聚焦式讲法(`fragments = "spotlight"`)的好搭子:一进页全貌就在,
讲者按自己的节奏点。演示页里的按钮**不要**依赖 fragment 步数——那是两套推进逻辑,
现场一定打架。

## 自检

```bash
python3 build.py --deck <deck>
python3 qa_smoke.py --deck <deck>     # 0 JS error 是底线
```

双窗口手测:开两个窗口(一个用 `#audience`),在 A 点几步,B 应立刻同帧;刷新 B,
B 应**追上** A 的当前状态而不是回到第 0 步。追不上就是状态漏在了闭包里。
