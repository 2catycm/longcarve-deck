/* ===========================================================================
 * LCDemo — 幻灯片内交互演示的「唯一状态源」组件
 * ===========================================================================
 * 为什么存在
 * ----------
 * 幻灯片里手写的 JS 演示(点按钮推进、拖滑块、分步动画)天生是**本地**的:
 * 状态活在闭包变量里, 事件只改本窗口的 DOM。于是演讲者点了"下一步", 投影
 * 给观众的那个窗口毫无反应 —— 翻页同步得再好也救不了, 因为翻页同步的是
 * `idx/fragStep`, 而演示的状态根本没进过任何可同步的容器。
 *
 * LCDemo 把这件事翻过来: 演示不许有闭包状态, 只许有一个 JSON 状态对象。
 * 组件负责 (a) 状态变更 → 重绘, (b) 状态变更 → 广播, (c) 收到远端状态 →
 * 重绘且不回广播。演示作者只要写一个纯函数 render(root, state), 同步就是
 * 免费的副产品。
 *
 * 用法(演示作者只需要看这段)
 * --------------------------
 *   在 slide 的 <script> 里(注意: 这段注释里不能出现真正的结束标签, 否则内联时
 *   会把包住本文件的那个 script 提前关掉 —— 下面用 [script] 代指标签):
 *
 *   <section class="slide" id="demo-foo"> … [script]
 *   LCDemo('demo-foo', {
 *     state: { step: 0, speed: 2, on: false },      // 只放 JSON 值
 *     render: function (root, s) {                  // 纯函数: 只读 s, 只写 DOM
 *       root.querySelector('#lbl').textContent = '第 ' + s.step + ' 步';
 *     },
 *     wire: function (root, api) {                  // 只绑一次事件
 *       root.querySelector('#next').addEventListener('click', function (e) {
 *         e.stopPropagation();                      // 别让点击冒泡去翻页
 *         api.set({ step: api.state.step + 1 });    // 唯一的改状态方式
 *       });
 *     }
 *   });
 *   [/script]</section>
 *
 * 三条铁律
 *   1. 所有会变的东西都进 state, 且必须 JSON 可序列化(数字/字符串/布尔/
 *      数组/纯对象)。DOM 节点、函数、Map、闭包计数器一律不行。
 *   2. render 必须是**幂等全量重绘**: 给同一个 state 必须画出同一个画面,
 *      而且不依赖"上一帧画了什么"。累积式的 classList.add 要配对清理。
 *   3. 事件处理器只调 api.set() / api.reset(), 不直接改 DOM、不直接改
 *      api.state 里的字段。
 *
 * 允许的例外: 纯装饰性的、由 render 自己起的短动画(setTimeout 淡入之类)不
 * 必进 state —— 它由 state 决定、会自己收敛, 两端各自播一遍结果相同。但凡
 * 动画的**终态**取决于用户后续操作, 那就是状态, 必须进 state。
 *
 * 传输
 * ----
 * 自己的一条频道 `lcdeck-demo::<deckId>`(BroadcastChannel + localStorage 兜
 * 底), 与 deck.js 的 `lcdeck::<deckId>` 并行, 互不解析对方的消息。
 *   { src, t, type:'demo',    id, state }   状态快照
 *   { src, t, type:'demoask', id }          新窗口进来问一句"现在什么状态"
 * demoask 只有**状态已偏离初值**的窗口才回答, 所以两个窗口同时启动时不会
 * 互相拿初值把对方拍回去。
 *
 * 调试/验证钩子: LCDemo.get(id) → api, LCDemo.ids(), LCDemo.__apply(payload)
 * ======================================================================== */
(function () {
  'use strict';
  if (window.LCDemo) return;

  var DECK_ID = document.documentElement.dataset.deckId || 'deck';
  var CH = 'lcdeck-demo::' + DECK_ID;
  var LS_KEY = 'lcdeck-demo-sync::' + DECK_ID;
  var SRC = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var reg = {};                 // id → api
  var applying = false;         // 正在应用远端状态: 期间 set() 不广播

  var bc = null;
  try { bc = ('BroadcastChannel' in window) ? new BroadcastChannel(CH) : null; }
  catch (_) { bc = null; }

  function clone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (_) { return {}; } }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  function post(msg) {
    if (applying) return;
    var payload = JSON.stringify({ src: SRC, t: Date.now(), type: msg.type, id: msg.id, state: msg.state });
    if (bc) { try { bc.postMessage(payload); } catch (_) {} }
    try { localStorage.setItem(LS_KEY, payload); } catch (_) {}
  }

  function apply(payload) {
    var d; try { d = JSON.parse(payload); } catch (_) { return; }
    if (!d || d.src === SRC || !d.id) return;          // 忽略自己的回声
    var api = reg[d.id];
    if (!api) return;                                  // 这一页的演示还没注册(或本窗口没这页)
    if (d.type === 'demoask') {
      // 只有"已经动过"的窗口才应答, 免得启动竞态互相清零
      if (!same(api.state, api.initial)) post({ type: 'demo', id: d.id, state: clone(api.state) });
      return;
    }
    if (d.type !== 'demo' || !d.state) return;
    if (same(api.state, d.state)) return;
    applying = true;
    try { api.state = clone(d.state); api.paint(); } finally { applying = false; }
  }

  if (bc) bc.onmessage = function (e) { apply(e.data); };
  window.addEventListener('storage', function (e) {
    if (e.key === LS_KEY && e.newValue) apply(e.newValue);
  });

  function define(id, spec) {
    if (!id || !spec || typeof spec.render !== 'function') return null;
    if (reg[id]) return reg[id];                       // 幂等: 重复 define 不重复绑事件
    var initial = clone(spec.state || {});
    var api = {
      id: id,
      root: null,
      initial: initial,
      state: clone(initial),
      // 只重绘, 不广播 —— 远端应用与首帧都走这里
      paint: function () {
        if (!api.root) return;
        try { spec.render(api.root, api.state, api); }
        catch (err) { console.error('[LCDemo:' + id + '] render failed', err); }
      },
      // 演示作者改状态的唯一入口: 合并 → 重绘 → 广播
      set: function (patch) {
        if (patch) Object.assign(api.state, clone(patch));
        api.paint();
        post({ type: 'demo', id: id, state: clone(api.state) });
      },
      reset: function () { api.state = clone(initial); api.paint(); post({ type: 'demo', id: id, state: clone(api.state) }); },
      get: function (k) { return api.state[k]; }
    };
    reg[id] = api;

    function boot() {
      api.root = document.getElementById(id);
      if (!api.root) { console.warn('[LCDemo:' + id + '] no element with that id'); return; }
      if (typeof spec.wire === 'function') {
        try { spec.wire(api.root, api); }
        catch (err) { console.error('[LCDemo:' + id + '] wire failed', err); }
      }
      api.paint();
      post({ type: 'demoask', id: id });               // 晚进来的窗口向已有窗口要当前状态
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
    return api;
  }

  window.LCDemo = define;
  define.get = function (id) { return reg[id] || null; };
  define.ids = function () { return Object.keys(reg); };
  define.__apply = apply;                              // headless 验证用: 模拟对端消息
})();
