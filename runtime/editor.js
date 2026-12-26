// 登壇 Dengtan (LongCarve Deck) — in-browser EDIT MODE (runs alongside deck.js).
// Vanilla ES module, ZERO deps, file:// safe (no fetch / CORS / network).
//
// Maps 1:1 to presenter/doc/技术需求.md:
//   编辑模式 (edit mode):
//     · 分页面     — filmstrip sidebar: add / delete / duplicate / drag-reorder slides
//     · markdown   — "＋Markdown" block; type/paste raw markdown, live-rendered
//     · 拖拽       — drag markdown / image / html blocks to any position (pointer events)
//     · 粘贴图片   — clipboard image -> FileReader -> data-URL <img> block, draggable
//     · 局部html块 — "＋HTML" block; textarea injected as innerHTML (AI animations/demos)
//   演示模式 (present mode): deck.js paginates; present looks identical when edit is off.
//   可被 AI 编辑: everything is plain data-URL/markdown/HTML string in localStorage + JSON.
//   本机/异地可运行: pure static file, export a self-contained present-only .html.
//
// -------------------------------------------------------------------------
// IMPORTANT — load order: build.py inlines THIS module BEFORE deck.js, so the
// structural slide reconstruction below runs first and deck.js then captures
// the final <section class="slide"> set (correct nav + counter).
// -------------------------------------------------------------------------
//
// PERSISTENCE SCHEMA  (localStorage key = "lcdeck-edits::" + <deck.id>)
// JSON value:
//   {
//     "version": 2,
//     "deckTitle": "<stable deck id (title-slide h1)>",
//     "theme": "" | "longcarve" | "longcarve2" | "thu" | "thu-dark" | "minimal",  // persisted theme
//     "order":  ["<sid>", ...] | undefined,  // full slide order; undefined = natural
//     "created": { "<sid>": "<outerHTML>" }, // HTML for NEW / DUPLICATED slides only
//     "slides": {                            // per-slide edits, keyed by STABLE sid
//       "<sid>": {
//         "layout": "default"|"two-cols"|"image-right"|… // named semantic layout
//         "texts":  { "<eid>": "<innerHTML override>" },  // inline contenteditable edits
//         "blocks": [                                       // free-layout blocks
//           { "id","type":"markdown|image|html", "content"|"src",
//             "x","y","w","h" }
//         ]
//       }
//     }
//   }
// Stable ids:
//   · built slides (from build.py) get data-sid = "b0","b1",… by initial DOM order.
//   · new/duplicated slides get data-sid = "n<base36>"; their HTML lives in `created`.
//   · text elements get data-eid = "<sid>:<n>" (n = order within the slide).
// Deleting a built slide = it is simply omitted from `order`.
// All persistence is AUTOMATIC (debounced), keyed by deck title — no manual save.

// ===========================================================================
// 0. Stable deck identity + store load
// ===========================================================================
// DECK_ID comes from <html data-deck-id="…"> (build.py writes deck.toml's
// deck.id). It is the storage namespace, so it must NOT change when the title
// slide is reworded — that would orphan every edit. The h1 slug is only a
// fallback for hand-written index.html files predating deck.toml.
const DECK_ID = (() => {
  const attr = (document.documentElement.dataset.deckId || '').trim();
  if (attr) return attr;
  const h1 = document.querySelector('.slide.title h1');
  return (h1 ? h1.textContent : 'deck').trim().replace(/\s+/g, '-').slice(0, 80);
})();
const DECK_TITLE = (() => {
  const h1 = document.querySelector('.slide.title h1');
  return (h1 ? h1.textContent : DECK_ID).trim().replace(/\s+/g, ' ').slice(0, 120);
})();
// Backlink sent with 批注: the browser knows where this deck is actually served.
// file:// has origin "null"; the card then keeps the anchor but has no URL.
const DECK_URL = (() => {
  try {
    if (location.protocol === 'file:' || !location.origin || location.origin === 'null') return '';
    return location.origin + location.pathname;
  } catch (_) { return ''; }
})();
const LS_KEY = 'lcdeck-edits::' + DECK_ID;
const RESUME_KEY = 'lcdeck-resume-edit';   // sessionStorage flag to re-enter edit after reload

function emptyStore() {
  // `feedback` holds 批注手指 remarks: one entry per human note, each carrying the
  // component address (sid + child-index path) and the board card id it became.
  return { version: 2, deckId: DECK_ID, deckTitle: DECK_TITLE, theme: '', order: undefined, created: {}, slides: {}, feedback: [] };
}

let store = emptyStore();
let hadLocalStore = false;
try {
  const raw = localStorage.getItem(LS_KEY);
  if (raw) { store = Object.assign(emptyStore(), JSON.parse(raw)); hadLocalStore = true; }
} catch (err) { console.warn('[editor] load failed, starting fresh:', err); }
// Baked edits: build.py inlines deck/edits.json as <script id="deck-baked-edits"
// type="application/json">. They seed the store when there is no localStorage copy
// (e.g. a fresh headless-Chrome profile during PDF/PNG export) and WIN over
// localStorage when strictly newer (savedAt) — e.g. the file was edited on disk.
try {
  const baked = document.getElementById('deck-baked-edits');
  const rawBaked = baked ? baked.textContent.trim() : '';
  if (rawBaked) {
    const b = JSON.parse(rawBaked);
    if (b && typeof b === 'object' && (b.deckId ? b.deckId === DECK_ID : b.deckTitle === DECK_TITLE) &&
        (!hadLocalStore || (b.savedAt || 0) > (store.savedAt || 0))) {
      store = Object.assign(emptyStore(), b);
      console.info('[editor] using baked edits (savedAt=%s)', new Date(b.savedAt || 0).toISOString());
    }
  }
} catch (err) { console.warn('[editor] baked edits ignored:', err); }
store.created ||= {};
store.slides ||= {};

let saveTimer = null;
let suppressHistory = false;            // true while restoring an undo/redo snapshot (no re-record)
function save() {                       // debounced automatic persistence
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    store.savedAt = Date.now();
    try { localStorage.setItem(LS_KEY, JSON.stringify(store)); }
    catch (err) { console.warn('[editor] save failed:', err); }
    pushToDisk();
    if (!suppressHistory) recordHistory();   // one coalesced history entry per settled change
    notifyDeckChanged();
  }, 200);
}
function saveNow() {
  clearTimeout(saveTimer);
  store.savedAt = Date.now();
  try { localStorage.setItem(LS_KEY, JSON.stringify(store)); }
  catch (err) { console.warn('[editor] save failed:', err); }
  pushToDisk();
  if (!suppressHistory) recordHistory();     // discrete op -> immediate history entry
  notifyDeckChanged();
}
function notifyDeckChanged() {
  try { document.dispatchEvent(new CustomEvent('lc-deck-changed')); } catch (_) {}
}

// ---------------------------------------------------------------------------
// Disk persistence: when the deck is served by serve.py (http://), every save is
// also PUT to /__save_edits__ which writes deck/edits.json next to index.html.
// build.py bakes that file back into index.html, so headless PDF/PNG export (a
// fresh browser profile with empty localStorage) still sees the user's edits.
// On file:// there is no server: edits stay in localStorage only (indicator).
// ---------------------------------------------------------------------------
const HTTP_SERVED = /^https?:$/.test(location.protocol);
let diskState = HTTP_SERVED ? 'idle' : 'local';   // idle|saving|saved|error|local
let diskTimer = null;
function setDiskState(s) {
  diskState = s;
  renderDiskDot();
  if (typeof window.__lcDeckStudio?.saveStateChanged === 'function') window.__lcDeckStudio.saveStateChanged();
}
function renderDiskDot() {
  if (!toolbar || !toolbar._diskDot) return;
  const [txt, color] = {
    local:  ['仅浏览器缓存 (file:// 未写盘)', '#9aa7bd'],
    idle:   ['已连接 serve.py',               '#9aa7bd'],
    saving: ['写盘…',                         '#f0b429'],
    saved:    ['✓ 已写盘 edits.json',           '#34d399'],
    fallback: ['⚠ Board 离线，已写本地缓存',        '#f0b429'],
    error:    ['✗ 写盘失败 (serve.py 未运行?)', '#f87171'],
  }[diskState] || ['', '#9aa7bd'];
  toolbar._diskDot.textContent = txt;
  toolbar._diskDot.style.color = color;
}
function pushToDisk() {
  if (!HTTP_SERVED) return;
  clearTimeout(diskTimer);
  setDiskState('saving');
  diskTimer = setTimeout(() => {
    fetch('__save_edits__', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(store),
    }).then(async (r) => {
      if (!r.ok) { setDiskState('error'); return; }
      let info = null;
      try { info = await r.json(); } catch (_) {}
      // Board 数据面离线时 serve.py 会把编辑写回本地缓存，并返回
      // {ok:true, fallback:"file"}。这不是失败，必须让作者看见“已写本地”。
      setDiskState(info && info.fallback ? 'fallback' : 'saved');
    }).catch(() => setDiskState('error'));
  }, 300);
}

// ===========================================================================
// 1. Slide identity + STRUCTURAL reconstruction (runs before deck.js captures)
// ===========================================================================
// Slides are direct children of <body> (build.py). We keep them there and, when
// a persisted order exists, physically reorder / add / remove DOM nodes so that
// document.querySelectorAll('section.slide') (used by deck.js) is authoritative.

function liveSlides() {
  // Studio thumbnails are live clones inside #lc-studio; they must never enter
  // the document model (otherwise slide counts multiply on every sync).
  return Array.from(document.querySelectorAll('section.slide'))
    .filter((s) => !s.closest('#lc-studio'));
}
const sidOf = (slide) => slide.dataset.sid;

// Insert a slide node into the body just before the first <script> (keeps slides
// grouped ahead of the runtime scripts; DOM order = navigation order).
function slideAnchor() { return document.querySelector('body > script'); }

function nodeFromHTML(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  const node = tpl.content.querySelector('section.slide');
  return node ? document.importNode(node, true) : null;
}

const pristineSlideHtml = new Map();
(function reconstructStructure() {
  // 1a. Assign stable ids to freshly-built slides (by their natural DOM order).
  const built = liveSlides();
  built.forEach((s, i) => {
    if (!s.dataset.sid) s.dataset.sid = 'b' + i;
    pristineSlideHtml.set(s.dataset.sid, cleanSlideOuterHTML(s, s.dataset.sid));
  });
  const builtBySid = new Map(built.map((s) => [s.dataset.sid, s]));

  // 1b. If a persisted order exists, materialise it. Otherwise leave natural order
  //     (order is initialised lazily when the first structural edit happens).
  if (Array.isArray(store.order) && store.order.length) {
    const anchor = slideAnchor();
    const desired = [];
    for (const sid of store.order) {
      let node = builtBySid.get(sid);
      if (!node && store.created[sid]) {
        node = nodeFromHTML(store.created[sid]);
        if (node) node.dataset.sid = sid;
      }
      if (node) desired.push(node);
    }
    if (desired.length) {
      // Remove built slides that are no longer referenced (deleted).
      const keep = new Set(desired);
      built.forEach((s) => { if (!keep.has(s)) s.remove(); });
      // Re-insert every desired slide in order, just before the scripts.
      desired.forEach((node) => document.body.insertBefore(node, anchor));
      // Present-mode 'active' must live on exactly one slide (deck.js re-renders anyway).
      desired.forEach((n, i) => n.classList.toggle('active', i === 0 && n.classList.contains('title')));
    }
  }
})();

// Authoritative live list AFTER reconstruction (deck.js will capture the same set).
let slides = liveSlides();
if (!slides.length) console.warn('[editor] no slides; editor idle');

function ensureOrder() {                 // snapshot live DOM order into the store
  store.order = liveSlides().map(sidOf);
  return store.order;
}
function slideStoreBySid(sid) {
  if (!store.slides[sid]) store.slides[sid] = { texts: {}, blocks: [] };
  const s = store.slides[sid];
  s.texts ||= {}; s.blocks ||= [];
  return s;
}

// ---------------------------------------------------------------------------
// Named semantic layouts (Slidev-style). The choice is a single class
// `layout-<name>` on the slide element (styled by runtime/x-layouts.css). It
// lives on the DOM node -> survives present + standalone export automatically.
// ---------------------------------------------------------------------------
const LAYOUTS = [
  ['default', '默认 Default'], ['two-cols', '双栏 Two-cols'],
  ['three-cols', '三栏 Three-cols'], ['image-left', '图左 Image-left'],
  ['image-right', '图右 Image-right'], ['center', '居中 Center'],
  ['quote', '引用 Quote'], ['section', '章节 Section'],
  ['statement', '声明 Statement'], ['cover', '封面 Cover'],
  ['agenda', '议程 Agenda'], ['timeline', '时间线 Timeline'],
  ['compare', '对比 Compare'], ['stat', '数字 Stat'],
];
const LAYOUT_NAMES = LAYOUTS.map((l) => l[0]);
function layoutOf(slide) {                // current layout class on a slide element
  for (const n of LAYOUT_NAMES) if (n !== 'default' && slide.classList.contains('layout-' + n)) return n;
  return 'default';
}
function applyLayoutClass(slide, layout) {  // remove any layout-* then add the chosen one
  LAYOUT_NAMES.forEach((n) => slide.classList.remove('layout-' + n));
  slide.classList.add('layout-' + (layout || 'default'));
}
function applyLayouts() {                  // boot/restore: apply each slide's persisted layout
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    if (s && s.layout) applyLayoutClass(slide, s.layout);
  });
}
function setSlideLayout(layout) {          // toolbar handler: set current slide's layout
  const slide = liveSlides()[editIdx];
  if (!slide) return;
  const sid = sidOf(slide);
  slideStoreBySid(sid).layout = layout || 'default';
  applyLayoutClass(slide, layout);
  saveNow();
  updateStage();
}

// ===========================================================================
// 2. Editor-only CSS (present mode untouched; chrome stripped on export)
// ===========================================================================
(function injectStyle() {
  // Structural CSS — MUST survive export (positions free blocks in present mode).
  const structural = `
  .edit-overlay { position:absolute; inset:0; pointer-events:none; z-index:5; }
  .edit-block { position:absolute; top:0; left:0; pointer-events:none; }
  /* The body fills the block box so pasted shape payloads sized with width/height:100%
     (fills, object-fit:contain pictures) have a resolved parent height; when the block has
     no explicit model.h this percentage resolves to auto, preserving the old behaviour. */
  .edit-block > .eb-body { width:100%; height:100%; }
  .edit-block .eb-body img { max-width:100%; display:block; border-radius:10px; }
  /* an authored element that has been PROMOTED to a free block becomes an invisible,
     SPACE-PRESERVING placeholder in-flow (present + export): its content now lives in
     the free block at its dragged spot, but the original box still occupies its natural
     size so siblings below DON'T reflow/collapse upward at the moment of promotion, and
     autofit still measures the full slide height. visibility:hidden keeps the layout
     box while rendering nothing and disabling pointer interaction. Descendants are also
     forced hidden so nothing (e.g. a child that set visibility:visible) leaks through. */
  .promoted-hidden, .promoted-hidden * { visibility:hidden !important; }
  .promoted-hidden { pointer-events:none !important; }
  `;
  const sEl = document.createElement('style');
  sEl.id = 'deck-block-css';
  sEl.textContent = structural;
  document.head.appendChild(sEl);

  // Edit-only chrome CSS — stripped on export (tagged data-editor-chrome).
  const chrome = `
  /* --- PowerPoint-like edit "stage": the active slide is shrunk into the free
     rectangle = viewport minus the top toolbar and left filmstrip (+gap), so no
     chrome ever occludes it. Vars are recomputed by updateStage(). Present mode
     is untouched (rules are html.editing-scoped AND this <style> is stripped on
     export). Aspect ratio matches the live viewport for a faithful render. */
  html.editing section.slide.active {
    transform: var(--stage-transform, none);
    transform-origin: 0 0;
    transition: none;
    outline: 1px solid var(--line, #263145);
    box-shadow: 0 18px 60px rgba(0,0,0,.5);
  }
  html.editing { background: rgba(0,0,0,.35); }
  .edit-block.interactive { pointer-events:auto; }
  html.editing .edit-block { outline:none; user-select:none; }
  html.editing .edit-block.interactive:hover:not(.eb-selected) { outline:1px dashed rgba(96,165,250,.6); outline-offset:2px; }
  html.editing .edit-block.dragging { outline:2px solid var(--accent,#f0b429); }
  /* --- block SELECTION outline (PowerPoint-style). Editor-only chrome (this <style>
     is stripped on export), so selection never leaks into present/export. --- */
  html.editing .edit-block.eb-selected {
    outline:2px solid var(--accent,#f0b429); outline-offset:2px;
    box-shadow:0 0 0 2px rgba(240,180,41,.30), 0 10px 28px rgba(0,0,0,.45);
  }
  .eb-handle {
    display:none; position:absolute; top:-26px; left:0; gap:4px;
    align-items:center; font:600 12px/1 ui-monospace,monospace;
    color:#0c1017; background:var(--accent,#f0b429); padding:3px 6px;
    border-radius:6px; cursor:grab; user-select:none; white-space:nowrap;
  }
  html.editing .edit-block.interactive .eb-handle { display:none; }
  html.editing .edit-block.eb-selected .eb-handle { display:inline-flex; }
  .eb-handle .eb-btn {
    border:none; background:rgba(0,0,0,.18); color:#0c1017; cursor:pointer;
    font-size:12px; line-height:1; padding:2px 5px; border-radius:4px; margin-left:2px;
  }
  /* --- PowerPoint-style resize handles (8 grips: 4 corners + 4 edges). Only the
     SELECTED block shows grips; hover alone only highlights the outline.
     data-editor-chrome -> stripped on export. --- */
  .eb-rs {
    display:none; position:absolute; width:9px; height:9px; box-sizing:border-box;
    background:#fff; border:1.5px solid var(--accent,#f0b429); border-radius:2px;
    z-index:7; touch-action:none;
  }
  html.editing .edit-block.interactive > .eb-rs { display:none; }
  html.editing .edit-block.eb-selected:not(.eb-locked) > .eb-rs { display:block; }
  .eb-rs-nw { top:-6px; left:-6px;                 cursor:nwse-resize; }
  .eb-rs-n  { top:-6px; left:50%; margin-left:-6px; cursor:ns-resize; }
  .eb-rs-ne { top:-6px; right:-6px;                cursor:nesw-resize; }
  .eb-rs-e  { top:50%; right:-6px; margin-top:-6px; cursor:ew-resize; }
  .eb-rs-se { bottom:-6px; right:-6px;             cursor:nwse-resize; }
  .eb-rs-s  { bottom:-6px; left:50%; margin-left:-6px; cursor:ns-resize; }
  .eb-rs-sw { bottom:-6px; left:-6px;              cursor:nesw-resize; }
  .eb-rs-w  { top:50%; left:-6px; margin-top:-6px;  cursor:ew-resize; }
  html.editing [contenteditable="true"].editable-text {
    outline:1px dotted rgba(56,189,248,.5); outline-offset:3px; border-radius:4px;
  }
  html.editing [contenteditable="true"].editable-text:focus {
    outline:2px solid var(--accent-2,#38bdf8);
  }

  /* --- magnetic-alignment guides + live readout (PPTist-style). Both are pure
     chrome: this <style> and the [data-editor-chrome] nodes are stripped on
     export, so a guide can never end up in a delivered deck. Guides live INSIDE
     .edit-overlay, whose offset box is the slide-local coordinate space the snap
     maths works in, so left/top take the raw local px with no conversion. --- */
  .eb-guide { position:absolute; pointer-events:none; z-index:20; background:#ff3b8d; }
  .eb-guide-v { top:0; bottom:0; width:1px; margin-left:-0.5px; }
  .eb-guide-h { left:0; right:0; height:1px; margin-top:-0.5px; }
  #deck-drag-badge {
    position:fixed; display:none; z-index:100000; pointer-events:none;
    font:600 11px/1.4 ui-monospace,monospace; color:#0c1017;
    background:var(--accent,#f0b429); padding:2px 6px; border-radius:5px;
  }
  /* a locked block refuses drag/resize; show it and hide the grips */
  html.editing .edit-block.eb-locked { outline:1px solid rgba(255,255,255,.35); }
  html.editing .edit-block.eb-locked > .eb-rs { display:none; }
  html.editing .edit-block.eb-locked .eb-handle { background:#8b93a7; }

  /* --- per-slide knob console (dashi-style). Bottom-right so it never fights
     the toolbar (top) or the filmstrip (left). --- */
  #deck-knobs {
    position:fixed; right:14px; bottom:14px; z-index:99997; display:none;
    min-width:210px; max-width:280px; padding:10px 12px;
    background:rgba(12,16,23,.94); border:1px solid var(--line,#263145);
    border-radius:10px; box-shadow:0 12px 34px rgba(0,0,0,.5);
    font:12px/1.5 system-ui,-apple-system,sans-serif; color:#e6edf7;
  }
  #deck-knobs .kp-title {
    font-weight:700; letter-spacing:.04em; margin-bottom:8px;
    color:var(--accent,#f0b429); text-transform:none;
  }
  #deck-knobs .kp-row {
    display:grid; grid-template-columns:64px 1fr 30px; gap:8px;
    align-items:center; margin:6px 0;
  }
  #deck-knobs .kp-name { opacity:.8; overflow:hidden; text-overflow:ellipsis; }
  #deck-knobs .kp-val { text-align:right; font:600 11px ui-monospace,monospace; opacity:.9; }
  #deck-knobs input[type=range] { width:100%; accent-color:var(--accent,#f0b429); }
  #deck-knobs select {
    width:100%; background:#0f141c; color:#e6edf7;
    border:1px solid var(--line,#263145); border-radius:5px; padding:2px 4px;
  }

  /* --- speaker notes (edit mode): collapsed by default behind a small chip; the
     card only opens when the chip is clicked, so the canvas stays unoccluded until
     the author asks for it. The aside stays in the DOM (hidden in present/export by
     theme.css); this <style> is editor chrome and is stripped on export. --- */
  html.editing aside.notes { display:none; }
  html.editing aside.notes.notes-open {
    display:block; position:absolute; left:22px; bottom:52px; max-width:64%;
    max-height:34%; overflow:auto;
    margin:0; padding:8px 10px;
    background:rgba(12,16,23,.88); border:1px solid rgba(56,189,248,.25);
    border-left:3px solid var(--accent-2,#38bdf8); border-radius:9px;
    color:#e6edf7; font-size:12px; font-style:normal; line-height:1.5;
    box-shadow:0 10px 28px rgba(0,0,0,.42); z-index:8;
  }
  html.editing aside.notes.notes-open::-webkit-scrollbar { width:6px; }
  html.editing aside.notes.notes-open::-webkit-scrollbar-thumb { background:rgba(148,163,184,.4); border-radius:3px; }
  html.editing aside.notes.notes-open::before {
    content:"备注"; margin-right:6px;
    font:700 10px/1 ui-monospace,monospace; color:var(--accent-2,#38bdf8);
  }
  .notes-chip {
    position:absolute; left:22px; bottom:18px; z-index:9;
    display:inline-flex; align-items:center; gap:6px;
    padding:5px 10px; border:1px solid rgba(56,189,248,.30); border-radius:999px;
    background:rgba(12,16,23,.85); color:#cfe6f5;
    font:600 11px/1 ui-monospace,monospace; cursor:pointer; user-select:none;
  }
  .notes-chip:hover { border-color:rgba(56,189,248,.6); color:#fff; }
  .notes-chip.on { background:var(--accent-2,#38bdf8); color:#0c1017; border-color:transparent; }
  html.editing aside.notes.notes-editing .notes-body {
    min-height:1.1em; cursor:text; outline:1px dotted rgba(56,189,248,.5); outline-offset:3px; border-radius:4px;
  }
  html.editing aside.notes.notes-editing .notes-body:focus { outline:2px solid var(--accent-2,#38bdf8); }
  html.editing aside.notes.notes-editing.dragging { outline:2px solid var(--accent,#f0b429); }
  .notes-handle {
    position:absolute; top:-24px; right:0; display:inline-flex; align-items:center;
    font:600 11px/1 ui-monospace,monospace; color:#0c1017;
    background:var(--accent-2,#38bdf8); padding:3px 7px; border-radius:6px;
    cursor:grab; user-select:none; white-space:nowrap; z-index:6;
  }
  .notes-handle:active { cursor:grabbing; }

  /* --- toolbar --- */
  #deck-toolbar {
    position:fixed; top:12px; left:50%; transform:translateX(-50%);
    display:none; gap:6px; align-items:center; z-index:400; flex-wrap:wrap;
    max-width:94vw; justify-content:center;
    background:rgba(18,24,38,.94); border:1px solid var(--line,#263145);
    border-radius:14px; padding:6px 10px; backdrop-filter:blur(8px);
    box-shadow:0 10px 30px rgba(0,0,0,.5);
  }
  #deck-toolbar .tb-tag {
    font:700 11px/1 ui-monospace,monospace; letter-spacing:.15em;
    color:#0c1017; background:var(--accent,#f0b429); padding:5px 8px; border-radius:8px;
  }
  /* --- 雕龍 LongCarve logo (edit-mode identity mark) --- */
  #deck-toolbar .tb-logo {
    display:inline-flex; align-items:center; gap:7px; padding:2px 8px 2px 2px;
    text-decoration:none; user-select:none; white-space:nowrap;
  }
  #deck-toolbar .tb-logo svg { display:block; width:26px; height:26px; flex:none; }
  #deck-toolbar .tb-logo .tb-logo-wm {
    display:flex; flex-direction:column; gap:2px; line-height:1;
  }
  #deck-toolbar .tb-logo .lc-cn {
    font:700 13px/1 "Songti SC","STSong","Source Han Serif SC","Noto Serif CJK SC",serif;
    letter-spacing:.14em; color:#e9cf9a;
  }
  #deck-toolbar .tb-logo .lc-en {
    font:600 8px/1 ui-monospace,monospace; letter-spacing:.20em; color:#a9917a;
  }
  #deck-toolbar .tb-logo:hover .lc-cn { color:#f6e6c2; }
  #deck-toolbar button, #deck-toolbar select {
    font:600 13px/1 ui-sans-serif,system-ui; color:var(--ink,#e8edf5);
    background:var(--bg-3,#1a2233); border:1px solid var(--line,#263145);
    border-radius:8px; padding:6px 10px; cursor:pointer;
  }
  #deck-toolbar button:hover { border-color:var(--accent-2,#38bdf8); color:#fff; }
  #deck-toolbar button.tb-on {
    background:var(--accent-2,#38bdf8); color:#0c1017; border-color:transparent;
  }
  #deck-toolbar .tb-sep { width:1px; align-self:stretch; background:var(--line,#263145); margin:2px 3px; }

  /* --- filmstrip sidebar (分页面) --- */
  #deck-filmstrip {
    position:fixed; top:0; left:0; bottom:0; width:186px; z-index:390;
    display:none; flex-direction:column; gap:8px; padding:64px 10px 14px;
    background:rgba(12,16,23,.92); border-right:1px solid var(--line,#263145);
    overflow-y:auto; backdrop-filter:blur(8px);
  }
  html.editing #deck-filmstrip { display:flex; }
  html.editing.fs-hidden #deck-filmstrip { display:none; }
  #deck-filmstrip .fs-add {
    font:600 13px/1 ui-sans-serif,system-ui; color:#0c1017;
    background:var(--accent,#f0b429); border:none; border-radius:8px;
    padding:8px; cursor:pointer;
  }
  .fs-card {
    position:relative; border:1px solid var(--line,#263145); border-radius:10px;
    background:var(--bg-2,#121826); padding:8px 8px 8px 26px; cursor:pointer;
    color:var(--ink,#e8edf5); font:600 12px/1.3 ui-sans-serif,system-ui;
    min-height:44px; user-select:none;
  }
  .fs-card:hover { border-color:var(--accent-2,#38bdf8); }
  .fs-card.current { border-color:var(--accent,#f0b429); box-shadow:0 0 0 1px var(--accent,#f0b429); }
  .fs-card.drop-before { box-shadow:0 -3px 0 var(--accent-2,#38bdf8); }
  .fs-card.drop-after  { box-shadow:0 3px 0 var(--accent-2,#38bdf8); }
  .fs-card .fs-idx {
    position:absolute; left:6px; top:7px; font:700 11px/1 ui-monospace,monospace;
    color:var(--accent,#f0b429);
  }
  .fs-card .fs-title { display:block; margin-bottom:4px; color:#fff; }
  .fs-card .fs-sub { display:block; color:var(--ink-dim,#9aa7bd); font-weight:400; font-size:11px; }
  .fs-card .fs-ops { display:flex; gap:4px; margin-top:6px; }
  .fs-card .fs-ops button {
    flex:1; font:600 11px/1 ui-sans-serif,system-ui; color:var(--ink,#e8edf5);
    background:var(--bg-3,#1a2233); border:1px solid var(--line,#263145);
    border-radius:6px; padding:4px; cursor:pointer;
  }
  .fs-card .fs-ops button:hover { border-color:var(--accent-2,#38bdf8); color:#fff; }

  /* --- 透视眼 / 批注手指: pick-a-component modes --- */
  html.pick-on, html.pick-on * { cursor: crosshair !important; }
  #deck-pick-hi {
    position:fixed; z-index:405; pointer-events:none; display:none;
    border:2px solid var(--accent-2,#38bdf8); border-radius:6px;
    box-shadow:0 0 0 9999px rgba(4,7,12,.28), 0 0 18px rgba(56,189,248,.5);
  }
  html.pick-note #deck-pick-hi { border-color:#f97316; box-shadow:0 0 0 9999px rgba(4,7,12,.28), 0 0 18px rgba(249,115,22,.5); }
  #deck-pick-hi .ph-tag {
    position:absolute; left:-2px; top:-22px; white-space:nowrap;
    font:700 11px/1 ui-monospace,monospace; letter-spacing:.06em;
    color:#0c1017; background:var(--accent-2,#38bdf8); padding:4px 7px; border-radius:5px;
  }
  html.pick-note #deck-pick-hi .ph-tag { background:#f97316; color:#160b02; }
  #deck-pick-hint {
    position:fixed; left:50%; bottom:18px; transform:translateX(-50%); z-index:406;
    display:none; font:600 12px/1.4 ui-sans-serif,system-ui; color:var(--ink,#e8edf5);
    background:rgba(18,24,38,.96); border:1px solid var(--line,#263145);
    border-radius:10px; padding:7px 12px; box-shadow:0 10px 28px rgba(0,0,0,.5);
  }
  html.pick-on #deck-pick-hint { display:block; }
  /* --- 透视眼 card + 批注 composer (share the panel look) --- */
  #deck-xray, #deck-note {
    position:fixed; z-index:412; display:none; flex-direction:column; gap:8px;
    background:rgba(18,24,38,.98); border:1px solid var(--line,#263145);
    border-radius:12px; box-shadow:0 18px 50px rgba(0,0,0,.6); padding:12px;
    color:var(--ink,#e8edf5);
  }
  #deck-xray { right:16px; top:16px; width:min(560px,92vw); max-height:82vh; }
  #deck-note { right:16px; bottom:16px; width:min(460px,92vw); }
  #deck-xray header, #deck-note header {
    display:flex; justify-content:space-between; align-items:baseline; gap:10px;
    font:700 12px/1.3 ui-monospace,monospace; letter-spacing:.08em; color:var(--accent,#f0b429);
  }
  #deck-xray .xr-kind { color:#fff; font:700 14px/1.3 ui-sans-serif,system-ui; letter-spacing:0; }
  #deck-xray .xr-meta, #deck-note .nt-meta {
    font:12px/1.6 ui-monospace,monospace; color:var(--ink-dim,#9aa7bd); word-break:break-all;
  }
  #deck-xray pre {
    margin:0; overflow:auto; max-height:46vh; font:12px/1.55 ui-monospace,monospace;
    color:var(--ink,#e8edf5); background:var(--bg,#0c1017);
    border:1px solid var(--line,#263145); border-radius:8px; padding:10px;
  }
  #deck-note textarea {
    width:100%; min-height:120px; resize:vertical; font:13px/1.5 ui-sans-serif,system-ui;
    color:var(--ink,#e8edf5); background:var(--bg,#0c1017);
    border:1px solid var(--line,#263145); border-radius:8px; padding:10px;
  }
  #deck-xray .xr-row, #deck-note .nt-row { display:flex; gap:8px; align-items:center; justify-content:flex-end; }
  #deck-xray button, #deck-note button, #deck-note select {
    font:600 13px/1 ui-sans-serif,system-ui; color:var(--ink,#e8edf5);
    background:var(--bg-3,#1a2233); border:1px solid var(--line,#263145);
    border-radius:8px; padding:7px 12px; cursor:pointer;
  }
  #deck-note button.primary { background:#f97316; color:#160b02; border-color:transparent; }
  #deck-note .nt-status { margin-right:auto; font:12px/1.4 ui-monospace,monospace; color:var(--ink-dim,#9aa7bd); }
  .lc-pinned { outline:2px dashed rgba(249,115,22,.75); outline-offset:2px; }
  .lc-pin-badge {
    position:fixed; z-index:404; pointer-events:none;
    font:700 11px/1 ui-monospace,monospace; color:#160b02; background:#f97316;
    padding:3px 6px; border-radius:6px; box-shadow:0 4px 12px rgba(0,0,0,.5);
  }

  /* --- block content editor panel (markdown / html raw source) --- */
  #deck-blockedit {
    position:fixed; right:16px; bottom:16px; width:min(440px,90vw); z-index:410;
    display:none; flex-direction:column; gap:8px; padding:12px;
    background:rgba(18,24,38,.97); border:1px solid var(--line,#263145);
    border-radius:12px; box-shadow:0 16px 44px rgba(0,0,0,.55);
  }
  #deck-blockedit header {
    display:flex; justify-content:space-between; align-items:center;
    font:700 12px/1 ui-monospace,monospace; letter-spacing:.1em;
    color:var(--accent,#f0b429);
  }
  #deck-blockedit textarea {
    width:100%; min-height:180px; resize:vertical; font:13px/1.5 ui-monospace,monospace;
    color:var(--ink,#e8edf5); background:var(--bg,#0c1017);
    border:1px solid var(--line,#263145); border-radius:8px; padding:10px;
  }
  #deck-blockedit .be-row { display:flex; gap:8px; justify-content:flex-end; }
  #deck-blockedit button {
    font:600 13px/1 ui-sans-serif,system-ui; color:var(--ink,#e8edf5);
    background:var(--bg-3,#1a2233); border:1px solid var(--line,#263145);
    border-radius:8px; padding:7px 12px; cursor:pointer;
  }
  #deck-blockedit button.primary { background:var(--accent,#f0b429); color:#0c1017; border-color:transparent; }

  /* --- floating "promote to free block" affordance (follows hovered authored el) --- */
  #deck-promote-btn {
    position:fixed; display:none; z-index:420; align-items:center; gap:4px;
    font:700 12px/1 ui-sans-serif,system-ui; color:#0c1017;
    background:var(--accent-2,#38bdf8); border:none; border-radius:7px;
    padding:5px 9px; cursor:pointer; box-shadow:0 4px 14px rgba(0,0,0,.4);
    white-space:nowrap; user-select:none;
  }
  #deck-promote-btn:hover { background:var(--accent,#f0b429); }
  html.editing [data-pid]:not(.promoted-hidden):hover { outline:1px dashed rgba(56,189,248,.35); outline-offset:2px; }
  `;
  const cEl = document.createElement('style');
  cEl.dataset.editorChrome = '1';       // stripped on export
  cEl.textContent = chrome;
  document.head.appendChild(cEl);
})();

// ===========================================================================
// 3. TINY self-contained Markdown parser
//    headings #/##/### · ul/ol · **bold** · *italic* · `code` · ```fences```
//    [links](url) · paragraphs · --- hr
// ===========================================================================
function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function inlineMd(s) {
  s = escapeHtml(s);
  s = s.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_, t, h) => `<a href="${h}" target="_blank" rel="noopener">${t}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>');
  return s;
}
function renderMarkdown(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = null;                       // 'ul' | 'ol'
  let fence = null;                      // buffer while inside ``` fence
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of lines) {
    // fenced code block
    const fenceMark = /^\s*```(.*)$/.exec(raw);
    if (fence !== null) {
      if (fenceMark) { out.push(`<pre><code>${escapeHtml(fence.join('\n'))}</code></pre>`); fence = null; }
      else fence.push(raw);
      continue;
    }
    if (fenceMark) { closeList(); fence = []; continue; }

    const line = raw.replace(/\s+$/, '');
    let m;
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {        // horizontal rule
      closeList(); out.push('<hr>');
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {      // headings
      closeList(); out.push(`<h${m[1].length}>${inlineMd(m[2])}</h${m[1].length}>`);
    } else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {      // unordered list
      if (list !== 'ul') { closeList(); list = 'ul'; out.push('<ul>'); }
      out.push(`<li>${inlineMd(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {    // ordered list
      if (list !== 'ol') { closeList(); list = 'ol'; out.push('<ol>'); }
      out.push(`<li>${inlineMd(m[1])}</li>`);
    } else if (line.trim() === '') {                        // blank -> break
      closeList();
    } else {                                                // paragraph
      closeList(); out.push(`<p>${inlineMd(line)}</p>`);
    }
  }
  if (fence !== null) out.push(`<pre><code>${escapeHtml(fence.join('\n'))}</code></pre>`);
  closeList();
  return out.join('\n');
}

// ===========================================================================
// 4. Free-layout blocks (markdown / image / html) — per-slide overlay + drag
// ===========================================================================
let editing = false;
let editIdx = 0;
let textEditEl = null;          // inline text-edit target (dblclick starts, Esc ends)
let selectedAuthoredEl = null;  // in-flow object selected (not caret)                          // editor's own "current slide" pointer
let extraAuthoredSel = [];       // additional Shift/marquee-selected authored objects
var pristineColWidths = new Map();
let specialDrag = null;          // non-null while grip/column/table-handle/marquee drag owns pointer
let structureDirty = false;               // set when slide add/delete/dup/reorder happens
const overlays = new Map();               // slide element -> overlay div

function overlayFor(slide) {
  let ov = overlays.get(slide);
  if (!ov || !slide.contains(ov)) {
    ov = slide.querySelector('.edit-overlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.className = 'edit-overlay';
      ov.dataset.editorChrome = 'layer'; // kept in export (holds real blocks)
      slide.appendChild(ov);
    }
    overlays.set(slide, ov);
  }
  return ov;
}

let uid = Date.now();
const nextId = () => 'b' + (++uid).toString(36);

// Normalise a rotation angle (degrees, clockwise) into [0, 360) rounded to 2 decimals;
// non-finite / zero / 360 → 0 (= no rotation, so the payload/markup stays exactly as before).
function lcNormRotDeg(v) {
  const n = Number(v);
  if (!isFinite(n) || n === 0) return 0;
  let d = n % 360; if (d < 0) d += 360;
  d = Math.round(d * 100) / 100;
  return d >= 360 ? 0 : d;
}
function lcBlockRot(rot) { return lcNormRotDeg(rot == null ? 0 : rot); }
// Free-block orientation helpers: optional flipH/flipV (booleans, default false), applied on the
// `.edit-block` outer transform (single source of truth — inner content never writes flip).
function lcBlockFlipH(model) { return !!(model && model.flipH); }
function lcBlockFlipV(model) { return !!(model && model.flipV); }
function lcBlockOriented(model) { return !!lcBlockRot(model && model.rot) || lcBlockFlipH(model) || lcBlockFlipV(model); }
// Free-block transform: translate first (outermost, pure slide-local px) then optional
// `rotate(<rot>deg)`, `scaleX(-1)` (flipH), `scaleY(-1)` (flipV) — CSS applies right-to-left, so
// the linear part is R(rot)·D(flipH,flipV), matching the PPTX orientation decomposition.
// No rot/flip → byte-identical old string.
function lcBlockTransform(model) {
  const base = `translate(${(model && model.x) || 0}px, ${(model && model.y) || 0}px)`;
  const suf = lcBlockTransformSuffix(model);
  return suf ? base + ' ' + suf : base;
}
function lcBlockTransformSuffix(model) {
  const r = lcBlockRot(model && model.rot);
  const parts = [];
  if (r) parts.push(`rotate(${r}deg)`);
  if (lcBlockFlipH(model)) parts.push('scaleX(-1)');
  if (lcBlockFlipV(model)) parts.push('scaleY(-1)');
  return parts.join(' ');
}
// Single write point for every `.edit-block` transform (render / drag / resize / align / nudge /
// placement / numeric geometry) so rot/flip are never dropped.
function lcApplyBlockTransform(el, model) {
  if (!el) return;
  el.style.transform = lcBlockTransform(model);
  if (lcBlockOriented(model)) el.style.transformOrigin = '50% 50%';
  else el.style.removeProperty('transform-origin');
}
// Compensate the `.eb-handle` label so its text/buttons stay upright on a rotated/flipped block:
// the block's linear part is R(rot)·D, so the handle needs D·R(-rot) = CSS
// `scaleX(fx) scaleY(fy) rotate(-rotdeg)` (parts omitted when not needed; no-flip keeps the old
// `rotate(-rotdeg)` string, no rot/flip clears it).
function lcSyncBlockHandle(el, model) {
  const hdEl = el && el.querySelector(':scope > .eb-handle');
  if (!hdEl) return;
  const hRot = lcBlockRot(model && model.rot);
  const parts = [];
  if (lcBlockFlipH(model)) parts.push('scaleX(-1)');
  if (lcBlockFlipV(model)) parts.push('scaleY(-1)');
  if (hRot) parts.push(`rotate(${-hRot}deg)`);
  if (parts.length) hdEl.style.transform = parts.join(' '); else hdEl.style.removeProperty('transform');
}
// Inline text editing on a flipped block: the outer `.edit-block` linear part is R(rot)·D(f),
// so the active editing `.eb-body` gets the inverse D(f) (scaleX/scaleY about its centre) while
// it is textEditEl — the composite is plain R(rot) (no mirroring), keeping text, caret and
// selection direction readable. Display-only: never written into model.content / exports /
// Office HTML / copy payload; endTextEdit (or any re-render that leaves edit state) clears it.
// Non-flipped blocks (including rot-only) never get this style or the data marker.
function lcBlockEditCounter(model) {
  const parts = [];
  if (lcBlockFlipH(model)) parts.push('scaleX(-1)');
  if (lcBlockFlipV(model)) parts.push('scaleY(-1)');
  return parts.join(' ');
}
function lcApplyBlockEditCounter(body, model) {
  if (!body) return;
  const c = lcBlockEditCounter(model);
  if (!c) { lcClearBlockEditCounter(body); return; }
  body.style.transform = c;
  body.style.transformOrigin = '50% 50%';
  body.dataset.lcEditCounter = '1';
}
function lcClearBlockEditCounter(body) {
  if (!body || body.dataset.lcEditCounter !== '1') return;
  delete body.dataset.lcEditCounter;
  body.style.removeProperty('transform');
  body.style.removeProperty('transform-origin');
}

function renderBlock(slide, sid, model) {
  const ov = overlayFor(slide);
  let el = ov.querySelector(`[data-bid="${model.id}"]`);
  if (!el) {
    el = document.createElement('div');
    el.className = 'edit-block';
    el.dataset.bid = model.id;
    ov.appendChild(el);
    attachDrag(el, slide, sid, model);
  }
  el.dataset.type = model.type;
  lcApplyBlockTransform(el, model);
  if (model.w) el.style.width = model.w + 'px';
  if (model.h) el.style.height = model.h + 'px';
  if (model.z) el.style.zIndex = String(model.z);
  el.classList.toggle('eb-locked', !!model.locked);

  let body = el.querySelector('.eb-body');
  if (!body) { body = document.createElement('div'); body.className = 'eb-body'; el.appendChild(body); }

  // Text blocks with a picture fill (model.imgFill) render a separate background layer as a
  // direct child of .edit-block, always before .eb-body. It never enters model.content / the
  // editable body / innerText. Re-render is idempotent: unchanged imgFill keeps the existing
  // layer DOM (stable tile pattern id); model.imgFill removal drops the layer and clears the
  // body stacking styles. Blocks without imgFill keep the exact legacy DOM/style.
  let fillBg = el.querySelector(':scope > .eb-fillbg');
  const fillKey = lcBlockImgFillKey(model);
  if (fillKey) {
    if (!fillBg) { fillBg = document.createElement('div'); fillBg.className = 'eb-fillbg'; }
    if (fillBg.parentNode !== el || fillBg.nextSibling !== body) el.insertBefore(fillBg, body);
    fillBg.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;';
    if (fillBg._lcKey !== fillKey) {
      const fillHtml = lcBlockImgFillHtml(model);
      fillBg.innerHTML = fillHtml;
      fillBg._lcKey = fillKey;
    }
  } else if (fillBg) fillBg.remove();
  // Shape-geometry background for text blocks with solidFill/gradFill (model.bgGeom): a separate
  // direct child layer before .eb-body so clip-path/border-radius clips only the background and
  // the editable body stays unclipped. No bgGeom → layer absent and legacy DOM/style untouched.
  const bgGeomKey = fillKey ? '' : lcBlockBgGeomKey(model);
  let bgShape = el.querySelector(':scope > .eb-bgshape');
  if (bgGeomKey) {
    if (!bgShape) { bgShape = document.createElement('div'); bgShape.className = 'eb-bgshape'; }
    if (bgShape.parentNode !== el || bgShape.nextSibling !== body) el.insertBefore(bgShape, body);
    bgShape.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    if (bgShape._lcKey !== bgGeomKey) {
      bgShape.innerHTML = lcBlockBgGeomHtml(model);
      bgShape._lcKey = bgGeomKey;
    }
  } else if (bgShape) bgShape.remove();
  if (fillKey || bgGeomKey) {
    body.style.position = 'relative';
    body.style.zIndex = '1';
  } else {
    if (body.style.position) body.style.removeProperty('position');
    if (body.style.zIndex) body.style.removeProperty('z-index');
  }

  if (model.type === 'markdown')   body.innerHTML = renderMarkdown(model.content || '');
  else if (model.type === 'image') body.innerHTML = `<img src="${model.src || ''}" alt="">`;
  else if (model.type === 'html')  body.innerHTML = model.content || ''; // raw HTML injection
  body.style.fontSize = model.fontSize ? model.fontSize + 'px' : '';
  body.style.color = model.color || '';
  body.style.textAlign = model.align || '';
  body.style.fontWeight = model.bold ? '700' : '';
  // WPS model: a block is first a selectable/draggable object; text edit starts on double-click.
  if (model.promoted != null && body === textEditEl) { body.setAttribute('contenteditable', 'true'); body.classList.add('editable-text'); }
  else { body.removeAttribute('contenteditable'); body.classList.remove('editable-text'); }
  // Re-assert the editing counter transform only while this body is the active textEditEl;
  // any other render/exit clears a stale counter (non-flipped blocks stay untouched).
  if (body === textEditEl) lcApplyBlockEditCounter(body, model); else lcClearBlockEditCounter(body);
  if (editing) decorateBlock(el, slide, sid, model);
  lcSyncBlockHandle(el, model);        // label counter-rotation for rotated blocks
  el.classList.toggle('interactive', editing);
  return el;
}

function decorateBlock(el, slide, sid, model) {
  addResizeHandles(el, slide, sid, model);
  if (el.querySelector('.eb-handle')) return;
  const handle = document.createElement('div');
  handle.className = 'eb-handle'; handle.dataset.editorChrome = '1';
  handle.textContent = '⠿ ' + model.type;

  const editBtn = document.createElement('button');
  editBtn.className = 'eb-btn'; editBtn.dataset.editorChrome = '1'; editBtn.textContent = '✎';
  editBtn.title = 'Edit content';
  editBtn.addEventListener('click', (ev) => { ev.stopPropagation(); openBlockEditor(slide, sid, model, el); });

  const delBtn = document.createElement('button');
  delBtn.className = 'eb-btn'; delBtn.dataset.editorChrome = '1'; delBtn.textContent = '✕';
  delBtn.title = 'Delete block';
  delBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (selectedBlockEl === el) clearSelection();
    const s = slideStoreBySid(sid);
    s.blocks = s.blocks.filter((b) => b.id !== model.id);
    el.remove(); save();
  });

  if (model.promoted != null) {                 // promoted block -> offer "demote back to flow"
    handle.textContent = '⠿ 促';                 // (clears the default label + re-adds buttons)
    const demBtn = document.createElement('button');
    demBtn.className = 'eb-btn'; demBtn.dataset.editorChrome = '1'; demBtn.textContent = '⤵';
    demBtn.title = '收回流内 (demote back to flow)';
    demBtn.addEventListener('click', (ev) => { ev.stopPropagation(); demoteBlock(slide, sid, model, el); });
    handle.append(editBtn, delBtn, demBtn);
  } else {
    handle.append(editBtn, delBtn);
  }
  el.prepend(handle);
}

// Pointer-events drag: translate block, persist final x/y.
// Screen deltas are divided by the composite stage scale (same recovery trick as
// attachResize) so 1px of mouse = 1px slide-local even when the edit stage has
// shrunk the slide — before this, dragging in a zoomed stage moved the block
// faster than the cursor and nothing ever landed where you dropped it.
// Movement is snapped (PPTist-style magnetic alignment) against the slide edges/
// centre and the other blocks' edges/centres; the matched axes draw guide lines.
// A whole multi-selection moves together, keeping relative offsets.
function modelOfBlock(bEl) {
  if (!bEl) return null;
  const slide = bEl.closest('section.slide');
  if (!slide) return null;
  const s = store.slides[sidOf(slide)];
  return ((s && s.blocks) || []).find((b) => b.id === bEl.dataset.bid) || null;
}

function attachDrag(el, slide, sid, model) {
  const bEl = el;
  let down = false, moving = false, sx = 0, sy = 0, startX = 0, startY = 0, scale = 1, pointerId = null;
  let group = [];

  bEl.addEventListener('pointerdown', (e) => {
    if (!editing || specialDrag || model.locked || e.button !== 0) return;
    if (e.target.closest('.eb-handle button, .eb-rs, #lcs-sel-layer')) return;
    if (textEditEl && textEditEl.contains(e.target)) {
      if (selectedBlockEl !== bEl) selectBlock(bEl);
      return;
    }
    down = true; moving = false; pointerId = e.pointerId;
    sx = e.clientX; sy = e.clientY;
    // Slide-local scale from the overlay (not the block's bounding rect): a rotated block's
    // AABB width would otherwise misreport the scale and make the drag lose the cursor.
    const slScale = slideLocalScale(slide);
    scale = Math.max(0.05, (slScale > 0 && isFinite(slScale)) ? slScale : 1);
    startX = model.x || 0; startY = model.y || 0;
    // Co-move all other selected objects (both free blocks and native authored boxes) by top-level containment.
    group = [];
    topLevelItems(allSelectedEls(), true).filter((o) => o !== bEl).forEach((o) => {
      const b = captureMoveBase(o);
      if (b) group.push(b);
    });
  });

  window.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== pointerId) return;
    const dxRaw = e.clientX - sx, dyRaw = e.clientY - sy;
    if (!moving) {
      if (Math.hypot(dxRaw, dyRaw) < 4) return;
      moving = true;
      bEl.classList.add('dragging');
      if (selectedBlockEl !== bEl && !e.shiftKey) clearExtraSel();
      if (selectedBlockEl !== bEl) selectBlock(bEl);
      try { bEl.setPointerCapture(e.pointerId); } catch (_) {}
    }
    e.preventDefault();
    const dx = dxRaw / scale, dy = dyRaw / scale;
    const w = model.w || bEl.offsetWidth, h = bEl.offsetHeight;
    // Magnetism (AABB edge/centre snap) is disabled for rotated blocks: their axis-aligned
    // bounding box is not the visual box, so snapping would grab the wrong edge / mislead.
    const snap = lcBlockRot(model.rot) ? { dx: 0, dy: 0, guides: [] }
      : computeSnap(slide, sid, { x: startX + dx, y: startY + dy, w, h }, model.id);
    const mx = startX + dx + snap.dx - (startX + dx), my = startY + dy + snap.dy - (startY + dy);
    model.x = Math.round(startX + dx + mx); model.y = Math.round(startY + dy + my);
    lcApplyBlockTransform(bEl, model);
    group.forEach((gb) => applyMoveBaseScreen(gb, (dx + mx) * scale, (dy + my) * scale));
    paintSelLayer();
    drawGuides(slide, snap.guides);
    showBadge(el, `${model.x}, ${model.y} · ${el.offsetWidth}×${el.offsetHeight}`);
  });

  const finish = (e) => {
    if (!down || (e.pointerId != null && e.pointerId !== pointerId)) return;
    down = false;
    if (moving) {
      moving = false;
      bEl.classList.remove('dragging');
      clearGuides(slide);
      hideBadge();
      saveNow();
      updateStage();
    } else if (e && e.type === 'pointerup') {
      if (e.shiftKey && (selectedBlockEl || allSelectedAuthored().length)) addBlockToSelection(bEl);
      else { clearExtraSel(); selectBlock(bEl); }
      paintSelLayer();
    }
  };
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

const RS_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MIN_W = 60, MIN_H = 30;

function stageScaleNow(slide) {
  slide = slide || liveSlides()[editIdx];
  if (!slide) return 1;
  const r = slide.getBoundingClientRect();
  const vw = window.innerWidth || r.width;
  return (r.width && vw) ? (r.width / vw) : 1;
}

function addResizeHandles(el, slide, sid, model) {
  if (el.querySelector('.eb-rs')) return;
  RS_DIRS.forEach((dir) => {
    const h = document.createElement('div');
    h.className = 'eb-rs eb-rs-' + dir;
    h.dataset.editorChrome = '1';
    el.appendChild(h);
    attachResize(h, dir, el, slide, sid, model);
  });
}

function attachResize(handle, dir, el, slide, sid, model) {
  const west = dir.indexOf('w') >= 0, east = dir.indexOf('e') >= 0,
        north = dir.indexOf('n') >= 0, south = dir.indexOf('s') >= 0;
  const corner = (west || east) && (north || south);
  let sx = 0, sy = 0, baseX = 0, baseY = 0, baseW = 0, baseH = 0,
      scale = 1, aspect = 1, active = false, lockAspect = false, pointerId = null;

  // Move/up/cancel are listened on window (capture) only while a gesture is active, like
  // attachDrag: pointer capture on the handle can fail or be lost mid-drag (synthetic
  // PointerEvents, real-browser capture quirks), and then handle-local listeners silently
  // stop receiving the pointer. Window listeners are filtered by pointerId and removed on
  // end, so nothing leaks and a move/up never fires twice.
  const detachWin = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', finishResize, true);
    window.removeEventListener('pointercancel', finishResize, true);
  };

  handle.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    if (model.locked) return;
    if (active) { active = false; detachWin(); }   // stale gesture whose pointerup was never seen
    active = true;
    pointerId = e.pointerId;
    sx = e.clientX; sy = e.clientY;
    baseX = model.x || 0; baseY = model.y || 0;
    const rect = el.getBoundingClientRect();
    baseW = el.offsetWidth || rect.width;
    baseH = el.offsetHeight || rect.height;
    // Slide-local scale from the overlay (a rotated block's AABB width / offsetWidth is wrong).
    const slR = slideLocalScale(slide);
    scale = (slR > 0 && isFinite(slR)) ? slR : ((el.offsetWidth > 0) ? (rect.width / el.offsetWidth) : stageScaleNow(slide));
    if (!scale || !isFinite(scale)) scale = 1;
    aspect = baseH > 0 ? baseW / baseH : 1;
    lockAspect = (model.type === 'image') && corner && !e.shiftKey;
    try { handle.setPointerCapture(e.pointerId); } catch (_) {}
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', finishResize, true);
    window.addEventListener('pointercancel', finishResize, true);
    el.classList.add('dragging');
    e.preventDefault(); e.stopPropagation();
  });

  function onMove(e) {
    if (!active) return;
    if (pointerId != null && e.pointerId != null && e.pointerId !== pointerId) return;
    const dx = (e.clientX - sx) / scale;      // screen -> slide-local px
    const dy = (e.clientY - sy) / scale;
    const rot = lcBlockRot(model.rot);
    const fx = model.flipH ? -1 : 1, fy = model.flipV ? -1 : 1;
    if (rot || fx < 0 || fy < 0) {
      // Oriented block (rotated and/or flipped): the block's linear part is R(rot)·D(fx,fy).
      // Project the pointer delta onto the un-flipped local axes (du, dv), resize along the
      // handle's local edge with the flip folded in (rw = baseW + fx·hx·du, rh = baseH + fy·hy·dv:
      // for a flipH block the east handle sits on the visual left, so dragging left grows w), then
      // move the centre so the (flipped) opposite edge/corner anchor keeps its screen position.
      // AABB magnetism stays off for rotated blocks; non-rotated flip blocks still snap below.
      const th = rot * Math.PI / 180, co = Math.cos(th), si = Math.sin(th);
      const du = co * dx + si * dy, dv = -si * dx + co * dy;
      const hx = east ? 1 : west ? -1 : 0, hy = south ? 1 : north ? -1 : 0;
      let rw = baseW, rh = baseH;
      if (hx) rw = baseW + fx * hx * du;
      if (hy) rh = baseH + fy * hy * dv;
      rw = Math.max(MIN_W, rw); rh = Math.max(MIN_H, rh);
      if (lockAspect) { rh = rw / aspect; if (rh < MIN_H) { rh = MIN_H; rw = rh * aspect; } }
      rw = Math.round(rw); rh = Math.round(rh);
      const a0x = -hx * baseW / 2, a0y = -hy * baseH / 2;        // anchor in local coords (old box)
      const c0x = baseX + baseW / 2, c0y = baseY + baseH / 2;
      const awx = c0x + co * (fx * a0x) - si * (fy * a0y);       // anchor, slide-local (after R·D)
      const awy = c0y + si * (fx * a0x) + co * (fy * a0y);
      const a1x = -hx * rw / 2, a1y = -hy * rh / 2;             // anchor in local coords (new box)
      const ncx = awx - (co * (fx * a1x) - si * (fy * a1y));
      const ncy = awy - (si * (fx * a1x) + co * (fy * a1y));
      model.w = rw; model.h = rh;
      model.x = Math.round(ncx - rw / 2); model.y = Math.round(ncy - rh / 2);
      if (!rot && !e.altKey) {
        // Non-rotated flip block: snap the box edge that is actually moving. A flip turns handle
        // 'e' into the box's west edge (etc.), so map the handle sides onto box sides first.
        const be = fx < 0 ? west : east, bw = fx < 0 ? east : west;
        const bn = fy < 0 ? south : north, bs = fy < 0 ? north : south;
        const sn = computeSnap(slide, sid, { x: model.x, y: model.y, w: model.w, h: model.h },
                               model.id, { east: be, west: bw, north: bn, south: bs });
        if (be) model.w = Math.max(MIN_W, model.w + sn.dx);
        if (bw) { model.x += sn.dx; model.w = Math.max(MIN_W, model.w - sn.dx); }
        if (bs) model.h = Math.max(MIN_H, model.h + sn.dy);
        if (bn) { model.y += sn.dy; model.h = Math.max(MIN_H, model.h - sn.dy); }
        drawGuides(slide, sn.guides);
      }
    } else {
      let w = baseW, h = baseH, x = baseX, y = baseY;
      if (east)  w = Math.max(MIN_W, baseW + dx);
      if (west)  { const d = Math.min(dx, baseW - MIN_W); w = baseW - d; x = baseX + d; }
      if (south) h = Math.max(MIN_H, baseH + dy);
      if (north) { const d = Math.min(dy, baseH - MIN_H); h = baseH - d; y = baseY + d; }
      if (lockAspect) {                          // image: keep ratio, drive h from w
        h = w / aspect;
        if (h < MIN_H) { h = MIN_H; w = h * aspect; }
        if (north) y = baseY + (baseH - h);
        if (west)  x = baseX + (baseW - w);
      }
      model.w = Math.round(w); model.h = Math.round(h);
      model.x = Math.round(x); model.y = Math.round(y);
      // Snap the MOVING edges only (a resize must not translate the anchored side),
      // so w/h absorb the correction instead of x/y. Alt disables magnetism.
      if (!e.altKey) {
        const sn = computeSnap(slide, sid, { x: model.x, y: model.y, w: model.w, h: model.h },
                               model.id, { east, west, north, south });
        if (east)  model.w = Math.max(MIN_W, model.w + sn.dx);
        if (west)  { model.x += sn.dx; model.w = Math.max(MIN_W, model.w - sn.dx); }
        if (south) model.h = Math.max(MIN_H, model.h + sn.dy);
        if (north) { model.y += sn.dy; model.h = Math.max(MIN_H, model.h - sn.dy); }
        drawGuides(slide, sn.guides);
      }
    }
    el.style.width = model.w + 'px';
    el.style.height = model.h + 'px';
    lcApplyBlockTransform(el, model);
    showBadge(el, `${model.w} × ${model.h} · ${model.x}, ${model.y}`);
  }

  function finishResize(e) {
    if (!active) return;
    if (pointerId != null && e && e.pointerId != null && e.pointerId !== pointerId) return;
    active = false;
    detachWin();
    el.classList.remove('dragging');
    clearGuides(slide); hideBadge();
    try { handle.releasePointerCapture(pointerId); } catch (_) {}
    pointerId = null;
    save();
  }
}

function restoreBlocks() {
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    if (!s || !s.blocks) return;
    s.blocks.forEach((model) => renderBlock(slide, sidOf(slide), model));
  });
}

function addBlock(type) {
  const slide = liveSlides()[editIdx];
  if (!slide) return;
  const sid = sidOf(slide);
  const model = { id: nextId(), type, x: 90, y: 130, w: type === 'image' ? 360 : 480 };
  if (type === 'markdown') model.content = '## New block\n\n- point one\n- point two\n\n> paste or type **markdown** here';
  else if (type === 'html') model.content = '<div style="padding:1em;color:#fff;background:rgba(56,189,248,.12);border-radius:10px">raw HTML — AI can edit this for custom animations/demos</div>';
  else if (type === 'image') model.src = '';
  slideStoreBySid(sid).blocks.push(model);
  const el = renderBlock(slide, sid, model);
  save();
  if (type === 'image') { const src = prompt('Image URL or data-URL (or just paste an image):', ''); if (src) { model.src = src; renderBlock(slide, sid, model); save(); } }
  else openBlockEditor(slide, sid, model, el);
}

// ===========================================================================
// 4a. PROMOTE authored (in-flow) element -> free draggable block  (opt-in)
//     Schema additions (backward-compatible; absent => nothing promoted):
//       · every promotable authored element gets a STABLE data-pid = "<sid>:p<n>"
//         (n = order within slide, only for TOP-LEVEL els: direct child of the
//          slide or of a `.col`). Mirrors the data-eid scheme.
//       · store.slides[sid].promoted = { "<pid>": "<block id>" }  — originals to
//         hide (class .promoted-hidden, structural CSS -> survives export/present).
//     The promoted content lives as an ordinary type:"html" block (model.promoted
//     = pid), so drag/persist/export/restore all reuse the existing block pipeline.
// ===========================================================================
const PROMOTE_SEL = 'h1,h2,h3,h4,p,ul,ol,table,figure,.q,.eq,.takeaway,.kpi,blockquote,pre,.cols,.thu-t,.thu-pic,.thu-table,.thu-chartbox,.thu-fill';
// Authored elements that may be promoted: top-level flow children of a slide/col,
// or direct children of a fixed-size stage canvas (thu-ppt 复刻型主题).
const PROMOTE_PARENTS = ['slide', 'col', 'stage-canvas'];

function assignPids() {
  liveSlides().forEach((slide) => {
    const sid = sidOf(slide);
    let n = 0;
    slide.querySelectorAll(PROMOTE_SEL).forEach((el) => {
      if (el.closest('.edit-overlay')) return;          // never touch free-block internals
      const p = el.parentElement;
      if (!p) return;
      if (PROMOTE_PARENTS.some((c) => p.classList.contains(c))) el.dataset.pid = sid + ':p' + (n++);
    });
    // Pass 2 (Studio drag-any-box): top-level/card divs, tables and figures not already
    // covered by an outer data-pid box. Deterministic document order so reloads match.
    slide.querySelectorAll('table, figure').forEach((el) => {
      if (el.dataset.pid || el.closest('.edit-overlay, aside.notes, [data-editor-chrome], button, a')) return;
      if (el.classList.contains('stage-frame') || el.classList.contains('stage-canvas')) return;
      if (el.closest('[data-pid]')) return;
      const p = el.parentElement;
      if (!p || !(p.classList.contains('slide') || p.classList.contains('col') || p.tagName === 'DIV')) return;
      if (el.closest('table') && el.tagName !== 'TABLE') return;
      if (el.tagName === 'DIV' && /(^|\s)(lcs-|eb-|notes|thu-src)/.test(el.className || '')) return;
      if (el.offsetWidth < 60 || el.offsetHeight < 18) return;
      el.dataset.pid = sid + ':p' + (n++);
    });
  });
}

function applyPromotions() {                 // boot/restore: hide originals recorded as promoted
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    if (!s || !s.promoted) return;
    Object.keys(s.promoted).forEach((pid) => {
      const el = slide.querySelector(`[data-pid="${CSS.escape(pid)}"]`);
      if (el) el.classList.add('promoted-hidden');
    });
  });
}

// Measure el's rect in SLIDE-LOCAL coords (the same space a block's translate uses):
// clear the edit-stage transform + autofit zoom, read the rect (slide is fixed inset:0
// so screen==local here), then restore the exact staged transform. Both the promoted
// block and the original element live inside the SAME slide, so whatever zoom/stage
// transform is later applied maps both identically -> the block lands exactly where
// the element was, in edit, present and export.
function localRectOf(slide, el) {
  const pt = slide.style.transform, po = slide.style.transformOrigin, pz = slide.style.zoom;
  slide.style.transform = 'none'; slide.style.transformOrigin = '0 0'; slide.style.zoom = '';
  let box;
  let k = 1;                              // stage-canvas inner scale (fixed-stage themes)
  const canvas = el.closest('.stage-canvas');
  if (canvas) {
    // Fixed-size stage (thu-ppt 复刻型主题): the canvas lays out at 1280×720 then
    // scales by --stage-scale (k) to fill the slide. The overlay the promoted
    // block lives in is NOT inside that scaled canvas, so the block's coords and
    // box must be converted into slide-local px (× k) and the clone itself is
    // scaled by k (promoteElement) — otherwise the block lands up-left and 1/k
    // smaller than the element it replaced.
    k = canvas.offsetWidth ? canvas.getBoundingClientRect().width / canvas.offsetWidth : 1;
    box = { x: el.offsetLeft * k, y: el.offsetTop * k, w: el.offsetWidth * k, h: el.offsetHeight * k, k };
  } else {
    const r = el.getBoundingClientRect();
    box = { x: r.left, y: r.top, w: r.width, h: r.height, k };
  }
  slide.style.transform = pt; slide.style.transformOrigin = po; slide.style.zoom = pz;
  return box;
}

// The smallest self-contained authored element under `start` that may be promoted:
// the nearest ancestor-or-self carrying a data-pid (top-level el of slide/col).
function eligiblePromote(start) {
  if (!editing || !start || !start.closest) return null;
  if (isStaticDecorEl(start)) return null;   // .thu-pagenum / [data-lc-static] incl. descendants
  if (start.closest('.edit-overlay') || start.closest('aside.notes') ||
      start.closest('#deck-toolbar') || start.closest('#deck-filmstrip') ||
      start.closest('#deck-blockedit') || start.closest('#deck-promote-btn')) return null;
  const el = start.closest('[data-pid]');
  if (!el || el.classList.contains('promoted-hidden') || isStaticDecorEl(el)) return null;
  return el;
}

function promoteElement(el, opts = {}) {
  const slide = el.closest('section.slide');
  if (!slide) return null;
  const sid = sidOf(slide);
  const pid = el.dataset.pid;
  if (!pid) return null;
  const s = slideStoreBySid(sid);
  s.promoted ||= {};
  if (s.promoted[pid]) return null;                     // already promoted
  const cs = getComputedStyle(el);
  const box = localRectOf(slide, el);                   // position BEFORE we hide it
  // capture current (post-text-edit) HTML, stripped of editor-only attributes
  const clone = el.cloneNode(true);
  clone.classList.remove('promoted-hidden', 'lc-authored-sel');
  clone.removeAttribute('data-pid');
  clone.querySelectorAll('[data-editor-chrome]').forEach((n) => n.remove());
  clone.querySelectorAll('[contenteditable]').forEach((n) => { n.removeAttribute('contenteditable'); n.classList.remove('editable-text'); });
  clone.removeAttribute('contenteditable'); clone.classList.remove('editable-text');
  clone.querySelectorAll('[data-eid],[data-pid]').forEach((n) => { n.removeAttribute('data-eid'); n.removeAttribute('data-pid'); });
  clone.removeAttribute('data-eid');
  const fixedStage = !!el.closest('.stage-canvas');
  if (fixedStage) {
    // Fixed-size stage (thu-ppt 复刻型主题): primitives are position:absolute with an
    // inline width/height that IS their visual box (a .thu-fill band, a .thu-pic,
    // a .thu-t text frame). Keep that box and pin them to the block origin (left/top
    // 0) so nothing double-offsets; the canvas' inner scale k is restored on the
    // clone itself so glyph sizes/box match the original element exactly.
    clone.style.removeProperty('right'); clone.style.removeProperty('bottom');
    clone.style.left = '0'; clone.style.top = '0';
    if (box.k && Math.abs(box.k - 1) > 1e-3) {
      clone.style.transformOrigin = '0 0';
      clone.style.transform = (clone.style.transform ? clone.style.transform + ' ' : '') + `scale(${box.k})`;
    }
  } else {
    // Flow themes: width follows the block box (100%) so resizing the promoted block
    // reflows text naturally; margin:0 keeps the clone flush with model.x / model.y.
    ['left', 'top', 'right', 'bottom', 'width', 'height'].forEach((p) => clone.style.removeProperty(p));
    clone.style.width = '100%';
    clone.style.boxSizing = 'border-box';
    clone.style.margin = '0';
    clone.style.height = 'auto';
  }
  const model = {
    id: nextId(), type: 'html', content: clone.outerHTML, promoted: pid,
    x: Math.round(box.x), y: Math.round(box.y), w: Math.ceil(box.w),
    // fixed stage: freeze the measured height too (the clone is an absolutely-placed
    // replica); flow: leave height auto so the block can grow with its text.
    h: fixedStage ? Math.ceil(box.h) : undefined,
    textAlign: cs.textAlign && cs.textAlign !== 'start' ? cs.textAlign : undefined,
  };
  s.blocks.push(model);
  s.promoted[pid] = model.id;
  el.classList.add('promoted-hidden');                  // hide original (no duplicate)
  // A native selection (blue object box) on the element we just hid would linger
  // on screen — drop it; callers that want the new block selected call selectBlock().
  if (selectedAuthoredEl && (selectedAuthoredEl === el || el.contains(selectedAuthoredEl))) clearAuthoredSelection();
  const bEl = renderBlock(slide, sid, model);
  if (!opts.deferSave) saveNow();
  if (!opts.deferStage) updateStage();
  return bEl;
}

function demoteBlock(slide, sid, model, el) {
  if (selectedBlockEl === el) clearSelection();
  const s = slideStoreBySid(sid);
  s.blocks = s.blocks.filter((b) => b.id !== model.id);
  if (s.promoted && model.promoted != null) {
    delete s.promoted[model.promoted];
    const orig = slide.querySelector(`[data-pid="${CSS.escape(String(model.promoted))}"]`);
    if (orig) orig.classList.remove('promoted-hidden');
  }
  el.remove();
  saveNow();
  updateStage();
}

// --- opt-in power feature: promote EVERY promotable authored element on the CURRENT
//     slide at once -> turns the slide into a free-drag canvas (PowerPoint-style).
//     Reuses promoteElement; because promotion now leaves a SPACE-PRESERVING placeholder,
//     each element's measured rect stays correct as we iterate (no cascading reflow), so
//     every block lands at its authored position. We promote only the OUTERMOST promotable
//     els (skip a promotable nested inside another promotable, e.g. a <p> inside a promoted
//     `.cols`) so content is never captured twice -> no duplication on reload/export.
function promoteAllOnSlide() {
  const slide = liveSlides()[editIdx];
  if (!slide) return;
  const els = Array.from(slide.querySelectorAll('[data-pid]:not(.promoted-hidden)'))
    .filter((el) => !el.closest('.edit-overlay') &&
                    !(el.parentElement && el.parentElement.closest('[data-pid]')));
  if (!els.length) return;
  // One undo step for the whole batch: each promoteElement() still saves (so a
  // mid-batch failure keeps what already landed), but history only records the
  // final state once, so a single Ctrl/Cmd+Z takes the slide back to flow layout.
  const prevSuppress = suppressHistory;
  suppressHistory = true;
  try { els.forEach((el) => promoteElement(el)); }
  finally { suppressHistory = prevSuppress; }
  saveNow();
  hidePromoteBtn();
}

// --- floating affordance that follows the hovered promotable element ---
let promoteBtn = null, promoteTarget = null;
function ensurePromoteBtn() {
  if (promoteBtn) return promoteBtn;
  promoteBtn = document.createElement('button');
  promoteBtn.id = 'deck-promote-btn'; promoteBtn.dataset.editorChrome = '1';
  promoteBtn.textContent = '⤴ 可拖拽'; promoteBtn.title = '提升为可自由拖拽的块';
  promoteBtn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  promoteBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (promoteTarget) promoteElement(promoteTarget);
    hidePromoteBtn();
  });
  document.body.appendChild(promoteBtn);
  return promoteBtn;
}
function positionPromoteBtn(el) {
  const r = el.getBoundingClientRect();
  const b = ensurePromoteBtn();
  b.style.display = 'inline-flex';
  b.style.top = Math.max(2, r.top + 2) + 'px';
  b.style.left = Math.min(window.innerWidth - 92, Math.max(2, r.right - 88)) + 'px';
}
function hidePromoteBtn() { if (promoteBtn) promoteBtn.style.display = 'none'; promoteTarget = null; }

document.addEventListener('mouseover', (e) => {
  if (!editing) return;
  if (document.documentElement.classList.contains('lc-studio-on')) { hidePromoteBtn(); return; }
  if (promoteBtn && (e.target === promoteBtn || promoteBtn.contains(e.target))) return;
  const el = eligiblePromote(e.target);
  if (el) { promoteTarget = el; positionPromoteBtn(el); }
  else hidePromoteBtn();
});

// ===========================================================================
// 4b. Speaker notes (<aside class="notes">) — editable + draggable in edit mode
//     Persistence: store.slides[sid].notes = { text:"<innerHTML>", x, y }.
//     · text override applied on boot (also RE-CREATES the aside if it was added
//       via "＋备注" but absent from the built HTML) so it survives reload/export.
//     · position (x,y) is a transform applied ONLY in edit mode; present mode keeps
//       notes display:none (theme.css), so position is visually irrelevant there.
//     · the drag handle is data-editor-chrome -> stripped on export; the aside
//       itself is KEPT (no chrome tag) but stays hidden for the audience.
// ===========================================================================
function noteEl(slide) { return slide ? slide.querySelector('aside.notes') : null; }

// Slides whose note card is currently expanded (sid -> true). In-memory only;
// a fresh edit session starts collapsed on every slide.
const openNotes = new Set();

function refreshNoteChip(el, chip) {
  const body = el.querySelector('.notes-body') || el;
  const text = (body.innerText || body.textContent || '').trim();
  chip.textContent = text ? `备注 · ${text.length} 字` : '备注';
  chip.title = text ? '点击收起备注卡片' : '备注为空，点击展开编辑';
}
function refreshNoteChips() {
  liveSlides().forEach((slide) => {
    const el = noteEl(slide);
    if (!el || !el.parentElement) return;
    const chip = el.parentElement.querySelector(':scope > .notes-chip');
    if (chip) refreshNoteChip(el, chip);
  });
}

function notesModel(sid) {                 // lazily create the notes sub-store
  const s = slideStoreBySid(sid);
  if (!s.notes) s.notes = {};
  return s.notes;
}

// innerHTML of a note (its editable body) with editor chrome stripped — what we persist.
function noteHtml(el) {
  const src = el.querySelector('.notes-body') || el;
  const c = src.cloneNode(true);
  c.querySelectorAll('.notes-handle, [data-editor-chrome]').forEach((n) => n.remove());
  return c.innerHTML;
}

function ensureNoteEl(slide, create) {
  let el = noteEl(slide);
  if (!el && create) { el = document.createElement('aside'); el.className = 'notes'; slide.appendChild(el); }
  return el;
}

// Drag via the handle only (avoids caret / nav conflicts inside contenteditable body).
function attachNotesDrag(handle, el, slide, sid) {
  if (handle._dragBound) return; handle._dragBound = true;
  let startX = 0, startY = 0, baseX = 0, baseY = 0, dragging = false;
  handle.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    const m = notesModel(sid);
    dragging = true;
    startX = e.clientX; startY = e.clientY;
    baseX = m.x || 0; baseY = m.y || 0;
    handle.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    e.preventDefault(); e.stopPropagation();
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const m = notesModel(sid);
    m.x = baseX + (e.clientX - startX);
    m.y = baseY + (e.clientY - startY);
    el.style.transform = `translate(${m.x}px, ${m.y}px)`;
  });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
    save();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// Toggle edit affordances on one note. In edit mode the editable region is an
// inner `.notes-body` (NOT the <aside> itself) — this keeps the non-editable drag
// handle out of the caret's flow (an empty contenteditable whose only child is a
// contenteditable=false node drops keystrokes). On exit we UNWRAP the body so the
// exported/present DOM is a plain <aside class="notes">…text…</aside> (kept, hidden).
function decorateNote(el, slide, sid, on) {
  if (!el) return;
  if (on) {
    el.classList.add('notes-editing');
    let handle = el.querySelector(':scope > .notes-handle');
    if (!handle) {
      handle = document.createElement('span');
      handle.className = 'notes-handle'; handle.dataset.editorChrome = '1';
      handle.contentEditable = 'false'; handle.textContent = '⠿ 拖动备注';
      el.appendChild(handle);
      attachNotesDrag(handle, el, slide, sid);
    }
    let body = el.querySelector(':scope > .notes-body');
    if (!body) {
      body = document.createElement('div');
      body.className = 'notes-body';
      // move every existing child (the note text) into the editable body, keep handle out
      Array.from(el.childNodes).forEach((n) => { if (n !== handle) body.appendChild(n); });
      el.insertBefore(body, handle);
    }
    body.setAttribute('contenteditable', 'true');
    const m = store.slides[sid] && store.slides[sid].notes;
    el.style.transform = (m && (m.x || m.y)) ? `translate(${m.x || 0}px, ${m.y || 0}px)` : '';
    // Collapsed by default; a chip toggles the card open so the canvas is unoccluded.
    let chip = el.parentElement.querySelector(':scope > .notes-chip');
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button'; chip.className = 'notes-chip'; chip.dataset.editorChrome = '1';
      chip.addEventListener('click', () => {
        const open = el.classList.toggle('notes-open');
        chip.classList.toggle('on', open);
        open ? openNotes.add(sid) : openNotes.delete(sid);
      });
      el.parentElement.insertBefore(chip, el);
    }
    el.classList.toggle('notes-open', openNotes.has(sid));
    chip.classList.toggle('on', openNotes.has(sid));
    refreshNoteChip(el, chip);
  } else {
    const handle = el.querySelector(':scope > .notes-handle');
    if (handle) handle.remove();
    const chip = el.parentElement && el.parentElement.querySelector(':scope > .notes-chip');
    if (chip) chip.remove();
    openNotes.delete(sid);
    const body = el.querySelector(':scope > .notes-body');
    if (body) {                            // unwrap: hoist body children back onto the aside
      while (body.firstChild) el.insertBefore(body.firstChild, body);
      body.remove();
    }
    el.classList.remove('notes-editing', 'notes-open', 'dragging');
    el.removeAttribute('contenteditable');
    el.style.transform = '';               // present/export: no leftover transform
  }
}

function setEditableNotes(on) {
  liveSlides().forEach((slide) => decorateNote(noteEl(slide), slide, sidOf(slide), on));
}

// Persisted page titles (renamed from the Studio rail): applied at boot/rehydrate
// so a rename survives reloads and bakes into exported HTML like other edits.
// `pristineTitles` keeps the authored data-title (or empty) so undo can drop a
// rename instead of leaving the last title stuck on the DOM.
const pristineTitles = new Map();
function applySlideTitles() {
  liveSlides().forEach((slide) => {
    const sid = sidOf(slide);
    if (!pristineTitles.has(sid)) pristineTitles.set(sid, slide.dataset.title || '');
    const s = store.slides[sid];
    const t = s && typeof s.title === 'string' ? s.title : pristineTitles.get(sid);
    if (t) slide.dataset.title = t;
    else slide.removeAttribute('data-title');
  });
}

// Boot restore: apply persisted notes (re-creating the aside if it was added
// in a prior session), so exported/reloaded DOM keeps the note (hidden for
// audience). `pristineNotes` lets undo drop a note override and go back to the
// authored HTML instead of leaving the last edited text stuck on the slide.
const pristineNotes = new Map();
function restoreNotes() {
  liveSlides().forEach((slide) => {
    const sid = sidOf(slide);
    if (!pristineNotes.has(sid)) {
      const cur = noteEl(slide);
      pristineNotes.set(sid, cur ? cur.innerHTML : null);
    }
    const s = store.slides[sid];
    const hasOverride = s && s.notes && typeof s.notes.text === 'string';
    let el = noteEl(slide);
    if (hasOverride) {
      el = ensureNoteEl(slide, true);
      el.innerHTML = s.notes.text;
    } else if (pristineNotes.get(sid) !== null) {
      if (!el) el = ensureNoteEl(slide, true);
      el.innerHTML = pristineNotes.get(sid);
    } else if (el) {
      el.remove();
    }
  });
}

// Toolbar "＋备注": create (empty, focused) or focus the current slide's note.
function addNote() {
  const slide = liveSlides()[editIdx];
  if (!slide) return;
  const sid = sidOf(slide);
  let el = noteEl(slide);
  if (!el) {
    el = ensureNoteEl(slide, true);
    notesModel(sid).text = '';
    decorateNote(el, slide, sid, true);
    save();
  } else {
    decorateNote(el, slide, sid, true);
  }
  const body = el.querySelector('.notes-body') || el;
  body.focus();
  // place the caret inside the editable body so typing lands here immediately.
  try {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(body);
    range.collapse(false);
    sel.removeAllRanges(); sel.addRange(range);
  } catch (_) {}
}

// ===========================================================================
// 5. Block content editor panel (textarea, live-render for markdown & html)
// ===========================================================================
let blockEditPanel = null;
function buildBlockEditor() {
  const p = document.createElement('div');
  p.id = 'deck-blockedit'; p.dataset.editorChrome = '1';
  p.innerHTML = `<header><span class="be-kind">SOURCE</span><span>live preview</span></header>
    <textarea spellcheck="false"></textarea>
    <div class="be-row"><button class="be-close">Close</button></div>`;
  document.body.appendChild(p);
  return p;
}
function openBlockEditor(slide, sid, model, el) {
  if (model.type === 'image') {
    const src = prompt('Image URL or data-URL:', model.src || '');
    if (src != null) { model.src = src; renderBlock(slide, sid, model); save(); }
    return;
  }
  if (!blockEditPanel) blockEditPanel = buildBlockEditor();
  const ta = blockEditPanel.querySelector('textarea');
  blockEditPanel.querySelector('.be-kind').textContent =
    model.type === 'markdown' ? 'MARKDOWN SOURCE' : 'HTML SOURCE';
  ta.value = model.content || '';
  blockEditPanel.style.display = 'flex';
  ta.focus();
  const onInput = () => { model.content = ta.value; renderBlock(slide, sid, model); save(); };
  ta.oninput = onInput;                          // live render + persist raw source
  blockEditPanel.querySelector('.be-close').onclick = () => { blockEditPanel.style.display = 'none'; ta.oninput = null; };
}

// ===========================================================================
// 6. Inline text editing (contenteditable) — stable eids "<sid>:<n>"
// ===========================================================================
const TEXT_SEL = 'h1,h2,h3,h4,p,li,figcaption,.takeaway';   // legacy order preserved for stored eids
const EXTRA_TEXT_SEL = 'td,th,caption,blockquote,dt,dd,h5,h6,div,span';
const pristineInlineCss = new Map();

function assignEids() {
  liveSlides().forEach((slide) => {
    const sid = sidOf(slide);
    let n = 0;
    slide.querySelectorAll(TEXT_SEL).forEach((el) => {
      if (el.closest('.edit-overlay, aside.notes')) return;
      el.dataset.eid = sid + ':' + (n++);
    });
    // Extra text units (table cells, h5/h6, blockquote, leaf divs/spans) appended AFTER
    // legacy indices and never nested inside another [data-eid] so innerHTML overrides never conflict.
    slide.querySelectorAll(EXTRA_TEXT_SEL).forEach((el) => {
      if (el.dataset.eid || el.closest('.edit-overlay, aside.notes, [data-editor-chrome], button, a')) return;
      if (el.closest('[data-eid]') || el.querySelector('[data-eid]')) return;
      if (el.querySelector('table,ul,ol,pre,svg,img')) return;
      if (el.tagName === 'DIV' || el.tagName === 'SPAN') {
        const directText = Array.from(el.childNodes).some((c) => c.nodeType === 3 && c.textContent.trim().length > 0);
        if (!directText || el.children.length > 4) return;
      }
      el.dataset.eid = sid + ':' + (n++);
    });
    // Pass 3: movable PPT color shapes and images (never full-bleed backgrounds).
    slide.querySelectorAll('.thu-fill, img').forEach((el) => {
      if (el.dataset.eid || el.closest('.edit-overlay, aside.notes, [data-editor-chrome]')) return;
      const st = el.getAttribute('style') || '';
      const wm = st.match(/width\s*:\s*([\d.]+)px/i), hm = st.match(/height\s*:\s*([\d.]+)px/i);
      if (wm && hm && parseFloat(wm[1]) >= 1200 && parseFloat(hm[1]) >= 680) return;
      if (el.classList.contains('thu-fill')) el.dataset.shape = '1';
      el.dataset.eid = sid + ':' + (n++);
    });
    // Pass 4: whole <table> objects (table-level move & column resize). Appended after
    // Pass 1-3 with collision-safe numbering so previously stored eids never shift.
    let maxEidN = 0;
    slide.querySelectorAll('[data-eid]').forEach((el) => {
      const m = /:(\d+)$/.exec(el.dataset.eid || '');
      if (m) maxEidN = Math.max(maxEidN, parseInt(m[1], 10) + 1);
    });
    slide.querySelectorAll('table').forEach((el) => {
      if (el.closest('.edit-overlay, aside.notes, [data-editor-chrome], .promoted-hidden')) return;
      el.dataset.tblObj = '1';
      if (!el.dataset.eid) el.dataset.eid = sid + ':' + (maxEidN++);
    });
    slide.querySelectorAll('[data-eid]').forEach((el) => {
      if (!pristineInlineCss.has(el.dataset.eid)) pristineInlineCss.set(el.dataset.eid, el.getAttribute('style') || '');
      if (el.tagName === 'TABLE' && !pristineColWidths.has(el.dataset.eid)) pristineColWidths.set(el.dataset.eid, currentTableColWidths(el));
    });
  });
}
function baseTransformOf(baseCss) {
  const m = (baseCss || '').match(/(?:^|;)\s*transform\s*:\s*([^;]+)/i);
  return m ? m[1].trim() : '';
}
function applyGeoTransform(el, baseTf, g) {
  const parts = [];
  // translate FIRST (outermost): guarantees exact screen-space slide-local dx/dy even when
  // the template's own base transform includes scale() or rotate().
  if (g && (g.dx || g.dy)) parts.push('translate(' + Math.round(g.dx || 0) + 'px, ' + Math.round(g.dy || 0) + 'px)');
  if (baseTf && baseTf !== 'none') parts.push(baseTf);
  if (parts.length) el.style.transform = parts.join(' ');
  else el.style.removeProperty('transform');
  if (g && g.w) el.style.width = Math.round(g.w) + 'px';
  if (g && g.h) el.style.height = Math.round(g.h) + 'px';
  if (g && g.hidden) el.style.visibility = 'hidden'; else el.style.visibility = '';
}
function applyTextStyles() {
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    slide.querySelectorAll('[data-eid]').forEach((el) => {
      if (el.closest('.edit-overlay')) return;
      const base = pristineInlineCss.get(el.dataset.eid) || '';
      if (base) el.setAttribute('style', base); else el.removeAttribute('style');
      const st = s && s.styles && s.styles[el.dataset.eid];
      if (st && typeof st === 'object') {
        Object.entries(st).forEach(([k, v]) => { el.style[k] = (v != null ? v : ''); });
      }
      const g = s && s.geo && s.geo[el.dataset.eid];
      applyGeoTransform(el, baseTransformOf(base), g);
    });
  });
  applyTableColStyles();
  applyImageOverrides();
}
const pristineImgSrc = new Map();
function applyImageOverrides() {
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    slide.querySelectorAll('img[data-eid]').forEach((el) => {
      if (el.closest('.edit-overlay')) return;
      if (!pristineImgSrc.has(el.dataset.eid)) pristineImgSrc.set(el.dataset.eid, el.getAttribute('src') || '');
      const override = s && s.images && s.images[el.dataset.eid];
      const want = override || pristineImgSrc.get(el.dataset.eid) || '';
      if (el.getAttribute('src') !== want) el.setAttribute('src', want);
    });
  });
}
function nudgeAuthored(key, step) {
  const el = selectedAuthoredEl;
  if (!el || !el.dataset.eid || /^(TD|TH)$/.test(el.tagName) || el.tagName === 'TABLE') return false;
  const slide = el.closest('section.slide'); if (!slide) return false;
  const sid = sidOf(slide), eid = el.dataset.eid;
  const st = slideStoreBySid(sid);
  st.geo ||= {};
  const g = Object.assign({ dx: 0, dy: 0 }, st.geo[eid] || {});
  if (key === 'ArrowLeft') g.dx -= step;
  else if (key === 'ArrowRight') g.dx += step;
  else if (key === 'ArrowUp') g.dy -= step;
  else if (key === 'ArrowDown') g.dy += step;
  st.geo[eid] = g;
  applyGeoTransform(el, baseTransformOf(pristineInlineCss.get(eid) || ''), g);
  save();   // debounced: a burst of arrow nudges collapses into one undo entry
  if (window.__lcDeckStudio && typeof window.__lcDeckStudio.refreshAuthoredPos === 'function') window.__lcDeckStudio.refreshAuthoredPos();
  return true;
}
function applyTextOverrides() {
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    if (!s || !s.texts) return;
    for (const [eid, html] of Object.entries(s.texts)) {
      const el = slide.querySelector(`[data-eid="${CSS.escape(eid)}"]`);
      if (el && !el.closest('.edit-overlay')) el.innerHTML = html;
    }
  });
}
function setEditableText(on) {
  if (!on && textEditEl) endTextEdit(false);
  liveSlides().forEach((slide) => {
    slide.querySelectorAll('[data-eid]').forEach((el) => {
      if (el === textEditEl && on) { el.setAttribute('contenteditable', 'true'); el.classList.add('editable-text'); }
      else { el.removeAttribute('contenteditable'); el.classList.remove('editable-text'); }
    });
  });
}
function isTypingTarget(t) {
  if (!t || t === document || t === window) return false;
  return !!(t.isContentEditable || (t.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
}
function clearAuthoredSelection(silent) {
  allSelectedAuthored().forEach((el) => el.classList.remove('lc-authored-sel'));
  selectedAuthoredEl = null;
  extraAuthoredSel = [];
  paintSelLayer();
  if (!silent && typeof window.__lcDeckStudio?.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
}
// Static decor (page numbers, data-lc-static elements) belongs to the slide design: it keeps
// its eid (assignEids unchanged) but is never object-selectable / editable / copyable.
// Whole-slide copy still includes it.
function isStaticDecorEl(el) {
  if (!el || typeof el.closest !== 'function') return false;
  return !!(el.closest('.thu-pagenum') || el.closest('[data-lc-static]'));
}
function selectAuthored(el, opts) {
  if (!el || !editing) return false;
  if (isStaticDecorEl(el)) return false;
  if (textEditEl && textEditEl !== el) endTextEdit(true);
  if (opts && opts.add) {
    if (el === selectedAuthoredEl) {
      el.classList.remove('lc-authored-sel');
      selectedAuthoredEl = extraAuthoredSel.pop() || null;
      if (selectedAuthoredEl) selectedAuthoredEl.classList.add('lc-authored-sel');
    } else if (extraAuthoredSel.indexOf(el) >= 0) {
      extraAuthoredSel = extraAuthoredSel.filter((x) => x !== el);
      el.classList.remove('lc-authored-sel');
    } else {
      addAuthoredToSelection(el);
    }
  } else {
    clearSelection(true);
    clearAuthoredSelection(true);
    selectedAuthoredEl = el;
    el.classList.add('lc-authored-sel');
  }
  updateStageHint();
  paintSelLayer();
  if (!(opts && opts.silent) && typeof window.__lcDeckStudio?.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
  return true;
}
function beginTextEdit(target, x, y) {
  if (!target || !editing) return false;
  if (isStaticDecorEl(target)) return false;
  if (target.tagName === 'TABLE' || target.tagName === 'FIGURE') { selectAuthored(target); return true; }
  if (textEditEl === target) { try { target.focus({ preventScroll: true }); } catch (_) {} return; }
  if (textEditEl) endTextEdit(true);
  const inBlock = target.classList.contains('eb-body');
  if (!inBlock && !target.hasAttribute('data-eid')) return;
  clearSelection(true);
  clearAuthoredSelection(true);
  textEditEl = target;
  textEditEl._lcBaseline = textEditEl.innerHTML;
  textEditEl.setAttribute('contenteditable', 'true');
  textEditEl.classList.add('editable-text', 'lc-inline-editing');
  if (inBlock) {
    const blk = target.closest('.edit-block');
    if (blk) {
      const blkModel = modelOfBlock(blk);
      if (blkModel) lcApplyBlockEditCounter(target, blkModel);
      clearExtraSel(); selectBlock(blk);
    }
  } else {
    selectedAuthoredEl = target;
    target.classList.add('lc-authored-sel');
  }
  try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (__) {} }
  try {
    const range = document.caretRangeFromPoint(x, y);
    if (range && target.contains(range.commonAncestorContainer)) {
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  } catch (_) {}
  updateStageHint();
  if (typeof window.__lcDeckStudio?.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
  return true;
}
function endTextEdit(reselect = true) {
  const el = textEditEl;
  if (!el) return;
  textEditEl = null;
  if (el.classList && el.classList.contains('eb-body')) lcClearBlockEditCounter(el);
  el.removeAttribute('contenteditable');
  el.classList.remove('lc-inline-editing');
  const changed = el.innerHTML !== el._lcBaseline;
  delete el._lcBaseline;
  if (el.classList.contains('eb-body')) {
    const blk = el.closest('.edit-block');
    const m = modelOfBlock(blk);
    if (m) m.content = el.innerHTML;
    if (changed) saveNow();
    if (reselect && editing && blk && blk.isConnected) selectBlock(blk);
  } else {
    if (el.hasAttribute('data-eid') && el.isConnected) {
      const eid = el.dataset.eid;
      const sid = eid.slice(0, eid.lastIndexOf(':'));
      slideStoreBySid(sid).texts[eid] = el.innerHTML;
    }
    if (changed) saveNow();
    if (reselect && editing && el.isConnected) selectAuthored(el);
  }
  if (document.activeElement === el) { try { el.blur(); } catch (_) {} }
  updateStageHint();
  if (typeof window.__lcDeckStudio?.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
}
function demoteSelectedBlock() {
  const info = selectedInfo();
  if (!info || info.model.promoted == null) return false;
  const el = info.el;
  clearSelection();
  demoteBlock(info.slide, info.sid, info.model, el);
  return true;
}
function findStudioBlockSpot(slide, sid, w, h) {
  const list = (slideStoreBySid(sid).blocks || []);
  if (!list.length) return { x: 110, y: 120 };
  const cw = slide.offsetWidth || 1280, ch = slide.offsetHeight || 720;
  const offsets = [];
  for (let k = 1; k <= 10; k++) {
    offsets.push([48 * k, 44 * k], [48 * k, 0], [0, 44 * k], [24 * k, 36 * k], [36 * k, 20 * k]);
  }
  for (const [ox, oy] of offsets) {
    const x = 110 + ox, y = 120 + oy;
    if (x < 16 || y < 16 || x + w > cw - 16 || y + h > ch - 16) continue;
    let overlap = 0;
    list.forEach((b) => {
      const bx = b.x || 0, by = b.y || 0, bw = b.w || w, bh = b.h || h;
      const iw = Math.max(0, Math.min(x + w, bx + bw) - Math.max(x, bx));
      const ih = Math.max(0, Math.min(y + h, by + bh) - Math.max(y, by));
      overlap += iw * ih;
    });
    if (overlap < w * h * 0.08) return { x, y };
  }
  return { x: 110 + list.length * 28, y: 120 + list.length * 24 };
}
function insertStudioBlock(type, opts = {}) {
  const slide = liveSlides()[editIdx];
  if (!slide) return null;
  const sid = sidOf(slide);
  const w = opts.w || (type === 'image' ? 360 : 440);
  const spot = findStudioBlockSpot(slide, sid, w, type === 'image' ? 240 : 120);
  const model = { id: nextId(), type, x: opts.x != null ? opts.x : spot.x, y: opts.y != null ? opts.y : spot.y, w };
  if (type === 'markdown') model.content = opts.content || '双击编辑文字';
  else if (type === 'html') model.content = opts.content || '<div style="padding:16px;border:1px solid currentColor;border-radius:8px">自定义 HTML / 公式 / 图示</div>';
  else if (type === 'image') model.src = opts.src || '';
  slideStoreBySid(sid).blocks.push(model);
  const el = renderBlock(slide, sid, model);
  saveNow();
  clearAuthoredSelection(true);
  selectBlock(el);
  updateStage();
  return el;
}

// Delegated: persist any inline text edit under its slide sid.
document.addEventListener('input', (e) => {
  if (!editing) return;
  const note = e.target.closest('aside.notes');
  if (note) {
    const slide = note.closest('section.slide');
    if (slide) { notesModel(sidOf(slide)).text = noteHtml(note); save(); }
    return;
  }
  // inline edit inside a (promoted) html free block -> persist its content
  const ebBody = e.target.closest('.eb-body');
  if (ebBody) {
    const blockEl = ebBody.closest('.edit-block');
    const slide = blockEl && blockEl.closest('section.slide');
    const sid = slide && sidOf(slide);
    const s = sid && store.slides[sid];
    const m = s && s.blocks && s.blocks.find((b) => b.id === blockEl.dataset.bid);
    if (m) { m.content = ebBody.innerHTML; save(); }
    return;
  }
  const el = e.target.closest('[data-eid]');
  if (!el || el.closest('.edit-overlay')) return;
  const eid = el.dataset.eid;
  const sid = eid.slice(0, eid.lastIndexOf(':'));
  slideStoreBySid(sid).texts[eid] = el.innerHTML;
  save();
});

// Cross-app paste: PowerPoint / WPS / browser / longcarve payload, unified through system clipboard.
document.addEventListener('paste', (e) => {
  if (!editing) return;
  if (lcPasteChooserOpen()) {
    // A paste chooser is already waiting for a decision: never stack/replace it (the second
    // paste must not reset the selected page or the parsing state). Flash + toast instead.
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    lcNotifyPasteChooserBusy();
    return;
  }
  const tgt = e.target;
  const typing = textEditEl || (tgt && tgt.closest && tgt.closest('[contenteditable="true"], [contenteditable=""], textarea, input'));
  if (typing) return; // native text paste when editing text
  const dt = e.clipboardData;
  if (!dt) return;
  const parts = readClipboardPartsSync(dt);
  // Only intercept when there is something meaningful on the clipboard (or internal model fallback).
  if (!parts.html && !parts.plain.trim() && !rtfParsedOf(parts) && !parts.imgBlob && !parts.payload && !parts.slidePayload && !parts.pptxFile && !parts.pptxUri && !clipboardModel && !clipboardSlidePayload) return;
  e.preventDefault();
  e.stopPropagation();
  doPasteParts(parts);
}, true);

// ===========================================================================
// 7. Slide navigation in edit mode (deck.js is dormant while editing)
// ===========================================================================
function showSlide(i) {
  const live = liveSlides();
  const nextIdx = Math.max(0, Math.min(live.length - 1, i));
  if (textEditEl) endTextEdit(false);
  if (nextIdx !== editIdx || i !== nextIdx) { clearSelection(true); clearAuthoredSelection(true); }
  editIdx = nextIdx;
  live.forEach((s, k) => s.classList.toggle('active', k === editIdx));
  hidePromoteBtn();
  if (toolbar && toolbar._layoutSel && live[editIdx]) toolbar._layoutSel.value = layoutOf(live[editIdx]);
  renderKnobPanel();                   // this slide's dials (dashi-style console)
  refreshFilmstrip();
  updateStage();                       // re-place + re-fit the newly active slide
  renderPins();                        // 批注手指 markers for THIS slide
  if (typeof window.__lcDeckStudio?.sync === 'function') window.__lcDeckStudio.sync();
}

// --- edit "stage" geometry ------------------------------------------------
// PowerPoint-like: the active slide keeps its FULL-VIEWPORT box (inset:0, so the
// autofit `zoom` behaves exactly as in present — zoom's offset scaling is a no-op
// at offset 0), and we place that box into the free rectangle purely with a CSS
// `transform: translate() scale()` (origin 0,0). The free rectangle = viewport
// minus the top toolbar and left filmstrip (+gap); the box is letterboxed to the
// live viewport aspect so the staged render is faithful to present. Content fit
// (zoom) is measured at natural layout first, then folded into the placement
// scale so the staged slide always fills the stage regardless of fit level.
const STAGE_GAP = 16;
// Studio stage zoom (1 = fit). updateStage folds it into the same translate+scale
// placement as fit, keeping the stage centre fixed; it never touches the slide's
// natural layout or the exported/present geometry.
let stageZoom = 1;
function setStageZoom(z) {
  stageZoom = Math.max(0.7, Math.min(1.4, Math.round(z * 100) / 100));
  updateStage();
  if (typeof window.__lcDeckStudio?.sync === 'function') window.__lcDeckStudio.sync();
}
function resetStageZoom() { setStageZoom(1); }
function contentNeed(slide) {
  // Whole-page imported slides are normalized 16:9 layouts (PPTX/absolute external page):
  // shapes may legitimately bleed past the page edge (rotation AABB, crop, effects) and
  // PowerPoint clips at the page boundary — that must never trigger fit-zoom shrinking.
  if (slide.dataset && slide.dataset.lcPageFit === '1') return 0;
  let minTop = Infinity, maxBot = -Infinity;
  const s = store.slides[sidOf(slide)];
  const sc = 1; // caller clears slide zoom & transform to natural 1:1 layout before measuring
  slide.querySelectorAll('*').forEach((el) => {
    if (/^deck-/.test(el.id || '')) return;
    if (el.closest('aside.notes') || el.closest('.eb-handle') || el.classList.contains('notes-handle')) return;
    if (el.classList.contains('eb-rs')) return;
    if (el.classList.contains('edit-overlay')) return;
    // Only a free block's own outer box counts: descendants may be clipped by overflow:hidden
    // (crop), rotated (AABB != visual box), or nested SVG/tile internals — they must not inflate need.
    const owner = el.closest('.edit-block');
    if (owner && el !== owner) return;
    const r = el.getBoundingClientRect();
    if (r.height === 0 || r.width === 0) return;
    // Neutralize drag/resize geo translate so dropping an object never changes stage fit/zoom.
    const g = (el.dataset && el.dataset.eid && s && s.geo) ? s.geo[el.dataset.eid] : null;
    const top = r.top - (g ? (g.dy || 0) * sc : 0);
    const bot = r.bottom - (g ? (g.dy || 0) * sc : 0);
    if (top < minTop) minTop = top;
    if (bot > maxBot) maxBot = bot;
  });
  return isFinite(minTop) ? (maxBot - minTop) : 0;
}

function updateStage() {
  if (!editing) return;
  const live = liveSlides();
  // clear any stale placement on all slides; only the active one gets staged
  live.forEach((s, k) => { if (k !== editIdx) { s.style.transform = ''; s.style.transformOrigin = ''; s.style.zoom = ''; } });
  const slide = live[editIdx];
  if (!slide) return;

  const vw = window.innerWidth, vh = window.innerHeight;
  // reserved margins (measured live so the ▤ toggle, Studio panels and resize
  // all track exactly). Studio mode uses the real grid panels; the legacy
  // floating toolbar / filmstrip are ignored even though they still exist as
  // hidden action holders.
  let topReserve = 64, leftReserve = 0, rightReserve = 0, bottomReserve = 0;
  const studioShell = document.getElementById('lc-studio');
  if (studioShell && document.documentElement.classList.contains('lc-studio-on')) {
    const top = studioShell.querySelector('.lcs-top');
    const left = studioShell.querySelector('.lcs-left');
    const right = studioShell.querySelector('.lcs-right');
    const bottom = studioShell.querySelector('.lcs-bottom');
    if (top) topReserve = top.getBoundingClientRect().bottom;
    if (left) leftReserve = left.getBoundingClientRect().right;
    if (right) rightReserve = Math.max(0, vw - right.getBoundingClientRect().left);
    if (bottom) bottomReserve = Math.max(0, vh - bottom.getBoundingClientRect().top);
  } else {
    if (toolbar && toolbar.style.display !== 'none') {
      const r = toolbar.getBoundingClientRect();
      if (r.height) topReserve = r.bottom;
    }
    const fsHidden = document.documentElement.classList.contains('fs-hidden');
    if (filmstrip && !fsHidden) {
      const r = filmstrip.getBoundingClientRect();
      if (r.width) leftReserve = r.right;
    }
  }
  const availX = leftReserve + STAGE_GAP, availY = topReserve + STAGE_GAP;
  const availW = Math.max(120, vw - availX - rightReserve - STAGE_GAP);
  const availH = Math.max(120, vh - availY - bottomReserve - STAGE_GAP);
  const aspect = vw / vh;
  let w = availW, h = w / aspect;
  if (h > availH) { h = availH; w = h * aspect; }
  const cx = availX + availW / 2, cy = availY + availH / 2;
  w *= stageZoom; h *= stageZoom;
  const left = cx - w / 2;
  const top = cy - h / 2;

  // 1) measure content at NATURAL full-viewport layout (transform + zoom cleared).
  slide.style.zoom = '';
  slide.style.transform = 'none';
  slide.style.transformOrigin = '0 0';
  const cs = getComputedStyle(slide);
  const avail = slide.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
  const need = contentNeed(slide);
  const fit = (need > avail + 1) ? Math.max(0.5, (avail / need) * 0.95) : 1;
  // 2) CONTENT FIT: `zoom` shrinks content within the (still full-viewport) box —
  //    the ONLY way to fit content taller than the viewport (a pure transform scales
  //    box+content together, preserving the overflow ratio → clipping). A pure inset
  //    box also fails: Chromium's `zoom` scales a fixed element's OFFSET (inset/translate)
  //    but NOT its transform-scaled size, so an inset box slides off-stage (verified:
  //    inset-left 202 + zoom .6 → x=121). We exploit that exact composition:
  //      x_final = translateX * zoom ,  w_final = vw * transformScale  (zoom ⊥ size)
  //    so we DIVIDE the translate by `fit` to cancel zoom's offset scaling, and use
  //    plain stageScale for the box size. Net: box fills the stage rect, content fitted.
  if (fit < 1) slide.style.zoom = fit.toFixed(3);
  const stageScale = w / vw;                 // scales the full-viewport box to the stage
  const tx = left / fit, ty = top / fit;     // compensate zoom's scaling of the offset
  slide.style.transform = `translate(${tx}px, ${ty}px) scale(${stageScale})`;
  paintSelLayer();
}

window.addEventListener('resize', () => { if (editing) requestAnimationFrame(updateStage); });

// ===========================================================================
// 8. Filmstrip sidebar — 分页面: add / delete / duplicate / drag-reorder
// ===========================================================================
let filmstrip = null;
function buildFilmstrip() {
  filmstrip = document.createElement('aside');
  filmstrip.id = 'deck-filmstrip'; filmstrip.dataset.editorChrome = '1';
  document.body.appendChild(filmstrip);
  refreshFilmstrip();
}
function refreshFilmstrip() {
  if (!filmstrip) return;
  // Studio builds its own thumbnail rail; the legacy filmstrip is display:none
  // there, so rebuilding 100+ cards on every slide change is pure waste.
  if (window.__lcDeckStudio) {
    if (filmstrip.firstChild) filmstrip.innerHTML = '';
    return;
  }
  const live = liveSlides();
  filmstrip.innerHTML = '';
  const add = document.createElement('button');
  add.className = 'fs-add'; add.textContent = '＋ New slide';
  add.onclick = () => addSlide();
  filmstrip.appendChild(add);

  live.forEach((slide, i) => {
    const card = document.createElement('div');
    card.className = 'fs-card' + (i === editIdx ? ' current' : '');
    card.draggable = true;
    card.dataset.idx = i;
    const title = slide.dataset.title || (slide.querySelector('h1,h2,h3')?.textContent || 'Slide').trim();
    card.innerHTML = `<span class="fs-idx">${i + 1}</span>
      <span class="fs-title">${escapeHtml(title.slice(0, 40))}</span>
      <span class="fs-sub">${escapeHtml(sidOf(slide) || '')}</span>
      <div class="fs-ops"><button data-op="dup">复制</button><button data-op="del">删除</button></div>`;
    card.addEventListener('click', (e) => { if (e.target.closest('.fs-ops')) return; showSlide(i); });
    card.querySelector('[data-op="dup"]').addEventListener('click', (e) => { e.stopPropagation(); duplicateSlide(i); });
    card.querySelector('[data-op="del"]').addEventListener('click', (e) => { e.stopPropagation(); deleteSlide(i); });

    // HTML5 drag reorder
    card.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; });
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      const r = card.getBoundingClientRect();
      const after = (e.clientY - r.top) > r.height / 2;
      card.classList.toggle('drop-after', after);
      card.classList.toggle('drop-before', !after);
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-before', 'drop-after'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
      const r = card.getBoundingClientRect();
      const after = (e.clientY - r.top) > r.height / 2;
      let to = i + (after ? 1 : 0);
      card.classList.remove('drop-before', 'drop-after');
      reorderSlide(from, to);
    });
    filmstrip.appendChild(card);
  });
}

// --- structural operations (persist order + created HTML, mark dirty for deck.js resync) ---
function markDirty() { structureDirty = true; }

function cleanSlideOuterHTML(slide, newSid) {
  const clone = slide.cloneNode(true);
  clone.querySelectorAll('.edit-overlay, [data-editor-chrome]').forEach((n) => n.remove());
  clone.querySelectorAll('[contenteditable]').forEach((n) => { n.removeAttribute('contenteditable'); n.classList.remove('editable-text'); });
  clone.querySelectorAll('[data-eid]').forEach((n) => n.removeAttribute('data-eid'));
  clone.querySelectorAll('[data-pid]').forEach((n) => n.removeAttribute('data-pid'));
  clone.querySelectorAll('.promoted-hidden').forEach((n) => n.classList.remove('promoted-hidden'));
  clone.classList.remove('active');
  clone.dataset.sid = newSid;
  return clone.outerHTML;
}

function insertSlideNode(node, atIdx) {
  const live = liveSlides();
  const ref = live[atIdx] || slideAnchor();
  document.body.insertBefore(node, ref);
  if (!pristineTitles.has(node.dataset.sid)) pristineTitles.set(node.dataset.sid, node.dataset.title || '');
  ensureOrder();
  markDirty(); saveNow(); showSlide(atIdx);
}

function addSlide() {
  const sid = 'n' + (++uid).toString(36);
  const html = `<section class="slide" data-sid="${sid}" data-title="New Slide">
    <h2>New slide</h2>
    <ul><li>Point one</li><li>Point two</li></ul>
    <p class="takeaway">👉 takeaway <span class="cite">[edit me]</span></p>
  </section>`;
  const node = nodeFromHTML(html);
  node.dataset.sid = sid;
  store.created[sid] = html;
  insertSlideNode(node, editIdx + 1);
  assignEids(); assignPids(); setEditableText(true); setEditableNotes(true);
}

function duplicateSlide(i) {
  const live = liveSlides();
  const src = live[i]; if (!src) return;
  const srcSid = sidOf(src);
  const sid = 'n' + (++uid).toString(36);
  const html = cleanSlideOuterHTML(src, sid);
  const node = nodeFromHTML(html);
  node.dataset.sid = sid;
  store.created[sid] = html;
  // copy edits (blocks get fresh ids; texts already baked into html)
  const srcStore = store.slides[srcSid];
  if (srcStore && srcStore.layout) slideStoreBySid(sid).layout = srcStore.layout;
  if (srcStore && srcStore.title) slideStoreBySid(sid).title = srcStore.title;
  if (srcStore && srcStore.blocks?.length) {
    const idMap = new Map();
    slideStoreBySid(sid).blocks = srcStore.blocks.map((b) => {
      const nb = Object.assign({}, b, { id: nextId() });
      idMap.set(b.id, nb.id);
      return nb;
    });
    if (srcStore.promoted) {                       // re-map promoted pids -> new block ids
      const np = {};
      for (const [pid, bid] of Object.entries(srcStore.promoted)) if (idMap.has(bid)) np[pid] = idMap.get(bid);
      slideStoreBySid(sid).promoted = np;
    }
  }
  insertSlideNode(node, i + 1);
  restoreBlocks(); assignEids(); assignPids(); applyPromotions(); setEditableText(true); setEditableNotes(true);
}

function deleteSlide(i, opts = {}) {
  const live = liveSlides();
  const inStudio = !!document.documentElement.classList.contains('lc-studio-on');
  if (live.length <= 1) {
    if (inStudio && typeof window.__lcDeckStudio?.toast === 'function') window.__lcDeckStudio.toast('至少需要保留一页幻灯片');
    else alert('At least one slide is required.');
    return false;
  }
  const slide = live[i]; if (!slide) return false;
  if (!inStudio && !opts.skipConfirm && !confirm(`Delete slide ${i + 1}?`)) return false;
  const sid = sidOf(slide);
  // Keep a restorable HTML snapshot (for undo in place, without losing edits) and remove from live order.
  if (!store.created[sid]) store.created[sid] = pristineSlideHtml.get(sid) || cleanSlideOuterHTML(slide, sid);
  ensureOrder();
  store.order = store.order.filter((s) => s !== sid);
  slide.remove();
  markDirty(); saveNow();
  showSlide(Math.min(i, liveSlides().length - 1));
  return true;
}

function reorderSlide(from, to) {
  const live = liveSlides();
  const node = live[from]; if (!node) return false;
  to = Math.max(0, Math.min(live.length, to));
  const insertAt = from < to ? to - 1 : to;
  if (from === insertAt) { if (window.__lcDeckStudio) window.__lcDeckStudio.sync(); return false; }
  const others = liveSlides().filter((s) => s !== node);
  const refNode = others[insertAt] || slideAnchor();
  document.body.insertBefore(node, refNode);
  ensureOrder();                        // store.order mirrors resulting DOM order exactly
  markDirty(); saveNow(); showSlide(insertAt);
  if (window.__lcDeckStudio) window.__lcDeckStudio.sync();
  return true;
}

// ===========================================================================
// 9. Toolbar (edit-only chrome) — blocks, theme, export/import, page ops
// ===========================================================================
let toolbar = null;
function buildToolbar() {
  toolbar = document.createElement('div');
  toolbar.id = 'deck-toolbar'; toolbar.dataset.editorChrome = '1';
  const mk = (label, title, fn) => {
    const b = document.createElement('button');
    b.textContent = label; b.title = title;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    return b;
  };
  const tag = document.createElement('span');
  tag.className = 'tb-tag'; tag.textContent = 'EDIT';

  // 雕龍 LongCarve mark: a cinnabar seal (印章) whose carved stroke is a
  // stylised dragon curl. Inline SVG so it survives single-file export and
  // needs no asset / font beyond the CJK wordmark.
  const logo = document.createElement('span');
  logo.className = 'tb-logo';
  logo.title = '雕龍 LongCarve Deck — 论文演讲引擎';
  logo.innerHTML =
    '<svg viewBox="0 0 32 32" aria-label="雕龍 LongCarve" role="img">' +
    '<defs><linearGradient id="lc-logo-g" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="#eccb7d"/><stop offset="1" stop-color="#c8482f"/>' +
    '</linearGradient></defs>' +
    '<rect x="2.2" y="2.2" width="27.6" height="27.6" rx="4.4" ' +
    'fill="rgba(200,72,47,.16)" stroke="#c8482f" stroke-width="2"/>' +
    // dragon: body curl + head hook, carved in one continuous stroke
    '<path d="M9 22.6c4.2 1.5 8.3.6 10.7-2.2 2.2-2.6 1.6-6-1.3-6.9-2.4-.8-4.4.8-4.2 2.7' +
    '.2 1.6 1.9 2.3 3.1 1.6" fill="none" stroke="url(#lc-logo-g)" stroke-width="2.1" ' +
    'stroke-linecap="round" stroke-linejoin="round"/>' +
    // horn / whisker strokes
    '<path d="M20.4 9.4l3.1-2.6M23.4 12.1l3.4-1.1" fill="none" stroke="#d9a441" ' +
    'stroke-width="1.7" stroke-linecap="round"/>' +
    '<circle cx="17.2" cy="16.1" r="1.05" fill="#eccb7d"/>' +
    '</svg>' +
    '<span class="tb-logo-wm"><span class="lc-cn">雕龍</span>' +
    '<span class="lc-en">LONGCARVE</span></span>';
  logo.addEventListener('click', (e) => e.stopPropagation());

  const diskDot = document.createElement('span');
  diskDot.style.cssText = 'font:600 11px/1 ui-monospace,monospace; white-space:nowrap;';
  diskDot.title = '编辑持久化状态：serve.py 运行时每次修改自动写入 edits.json';
  toolbar._diskDot = diskDot;

  const themeSel = document.createElement('select');
  themeSel.title = 'Theme (t to cycle)';
  [['', 'Dark-Tech'], ['atlas', 'Atlas 纸本'], ['longcarve', '雕龍 LongCarve'], ['longcarve2', '雕龍 2.0 金石留白'], ['thu', '清华紫 THU'], ['thu-dark', '清华紫·夜'], ['thu-ppt', '清华·顶边白底'], ['minimal', 'Minimal']].forEach(([v, l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = l; themeSel.appendChild(o);
  });
  themeSel.value = store.theme || '';
  themeSel.addEventListener('change', () => applyTheme(themeSel.value));
  themeSel.addEventListener('click', (e) => e.stopPropagation());
  toolbar._themeSel = themeSel;

  const layoutSel = document.createElement('select');
  layoutSel.title = '布局 Layout (current slide)';
  LAYOUTS.forEach(([v, l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = l; layoutSel.appendChild(o);
  });
  layoutSel.addEventListener('change', () => setSlideLayout(layoutSel.value));
  layoutSel.addEventListener('click', (e) => e.stopPropagation());
  toolbar._layoutSel = layoutSel;

  const sep = () => { const s = document.createElement('span'); s.className = 'tb-sep'; return s; };

  // 透视眼 / 批注手指 — modal pickers, so they keep a pressed state (.tb-on)
  const xrayBtn = mk('👁 透视', '透视眼：点组件看它的类型与代码 (Esc 退出)', () => setPickMode('xray'));
  const noteBtn = mk('☝ 批注', '批注手指：点组件写意见给 AI，自动建 board 卡 (Esc 退出)', () => setPickMode('note'));
  toolbar._xrayBtn = xrayBtn; toolbar._noteBtn = noteBtn;

  toolbar.append(
    logo,
    tag,
    diskDot,
    mk('＋Markdown', 'Add a Markdown block', () => addBlock('markdown')),
    mk('＋Image', 'Add an image block (or paste an image)', () => addBlock('image')),
    mk('＋HTML', 'Add a raw HTML block (AI animations/demos)', () => addBlock('html')),
    mk('＋备注', 'Add / focus this slide\'s speaker note (hidden from audience)', addNote),
    sep(),
    xrayBtn,
    noteBtn,
    sep(),
    // --- arrange group (PPTist): align to slide with 1 block selected, align
    //     within the selection with 2+, distribute with 3+. Shift-click to extend.
    mk('⇤', '左对齐 (选中 1 个=对齐页面, 2 个以上=对齐选区)', () => alignSelection('left')),
    mk('⇔', '水平居中', () => alignSelection('hcen')),
    mk('⇥', '右对齐', () => alignSelection('right')),
    mk('⤒', '顶对齐', () => alignSelection('top')),
    mk('⇕', '垂直居中', () => alignSelection('vcen')),
    mk('⤓', '底对齐', () => alignSelection('bottom')),
    mk('⋯↔', '水平等距分布 (需选中 3 个以上)', () => distributeSelection('h')),
    mk('⋮↕', '垂直等距分布 (需选中 3 个以上)', () => distributeSelection('v')),
    mk('↑层', '置于顶层', () => bumpLayer('front')),
    mk('↓层', '置于底层', () => bumpLayer('back')),
    mk('🔒', '锁定 / 解锁选中块 (锁定后不可拖拽缩放)', toggleLock),
    sep(),
    // "Promote all" is OPT-IN (?promoteall=1) because it is currently unsafe:
    // promotion re-parents a clone into the slide-level .edit-overlay, so any CSS
    // that depends on the original ancestor chain (.cols > .col ul, figure img
    // max-width, …) stops matching; only w is frozen (never h) so a reflow can
    // overlap the next block; and the px rect is a one-shot snapshot that is not
    // recomputed on theme switch or text edit. On a two-col slide it also promotes
    // the whole .cols as ONE opaque box. Use named layouts (layout-*) instead, or
    // promote single elements via the hover ⤴ affordance and check the result.
    (new URLSearchParams(location.search).has('promoteall')
      ? mk('⇧ 全部提升 (实验)', '把本页所有元素提升为自由拖拽块。已知会破坏依赖祖先的样式，请改用命名布局 layout-*', promoteAllOnSlide)
      : ''),
    sep(),
    mk('◀', 'Previous slide', () => showSlide(editIdx - 1)),
    mk('▶', 'Next slide', () => showSlide(editIdx + 1)),
    mk('▤', 'Toggle filmstrip', () => { document.documentElement.classList.toggle('fs-hidden'); updateStage(); }),
    sep(),
    layoutSel,
    themeSel,
    sep(),
    mk('导出 HTML', 'Export standalone present-only .html', exportHtml),
    mk('导出 JSON', 'Export edits patch as JSON', exportJson),
    mk('导入 JSON', 'Import an edits patch JSON', importJson),
    mk('重置', 'Discard all edits for this deck', resetEdits),
    mk('✕', 'Exit edit mode (e)', exitToPresent),
  );
  document.body.appendChild(toolbar);
  renderDiskDot();
}

// ===========================================================================
// 10. Theme (persisted) — cycle '' -> longcarve -> longcarve2 -> thu -> thu-dark -> thu-ppt -> minimal
// ===========================================================================
const THEMES = ['', 'atlas', 'longcarve', 'longcarve2', 'thu', 'thu-dark', 'thu-ppt', 'minimal'];
function applyTheme(t) {
  document.documentElement.dataset.theme = t || '';
  store.theme = t || '';
  if (toolbar && toolbar._themeSel) toolbar._themeSel.value = store.theme;
  // theme is NOT content -> persist directly, do NOT push an undo/redo history entry.
  suppressHistory = true; saveNow(); suppressHistory = false;
  // Mirror the theme to a peer window (audience/presenter) via deck.js's sync
  // channel. broadcastTheme is a no-op while deck.js is applying a REMOTE theme,
  // so presenter⇄audience never ping-pong.
  if (typeof window.__lcDeckBroadcastTheme === 'function') window.__lcDeckBroadcastTheme(t || '');
  if (typeof window.__lcDeckStudio?.themeChanged === 'function') window.__lcDeckStudio.themeChanged(t || '');
}
// deck.js applies remote theme messages through this hook so the dropdown +
// persistence stay in sync (not just document.documentElement.dataset.theme).
window.__lcDeckApplyTheme = applyTheme;
function cycleTheme() {
  const cur = document.documentElement.dataset.theme || '';
  const i = THEMES.indexOf(cur);
  applyTheme(THEMES[(i + 1) % THEMES.length]);
}

// ===========================================================================
// 11. Export / Import (Blob + a.download / <input type=file>)
// ===========================================================================
function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function slugify(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'deck'; }

function exportJson() {
  saveNow();
  download(slugify(DECK_TITLE) + '.edits.json', JSON.stringify(store, null, 2), 'application/json');
}

// Standalone present-only HTML: clone the live doc (edits + structure already in
// DOM), strip editor chrome + the editor <script>, drop contenteditable.
function exportHtml() {
  const wasEditing = editing;
  if (wasEditing) setEditing(false);      // ensure chrome/contenteditable are off in the snapshot
  const clone = document.documentElement.cloneNode(true);
  clone.querySelectorAll('[data-editor-chrome="1"]').forEach((n) => n.remove());
  clone.querySelectorAll('#deck-editor, #deck-toolbar, #deck-filmstrip, #deck-blockedit').forEach((n) => n.remove());
  clone.querySelectorAll('#deck-block-css').forEach(() => {});   // keep structural block CSS
  clone.querySelectorAll('[contenteditable]').forEach((n) => { n.removeAttribute('contenteditable'); n.classList.remove('editable-text'); });
  clone.querySelectorAll('.edit-block.interactive').forEach((n) => n.classList.remove('interactive'));
  clone.querySelectorAll('.edit-block.dragging').forEach((n) => n.classList.remove('dragging'));
  // FRAGMENTS: a standalone export is a static, fully-readable copy — strip the
  // reveal mechanism entirely (classes + state) so every fragment renders as plain,
  // visible content and nothing is ever left permanently hidden.
  clone.querySelectorAll('.fragment').forEach((n) => n.classList.remove(
    'fragment', 'visible', 'current-fragment',
    'fade-in', 'fade-out', 'fade-up', 'grow', 'highlight-red', 'highlight-current-red'));
  clone.classList.remove('editing');
  const html = '<!DOCTYPE html>\n<html lang="' + (clone.getAttribute('lang') || 'en') + '">' +
    clone.innerHTML + '</html>';
  download(slugify(DECK_TITLE) + '.present.html', html, 'text/html');
  if (wasEditing) setEditing(true);
}

function importJson() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'application/json,.json';
  inp.addEventListener('change', () => {
    const file = inp.files && inp.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data || typeof data !== 'object') throw new Error('not an object');
        store = Object.assign(emptyStore(), data);
        saveNow();
        try { sessionStorage.removeItem(HIST_KEY); } catch (_) {}   // fresh history for imported edits
        sessionStorage.setItem(RESUME_KEY, '1');   // re-enter edit mode after reload
        location.reload();
      } catch (err) { alert('Import failed: ' + err.message); }
    };
    reader.readAsText(file);
  });
  inp.click();
}

function resetEdits() {
  if (!confirm('Discard ALL edits for this deck?')) return;
  localStorage.removeItem(LS_KEY);
  try { sessionStorage.removeItem(HIST_KEY); } catch (_) {}
  location.reload();
}

// ===========================================================================
// 11.5 透视眼 (X-ray) + 批注手指 (feedback pin)
// ---------------------------------------------------------------------------
// Two edit-mode "pick a component" tools sharing one picker:
//   xray  — read-only: WHAT is this thing (component kind) and what is its code
//   note  — write: a human remark about THIS component, filed as a board issue
// Both address a component the same way: the child-index PATH from the slide root
// (stable across window sizes and re-renders, re-resolvable by any agent that
// reopens the deck) plus the slide's sid / index / data-title. That address is
// what closes the loop — the board card carries it, so the agent that picks the
// card up knows exactly which element on which page the human pointed at.
// ===========================================================================
const COMPONENT_KINDS = [
  ['[data-bid]',             '自由块 free block'],
  ['.kcard',                 '旋钮卡 kcard'],
  ['.knob-grid',             '旋钮网格 knob-grid'],
  ['.cite',                  '在文引用 cite'],
  ['.takeaway',              '页尾结论 takeaway'],
  ['.kpi-num',               'KPI 数字'],
  ['.kpi',                   'KPI 块'],
  ['.badge',                 '标签 badge'],
  ['.eq',                    '块公式 eq'],
  ['.q',                     '研究问题 callout'],
  ['.note',                  '补充说明 note'],
  ['.mermaid',               'Mermaid 图'],
  ['.katex-display, .katex', 'KaTeX 公式'],
  ['figure',                 '图 figure'],
  ['img',                    '图片 img'],
  ['pre',                    '代码块 pre'],
  ['table',                  '表格 table'],
  ['.fragment',              'fragment 步进元素'],
  ['li',                     '列表项 li'],
  ['ul, ol',                 '列表'],
  ['.col',                   '栏 col'],
  ['.cols',                  '双栏容器 cols'],
  ['h1, h2, h3, h4',         '标题'],
  ['p',                      '段落 p'],
  ['aside.notes',            '讲者备注 notes'],
  ['section.slide',          '整页 slide'],
];
function componentKind(el) {
  for (const [sel, label] of COMPONENT_KINDS) { if (el.matches(sel)) return label; }
  return el.tagName.toLowerCase();
}
// climb to the nearest element that reads as a "component" to a human
function pickTargetAt(x, y) {
  let el = document.elementFromPoint(x, y);
  if (el && el.nodeType !== 1) el = el.parentElement;
  if (!el || el.closest('[data-editor-chrome]')) return null;
  const slide = el.closest('section.slide');
  if (!slide) return null;
  if (el === slide) return el;
  for (const [sel] of COMPONENT_KINDS) {
    const hit = el.closest(sel);
    if (hit && slide.contains(hit)) return hit;
  }
  return el;
}
function pathOf(slide, el) {
  if (typeof window.__deckElPath === 'function') return window.__deckElPath(slide, el);
  const p = [];
  let n = el;
  while (n && n !== slide) {
    const par = n.parentElement;
    if (!par) return null;
    p.push(Array.prototype.indexOf.call(par.children, n));
    n = par;
  }
  return (n === slide) ? p.reverse() : null;
}
function elByPath(slide, path) {
  if (typeof window.__deckPathEl === 'function') return window.__deckPathEl(slide, path);
  let n = slide;
  for (const i of path) { if (!n || !n.children[i]) return null; n = n.children[i]; }
  return n;
}

// --- the component address every tool speaks -------------------------------
function componentRef(el) {
  const slide = el.closest('section.slide');
  const sid = slide ? sidOf(slide) : '';
  const path = slide ? pathOf(slide, el) : null;
  const idx = liveSlides().indexOf(slide);
  return {
    deck: DECK_ID,
    slide: idx + 1,
    slides: liveSlides().length,
    sid,
    title: (slide && slide.dataset.title) || '',
    path: path || [],
    kind: componentKind(el),
    tag: el.tagName.toLowerCase(),
    cls: (el.getAttribute('class') || '').trim(),
    bid: el.dataset.bid || '',
  };
}
function refLabel(ref) {
  return `p${ref.slide}/${ref.slides} · ${ref.kind}` + (ref.path.length ? ` · path ${ref.path.join('.')}` : '');
}
// A clone with the editor's own scaffolding taken back off, so both the 透视眼
// card and the board card show the AUTHORED markup instead of contenteditable /
// data-eid / editable-text noise that only exists while editing.
function cleanClone(el) {
  const c = el.cloneNode(true);
  const strip = (n) => {
    n.removeAttribute('contenteditable');
    n.removeAttribute('data-eid');
    n.removeAttribute('data-pid');
    if (n.getAttribute && n.getAttribute('data-lc-edit-counter')) {
      n.removeAttribute('data-lc-edit-counter');
      n.style.removeProperty('transform');
      n.style.removeProperty('transform-origin');
    }
    n.classList.remove('editable-text', 'lc-pinned', 'notes-editing');
    if (n.getAttribute('class') === '') n.removeAttribute('class');
  };
  strip(c);
  c.querySelectorAll('*').forEach(strip);
  c.querySelectorAll('[data-editor-chrome], .notes-handle').forEach((n) => n.remove());
  return c;
}
// A readable indent of the element's own markup (no library: split tags onto
// lines, indent by depth). Good enough to READ; not a formatter contract.
function prettyHtml(html) {
  const parts = String(html).replace(/>\s*</g, '>\n<').split('\n');
  let depth = 0;
  return parts.map((raw) => {
    const line = raw.trim();
    if (!line) return '';
    if (/^<\//.test(line)) depth = Math.max(0, depth - 1);
    const out = '  '.repeat(depth) + line;
    if (/^<[^/!?]/.test(line) && !/\/>$/.test(line) && !/<\/[a-zA-Z]/.test(line)
      && !/^<(br|hr|img|input|meta|link|source)\b/i.test(line)) depth++;
    return out;
  }).filter(Boolean).join('\n');
}

// --- picker: hover highlight + click dispatch ------------------------------
let pickMode = null;                 // null | 'xray' | 'note'
let pickHi = null, pickHint = null;
function ensurePickChrome() {
  if (pickHi) return;
  pickHi = document.createElement('div');
  pickHi.id = 'deck-pick-hi'; pickHi.dataset.editorChrome = '1';
  pickHi.innerHTML = '<span class="ph-tag"></span>';
  document.body.appendChild(pickHi);
  pickHint = document.createElement('div');
  pickHint.id = 'deck-pick-hint'; pickHint.dataset.editorChrome = '1';
  document.body.appendChild(pickHint);
}
function setPickMode(mode) {
  ensurePickChrome();
  pickMode = (pickMode === mode) ? null : mode;
  const root = document.documentElement;
  root.classList.toggle('pick-on', !!pickMode);
  root.classList.toggle('pick-xray', pickMode === 'xray');
  root.classList.toggle('pick-note', pickMode === 'note');
  pickHi.style.display = 'none';
  pickHint.textContent = pickMode === 'xray'
    ? '透视眼：点任意组件看它的类型与代码 · Esc 退出'
    : '批注手指：点组件写一条给 AI 的意见（自动建 board 卡） · Esc 退出';
  if (toolbar) {
    if (toolbar._xrayBtn) toolbar._xrayBtn.classList.toggle('tb-on', pickMode === 'xray');
    if (toolbar._noteBtn) toolbar._noteBtn.classList.toggle('tb-on', pickMode === 'note');
  }
}
document.addEventListener('mousemove', (e) => {
  if (!pickMode || !editing) return;
  const el = pickTargetAt(e.clientX, e.clientY);
  if (!el) { pickHi.style.display = 'none'; return; }
  const r = el.getBoundingClientRect();
  pickHi.style.display = 'block';
  pickHi.style.left = r.left + 'px'; pickHi.style.top = r.top + 'px';
  pickHi.style.width = r.width + 'px'; pickHi.style.height = r.height + 'px';
  pickHi.querySelector('.ph-tag').textContent = componentKind(el);
});
document.addEventListener('click', (e) => {
  if (!pickMode || !editing) return;
  if (e.target.closest && e.target.closest('[data-editor-chrome]')) return;
  const el = pickTargetAt(e.clientX, e.clientY);
  if (!el) return;
  e.preventDefault(); e.stopPropagation();        // picking never edits/drags
  if (pickMode === 'xray') openXray(el); else openNote(el);
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && pickMode) { e.preventDefault(); e.stopPropagation(); setPickMode(pickMode); }
}, true);

// --- 透视眼 card ------------------------------------------------------------
let xrayEl = null;
function openXray(el) {
  if (!xrayEl) {
    xrayEl = document.createElement('div');
    xrayEl.id = 'deck-xray'; xrayEl.dataset.editorChrome = '1';
    xrayEl.innerHTML = `<header><span class="xr-kind"></span><span>透视眼 · X-RAY</span></header>
      <div class="xr-meta"></div>
      <pre><code></code></pre>
      <div class="xr-row">
        <button class="xr-copy">复制代码</button>
        <button class="xr-ref">复制锚点</button>
        <button class="xr-note">就这里提意见 →</button>
        <button class="xr-close">关闭</button>
      </div>`;
    document.body.appendChild(xrayEl);
    xrayEl.querySelector('.xr-close').onclick = () => { xrayEl.style.display = 'none'; };
  }
  const ref = componentRef(el);
  const model = el.dataset.bid ? blockModelById(el.dataset.bid) : null;
  xrayEl.querySelector('.xr-kind').textContent = ref.kind;
  xrayEl.querySelector('.xr-meta').innerHTML =
    `${refLabel(ref)}<br>&lt;${ref.tag}${ref.cls ? ' class="' + ref.cls + '"' : ''}&gt;`
    + (ref.title ? `<br>页标题：${ref.title}` : '')
    + (model ? `<br>块模型：type=${model.type} id=${model.id} ${Math.round(model.w || 0)}×${Math.round(model.h || 0)} @(${Math.round(model.x || 0)},${Math.round(model.y || 0)})` : '');
  const code = model && (model.type === 'markdown' || model.type === 'html')
    ? (model.content || '')                      // the SOURCE the human authored
    : prettyHtml(cleanClone(el).outerHTML);
  xrayEl.querySelector('code').textContent = code;
  xrayEl.querySelector('.xr-copy').onclick = () => copyText(code);
  xrayEl.querySelector('.xr-ref').onclick = () => copyText(JSON.stringify(ref));
  xrayEl.querySelector('.xr-note').onclick = () => { xrayEl.style.display = 'none'; openNote(el); };
  xrayEl.style.display = 'flex';
}
function blockModelById(bid) {
  const s = store.slides[sidOf(liveSlides()[editIdx])];
  const list = (s && s.blocks) || [];
  return list.find((m) => String(m.id) === String(bid)) || null;
}
function copyText(t) {
  try { navigator.clipboard.writeText(t); } catch (_) {}
}

// --- 批注手指: compose a remark, file it as a board issue -------------------
// The remark is persisted in the edits store FIRST (so nothing is ever lost if
// the board is unreachable / the deck runs from file://), then POSTed to
// serve.py's /__feedback__, which appends feedback.jsonl and creates the board
// card. The returned card id is written back onto the store entry.
let fbPanel = null;                    // NB: noteEl() above is the speaker-notes accessor
function openNote(el) {
  if (!fbPanel) {
    fbPanel = document.createElement('div');
    fbPanel.id = 'deck-note'; fbPanel.dataset.editorChrome = '1';
    fbPanel.innerHTML = `<header><span class="nt-kind"></span><span>批注 · FEEDBACK</span></header>
      <div class="nt-meta"></div>
      <textarea spellcheck="false" placeholder="给 AI 的意见：这个组件哪里不对、你想要什么效果、依据是什么…"></textarea>
      <div class="nt-row">
        <span class="nt-status"></span>
        <select class="nt-prio">
          <option value="P0">P0 必改</option>
          <option value="P1" selected>P1 该改</option>
          <option value="P2">P2 可选</option>
        </select>
        <button class="nt-cancel">取消</button>
        <button class="nt-send primary">建卡</button>
      </div>`;
    document.body.appendChild(fbPanel);
    fbPanel.querySelector('.nt-cancel').onclick = () => { fbPanel.style.display = 'none'; };
  }
  const ref = componentRef(el);
  fbPanel.querySelector('.nt-kind').textContent = ref.kind;
  fbPanel.querySelector('.nt-meta').textContent = refLabel(ref);
  const ta = fbPanel.querySelector('textarea');
  ta.value = '';
  fbPanel.querySelector('.nt-status').textContent = '';
  fbPanel.style.display = 'flex';
  ta.focus();
  fbPanel.querySelector('.nt-send').onclick = () => {
    const text = ta.value.trim();
    if (!text) { fbPanel.querySelector('.nt-status').textContent = '先写点什么'; return; }
    fileFeedback(ref, el, text, fbPanel.querySelector('.nt-prio').value);
  };
}
function feedbackList() {
  if (!Array.isArray(store.feedback)) store.feedback = [];
  return store.feedback;
}
function fileFeedback(ref, el, text, priority) {
  const status = fbPanel.querySelector('.nt-status');
  const entry = Object.assign({}, ref, {
    note: text, priority,
    snippet: (el.textContent || '').trim().slice(0, 160),
    html: prettyHtml(cleanClone(el).outerHTML).slice(0, 1200),
    deckTitle: DECK_TITLE,
    deckUrl: DECK_URL,
    ts: new Date().toISOString(),
    card: null, pending: true,
  });
  feedbackList().push(entry);
  suppressHistory = true; saveNow(); suppressHistory = false;   // never lose a human remark
  renderPins();
  status.textContent = '已存本地，正在建卡…';
  fetch('__feedback__', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  }).then((r) => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
    .then((d) => {
      entry.card = d && d.id ? d.id : null;
      entry.pending = false;
      suppressHistory = true; saveNow(); suppressHistory = false;
      status.textContent = entry.card ? `已建卡 #${entry.card}` : '已落盘（未建卡）';
      renderPins();
      setTimeout(() => { if (fbPanel) fbPanel.style.display = 'none'; }, 1200);
    })
    .catch((err) => {
      status.textContent = '看板不可达，已存本地：' + (err && err.message ? err.message : 'error');
    });
}

// --- pins: which components already carry a human remark -------------------
let pinLayer = [];
function renderPins() {
  pinLayer.forEach((n) => n.remove());
  pinLayer = [];
  document.querySelectorAll('.lc-pinned').forEach((n) => n.classList.remove('lc-pinned'));
  if (!editing) return;
  const slide = liveSlides()[editIdx];
  if (!slide) return;
  const sid = sidOf(slide);
  feedbackList().filter((f) => f.sid === sid).forEach((f) => {
    const el = Array.isArray(f.path) ? elByPath(slide, f.path) : null;
    if (!el || !el.getBoundingClientRect) return;
    el.classList.add('lc-pinned');
    const r = el.getBoundingClientRect();
    const b = document.createElement('div');
    b.className = 'lc-pin-badge'; b.dataset.editorChrome = '1';
    b.textContent = '📌' + (f.card ? ' #' + f.card : ' 待建卡') + ' ' + f.priority;
    b.style.left = Math.max(2, r.right - 96) + 'px';
    b.style.top = Math.max(2, r.top - 10) + 'px';
    b.title = f.note;
    document.body.appendChild(b);
    pinLayer.push(b);
  });
}
window.addEventListener('resize', () => { if (editing) renderPins(); });

// ===========================================================================
// 12. Mode toggle + deck.js resync
// ===========================================================================
function setEditing(on) {
  if (on && !editing) stageZoom = 1;
  if (!on) { deactivateFormatBrush(); colHover = null; activeMarqueeRect = null; document.documentElement.style.cursor = ''; }
  editing = on;
  // The presenter console scales the live slide into its frame; the editor must
  // never inherit that transform (hit-testing / drag math assume 1:1 pixels).
  if (on && typeof window.__lcDeckExitPresenter === 'function') window.__lcDeckExitPresenter();
  document.body.dataset.edit = on ? '1' : '';   // deck.js reads this to suspend nav
  if (on && !toolbar) buildToolbar();
  if (on && !filmstrip) buildFilmstrip();
  if (toolbar) toolbar.style.display = on ? 'flex' : 'none';
  if (toolbar && toolbar._themeSel) toolbar._themeSel.value = document.documentElement.dataset.theme || '';
  document.documentElement.classList.toggle('editing', on);
  if (!on) {                                    // leaving edit: drop picker chrome
    clearSelection(true);
    clearAuthoredSelection(true);
    if (pickMode) setPickMode(pickMode);
    if (xrayEl) xrayEl.style.display = 'none';
    if (fbPanel) fbPanel.style.display = 'none';
  }
  renderPins();
  setEditableText(on);
  setEditableNotes(on);
  // (re)decorate all blocks and toggle interactivity
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    if (!s || !s.blocks) return;
    s.blocks.forEach((model) => {
      const el = overlayFor(slide).querySelector(`[data-bid="${model.id}"]`);
      if (el) {
        if (on) { decorateBlock(el, slide, sidOf(slide), model); lcSyncBlockHandle(el, model); }
        el.classList.toggle('interactive', on);
        const body = el.querySelector('.eb-body');
        if (body && body !== textEditEl) { body.removeAttribute('contenteditable'); body.classList.remove('editable-text'); lcClearBlockEditCounter(body); }
      }
    });
  });
  if (on) refreshFilmstrip();
  else if (blockEditPanel) blockEditPanel.style.display = 'none';
  renderKnobPanel();                    // show/hide this slide's knob console
  if (!on) hidePromoteBtn();
  if (!on) {
    // Strip only the edit-stage PLACEMENT (transform). Keep `zoom`: our edit-fit
    // reuses deck.js autofit's exact formula/box, so the active slide already carries
    // deck.js's steady-state zoom (identical to what a present-mode resize converges
    // to). deck.js autofit is itself non-idempotent across renders, so re-triggering
    // it would only introduce its own variance — keeping our value is the most
    // faithful to present. Content is verified non-clipped either way.
    liveSlides().forEach((s) => { s.style.transform = ''; s.style.transformOrigin = ''; });
  }
  if (typeof window.__lcDeckStudio?.setEditing === 'function') window.__lcDeckStudio.setEditing(on);
}

// Enter edit mode; sync editIdx to whatever slide deck.js currently shows.
function enterEdit() {
  const live = liveSlides();
  const active = live.findIndex((s) => s.classList.contains('active'));
  editIdx = active < 0 ? 0 : active;
  setEditing(true);
  showSlide(editIdx);
  requestAnimationFrame(updateStage);   // re-measure once chrome has painted
}

// Exit to present mode. If structure changed, reload so deck.js re-captures the
// slide set (keeps nav + counter correct); otherwise just resync via the hash.
function exitToPresent() {
  setEditing(false);
  if (structureDirty) {
    saveNow();
    location.hash = '#' + (editIdx + 1);
    location.reload();
  } else {
    location.hash = '#' + (editIdx + 1);        // deck.js hashchange -> renders correct slide
  }
}

// ===========================================================================
// 12b. PowerPoint-grade editing layer — block SELECTION · UNDO/REDO · CLIPBOARD
// ---------------------------------------------------------------------------
// PRECEDENCE RULE (critical — do NOT hijack native text editing):
//   When focus is inside a contenteditable / textarea / input (`typing` == true,
//   computed in the keydown handler), Cmd/Ctrl+C/X/V/Z/Y FALL THROUGH to the
//   browser's native TEXT editing — we never intercept. The block-level
//   clipboard + structural undo/redo only fire when the user is NOT typing
//   (and, for copy/cut/delete, a free block is SELECTED). So: caret in a text
//   box -> native text undo/copy/paste; a block outline selected -> block ops.
// ===========================================================================

// ===========================================================================
// 9b. MAGNETIC ALIGNMENT + ARRANGE (absorbed from PPTist's editing model)
//
// Why this exists: free blocks used to be dropped at raw pixel deltas, so two
// blocks were never actually flush and nothing lined up with the slide centre.
// A desktop editor solves that with magnetism, not with a steadier hand.
//
// Coordinate space: every number here is SLIDE-LOCAL px — the same unit as
// model.x/y/w/h and as .edit-overlay's offset box (position:absolute; inset:0),
// so guides can be positioned with plain left/top and stay correct under the
// edit stage's zoom (the whole slide is transformed as one).
// ===========================================================================
const SNAP_TOL = 6;          // slide-local px; ~1 CSS px on screen at typical stage zoom

function overlayBox(slide) {
  const ov = overlayFor(slide);
  return { w: ov.offsetWidth || 0, h: ov.offsetHeight || 0 };
}

// Every other block on this slide as a local-px rect (skip the one being moved,
// and skip blocks that are not laid out yet).
function peerRects(slide, sid, selfId) {
  const s = store.slides[sid];
  if (!s || !s.blocks) return [];
  const ov = overlayFor(slide);
  return s.blocks.filter((b) => b.id !== selfId).map((b) => {
    const el = ov.querySelector(`[data-bid="${CSS.escape(b.id)}"]`);
    return { x: b.x || 0, y: b.y || 0,
             w: b.w || (el ? el.offsetWidth : 0), h: b.h || (el ? el.offsetHeight : 0) };
  }).filter((r) => r.w > 0 && r.h > 0);
}

// Returns {dx, dy, guides}. `edges` (resize only) restricts which of the moving
// box's own edges may snap: on an east-grip drag only the right edge is live, so
// snapping the left edge would drag the anchored side and feel broken.
function computeSnap(slide, sid, box, selfId, edges) {
  const { w: W, h: H } = overlayBox(slide);
  const peers = peerRects(slide, sid, selfId);
  const vTargets = [0, W / 2, W];      // slide left / centre / right
  const hTargets = [0, H / 2, H];
  peers.forEach((r) => {
    vTargets.push(r.x, r.x + r.w / 2, r.x + r.w);
    hTargets.push(r.y, r.y + r.h / 2, r.y + r.h);
  });
  const wantV = edges ? [] : [box.x, box.x + box.w / 2, box.x + box.w];
  const wantH = edges ? [] : [box.y, box.y + box.h / 2, box.y + box.h];
  if (edges) {
    if (edges.west) wantV.push(box.x);
    if (edges.east) wantV.push(box.x + box.w);
    if (edges.north) wantH.push(box.y);
    if (edges.south) wantH.push(box.y + box.h);
  }
  const best = (wants, targets) => {
    let d = 0, at = null, min = SNAP_TOL + 1;
    wants.forEach((wv) => targets.forEach((tv) => {
      const diff = tv - wv;
      if (Math.abs(diff) < Math.abs(min)) { min = diff; d = diff; at = tv; }
    }));
    return Math.abs(min) <= SNAP_TOL ? { d, at } : { d: 0, at: null };
  };
  const bv = best(wantV, vTargets), bh = best(wantH, hTargets);
  const guides = [];
  if (bv.at != null) guides.push({ axis: 'v', at: bv.at });
  if (bh.at != null) guides.push({ axis: 'h', at: bh.at });
  return { dx: bv.d, dy: bh.d, guides };
}

function drawGuides(slide, guides) {
  const ov = overlayFor(slide);
  clearGuides(slide);
  guides.forEach((g) => {
    const d = document.createElement('div');
    d.className = 'eb-guide eb-guide-' + g.axis;
    d.dataset.editorChrome = '1';
    if (g.axis === 'v') d.style.left = g.at + 'px'; else d.style.top = g.at + 'px';
    ov.appendChild(d);
  });
}
function clearGuides(slide) {
  overlayFor(slide).querySelectorAll('.eb-guide').forEach((n) => n.remove());
}

// Live x,y / w×h readout next to the block being manipulated — the thing that
// turns "roughly there" into a number you can reproduce on the next slide.
let badgeEl = null;
function showBadge(el, text) {
  try { const sb = document.getElementById('lc-selbar'); if (sb) sb.classList.remove('show'); } catch (_) {}
  if (!badgeEl) {
    badgeEl = document.createElement('div');
    badgeEl.id = 'deck-drag-badge';
    badgeEl.dataset.editorChrome = '1';
    document.body.appendChild(badgeEl);
  }
  const r = el.getBoundingClientRect();
  badgeEl.textContent = text;
  badgeEl.style.display = 'block';
  badgeEl.style.left = Math.round(r.left) + 'px';
  badgeEl.style.top = Math.max(2, Math.round(r.top) - 24) + 'px';
}
function hideBadge() { if (badgeEl) badgeEl.style.display = 'none'; }

// --- multi-selection ------------------------------------------------------
// selectedBlockEl stays the PRIMARY (all single-block code paths keep working);
// extraSel holds the additional Shift-clicked blocks. Align/distribute and drag
// operate on the union.
let extraSel = [];
function selectionEls() {
  const all = selectedBlockEl ? [selectedBlockEl, ...extraSel] : extraSel.slice();
  return all.filter((el) => el && el.isConnected);
}
function clearExtraSel() {
  extraSel.forEach((el) => el.classList.remove('eb-selected'));
  extraSel = [];
}
function toggleExtraSel(el) {
  if (el === selectedBlockEl) return;
  const i = extraSel.indexOf(el);
  if (i >= 0) { extraSel.splice(i, 1); el.classList.remove('eb-selected'); }
  else { extraSel.push(el); el.classList.add('eb-selected'); }
}
// Models (+ their pre-drag origin) for every co-moving block except the dragged one.
function coMoveModels(el, slide, sid) {
  const s = store.slides[sid];
  if (!s || !s.blocks) return [];
  return selectionEls().filter((o) => o !== el && o.closest('section.slide') === slide)
    .map((o) => {
      const m = s.blocks.find((b) => b.id === o.dataset.bid);
      return m && !m.locked ? { el: o, model: m, bx: m.x || 0, by: m.y || 0 } : null;
    }).filter(Boolean);
}

// --- arrange: align / distribute / z-order / lock --------------------------
// Align target: with 2+ blocks selected, align to the SELECTION's bounding box
// (PPTist/Office behaviour); with exactly one, align to the SLIDE. Distribute
// needs 3+ and spreads the middles evenly between the two extremes.
function arrangeModels() {
  const els = selectionEls();
  if (!els.length) return null;
  const slide = els[0].closest('section.slide');
  const sid = sidOf(slide);
  const s = store.slides[sid];
  if (!s || !s.blocks) return null;
  const items = els.filter((el) => el.closest('section.slide') === slide).map((el) => {
    const m = s.blocks.find((b) => b.id === el.dataset.bid);
    if (!m || m.locked) return null;
    return { el, m, w: m.w || el.offsetWidth, h: m.h || el.offsetHeight };
  }).filter(Boolean);
  return items.length ? { slide, sid, items } : null;
}
function paintArranged(ctx) {
  ctx.items.forEach(({ el, m }) => { lcApplyBlockTransform(el, m); });
  saveNow();
  updateStage();
}
function alignSelection(how) {
  const ctx = arrangeModels();
  if (!ctx) return;
  const { items } = ctx;
  const box = overlayBox(ctx.slide);
  let L = 0, T = 0, R = box.w, B = box.h;
  if (items.length > 1) {                    // align within the selection instead
    L = Math.min(...items.map((i) => i.m.x || 0));
    T = Math.min(...items.map((i) => i.m.y || 0));
    R = Math.max(...items.map((i) => (i.m.x || 0) + i.w));
    B = Math.max(...items.map((i) => (i.m.y || 0) + i.h));
  }
  items.forEach((i) => {
    if (how === 'left')   i.m.x = Math.round(L);
    if (how === 'hcen')   i.m.x = Math.round((L + R) / 2 - i.w / 2);
    if (how === 'right')  i.m.x = Math.round(R - i.w);
    if (how === 'top')    i.m.y = Math.round(T);
    if (how === 'vcen')   i.m.y = Math.round((T + B) / 2 - i.h / 2);
    if (how === 'bottom') i.m.y = Math.round(B - i.h);
  });
  paintArranged(ctx);
}
function distributeSelection(axis) {
  const ctx = arrangeModels();
  if (!ctx || ctx.items.length < 3) return;
  const items = ctx.items.slice().sort((a, b) =>
    axis === 'h' ? (a.m.x || 0) - (b.m.x || 0) : (a.m.y || 0) - (b.m.y || 0));
  const first = items[0], last = items[items.length - 1];
  const startC = axis === 'h' ? (first.m.x || 0) + first.w / 2 : (first.m.y || 0) + first.h / 2;
  const endC   = axis === 'h' ? (last.m.x || 0) + last.w / 2   : (last.m.y || 0) + last.h / 2;
  const step = (endC - startC) / (items.length - 1);
  items.forEach((i, n) => {
    if (n === 0 || n === items.length - 1) return;
    const c = startC + step * n;
    if (axis === 'h') i.m.x = Math.round(c - i.w / 2);
    else              i.m.y = Math.round(c - i.h / 2);
  });
  paintArranged(ctx);
}
// z-order: model.z drives style.zIndex (renderBlock applies it). Stored on the
// model so it survives export/import, unlike DOM sibling order which the editor
// rebuilds on every boot.
function bumpLayer(dir) {
  const ctx = arrangeModels();
  if (!ctx) return;
  const all = store.slides[ctx.sid].blocks;
  const zs = all.map((b) => b.z || 0);
  const hi = Math.max(0, ...zs), lo = Math.min(0, ...zs);
  ctx.items.forEach((i) => { i.m.z = (dir === 'front') ? hi + 1 : lo - 1; });
  ctx.items.forEach((i) => { i.el.style.zIndex = String(i.m.z); });
  saveNow();
}
function toggleLock() {
  const els = selectionEls();
  if (!els.length) return;
  const slide = els[0].closest('section.slide');
  const s = store.slides[sidOf(slide)];
  if (!s || !s.blocks) return;
  els.forEach((el) => {
    const m = s.blocks.find((b) => b.id === el.dataset.bid);
    if (!m) return;
    m.locked = !m.locked;
    el.classList.toggle('eb-locked', !!m.locked);
  });
  saveNow();
}
// Arrow-key nudge (1px, Shift = 10px) — the only way to place a block exactly.
function nudgeSelection(dx, dy) {
  const ctx = arrangeModels();
  if (!ctx) return false;
  ctx.items.forEach((i) => { i.m.x = (i.m.x || 0) + dx; i.m.y = (i.m.y || 0) + dy; });
  paintArranged(ctx);
  return true;
}

// ===========================================================================
// 9b. UNIFIED OBJECT SELECTION, SNAPPING, RESIZE & TABLE GEOMETRY (WPS model)
// ===========================================================================
let selLayerEl = null, selTableHandle = null, selColLine = null, selMarquee = null;
let selBoxPool = [], selGripList = [];
let activeMarqueeRect = null;

function overlayScale(slide) {
  const ov = overlayFor(slide), r = ov.getBoundingClientRect();
  return (r.width && ov.offsetWidth) ? (r.width / ov.offsetWidth) : 1;
}
function localBoxOf(slide, el) {
  const ov = overlayFor(slide), ovR = ov.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const sc = (ovR.width && ov.offsetWidth) ? ovR.width / ov.offsetWidth : 1;
  return { x: (r.left - ovR.left) / sc, y: (r.top - ovR.top) / sc, w: r.width / sc, h: r.height / sc };
}
function ensureAuthoredGeo(el) {
  const slide = el && el.closest && el.closest('section.slide');
  if (!slide || !el.dataset.eid) return { dx: 0, dy: 0 };
  const st = slideStoreBySid(sidOf(slide));
  st.geo ||= {};
  st.geo[el.dataset.eid] ||= { dx: 0, dy: 0 };
  return st.geo[el.dataset.eid];
}
function applyAuthoredGeoLive(el, g) {
  if (!el) return;
  const baseTf = baseTransformOf(pristineInlineCss.get(el.dataset.eid) || '');
  applyGeoTransform(el, baseTf, g || ensureAuthoredGeo(el));
}
function allSelectedAuthored() {
  const seen = new Set(), out = [];
  [selectedAuthoredEl, ...extraAuthoredSel].forEach((el) => {
    if (el && el.isConnected && !seen.has(el)) { seen.add(el); out.push(el); }
  });
  return out;
}
function allSelectedEls() {
  const seen = new Set(), out = [];
  [...selectionEls(), ...allSelectedAuthored()].forEach((el) => {
    if (el && el.isConnected && !seen.has(el)) { seen.add(el); out.push(el); }
  });
  return out;
}
// Outermost selected elements (skip cells and descendants of selected parents so
// multi-drag never moves a child twice via both its own offset and its parent's).
function topLevelItems(els, forMove) {
  const uniq = Array.from(new Set(els.filter(Boolean)));
  return uniq.filter((el) => {
    if (el.closest && el.closest('.promoted-hidden')) return false;
    if (forMove && /^(TD|TH)$/.test(el.tagName)) return false;
    return !uniq.some((o) => o !== el && o.contains(el));
  });
}
function addBlockToSelection(blk) {
  if (!blk) return;
  if (!selectedBlockEl) { selectedBlockEl = blk; blk.classList.add('eb-selected'); }
  else if (blk !== selectedBlockEl && extraSel.indexOf(blk) < 0) { extraSel.push(blk); blk.classList.add('eb-selected'); }
  updateStageHint();
  paintSelLayer();
}
function addAuthoredToSelection(el) {
  if (!el) return;
  if (el === selectedAuthoredEl || extraAuthoredSel.indexOf(el) >= 0) return;
  if (selectedAuthoredEl) { extraAuthoredSel.push(selectedAuthoredEl); }
  selectedAuthoredEl = el;
  el.classList.add('lc-authored-sel');
  updateStageHint();
  paintSelLayer();
}

// --- selection visual layer (viewport-space blue outlines + 8 grips) ---------
function ensureSelLayer() {
  if (selLayerEl && selLayerEl.isConnected) return selLayerEl;
  selLayerEl = document.createElement('div');
  selLayerEl.id = 'lcs-sel-layer';
  selLayerEl.dataset.editorChrome = '1';
  selLayerEl.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:485;display:none;';
  document.body.appendChild(selLayerEl);
  selBoxPool = [];
  selGripList = RS_DIRS.map((dir) => {
    const g = document.createElement('div');
    g.className = 'lcs-sel-grip lcs-sel-grip-' + dir;
    g.dataset.dir = dir;
    g.dataset.editorChrome = '1';
    g.style.cssText = 'position:fixed;width:10px;height:10px;box-sizing:border-box;background:#fff;border:2px solid #3b82f6;border-radius:2px;pointer-events:auto;z-index:3;display:none;touch-action:none;';
    g.style.cursor = ({ nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize' })[dir];
    g.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.button !== 0 || !editing || !selectedAuthoredEl) return;
      startAuthoredResize(selectedAuthoredEl, dir, e);
    });
    selLayerEl.appendChild(g);
    return g;
  });
  selTableHandle = document.createElement('div');
  selTableHandle.className = 'lcs-tbl-move';
  selTableHandle.dataset.editorChrome = '1';
  selTableHandle.title = '拖动移动整张表 · 单击选中整张表';
  selTableHandle.textContent = '⊞';
  selTableHandle.style.cssText = 'position:fixed;width:24px;height:24px;line-height:20px;text-align:center;box-sizing:border-box;background:#1d4ed8;color:#fff;border:1.5px solid #fff;border-radius:5px;font-size:15px;font-weight:700;cursor:grab;pointer-events:auto;z-index:4;display:none;user-select:none;box-shadow:0 3px 10px rgba(0,0,0,.3);';
  selTableHandle.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (e.button !== 0 || !editing || !selTableHandle._table) return;
    startTableHandleDrag(selTableHandle._table, e);
  });
  selLayerEl.appendChild(selTableHandle);
  selColLine = document.createElement('div');
  selColLine.className = 'lcs-col-line';
  selColLine.dataset.editorChrome = '1';
  selColLine.style.cssText = 'position:fixed;width:0;border-left:2px dashed #ec4899;pointer-events:none;z-index:5;display:none;';
  selLayerEl.appendChild(selColLine);
  selMarquee = document.createElement('div');
  selMarquee.className = 'lcs-marquee';
  selMarquee.dataset.editorChrome = '1';
  selMarquee.style.cssText = 'position:fixed;border:1.5px solid #3b82f6;background:rgba(59,130,246,.14);pointer-events:none;z-index:2;display:none;';
  selLayerEl.appendChild(selMarquee);
  return selLayerEl;
}

function paintSelLayer() {
  if (!editing || !document.documentElement.classList.contains('editing')) {
    if (selLayerEl) selLayerEl.style.display = 'none';
    return;
  }
  ensureSelLayer();
  const activeSlide = liveSlides()[editIdx];
  const targets = allSelectedEls().filter((el) => el.closest('section.slide') === activeSlide && !(textEditEl && el === textEditEl));
  selLayerEl.style.display = 'block';
  const boxes = [];
  targets.forEach((el) => {
    const isBlk = el.classList.contains('edit-block');
    // Free blocks already draw their own amber outline + grips; only draw layer boxes for authored objects.
    if (isBlk) return;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    boxes.push({ x: r.left - 2, y: r.top - 2, w: r.width + 4, h: r.height + 4 });
  });
  while (selBoxPool.length < boxes.length) {
    const b = document.createElement('div');
    b.className = 'lcs-sel-box';
    b.style.cssText = 'position:fixed;border:2px solid #3b82f6;border-radius:3px;box-shadow:0 0 0 1px rgba(255,255,255,.35);pointer-events:none;z-index:1;';
    selLayerEl.appendChild(b);
    selBoxPool.push(b);
  }
  selBoxPool.forEach((b, i) => {
    if (i >= boxes.length) { b.style.display = 'none'; return; }
    const r = boxes[i];
    b.style.display = 'block';
    b.style.left = Math.round(r.x) + 'px'; b.style.top = Math.round(r.y) + 'px';
    b.style.width = Math.round(r.w) + 'px'; b.style.height = Math.round(r.h) + 'px';
  });
  // 8 resize grips on single selected non-cell authored object (or single free block handled natively)
  const primary = selectedAuthoredEl && allSelectedAuthored().length === 1 && !allSelectedEls().some((e) => e.classList.contains('edit-block')) ? selectedAuthoredEl : null;
  const showGrips = !!(primary && !primary.isContentEditable && !/^(TD|TH)$/.test(primary.tagName) && primary.dataset.eid);
  let pr = null;
  if (showGrips) {
    pr = primary.getBoundingClientRect();
    if (pr.width < 6 || pr.height < 6) pr = null;
  }
  selGripList.forEach((g) => {
    if (!pr) { g.style.display = 'none'; return; }
    const d = g.dataset.dir;
    const x = d.indexOf('w') >= 0 ? pr.left - 5 : (d.indexOf('e') >= 0 ? pr.right - 5 : pr.left + pr.width / 2 - 5);
    const y = d.indexOf('n') >= 0 ? pr.top - 5 : (d.indexOf('s') >= 0 ? pr.bottom - 5 : pr.top + pr.height / 2 - 5);
    g.style.left = Math.round(x) + 'px'; g.style.top = Math.round(y) + 'px';
    g.style.display = 'block';
  });
  // Table move handle (⊞): shown when a table or one of its cells is selected.
  let tbl = null;
  if (selectedAuthoredEl) tbl = selectedAuthoredEl.tagName === 'TABLE' ? selectedAuthoredEl : selectedAuthoredEl.closest('table');
  if (tbl && tbl.isConnected && tbl.closest('section.slide') === activeSlide && !textEditEl) {
    const tr = tbl.getBoundingClientRect();
    selTableHandle._table = tbl;
    const leftPanelEl = document.querySelector('#lc-studio .lcs-left');
    const minX = (leftPanelEl ? leftPanelEl.getBoundingClientRect().right : 0) + 6;
    let hx = Math.round(tr.left - 30), hy = Math.round(tr.top - 10);
    if (hx < minX) { hx = Math.max(minX, Math.round(tr.left + 4)); hy = Math.round(tr.top - 34); }
    selTableHandle.style.left = Math.max(minX, hx) + 'px';
    selTableHandle.style.top = Math.max(66, hy) + 'px';
    selTableHandle.style.display = 'block';
  } else selTableHandle.style.display = 'none';
  // Column boundary hover guide
  if (colHover && colHover.table && colHover.table.isConnected && !specialDrag) {
    selColLine.style.left = Math.round(colHover.screenX) + 'px';
    selColLine.style.top = Math.round(colHover.top) + 'px';
    selColLine.style.height = Math.round(colHover.bottom - colHover.top) + 'px';
    selColLine.style.display = 'block';
  } else if (colDragState && colDragState.guideScreenX != null) {
    selColLine.style.left = Math.round(colDragState.guideScreenX) + 'px';
    selColLine.style.top = Math.round(colDragState.tableTop) + 'px';
    selColLine.style.height = Math.round(colDragState.tableBottom - colDragState.tableTop) + 'px';
    selColLine.style.display = 'block';
  } else selColLine.style.display = 'none';
  if (activeMarqueeRect) {
    selMarquee.style.left = Math.round(activeMarqueeRect.left) + 'px';
    selMarquee.style.top = Math.round(activeMarqueeRect.top) + 'px';
    selMarquee.style.width = Math.round(activeMarqueeRect.width) + 'px';
    selMarquee.style.height = Math.round(activeMarqueeRect.height) + 'px';
    selMarquee.style.display = 'block';
  } else selMarquee.style.display = 'none';
}
window.addEventListener('resize', () => { if (editing) paintSelLayer(); });

// --- snap targets including native authored objects ---------------------------
// --- screen-space geometry kernel (immune to nested scale/zoom/rotate transforms) ---
function screenRectOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}
function slideCanvasScreenRect(slide) {
  const stage = slide && (slide.querySelector('.stage-canvas') || slide.querySelector('.thu-stage'));
  const target = (stage && stage.getBoundingClientRect().width > 20) ? stage : slide;
  return screenRectOf(target);
}
// Measures exact screen displacement per unit of local `translate(Lx,Ly)` px prepended to baseTf.
// Synchronous style writes + layout reads never paint intermediate frames, and restore immediately.
function measureTranslateJac(el, baseTf) {
  const saved = el.style.transform;
  const bt = (baseTf && baseTf !== 'none') ? ' ' + baseTf : '';
  el.style.transform = 'translate(0px, 0px)' + bt;
  const r0 = el.getBoundingClientRect();
  el.style.transform = 'translate(120px, 0px)' + bt;
  const rx = el.getBoundingClientRect();
  el.style.transform = 'translate(0px, 120px)' + bt;
  const ry = el.getBoundingClientRect();
  el.style.transform = saved;
  const xx = (rx.left - r0.left) / 120, xy = (rx.top - r0.top) / 120;
  const yx = (ry.left - r0.left) / 120, yy = (ry.top - r0.top) / 120;
  const det = xx * yy - xy * yx;
  const safeDet = Math.abs(det) > 1e-6 ? det : 1;
  return {
    xx, xy, yx, yy,
    ixx: yy / safeDet, ixy: -yx / safeDet, iyx: -xy / safeDet, iyy: xx / safeDet,
  };
}
function localDeltaFromJac(jac, sx, sy) {
  return { x: jac.ixx * sx + jac.ixy * sy, y: jac.iyx * sx + jac.iyy * sy };
}

// Snap targets in VIEWPORT screen px (works uniformly for blocks and authored boxes).
function buildMoveSnapTargets(slide, excludeEls) {
  const sr = slideCanvasScreenRect(slide);
  const vT = [sr.x, sr.x + sr.w / 2, sr.x + sr.w];
  const hT = [sr.y, sr.y + sr.h / 2, sr.y + sr.h];
  const ex = excludeEls || [];
  const pushScreen = (r) => {
    vT.push(r.left, r.left + r.width / 2, r.right);
    hT.push(r.top, r.top + r.height / 2, r.bottom);
  };
  slide.querySelectorAll('.edit-overlay .edit-block').forEach((bEl) => {
    if (ex.some((e) => e === bEl || (e && e.contains && e.contains(bEl)))) return;
    pushScreen(bEl.getBoundingClientRect());
  });
  let count = 0;
  slide.querySelectorAll('[data-eid]').forEach((el) => {
    if (count > 220 || el.closest('.edit-overlay, aside.notes, .promoted-hidden') || el.classList.contains('promoted-hidden')) return;
    if (/^(TD|TH)$/.test(el.tagName)) return;
    if (ex.some((e) => e === el || (e && (e.contains(el) || el.contains(e))))) return;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 6) return;
    pushScreen(r);
    count++;
  });
  return { screen: true, W: sr.w, H: sr.h, vT, hT };
}
function computeAuthoredSnap(targets, boxScreen, edges) {
  const { vT, hT } = targets;
  const wantV = edges ? (edges.west ? [boxScreen.x] : []).concat(edges.east ? [boxScreen.x + boxScreen.w] : []) : [boxScreen.x, boxScreen.x + boxScreen.w / 2, boxScreen.x + boxScreen.w];
  const wantH = edges ? (edges.north ? [boxScreen.y] : []).concat(edges.south ? [boxScreen.y + boxScreen.h] : []) : [boxScreen.y, boxScreen.y + boxScreen.h / 2, boxScreen.y + boxScreen.h];
  const best = (wants, tlist) => {
    let d = 0, at = null, min = SNAP_TOL + 1;
    wants.forEach((wv) => tlist.forEach((tv) => {
      const diff = tv - wv;
      if (Math.abs(diff) < Math.abs(min)) { min = diff; d = diff; at = tv; }
    }));
    return Math.abs(min) <= SNAP_TOL ? { d, at } : { d: 0, at: null };
  };
  const bv = best(wantV, vT), bh = best(wantH, hT);
  const guides = [];
  if (bv.at != null) guides.push({ axis: 'v', at: bv.at });
  if (bh.at != null) guides.push({ axis: 'h', at: bh.at });
  return { dx: bv.d, dy: bh.d, guides }; // screen px
}
// Convert screen guide lines into overlay-local positions for crisp rendering via existing drawGuides.
function drawAuthoredGuides(slide, guidesScreen) {
  if (!guidesScreen || !guidesScreen.length) { clearGuides(slide); return; }
  const ov = overlayFor(slide), ovR = ov.getBoundingClientRect();
  const sc = overlayScale(slide) || 1;
  drawGuides(slide, guidesScreen.map((g) => ({
    axis: g.axis,
    at: g.axis === 'v' ? (g.at - ovR.left) / sc : (g.at - ovR.top) / sc,
  })));
}

// --- unified multi-move / nudge / align / distribute -------------------------------
function captureMoveBase(el) {
  if (!el || !el.isConnected) return null;
  if (el.classList.contains('edit-block')) {
    const m = modelOfBlock(el);
    if (!m) return null;
    return { kind: 'block', el, m, x0: m.x || 0, y0: m.y || 0, w0: m.w || el.offsetWidth, h0: m.h || el.offsetHeight, jac: measureTranslateJac(el, lcBlockTransformSuffix(m)), r0: screenRectOf(el) };
  }
  const slide = el.closest('section.slide');
  if (!slide || !el.dataset.eid || /^(TD|TH)$/.test(el.tagName)) return null;
  const g = ensureAuthoredGeo(el);
  const baseTf = baseTransformOf(pristineInlineCss.get(el.dataset.eid) || '');
  return { kind: 'authored', el, slide, g, dx0: g.dx || 0, dy0: g.dy || 0, w0: g.w || el.offsetWidth, h0: g.h || el.offsetHeight, baseTf, jac: measureTranslateJac(el, baseTf), r0: screenRectOf(el) };
}
function applyMoveBaseScreen(b, sx, sy) {
  if (!b || !b.el.isConnected) return;
  const l = localDeltaFromJac(b.jac, sx, sy);
  if (b.kind === 'block') {
    if (b.m.locked) return;
    b.m.x = Math.round(b.x0 + l.x); b.m.y = Math.round(b.y0 + l.y);
    lcApplyBlockTransform(b.el, b.m);
  } else {
    b.g.dx = Math.round(b.dx0 + l.x); b.g.dy = Math.round(b.dy0 + l.y);
    applyAuthoredGeoLive(b.el, b.g);
  }
}
function movableSelectionBases(onlyEl) {
  const list = onlyEl ? [onlyEl] : topLevelItems(allSelectedEls(), true);
  return list.map(captureMoveBase).filter(Boolean);
}
function nudgeAnySelection(dx, dy) {
  const bases = movableSelectionBases(null);
  if (!bases.length) return false;
  bases.forEach((b) => applyMoveBaseScreen(b, dx, dy));
  save();
  paintSelLayer();
  if (window.__lcDeckStudio && typeof window.__lcDeckStudio.refreshAuthoredPos === 'function') window.__lcDeckStudio.refreshAuthoredPos();
  return true;
}
function geometryItems() {
  return movableSelectionBases(null).map((b) => {
    const r = screenRectOf(b.el);
    return { b, el: b.el, x: r.x, y: r.y, w: r.w, h: r.h };
  });
}
function alignAnySelection(how) {
  const items = geometryItems();
  if (!items.length) return false;
  const slide = items[0].el.closest('section.slide');
  const scr = slideCanvasScreenRect(slide);
  let L = scr.x, T = scr.y, R = scr.x + scr.w, B = scr.y + scr.h;
  if (items.length > 1) {
    L = Math.min(...items.map((i) => i.x));
    T = Math.min(...items.map((i) => i.y));
    R = Math.max(...items.map((i) => i.x + i.w));
    B = Math.max(...items.map((i) => i.y + i.h));
  }
  items.forEach((it) => {
    let nx = it.x, ny = it.y;
    if (how === 'left') nx = L; if (how === 'hcen') nx = (L + R) / 2 - it.w / 2; if (how === 'right') nx = R - it.w;
    if (how === 'top') ny = T; if (how === 'vcen') ny = (T + B) / 2 - it.h / 2; if (how === 'bottom') ny = B - it.h;
    applyMoveBaseScreen(it.b, nx - it.x, ny - it.y);
  });
  saveNow(); paintSelLayer();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
function distributeAnySelection(axis) {
  const items = geometryItems();
  if (items.length < 3) return false;
  items.sort((a, b) => axis === 'h' ? (a.x - b.x) : (a.y - b.y));
  const first = items[0], last = items[items.length - 1];
  const startC = (axis === 'h' ? first.x + first.w / 2 : first.y + first.h / 2);
  const endC = (axis === 'h' ? last.x + last.w / 2 : last.y + last.h / 2);
  const step = (endC - startC) / (items.length - 1);
  items.forEach((it, idx) => {
    if (idx === 0 || idx === items.length - 1) return;
    const c = startC + step * idx;
    if (axis === 'h') applyMoveBaseScreen(it.b, (c - it.w / 2) - it.x, 0);
    else applyMoveBaseScreen(it.b, 0, (c - it.h / 2) - it.y);
  });
  saveNow(); paintSelLayer();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
function equalSizeAny(mode) {
  const items = geometryItems();
  if (items.length < 2) return false;
  const primEl = selectedBlockEl || selectedAuthoredEl;
  const prim = items.find((i) => i.el === primEl) || items[0];
  items.forEach((it) => {
    if (it === prim || (it.b.kind === 'block' && it.m.locked)) return;
    if (mode === 'w') {
      const ratio = prim.w / Math.max(1, it.w);
      if (it.b.kind === 'block') { it.m.w = Math.max(MIN_W, Math.round(it.b.w0 * ratio)); it.el.style.width = it.m.w + 'px'; }
      else { const g = ensureAuthoredGeo(it.el); g.w = Math.max(20, Math.round(it.b.w0 * ratio)); applyAuthoredGeoLive(it.el, g); }
    } else if (mode === 'h') {
      const ratio = prim.h / Math.max(1, it.h);
      if (it.b.kind === 'block') { it.m.h = Math.max(MIN_H, Math.round(it.b.h0 * ratio)); it.el.style.height = it.m.h + 'px'; }
      else { const g = ensureAuthoredGeo(it.el); g.h = Math.max(16, Math.round(it.b.h0 * ratio)); applyAuthoredGeoLive(it.el, g); }
    }
  });
  saveNow(); paintSelLayer();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
function selectableObjectsOnActiveSlide() {
  const slide = liveSlides()[editIdx];
  if (!slide) return [];
  const out = [];
  slide.querySelectorAll('.edit-overlay .edit-block').forEach((el) => out.push(el));
  slide.querySelectorAll('[data-eid]').forEach((el) => {
    if (isStaticDecorEl(el)) return;
    if (el.closest('.edit-overlay, aside.notes, .promoted-hidden') || el.classList.contains('promoted-hidden')) return;
    if (/^(TD|TH)$/.test(el.tagName)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 4) return;
    if (el.dataset.shape === '1' && !(el.textContent || '').trim() && !(el.dataset.tblObj)) { out.push(el); return; }
    if (el.tagName === 'IMG' || el.tagName === 'TABLE' || (el.textContent || '').trim().length > 0) out.push(el);
  });
  return out;
}
function selectAllObjects() {
  const els = selectableObjectsOnActiveSlide();
  const top = topLevelItems(els, false);
  if (!top.length) return false;
  applySelectionSets(top.filter((e) => e.classList.contains('edit-block')), top.filter((e) => !e.classList.contains('edit-block')));
  updateStageHint(); paintSelLayer();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
function applySelectionSets(blocks, authoreds) {
  clearExtraSel(); clearExtraAuthoredSel();
  if (selectedBlockEl) selectedBlockEl.classList.remove('eb-selected');
  selectedBlockEl = blocks[0] || null;
  if (selectedBlockEl) selectedBlockEl.classList.add('eb-selected');
  blocks.slice(1).forEach((b) => { extraSel.push(b); b.classList.add('eb-selected'); });
  selectedAuthoredEl = authoreds[authoreds.length - 1] || null;
  extraAuthoredSel = authoreds.slice(0, -1);
  allSelectedAuthored().forEach((el) => el.classList.add('lc-authored-sel'));
  hideBadge();
}
function cycleAnySelection(dir) {
  const slide = liveSlides()[editIdx];
  if (!slide) return false;
  const els = selectableObjectsOnActiveSlide();
  if (!els.length) return false;
  const cur = selectedBlockEl || selectedAuthoredEl;
  const i = cur ? els.indexOf(cur) : -1;
  const next = els[((i < 0 ? (dir > 0 ? -1 : 0) : i) + dir + els.length) % els.length];
  if (next.classList.contains('edit-block')) selectBlock(next);
  else selectAuthored(next);
  return true;
}
function clearExtraAuthoredSel() {
  extraAuthoredSel.forEach((el) => { if (el !== selectedAuthoredEl) el.classList.remove('lc-authored-sel'); });
  extraAuthoredSel = [];
}

// --- table column widths -------------------------------------------------------
let colHover = null, colHoverTs = 0, colDragState = null, colHoverRaf = 0;
function tableColElements(tbl) {
  let cg = tbl.querySelector(':scope > colgroup');
  const firstRow = tbl.querySelector('tr');
  const n = firstRow ? firstRow.children.length : 0;
  if (!cg && n > 0) {
    cg = document.createElement('colgroup');
    for (let i = 0; i < n; i++) cg.appendChild(document.createElement('col'));
    tbl.insertBefore(cg, tbl.firstChild);
  }
  return cg ? Array.from(cg.children) : [];
}
function currentTableColWidths(tbl) {
  const cols = tableColElements(tbl);
  return cols.map((c, i) => {
    const w = parseFloat(c.style.width);
    if (w > 0) return w;
    const firstRow = tbl.querySelector('tr');
    const cell = firstRow && firstRow.children[i];
    return cell ? (parseFloat(getComputedStyle(cell).width) || cell.offsetWidth || 100) : 100;
  });
}
function applyTableColStylesFor(tbl, widths) {
  if (!tbl || !widths || !widths.length) return;
  const cols = tableColElements(tbl);
  if (cols.length !== widths.length) return;
  const sum = widths.reduce((a, b) => a + b, 0);
  cols.forEach((c, i) => { c.style.width = Math.round(widths[i]) + 'px'; });
  tbl.style.width = Math.round(sum) + 'px';
  tbl.style.tableLayout = 'fixed';
}
function applyTableColStyles() {
  liveSlides().forEach((slide) => {
    const s = store.slides[sidOf(slide)];
    slide.querySelectorAll('table[data-eid]').forEach((tbl) => {
      if (tbl.closest('.edit-overlay')) return;
      const widths = s && s.tblCols && s.tblCols[tbl.dataset.eid];
      if (Array.isArray(widths) && widths.length) applyTableColStylesFor(tbl, widths);
    });
  });
}
function findColBoundaryAt(clientX, clientY) {
  const slide = liveSlides()[editIdx];
  if (!slide) return null;
  const el = document.elementFromPoint(clientX, clientY);
  const tbl = el && el.closest ? el.closest('table') : null;
  if (!tbl || tbl.closest('#lc-studio, .edit-overlay, aside.notes')) return null;
  const r = tbl.getBoundingClientRect();
  if (clientY < r.top - 6 || clientY > r.bottom + 6) return null;
  const row = tbl.querySelector('tr');
  if (!row) return null;
  const cells = Array.from(row.children);
  for (let i = 0; i < cells.length - 1; i++) {
    const cr = cells[i].getBoundingClientRect();
    if (Math.abs(clientX - cr.right) <= 5) return { table: tbl, colIdx: i, screenX: cr.right, top: r.top, bottom: r.bottom };
  }
  return null;
}
function startColResize(hit, e) {
  const tbl = hit.table, slide = tbl.closest('section.slide');
  const eid = tbl.dataset.eid;
  if (!eid || !slide) return;
  const st = slideStoreBySid(sidOf(slide));
  st.tblCols ||= {};
  const startCols = currentTableColWidths(tbl);
  if (!startCols.length) return;
  st.tblCols[eid] = startCols.slice();
  const startScreenX = e.clientX;
  const colPxScale = (() => { const cr = tbl.getBoundingClientRect(); const cwLocal = parseFloat(getComputedStyle(tbl).width) || tbl.offsetWidth || cr.width || 1; return cr.width / Math.max(1, cwLocal) || 1; })();
  colDragState = { table: tbl, colIdx: hit.colIdx, guideScreenX: hit.screenX, tableTop: hit.top, tableBottom: hit.bottom };
  specialDrag = 'col';
  colHover = null;
  document.documentElement.style.cursor = 'col-resize';
  const onMove = (me) => {
    if (!colDragState) return;
    me.preventDefault();
    const dxLocal = (me.clientX - startScreenX) / colPxScale;
    const next = startCols.slice();
    next[colDragState.colIdx] = Math.max(36, Math.round(startCols[colDragState.colIdx] + dxLocal));
    applyTableColStylesFor(tbl, next);
    st.tblCols[eid] = next;
    colDragState.guideScreenX = startScreenX + (next[colDragState.colIdx] - startCols[colDragState.colIdx]) * colPxScale;
    showBadge(tbl, `列宽 ${Math.round(next[colDragState.colIdx])} px`);
    paintSelLayer();
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    colDragState = null; specialDrag = null;
    document.documentElement.style.cursor = '';
    hideBadge();
    saveNow(); updateStage(); paintSelLayer();
    if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  e.preventDefault();
}
// Hover tracker for col-resize affordance (rAF-throttled, passive).
window.addEventListener('pointermove', (e) => {
  if (!editing || specialDrag || textEditEl) {
    if (colHover) { colHover = null; if (document.documentElement.style.cursor === 'col-resize') document.documentElement.style.cursor = ''; paintSelLayer(); }
    return;
  }
  if (colHoverRaf) return;
  const cx = e.clientX, cy = e.clientY, tgt = e.target;
  colHoverRaf = requestAnimationFrame(() => {
    colHoverRaf = 0;
    if (!editing || specialDrag || textEditEl) return;
    if (tgt && tgt.closest && tgt.closest('#lc-studio, [data-editor-chrome], aside.notes, #lcs-sel-layer')) {
      if (colHover) { colHover = null; if (document.documentElement.style.cursor === 'col-resize') document.documentElement.style.cursor = ''; paintSelLayer(); }
      return;
    }
    const hit = findColBoundaryAt(cx, cy);
    const prev = colHover;
    colHover = hit; colHoverTs = performance.now();
    if (hit) document.documentElement.style.cursor = 'col-resize';
    else if (document.documentElement.style.cursor === 'col-resize') document.documentElement.style.cursor = '';
    if (hit || prev) paintSelLayer();
  });
}, { passive: true });

function startTableHandleDrag(tbl, e) {
  const slide = tbl.closest('section.slide');
  if (!slide) return;
  const sx = e.clientX, sy = e.clientY;
  const g = ensureAuthoredGeo(tbl);
  const dx0 = g.dx || 0, dy0 = g.dy || 0;
  const r0 = screenRectOf(tbl);
  const baseTf = baseTransformOf(pristineInlineCss.get(tbl.dataset.eid || '') || '');
  const jac = measureTranslateJac(tbl, baseTf);
  const targets = buildMoveSnapTargets(slide, [tbl]);
  let moved = false;
  specialDrag = 'tablemove';
  const onMove = (me) => {
    me.preventDefault();
    if (!moved && Math.hypot(me.clientX - sx, me.clientY - sy) < 4) return;
    moved = true;
    const dxRaw = me.clientX - sx, dyRaw = me.clientY - sy;
    const snap = me.altKey ? { dx: 0, dy: 0, guides: [] } : computeAuthoredSnap(targets, { x: r0.x + dxRaw, y: r0.y + dyRaw, w: r0.w, h: r0.h });
    const sxTotal = dxRaw + snap.dx, syTotal = dyRaw + snap.dy;
    const l = localDeltaFromJac(jac, sxTotal, syTotal);
    g.dx = Math.round(dx0 + l.x); g.dy = Math.round(dy0 + l.y);
    applyAuthoredGeoLive(tbl, g);
    drawAuthoredGuides(slide, snap.guides);
    showBadge(tbl, `ΔX ${Math.round(sxTotal)}  ΔY ${Math.round(syTotal)}`);
    paintSelLayer();
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    specialDrag = null;
    clearGuides(slide); hideBadge();
    if (moved) {
      saveNow(); paintSelLayer();
      if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
    } else selectAuthored(tbl);
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
}

// --- 8-grip resize on native authored objects ---------------------------------
function startAuthoredResize(el, dir, ev) {
  if (!el || !el.dataset.eid || !editing) return;
  const slide = el.closest('section.slide'); if (!slide) return;
  const sid = sidOf(slide), eid = el.dataset.eid, st = slideStoreBySid(sid);
  const sx = ev.clientX, sy = ev.clientY;
  const r0 = screenRectOf(el);
  const cs0 = getComputedStyle(el);
  const baseCssW = parseFloat(cs0.width) || el.offsetWidth || r0.w || 100;
  const baseCssH = parseFloat(cs0.height) || el.offsetHeight || r0.h || 40;
  const cssScaleX = r0.w / Math.max(1, baseCssW) || 1;
  const cssScaleY = r0.h / Math.max(1, baseCssH) || 1;
  const baseTf = baseTransformOf(pristineInlineCss.get(eid) || '');
  const jac = measureTranslateJac(el, baseTf);
  const g = Object.assign({}, ensureAuthoredGeo(el));
  const dx0 = g.dx || 0, dy0 = g.dy || 0;
  const isImg = el.tagName === 'IMG', isTable = el.tagName === 'TABLE';
  const hasText = ((el.textContent || '').trim().length > 0);
  const isTextBox = !isImg && !isTable && hasText;
  const baseFont = parseFloat(cs0.fontSize) || 18;
  const baseCols = isTable ? currentTableColWidths(el) : null;
  const targets = buildMoveSnapTargets(slide, [el]);
  const west = dir.indexOf('w') >= 0, east = dir.indexOf('e') >= 0, north = dir.indexOf('n') >= 0, south = dir.indexOf('s') >= 0;
  const corner = (west || east) && (north || south);
  specialDrag = 'grip';
  el.classList.add('dragging');

  const onMove = (me) => {
    me.preventDefault();
    const dxS = me.clientX - sx, dyS = me.clientY - sy;
    let wS = r0.w, hS = r0.h, xS = r0.x, yS = r0.y;
    if (east) wS = Math.max(36, r0.w + dxS);
    if (west) { const d = Math.min(dxS, r0.w - 36); wS = r0.w - d; xS = r0.x + d; }
    if (south) hS = Math.max(14, r0.h + dyS);
    if (north) { const d = Math.min(dyS, r0.h - 14); hS = r0.h - d; yS = r0.y + d; }
    const lockAspect = isImg && corner && !me.shiftKey;
    if (lockAspect) {
      const ratio = r0.w / Math.max(1, r0.h);
      hS = wS / ratio;
      if (north) yS = r0.y + (r0.h - hS);
    }
    const pureTextW = isTextBox && (dir === 'e' || dir === 'w');
    const textVFont = isTextBox && !corner && (north || south);
    let guides = [];
    if (!me.altKey && !textVFont) {
      const sn = computeAuthoredSnap(targets, { x: xS, y: yS, w: wS, h: hS }, { east: east && !west, west, north: north && !lockAspect, south: south && !lockAspect });
      if (east) wS = Math.max(36, wS + sn.dx);
      if (west) { xS += sn.dx; wS = Math.max(36, wS - sn.dx); }
      if (south && !lockAspect) hS = Math.max(14, hS + sn.dy);
      if (north && !lockAspect) { yS += sn.dy; hS = Math.max(14, hS - sn.dy); }
      if (lockAspect) { hS = wS / (r0.w / Math.max(1, r0.h)); if (north) yS = r0.y + (r0.h - hS); }
      guides = sn.guides;
    }
    if (textVFont) {
      const newFont = Math.max(8, Math.min(160, baseFont * (hS / Math.max(1, r0.h))));
      el.style.fontSize = newFont.toFixed(1) + 'px';
      const curR = screenRectOf(el);
      const needSy = north ? ((r0.y + r0.h) - (curR.y + curR.h)) : (r0.y - curR.y);
      const ladj = localDeltaFromJac(jac, 0, needSy);
      g.dy = Math.round(dy0 + ladj.y);
      g.dx = Math.round(dx0 + ladj.x);
    } else {
      if (!isTextBox || pureTextW || corner) {
        const lpos = localDeltaFromJac(jac, xS - r0.x, yS - r0.y);
        g.dx = Math.round(dx0 + lpos.x);
        g.dy = Math.round(dy0 + lpos.y);
      }
      g.w = Math.max(20, Math.round(wS / cssScaleX));
      if (isImg || isTable || (!isTextBox && (north || south))) g.h = Math.max(12, Math.round(hS / cssScaleY));
      if (isTextBox && corner) {
        const newFont = Math.max(8, Math.min(160, baseFont * (wS / Math.max(1, r0.w))));
        el.style.fontSize = newFont.toFixed(1) + 'px';
      }
    }
    st.geo[eid] = g;
    applyGeoTransform(el, baseTf, g);
    if (isTable && baseCols) {
      const ratio = wS / Math.max(1, r0.w);
      const newCols = baseCols.map((c) => Math.max(24, Math.round(c * ratio)));
      st.tblCols ||= {}; st.tblCols[eid] = newCols;
      applyTableColStylesFor(el, newCols);
    }
    drawAuthoredGuides(slide, guides);
    const fsNow = parseFloat(el.style.fontSize) || parseFloat(getComputedStyle(el).fontSize);
    const nowR = screenRectOf(el);
    showBadge(el, (textVFont || (isTextBox && corner)) ? `字号 ${fsNow.toFixed(1)}` : `${Math.round(nowR.w)} × ${Math.round(nowR.h)}`);
    paintSelLayer();
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    el.classList.remove('dragging');
    specialDrag = null;
    clearGuides(slide); hideBadge();
    if (el.style.fontSize) {
      st.styles ||= {};
      st.styles[eid] = Object.assign({}, st.styles[eid] || {}, { fontSize: el.style.fontSize });
    }
    saveNow(); paintSelLayer();
    if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  ev.preventDefault();
}

// --- marquee candidates & helpers ----------------------------------------------
function marqueeCandidates(slide) {
  const els = [];
  slide.querySelectorAll('.edit-overlay .edit-block').forEach((el) => els.push(el));
  slide.querySelectorAll('[data-eid]').forEach((el) => {
    if (isStaticDecorEl(el)) return;
    if (el.closest('.edit-overlay, aside.notes, .promoted-hidden') || el.classList.contains('promoted-hidden')) return;
    if (/^(TD|TH)$/.test(el.tagName)) return;
    const r = el.getBoundingClientRect();
    if (r.width < 10 || r.height < 6) return;
    els.push(el);
  });
  return topLevelItems(els, false).map((el) => ({ el, r: el.getBoundingClientRect() }));
}
function rectHits(a, b) {
  return (Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) > 2 &&
         (Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)) > 2;
}
function setMarqueeSelection(matching) {
  const blocks = matching.filter((e) => e.classList.contains('edit-block'));
  const authored = matching.filter((e) => !e.classList.contains('edit-block'));
  applySelectionSets(blocks, authored);
  paintSelLayer();
}

// --- authored duplicate / copy / hide helpers ----------------------------------
function duplicateAuthoredAsBlocks() {
  const slide = liveSlides()[editIdx];
  if (!slide) return false;
  const items = topLevelItems(allSelectedAuthored(), true);
  if (!items.length) return false;
  clearExtraSel();
  let firstBlock = null;
  const sid = sidOf(slide);
  items.forEach((el) => {
    const r = localBoxOf(slide, el);
    const w = Math.max(120, Math.round(el.offsetWidth || r.w));
    if (el.tagName === 'IMG') {
      const b = insertStudioBlock('image', { x: Math.round(r.x) + 24, y: Math.round(r.y) + 24, w, src: el.currentSrc || el.src });
      if (!firstBlock) firstBlock = b;
    } else {
      const txt = (el.textContent || '').trim();
      const fs = Math.round(parseFloat(getComputedStyle(el).fontSize) || 20);
      const html = `<div style="font-size:${fs}px;line-height:1.4;padding:8px 12px;">${el.innerHTML}</div>`;
      const b = insertStudioBlock('html', { x: Math.round(r.x) + 24, y: Math.round(r.y) + 24, w, content: html });
      if (!firstBlock) firstBlock = b;
    }
  });
  if (firstBlock) selectBlock(firstBlock);
  saveNow(); updateStage();
  return true;
}
function authoredCopyPayload() {
  const slide = liveSlides()[editIdx];
  const items = topLevelItems(allSelectedAuthored(), true);
  if (!slide || !items.length) return null;
  return {
    __lcAuthoredFree: true,
    items: items.map((el) => {
      const r = localBoxOf(slide, el);
      const fs = Math.round(parseFloat(getComputedStyle(el).fontSize) || 20);
      return { isImg: el.tagName === 'IMG', src: el.currentSrc || el.src || '', html: `<div style="font-size:${fs}px;line-height:1.4;padding:8px 12px;">${el.innerHTML}</div>`, x: Math.round(r.x), y: Math.round(r.y), w: Math.max(120, Math.round(el.offsetWidth || r.w)) };
    }),
  };
}
function resetSelectedAuthoredAll() {
  const targets = allSelectedAuthored();
  if (!targets.length) return false;
  targets.forEach((el) => {
    const slide = el.closest('section.slide'); if (!slide || !el.dataset.eid) return;
    const st = slideStoreBySid(sidOf(slide));
    if (st.geo) delete st.geo[el.dataset.eid];
    if (st.tblCols) delete st.tblCols[el.dataset.eid];
    el.style.visibility = '';
  });
  applyTextStyles(); saveNow(); updateStage(); paintSelLayer(); applyTableColStyles();
  if (window.__lcDeckStudio?.sync) window.__lcDeckStudio.sync();
  return true;
}
function toggleHiddenAuthoredSelected() {
  const items = allSelectedAuthored().filter((el) => el.dataset.eid && (el.tagName === 'IMG' || el.dataset.shape === '1') && !/^(TD|TH|TABLE)$/.test(el.tagName));
  if (!items.length) return false;
  items.forEach((el) => {
    const g = ensureAuthoredGeo(el);
    g.hidden = !g.hidden;
    applyAuthoredGeoLive(el, g);
  });
  saveNow(); paintSelLayer();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
function deleteAnySelected() {
  const blocks = selectionEls().filter((el) => el.isConnected);
  const hideables = allSelectedAuthored().filter((el) => el.dataset.eid && !/^(TD|TH|TABLE)$/.test(el.tagName) && (el.tagName === 'IMG' || (el.dataset.shape === '1' && !(el.textContent || '').trim())));
  if (!blocks.length && !hideables.length) return false;
  blocks.forEach((el) => {
    const slide = el.closest('section.slide'); if (!slide) return;
    const s = slideStoreBySid(sidOf(slide));
    const m = modelOfBlock(el);
    if (m && m.promoted != null && s.promoted) {
      delete s.promoted[m.promoted];
      const orig = slide.querySelector(`[data-pid="${CSS.escape(String(m.promoted))}"]`);
      if (orig) orig.classList.remove('promoted-hidden');
    }
    s.blocks = s.blocks.filter((b) => b.id !== el.dataset.bid);
    el.remove();
  });
  hideables.forEach((el) => { const g = ensureAuthoredGeo(el); g.hidden = true; applyAuthoredGeoLive(el, g); });
  clearSelection(true);
  saveNow(); paintSelLayer();
  if (hideables.length && window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(`已隐藏 ${hideables.length} 个图形/图片对象`, { label: '撤销', run: undo });
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
function duplicateAnySelected() {
  const slide = liveSlides()[editIdx];
  if (!slide) return false;
  const items = topLevelItems(allSelectedEls(), true);
  if (!items.length) return false;
  const sid = sidOf(slide), st = slideStoreBySid(sid);
  const newEls = [];
  const prevSup = suppressHistory;
  suppressHistory = true;
  try {
    items.forEach((el) => {
      if (el.classList.contains('edit-block')) {
        const m = modelOfBlock(el);
        if (!m || m.locked) return;
        const copy = JSON.parse(JSON.stringify(m));
        delete copy.id; delete copy.promoted;
        copy.id = nextId(); copy.x = (m.x || 0) + 24; copy.y = (m.y || 0) + 24;
        st.blocks.push(copy);
        const nel = renderBlock(slide, sid, copy);
        if (nel) newEls.push(nel);
      } else if (el.dataset.eid) {
        const r = localBoxOf(slide, el);
        const w = Math.max(120, Math.round(el.offsetWidth || r.w));
        let model = null;
        if (el.tagName === 'IMG') {
          model = { id: nextId(), type: 'image', content: '', x: Math.round(r.x) + 24, y: Math.round(r.y) + 24, w, src: el.currentSrc || el.src };
        } else if (el.tagName === 'TABLE') {
          const tblClone = el.cloneNode(true);
          tblClone.removeAttribute('data-eid');
          tblClone.querySelectorAll('[data-eid]').forEach((n) => n.removeAttribute('data-eid'));
          model = { id: nextId(), type: 'html', content: `<div style="padding:4px">${tblClone.outerHTML}</div>`, x: Math.round(r.x) + 24, y: Math.round(r.y) + 24, w: Math.max(200, w) };
        } else {
          const txt = (el.textContent || '').trim();
          if (!txt && !(el.dataset.shape === '1')) return;
          const fs = Math.round(parseFloat(getComputedStyle(el).fontSize) || 20);
          const col = getComputedStyle(el).color;
          const html = `<div style="font-size:${fs}px;color:${col};line-height:1.4;padding:8px 12px;">${txt ? el.innerHTML : ''}</div>`;
          model = { id: nextId(), type: 'html', content: html, x: Math.round(r.x) + 24, y: Math.round(r.y) + 24, w };
        }
        if (model) { st.blocks.push(model); const nel = renderBlock(slide, sid, model); if (nel) newEls.push(nel); }
      }
    });
  } finally {
    suppressHistory = prevSup;
  }
  if (!newEls.length) return false;
  applySelectionSets(newEls, []);
  hidePromoteBtn();
  saveNow();
  paintSelLayer(); updateStageHint();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}

// --- typography format painter (格式刷) ----------------------------------------
let formatBrush = null;
function deactivateFormatBrush() {
  formatBrush = null;
  document.documentElement.classList.remove('lc-format-brush');
}
function toggleFormatBrush() {
  if (formatBrush) {
    deactivateFormatBrush();
    if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('已退出格式刷');
    return false;
  }
  const stEl = selectedAuthoredEl;
  let aStyles = null, bProps = null;
  if (stEl) {
    const cs = getComputedStyle(stEl);
    aStyles = { fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight, fontStyle: cs.fontStyle, color: cs.color, textAlign: cs.textAlign };
  } else if (selectedBlockEl) {
    const m = modelOfBlock(selectedBlockEl), body = selectedBlockEl.querySelector('.eb-body');
    const cs = body ? getComputedStyle(body) : getComputedStyle(selectedBlockEl);
    const fsPx = m.fontSize ? (m.fontSize + 'px') : cs.fontSize;
    aStyles = { fontFamily: cs.fontFamily, fontSize: fsPx, fontWeight: m.bold ? '700' : cs.fontWeight, fontStyle: cs.fontStyle, color: m.color || cs.color, textAlign: m.align || cs.textAlign };
    bProps = { fontSize: parseFloat(fsPx) || 18, color: aStyles.color, bold: aStyles.fontWeight === '700' || parseInt(aStyles.fontWeight, 10) >= 600, align: aStyles.textAlign };
  }
  if (!aStyles) {
    if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('请先选中一个文字对象再点格式刷');
    return false;
  }
  if (!bProps) bProps = { fontSize: parseFloat(aStyles.fontSize) || 18, color: aStyles.color, bold: parseInt(aStyles.fontWeight, 10) >= 600, align: aStyles.textAlign === 'start' ? 'left' : aStyles.textAlign };
  formatBrush = { aStyles, bProps };
  document.documentElement.classList.add('lc-format-brush');
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('格式刷已开启：点击目标文字框应用格式（按住 Alt 连续刷，Esc 退出）');
  return true;
}
function applyFormatBrushAt(target, keepBrush) {
  if (!formatBrush) return false;
  const blk = target.closest && target.closest('.edit-block');
  if (blk) {
    const slide = blk.closest('section.slide'), m = modelOfBlock(blk);
    if (slide && m) {
      Object.assign(m, formatBrush.bProps);
      renderBlock(slide, sidOf(slide), m);
      saveNow(); updateStage(); selectBlock(blk);
    }
  } else {
    const cell = target.closest && target.closest('td, th');
    const el = (cell && cell.dataset.eid ? cell : null) || (target.closest && target.closest('[data-eid]'));
    if (!el || el.closest('.edit-overlay') || el.tagName === 'TABLE') return false;
    const slide = el.closest('section.slide'); if (!slide) return false;
    const st = slideStoreBySid(sidOf(slide));
    st.styles ||= {};
    const cur = Object.assign({}, st.styles[el.dataset.eid] || {}, formatBrush.aStyles);
    st.styles[el.dataset.eid] = cur;
    Object.entries(formatBrush.aStyles).forEach(([k, v]) => { el.style[k] = v; });
    saveNow();
    selectAuthored(el);
  }
  if (!keepBrush) deactivateFormatBrush();
  return true;
}

// ===========================================================================
// 9c. PER-SLIDE KNOB CONSOLE (absorbed from dashi-ppt-skill)
//
// The idea worth stealing: a generated slide should ship with the DIALS the
// author will actually reach for — how many modules, which accent, where the
// emphasis sits — so tuning a page is a slider drag instead of another agent
// round-trip. We keep our own architecture: the knobs are DECLARED IN THE
// MARKUP and their effect is plain CSS vars + data-attributes, so present mode,
// export and print all see the tuned result with no runtime of their own.
//
// Author syntax on a <section class="slide">:
//     data-knobs="cols:2-4=3|accent:violet,cyan,amber=violet|show:1-6=6"
//   name:min-max=default   -> range slider
//   name:a,b,c=a           -> select
// Effects applied to the slide element:
//   style --k-<name>: <value>      (use in CSS: grid-template-columns: repeat(var(--k-cols),1fr))
//   data-k-<name>="<value>"        (use in CSS: [data-k-accent="cyan"] { --accent: … })
//   any descendant with data-knob-count="<name>" keeps only the first <value>
//   element children (the "drag the slider to add/remove modules" behaviour);
//   the rest get .knob-hidden, which x-knobs.css hides in every mode.
// Values persist to store.slides[sid].knobs, so they travel with edits.json.
// ===========================================================================
function parseKnobs(slide) {
  const spec = (slide.dataset.knobs || '').trim();
  if (!spec) return [];
  const out = [];
  spec.split('|').forEach((part) => {
    const m = /^\s*([A-Za-z][\w-]*)\s*:\s*([^=]+?)\s*(?:=\s*(.*?))?\s*$/.exec(part);
    if (!m) return;
    const [, name, body, def] = m;
    const range = /^(-?\d+)\s*-\s*(-?\d+)$/.exec(body);
    if (range) {
      const min = +range[1], max = +range[2];
      out.push({ name, type: 'range', min, max, def: def != null && def !== '' ? +def : min });
    } else {
      const options = body.split(',').map((s) => s.trim()).filter(Boolean);
      if (options.length) out.push({ name, type: 'select', options, def: def || options[0] });
    }
  });
  return out;
}
function knobValue(sid, knob) {
  const s = store.slides[sid];
  const v = s && s.knobs ? s.knobs[knob.name] : undefined;
  if (v === undefined || v === null || v === '') return knob.def;
  return knob.type === 'range' ? +v : v;
}
function applyKnobsToSlide(slide) {
  const knobs = parseKnobs(slide);
  if (!knobs.length) return;
  const sid = sidOf(slide);
  knobs.forEach((k) => {
    const v = knobValue(sid, k);
    slide.style.setProperty('--k-' + k.name, String(v));
    slide.dataset['k' + k.name.charAt(0).toUpperCase() + k.name.slice(1)] = String(v);
    slide.querySelectorAll(`[data-knob-count="${CSS.escape(k.name)}"]`).forEach((box) => {
      Array.from(box.children).forEach((child, i) => {
        child.classList.toggle('knob-hidden', i >= (+v || 0));
      });
    });
    // Spotlight the nth child (1-based). Done in JS because nth-child() cannot
    // take a CSS var; x-knobs.css only supplies the dim/highlight styling.
    slide.querySelectorAll(`[data-knob-focus="${CSS.escape(k.name)}"]`).forEach((box) => {
      Array.from(box.children).forEach((child, i) => {
        child.classList.toggle('knob-focused', i === (+v || 1) - 1);
      });
    });
  });
}
function applyKnobs() { liveSlides().forEach(applyKnobsToSlide); }

let knobPanel = null;
function renderKnobPanel() {
  const slide = liveSlides()[editIdx];
  const knobs = slide ? parseKnobs(slide) : [];
  if (!knobPanel) {
    knobPanel = document.createElement('div');
    knobPanel.id = 'deck-knobs';
    knobPanel.dataset.editorChrome = '1';
    document.body.appendChild(knobPanel);
  }
  if (!editing || !knobs.length) { knobPanel.style.display = 'none'; return; }
  const sid = sidOf(slide);
  knobPanel.style.display = 'block';
  knobPanel.innerHTML = '<div class="kp-title">控制台 · 本页</div>';
  knobs.forEach((k) => {
    const row = document.createElement('label');
    row.className = 'kp-row';
    const v = knobValue(sid, k);
    const nameEl = document.createElement('span');
    nameEl.className = 'kp-name'; nameEl.textContent = k.name;
    let input;
    if (k.type === 'range') {
      input = document.createElement('input');
      input.type = 'range'; input.min = k.min; input.max = k.max; input.step = 1; input.value = v;
    } else {
      input = document.createElement('select');
      k.options.forEach((o) => {
        const op = document.createElement('option');
        op.value = o; op.textContent = o; if (o === String(v)) op.selected = true;
        input.appendChild(op);
      });
    }
    const valEl = document.createElement('span');
    valEl.className = 'kp-val'; valEl.textContent = String(v);
    input.addEventListener('input', () => {
      const s = slideStoreBySid(sid);
      s.knobs = s.knobs || {};
      s.knobs[k.name] = k.type === 'range' ? +input.value : input.value;
      valEl.textContent = String(s.knobs[k.name]);
      applyKnobsToSlide(slide);
      save(); updateStage();
    });
    row.append(nameEl, input, valEl);
    knobPanel.appendChild(row);
  });
}

// --- selection (single block is enough; filmstrip still owns slide selection) ---
let selectedBlockEl = null;
function updateStageHint() {
  try {
    const h = document.querySelector('#lc-studio .lcs-stage-hint');
    if (!h) return;
    const nSel = allSelectedEls().length;
    if (formatBrush) h.textContent = '格式刷：点击目标文字应用格式 · Alt 连续刷 · Esc 退出格式刷';
    else if (textEditEl) h.textContent = '正在改字 · 选中文字可用上方浮动栏或右侧调格式 · Esc 完成改字';
    else if (nSel > 1) h.textContent = `已选中 ${nSel} 个对象 · 一起拖动/方向键微调 · 右侧或右键对齐分布 · Esc 取消选择`;
    else if (selectedAuthoredEl && selectedAuthoredEl.tagName === 'TABLE') h.textContent = '已选整张表 · 拖 ⊞ 移动整表 · 拖列线调列宽 · 拖手柄等比缩放 · 方向键微调';
    else if (selectedAuthoredEl && /^(TD|TH)$/.test(selectedAuthoredEl.tagName)) h.textContent = '已选单元格 · 双击改字 · 拖列线调列宽 · 左上 ⊞ 选中/移动整表 · Shift 多选设格式';
    else if (selectedAuthoredEl || selectedBlockEl) h.textContent = '拖动移动（磁吸参考线） · 拖手柄缩放 · 方向键微调 1px (Shift 10px) · 双击改字';
    else h.textContent = '单击选中 · 双击改字 · 空白处拖框选 · Shift 多选 · Tab 切换对象 · Ctrl+A 全选';
  } catch (_) {}
}
function clearSelection(silent) {
  if (typeof hideBadge === 'function') hideBadge();
  if (selectedBlockEl) selectedBlockEl.classList.remove('eb-selected');
  selectedBlockEl = null;
  clearExtraSel();
  paintSelLayer();
  if (!silent) {
    updateStageHint();
    if (typeof window.__lcDeckStudio?.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
  }
}
function selectBlock(el) {
  if (!el) return;
  if (textEditEl && !el.contains(textEditEl)) endTextEdit(false);
  clearExtraSel();
  if (selectedAuthoredEl || extraAuthoredSel.length) clearAuthoredSelection(true);
  if (selectedBlockEl && selectedBlockEl !== el) selectedBlockEl.classList.remove('eb-selected');
  selectedBlockEl = el;
  el.classList.add('eb-selected');
  updateStageHint();
  if (typeof window.__lcDeckStudio?.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
}
function selectedInfo() {
  if (!selectedBlockEl || !selectedBlockEl.isConnected) return null;
  const slide = selectedBlockEl.closest('section.slide');
  if (!slide) return null;
  const sid = sidOf(slide);
  const s = store.slides[sid];
  const model = s && s.blocks && s.blocks.find((b) => b.id === selectedBlockEl.dataset.bid);
  return model ? { slide, sid, model, el: selectedBlockEl } : null;
}
// Click to select: a press on a free block selects it, UNLESS the press lands in an
// active (contenteditable) text body — then it's a caret placement, leave it to native
// text editing (precedence). Click on empty stage / authored content deselects.
// Listened on pointerdown, not mousedown: attachDrag cancels pointerdown to start the
// drag, which (per the Pointer Events spec) suppresses the compatibility mousedown —
// a mousedown listener would never fire for real mouse/touch presses.
document.addEventListener('pointerdown', (e) => {
  if (!editing || specialDrag || formatBrush) return;
  if (e.target.closest && e.target.closest('#lcs-sel-layer')) return;
  const blk = e.target.closest && e.target.closest('.edit-block');
  if (blk) {
    const body = e.target.closest('.eb-body');
    if (body && body.getAttribute('contenteditable') === 'true') return; // typing in block text
    // Shift-click extends the selection (align/distribute/nudge then act on all).
    if (e.shiftKey && (selectedBlockEl || allSelectedAuthored().length) && blk !== selectedBlockEl) { addBlockToSelection(blk); if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged(); return; }
    if (!e.shiftKey) clearExtraSel();
    selectBlock(blk);
    return;
  }
  if (e.target.closest && e.target.closest('#deck-toolbar, #deck-filmstrip, #deck-blockedit, #deck-promote-btn, aside.notes, #lc-studio, #lc-selbar, #lcs-palette, .lcs-ctx-menu, .lcs-menu, #deck-knobs, #deck-xray, #deck-note')) return;
  if (e.target.closest && e.target.closest('section.slide')) return;  // blank stage click/marquee handled by authored controller on pointerup
  clearSelection(); clearAuthoredSelection(true);
}, true);

// Window-capture pre-controller for modal tools that must win before any block/cell handler:
// format brush painting and table column-border resizing.
window.addEventListener('pointerdown', (e) => {
  if (!editing || e.button !== 0 || specialDrag) return;
  const tgt = e.target;
  const inUiChrome = tgt && tgt.closest && tgt.closest('#lc-studio, #lc-selbar, #lcs-sel-layer, #lcs-palette, #lcs-help, #deck-toolbar, aside.notes, .lcs-ctx-menu, .lcs-menu, button, a');
  if (formatBrush) {
    if (inUiChrome) return;
    if (tgt && tgt.closest && tgt.closest('section.slide')) {
      if (applyFormatBrushAt(tgt, e.altKey)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    }
    deactivateFormatBrush();
    return;
  }
  if (inUiChrome) return;
  const hit = findColBoundaryAt(e.clientX, e.clientY);
  if (hit) { startColResize(hit, e); e.stopImmediatePropagation(); }
}, true);

(function authoredPointerController() {
  let pend = null;

  function inChrome(t) {
    return !t || !t.closest || !!t.closest('#lc-studio, #lc-selbar, #lcs-sel-layer, #lcs-help, #lcdeck-palette, #lcs-palette, #deck-toolbar, #deck-filmstrip, #deck-blockedit, #deck-promote-btn, #deck-xray, #deck-note, aside.notes, button, a, .cite-evidence, .lcs-ctx-menu') || !!(t.closest('[data-editor-chrome]') && !t.closest('.edit-overlay, .edit-block, .eb-handle') || t.closest('.eb-btn'));
  }

  document.addEventListener('pointerdown', (e) => {
    if (!editing || specialDrag || formatBrush || e.button !== 0 || pickMode || inChrome(e.target)) { pend = null; return; }
    if (e.target.closest('.edit-block')) { pend = null; return; }
    if (textEditEl && textEditEl.contains(e.target)) return;
    if (textEditEl) endTextEdit(false);
    const slide = e.target.closest('section.slide');
    if (!slide || slide !== liveSlides()[editIdx]) { pend = null; return; }
    const cellEl = e.target.closest('td, th');
    let eidEl = cellEl || e.target.closest('[data-eid]');
    // Static decor (page number etc.) is not an object target: a click on it behaves like empty
    // slide background (clears selection, can start a marquee), never selects or drags it.
    if (eidEl && (isStaticDecorEl(eidEl) || isStaticDecorEl(e.target))) eidEl = null;
    const isCell = !!(cellEl || (eidEl && /^(TD|TH)$/.test(eidEl.tagName)));
    const selTarget = eidEl || null;
    // Non-cell authored text boxes, shapes and images drag directly (transform offset, never cloned).
    // Tables move via their ⊞ handle (or Inspector inputs) so dragging on a table never tears layout by accident.
    const dragEl = (!isCell && selTarget && selTarget.dataset.eid && selTarget.tagName !== 'TABLE' && !selTarget.closest('table')) ? selTarget : null;
    // Marquee starts from empty slide background / full-bleed background shapes (no eid).
    const canMarquee = !selTarget && !dragEl;
    pend = {
      x: e.clientX, y: e.clientY, shift: e.shiftKey, moved: false, slide, selTarget, dragEl, isCell, canMarquee,
      eid: dragEl ? dragEl.dataset.eid : null, sid: slide ? sidOf(slide) : null,
      scale: 1, baseTf: '', dirtyGeo: false, sx0: 0, sy0: 0, origDx: 0, origDy: 0,
      marquee: false, geoActive: false, moveGroup: [], dragBase: null, snapTargets: null, marqueeTargets: null,
    };
    if (e.shiftKey && (selTarget || dragEl)) { try { e.preventDefault(); window.getSelection().removeAllRanges(); } catch (_) {} }
    if (selTarget && !e.shiftKey && !isCell && dragEl && allSelectedEls().indexOf(selTarget) < 0) {
      selectAuthored(selTarget, { silent: false });
    }
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (specialDrag && specialDrag !== 'marquee' && specialDrag !== 'authoredmove') { pend = null; return; }
    if (!pend || !editing) return;
    const dxRaw = e.clientX - pend.x, dyRaw = e.clientY - pend.y;
    if (!pend.moved) {
      if (Math.hypot(dxRaw, dyRaw) < 5) return;
      pend.moved = true;
      try { window.getSelection().removeAllRanges(); } catch (_) {}
      if (pend.dragEl && pend.dragEl.isConnected) {
        // Only select the dragged element if it isn't already part of the multi-selection.
        if (allSelectedEls().indexOf(pend.dragEl) < 0) {
          if (!e.shiftKey) selectAuthored(pend.dragEl, { silent: true });
        }
        pend.dragBase = captureMoveBase(pend.dragEl);
        if (!pend.dragBase) { pend.moved = false; return; }
        pend.moveGroup = topLevelItems(allSelectedEls(), true).filter((o) => o !== pend.dragEl).map(captureMoveBase).filter(Boolean);
        pend.snapTargets = buildMoveSnapTargets(pend.slide, [pend.dragEl, ...pend.moveGroup.map((b) => b.el)]);
        pend.startBox = pend.dragBase.r0;
        pend.geoActive = true;
        pend.dirtyGeo = true;
        specialDrag = 'authoredmove';
        e.preventDefault();
      } else if (pend.canMarquee) {
        pend.marquee = true;
        specialDrag = 'marquee';
        pend.baseBlocks = pend.shift ? selectionEls().slice() : [];
        pend.baseAuthored = pend.shift ? allSelectedAuthored().slice() : [];
        applySelectionSets(pend.baseBlocks, pend.baseAuthored);
        pend.marqueeTargets = marqueeCandidates(pend.slide);
        activeMarqueeRect = { left: pend.x, top: pend.y, width: 0, height: 0 };
        paintSelLayer();
        e.preventDefault();
      }
    }
    if (pend.geoActive && pend.dragBase && pend.dragBase.el.isConnected) {
      e.preventDefault();
      const sb = pend.startBox;
      const box = { x: sb.x + dxRaw, y: sb.y + dyRaw, w: sb.w, h: sb.h };
      const sn = e.altKey ? { dx: 0, dy: 0, guides: [] } : computeAuthoredSnap(pend.snapTargets, box, null);
      const mx = dxRaw + sn.dx, my = dyRaw + sn.dy;
      applyMoveBaseScreen(pend.dragBase, mx, my);
      pend.moveGroup.forEach((gb) => applyMoveBaseScreen(gb, mx, my));
      drawAuthoredGuides(pend.slide, sn.guides);
      showBadge(pend.dragEl, `ΔX ${Math.round(mx)}  ΔY ${Math.round(my)}${pend.moveGroup.length ? '（共 ' + (1 + pend.moveGroup.length) + ' 个）' : ''}`);
      paintSelLayer();
    } else if (pend.marquee) {
      e.preventDefault();
      const left = Math.min(pend.x, e.clientX), top = Math.min(pend.y, e.clientY);
      const width = Math.abs(e.clientX - pend.x), height = Math.abs(e.clientY - pend.y);
      activeMarqueeRect = { left, top, width, height };
      const rect = { left, top, width, height };
      const hits = pend.marqueeTargets.filter((c) => rectHits(c.r, rect)).map((c) => c.el);
      setMarqueeSelection(Array.from(new Set([...(pend.baseBlocks || []), ...(pend.baseAuthored || []), ...hits])));
    }
  }, { passive: false });

  window.addEventListener('pointerup', (e) => {
    if (specialDrag === 'authoredmove' || specialDrag === 'marquee') {
      const sp = specialDrag;
      specialDrag = null;
      if (sp === 'marquee') activeMarqueeRect = null;
      if (sp === 'authoredmove') { hideBadge(); }
    }
    if (!pend) return;
    const p = pend; pend = null;
    if (p.geoActive && p.dirtyGeo) {
      try { window.getSelection().removeAllRanges(); } catch (_) {}
      clearGuides(p.slide); hideBadge();
      saveNow(); paintSelLayer();
      if (window.__lcDeckStudio && typeof window.__lcDeckStudio.selectionChanged === 'function') window.__lcDeckStudio.selectionChanged();
      return;
    }
    if (p.marquee) {
      try { window.getSelection().removeAllRanges(); } catch (_) {}
      activeMarqueeRect = null;
      paintSelLayer(); updateStageHint();
      if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
      return;
    }
    if (inChrome(e.target) || e.target.closest('.edit-block')) return;
    if (p.moved) {
      try { window.getSelection().removeAllRanges(); } catch (_) {}
      if (p.selTarget && p.selTarget.isConnected) selectAuthored(p.selTarget);
      return;
    }
    const sel = p.selTarget;
    if (sel && sel.isConnected) { try { window.getSelection().removeAllRanges(); } catch (_) {} selectAuthored(sel, { add: e.shiftKey }); }
    else { clearSelection(); clearAuthoredSelection(); }
  }, true);

  document.addEventListener('dblclick', (e) => {
    if (!editing || pickMode || inChrome(e.target)) return;
    if (isStaticDecorEl(e.target)) return;
    const blk = e.target.closest('.edit-block');
    if (blk) {
      e.preventDefault();
      const slide = blk.closest('section.slide');
      const m = modelOfBlock(blk);
      if (!m) return;
      if (m.promoted != null || m.type === 'html') beginTextEdit(blk.querySelector('.eb-body'), e.clientX, e.clientY);
      else openBlockEditor(slide, sidOf(slide), m, blk);
      return;
    }
    if (e.target.tagName === 'IMG') {
      e.preventDefault();
      if (window.__lcDeckStudio && typeof window.__lcDeckStudio.replaceAuthoredImage === 'function') {
        window.__lcDeckStudio.replaceAuthoredImage(e.target);
      }
      return;
    }
    if (e.target.closest('table') && !e.target.closest('td, th')) {
      // Double-clicking a table's non-cell border/frame area selects the whole table object.
      const tbl = e.target.closest('table');
      if (tbl && tbl.dataset.eid) { e.preventDefault(); selectAuthored(tbl); }
      return;
    }
    let target = e.target.closest('td, th') || e.target.closest('[data-eid]');
    if (target && target.dataset.shape === '1' && !(target.textContent || '').trim()) return;
    if (!target) {
      const probe = e.target.closest('td,th,p,li,h1,h2,h3,h4,h5,h6,blockquote,figcaption,div,span');
      if (probe && !probe.closest('.edit-overlay') && !probe.querySelector('[data-eid]')) {
        const direct = Array.from(probe.childNodes).some((c) => c.nodeType === 3 && c.textContent.trim());
        if (direct) {
          const slide = probe.closest('section.slide');
          const sid = sidOf(slide);
          let maxN = 0;
          slide.querySelectorAll('[data-eid]').forEach((n) => { maxN = Math.max(maxN, parseInt(n.dataset.eid.split(':').pop(), 10) + 1 || 0); });
          probe.dataset.eid = sid + ':' + maxN;
          pristineText.set(probe.dataset.eid, probe.innerHTML);
          pristineInlineCss.set(probe.dataset.eid, probe.getAttribute('style') || '');
          target = probe;
        }
      }
    }
    if (target) { e.preventDefault(); beginTextEdit(target, e.clientX, e.clientY); }
  });
})();

// --- clipboard (block-level, internal model + best-effort system clipboard) ---
let clipboardModel = null;
// ===== CLIP_BRIDGE_V1: PowerPoint/WPS <-> longcarve cross-app clipboard bridge =====
function b64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function b64DecodeUtf8(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function parseLcClipMarker(html) {
  if (!html || html.indexOf('lcdeck-clip:') < 0) return null;
  const m = /<!--\s*lcdeck-clip:([A-Za-z0-9+/=]+)\s*-->/.exec(html);
  if (!m) return null;
  try {
    const p = JSON.parse(b64DecodeUtf8(m[1]));
    return (p && (p.__lcDeckClipboard === 1 || p.__lcDeckClipboard === 2) && (!p.kind || p.kind === 'objects') && Array.isArray(p.items) && p.items.length) ? p : null;
  } catch (_) { return null; }
}
const CLIP_STYLE_PROPS = new Set(['color', 'background-color', 'font-weight', 'font-style', 'font-family', 'text-decoration', 'text-decoration-line', 'text-decoration-color', 'text-align']);
// Safe pure-CSS background values for Office free-block export: solid #hex / rgb() / rgba() and
// linear-/radial-gradient(...); rejects url(), quotes, backslashes, braces/angle brackets.
function lcSafeInlineBackground(v) {
  if (!v || /url\s*\(|["'\\]|[{}<>]|expression\s*\(|javascript:/i.test(v)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return true;
  if (/^(?:rgb|rgba)\([0-9.,%\s/+\-]+\)$/i.test(v)) return true;
  if (/^(?:linear|radial)-gradient\([^;]*\)$/i.test(v)) return true;
  // Computed style with a solid background-color under a gradient layer (portable slide
  // snapshots): `<color> <gradient>`; both halves are re-validated by the rules above.
  const m = /^(#[0-9a-f]{3,8}|(?:rgb|rgba)\([0-9.,%\s/+\-]+\))\s+((?:linear|radial)-gradient\([^;]*\))$/i.exec(v);
  return !!(m && /^(?:linear|radial)-gradient\([^;]*\)$/i.test(m[2]));
}
// Only alpha borders (0 < alpha < 1) are carried into Office free-block CSS; opaque/no-alpha
// border declarations keep the exact legacy behavior (stripped from Office free-block markup).
function lcSafeAlphaBorder(v) {
  const s = String(v || '').trim();
  if (!s || /url\s*\(|["'\\]|[{}<>]|expression\s*\(|javascript:/i.test(s)) return false;
  const m = /^(?:[0-9.]+(?:px|pt)?\s+(?:solid|dashed|dotted)\s+)?rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9]*\.?[0-9]+)\s*\)$/i.exec(s);
  if (!m) return false;
  const a = parseFloat(m[1]);
  return isFinite(a) && a > 0 && a < 1;
}
function cleanInlineCss(styleText, keepFontSize, allowBackground, fontScale) {
  if (!styleText) return '';
  const fsc = (typeof fontScale === 'number' && isFinite(fontScale) && fontScale > 0 && Math.abs(fontScale - 1) > 1e-6) ? fontScale : 1;
  const scalePx = (px) => {
    if (fsc === 1) return null;
    const sv = Math.round(px * fsc * 100) / 100;
    return String(sv).replace(/\.0+$/, '') + 'px';
  };
  const out = [];
  String(styleText).split(';').forEach((decl) => {
    const idx = decl.indexOf(':');
    if (idx < 0) return;
    const k = decl.slice(0, idx).trim().toLowerCase();
    let v = decl.slice(idx + 1).trim();
    if (!v || /expression\(|url\(\s*['"]?javascript/i.test(v)) return;
    if (k === 'font-family') v = v.replace(/["\\]/g, "'").replace(/\s+/g, ' ').trim();
    if (k === 'font-size' && keepFontSize) {
      if (/pt$/i.test(v)) {
        const px = Math.round(parseFloat(v) * 4 / 3 * 10) / 10;
        if (px >= 8 && px <= 96) v = scalePx(px) || (px + 'px'); else return;
      }
      else if (/px$/i.test(v)) {
        const px = parseFloat(v);
        if (px < 8 || px > 96) return;
        v = scalePx(px) || v;
      }
      else if (/^(xx-small|x-small|small|medium|large|x-large|smaller|larger)$/i.test(v)) { /* keep */ }
      else return;
      out.push(k + ':' + v);
    } else if (k === 'background' && allowBackground && lcSafeInlineBackground(v)) {
      out.push(k + ':' + v);
    } else if (allowBackground && (k === 'border-bottom' || k === 'border-bottom-color') && lcSafeAlphaBorder(v)) {
      out.push(k + ':' + v);
    } else if (CLIP_STYLE_PROPS.has(k)) {
      out.push(k + ':' + v);
    }
  });
  return out.join(';');
}
// Cleans Office/PowerPoint HTML: strips mso styles, absolute positioning, XML tags, empty nbsp paragraphs;
// normalizes to clean <p>/<table>/<ul>/<li> blocks that paste cleanly both here and into PowerPoint.
function cleanHtmlFragmentForPaste(rawHtml, baseFontPx) {
  const doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
  const strip = doc.querySelectorAll('style,script,meta,link,title,xml,svg,object,applet');
  strip.forEach((n) => n.remove());
  // Remove all comment nodes (Office conditional comments <!--[if ...]>...<![endif]-->)
  const cw = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (cw.nextNode()) comments.push(cw.currentNode);
  comments.forEach((c) => c.parentNode && c.parentNode.removeChild(c));
  const isBlockTag = (el) => /^(P|DIV|TABLE|UL|OL|LI|H[1-6]|BLOCKQUOTE)$/i.test(el.tagName);
  function extractBlocks(parent) {
    const out = [];
    Array.from(parent.childNodes).forEach((node) => {
      if (node.nodeType === 3) {
        const txt = node.textContent.replace(/\u00a0/g, ' ').trim();
        if (txt) out.push({ kind: 'text', html: escapeHtml(node.textContent.replace(/\u00a0/g, ' ')).replace(/\s*\n\s*/g, ' '), text: txt });
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      const tag = el.tagName.toUpperCase();
      if (tag.includes(':')) {
        // Office namespace tags like <o:p>, <v:shape>, <w:...>
        if (tag === 'O:P' && (el.textContent || '').trim()) out.push({ kind: 'text', html: cleanInlineChildren(el), text: el.textContent.trim() });
        else out.push(...extractBlocks(el));
        return;
      }
      if (tag === 'TABLE') {
        const tHtml = cleanTableHtml(el, baseFontPx);
        if (tHtml) out.push({ kind: 'table', html: tHtml, text: (el.innerText || el.textContent || '').trim() });
        return;
      }
      if (tag === 'BR') return;
      if (tag === 'IMG') {
        const src = el.getAttribute('src') || '';
        if (/^(https?:|data:image\/|file:)/i.test(src)) out.push({ kind: 'img', src, text: '' });
        return;
      }
      const hasBlockChild = !!el.querySelector('p,div,table,ul,ol,li,h1,h2,h3,h4,h5,h6') || isBlockTag(el) && tag === 'DIV' && el.children.length > 0 && Array.from(el.children).some(isBlockTag);
      if ((tag === 'DIV' && hasBlockChild) || tag === 'BODY' || tag === 'HTML' || tag === 'UL' || tag === 'OL' || tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'BLOCKQUOTE') {
        const inner = tag === 'UL' || tag === 'OL' ? cleanListHtml(el) : null;
        if (inner) out.push({ kind: 'list', html: inner, text: (el.textContent || '').trim() });
        else out.push(...extractBlocks(el));
        return;
      }
      const inline = cleanInlineChildren(el, true);
      const txt = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (txt || el.querySelector('img')) {
        const align = (cleanInlineCss(el.getAttribute('style') || '', false).match(/text-align:[^;]+/) || [''])[0];
        const ownStyle = cleanInlineCss(el.getAttribute('style') || '', true);
        const pStyle = ownStyle || align;
        out.push({ kind: 'text', html: `<p style="margin:0 0 4px 0;${pStyle}">${inline}</p>`, text: txt });
      }
    });
    return out;
  }
  function cleanInlineChildren(el, keepFs) {
    const parts = [];
    el.childNodes.forEach((n) => {
      if (n.nodeType === 3) parts.push(escapeHtml(n.textContent).replace(/\u00a0/g, ' '));
      else if (n.nodeType === 1) {
        const tg = n.tagName.toUpperCase();
        if (tg === 'BR') { parts.push('<br>'); return; }
        if (tg === 'IMG') {
          const src = n.getAttribute('src') || '';
          if (/^(https?:|data:image\/)/i.test(src)) parts.push(`<img src="${escapeHtml(src)}" style="max-width:520px;height:auto;">`);
          return;
        }
        const inner = cleanInlineChildren(n, keepFs);
        if (!inner) return;
        if (tg === 'B' || tg === 'STRONG') parts.push(`<b>${inner}</b>`);
        else if (tg === 'I' || tg === 'EM') parts.push(`<i>${inner}</i>`);
        else if (tg === 'U') parts.push(`<u>${inner}</u>`);
        else if (tg.includes(':')) parts.push(inner);
        else {
          let st = cleanInlineCss(n.getAttribute('style') || '', keepFs);
          const col = n.getAttribute('color'); if (col && tg === 'FONT') st += (st ? ';' : '') + 'color:' + col;
          parts.push(`<span${st ? ' style="' + st + '"' : ''}>${inner}</span>`);
        }
      }
    });
    return parts.join('');
  }
  function cleanTableHtml(tbl, baseFontPx) {
    const rows = [];
    Array.from(tbl.querySelectorAll('tr')).forEach((tr) => {
      const cells = [];
      Array.from(tr.children).forEach((td) => {
        if (!/^(TD|TH)$/i.test(td.tagName)) return;
        const cs = cleanInlineCss(td.getAttribute('style') || '', true);
        const span = td.getAttribute('colspan') ? ` colspan="${parseInt(td.getAttribute('colspan'), 10)}"` : '';
        const rspan = td.getAttribute('rowspan') ? ` rowspan="${parseInt(td.getAttribute('rowspan'), 10)}"` : '';
        const tag = td.tagName === 'TH' ? 'th' : 'td';
        const extra = (td.tagName === 'TH' && !/font-weight/.test(cs)) ? 'font-weight:700;' : '';
        cells.push(`<${tag}${span}${rspan} style="border:1px solid #c2c8d0;padding:4px 8px;vertical-align:middle;${extra}${cs}">${cleanInlineChildren(td, true) || ' '}</${tag}>`);
      });
      if (cells.length) rows.push('<tr>' + cells.join('') + '</tr>');
    });
    if (!rows.length) return '';
    const tfs = baseFontPx ? Math.max(12, Math.round(baseFontPx * 0.88)) : 20; return `<table style="border-collapse:collapse;table-layout:auto;width:100%;font-size:${tfs}px;line-height:1.35;">${rows.join('')}</table>`;
  }
  function cleanListHtml(list) {
    const items = [];
    Array.from(list.children).forEach((li) => {
      if (li.tagName !== 'LI') return;
      const txt = cleanInlineChildren(li, true);
      if (txt.trim()) items.push(`<li style="margin:0 0 3px 0;">${txt}</li>`);
    });
    if (!items.length) return '';
    const tg = list.tagName.toLowerCase();
    return `<${tg} style="margin:0 0 6px 0;padding-left:22px;">${items.join('')}</${tg}>`;
  }
  const blocks = extractBlocks(doc.body);
  const html = blocks.map((b) => b.kind === 'text' ? b.html : b.kind === 'img' ? `<p><img src="${escapeHtml(b.src)}" style="max-width:520px;height:auto;"></p>` : b.html).join('');
  const plainText = blocks.filter((b) => b.kind !== 'img').map((b) => b.text).filter(Boolean).join('\n');
  const hasTable = blocks.some((b) => b.kind === 'table');
  const firstImg = blocks.find((b) => b.kind === 'img');
  return { html, plain: plainText, hasTable, firstImgSrc: firstImg ? firstImg.src : '' };
}
function nativeTableToCleanHtml(tbl) {
  const clone = tbl.cloneNode(true);
  clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
  const cs0 = getComputedStyle(tbl);
  const fsPt = Math.max(8, Math.min(36, Math.round((parseFloat(cs0.fontSize) || 16) * 0.75)));
  const alphaCss = (v) => /^rgba\(/i.test(v || '') && !/,\s*0(?:\.0+)?\s*\)$/.test(v || '');
  const liveRows = Array.from(tbl.querySelectorAll('tr'));
  Array.from(clone.querySelectorAll('tr')).forEach((tr, ri) => {
    const liveTr = liveRows[ri];
    Array.from(tr.children).forEach((td, ci) => {
      if (!/^(TD|TH)$/i.test(td.tagName)) return;
      const scs = getComputedStyle(td);
      const liveTd = liveTr && liveTr.children[ci];
      const lcs = liveTd ? getComputedStyle(liveTd) : null;
      let st = `border:1px solid #c2c8d0;padding:5px 9px;font-size:${fsPt}pt;line-height:1.3;color:${scs.color};`;
      if (td.tagName === 'TH' || scs.fontWeight >= 600 || parseInt(scs.fontWeight, 10) >= 600) st += 'font-weight:700;';
      if (scs.backgroundColor && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(scs.backgroundColor)) st += `background-color:${scs.backgroundColor};`;
      // The cloned cells are detached, so computed styles are empty there. For alpha-only PPTX
      // solidFill values read the live source cell: rgba bg → background-color, lnB alpha border
      // → border-bottom-color, alpha run color → color. Opaque/no-alpha tables keep exact legacy
      // markup (default border:#c2c8d0, no added background/border/color overrides).
      const liveBg = lcs ? (lcs.backgroundColor || '') : '';
      if (alphaCss(liveBg) && !st.includes(`background-color:${liveBg};`)) st += `background-color:${liveBg};`;
      const liveBbc = lcs ? (lcs.borderBottomColor || '') : '';
      if (alphaCss(liveBbc) && !st.includes(`border-bottom-color:${liveBbc};`)) st += `border-bottom-color:${liveBbc};`;
      const liveColor = lcs ? (lcs.color || '') : '';
      if (alphaCss(liveColor)) st = st.replace(/color:[^;]*;/, `color:${liveColor};`);
      td.setAttribute('style', st);
      td.innerHTML = cleanInlineCssHtml(td.innerHTML);
    });
  });
  return `<table style="border-collapse:collapse;font-size:${fsPt}pt;line-height:1.3;">${clone.innerHTML}</table>`;
}
function cleanInlineCssHtml(innerHtml, keepFontSize, allowBackground, fontScale) {
  try {
    const d = new DOMParser().parseFromString(`<div>${innerHtml}</div>`, 'text/html');
    d.querySelectorAll('*').forEach((el) => {
      const st = cleanInlineCss(el.getAttribute('style') || '', !!keepFontSize, !!allowBackground, fontScale);
      if (st) el.setAttribute('style', st); else el.removeAttribute('style');
      Array.from(el.attributes).forEach((a) => { if (a.name.startsWith('data-') || a.name === 'id' || a.name === 'class') el.removeAttribute(a.name); });
    });
    return d.body.firstChild.innerHTML;
  } catch (_) { return innerHtml; }
}
function computeTextPlainAndHtml(model) {
  if (model.type === 'image') return { plain: '', html: `<p><img src="${model.src || ''}"></p>`, isImg: true, src: model.src || '' };
  const tmp = document.createElement('div');
  tmp.innerHTML = model.content || (model.type === 'markdown' ? renderMarkdown(model.content || '') : '');
  const plain = (tmp.innerText || tmp.textContent || '').trim();
  let st = 'line-height:1.35;';
  if (model.fontSize) st += `font-size:${Math.round(model.fontSize * 0.75)}pt;`;
  if (model.color) st += `color:${model.color};`;
  if (model.bold) st += 'font-weight:700;';
  if (model.align) st += `text-align:${model.align};`;
  const fillHtml = lcBlockTextBgHtml(model);
  if (fillHtml) {
    const bgLayer = `<div style="position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;">${fillHtml}</div>`;
    return { plain, html: `<div style="position:relative;${st}">${bgLayer}<div style="position:relative;z-index:1;">${tmp.innerHTML}</div></div>`, isImg: false };
  }
  return { plain, html: `<div style="${st}">${tmp.innerHTML}</div>`, isImg: false };
}
// Object clipboard overlay-scale helpers: authored DOM inside a fixed .stage-canvas (1280-space)
// lives at a different CSS scale from the 1600x900 .edit-overlay (stage-canvas 1.25x). All
// clipboard CSS geometry/fonts must be emitted in overlay-local px so a pasted free block
// renders at the same screen size in both fixed-stage and flow decks.
function lcClipNum(v, dp) {
  const n = Number(v);
  if (!isFinite(n)) return '0';
  const p = Math.pow(10, dp == null ? 2 : dp);
  return String(Math.round(n * p) / p);
}
function lcClipOverlayScale(slide, el) {
  try {
    if (!slide || !el) return 1;
    const ow = el.offsetWidth || 0;
    if (!ow) return 1;
    const box = localBoxOf(slide, el);
    if (!box || !isFinite(box.w) || box.w <= 0) return 1;
    const k = box.w / ow;
    return (isFinite(k) && k > 0.05 && k < 20) ? k : 1;
  } catch (_) { return 1; }
}
function lcClipLineHeightRatio(cs) {
  try {
    const fs = parseFloat(cs.fontSize);
    const raw = cs.lineHeight;
    if (!isFinite(fs) || fs <= 0 || !raw || raw === 'normal') return 1.3;
    const px = parseFloat(raw);
    if (!isFinite(px) || px <= 0) return 1.3;
    const r = px / fs;
    if (!isFinite(r) || r <= 0) return 1.3;
    return Math.round(Math.max(0.8, Math.min(3, r)) * 100) / 100;
  } catch (_) { return 1.3; }
}
// --- Clipboard-only live rich inline serializer (native authored text / table cell only) ---
// Walks the live DOM, preserves semantic structure and inlines theme/class-driven computed
// differences (strong/em/code/.cite/.cite-evid/links/images/lists) in overlay-local px.
// Legacy cleanInlineCssHtml / nativeTableToCleanHtml / Office-PPTX paths are untouched.
function lcClipEscAttr(v) {
  return escapeHtml(String(v == null ? '' : v)).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function lcClipTransparentColor(v) {
  const s = String(v || '').trim();
  return !s || /^transparent$/i.test(s) || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/i.test(s);
}
function lcClipScaleCssPx(v, k) {
  const s = String(v || '').trim();
  if (!s || s === 'normal' || s === 'auto') return s;
  if (/px$/i.test(s)) {
    const n = parseFloat(s);
    return isFinite(n) ? lcClipNum(n * k, 2) + 'px' : s;
  }
  return s;
}
function lcClipRadiusScaled(v, k) {
  const s = String(v || '').trim();
  if (!s) return '';
  return s.split(/\s+/).map((tok) => {
    if (!tok || tok === '/') return tok;
    if (/%$/.test(tok)) return tok;
    const n = parseFloat(tok);
    return isFinite(n) ? lcClipNum(n * k, 2) + 'px' : tok;
  }).join(' ');
}
function lcClipRadiusActive(v) {
  const toks = String(v || '').split(/[\s/]+/).filter(Boolean);
  return toks.length > 0 && toks.some((t) => Math.abs(parseFloat(t) || 0) > 0.001 || /%$/.test(t) && Math.abs(parseFloat(t) || 0) > 0.001);
}
function lcClipDecoSides(cs, k) {
  return ['Top', 'Right', 'Bottom', 'Left'].map((side) => {
    const bw = parseFloat(cs[`border${side}Width`]) || 0;
    const bs = cs[`border${side}Style`] || 'none';
    if (!(bw > 0) || bs === 'none' || bs === 'hidden') return '';
    const bc = cs[`border${side}Color`] || cs.color || 'currentColor';
    return `border-${side.toLowerCase()}:${lcClipNum(bw * k, 2)}px ${bs} ${bc}`;
  }).filter(Boolean).join(';');
}
function lcClipDecorationCss(cs, pcs, k, force) {
  const line = String(cs.textDecorationLine || 'none').trim();
  if (!line || line === 'none') return '';
  const style = cs.textDecorationStyle || 'solid';
  const color = cs.textDecorationColor || cs.color || '';
  const thickRaw = cs.textDecorationThickness || cs.webkitTextDecorationThickness || 'auto';
  const offRaw = cs.textUnderlineOffset || cs.webkitTextUnderlineOffset || 'auto';
  if (!force && pcs) {
    const pline = String(pcs.textDecorationLine || 'none').trim();
    const pstyle = pcs.textDecorationStyle || 'solid';
    const pcolor = pcs.textDecorationColor || pcs.color || '';
    const pthick = pcs.textDecorationThickness || pcs.webkitTextDecorationThickness || 'auto';
    const poff = pcs.textUnderlineOffset || pcs.webkitTextUnderlineOffset || 'auto';
    if (line === pline && style === pstyle && color === pcolor && thickRaw === pthick && offRaw === poff) return '';
  }
  const parts = [`text-decoration-line:${line}`, `text-decoration-style:${style}`];
  if (color) parts.push(`text-decoration-color:${color}`);
  if (thickRaw) parts.push(`text-decoration-thickness:${lcClipScaleCssPx(thickRaw, k)}`);
  if (offRaw && offRaw !== 'auto') parts.push(`text-underline-offset:${lcClipScaleCssPx(offRaw, k)}`);
  else if (offRaw === 'auto' && force) parts.push('text-underline-offset:auto');
  return parts.join(';');
}
// Scale every computed px length inside a CSS value while leaving colors/angles/ratios untouched.
function lcClipScalePxTokens(v, k) {
  return String(v == null ? '' : v).replace(/(^|[^0-9A-Za-z_.])([+-]?(?:\d+\.?\d*|\.\d+))px\b/g, (m, pre, n) => `${pre}${lcClipNum(parseFloat(n) * k, 2)}px`);
}
function lcClipSafeFilterCss(raw, k) {
  const s = String(raw || '').trim();
  if (!s || s === 'none') return '';
  if (/url\s*\(|expression\s*\(|javascript:/i.test(s)) return '';
  const allowed = /^(?:blur|brightness|contrast|drop-shadow|grayscale|hue-rotate|invert|opacity|saturate|sepia|rgb|rgba|hsl|hsla|calc)$/i;
  const fnRe = /([A-Za-z][A-Za-z0-9-]*)\s*\(/g;
  let m, any = false;
  while ((m = fnRe.exec(s))) {
    any = true;
    if (!allowed.test(m[1])) return '';
  }
  if (!any) return '';
  return lcClipScalePxTokens(s, k);
}
function lcClipTransformCss(raw, k) {
  const s = String(raw || '').trim();
  if (!s || s === 'none') return '';
  if (/url\s*\(|expression\s*\(|javascript:/i.test(s)) return '';
  const scaleMatrixArgs = (args, idxs) => {
    const parts = args.split(',').map((x) => x.trim());
    if (!parts.length) return '';
    idxs.forEach((i) => {
      if (i < parts.length) {
        const n = parseFloat(parts[i]);
        if (isFinite(n)) parts[i] = lcClipNum(n * k, 2);
      }
    });
    return parts.join(', ');
  };
  let m = /^matrix\(([^()]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(',').map((x) => x.trim());
    if (parts.length !== 6) return '';
    return `matrix(${scaleMatrixArgs(m[1], [4, 5])})`;
  }
  m = /^matrix3d\(([^()]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(',').map((x) => x.trim());
    if (parts.length !== 16) return '';
    return `matrix3d(${scaleMatrixArgs(m[1], [12, 13, 14])})`;
  }
  const fnRe = /([A-Za-z][A-Za-z0-9-]*)\s*\(([^()]*)\)/g;
  const out = [];
  let last = 0, mm;
  while ((mm = fnRe.exec(s))) {
    if (s.slice(last, mm.index).trim()) return '';
    last = fnRe.lastIndex;
    const name = mm[1].toLowerCase(), args = mm[2];
    if (name === 'matrix' || name === 'matrix3d') return '';
    if (/^(?:translate|translatex|translatey|translatez|translate3d|perspective)$/.test(name)) out.push(`${mm[1]}(${lcClipScalePxTokens(args, k)})`);
    else if (/^(?:rotate|rotatex|rotatey|rotatez|rotate3d|skew|skewx|skewy|scale|scalex|scaley|scalez|scale3d)$/.test(name)) out.push(`${mm[1]}(${args})`);
    else return '';
  }
  if (s.slice(last).trim() || !out.length) return '';
  return out.join(' ');
}
function lcClipEffectsCss(cs, pcs, k) {
  const out = [];
  const ts = String(cs.textShadow || '').trim();
  if (ts && ts !== 'none' && (!pcs || ts !== pcs.textShadow)) out.push(`text-shadow:${lcClipScalePxTokens(ts, k)}`);
  if (pcs === cs) return out; // root list inner serializer: outer wrapper already carries the list's own non-inherited effects
  const bs = String(cs.boxShadow || '').trim();
  if (bs && bs !== 'none') out.push(`box-shadow:${lcClipScalePxTokens(bs, k)}`);
  const fl = String(cs.filter || '').trim();
  if (fl && fl !== 'none') {
    const sf = lcClipSafeFilterCss(fl, k);
    if (sf) out.push(`filter:${sf}`);
  }
  const tr = String(cs.transform || '').trim();
  if (tr && tr !== 'none') {
    const st = lcClipTransformCss(tr, k);
    if (st) {
      out.push(`transform:${st}`);
      const org = String(cs.transformOrigin || '').trim();
      if (org) out.push(`transform-origin:${lcClipScalePxTokens(org, k)}`);
    }
  }
  return out;
}
function lcClipCssUnescapeString(raw) {
  return String(raw || '').replace(/\\\r?\n/g, '').replace(/\\([0-9a-fA-F]{1,6})\s?/g, (m, h) => {
    const cp = parseInt(h, 16);
    if (!isFinite(cp) || cp <= 0 || cp > 0x10FFFF) return '';
    try { return String.fromCodePoint(cp); } catch (_) { return ''; }
  }).replace(/\\(.)/g, '$1');
}
function lcClipParseStringContent(raw) {
  const s = String(raw || '').trim();
  if (!s || s === 'none' || s === 'normal') return null;
  if (/url\s*\(|expression\s*\(|javascript:/i.test(s)) return null;
  const rest = s.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '').trim();
  if (rest) return null; // counters/attr()/url()/mixed tokens: do not synthesize
  let out = '';
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(s))) out += lcClipCssUnescapeString(m[1] != null ? m[1] : m[2]);
  return out ? out : null;
}
function lcClipPseudoContent(pcs, raw) {
  const tag = String(raw || '').trim();
  if (!tag) return '';
  const pos = String(pcs.position || 'static').trim();
  if (pos !== 'static' && pos !== 'relative') return ''; // absolute/fixed/sticky decorations are skipped (no forced re-layout)
  if (pcs.display === 'none' || pcs.visibility === 'hidden' || pcs.visibility === 'collapse' || (parseFloat(pcs.opacity) || 1) === 0) return '';
  const text = lcClipParseStringContent(tag);
  return text == null ? '' : text;
}
function lcClipBoxExtras(cs, k, skipPadding) {
  const out = [];
  const bg = cs.backgroundColor || '';
  if (!lcClipTransparentColor(bg)) out.push(`background-color:${bg}`);
  const bgi = cs.backgroundImage || '';
  if (bgi && bgi !== 'none' && lcSafeInlineBackground(bgi)) out.push(`background-image:${bgi}`);
  const borders = lcClipDecoSides(cs, k);
  if (borders) out.push(borders);
  const rad = lcClipRadiusScaled(cs.borderRadius, k);
  if (lcClipRadiusActive(rad)) out.push(`border-radius:${rad}`);
  if (!skipPadding) {
    const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => Math.max(0, parseFloat(v) || 0) * k);
    if (pad.some((x) => Math.abs(x) > 0.01)) out.push(`padding:${pad.map((x) => lcClipNum(x, 2) + 'px').join(' ')}`);
  }
  return out;
}
function lcClipRootExtras(cs, k, skipBox) {
  const out = [];
  const op = parseFloat(cs.opacity);
  if (isFinite(op) && op < 0.999) out.push(`opacity:${lcClipNum(op, 3)}`);
  const deco = lcClipDecorationCss(cs, null, k, true);
  if (deco) out.push(deco);
  const tt = cs.textTransform || 'none';
  if (tt && tt !== 'none') out.push(`text-transform:${tt}`);
  const ow = cs.overflowWrap || '';
  if (ow && ow !== 'normal') out.push(`overflow-wrap:${ow}`);
  const wb = cs.wordBreak || '';
  if (wb && wb !== 'normal') out.push(`word-break:${wb}`);
  out.push(...lcClipEffectsCss(cs, null, k));
  // Lists keep their own box (padding/border/background/radius) on the inner <ul>/<ol>.
  // Putting the same box on the outer wrapper too would double indentation/borders.
  if (!skipBox) out.push(...lcClipBoxExtras(cs, k));
  return out.filter(Boolean).join(';');
}
function lcClipRichStyle(el, cs, pcs, k, opts) {
  const out = [];
  if (pcs) {
    if (cs.color !== pcs.color) out.push(`color:${cs.color}`);
    if (cs.fontFamily !== pcs.fontFamily) out.push(`font-family:${cssFontFamily(cs.fontFamily)}`);
    if (cs.fontWeight !== pcs.fontWeight) out.push(`font-weight:${cs.fontWeight}`);
    if (cs.fontStyle !== pcs.fontStyle) out.push(`font-style:${cs.fontStyle}`);
    const explicitFs = /(?:^|;)\s*font-size\s*:/i.test((el && el.getAttribute('style')) || '');
    if (cs.fontSize !== pcs.fontSize || explicitFs) out.push(`font-size:${lcClipNum((parseFloat(cs.fontSize) || 0) * k, 2)}px`);
    const lh = lcClipLineHeightRatio(cs), plh = lcClipLineHeightRatio(pcs);
    if (Math.abs(lh - plh) > 0.01) out.push(`line-height:${lcClipNum(lh, 4)}`);
    const ls = cs.letterSpacing || 'normal', pls = pcs.letterSpacing || 'normal';
    if (ls !== pls) out.push(`letter-spacing:${ls === 'normal' ? 'normal' : lcClipScaleCssPx(ls, k)}`);
    const tt = cs.textTransform || 'none', ptt = pcs.textTransform || 'none';
    if (tt !== ptt) out.push(`text-transform:${tt}`);
    const va = cs.verticalAlign || 'baseline', pva = pcs.verticalAlign || 'baseline';
    if (va !== pva) out.push(`vertical-align:${/px$/i.test(va) ? lcClipNum((parseFloat(va) || 0) * k, 2) + 'px' : va}`);
    const ws = cs.whiteSpace || 'normal', pws = pcs.whiteSpace || 'normal';
    if (ws !== pws && /^(normal|nowrap|pre|pre-wrap|pre-line|break-spaces)$/.test(ws)) out.push(`white-space:${ws}`);
    const op = parseFloat(cs.opacity);
    if (isFinite(op) && op < 0.999 && Math.abs(op - (parseFloat(pcs.opacity) || 1)) > 0.001) out.push(`opacity:${lcClipNum(op, 3)}`);
    const deco = lcClipDecorationCss(cs, pcs, k, false);
    if (deco) out.push(deco);
    const ow = cs.overflowWrap || '', pow = pcs.overflowWrap || 'normal';
    if (ow && ow !== 'normal' && ow !== pow) out.push(`overflow-wrap:${ow}`);
    const wb = cs.wordBreak || '', pwb = pcs.wordBreak || 'normal';
    if (wb && wb !== 'normal' && wb !== pwb) out.push(`word-break:${wb}`);
    out.push(...lcClipEffectsCss(cs, pcs, k));
  }
  out.push(...lcClipBoxExtras(cs, k, !!(opts && opts.skipPadding)));
  if (!opts || !opts.skipMargin) {
    const mg = [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].map((v) => parseFloat(v) || 0);
    if (mg.some((x) => Math.abs(x) > 0.01)) out.push(`margin:${mg.map((x) => lcClipNum(x * k, 2) + 'px').join(' ')}`);
  }
  return out.filter(Boolean).join(';');
}
function lcClipSafeImgSrc(raw) {
  const u = String(raw || '').trim();
  if (!u) return '';
  if (/^(?:data:image\/|https?:|blob:)/i.test(u)) return u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return '';
  return u;
}
function lcClipSafeHref(raw) {
  const u = String(raw || '').trim();
  if (!u) return '';
  if (/^javascript:/i.test(u)) return '';
  return u;
}
function lcClipRichImg(el, slide, k, cs) {
  const src = lcClipSafeImgSrc(el.getAttribute('src') || el.currentSrc || el.src || '');
  if (!src) return '';
  let box = null;
  try { box = localBoxOf(slide, el); } catch (_) {}
  let w = box && box.w > 0 ? box.w : 0;
  let h = box && box.h > 0 ? box.h : 0;
  if (!(w > 0)) w = (parseFloat(cs.width) || el.naturalWidth || 0) * k;
  if (!(h > 0)) h = (parseFloat(cs.height) || el.naturalHeight || 0) * k;
  const st = [];
  if (w > 0) st.push(`width:${lcClipNum(w, 2)}px`);
  if (h > 0) st.push(`height:${lcClipNum(h, 2)}px`);
  if (cs.verticalAlign && cs.verticalAlign !== 'baseline') st.push(`vertical-align:${/px$/i.test(cs.verticalAlign) ? lcClipNum((parseFloat(cs.verticalAlign) || 0) * k, 2) + 'px' : cs.verticalAlign}`);
  const rad = lcClipRadiusScaled(cs.borderRadius, k);
  if (lcClipRadiusActive(rad)) st.push(`border-radius:${rad}`);
  const alt = el.getAttribute('alt') || '';
  return `<img src="${lcClipEscAttr(src)}" alt="${lcClipEscAttr(alt)}"${st.length ? ` style="${lcClipEscAttr(st.join(';'))}"` : ''}>`;
}
function nativeRichInlineHtml(rootEl, slide, k) {
  if (!rootEl) return '';
  const rootCs = getComputedStyle(rootEl);
  const K = (isFinite(k) && k > 0) ? k : 1;
  const serializePseudo = (el, which, parentCs) => {
    const tag = el && el.tagName ? el.tagName.toUpperCase() : '';
    if (/^(SCRIPT|STYLE|META|LINK|NOSCRIPT|TEMPLATE|SVG|CANVAS|VIDEO|AUDIO|IFRAME|OBJECT|SELECT|TEXTAREA|INPUT|BUTTON|BR|IMG)$/.test(tag)) return '';
    let pcs;
    try { pcs = getComputedStyle(el, which); } catch (_) { return ''; }
    if (!pcs) return '';
    const txt = lcClipPseudoContent(pcs, pcs.content);
    if (!txt) return '';
    const st = lcClipRichStyle(null, pcs, parentCs, K, {});
    return `<span${st ? ` style="${lcClipEscAttr(st)}"` : ''}>${escapeHtml(txt)}</span>`;
  };
  const serializeChildren = (parentEl, parentCs) => {
    let out = serializePseudo(parentEl, '::before', parentCs);
    Array.from(parentEl.childNodes).forEach((node) => {
      if (node.nodeType === 3) { out += escapeHtml(node.textContent || ''); return; }
      if (node.nodeType !== 1) return;
      out += serializeEl(node, parentCs);
    });
    out += serializePseudo(parentEl, '::after', parentCs);
    return out;
  };
  const serializeEl = (el, pcs) => {
    const tag = el.tagName.toUpperCase();
    if (/^(SCRIPT|STYLE|META|LINK|NOSCRIPT|TEMPLATE|SVG|CANVAS|VIDEO|AUDIO|IFRAME|OBJECT|SELECT|TEXTAREA|INPUT|BUTTON)$/.test(tag)) return '';
    let cs;
    try { cs = getComputedStyle(el); } catch (_) { return ''; }
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || (parseFloat(cs.opacity) || 1) === 0) return '';
    if (tag === 'BR') return '<br>';
    if (tag === 'IMG') return lcClipRichImg(el, slide, K, cs);
    if (tag === 'UL' || tag === 'OL') {
      const st = [];
      const ltype = cs.listStyleType || (tag === 'OL' ? 'decimal' : 'disc');
      st.push(`list-style-type:${ltype}`);
      if (cs.listStylePosition && cs.listStylePosition !== 'outside') st.push(`list-style-position:${cs.listStylePosition}`);
      const pl = Math.max(0, parseFloat(cs.paddingLeft) || 0);
      st.push(`padding:0 0 0 ${lcClipNum(pl * K, 2)}px`);
      st.push('margin:0');
      const delta = lcClipRichStyle(el, cs, pcs, K, { skipMargin: true, skipPadding: true });
      if (delta) st.push(delta);
      const outTag = tag.toLowerCase();
      const startAttr = tag === 'OL' && /^\d+$/.test(el.getAttribute('start') || '') ? ` start="${el.getAttribute('start')}"` : '';
      const styleAttr = st.filter(Boolean).join(';');
      return `<${outTag}${startAttr}${styleAttr ? ` style="${lcClipEscAttr(styleAttr)}"` : ''}>${serializeChildren(el, cs)}</${outTag}>`;
    }
    const outTag = /^(A|B|STRONG|I|EM|U|S|STRIKE|DEL|INS|CODE|SUP|SUB|MARK|SPAN|LI|P|DIV|SMALL|ABBR|CITE|Q|BLOCKQUOTE)$/.test(tag) ? tag.toLowerCase() : 'span';
    let attrs = '';
    if (tag === 'A') {
      const href = lcClipSafeHref(el.getAttribute('href') || el.href || '');
      if (href) attrs += ` href="${lcClipEscAttr(href)}"`;
      const title = el.getAttribute('title');
      if (title) attrs += ` title="${lcClipEscAttr(title)}"`;
    }
    if (tag === 'LI' && /^-?\d+$/.test(el.getAttribute('value') || '')) attrs += ` value="${el.getAttribute('value')}"`;
    const st = lcClipRichStyle(el, cs, pcs, K);
    if (st) attrs += ` style="${lcClipEscAttr(st)}"`;
    return `<${outTag}${attrs}>${serializeChildren(el, cs)}</${outTag}>`;
  };
  if (rootEl.tagName === 'UL' || rootEl.tagName === 'OL') return serializeEl(rootEl, rootCs);
  return serializeChildren(rootEl, rootCs);
}

// --- Clipboard-only native table serializer: live computed styles, rich cell HTML, merged grid ---
function lcClipTableGrid(tbl, slide, kTable) {
  const rows = Array.from(tbl.querySelectorAll('tr'));
  const occ = [];
  const cells = [];
  let colCount = 0;
  rows.forEach((tr, r) => {
    occ[r] = occ[r] || [];
    let c = 0;
    Array.from(tr.children).forEach((cell) => {
      if (!/^(TD|TH)$/.test(cell.tagName)) return;
      while (occ[r][c]) c++;
      const colspan = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
      let rowspan = parseInt(cell.getAttribute('rowspan') || '1', 10);
      if (!isFinite(rowspan) || rowspan < 1) rowspan = 1;
      rowspan = Math.min(rowspan, rows.length - r);
      let w = 0;
      try { w = localBoxOf(slide, cell).w; } catch (_) {}
      if (!(w > 0)) w = (cell.offsetWidth || 0) * (lcClipOverlayScale(slide, cell) || kTable);
      cells.push({ el: cell, row: r, col: c, colspan, rowspan, w });
      for (let rr = r; rr < r + rowspan; rr++) {
        occ[rr] = occ[rr] || [];
        for (let cc = c; cc < c + colspan; cc++) occ[rr][cc] = true;
      }
      c += colspan;
      if (c > colCount) colCount = c;
    });
    if (occ[r].length > colCount) colCount = occ[r].length;
  });
  return { rows, cells, colCount };
}
function lcClipTableColumnWidths(tbl, slide, kTable, grid) {
  const cols = Math.max(0, grid.colCount || 0);
  if (!cols) return [];
  // 1. Prefer a complete <colgroup>, expanding col[span].
  const colEls = Array.from(tbl.querySelectorAll('col'));
  if (colEls.length) {
    const fromCols = [];
    colEls.forEach((col) => {
      let w = 0;
      const m = /(?:^|;)\s*width\s*:\s*([\d.]+)px/i.exec(col.getAttribute('style') || '');
      if (m) w = parseFloat(m[1]);
      if (!(w > 0)) {
        try { w = parseFloat(getComputedStyle(col).width); } catch (_) {}
      }
      const span = Math.max(1, parseInt(col.getAttribute('span') || '1', 10) || 1);
      for (let i = 0; i < span; i++) fromCols.push(w > 0 ? w * kTable : 0);
    });
    if (fromCols.length === cols && fromCols.every((w) => w > 0)) return fromCols;
  }
  // 2. Reconstruct columns from live cell boxes on the real rowspan/colspan grid.
  const widths = new Array(cols).fill(0);
  const sums = new Array(cols).fill(0), counts = new Array(cols).fill(0);
  grid.cells.forEach((c) => {
    if (c.colspan === 1 && c.col >= 0 && c.col < cols && c.w > 0) { sums[c.col] += c.w; counts[c.col]++; }
  });
  for (let i = 0; i < cols; i++) if (counts[i]) widths[i] = sums[i] / counts[i];
  let changed = true, guard = 0;
  while (changed && guard++ < cols * 3 + 6) {
    changed = false;
    grid.cells.forEach((c) => {
      if (c.colspan <= 1 || c.w <= 0 || c.col < 0) return;
      let sum = 0, unknown = 0;
      for (let i = 0; i < c.colspan; i++) {
        const idx = c.col + i;
        if (idx >= cols) return;
        if (widths[idx] > 0) sum += widths[idx]; else unknown++;
      }
      if (unknown > 0) {
        const rem = c.w - sum;
        if (rem > 0) {
          const each = rem / unknown;
          for (let i = 0; i < c.colspan; i++) {
            const idx = c.col + i;
            if (!(widths[idx] > 0)) widths[idx] = each;
          }
          changed = true;
        }
      }
    });
  }
  let tableBoxW = 0;
  try { tableBoxW = localBoxOf(slide, tbl).w; } catch (_) {}
  if (!(tableBoxW > 0)) tableBoxW = (tbl.offsetWidth || 0) * kTable;
  const knownSum = widths.reduce((a, b) => a + (b > 0 ? b : 0), 0);
  const unknownIdx = [];
  for (let i = 0; i < cols; i++) if (!(widths[i] > 0)) unknownIdx.push(i);
  if (unknownIdx.length) {
    const rem = Math.max(0, (tableBoxW > 0 ? tableBoxW : knownSum || 1) - knownSum);
    const each = (rem > 0 ? rem : (tableBoxW || 1) / cols) / unknownIdx.length;
    unknownIdx.forEach((i) => { widths[i] = each; });
  }
  const total = widths.reduce((a, b) => a + b, 0);
  if (tableBoxW > 0 && total > 0) {
    const f = tableBoxW / total;
    for (let i = 0; i < cols; i++) widths[i] *= f;
  }
  return widths;
}
function nativeTableToClipboardHtml(tbl, slide) {
  const liveRows = Array.from(tbl.querySelectorAll('tr'));
  if (!liveRows.length) return nativeTableToCleanHtml(tbl);
  const kTable = lcClipOverlayScale(slide, tbl);
  const csT = getComputedStyle(tbl);
  const tableFsPx = parseFloat(csT.fontSize) || 24;
  const tableFsPt = lcClipNum(Math.max(6, Math.min(96, tableFsPx * kTable * 0.75)), 1);
  const tableLh = lcClipLineHeightRatio(csT);
  const grid = lcClipTableGrid(tbl, slide, kTable);
  const colWidths = lcClipTableColumnWidths(tbl, slide, kTable, grid);
  const colgroup = colWidths.length
    ? `<colgroup>${colWidths.map((w) => `<col style="width:${lcClipNum(w, 2)}px">`).join('')}</colgroup>` : '';
  const rowsHtml = [];
  liveRows.forEach((liveTr) => {
    const trK = lcClipOverlayScale(slide, liveTr) || kTable;
    let trH = 0;
    try { trH = localBoxOf(slide, liveTr).h; } catch (_) {}
    if (!(trH > 0)) trH = (liveTr.offsetHeight || 0) * trK;
    const cells = [];
    Array.from(liveTr.children).forEach((liveTd) => {
      if (!/^(TD|TH)$/.test(liveTd.tagName)) return;
      const ccs = getComputedStyle(liveTd);
      const ck = lcClipOverlayScale(slide, liveTd) || trK || kTable;
      const cellFsPx = parseFloat(ccs.fontSize) || tableFsPx;
      const cellFsPt = lcClipNum(Math.max(6, Math.min(96, cellFsPx * ck * 0.75)), 1);
      const cellLh = lcClipLineHeightRatio(ccs);
      let st = `font-size:${cellFsPt}pt;line-height:${lcClipNum(cellLh, 4)};color:${ccs.color};font-family:${cssFontFamily(ccs.fontFamily)};`;
      const fw = parseInt(ccs.fontWeight, 10) || 400;
      if (liveTd.tagName === 'TH' || fw >= 600) st += 'font-weight:700;';
      else if (ccs.fontWeight && ccs.fontWeight !== '400' && ccs.fontWeight !== 'normal') st += `font-weight:${ccs.fontWeight};`;
      const bg = ccs.backgroundColor || '';
      if (bg && !/^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$|^transparent$/i.test(bg)) st += `background-color:${bg};`;
      const align = /^(left|right|center|justify)$/.test(ccs.textAlign || '') ? ccs.textAlign : (ccs.textAlign === 'start' ? 'left' : ccs.textAlign === 'end' ? 'right' : 'left');
      st += `text-align:${align};`;
      if (/^(top|middle|bottom|baseline)$/.test(ccs.verticalAlign || '')) st += `vertical-align:${ccs.verticalAlign};`;
      const pad = [ccs.paddingTop, ccs.paddingRight, ccs.paddingBottom, ccs.paddingLeft].map((v) => {
        const n = parseFloat(v); return lcClipNum((isFinite(n) && n > 0 ? n : 0) * ck, 2);
      });
      st += `padding:${pad[0]}px ${pad[1]}px ${pad[2]}px ${pad[3]}px;`;
      const borderCss = (side) => {
        const bw = parseFloat(ccs[`border${side}Width`]) || 0;
        const bs = ccs[`border${side}Style`] || 'none';
        if (!(bw > 0) || bs === 'none' || bs === 'hidden') return 'none';
        const bc = ccs[`border${side}Color`] || ccs.color || 'currentColor';
        return `${lcClipNum(bw * ck, 2)}px ${bs} ${bc}`;
      };
      st += `border-top:${borderCss('Top')};border-right:${borderCss('Right')};border-bottom:${borderCss('Bottom')};border-left:${borderCss('Left')};`;
      const cellEff = lcClipEffectsCss(ccs, null, ck);
      if (cellEff.length) st += cellEff.join(';') + ';';
      const span = parseInt(liveTd.getAttribute('colspan') || '1', 10) || 1;
      const rspan = parseInt(liveTd.getAttribute('rowspan') || '1', 10) || 1;
      const attrs = `${span > 1 ? ` colspan="${span}"` : ''}${rspan > 1 ? ` rowspan="${rspan}"` : ''}`;
      const tag = liveTd.tagName === 'TH' ? 'th' : 'td';
      const inner = nativeRichInlineHtml(liveTd, slide, ck);
      cells.push(`<${tag}${attrs} style="${st}">${inner}</${tag}>`);
    });
    if (cells.length) rowsHtml.push(`<tr style="height:${lcClipNum(trH, 2)}px">${cells.join('')}</tr>`);
  });
  if (!rowsHtml.length) return nativeTableToCleanHtml(tbl);
  const tableW = colWidths.length && colWidths.every((w) => isFinite(w) && w > 0)
    ? `width:100%;` : `width:${lcClipNum(localBoxOf(slide, tbl).w || (tbl.offsetWidth * kTable), 2)}px;`;
  return `<table style="border-collapse:collapse;table-layout:fixed;${tableW}font-size:${tableFsPt}pt;line-height:${lcClipNum(tableLh, 4)};font-family:${cssFontFamily(csT.fontFamily)};color:${csT.color};">${colgroup}<tbody>${rowsHtml.join('')}</tbody></table>`;
}
function collectSelectionClipboardPayload() {
  const slide = liveSlides()[editIdx];
  if (!slide) return null;
  const itemsEls = topLevelItems(allSelectedEls(), false);
  if (!itemsEls.length) return null;
  const outItems = [];
  // Selection/inline-edit chrome classes (x-studio.css) add editor-only border-radius/box-shadow
  // while an object is selected. Strip them (root + descendants, including table cells) only while
  // reading computed styles, then restore the exact class attributes synchronously before returning.
  const chromeSaved = new Map();
  const stripChrome = (root) => {
    if (!root || root.nodeType !== 1) return;
    const nodes = [];
    if (root.classList.contains('lc-authored-sel') || root.classList.contains('lc-inline-editing')) nodes.push(root);
    root.querySelectorAll('.lc-authored-sel, .lc-inline-editing').forEach((n) => nodes.push(n));
    nodes.forEach((n) => {
      if (chromeSaved.has(n)) return;
      chromeSaved.set(n, n.getAttribute('class'));
      n.classList.remove('lc-authored-sel', 'lc-inline-editing');
    });
  };
  try {
    itemsEls.forEach(stripChrome);
    itemsEls.forEach((el) => {
      if (isStaticDecorEl(el)) return;   // page numbers / static decor never copied as objects
      if (el.classList.contains('edit-block')) {
        const m = modelOfBlock(el);
        if (!m) return;
        const copy = JSON.parse(JSON.stringify(m));
        delete copy.id; delete copy.promoted;
        const info = computeTextPlainAndHtml(m);
        outItems.push({ kind: 'block', model: copy, isImg: !!info.isImg, src: info.src || '', html: info.html, plain: info.plain, style: '', x: m.x || 0, y: m.y || 0, w: m.w || 360 });
      } else {
        const box = localBoxOf(slide, el);
        let html = '', plain = '', isImg = false, src = '', style = '';
        if (el.tagName === 'IMG') {
          isImg = true; src = el.currentSrc || el.src || '';
          html = `<p><img src="${src}"></p>`;
        } else if (el.tagName === 'TABLE') {
          html = nativeTableToClipboardHtml(el, slide);
          plain = Array.from(el.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('td,th')).map((c) => (c.innerText || c.textContent || '').trim()).join('\t')).join('\n');
        } else {
          const cs = getComputedStyle(el);
          const kToOverlay = lcClipOverlayScale(slide, el);
          const fsLocal = parseFloat(cs.fontSize) || 20;
          const keepLegacyInt = Math.abs(kToOverlay - 1) < 0.005;
          const fsPt = keepLegacyInt
            ? Math.max(9, Math.round(fsLocal * 0.75))
            : Math.max(9, Math.round(fsLocal * kToOverlay * 0.75 * 10) / 10);
          const lhRatio = lcClipLineHeightRatio(cs);
          const align = /^(left|right|center|justify)$/.test(cs.textAlign || '') ? cs.textAlign : (cs.textAlign === 'start' ? 'left' : cs.textAlign === 'end' ? 'right' : 'left');
          const ws = /^(nowrap|pre-wrap|pre|pre-line|break-spaces)$/.test(cs.whiteSpace || '') ? `white-space:${cs.whiteSpace};` : '';
          let ls = '';
          try {
            const lsv = parseFloat(cs.letterSpacing);
            if (isFinite(lsv) && Math.abs(lsv) > 0.01) ls = `letter-spacing:${lcClipNum(lsv * kToOverlay, 2)}px;`;
          } catch (_) {}
          // cs.fontFamily on macOS Chrome is `"PingFang SC", "Microsoft YaHei", ...` — raw double
          // quotes would truncate the enclosing style="…" attribute; normalize them to single quotes.
          style = `font-size:${lcClipNum(fsPt, 4)}pt;font-family:${cssFontFamily(cs.fontFamily)};color:${cs.color};font-weight:${cs.fontWeight};font-style:${cs.fontStyle};line-height:${lcClipNum(lhRatio, 4)};text-align:${align};${ws}${ls}`;
          const isListRoot = el.tagName === 'UL' || el.tagName === 'OL';
          const richExtra = lcClipRootExtras(cs, kToOverlay, isListRoot);
          if (richExtra) style += richExtra + ';';
          html = `<div style="${style}">${nativeRichInlineHtml(el, slide, kToOverlay)}</div>`;
          plain = (el.innerText || el.textContent || '').trim();
        }
        outItems.push({ kind: 'authored', isImg, src, html, plain, style, x: Math.round(box.x), y: Math.round(box.y), w: Math.max(80, Math.round(box.w)) });
      }
    });
  } finally {
    chromeSaved.forEach((cls, node) => {
      if (cls == null) node.removeAttribute('class'); else node.setAttribute('class', cls);
    });
  }
  return outItems.length ? { __lcDeckClipboard: 1, items: outItems } : null;
}
function imgSrcToPngBlob(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    if (src.startsWith('data:image/png')) {
      fetch(src).then((r) => r.blob()).then(resolve).catch(() => resolve(null));
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || 640, h = img.naturalHeight || 480;
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        c.toBlob((b) => resolve(b), 'image/png');
      } catch (_) { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
async function writeClipboardToSystem(payload) {
  if (!payload || !navigator.clipboard) return false;
  const { html: fullHtml, plain } = copyPayloadStrings(payload);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard.write) {
      const map = {
        'text/html': new Blob([fullHtml], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      };
      // Single image copy: write pure image/png ONLY so PowerPoint receives a native Picture
      // (Chrome drops image/png if mixed with text/html in one ClipboardItem on macOS).
      if (payload.items.length === 1 && payload.items[0].isImg && payload.items[0].src) {
        const png = await imgSrcToPngBlob(payload.items[0].src);
        if (png && png.type === 'image/png') {
          try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); return true; } catch (_) {}
        }
      }
      await navigator.clipboard.write([new ClipboardItem(map)]);
      return true;
    }
  } catch (_) {}
  try { if (plain.trim() && navigator.clipboard.writeText) await navigator.clipboard.writeText(plain); return true; } catch (_) { return false; }
}
function copyPayloadStrings(payload) {
  const bodyHtml = payload.items.map((it) => it.html).join('');
  const plain = payload.items.map((it) => it.plain || '').filter(Boolean).join('\n\n') || ' ';
  const marker = '<!--lcdeck-clip:' + b64EncodeUtf8(JSON.stringify(payload)) + '-->';
  return { html: marker + '<div data-lc-clip="1">' + bodyHtml + '</div>', plain };
}
function copySelected() {
  const payload = collectSelectionClipboardPayload();
  if (!payload) return false;
  clipboardModel = payload;
  writeClipboardToSystem(payload);
  return true;
}
// Native keyboard Ctrl/Cmd+C fires the 'copy' event: synchronous clipboardData.setData needs NO async
// clipboard permission, never triggers permission prompts, and always writes text/html to OS pasteboard.
document.addEventListener('copy', (e) => {
  if (!editing || !e.clipboardData) return;
  const tgt = e.target;
  const typing = textEditEl || (tgt && tgt.closest && tgt.closest('[contenteditable="true"], [contenteditable=""], textarea, input'));
  if (typing) return; // preserve native text selection copy
  const payload = collectSelectionClipboardPayload();
  if (!payload) {
    // Nothing selected → Cmd/Ctrl+C copies the WHOLE current page (slide-level clipboard:
    // office HTML + plain text + longcarve slide marker + custom MIME; see CLIP_V2 below).
    const sp = buildCopiedSlidePayload(editIdx);
    if (!sp) return;
    const strings = slidePayloadStrings(sp, liveSlides()[editIdx]);
    e.preventDefault();
    try {
      e.clipboardData.setData('text/html', strings.html);
      e.clipboardData.setData('text/plain', strings.plain);
      try { e.clipboardData.setData(LC_CLIP_MIME_SLIDE, JSON.stringify(sp)); } catch (_) {}
      clipboardSlidePayload = sp;
      lastClipCopy = { kind: 'slide', at: Date.now(), bytes: strings.html.length };
    } catch (_) {}
    return;
  }
  const s = copyPayloadStrings(payload);
  e.preventDefault();
  try {
    e.clipboardData.setData('text/html', s.html);
    e.clipboardData.setData('text/plain', s.plain);
    try { e.clipboardData.setData(LC_CLIP_MIME_OBJECTS, JSON.stringify(payload)); } catch (_) {}
    clipboardModel = payload;
    lastClipCopy = { kind: 'objects', at: Date.now(), n: payload.items.length };
  } catch (_) {}
});
function deleteSelected() {
  if (selectedAuthoredEl || allSelectedAuthored().length > 0) return deleteAnySelected();
  const info = selectedInfo();
  if (!info) return false;
  const s = slideStoreBySid(info.sid);
  if (info.model.promoted != null && s.promoted) {   // deleting a promoted block un-hides its original
    delete s.promoted[info.model.promoted];
    const orig = info.slide.querySelector(`[data-pid="${CSS.escape(String(info.model.promoted))}"]`);
    if (orig) orig.classList.remove('promoted-hidden');
  }
  s.blocks = s.blocks.filter((b) => b.id !== info.model.id);
  info.el.remove();
  clearSelection();
  saveNow();                            // records history
  updateStage();
  return true;
}
function cutSelected() {
  if (!copySelected()) return false;
  // For native objects cut only hides/deletes via unified path when safe, else just copies
  if (selectedBlockEl && allSelectedAuthored().length === 0) return deleteSelected();
  if (allSelectedAuthored().length) {
    const blocks = selectionEls().filter((el) => el.isConnected);
    if (!blocks.length) return true; // copied native objects; don't hide text boxes on cut
    return deleteAnySelected();
  }
  return deleteSelected();
}
function slideLocalScale(slide) {
  const ov = overlayFor(slide), r = ov.getBoundingClientRect();
  return (r.width && ov.offsetWidth) ? r.width / ov.offsetWidth : 1;
}
// Places a block model so its rendered screen center hits (txScreen, tyScreen) and its screen width is screenWTarget.
function placeModelAtScreen(slide, sid, model, screenWTarget, txScreen, tyScreen, byTopLeft) {
  const st = slideStoreBySid(sid);
  model.x = 0; model.y = 0;
  st.blocks.push(model);
  const el = renderBlock(slide, sid, model);
  if (!el) return null;
  if (screenWTarget && model.w) {
    // Width calibration must use the un-rotated layout width: a rotated block's bounding
    // rect is its AABB (w·cos+h·sin), which would scale the width by the wrong factor.
    let curW = screenRectOf(el).w;
    if (lcBlockRot(model.rot)) { const scl = slideLocalScale(slide) || 1; curW = (el.offsetWidth || model.w) * scl; }
    if (curW > 4) {
      model.w = Math.max(40, Math.round(model.w * (screenWTarget / curW)));
      el.style.width = model.w + 'px';
    }
  }
  const jac = measureTranslateJac(el, lcBlockTransformSuffix(model));
  const r = screenRectOf(el);
  // Centre placement uses the AABB centre (= the box centre under rotation); byTopLeft uses
  // the AABB top-left corner. Translation is outermost so the local delta is exact.
  const l = byTopLeft ? localDeltaFromJac(jac, txScreen - r.x, tyScreen - r.y) : localDeltaFromJac(jac, txScreen - (r.x + r.w / 2), tyScreen - (r.y + r.h / 2));
  model.x = Math.round(l.x); model.y = Math.round(l.y);
  lcApplyBlockTransform(el, model);
  return el;
}
function groupTargetScreenCenter(slide) {
  const sr = slideCanvasScreenRect(slide);
  const k = (pasteCascade++ % 6);
  return { x: sr.x + sr.w / 2 + k * 20, y: sr.y + sr.h / 2 + k * 20, scale: slideLocalScale(slide) };
}
let pasteCascade = 0;
function selectPastedEls(newEls) {
  if (!newEls || !newEls.length) return;
  if (typeof applySelectionSets === 'function') applySelectionSets(newEls, []);
  else { clearSelection(true); selectBlock(newEls[0]); }
  paintSelLayer();
  if (window.__lcDeckStudio) {
    if (window.__lcDeckStudio.selectionChanged) window.__lcDeckStudio.selectionChanged();
    if (window.__lcDeckStudio.toast && newEls.length > 1) window.__lcDeckStudio.toast(`已粘贴 ${newEls.length} 个对象`, { label: '撤销', run: undo });
  }
}
// Track last text/table paste bounding box in screen px so consecutive pastes of DIFFERENT items
// stack below instead of burying the previous table. (Images keep classic PPT center cascade.)
let lastTextPasteBox = null;
function avoidLastTextPaste(slide, target, estWScreen, estHScreen) {
  const sr = slideCanvasScreenRect(slide);
  let cx = target.x, cy = target.y;
  const prev = lastTextPasteBox;
  if (prev && prev.sid === sidOf(slide) && estWScreen && estHScreen) {
    const l = cx - estWScreen / 2, r = cx + estWScreen / 2, top = cy - estHScreen / 2, bot = cy + estHScreen / 2;
    const overlap = l < prev.r + 8 && r > prev.x - 8 && top < prev.b + 8 && bot > prev.t - 8;
    if (overlap) {
      const belowCenterY = prev.b + 12 + estHScreen / 2;
      if (belowCenterY + estHScreen / 2 <= sr.y + sr.h - 12) cy = belowCenterY;
      else cx = target.x + 36; // slide is full below: gentle horizontal cascade instead
    }
  }
  // Keep fully inside slide screen bounds (margin 16px)
  if (estWScreen && estHScreen) {
    cx = Math.min(Math.max(cx, sr.x + estWScreen / 2 + 16), sr.x + sr.w - estWScreen / 2 - 16);
    cy = Math.min(Math.max(cy, sr.y + estHScreen / 2 + 16), sr.y + sr.h - estHScreen / 2 - 16);
  }
  return { x: cx, y: cy };
}
function recordTextPasteBox(slide, els) {
  const rects = (els || []).filter(Boolean).map((el) => screenRectOf(el)).filter((r) => r && r.w > 0);
  if (!rects.length) return;
  lastTextPasteBox = {
    sid: sidOf(slide),
    x: Math.min(...rects.map((r) => r.x)), t: Math.min(...rects.map((r) => r.y)),
    r: Math.max(...rects.map((r) => r.x + r.w)), b: Math.max(...rects.map((r) => r.y + r.h)),
  };
}
function splitExternalHtmlGroups(htmlStr) {
  if (!/<table[\s>]/i.test(htmlStr || '')) return htmlStr ? [htmlStr] : [];
  const box = document.createElement('div');
  box.innerHTML = htmlStr;
  const items = [];
  const collect = (container) => {
    Array.from(container.childNodes).forEach((n) => {
      if (n.nodeType !== 1) { if ((n.textContent || '').trim()) items.push({ html: n.textContent, tbl: false }); return; }
      if (n.tagName === 'TABLE') items.push({ html: n.outerHTML, tbl: true });
      else if (n.tagName === 'DIV' && n.querySelector('table')) collect(n); // unwrap wrapper div holding mixed text+tables
      else if (n.querySelector('table')) items.push({ html: n.outerHTML, tbl: true }); // non-table wrapper around a table
      else items.push({ html: n.outerHTML, tbl: false });
    });
  };
  collect(box);
  const groups = [];
  let textBuf = '';
  const flush = () => {
    const probe = textBuf.replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim();
    if (probe) groups.push(textBuf);
    textBuf = '';
  };
  items.forEach((it) => { if (it.tbl) { flush(); groups.push(it.html); } else textBuf += it.html; });
  flush();
  return groups.length ? groups : [htmlStr];
}
function estimateHtmlGroupsLocalHeight(groupHtml, baseFs, widthLocal) {
  // Measure real layout height in a hidden offscreen measuring div with exact width & font size
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:-99999px;top:-99999px;visibility:hidden;height:auto;overflow:visible;pointer-events:none;';
  probe.style.width = widthLocal + 'px'; probe.style.fontSize = baseFs + 'px'; probe.style.lineHeight = '1.38';
  probe.innerHTML = groupHtml;
  document.body.appendChild(probe);
  const h = probe.getBoundingClientRect().height || (baseFs * 1.38);
  probe.remove();
  return h;
}
// Core async paste from extracted parts: { html, plain, imgBlob, payload }
async function doPasteObjects(parts) {
  if (!editing) return 0;
  const slide = liveSlides()[editIdx];
  if (!slide) return 0;
  const sid = sidOf(slide);
  const prevSup = suppressHistory;
  suppressHistory = true;
  let newEls = [];
  try {
    // 1) Our own cross-deck payload embedded in HTML comment marker (exact object model fidelity)
    const lcPayload = parts.payload || parseLcClipMarker(parts.html);
    if (lcPayload && lcPayload.items && lcPayload.items.length) {
      const target = groupTargetScreenCenter(slide);
      const sc = slideLocalScale(slide);
      const items = lcPayload.items;
      const minX = Math.min(...items.map((it) => it.x || 0));
      const minY = Math.min(...items.map((it) => it.y || 0));
      const maxX = Math.max(...items.map((it) => (it.x || 0) + ((it.model && it.model.w) || it.w || 360)));
      const gwScreen = Math.max(120, (maxX - minX) * sc);
      const gx0 = target.x - gwScreen / 2;
      const gy0 = target.y - 40;
      items.forEach((it) => {
        const itWLocal = (it.model && it.model.w) || it.w || 360;
        let model;
        if (it.kind === 'block' && it.model) {
          model = JSON.parse(JSON.stringify(it.model));
          model.id = nextId(); delete model.promoted;
        } else if (it.isImg && it.src) {
          model = { id: nextId(), type: 'image', src: it.src, w: itWLocal };
        } else {
          model = { id: nextId(), type: 'html', content: it.html || '', w: itWLocal };
        }
        const wScreen = it.isImg ? Math.min(itWLocal * sc, slideCanvasScreenRect(slide).w * 0.6) : itWLocal * sc;
        const tx = gx0 + ((it.x || 0) - minX) * sc;
        const ty = gy0 + ((it.y || 0) - minY) * sc;
        const el = items.length === 1
          ? placeModelAtScreen(slide, sid, model, wScreen || null, target.x, target.y, false)
          : placeModelAtScreen(slide, sid, model, wScreen || null, tx, ty, true);
        if (el) newEls.push(el);
      });
    } else {
      // 2) External HTML from PowerPoint / WPS (prefer clean HTML over image preview & raw text when meaningful)
      if (parts.html) {
        const baseFs0 = Math.max(12, Math.round(20 / slideLocalScale(slide)));
        const clean = cleanHtmlFragmentForPaste(parts.html, baseFs0);
        if (clean.hasTable || clean.plain.length > 0) {
          const baseFs = baseFs0;
          const sc = slideLocalScale(slide) || 1;
          const sr = slideCanvasScreenRect(slide);
          const target = groupTargetScreenCenter(slide);
          const groups = splitExternalHtmlGroups(clean.html);
          const estScreenH = (wScreen, gHtml) => {
            const wLocal = wScreen / sc;
            return estimateHtmlGroupsLocalHeight(gHtml, baseFs, wLocal) * sc;
          };
          const groupWidths = groups.map((g) => {
            const isTbl = /<table[\s>]/i.test(g);
            const gTxt = (g.replace(/<[^>]+>/g, '') || '').trim();
            return isTbl ? Math.min(sr.w * 0.76, 980) : Math.min(sr.w * 0.64, Math.max(340, Math.min(980, gTxt.length * baseFs * sc * 0.95)));
          });
          const groupHs = groups.map((g, i) => estScreenH(groupWidths[i], g));
          const unionEstW = Math.max(...groupWidths);
          const unionEstH = groupHs.reduce((a, b) => a + b, 0) + 14 * (groups.length - 1);
          const pos = avoidLastTextPaste(slide, target, unionEstW, unionEstH);
          let curTopScreen = pos.y - unionEstH / 2;
          groups.forEach((gHtml, i) => {
            const wScreen = groupWidths[i];
            const content = `<div style="font-size:${baseFs}px;line-height:1.38;">${gHtml}</div>`;
            const model = { id: nextId(), type: 'html', content, w: Math.round(wScreen / sc) };
            const el = placeModelAtScreen(slide, sid, model, wScreen, pos.x - wScreen / 2, curTopScreen, true);
            if (el) {
              const rr = screenRectOf(el);
              curTopScreen = rr.y + rr.h + 14;
              newEls.push(el);
            }
          });
          recordTextPasteBox(slide, newEls);
        } else if (clean.firstImgSrc && !parts.imgBlob) {
          // HTML containing only an image URL
          const model = { id: nextId(), type: 'image', src: clean.firstImgSrc, w: 420 };
          const target = groupTargetScreenCenter(slide);
          const el = placeModelAtScreen(slide, sid, model, slideCanvasScreenRect(slide).w * 0.36, target.x, target.y);
          if (el) newEls.push(el);
        }
      }
      // 2b) RTF fallback (WPS/Word/WordPad rich text when HTML produced nothing usable):
      //     one editable html block with bold/italic/color/size/alignment, base font adapted
      //     to the slide scale like the plain-text path (≈20px on screen). RTF is never fed
      //     to detectExternalSlide (that classifier only looks at text/html).
      if (!newEls.length && parts.rtf) {
        const rp = rtfParsedOf(parts);
        if (rp && rp.plain && rp.plain.trim() && rp.html) {
          const sc = slideLocalScale(slide) || 1;
          const baseFs = Math.max(12, Math.round(20 / sc));
          const screenFs = baseFs * sc;
          const sr = slideCanvasScreenRect(slide);
          const target = groupTargetScreenCenter(slide);
          const txt = rp.plain.replace(/\r\n?/g, '\n');
          const cjkCount = (txt.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).length;
          const nonCjk = Math.max(0, txt.replace(/\n/g, '').length - cjkCount);
          const textW = cjkCount * screenFs + nonCjk * screenFs * 0.58;
          const desiredW = Math.min(sr.w * 0.68, Math.max(280, Math.min(960, textW + 40)));
          const estLines = txt.split(/\n+/).reduce((acc, line) => {
            const lc = (line.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).length;
            const lw = lc * screenFs + Math.max(0, line.length - lc) * screenFs * 0.58;
            return acc + Math.max(1, Math.ceil(lw / Math.max(120, desiredW - 28)));
          }, 0);
          const estH = estLines * screenFs * 1.45 + 16;
          const pos = avoidLastTextPaste(slide, target, desiredW, estH);
          const content = `<div style="font-size:${baseFs}px;line-height:1.38;">${rp.html}</div>`;
          const model = { id: nextId(), type: 'html', content, w: Math.round(desiredW / sc) };
          const el = placeModelAtScreen(slide, sid, model, desiredW, pos.x, pos.y);
          if (el) { newEls.push(el); recordTextPasteBox(slide, newEls); }
        }
      }
      // 3) Pure plain text (any text, not just markdown!)
      if (!newEls.length && parts.plain && parts.plain.trim()) {
        const txt = parts.plain.replace(/\r\n?/g, '\n').trim();
        const paras = txt.split(/\n{2,}/).map((para) => `<p style="margin:0 0 6px 0;">${escapeHtml(para).replace(/\n/g, '<br>')}</p>`).join('');
        const sc = slideLocalScale(slide) || 1;
        const baseFs = Math.max(12, Math.round(20 / sc));
        const screenFs = baseFs * sc;
        const sr = slideCanvasScreenRect(slide);
        const target = groupTargetScreenCenter(slide);
        // CJK glyphs are ~1em wide; ASCII ~0.58em. Measure in screen px so Chinese text gets a roomy box.
        const cjkCount = (txt.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).length;
        const nonCjk = Math.max(0, txt.length - cjkCount);
        const textW = cjkCount * screenFs + nonCjk * screenFs * 0.58;
        const desiredW = Math.min(sr.w * 0.68, Math.max(280, Math.min(960, textW + 40)));
        const estLines = txt.split(/\n+/).reduce((acc, line) => {
          const lc = (line.match(/[\u3000-\u9fff\uff00-\uffef]/g) || []).length;
          const lw = lc * screenFs + Math.max(0, line.length - lc) * screenFs * 0.58;
          return acc + Math.max(1, Math.ceil(lw / Math.max(120, desiredW - 28)));
        }, 0);
        const estH = estLines * screenFs * 1.45 + 16;
        const pos = avoidLastTextPaste(slide, target, desiredW, estH);
        const model = { id: nextId(), type: 'html', content: `<div style="font-size:${baseFs}px;line-height:1.38;">${paras}</div>`, w: Math.round(desiredW / sc) };
        const el = placeModelAtScreen(slide, sid, model, desiredW, pos.x, pos.y);
        if (el) { newEls.push(el); recordTextPasteBox(slide, newEls); }
      }
      // 4) Image file (screenshot / PowerPoint picture flavor)
      if (!newEls.length && parts.imgBlob) {
        const dataUrl = await new Promise((resolve) => {
          const rd = new FileReader();
          rd.onload = () => resolve(rd.result);
          rd.onerror = () => resolve(null);
          rd.readAsDataURL(parts.imgBlob);
        });
        if (dataUrl) {
          const nat = await new Promise((resolve) => {
            const im = new Image();
            im.onload = () => resolve({ w: im.naturalWidth || 600, h: im.naturalHeight || 400 });
            im.onerror = () => resolve({ w: 600, h: 400 });
            im.src = dataUrl;
          });
          const sr = slideCanvasScreenRect(slide);
          // Screen px -> local px using overlay scale; keep natural aspect ratio (model.h unset -> auto height)
          const sc = slideLocalScale(slide) || 1;
          let desiredScreenW = nat.w;
          const maxW = sr.w * 0.56, maxH = sr.h * 0.68;
          if (nat.h * (desiredScreenW / nat.w) > maxH) desiredScreenW = maxH * (nat.w / nat.h);
          if (desiredScreenW > maxW) desiredScreenW = maxW;
          const target = groupTargetScreenCenter(slide);
          const model = { id: nextId(), type: 'image', src: dataUrl, w: Math.round(desiredScreenW) };
          const el = placeModelAtScreen(slide, sid, model, desiredScreenW, target.x, target.y);
          if (el) newEls.push(el);
        }
      }
      // 5) Fallback to in-memory model when system clipboard had nothing usable
      if (!newEls.length && clipboardModel && clipboardModel !== parts._fromMem) {
        suppressHistory = prevSup;
        return doPasteObjects({ payload: clipboardModel, html: '', plain: '', _fromMem: clipboardModel });
      }
    }
  } finally {
    suppressHistory = prevSup;
    window.__lcPasteAnchor = null;
  }
  if (newEls.length) {
    saveNow();
    selectPastedEls(newEls);
  }
  return newEls.length;
}
// ---- RTF fallback (WPS / Word / WordPad rich text when HTML is absent or unusable) ----
// Pure, dependency-free RTF subset → { html, plain, paraCount }. Never throws; empty/invalid
// input returns an empty result so callers can fall back to plain text. Covers: group/state
// stack, \b \i \ul \strike \fs \cf \highlight \plain \pard, \par \line \tab, paragraph
// alignment (\ql/\qc/\qr/\qj), \colortbl (\redN\greenN\blueN;), \ansicpg with \'hh byte
// decoding via TextDecoder (936→GBK, 950→Big5, 1252 default), \uN (signed 16-bit + fallback
// swallow), escapes (\\ \{ \} \~ \- \_), and destination groups to skip (fonttbl/colortbl/
// stylesheet/info/pict/object/header/footer/list* etc. and {\*\...}). Simple tables: \cell →
// tab, \row → line break (no <table> reconstruction).
const RTF_SKIP_DESTS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'header', 'footer',
  'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'listtable', 'listoverridetable',
  'listtext', 'listshadow', 'listpicture', 'listnumbering', 'listlevel', 'leveltext', 'levelnumbers',
  'xmlnstbl', 'themedata', 'colorschememapping', 'datastore', 'latentstyles', 'rsidtbl', 'rsid',
  'generator', 'pgdsctbl', 'filetbl', 'revtbl', 'mmathPr', 'mmathPict', 'fldinst', 'fldpriv',
  'datafield', 'bkmkstart', 'bkmkend', 'footnote', 'annotation', 'atnid', 'atnauthor', 'atnref',
  'atnparent', 'pn', 'pntxta', 'pntxtb', 'docvar', 'userprops', 'template', 'operator', 'pnseclvl',
  'shppict', 'nonshppict', 'sp', 'sv', 'picprop', 'blipuid', 'xe', 'tc', 'txe', 'private',
]);
function rtfCharsetLabel(cpg) {
  switch (cpg) {
    case 936: return 'gbk';
    case 950: return 'big5';
    case 932: return 'shift_jis';
    case 949: return 'euc-kr';
    case 1250: return 'windows-1250';
    case 1251: return 'windows-1251';
    case 1252: return 'windows-1252';
    case 1253: return 'windows-1253';
    case 1254: return 'windows-1254';
    case 1255: return 'windows-1255';
    case 1256: return 'windows-1256';
    case 1257: return 'windows-1257';
    case 1258: return 'windows-1258';
    case 874: return 'windows-874';
    case 65001: return 'utf-8';
    default: return 'windows-1252';
  }
}
function rtfDecodeBytes(bytes, label) {
  if (!bytes || !bytes.length) return '';
  try {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder(label, { fatal: false }).decode(new Uint8Array(bytes));
  } catch (_) {}
  try { return bytes.map((b) => String.fromCharCode(b & 255)).join(''); } catch (_) { return ''; }
}
function parseRtfToHtml(rtf) {
  const empty = { html: '', plain: '', paraCount: 0, colorCount: 0, chars: 0 };
  try {
    if (typeof rtf !== 'string') return empty;
    let src = rtf.replace(/^\uFEFF/, '').trim();
    if (!src || src.indexOf('{\\rtf') !== 0) return empty;

    // Skip an entire balanced group starting right after its opening '{'.
    const skipGroupAt = (start) => {
      let depth = 1, j = start;
      while (j < src.length) {
        const ch = src[j];
        if (ch === '\\') {
          if (src[j + 1] === "'") { j += 4; continue; }
          j += 2; continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) return j + 1; }
        j++;
      }
      return src.length;
    };

    // Codepage (header): \ansicpgN
    let cpg = 1252;
    const cpgM = /\\ansicpg(\d+)/.exec(src);
    if (cpgM) cpg = parseInt(cpgM[1], 10) || 1252;
    const csLabel = rtfCharsetLabel(cpg);

    // Color table: {\colortbl;\red0\green0\blue0;...} → colors[1..] = '#rrggbb' | null
    const colors = [null];
    {
      const cm = /\{\\colortbl\b/.exec(src);
      if (cm) {
        const start = cm.index + 1;
        // find matching close brace from the group's opening '{'
        let depth = 0, j = cm.index, end = -1;
        while (j < src.length) {
          const ch = src[j];
          if (ch === '\\') {
            if (src[j + 1] === "'") { j += 4; continue; }
            j += 2; continue;
          }
          if (ch === '{') depth++;
          else if (ch === '}') { depth--; if (depth === 0) { end = j; break; } }
          j++;
        }
        if (end > start) {
          const body = src.slice(start, end).replace(/^\\colortbl\b/, '');
          // Entries are ';'-terminated; Word writes a leading ';' right after \colortbl
          // (that empty segment is not a color). Entry k (1-based) ↔ \cfk / \highlight k.
          const segs = body.split(';');
          if (segs.length && !segs[0].trim()) segs.shift();
          if (segs.length && !segs[segs.length - 1].trim()) segs.pop();
          segs.forEach((seg, k) => {
            const r = /\\red(\d+)/.exec(seg), g = /\\green(\d+)/.exec(seg), b = /\\blue(\d+)/.exec(seg);
            let col = null;
            if (r || g || b) {
              const cv = (v) => Math.max(0, Math.min(255, v ? parseInt(v, 10) : 0)).toString(16).padStart(2, '0');
              col = '#' + cv(r && r[1]) + cv(g && g[1]) + cv(b && b[1]);
            }
            colors[1 + k] = col;
          });
        }
      }
    }

    const escH = (str) => escapeHtml(str);
    const wrapRun = (text, st) => {
      if (!text) return '';
      let inner = escH(text).replace(/\t/g, '&nbsp;&nbsp;&nbsp;&nbsp;').replace(/\n/g, '<br>');
      if (st.strike) inner = `<s>${inner}</s>`;
      if (st.underline) inner = `<u>${inner}</u>`;
      if (st.italic) inner = `<em>${inner}</em>`;
      if (st.bold) inner = `<strong>${inner}</strong>`;
      const css = [];
      if (st.fs) css.push(`font-size:${st.fs}pt`);
      if (st.color) css.push(`color:${st.color}`);
      if (st.bg) css.push(`background-color:${st.bg}`);
      if (css.length) inner = `<span style="${css.join(';')}">${inner}</span>`;
      return inner;
    };

    let cur = { bold: false, italic: false, underline: false, strike: false, fs: null, cf: null, highlight: null, align: null, uc: 1 };
    const stack = [];
    let pendingBytes = [];
    let p = { align: null, runs: [], plain: '' };
    const paras = [];

    const styleOf = () => ({
      bold: cur.bold, italic: cur.italic, underline: cur.underline, strike: cur.strike,
      fs: cur.fs || 0, color: (cur.cf || 0) > 0 ? (colors[cur.cf] || '') : '',
      bg: (cur.highlight || 0) > 0 ? (colors[cur.highlight] || '') : '',
    });
    const sigOf = (st) => `${st.bold ? 1 : 0}${st.italic ? 1 : 0}${st.underline ? 1 : 0}${st.strike ? 1 : 0}|${st.fs}|${st.color}|${st.bg}`;
    const pushText = (str) => {
      if (!str) return;
      const st = styleOf();
      const sig = sigOf(st);
      const last = p.runs[p.runs.length - 1];
      if (last && last.sig === sig) last.text += str;
      else p.runs.push({ text: str, st, sig });
      p.plain += str;
    };
    const flushBytes = () => {
      if (!pendingBytes.length) return;
      const bytes = pendingBytes; pendingBytes = [];
      pushText(rtfDecodeBytes(bytes, csLabel));
    };
    const endPara = () => {
      paras.push(p);
      p = { align: cur.align, runs: [], plain: '' };
    };

    const n = src.length;
    let i = 0;
    while (i < n) {
      const ch = src[i];
      if (ch === '{') {
        flushBytes();
        let j = i + 1;
        while (j < n && (src[j] === '\n' || src[j] === '\r' || src[j] === ' ' || src[j] === '\t')) j++;
        let isSkip = false;
        if (src[j] === '\\') {
          if (src[j + 1] === '*') isSkip = true;
          else {
            const wm = /^\\([a-zA-Z]+)/.exec(src.slice(j, j + 40));
            if (wm && RTF_SKIP_DESTS.has(wm[1])) isSkip = true;
          }
        }
        if (isSkip) { i = skipGroupAt(i + 1); continue; }
        stack.push(Object.assign({}, cur));
        i++;
        continue;
      }
      if (ch === '}') {
        flushBytes();
        if (stack.length) cur = stack.pop();
        i++;
        continue;
      }
      if (ch === '\r' || ch === '\n') { i++; continue; }
      if (ch !== '\\') {
        flushBytes();
        pushText(ch);
        i++;
        continue;
      }
      // backslash
      const nx = src[i + 1];
      if (nx === "'") {
        const hex = src.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) pendingBytes.push(parseInt(hex, 16));
        i += 4;
        continue;
      }
      flushBytes();
      if (nx === '*' || nx === undefined) { i += 2; continue; }
      if (!/[a-zA-Z]/.test(nx)) {
        // control symbols: \\ \{ \} \~ \- \_ plus \<newline> = \par
        if (nx === '\\' || nx === '{' || nx === '}') { pushText(nx); i += 2; continue; }
        if (nx === '~') { pushText('\u00a0'); i += 2; continue; }
        if (nx === '-') { i += 2; continue; }
        if (nx === '_') { pushText('\u2011'); i += 2; continue; }
        if (nx === '\n' || nx === '\r') { if (nx === '\r' && src[i + 2] === '\n') i++; endPara(); i += 2; continue; }
        i += 2; continue;
      }
      // control word
      let j = i + 1;
      while (j < n && /[a-zA-Z]/.test(src[j])) j++;
      const word = src.slice(i + 1, j);
      let param = null;
      let k = j;
      if (src[k] === '-') k++;
      let digStart = k;
      while (k < n && /[0-9]/.test(src[k])) k++;
      if (k > digStart) {
        const rawNum = src.slice((src[j] === '-' ? j : digStart), k);
        param = parseInt(rawNum, 10);
        if (isNaN(param)) param = null;
      }
      i = k;
      if (src[i] === ' ') i++;   // one delimiter space
      const pv = param;
      switch (word) {
        case 'bin':
          if (pv && pv > 0) i = Math.min(n, i + pv);
          break;
        case 'par': endPara(); break;
        case 'line': pushText('\n'); break;
        case 'tab': pushText('\t'); break;
        case 'cell': pushText('\t'); break;
        case 'row': pushText('\n'); break;
        case 'pard': cur.align = null; p.align = null; break;
        case 'plain': cur.bold = cur.italic = cur.underline = cur.strike = false; cur.fs = null; cur.cf = null; cur.highlight = null; break;
        case 'b': cur.bold = pv !== 0; break;
        case 'i': cur.italic = pv !== 0; break;
        case 'ul': cur.underline = pv !== 0; break;
        case 'strike': cur.strike = pv !== 0; break;
        case 'ulnone': cur.underline = false; break;
        case 'fs':
          if (pv != null && pv > 0) { const pt = pv / 2; cur.fs = (pt >= 1 && pt <= 400) ? Math.round(pt * 100) / 100 : null; }
          else if (pv === 0) cur.fs = null;
          break;
        case 'cf': cur.cf = (pv != null && pv > 0) ? pv : null; break;
        case 'highlight': cur.highlight = (pv != null && pv > 0) ? pv : null; break;
        case 'ql': cur.align = 'left'; p.align = 'left'; break;
        case 'qc': cur.align = 'center'; p.align = 'center'; break;
        case 'qr': cur.align = 'right'; p.align = 'right'; break;
        case 'qj': cur.align = 'justify'; p.align = 'justify'; break;
        case 'uc': cur.uc = (pv != null && pv >= 0) ? pv : 1; break;
        case 'u': {
          if (pv != null) {
            let code = pv;
            if (code < 0) code += 65536;
            if (code >= 0 && code <= 65535) pushText(String.fromCharCode(code));
            let skip = Math.max(0, cur.uc == null ? 1 : cur.uc);
            while (skip > 0 && i < n) {
              if (src[i] === '\\') {
                if (src[i + 1] === "'") i += 4;
                else i += 2;
              } else i += 1;
              skip--;
            }
          }
          break;
        }
        default: break;
      }
    }
    flushBytes();
    if (p.plain.length || p.runs.length) paras.push(p);
    while (paras.length && !paras[paras.length - 1].plain.length && !paras[paras.length - 1].runs.length) paras.pop();
    if (!paras.length) return empty;
    const html = paras.map((pp) => {
      const inner = pp.runs.map((r) => wrapRun(r.text, r.st)).join('');
      const alignCss = pp.align ? `text-align:${pp.align};` : '';
      return `<p style="margin:0 0 6px 0;${alignCss}">${inner || '<br>'}</p>`;
    }).join('');
    const plain = paras.map((pp) => pp.plain).join('\n');
    return {
      html, plain, paraCount: paras.length,
      colorCount: Math.max(0, colors.length - 1), chars: plain.length,
    };
  } catch (_) {
    return empty;
  }
}
function rtfParsedOf(parts) {
  if (!parts || !parts.rtf) return null;
  if (parts._rtfParsed !== undefined) return parts._rtfParsed;
  let parsed = null;
  try { parsed = parseRtfToHtml(parts.rtf); } catch (_) { parsed = null; }
  parts._rtfParsed = (parsed && parsed.plain && parsed.plain.trim()) ? parsed : null;
  return parts._rtfParsed;
}
// --- Finder / file-URL .pptx fallback -------------------------------------------------
// Browsers sometimes expose a copied .pptx only as a file URL (text/uri-list / public.file-url /
// text/x-moz-url) without a File/Blob body. Decode safely, accept only file: .pptx targets
// (query/hash ignored), and keep real Files / html / longcarve payloads / images higher priority.
function lcSafeDecodeUri(s) {
  const raw = String(s == null ? '' : s);
  try { return decodeURIComponent(raw); } catch (_) { return raw; }
}
function lcPptxUriParts(uri) {
  const raw = String(uri || '').trim();
  if (!/^file:/i.test(raw)) return null;
  let pathPart = '';
  try {
    if (/^file:\/\//i.test(raw)) {
      const noFrag = raw.replace(/[?#].*$/, '');
      const u = new URL(noFrag);
      pathPart = u.pathname || '';
      if (!pathPart) pathPart = noFrag.replace(/^file:\/\//i, '');
    } else {
      pathPart = raw.replace(/^file:/i, '').replace(/[?#].*$/, '');
    }
  } catch (_) {
    pathPart = raw.replace(/^file:/i, '').replace(/[?#].*$/, '').replace(/^\/\//, '');
  }
  const decoded = lcSafeDecodeUri(pathPart).replace(/\\/g, '/');
  if (!/\.pptx$/i.test(decoded)) return null;
  const base = decoded.slice(decoded.lastIndexOf('/') + 1);
  return { uri: raw, name: base || '演示文稿.pptx' };
}
function lcPptxUriFromFlavor(text, mode) {
  const raw = String(text || '');
  if (!raw) return null;
  const lines = mode === 'moz' ? [raw.split(/\r?\n/)[0]] : raw.split(/\r?\n/);
  for (const line of lines) {
    const s = String(line || '').trim();
    if (!s) continue;
    if (mode !== 'moz' && s.charAt(0) === '#') continue;
    const hit = lcPptxUriParts(s);
    if (hit) return hit;
  }
  return null;
}
function lcPptxUriFromFlavors(uriList, publicFileUrl, mozUrl) {
  return lcPptxUriFromFlavor(uriList, 'uri-list')
    || lcPptxUriFromFlavor(publicFileUrl, 'single')
    || lcPptxUriFromFlavor(mozUrl, 'moz');
}
function lcIsPptxFile(f) {
  if (!f) return false;
  const name = String(f.name || '');
  const type = String(f.type || '');
  if (/\.pptx$/i.test(name)) return true;
  return /presentation|powerpoint|\.pptx?$/i.test((type || '') + ' ' + name);
}
function lcPickPptxFile(items, files) {
  for (const it of Array.from(items || [])) {
    if (!it || it.kind !== 'file' || typeof it.getAsFile !== 'function') continue;
    let f = null;
    try { f = it.getAsFile(); } catch (_) {}
    if (lcIsPptxFile(f)) return f;
  }
  for (const f of Array.from(files || [])) {
    if (lcIsPptxFile(f)) return f;
  }
  return null;
}
function lcClipDtGet(dt, type) {
  try { return dt.getData(type) || ''; } catch (_) { return ''; }
}
function lcPptxUriToastText(name) {
  return name
    ? `检测到「${name}」的 PPTX 文件链接，但浏览器没拿到文件本体，无法直接读取本地路径；请从 Finder 重新复制 PPTX 文件本身，再在编辑器直接按 ⌘V 粘贴。`
    : `检测到 PPTX 文件链接，但浏览器没拿到文件本体，无法直接读取本地路径；请从 Finder 重新复制 PPTX 文件本身，再在编辑器直接按 ⌘V 粘贴。`;
}
function readClipboardPartsSync(dt) {
  const html = lcClipDtGet(dt, 'text/html');
  const plain = lcClipDtGet(dt, 'text/plain');
  let rtf = '';
  try { rtf = dt.getData('text/rtf') || ''; } catch (_) {}
  let mimePayload = null, mimeSlide = null;
  try {
    const mo = dt.getData(LC_CLIP_MIME_OBJECTS);
    if (mo) { const j = JSON.parse(mo); if (j && Array.isArray(j.items)) mimePayload = j; }
  } catch (_) {}
  try {
    const ms = dt.getData(LC_CLIP_MIME_SLIDE);
    if (ms) { const j = JSON.parse(ms); if (j && j.kind === 'slide') mimeSlide = j; }
  } catch (_) {}
  let imgBlob = null;
  const items = Array.from(dt.items || []);
  const imgItem = items.find((it) => it.kind === 'file' && it.type && it.type.startsWith('image/'));
  if (imgItem) imgBlob = imgItem.getAsFile();
  if (!imgBlob) {
    const f = Array.from(dt.files || []).find((x) => x.type && x.type.startsWith('image/'));
    if (f) imgBlob = f;
  }
  let types = [];
  try { types = Array.from(dt.types || []); } catch (_) {}
  const pptxFile = lcPickPptxFile(items, dt.files);
  const pptxUri = lcPptxUriFromFlavors(
    lcClipDtGet(dt, 'text/uri-list'),
    lcClipDtGet(dt, 'public.file-url'),
    lcClipDtGet(dt, 'text/x-moz-url')
  );
  return { html, plain, rtf, imgBlob, types, payload: mimePayload || undefined, slidePayload: mimeSlide || undefined, pptxFile, pptxUri: pptxUri || undefined };
}
// Menu / toolbar paste: reads real system clipboard asynchronously (user gesture on menu click).
async function pasteClipboard() {
  if (!editing) return false;
  if (lcPasteChooserOpen()) { lcNotifyPasteChooserBusy(); return false; }
  if (navigator.clipboard && navigator.clipboard.read) {
    try {
      const citems = await navigator.clipboard.read();
      let html = '', plain = '', rtf = '', imgBlob = null, payloadObj, slidePayloadObj, pptxFile = null, typesAll = [];
      const uriTexts = { 'text/uri-list': '', 'public.file-url': '', 'text/x-moz-url': '' };
      for (const ci of citems) {
        const types = Array.from(ci.types || []);
        typesAll = typesAll.concat(types);
        const hasType = (t) => types.some((x) => String(x || '').toLowerCase() === t);
        if (hasType('text/html') && !html) html = await (await ci.getType('text/html')).text();
        if (hasType('text/plain') && !plain) plain = await (await ci.getType('text/plain')).text();
        if (hasType('text/rtf') && !rtf) { try { rtf = await (await ci.getType('text/rtf')).text(); } catch (_) {} }
        if (hasType(LC_CLIP_MIME_OBJECTS) && !payloadObj) { try { payloadObj = JSON.parse(await (await ci.getType(LC_CLIP_MIME_OBJECTS)).text()); } catch (_) {} }
        if (hasType(LC_CLIP_MIME_SLIDE) && !slidePayloadObj) { try { slidePayloadObj = JSON.parse(await (await ci.getType(LC_CLIP_MIME_SLIDE)).text()); } catch (_) {} }
        for (const ut of Object.keys(uriTexts)) {
          if (!uriTexts[ut] && hasType(ut)) {
            try {
              const b = await ci.getType(ut);
              if (b && typeof b.text === 'function') uriTexts[ut] = await b.text();
            } catch (_) {}
          }
        }
        const pptxT = types.find((t) => /presentationml|powerpoint|pptx/i.test(t) && !/^image\//i.test(t) && t !== 'text/html' && t !== 'text/plain');
        if (pptxT && !pptxFile) {
          try {
            const blob = await ci.getType(pptxT);
            if (blob && blob.size > 100) pptxFile = new File([blob], '剪贴板演示文稿.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
          } catch (_) {}
        }
        const pngT = types.find((t) => t.startsWith('image/'));
        if (pngT && !imgBlob) imgBlob = await ci.getType(pngT);
      }
      const pptxUri = lcPptxUriFromFlavors(uriTexts['text/uri-list'], uriTexts['public.file-url'], uriTexts['text/x-moz-url']);
      if (html || (plain && plain.trim()) || (rtf && rtf.trim()) || imgBlob || payloadObj || slidePayloadObj || pptxFile || pptxUri) {
        const n = await doPasteParts({ html, plain, rtf, imgBlob, payload: payloadObj, slidePayload: slidePayloadObj, pptxFile, pptxUri: pptxUri || undefined, types: typesAll });
        // doPasteParts returns 0 both for "nothing usable" and when it opened the
        // paste chooser / showed the file-URI diagnostic (no generic empty toast on top).
        const chooserPending = !!(document.getElementById('lc-paste-chooser') || pendingPasteChooser);
        const uriDiagnosed = !!(lastClipPaste && lastClipPaste.kind === 'pptx-uri');
        if (!n && !chooserPending && !uriDiagnosed && window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('剪贴板里没有可粘贴的内容');
        return n > 0 || chooserPending;
      }
    } catch (_) {
      // Async read blocked (permission): use in-memory model if present, else hint ⌘V.
    }
  }
  if (clipboardModel) {
    const n = await doPasteParts({ payload: clipboardModel, html: '', plain: '' });
    return n > 0;
  }
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('请直接按 ⌘V 粘贴系统剪贴板内容');
  return false;
}
// ===== CLIP_V2: modern clipboard subsystem — whole-slide copy/paste + paste chooser =====
// Layers on CLIP_BRIDGE_V1 (objects) with slide-level flavors:
//   outbound: text/html (office-compatible 960x540pt absolute layout + <!--lcdeck-slide:...--> marker)
//             + text/plain + custom MIME application/x-lcdeck-slide+json (+ optional image/png rasterizer)
//   inbound : lc-slide marker/MIME -> new page (exact model); external PowerPoint/WPS slide HTML
//             -> classified -> chooser popover -> new editable page OR current-page objects;
//             16:9 image-only -> chooser -> new image page OR image block.
const LC_CLIP_MIME_OBJECTS = 'application/x-lcdeck-clip+json';
const LC_CLIP_MIME_SLIDE = 'application/x-lcdeck-slide+json';
let clipboardSlidePayload = null;
let lastClipCopy = null;
let lastClipPaste = null;
let pendingPasteChooser = null;
let lastPptxParsed = null;

function parseLcSlideMarker(html) {
  if (!html || html.indexOf('lcdeck-slide:') < 0) return null;
  const m = /<!--\s*lcdeck-slide:([A-Za-z0-9+/=]+)\s*-->/.exec(html);
  if (!m) return null;
  try {
    const p = JSON.parse(b64DecodeUtf8(m[1]));
    return (p && p.__lcDeckClipboard === 2 && p.kind === 'slide' && typeof p.html === 'string') ? p : null;
  } catch (_) { return null; }
}

function serializeSlideForClipboard(slide, sidOut) {
  const clone = slide.cloneNode(true);
  clone.querySelectorAll('.edit-overlay, [data-editor-chrome], aside.notes, .notes-handle, .notes-chip, .sel-marquee, .lc-authored-sel, .promote-btn').forEach((n) => n.remove());
  clone.querySelectorAll('[contenteditable]').forEach((n) => { n.removeAttribute('contenteditable'); n.classList.remove('editable-text'); });
  clone.querySelectorAll('[data-eid]').forEach((n) => n.removeAttribute('data-eid'));
  clone.querySelectorAll('[data-pid]').forEach((n) => n.removeAttribute('data-pid'));
  clone.querySelectorAll('.promoted-hidden').forEach((n) => n.remove());
  clone.querySelectorAll('.eb-selected').forEach((n) => n.classList.remove('eb-selected'));
  clone.classList.remove('active');
  ['transform', 'zoom', 'transformOrigin', 'position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'opacity', 'display', 'padding'].forEach((k) => { try { clone.style[k] = ''; } catch (_) {} });
  if (!clone.getAttribute('style')) clone.removeAttribute('style');
  clone.dataset.sid = sidOut || 'clip';
  return clone.outerHTML;
}

// ===== Cross-theme slide clipboard: computed-style portable snapshot =====
// A copied slide payload carries `theme` plus `portable` = {srcW:960, srcH:540, originX:0,
// originY:0, bg, shapes, notes}. The shapes use the same schema as pasteShapeListAsNewSlide
// (PPTX / external-slide normalization) and are derived from computed styles, so the target
// theme does not need the source theme's CSS. Same-theme / legacy payloads never read this.
const LC_PORTABLE_W = 960, LC_PORTABLE_H = 540;
function lcPortableNum(n, digits) {
  const v = Number(n);
  if (!isFinite(v)) return '0';
  let s = v.toFixed(digits == null ? 2 : digits);
  s = s.replace(/\.?0+$/, '');
  return s === '' || s === '-0' ? '0' : s;
}
function lcPortablePxToEm(px, fs) {
  const n = parseFloat(px);
  if (!isFinite(n) || Math.abs(n) < 0.001) return '0';
  if (!fs || !isFinite(fs)) return lcPortableNum(n, 2) + 'px';
  return lcPortableNum(n / fs, 3) + 'em';
}
function lcPortablePxTokensToUnit(v, k, unit) {
  const u = unit || 'px';
  const g = (n) => lcPortableNum(n * k, u === 'em' ? 3 : 2) + u;
  return String(v == null ? '' : v).replace(/(^|[^0-9A-Za-z_.])([+-]?(?:\d+\.?\d*|\.\d+))px\b/g, (m, pre, n) => pre + g(parseFloat(n)));
}
// Reuse the object-clipboard safe filter whitelist (url()/expression()/javascript()/unknown functions
// are rejected as a whole), then scale its px lengths into the portable unit (em or page px).
function lcPortableSafeFilterUnit(raw, k, unit) {
  const safe = lcClipSafeFilterCss(raw, 1);
  if (!safe) return '';
  return lcPortablePxTokensToUnit(safe, k, unit);
}
// Shape-root fx: lengths in 960×540 page units; colors/angles/scale untouched; transform intentionally
// excluded (portable placement already carries shape AABB/rot, so double-applying transform is unsafe).
function lcPortableRootFx(cs, pageScale) {
  if (!cs) return null;
  const fx = {};
  const op = parseFloat(cs.opacity);
  if (isFinite(op) && op < 0.999) fx.opacity = +lcPortableNum(op, 3);
  const ts = String(cs.textShadow || '').trim();
  if (ts && ts !== 'none') { const v = lcPortablePxTokensToUnit(ts, pageScale, 'px'); if (v) fx.textShadow = v; }
  const bs = String(cs.boxShadow || '').trim();
  if (bs && bs !== 'none') { const v = lcPortablePxTokensToUnit(bs, pageScale, 'px'); if (v) fx.boxShadow = v; }
  const fl = String(cs.filter || '').trim();
  if (fl && fl !== 'none') { const v = lcPortableSafeFilterUnit(fl, pageScale, 'px'); if (v) fx.filter = v; }
  return Object.keys(fx).length ? fx : null;
}
function lcPortableFxCss(fx, targetScale) {
  if (!fx || typeof fx !== 'object') return '';
  const out = [];
  const op = Number(fx.opacity);
  if (isFinite(op) && op >= 0 && op < 0.999) out.push('opacity:' + lcPortableNum(op, 3));
  const ts = String(fx.textShadow || '').trim();
  if (ts) { const v = lcPortablePxTokensToUnit(ts, targetScale, 'px'); if (v) out.push('text-shadow:' + v); }
  const bs = String(fx.boxShadow || '').trim();
  if (bs) { const v = lcPortablePxTokensToUnit(bs, targetScale, 'px'); if (v) out.push('box-shadow:' + v); }
  const fl = String(fx.filter || '').trim();
  if (fl) { const v = lcClipSafeFilterCss(fl, targetScale); if (v) out.push('filter:' + v); }
  return out.length ? out.join(';') + ';' : '';
}
// Document-descendant / pseudo / cell effects: px lengths become em relative to that element's
// computed font-size, so target-theme scale restoration is automatic; inherited text-shadow only
// emits when it differs from the parent computed style.
function lcPortableEffectDecls(cs, parentCs, fs, skip) {
  const out = [];
  if (!cs || skip) return out;
  const op = parseFloat(cs.opacity);
  if (isFinite(op) && op < 0.999) out.push('opacity:' + lcPortableNum(op, 3));
  const ts = String(cs.textShadow || '').trim();
  const pts = String((parentCs && parentCs.textShadow) || 'none').trim();
  if (ts && ts !== 'none' && ts !== pts) out.push('text-shadow:' + lcPortablePxTokensToUnit(ts, 1 / (fs || 16), 'em'));
  const bs = String(cs.boxShadow || '').trim();
  if (bs && bs !== 'none') out.push('box-shadow:' + lcPortablePxTokensToUnit(bs, 1 / (fs || 16), 'em'));
  const fl = String(cs.filter || '').trim();
  if (fl && fl !== 'none') {
    const sfm = lcPortableSafeFilterUnit(fl, 1 / (fs || 16), 'em');
    if (sfm) out.push('filter:' + sfm);
  }
  return out;
}
function lcPortablePseudoHtml(el, which, cs, ctx, allowRootTable) {
  const tag = el && el.tagName ? String(el.tagName).toUpperCase() : '';
  if (!tag || /^(SCRIPT|STYLE|META|LINK|NOSCRIPT|TEMPLATE|SVG|CANVAS|VIDEO|AUDIO|IFRAME|OBJECT|SELECT|TEXTAREA|INPUT|BUTTON|BR|IMG|THEAD|TBODY|TFOOT|TR)$/.test(tag)) return '';
  if (tag === 'TABLE' && !allowRootTable) return '';
  let pcs;
  try { pcs = getComputedStyle(el, which); } catch (_) { return ''; }
  if (!pcs) return '';
  const txt = lcClipPseudoContent(pcs, pcs.content);
  if (!txt) return '';
  const pctx = lcPortableCtxFor(el, cs, ctx && ctx.parentFs);
  const decls = lcPortableRelStyle({ tagName: 'DIV' }, pcs, pctx, 'span', false);
  const disp = pcs.display || '';
  if (disp && disp !== 'inline' && !decls.some((d) => d.startsWith('display:'))) decls.push('display:' + disp);
  const st = decls.filter(Boolean).join(';');
  return `<span${st ? ` style="${lcPortableAttr(st + ';')}"` : ''}>${escapeHtml(txt)}</span>`;
}
function lcPortableTransparentColor(c) {
  const s = String(c || '').trim();
  if (!s || s === 'transparent') return true;
  return /^rgba\(/i.test(s) && /,\s*0(?:\.0+)?\s*\)$/.test(s);
}
function lcPortableBgFromStyle(cs) {
  let col = '', img = '';
  try { col = cs.backgroundColor || ''; } catch (_) {}
  try { img = cs.backgroundImage || ''; } catch (_) {}
  const colOk = !lcPortableTransparentColor(col) && lcSafeInlineBackground(col) ? col : '';
  const imgOk = img && img !== 'none' && /(?:linear|radial)-gradient\(/i.test(img) && lcSafeInlineBackground(img) ? img : '';
  if (imgOk && colOk) return colOk + ' ' + imgOk;
  return imgOk || colOk || '';
}
// Computed geometry (clip-path / border-radius) → safe CSS geom object ({prst:'css', css}).
function lcPortableGeomCssSafe(css) {
  const s = String(css || '').trim();
  if (!s || /url\s*\(|["'\\]|[{}<>]|expression\s*\(|javascript:/i.test(s)) return '';
  const out = [];
  for (const raw of s.split(';')) {
    const d = raw.trim();
    if (!d) continue;
    const i = d.indexOf(':');
    if (i < 0) return '';
    const k = d.slice(0, i).trim().toLowerCase();
    let v = d.slice(i + 1).trim();
    if (k === 'border-radius') {
      if (!/^[0-9.%\s/]+$/.test(v)) return '';
      out.push('border-radius:' + v);
    } else if (k === 'clip-path') {
      if (!/^(?:polygon|inset|circle|ellipse)\([0-9a-z%.,\s\-+]+\)$/i.test(v)) return '';
      out.push('clip-path:' + v);
    } else return '';
  }
  return out.length ? out.join(';') + ';' : '';
}
function lcPortableBorderRadiusCss(cs, w, h) {
  const keys = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'];
  const conv = (raw, basis) => {
    const t = String(raw || '0').trim() || '0';
    if (t === '0' || t === '0px') return '0%';
    if (/%$/.test(t)) return t;
    if (/^-?[\d.]+px$/.test(t)) {
      const n = parseFloat(t);
      if (isFinite(n) && n > 0 && basis > 0) return lcPortableNum(Math.min(50, (n / basis) * 100), 3) + '%';
    }
    return '0%';
  };
  // Computed border-*-radius longhands are "horizontal vertical" when elliptical
  // (including percent/slash forms); use the second token for the vertical basis.
  const pairs = keys.map((k) => {
    const parts = String(cs[k] || '0').trim().split(/\s+/).filter(Boolean);
    const rx = parts[0] || '0', ry = parts[1] || rx;
    return [conv(rx, w), conv(ry, h)];
  });
  if (pairs.every((p) => p[0] === '0%' && p[1] === '0%')) return '';
  const xs = new Set(pairs.map((p) => p[0])), ys = new Set(pairs.map((p) => p[1]));
  if (xs.size === 1 && ys.size === 1) {
    const x = pairs[0][0], y = pairs[0][1];
    if (x === '50%' && y === '50%') return 'border-radius:50%;';
    return `border-radius:${x} / ${y};`;
  }
  return `border-radius:${pairs.map((p) => p[0]).join(' ')} / ${pairs.map((p) => p[1]).join(' ')};`;
}
function lcPortableRadiusEm(cs, fs) {
  const keys = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'];
  const conv = (raw) => {
    const t = String(raw || '0').trim().split(/\s+/)[0] || '0';
    if (t === '0' || t === '0px') return '0';
    if (/%$/.test(t)) return t;
    if (/^-?[\d.]+px$/.test(t)) return lcPortablePxToEm(parseFloat(t), fs);
    return '0';
  };
  const pairs = keys.map((k) => {
    const parts = String(cs[k] || '0').trim().split(/\s+/);
    return [conv(parts[0]), conv(parts[1] || parts[0])];
  });
  if (pairs.every((p) => p[0] === '0' && p[1] === '0')) return '';
  const xs = new Set(pairs.map((p) => p[0])), ys = new Set(pairs.map((p) => p[1]));
  if (xs.size === 1 && ys.size === 1) {
    if (pairs[0][0] === pairs[0][1]) return `border-radius:${pairs[0][0]};`;
    return `border-radius:${pairs[0][0]} / ${pairs[0][1]};`;
  }
  return `border-radius:${pairs.map((p) => p[0]).join(' ')} / ${pairs.map((p) => p[1]).join(' ')};`;
}
function lcPortableGeomFromEl(el, cs, w, h) {
  let css = '';
  try {
    const cp = cs.clipPath || '';
    if (cp && cp !== 'none' && /^(?:polygon|inset|circle|ellipse)\(/i.test(cp)) css += 'clip-path:' + cp + ';';
  } catch (_) {}
  css += lcPortableBorderRadiusCss(cs, w, h);
  const safe = lcPortableGeomCssSafe(css);
  return safe ? { prst: 'css', css: safe } : null;
}
// Screen px per local CSS px for an atom element. Prefer the element's own
// screenRect/offsetWidth ratio (handles element-level scale), falling back to
// the page/canvas scale for inline elements, rotated/sheared transforms, or bad boxes.
function lcPortableElementScale(el, r, fallbackScale) {
  const fb = (isFinite(fallbackScale) && fallbackScale > 0.05 && fallbackScale < 20) ? fallbackScale : 1;
  try {
    const ow = el && el.offsetWidth, oh = el && el.offsetHeight;
    if (!(ow > 0) || !(oh > 0) || !(r && r.w > 0.5 && r.h > 0.5)) return fb;
    const tf = getComputedStyle(el).transform || 'none';
    if (tf && tf !== 'none') {
      const m = /^matrix\(([^)]+)\)$/.exec(tf);
      if (!m) return fb;
      const v = m[1].split(',').map(parseFloat);
      if (v.length !== 6 || !v.every(isFinite)) return fb;
      if (Math.abs(v[1]) > 1e-4 || Math.abs(v[2]) > 1e-4) return fb; // rotated / sheared: AABB is not box scale
    }
    const sx = r.w / ow, sy = r.h / oh;
    if (isFinite(sx) && sx > 0.05 && sx < 20 && isFinite(sy) && sy > 0.05 && sy < 20) return (sx + sy) / 2;
  } catch (_) {}
  return fb;
}
function lcPortableCtxFor(el, cs, parentFs) {
  const fs = parseFloat(cs && cs.fontSize) || parentFs || 16;
  const lhRaw = parseFloat(cs && cs.lineHeight);
  const lh = (isFinite(lhRaw) && lhRaw > 0) ? lhRaw / fs : 1.28;
  return {
    parentFs: fs,
    parentColor: (cs && cs.color) || '',
    parentFontWeight: String((cs && cs.fontWeight) || '400'),
    parentFontStyle: (cs && cs.fontStyle) || 'normal',
    parentFontFamily: cssFontFamily((cs && cs.fontFamily) || ''),
    parentLineHeight: lh,
    parentWhiteSpace: (cs && cs.whiteSpace) || 'normal',
    parentTextDecoration: (cs && cs.textDecorationLine) || 'none',
    parentTextShadow: String((cs && cs.textShadow) || 'none'),
    parentEl: el || null,
    parentCs: cs || null,
  };
}
function lcPortableRelStyle(el, cs, ctx, outTag, skipEffects) {
  const fs = parseFloat(cs.fontSize) || ctx.parentFs || 16;
  const ff = cssFontFamily(cs.fontFamily || '');
  const fw = String(cs.fontWeight || '400');
  const fst = cs.fontStyle || 'normal';
  const col = cs.color || '';
  const lhRaw = parseFloat(cs.lineHeight);
  const lh = (isFinite(lhRaw) && lhRaw > 0) ? lhRaw / fs : 1.28;
  const ws = cs.whiteSpace || 'normal';
  const td = cs.textDecorationLine || 'none';
  const decls = [];
  const ratio = fs / (ctx.parentFs || fs);
  if (Math.abs(ratio - 1) > 0.015) decls.push('font-size:' + lcPortableNum(ratio, 3) + 'em');
  if (ff && ff !== ctx.parentFontFamily) decls.push('font-family:' + ff);
  if (fw !== ctx.parentFontWeight) decls.push('font-weight:' + fw);
  if (fst !== ctx.parentFontStyle) decls.push('font-style:' + fst);
  if (col && col !== ctx.parentColor) decls.push('color:' + col);
  if (Math.abs(lh - (ctx.parentLineHeight || 1.28)) > 0.04) decls.push('line-height:' + lcPortableNum(lh, 3));
  if (ws !== ctx.parentWhiteSpace && ws !== 'normal') decls.push('white-space:' + ws);
  if (td !== 'none' && td !== ctx.parentTextDecoration) decls.push('text-decoration:' + td);
  const bg = lcPortableBgFromStyle(cs);
  if (bg) decls.push('background:' + bg);
  const va = cs.verticalAlign || '';
  if (va && va !== 'baseline' && va !== 'normal') {
    if (/^-?[\d.]+px$/.test(va)) decls.push('vertical-align:' + lcPortablePxToEm(parseFloat(va), fs));
    else if (/^(?:top|middle|bottom|text-top|text-bottom|sub|super)$/.test(va)) decls.push('vertical-align:' + va);
  }
  const ls = parseFloat(cs.letterSpacing);
  if (isFinite(ls) && ls !== 0) decls.push('letter-spacing:' + lcPortableNum(ls / fs, 3) + 'em');
  const pad = ['Top', 'Right', 'Bottom', 'Left'].map((k) => parseFloat(cs['padding' + k]) || 0);
  const mar = ['Top', 'Right', 'Bottom', 'Left'].map((k) => parseFloat(cs['margin' + k]) || 0);
  const rad = lcPortableRadiusEm(cs, fs);
  const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((S) => {
    const w = parseFloat(cs['border' + S + 'Width']) || 0;
    const st = cs['border' + S + 'Style'] || 'none';
    const bc = cs['border' + S + 'Color'] || '';
    return w > 0 && st && st !== 'none' && st !== 'hidden' && !!bc;
  });
  const disp = cs.display || '';
  // Materialized pseudo-elements / styled inline spans (e.g. after a cross-theme re-copy) are real
  // SPAN nodes: keep their box model when they carry non-zero padding/margin/border/radius or an
  // inline-block/flex/grid display, without changing ordinary inline spans (no declarations).
  const spanBox = el.tagName === 'SPAN' && (pad.some((v) => v > 0) || mar.some((v) => Math.abs(v) > 0.01)
    || hasBorder || !!rad || /^(?:inline-block|inline-flex|inline-grid)$/.test(disp));
  const isBox = !!bg || spanBox || /^(?:DIV|P|UL|OL|LI|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|FIGCAPTION|PRE|TD|TH)$/.test(el.tagName);
  if (isBox) {
    if (pad.some((v) => v > 0)) decls.push('padding:' + pad.map((v) => lcPortablePxToEm(v, fs)).join(' '));
    if (mar.some((v) => Math.abs(v) > 0.01)) decls.push('margin:' + mar.map((v) => lcPortablePxToEm(v, fs)).join(' '));
    if (rad) decls.push(rad);
    ['Top', 'Right', 'Bottom', 'Left'].forEach((S, i) => {
      const w = parseFloat(cs['border' + S + 'Width']) || 0;
      const st = cs['border' + S + 'Style'] || 'none';
      const bc = cs['border' + S + 'Color'] || '';
      if (w > 0 && st && st !== 'none' && st !== 'hidden' && bc) decls.push('border-' + ['top', 'right', 'bottom', 'left'][i] + ':' + lcPortablePxToEm(w, fs) + ' ' + st + ' ' + bc);
    });
  }
  if (outTag === 'span' && (disp === 'inline-block' || disp === 'inline-flex' || disp === 'inline-grid')) decls.push('display:' + disp);
  if (outTag === 'div' && (disp === 'flex' || disp === 'grid')) {
    decls.push('display:' + disp);
    const g = cs.gap || '';
    if (g && g !== 'normal') {
      const gs = String(g).trim().split(/\s+/).map((t) => /^-?[\d.]+px$/.test(t) ? lcPortablePxToEm(parseFloat(t), fs) : t);
      decls.push('gap:' + gs.join(' '));
    }
    if (cs.justifyContent && cs.justifyContent !== 'normal') decls.push('justify-content:' + cs.justifyContent);
    if (cs.alignItems && cs.alignItems !== 'normal') decls.push('align-items:' + cs.alignItems);
  }
  if (el.tagName === 'UL' || el.tagName === 'OL' || el.tagName === 'LI') {
    if (cs.listStyleType) decls.push('list-style-type:' + cs.listStyleType);
  }
  decls.push(...lcPortableEffectDecls(cs, ctx && ctx.parentCs, fs, skipEffects));
  return decls;
}
function lcPortableAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function lcPortableRawSvgSrc(svgEl) {
  try {
    const clone = svgEl.cloneNode(true);
    clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
    clone.querySelectorAll('[data-editor-chrome]').forEach((n) => n.remove());
    const xml = new XMLSerializer().serializeToString(clone);
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  } catch (_) { return ''; }
}
function lcPortableSerializeElement(el, ctx) {
  if (!el || el.nodeType !== 1) return '';
  const tag = el.tagName;
  if (tag === 'BR') return '<br>';
  if (/^(SCRIPT|STYLE|LINK|META|HR|NOSCRIPT)$/.test(tag)) return '';
  if (el.closest && el.closest('.eb-handle, .eb-btn, .eb-rs')) return '';
  if (el.hasAttribute && el.hasAttribute('data-editor-chrome')) return '';
  let cs;
  try { cs = getComputedStyle(el); } catch (_) { return ''; }
  if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return '';
  if (tag === 'IMG') {
    const src = el.currentSrc || el.src || el.getAttribute('src') || '';
    if (!src) return '';
    return `<img src="${lcPortableAttr(src)}" style="max-width:100%;height:auto;vertical-align:middle;" alt="">`;
  }
  if (tag === 'CANVAS') {
    let src = '';
    try { src = el.toDataURL('image/png'); } catch (_) {}
    return src ? `<img src="${lcPortableAttr(src)}" style="max-width:100%;height:auto;vertical-align:middle;" alt="">` : '';
  }
  if (tag === 'SVG') {
    try {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
      clone.querySelectorAll('[data-editor-chrome]').forEach((n) => n.remove());
      return clone.outerHTML;
    } catch (_) { return ''; }
  }
  if (el.closest && el.closest('.katex, .katex-display, mjx-container')) {
    try {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
      clone.querySelectorAll('[data-editor-chrome]').forEach((n) => n.remove());
      return clone.outerHTML;
    } catch (_) { return ''; }
  }
  let outTag = 'span';
  if (/^(?:UL|OL|LI|TABLE|THEAD|TBODY|TFOOT|TR|TH|TD|SUB|SUP)$/.test(tag)) outTag = tag.toLowerCase();
  else if (/^(?:DIV|P|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|FIGCAPTION|PRE|SECTION|ARTICLE|HEADER|FOOTER|FIGURE|DL|DT|DD)$/.test(tag)) outTag = 'div';
  const decls = lcPortableRelStyle(el, cs, ctx, outTag, !!(ctx && ctx.rootEl === el));
  if (tag === 'TABLE' && !decls.some((d) => d.startsWith('font-size:'))) decls.push('font-size:1em');
  if (tag === 'PRE') decls.push('white-space:pre-wrap');
  const childCtx = lcPortableCtxFor(el, cs, ctx.parentFs);
  const inner = lcPortableSerializeChildren(el, childCtx);
  if (!inner && tag !== 'TD' && tag !== 'TH') return '';
  let attrs = '';
  if (tag === 'TD' || tag === 'TH') {
    const csn = parseInt(el.getAttribute('colspan') || '', 10);
    const rsn = parseInt(el.getAttribute('rowspan') || '', 10);
    if (csn > 1) attrs += ` colspan="${csn}"`;
    if (rsn > 1) attrs += ` rowspan="${rsn}"`;
  }
  const st = decls.join(';');
  return `<${outTag}${attrs}${st ? ` style="${lcPortableAttr(st + ';')}"` : ''}>${inner}</${outTag}>`;
}
function lcPortableSerializeChildren(parent, ctx) {
  let out = '';
  const emitParentPseudo = !!(parent && parent.nodeType === 1 && ctx && ctx.parentEl === parent
    && !/^(?:TABLE|THEAD|TBODY|TFOOT|TR)$/.test(parent.tagName));
  const parentCs = ctx && ctx.parentCs ? ctx.parentCs : null;
  if (emitParentPseudo) out += lcPortablePseudoHtml(parent, '::before', parentCs, ctx);
  const nodes = Array.from(parent.childNodes || []);
  nodes.forEach((node) => {
    if (node.nodeType === 3) {
      const text = node.textContent || '';
      if (!text) return;
      out += escapeHtml(text).replace(/\u00a0/g, '&nbsp;');
    } else if (node.nodeType === 1) {
      out += lcPortableSerializeElement(node, ctx);
    }
  });
  if (emitParentPseudo) out += lcPortablePseudoHtml(parent, '::after', parentCs, ctx);
  return out;
}
function lcPortableTableHtml(tbl, rootFs) {
  let tcs, tableFs;
  try { tcs = getComputedStyle(tbl); } catch (_) { return ''; }
  tableFs = parseFloat(tcs.fontSize) || rootFs || 20;
  const lhRaw = parseFloat(tcs.lineHeight);
  const lh = (isFinite(lhRaw) && lhRaw > 0) ? lhRaw / tableFs : 1.3;
  const rowEls = Array.from(tbl.rows || tbl.querySelectorAll('tr'));
  let colgroup = '';
  try {
    const first = rowEls[0];
    const cells0 = first ? Array.from(first.children).filter((c) => /^(TD|TH)$/i.test(c.tagName)) : [];
    const tw = tbl.offsetWidth || tbl.getBoundingClientRect().width;
    if (cells0.length && tw > 10 && cells0.every((c) => !+c.getAttribute('colspan') && !+c.getAttribute('rowspan'))) {
      const widths = cells0.map((c) => {
        const r = c.getBoundingClientRect();
        return Math.max(1, (r.width / tw) * 100);
      });
      const sum = widths.reduce((a, b) => a + b, 0);
      if (sum > 0) colgroup = '<colgroup>' + widths.map((v) => `<col style="width:${lcPortableNum((v / sum) * 100, 3)}%">`).join('') + '</colgroup>';
    }
  } catch (_) {}
  const rows = [];
  rowEls.forEach((tr) => {
    const cells = [];
    Array.from(tr.children).forEach((cell) => {
      if (!/^(TD|TH)$/i.test(cell.tagName)) return;
      const ccs = getComputedStyle(cell);
      const cfs = parseFloat(ccs.fontSize) || tableFs;
      const decls = [];
      const ratio = cfs / tableFs;
      if (Math.abs(ratio - 1) > 0.015) decls.push('font-size:' + lcPortableNum(ratio, 3) + 'em');
      if (ccs.fontWeight) decls.push('font-weight:' + ccs.fontWeight);
      if (ccs.fontStyle && ccs.fontStyle !== 'normal') decls.push('font-style:' + ccs.fontStyle);
      if (ccs.color) decls.push('color:' + ccs.color);
      const bg = lcPortableBgFromStyle(ccs);
      if (bg) decls.push('background:' + bg);
      if (ccs.textAlign) decls.push('text-align:' + ccs.textAlign);
      if (ccs.verticalAlign) decls.push('vertical-align:' + ccs.verticalAlign);
      const pad = ['Top', 'Right', 'Bottom', 'Left'].map((k) => parseFloat(ccs['padding' + k]) || 0);
      if (pad.some((v) => v > 0)) decls.push('padding:' + pad.map((v) => lcPortablePxToEm(v, cfs)).join(' '));
      ['Top', 'Right', 'Bottom', 'Left'].forEach((S, i) => {
        const w = parseFloat(ccs['border' + S + 'Width']) || 0;
        const st = ccs['border' + S + 'Style'] || 'none';
        const bc = ccs['border' + S + 'Color'] || '';
        if (w > 0 && st && st !== 'none' && st !== 'hidden' && bc) decls.push('border-' + ['top', 'right', 'bottom', 'left'][i] + ':' + lcPortablePxToEm(w, cfs) + ' ' + st + ' ' + bc);
      });
      decls.push(...lcPortableEffectDecls(ccs, tcs, cfs, false));
      const inner = lcPortableSerializeChildren(cell, lcPortableCtxFor(cell, ccs, cfs)) || '<br>';
      let attrs = '';
      const csn = parseInt(cell.getAttribute('colspan') || '', 10);
      const rsn = parseInt(cell.getAttribute('rowspan') || '', 10);
      if (csn > 1) attrs += ` colspan="${csn}"`;
      if (rsn > 1) attrs += ` rowspan="${rsn}"`;
      const tag = cell.tagName === 'TH' ? 'th' : 'td';
      const st2 = decls.join(';');
      cells.push(`<${tag}${attrs}${st2 ? ` style="${lcPortableAttr(st2 + ';')}"` : ''}>${inner}</${tag}>`);
    });
    if (cells.length) rows.push('<tr>' + cells.join('') + '</tr>');
  });
  if (!rows.length) return '';
  const tableHtml = `<table style="border-collapse:collapse;width:100%;table-layout:fixed;font-size:1em;line-height:${lcPortableNum(lh, 3)};">${colgroup}${rows.join('')}</table>`;
  const tctx = lcPortableCtxFor(tbl, tcs, tableFs);
  return lcPortablePseudoHtml(tbl, '::before', tcs, tctx, true) + tableHtml + lcPortablePseudoHtml(tbl, '::after', tcs, tctx, true);
}
function lcPortableAtomHtml(el, cs, fsPx) {
  const ctx = lcPortableCtxFor(el, cs, fsPx);
  ctx.rootEl = el;
  if (el.tagName === 'UL' || el.tagName === 'OL' || el.tagName === 'PRE') return lcPortableSerializeElement(el, ctx);
  return lcPortableSerializeChildren(el, ctx);
}
function lcPortableHidden(el) {
  if (!el || !el.closest) return true;
  if (el.closest('.edit-overlay, aside.notes, [data-editor-chrome], .promoted-hidden, .notes-handle, script, style, .eb-handle, .eb-btn, .eb-rs, .notes-chip')) return true;
  try {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return true;
  } catch (_) { return true; }
  return false;
}
function lcPortableIsAtom(el, cs) {
  if (!el || el.nodeType !== 1) return false;
  const tag = el.tagName;
  if (/^(?:SCRIPT|STYLE|LINK|META|BR|HR|NOSCRIPT)$/.test(tag)) return false;
  if (/^(?:IMG|TABLE|SVG|CANVAS|UL|OL|PRE)$/.test(tag)) return true;
  if (el.classList && (el.classList.contains('thu-fill') || el.classList.contains('thu-t') || el.classList.contains('thu-chartbox'))) return true;
  if (/^(?:P|LI|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|FIGCAPTION)$/.test(tag)) return true;
  const txt = (el.innerText || el.textContent || '').trim();
  const blockChild = Array.from(el.children || []).some((c) => {
    const t = c.tagName;
    if (!/^(?:DIV|P|UL|OL|LI|H1|H2|H3|H4|H5|H6|TABLE|TR|TD|TH|SECTION|ARTICLE|HEADER|FOOTER|FIGURE|FIGCAPTION|BLOCKQUOTE|PRE|IMG|SVG|CANVAS)$/.test(t)) return false;
    try { const ccs = getComputedStyle(c); return ccs.display !== 'none' && ccs.visibility !== 'hidden'; } catch (_) { return false; }
  });
  if (!txt) {
    // Leaf color blocks / clipped fills (e.g. .thu-fill, imported shape layers) carry background
    // or clip/radius even without text; keep them as fill atoms unless they wrap block children.
    if (blockChild) return false;
    const hasVisual = !!lcPortableBgFromStyle(cs)
      || (cs.clipPath && cs.clipPath !== 'none')
      || !!(parseFloat(cs.borderTopLeftRadius) > 0 || parseFloat(cs.borderTopRightRadius) > 0 || parseFloat(cs.borderBottomLeftRadius) > 0 || parseFloat(cs.borderBottomRightRadius) > 0);
    return hasVisual;
  }
  return !blockChild;
}
function buildPortableSlideSnapshot(slide) {
  if (!slide) return null;
  let cr = slideCanvasScreenRect(slide);
  if (!cr || cr.w < 20 || cr.h < 20) cr = screenRectOf(slide);
  if (!cr || cr.w < 20 || cr.h < 20) return null;
  const canvasEl = slide.querySelector('.stage-canvas') || slide.querySelector('.thu-stage') || slide;
  let bg = '';
  try { bg = lcPortableBgFromStyle(getComputedStyle(canvasEl)); } catch (_) {}
  if (!bg) { try { bg = lcPortableBgFromStyle(getComputedStyle(slide)); } catch (_) {} }
  const kx = LC_PORTABLE_W / cr.w, ky = LC_PORTABLE_H / cr.h;
  let canvasScale = 1;
  try {
    const cw = canvasEl && canvasEl.offsetWidth;
    const sw = slide && slide.offsetWidth;
    if (cw > 4) canvasScale = cr.w / cw;
    else if (sw > 4) canvasScale = cr.w / sw;
  } catch (_) {}
  if (!(isFinite(canvasScale) && canvasScale > 0.05 && canvasScale < 20)) canvasScale = 1;
  const normScreenRect = (r) => ({
    x: +( (r.x - cr.x) * kx ).toFixed(2),
    y: +( (r.y - cr.y) * ky ).toFixed(2),
    w: +( r.w * kx ).toFixed(2),
    h: +( r.h * ky ).toFixed(2),
  });
  const shapes = [];
  const atomEls = [];
  slide.querySelectorAll('*').forEach((el) => {
    if (el === slide || el === canvasEl) return;
    if (el.classList && (el.classList.contains('edit-overlay') || el.classList.contains('stage-frame') || el.classList.contains('stage-canvas') || el.classList.contains('thu-stage'))) return;
    if (lcPortableHidden(el)) return;
    if (atomEls.some((a) => a.el.contains(el))) return;
    let cs;
    try { cs = getComputedStyle(el); } catch (_) { return; }
    if (!lcPortableIsAtom(el, cs)) return;
    const r = screenRectOf(el);
    if (r.w < 1 || r.h < 1) return;
    if (r.x + r.w < cr.x - 2 || r.x > cr.x + cr.w + 2 || r.y + r.h < cr.y - 2 || r.y > cr.y + cr.h + 2) return;
    atomEls.push({ el, r, cs });
  });
  atomEls.forEach(({ el, r, cs }) => {
    const tag = el.tagName;
    const nr = normScreenRect(r);
    if (!(nr.w >= 1) || !(nr.h >= 1)) return;
    // Local CSS px box (border box) for geometry percentages/radius; screen rect
    // is only for normalized page coordinates. Scale recovers local box for inline atoms.
    const atomScale = lcPortableElementScale(el, r, canvasScale);
    const atomPageScale = atomScale * kx;
    const localW = (el.offsetWidth > 0.5) ? el.offsetWidth : (r.w / (atomScale || 1));
    const localH = (el.offsetHeight > 0.5) ? el.offsetHeight : (r.h / (atomScale || 1));
    if (tag === 'IMG') {
      const src = el.currentSrc || el.src || el.getAttribute('src') || '';
      if (!src) return;
      const geom = lcPortableGeomFromEl(el, cs, localW, localH);
      const sh = { kind: 'img', ...nr, src, fixedH: true };
      if (geom) sh.geom = geom;
      const fx = lcPortableRootFx(cs, atomPageScale);
      if (fx) sh.fx = fx;
      shapes.push(sh);
      return;
    }
    if (tag === 'SVG' || tag === 'CANVAS') {
      const src = tag === 'SVG' ? lcPortableRawSvgSrc(el) : (() => { try { return el.toDataURL('image/png'); } catch (_) { return ''; } })();
      if (!src) return;
      const sh = { kind: 'img', ...nr, src, fixedH: true };
      const fx = lcPortableRootFx(cs, atomPageScale);
      if (fx) sh.fx = fx;
      shapes.push(sh);
      return;
    }
    if (tag === 'TABLE') {
      const fsPx = parseFloat(cs.fontSize) || 20;
      const lhRaw = parseFloat(cs.lineHeight);
      const lh = (isFinite(lhRaw) && lhRaw > 0) ? lhRaw / fsPx : 1.3;
      const sh = {
        kind: 'table', ...nr, html: lcPortableTableHtml(el, fsPx),
        text: (el.innerText || el.textContent || '').trim(),
        fsPt: +(fsPx * atomScale * kx).toFixed(2), fontFamily: cssFontFamily(cs.fontFamily || ''),
        lineHeight: +lcPortableNum(lh, 3), fixedH: true,
      };
      const fx = lcPortableRootFx(cs, atomPageScale);
      if (fx) sh.fx = fx;
      shapes.push(sh);
      return;
    }
    const txt = (el.innerText || el.textContent || '').trim();
    const bgCss = lcPortableBgFromStyle(cs);
    // A container that only carries an SVG/canvas/image (e.g. .thu-chartbox) becomes an image block.
    if (!txt && !bgCss) {
      const svg = el.querySelector('svg');
      const cv = el.querySelector('canvas');
      const im = el.querySelector('img');
      let src = '';
      if (svg) src = lcPortableRawSvgSrc(svg);
      else if (cv) { try { src = cv.toDataURL('image/png'); } catch (_) {} }
      else if (im) src = im.currentSrc || im.src || im.getAttribute('src') || '';
      if (src) {
        const sh = { kind: 'img', ...nr, src, fixedH: true };
        const fx = lcPortableRootFx(cs, atomPageScale);
        if (fx) sh.fx = fx;
        shapes.push(sh);
      }
      return;
    }
    if (!txt && bgCss) {
      const geom = lcPortableGeomFromEl(el, cs, localW, localH);
      const sh = { kind: 'fill', ...nr, bg: bgCss, fixedH: true };
      if (geom) sh.geom = geom;
      const fx = lcPortableRootFx(cs, atomPageScale);
      if (fx) sh.fx = fx;
      shapes.push(sh);
      return;
    }
    if (!txt) {
      if (el.querySelector('svg,canvas,img')) {
        const svg = el.querySelector('svg'), cv = el.querySelector('canvas'), im = el.querySelector('img');
        let src = '';
        if (svg) src = lcPortableRawSvgSrc(svg);
        else if (cv) { try { src = cv.toDataURL('image/png'); } catch (_) {} }
        else if (im) src = im.currentSrc || im.src || im.getAttribute('src') || '';
        if (src) {
          const sh = { kind: 'img', ...nr, src, fixedH: true };
          const fx = lcPortableRootFx(cs, atomPageScale);
          if (fx) sh.fx = fx;
          shapes.push(sh);
        }
      }
      return;
    }
    const fsPx = parseFloat(cs.fontSize) || 20;
    const lhRaw = parseFloat(cs.lineHeight);
    const lh = (isFinite(lhRaw) && lhRaw > 0) ? lhRaw / fsPx : 1.28;
    const wt = parseInt(cs.fontWeight, 10);
    const align = /^(left|center|right|justify)$/.test(cs.textAlign || '') ? cs.textAlign : (cs.textAlign === 'start' ? 'left' : (cs.textAlign === 'end' ? 'right' : 'left'));
    const html = lcPortableAtomHtml(el, cs, fsPx);
    if (!html && !txt) return;
    const sh = {
      kind: 'text', ...nr, html: html || escapeHtml(txt), text: txt,
      fsPt: +(fsPx * atomScale * kx).toFixed(2), color: cs.color || '',
      bold: isFinite(wt) && wt >= 600, italic: cs.fontStyle === 'italic', align,
      fontFamily: cssFontFamily(cs.fontFamily || ''), lineHeight: +lcPortableNum(lh, 3), fixedH: true,
    };
    const ws = cs.whiteSpace || '';
    if (/^(?:pre|pre-wrap|pre-line|nowrap)$/.test(ws)) sh.whiteSpace = ws;
    const fx = lcPortableRootFx(cs, atomPageScale);
    if (fx) sh.fx = fx;
    if (bgCss) {
      sh.bg = bgCss;
      const geom = lcPortableGeomFromEl(el, cs, localW, localH);
      if (geom) sh.bgGeom = geom;
    } else {
      // A non-rect visual clip without bg is not meaningful; keep no bg.
    }
    shapes.push(sh);
  });
  // Free blocks from .edit-overlay (image / html / markdown), including bgGeom, imgFill, rot/flip, fixed h.
  const st = slideStoreBySid(sidOf(slide));
  const localW = slide.offsetWidth || (cr.w / (slideLocalScale(slide) || 1)) || cr.w;
  const localH = slide.offsetHeight || (cr.h / (slideLocalScale(slide) || 1)) || cr.h;
  const blocks = (st && st.blocks) || [];
  blocks.forEach((m) => {
    if (!m) return;
    const el = slide.querySelector(`.edit-block[data-bid="${CSS.escape(m.id)}"]`);
    const body = el ? el.querySelector(':scope > .eb-body') : null;
    const bw = +m.w || (el ? el.offsetWidth : 0);
    const bh = +m.h || (el ? el.offsetHeight : 0);
    if (!(bw >= 1) || !(bh >= 1)) return;
    const nr = {
      x: +(((m.x || 0) / localW) * LC_PORTABLE_W).toFixed(2),
      y: +(((m.y || 0) / localH) * LC_PORTABLE_H).toFixed(2),
      w: +((bw / localW) * LC_PORTABLE_W).toFixed(2),
      h: +((bh / localH) * LC_PORTABLE_H).toFixed(2),
    };
    const rot = lcBlockRot(m.rot);
    const tf = {};
    if (rot) tf.rot = rot;
    if (lcBlockFlipH(m)) tf.flipH = true;
    if (lcBlockFlipV(m)) tf.flipV = true;
    const blockScale = slideLocalScale(slide) || 1;
    const blockPageScale = blockScale * kx;
    const bImg = body ? body.querySelector('img') : null;
    const bTxt = body ? (body.innerText || body.textContent || '').trim() : '';
    if (m.type === 'image' || (bImg && !bTxt && !m.bgGeom && !m.imgFill)) {
      let src = m.type === 'image' ? (m.src || '') : (bImg ? (bImg.currentSrc || bImg.src || bImg.getAttribute('src') || '') : '');
      if (!/^(data:|https?:|blob:)/i.test(src)) return;
      const sh = { kind: 'img', ...nr, src, fixedH: true, ...tf };
      let imgCs = null;
      try {
        const wrap = body && body.firstElementChild;
        if (bImg && wrap && wrap !== bImg && wrap.contains && wrap.contains(bImg)) imgCs = getComputedStyle(wrap);
        else imgCs = bImg ? getComputedStyle(bImg) : (el ? getComputedStyle(el) : null);
      } catch (_) {}
      const fx = lcPortableRootFx(imgCs, blockPageScale);
      if (fx) sh.fx = fx;
      shapes.push(sh);
      return;
    }
    // A normalized fill atom (e.g. cross-theme pasteShapeList `kind:'fill'`) is stored as an
    // html block whose body holds a text-less background div. Keep it as a fill shape on
    // re-copy instead of dropping it to an empty text block (the serializer skips empty divs).
    if (!bTxt && !m.imgFill && !m.bgGeom && !m.bg && body) {
      let bFillEl = body.firstElementChild;
      if (bFillEl && bFillEl.querySelector('img,svg,canvas,table')) bFillEl = null;
      if (bFillEl) {
        let fcs = null;
        try { fcs = getComputedStyle(bFillEl); } catch (_) {}
        const fbg = fcs ? lcPortableBgFromStyle(fcs) : '';
        if (fbg) {
          const fgeom = lcPortableGeomFromEl(bFillEl, fcs, bw, bh);
          const sh = { kind: 'fill', ...nr, ...tf, bg: fbg, fixedH: true };
          if (fgeom) sh.geom = fgeom;
          const fx = lcPortableRootFx(fcs, blockPageScale);
          if (fx) sh.fx = fx;
          shapes.push(sh);
          return;
        }
      }
    }
    // Free-block content base: prefer the actual content element (single/first element
    // child) over `.eb-body`'s editor-default 25px/1.5 wrapper so payload fsPt/lineHeight
    // reflect the rendered text; serialize against that base so children stay relative em.
    const bcs = body ? getComputedStyle(body) : null;
    let baseEl = body, baseCs = bcs;
    if (body) {
      const directText = Array.from(body.childNodes || []).some((n) => n.nodeType === 3 && (n.textContent || '').trim());
      if (!directText) {
        const kids = Array.from(body.children || []);
        const cand = kids.find((k) => !/^(?:IMG|SVG|CANVAS)$/i.test(k.tagName)) || kids[0];
        if (cand) {
          try { const ccs = getComputedStyle(cand); if (ccs) { baseEl = cand; baseCs = ccs; } } catch (_) {}
        }
      }
    }
    const fsPx = baseCs ? (parseFloat(baseCs.fontSize) || 20) : 20;
    const lhRaw = baseCs ? parseFloat(baseCs.lineHeight) : NaN;
    const lh = (isFinite(lhRaw) && lhRaw > 0) ? lhRaw / fsPx : 1.3;
    const align = (m.align && /^(left|center|right|justify)$/.test(m.align)) ? m.align :
      (baseCs && /^(left|center|right|justify)$/.test(baseCs.textAlign || '') ? baseCs.textAlign : 'left');
    let html = '';
    if (body) {
      const rootCtx = lcPortableCtxFor(baseEl, baseCs, fsPx);
      rootCtx.rootEl = baseEl;
      html = lcPortableSerializeChildren(body, rootCtx);
    }
    if (!html) {
      const raw = m.type === 'markdown' ? renderMarkdown(m.content || '') : (m.content || '');
      html = raw ? cleanInlineCssHtml(raw, false, true) : '';
    }
    const wt = baseCs ? parseInt(baseCs.fontWeight, 10) : 400;
    const sh = {
      kind: 'text', ...nr, ...tf, html: html || (bTxt ? escapeHtml(bTxt) : ''), text: bTxt,
      fsPt: +(fsPx * blockScale * kx).toFixed(2), color: baseCs ? (baseCs.color || '') : (m.color || ''),
      bold: isFinite(wt) && wt >= 600, italic: !!(baseCs && baseCs.fontStyle === 'italic'), align,
      fontFamily: cssFontFamily((baseCs && baseCs.fontFamily) || ''), lineHeight: +lcPortableNum(lh, 3), fixedH: true,
    };
    const fx = lcPortableRootFx(baseCs, blockPageScale);
    if (fx) sh.fx = fx;
    if (baseCs && /^(?:pre|pre-wrap|pre-line|nowrap)$/.test(baseCs.whiteSpace || '')) sh.whiteSpace = baseCs.whiteSpace;
    if (m.imgFill && typeof m.imgFill === 'object') {
      try { sh.imgFill = JSON.parse(JSON.stringify(m.imgFill)); } catch (_) {}
    } else if (m.bg && m.bgGeom && typeof m.bgGeom === 'object') {
      try { sh.bg = m.bg; sh.bgGeom = JSON.parse(JSON.stringify(m.bgGeom)); } catch (_) {}
    } else if (m.bg) {
      sh.bg = m.bg;
    }
    if (!sh.html && !sh.text && !sh.imgFill && !sh.bg) return;
    shapes.push(sh);
  });
  let notes = '';
  try { const nel = noteEl(slide); if (nel) notes = noteHtml(nel); } catch (_) {}
  return { srcW: LC_PORTABLE_W, srcH: LC_PORTABLE_H, originX: 0, originY: 0, bg, shapes, notes };
}

function buildCopiedSlidePayload(slideIdx) {
  const live = liveSlides();
  const idx = slideIdx == null ? editIdx : slideIdx;
  const slide = live[idx];
  if (!slide) return null;
  const sid = sidOf(slide);
  const st = slideStoreBySid(sid) || {};
  const title = st.title || slide.dataset.title || slideTitle(slide) || ('Slide ' + (idx + 1));
  let html = '';
  try { html = serializeSlideForClipboard(slide, 'clip-src'); } catch (_) { return null; }
  const blocks = (st.blocks || []).map((b) => { const c = JSON.parse(JSON.stringify(b)); delete c.promoted; return c; });
  const plainParts = [];
  try {
    const tmp = document.createElement('div'); tmp.innerHTML = html;
    const ptxt = (tmp.innerText || tmp.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    if (ptxt) plainParts.push(ptxt);
  } catch (_) {}
  blocks.forEach((b) => {
    try {
      if (b.type === 'markdown' || b.type === 'html') {
        const t = document.createElement('div'); t.innerHTML = b.type === 'markdown' ? renderMarkdown(b.content || '') : (b.content || '');
        const tx = (t.innerText || t.textContent || '').trim(); if (tx) plainParts.push(tx);
      }
    } catch (_) {}
  });
  let portable = null;
  try { portable = buildPortableSlideSnapshot(slide); } catch (_) { portable = null; }
  return {
    __lcDeckClipboard: 2, kind: 'slide', v: 1,
    theme: document.documentElement.dataset.theme || '',
    title,
    layout: st.layout || '',
    knobs: st.knobs ? JSON.parse(JSON.stringify(st.knobs)) : null,
    notes: st.notes ? JSON.parse(JSON.stringify(st.notes)) : null,
    html, blocks, portable,
    plain: plainParts.filter(Boolean).join('\n\n').slice(0, 20000),
  };
}

function cssLenToPt(v) {
  if (v == null) return null;
  const m = /^\s*(-?[\d.]+)\s*(pt|px|in|cm|mm)?\s*$/i.exec(String(v));
  if (!m) return null;
  const n = parseFloat(m[1]); const u = (m[2] || 'px').toLowerCase();
  if (!isFinite(n)) return null;
  if (u === 'px') return n * 0.75;
  if (u === 'in') return n * 72;
  if (u === 'cm') return n * 28.3465;
  if (u === 'mm') return n * 2.83465;
  return n;
}
function extStyleMap(raw) {
  const map = {};
  String(raw || '').split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) map[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); });
  return map;
}

// Build an Office-friendly HTML snapshot of the live slide (960pt x 540pt absolute layout)
// so pasting longcarve -> WPS / PowerPoint yields editable text boxes, tables, pictures, shapes.
function cssFontFamily(f) {
  return String(f || 'sans-serif').replace(/["\\]/g, "'").replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() || 'sans-serif';
}
function buildOfficeSlideHtml(slide) {
  try {
    const canvasEl = slide.querySelector('.stage-canvas') || slide.querySelector('.thu-stage') || slide;
    const cr = slideCanvasScreenRect(slide);
    if (!cr || cr.w < 40) return '';
    const ptPerPx = 960 / cr.w;
    const boxCss = (r) => `position:absolute;left:${Math.max(0, (r.x - cr.x) * ptPerPx).toFixed(1)}pt;top:${Math.max(0, (r.y - cr.y) * ptPerPx).toFixed(1)}pt;width:${Math.max(1, r.w * ptPerPx).toFixed(1)}pt;`;
    const boxes = [];
    const hidden = (el) => el.closest('.edit-overlay, aside.notes, [data-editor-chrome], .promoted-hidden, .notes-handle, script, style, .eb-handle, .eb-btn, .eb-rs, .notes-chip');
    const atoms = [];
    slide.querySelectorAll('*').forEach((el) => {
      if (hidden(el)) return;
      const tag = el.tagName;
      if (/^(SCRIPT|STYLE|LINK|META|BR|HR)$/.test(tag)) return;
      let atomic = false;
      if (/^(IMG|TABLE|SVG|CANVAS)$/.test(tag)) atomic = true;
      else if (el.classList.contains('thu-fill') || el.classList.contains('thu-t') || el.classList.contains('thu-chartbox')) atomic = true;
      else if (/^(P|LI|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|FIGCAPTION|PRE)$/.test(tag)) atomic = true;
      else {
        const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
        if (hasText && !el.querySelector('img,table,ul,ol,div,p,h1,h2,h3,h4')) atomic = true;
      }
      if (!atomic) return;
      // NB: screenRectOf (not raw DOMRect) — its fields are {x,y,w,h}, which boxCss reads.
      const r = screenRectOf(el);
      if (r.w < 1 || r.h < 1) return;
      if (r.x + r.w < cr.x - 2 || r.x > cr.x + cr.w + 2 || r.y + r.h < cr.y - 2 || r.y > cr.y + cr.h + 2) return;
      if (atoms.some((a) => a.el.contains(el))) return;
      atoms.push({ el, r });
    });
    atoms.forEach(({ el, r }) => {
      if (atoms.some((o) => o.el !== el && o.el.contains(el))) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
      const tag = el.tagName;
      if (tag === 'IMG') {
        const src = el.currentSrc || el.src || '';
        if (src) boxes.push(`<img src="${escapeHtml(src)}" style="${boxCss(r)}height:${(r.h * ptPerPx).toFixed(1)}pt;object-fit:fill;">`);
        return;
      }
      if (tag === 'TABLE') { boxes.push(`<div style="${boxCss(r)}">${nativeTableToCleanHtml(el)}</div>`); return; }
      if (tag === 'SVG' || tag === 'CANVAS') {
        try { boxes.push(`<div style="${boxCss(r)}height:${(r.h * ptPerPx).toFixed(1)}pt;">${new XMLSerializer().serializeToString(el)}</div>`); } catch (_) {}
        return;
      }
      if (el.classList.contains('thu-fill')) {
        const bg = cs.backgroundColor;
        if (bg && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(bg)) boxes.push(`<div style="${boxCss(r)}height:${(r.h * ptPerPx).toFixed(1)}pt;background-color:${bg};"></div>`);
        const ftxt = (el.innerText || el.textContent || '').trim();
        if (!ftxt) return;
      }
      const inner = cleanInlineCssHtml(el.innerHTML || '');
      const txt = (el.innerText || el.textContent || '').trim();
      if (!txt && !/<img/i.test(inner)) return;
      const k = (r.w && el.offsetWidth) ? r.w / el.offsetWidth : 1;
      const fsRaw = parseFloat(cs.fontSize) || 20;
      const fsPt = Math.max(6, fsRaw * k * ptPerPx);
      const lhRaw = parseFloat(cs.lineHeight);
      const lh = (isFinite(lhRaw) && lhRaw > 4) ? lhRaw / Math.max(1, fsRaw) : 1.25;
      const align = /^(left|center|right|justify)$/.test(cs.textAlign) ? cs.textAlign : 'left';
      const extra = `font-family:${cssFontFamily(cs.fontFamily)};font-size:${fsPt.toFixed(1)}pt;line-height:${lh.toFixed(2)};color:${cs.color};font-weight:${cs.fontWeight};font-style:${cs.fontStyle};text-align:${align};`;
      boxes.push(`<div style="${boxCss(r)}${extra}">${inner || escapeHtml(txt)}</div>`);
    });
    // free blocks (promoted / inserted) live in .edit-overlay
    const st = slideStoreBySid(sidOf(slide));
    (st.blocks || []).forEach((m) => {
      const el = slide.querySelector(`.edit-block[data-bid="${m.id}"]`);
      if (!el) return;
      const r = screenRectOf(el);
      if (r.w < 1 || r.h < 1) return;
      let inner = '', fullH = false;
      if (m.type === 'image') { inner = m.src ? `<img src="${escapeHtml(m.src)}" style="width:100%;height:100%;object-fit:fill;">` : ''; fullH = true; }
      else { const b = document.createElement('div'); b.innerHTML = m.type === 'markdown' ? renderMarkdown(m.content || '') : (m.content || ''); inner = cleanInlineCssHtml(b.innerHTML, false, true); }
      const bcs = getComputedStyle(el.querySelector('.eb-body') || el);
      const bRot = lcBlockRot(m.rot);
      const bFlipH = lcBlockFlipH(m), bFlipV = lcBlockFlipV(m);
      // Rotated/flipped free block → absolute box at the un-rotated layout size, positioned from
      // the AABB centre (flip keeps the AABB), carrying transform:rotate(<deg>deg) scaleX(-1)
      // scaleY(-1) (only the needed parts) + transform-origin:50% 50% (font scale from
      // slideLocalScale, never the AABB ratio). Plain blocks keep the exact old markup.
      let boxStyle, k, hCss;
      if (bRot || bFlipH || bFlipV) {
        const slS = slideLocalScale(slide) || 1;
        const wLay = (el.offsetWidth || 0) * slS, hLay = (el.offsetHeight || 0) * slS;
        const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
        const tfParts = [];
        if (bRot) tfParts.push(`rotate(${bRot}deg)`);
        if (bFlipH) tfParts.push('scaleX(-1)');
        if (bFlipV) tfParts.push('scaleY(-1)');
        boxStyle = `position:absolute;left:${Math.max(0, (cx - wLay / 2 - cr.x) * ptPerPx).toFixed(1)}pt;top:${Math.max(0, (cy - hLay / 2 - cr.y) * ptPerPx).toFixed(1)}pt;width:${Math.max(1, wLay * ptPerPx).toFixed(1)}pt;height:${Math.max(1, hLay * ptPerPx).toFixed(1)}pt;transform:${tfParts.join(' ')};transform-origin:50% 50%;`;
        k = slS; hCss = '';
      } else {
        boxStyle = boxCss(r);
        k = (r.w && el.offsetWidth) ? r.w / el.offsetWidth : 1;
        hCss = (m.h || fullH) ? `height:${(r.h * ptPerPx).toFixed(1)}pt;` : '';
      }
      const fsPt = Math.max(6, (parseFloat(bcs.fontSize) || 20) * k * ptPerPx);
      const extra = `font-family:${cssFontFamily(bcs.fontFamily)};font-size:${fsPt.toFixed(1)}pt;line-height:1.3;color:${bcs.color};font-weight:${bcs.fontWeight};text-align:${m.align || 'left'};` + hCss;
      const fillHtml = lcBlockTextBgHtml(m);
      if (fillHtml) {
        // One absolute box (same transform/geometry), background layer + text layer inside.
        // Background geometry clips only the background layer; the text layer is unclipped.
        const fillLayer = `<div style="position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;">${fillHtml}</div>`;
        boxes.push(`<div style="${boxStyle}${extra}">${fillLayer}<div style="position:relative;z-index:1;">${inner}</div></div>`);
        return;
      }
      boxes.push(`<div style="${boxStyle}${extra}">${inner}</div>`);
    });
    let bg = '#ffffff', bgImg = '';
    try {
      const bcs = getComputedStyle(canvasEl);
      if (bcs.backgroundColor && !/rgba\(0,\s*0,\s*0,\s*0\)/.test(bcs.backgroundColor)) bg = bcs.backgroundColor;
      const bi = bcs.backgroundImage || '';
      if (/gradient\(/.test(bi) && !/["\\]/.test(bi) && !/url\s*\(/i.test(bi)) bgImg = bi;
    } catch (_) {}
    const wrapBg = bgImg ? `background-color:${bg};background-image:${bgImg};` : `background-color:${bg};`;
    return `<div style="position:relative;width:960pt;height:540pt;overflow:hidden;${wrapBg}margin:0;padding:0;">${boxes.join('')}</div>`;
  } catch (_) { return ''; }
}

function slidePayloadStrings(payload, slide) {
  let office = '';
  try { if (slide && slide.isConnected) office = buildOfficeSlideHtml(slide); } catch (_) {}
  const marker = '<!--lcdeck-slide:' + b64EncodeUtf8(JSON.stringify(payload)) + '-->';
  const html = marker + '<div data-lc-slide-clip="1">' + (office || payload.html || '') + '</div>';
  const plain = (payload.plain || payload.title || ' ').trim() || ' ';
  return { html, plain, office };
}

async function copySlideToClipboard(slideIdx) {
  const idx = slideIdx == null ? editIdx : slideIdx;
  const slide = liveSlides()[idx];
  const payload = buildCopiedSlidePayload(idx);
  if (!payload || !slide) return false;
  clipboardSlidePayload = payload;
  const strings = slidePayloadStrings(payload, slide);
  let ok = false;
  if (navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
    const base = {
      'text/html': new Blob([strings.html], { type: 'text/html' }),
      'text/plain': new Blob([strings.plain], { type: 'text/plain' }),
    };
    // The custom MIME flavor is best-effort: some UAs/webviews reject unknown ClipboardItem
    // types (`NotAllowedError`/`TypeError`) which would fail the WHOLE write. Gate it on
    // ClipboardItem.supports when available, and always retry with the baseline flavors.
    let customSupported = true;
    try { if (typeof ClipboardItem.supports === 'function') customSupported = !!ClipboardItem.supports(LC_CLIP_MIME_SLIDE); } catch (_) {}
    const variants = [];
    if (customSupported) {
      try {
        const withMime = Object.assign({}, base);
        withMime[LC_CLIP_MIME_SLIDE] = new Blob([JSON.stringify(payload)], { type: LC_CLIP_MIME_SLIDE });
        variants.push(withMime);
      } catch (_) {}
    }
    variants.push(base);
    for (const map of variants) {
      try {
        await navigator.clipboard.write([new ClipboardItem(map)]);
        ok = true;
        lastClipCopy = { kind: 'slide', at: Date.now(), bytes: strings.html.length, via: map[LC_CLIP_MIME_SLIDE] ? 'async+mime' : 'async' };
        break;
      } catch (_) {}
    }
  }
  if (!ok) {
    // fallback: hidden textarea + execCommand('copy'); document 'copy' listener writes slide flavors
    try {
      const ta = document.createElement('textarea'); ta.value = strings.plain; ta.setAttribute('data-lc-copy-helper', '1');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta); ta.select();
      const onCopy = (ev) => {
        if (!ev.clipboardData) return;
        ev.preventDefault(); ev.stopImmediatePropagation();
        try {
          ev.clipboardData.setData('text/html', strings.html);
          ev.clipboardData.setData('text/plain', strings.plain);
          try { ev.clipboardData.setData(LC_CLIP_MIME_SLIDE, JSON.stringify(payload)); } catch (_) {}
        } catch (_) {}
      };
      ta.addEventListener('copy', onCopy, true);
      ok = document.execCommand('copy');
      ta.remove();
      if (ok) lastClipCopy = { kind: 'slide', at: Date.now(), bytes: strings.html.length, via: 'execCommand' };
    } catch (_) { ok = false; }
  }
  if (window.__lcDeckStudio && window.__lcDeckStudio.toast) {
    window.__lcDeckStudio.toast(ok ? '已复制整页：可直接粘贴到 WPS / PowerPoint，或粘回本编辑器作为新页' : '复制失败：请取消选择后按 ⌘C 复制整页');
  }
  return ok;
}

function lcLoadImg(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => resolve(null);
    try { if (/^https?:/i.test(src)) im.crossOrigin = 'anonymous'; } catch (_) {}
    im.src = src;
  });
}
function lcPaintText(ctx, txt, x, y, w, h, cs, k, valignCenter) {
  const rawFs = parseFloat(cs.fontSize) || 20;
  const fs = Math.max(6, rawFs * k);
  const lhRaw = parseFloat(cs.lineHeight);
  const lh = fs * ((isFinite(lhRaw) && lhRaw > 4) ? lhRaw / rawFs : 1.28);
  ctx.font = `${cs.fontStyle || 'normal'} ${cs.fontWeight || '400'} ${fs}px ${cs.fontFamily || 'sans-serif'}`;
  ctx.fillStyle = cs.color || '#111111';
  ctx.textBaseline = 'middle';
  const lines = [];
  String(txt || '').split(/\n+/).forEach((para) => {
    const p = para.replace(/\u00a0/g, ' ').trim();
    if (!p) return;
    const maxW = Math.max(12, w);
    let cur = '';
    for (const ch of p) {
      const test = cur + ch;
      if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = ch; } else cur = test;
    }
    if (cur) lines.push(cur);
  });
  if (!lines.length) return;
  const totalH = lines.length * lh;
  let ly = valignCenter ? y + Math.max(0, (h - totalH) / 2) + lh / 2 : y + Math.min(lh / 2, h / 2);
  const align = cs.textAlign;
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';
  const tx = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
  lines.forEach((ln) => { ctx.fillText(ln, tx, ly); ly += lh; });
}
function lcPaintTable(ctx, tbl, x, y, w, h, k) {
  const cells = Array.from(tbl.querySelectorAll('td,th'));
  cells.forEach((td) => {
    const r = td.getBoundingClientRect();
    const cx = x + (r.left - tbl.getBoundingClientRect().left) * k, cy = y + (r.top - tbl.getBoundingClientRect().top) * k, cw = r.width * k, ch = r.height * k;
    const cs = getComputedStyle(td);
    if (cs.backgroundColor && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(cs.backgroundColor)) { ctx.fillStyle = cs.backgroundColor; ctx.fillRect(cx, cy, cw, ch); }
    ctx.strokeStyle = '#c2c8d0'; ctx.lineWidth = 1; ctx.strokeRect(cx + 0.5, cy + 0.5, cw, ch);
    lcPaintText(ctx, (td.innerText || td.textContent || '').trim(), cx + 6 * k, cy + 2 * k, Math.max(10, cw - 12 * k), Math.max(10, ch - 4 * k), cs, k, true);
  });
}
// Canvas-2D painter rasterizer: avoids the foreignObject→canvas taint in Chromium (data-URL imgs),
// paints background, fills, images, SVG, tables and wrapped text in DOM order at 1600×900.
async function rasterizeSlideToPng(slide, outW) {
  try {
    const canvasEl = slide.querySelector('.stage-canvas') || slide.querySelector('.thu-stage') || slide;
    const cr = slideCanvasScreenRect(slide);
    if (!cr || cr.w < 40) return null;
    const W = outW || 1600;
    const H = Math.max(100, Math.round(W * cr.h / cr.w));
    const k = W / cr.w;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    let bg = '#ffffff';
    try { const b = getComputedStyle(canvasEl).backgroundColor; if (b && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(b)) bg = b; } catch (_) {}
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    const hidden = (el) => el.closest('.edit-overlay, aside.notes, [data-editor-chrome], .promoted-hidden, .notes-handle, script, style, .eb-handle, .eb-btn, .eb-rs, .notes-chip');
    const atoms = [];
    slide.querySelectorAll('*').forEach((el) => {
      if (hidden(el)) return;
      const tag = el.tagName;
      if (/^(SCRIPT|STYLE|LINK|META|BR|HR)$/.test(tag)) return;
      let atomic = false;
      if (/^(IMG|TABLE|SVG|CANVAS)$/.test(tag)) atomic = true;
      else if (el.classList.contains('thu-fill') || el.classList.contains('thu-t') || el.classList.contains('thu-chartbox')) atomic = true;
      else if (/^(P|LI|H1|H2|H3|H4|H5|H6|BLOCKQUOTE|FIGCAPTION|PRE)$/.test(tag)) atomic = true;
      else { const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim()); if (hasText && !el.querySelector('img,table,ul,ol,div,p,h1,h2,h3,h4')) atomic = true; }
      if (!atomic) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      atoms.push({ el, r });
    });
    const finals = atoms.filter(({ el }) => !atoms.some((o) => o.el !== el && o.el.contains(el)));
    for (const { el, r } of finals) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
      const x = (r.x - cr.x) * k, y = (r.y - cr.y) * k, w = r.width * k, h = r.height * k;
      if (x > W + 2 || y > H + 2 || x + w < -2 || y + h < -2) continue;
      if (cs.backgroundColor && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(cs.backgroundColor)) { ctx.fillStyle = cs.backgroundColor; ctx.fillRect(x, y, w, h); }
      const bw = parseFloat(cs.borderTopWidth) || 0;
      if (bw > 0 && cs.borderTopStyle && cs.borderTopStyle !== 'none') { ctx.strokeStyle = cs.borderTopColor || '#ccc'; ctx.lineWidth = Math.max(1, bw * k); ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w), Math.max(1, h)); }
      const tag = el.tagName;
      if (tag === 'IMG') { const im = await lcLoadImg(el.currentSrc || el.src || ''); if (im) { try { ctx.drawImage(im, x, y, w, h); } catch (_) {} } continue; }
      if (tag === 'CANVAS') { try { ctx.drawImage(el, x, y, w, h); } catch (_) {} continue; }
      if (tag === 'SVG') { try { const xml = new XMLSerializer().serializeToString(el); const im = await lcLoadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)); if (im) { try { ctx.drawImage(im, x, y, w, h); } catch (_) {} } } catch (_) {} continue; }
      if (tag === 'TABLE') { try { lcPaintTable(ctx, el, x, y, w, h, k); } catch (_) {} continue; }
      const txt = (el.innerText || el.textContent || '').trim();
      if (txt) lcPaintText(ctx, txt, x, y, w, h, cs, k, /flex/.test(cs.display) || el.classList.contains('thu-t'));
    }
    // free blocks (image / html / markdown)
    for (const el of slide.querySelectorAll('.edit-block')) {
      if (el.closest('.promoted-hidden')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const x = (r.x - cr.x) * k, y = (r.y - cr.y) * k, w = r.width * k, h = r.height * k;
      const body = el.querySelector('.eb-body') || el;
      const img = body.querySelector('img');
      if (img) {
        const im = await lcLoadImg(img.currentSrc || img.src || '');
        if (im) { try { const fit = img.style.objectFit || getComputedStyle(img).objectFit; if (fit === 'contain') { const s = Math.min(w / im.naturalWidth, h / im.naturalHeight); const dw = im.naturalWidth * s, dh = im.naturalHeight * s; ctx.drawImage(im, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); } else ctx.drawImage(im, x, y, w, h); } catch (_) {} }
        continue;
      }
      const bcs = getComputedStyle(body);
      const first = body.firstElementChild;
      let fs = parseFloat(bcs.fontSize) || 20;
      if (first) { const fcs = getComputedStyle(first); if (parseFloat(fcs.fontSize)) fs = parseFloat(fcs.fontSize); if (fcs.backgroundColor && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(fcs.backgroundColor)) { ctx.fillStyle = fcs.backgroundColor; ctx.fillRect(x, y, w, h); } }
      const pseudo = { fontSize: fs + 'px', lineHeight: bcs.lineHeight, fontWeight: first ? getComputedStyle(first).fontWeight : bcs.fontWeight, fontStyle: bcs.fontStyle, fontFamily: bcs.fontFamily, color: (first && getComputedStyle(first).color) || bcs.color, textAlign: body.style.textAlign || bcs.textAlign };
      lcPaintText(ctx, (body.innerText || body.textContent || '').trim(), x, y, w, h, pseudo, k, false);
    }
    const blob = await new Promise((res) => { try { c.toBlob(res, 'image/png'); } catch (_) { res(null); } });
    return blob;
  } catch (_) { return null; }
}
async function copySlideAsImage(slideIdx) {
  const idx = slideIdx == null ? editIdx : slideIdx;
  const slide = liveSlides()[idx];
  if (!slide) return false;
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('正在生成整页图片…');
  const png = await rasterizeSlideToPng(slide);
  if (!png) {
    if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('整页图片生成失败（页面可能含跨域/本地资源）');
    return false;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('已复制整页为 PNG 图片（可粘贴到 WPS / PowerPoint）');
      return true;
    }
  } catch (_) {}
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('复制图片失败：浏览器未授权写剪贴板');
  return false;
}

// ---- external slide detection (PowerPoint / WPS / Keynote HTML flavors) ----
const LC_SLIDE_SIZE_VARIANTS = [[960, 540], [720, 405], [1440, 810], [720, 540], [1280, 720], [1920, 1080], [1024, 768], [1000, 562.5], [1333, 750]];
function detectExternalSlide(parts) {
  const res = { isSlide: false, reason: '', confidence: 0, srcW: 0, srcH: 0, originX: 0, originY: 0, shapes: [], title: '' };
  const html = parts && parts.html ? String(parts.html) : '';
  if (!html || (parts && (parts.payload || parts.slidePayload))) return res;
  let doc;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (_) { return res; }
  const types = (parts && parts.types) || [];
  const hasSlideMime = types.some((t) => /powerpoint|wps|presentation|slide|kingsoft/i.test(t) && t !== 'text/html' && t !== 'text/plain');
  const headChunk = html.slice(0, 6000);
  const officePpt = /urn:schemas-microsoft-com:office:powerpoint|powerpoint\.slide|progid\W+powerpoint/i.test(html) || /kingsoft|wps\s*(presentation|office|演示)|wpp/i.test(headChunk);
  let frame = null;
  doc.querySelectorAll('[style]').forEach((el) => {
    if (/^(SCRIPT|STYLE|META|LINK|XML|BR)$/i.test(el.tagName)) return;
    const st = extStyleMap(el.getAttribute('style'));
    const w = cssLenToPt(st.width), h = cssLenToPt(st.height);
    if (!w || !h) return;
    const hit = LC_SLIDE_SIZE_VARIANTS.some(([sw, sh]) => Math.abs(w - sw) / sw < 0.04 && Math.abs(h - sh) / sh < 0.04);
    if (hit && (!frame || w * h > frame.w * frame.h)) frame = { el, w, h };
  });
  const cands = [];
  doc.querySelectorAll('*').forEach((el) => {
    if (/^(SCRIPT|STYLE|META|LINK|XML|BR)$/i.test(el.tagName)) return;
    if (frame && el === frame.el) return;
    const raw = el.getAttribute('style') || '';
    const hasAbs = /position\s*:\s*absolute/i.test(raw);
    const hasMarginPos = /margin-left\s*:/i.test(raw) && /margin-top\s*:/i.test(raw);
    if (!hasAbs && !hasMarginPos) return;
    const st = extStyleMap(raw);
    const x = cssLenToPt(st.left || st['margin-left'] || '0');
    const y = cssLenToPt(st.top || st['margin-top'] || '0');
    const w = cssLenToPt(st.width), h = cssLenToPt(st.height);
    if (x == null || y == null || !w || !h) return;
    const txt = (el.innerText || el.textContent || '').trim();
    const hasImg = el.tagName === 'IMG' || !!el.querySelector('img, v\\:imagedata, image');
    const hasTbl = el.tagName === 'TABLE' || !!el.querySelector('table');
    const bg = st['background-color'] || st.background || '';
    if (!txt && !hasImg && !hasTbl && !/color|gradient|rgb|#/.test(bg)) return;
    cands.push({ el, x, y, w, h });
  });
  const uniq = cands.filter((c) => !cands.some((o) => o !== c && o.el.contains(c.el)));
  let ux = 0, uy = 0, minX = Infinity, minY = Infinity;
  uniq.forEach((c) => { ux = Math.max(ux, c.x + c.w); uy = Math.max(uy, c.y + c.h); minX = Math.min(minX, c.x); minY = Math.min(minY, c.y); });
  if (frame) { res.srcW = frame.w; res.srcH = frame.h; res.originX = 0; res.originY = 0; }
  else if (uniq.length >= 2) { res.srcW = Math.max(ux, 1); res.srcH = Math.max(uy, 1); res.originX = minX > 0 && minX < 120 ? 0 : (minX || 0); res.originY = minY > 0 && minY < 90 ? 0 : (minY || 0); res.srcW -= res.originX; res.srcH -= res.originY; }
  const aspect = res.srcH ? res.srcW / res.srcH : 0;
  const slideAspect = aspect >= 1.2 && aspect <= 2.0;
  let score = 0; const reasons = [];
  if (frame) { score += 3; reasons.push(`slide-frame ${Math.round(frame.w)}×${Math.round(frame.h)}pt`); }
  if (officePpt) { score += 1; reasons.push('office-namespace'); }
  if (hasSlideMime) { score += 2; reasons.push('slide-mime'); }
  if (uniq.length >= 2 && slideAspect && ux - res.originX >= 500 && uy - res.originY >= 280) { score += 2; reasons.push(`${uniq.length} abs shapes ${Math.round(ux - res.originX)}×${Math.round(uy - res.originY)}pt`); }
  if (slideAspect && doc.querySelector('.slide, [class*="slide" i], [data-slide]')) { score += 1; reasons.push('slide-class'); }
  if (score >= 2 && res.srcW && res.srcH) {
    res.isSlide = true; res.reason = reasons.join(' · '); res.confidence = score; res.shapes = uniq;
    const firstTxt = uniq.map((c) => (c.el.innerText || c.el.textContent || '').trim()).find((t) => t && t.length > 1 && t.length < 80) || '';
    res.title = (doc.title || '').trim() || firstTxt.replace(/\s+/g, ' ').slice(0, 32) || '粘贴的幻灯片';
    try { const bgEl = frame ? frame.el : null; res.bg = bgEl ? (extStyleMap(bgEl.getAttribute('style'))['background-color'] || extStyleMap(bgEl.getAttribute('style')).background || '') : ''; } catch (_) {}
  }
  return res;
}

function isFixedStageDeck(slide) {
  const root = document.documentElement.dataset.theme === 'thu-ppt';
  if (slide) return root || !!slide.querySelector('.stage-frame, .stage-canvas');
  return root || liveSlides().some((s) => s.querySelector('.stage-frame, .stage-canvas'));
}
function createPastedSlideSkeleton(title) {
  const t = escapeHtml(title || '粘贴的幻灯片');
  if (isFixedStageDeck()) {
    // deck.js §17 only observes the .stage-frame nodes that existed at boot: copy the live
    // frame's inline --stage-scale/--stage-w/--stage-h/--stage-x/--stage-y so a freshly
    // created page lays out at the same fixed-stage scale immediately (no async reflow race).
    let frameStyle = '';
    const refFrame = document.querySelector('.stage-frame');
    if (refFrame) frameStyle = refFrame.getAttribute('style') || '';
    return nodeFromHTML(`<section class="slide thu-slide lc-imported-slide" data-title="${t}"><div class="stage-frame"${frameStyle ? ` style="${escapeHtml(frameStyle)}"` : ''} data-stage-w="1280" data-stage-h="720"><div class="stage-canvas thu-stage"></div></div></section>`);
  }
  return nodeFromHTML(`<section class="slide lc-imported-slide" data-title="${t}"></section>`);
}
function registerImportedSlide(node, sid, storePatch, atIdx) {
  node.dataset.sid = sid;
  node.querySelectorAll('.edit-overlay, [data-editor-chrome]').forEach((n) => n.remove());
  node.querySelectorAll('[data-eid]').forEach((n) => n.removeAttribute('data-eid'));
  node.querySelectorAll('[data-pid]').forEach((n) => n.removeAttribute('data-pid'));
  const at = Math.max(1, Math.min(liveSlides().length, atIdx == null ? editIdx + 1 : atIdx));
  store.created[sid] = cleanSlideOuterHTML(node, sid);
  const st = slideStoreBySid(sid);
  if (storePatch) Object.assign(st, storePatch);
  const ref = liveSlides()[at] || slideAnchor();
  document.body.insertBefore(node, ref);
  if (!pristineTitles.has(sid)) pristineTitles.set(sid, node.dataset.title || '');
  ensureOrder(); markDirty();
  assignEids(); assignPids();
  node.querySelectorAll('[data-eid]').forEach((el) => {
    if (el.closest('.edit-overlay')) return;
    const eid = el.dataset.eid;
    if (!pristineText.has(eid)) pristineText.set(eid, el.innerHTML);
    if (!pristineInlineCss.has(eid)) pristineInlineCss.set(eid, el.getAttribute('style') || '');
  });
  restoreBlocks(); applyPromotions(); applyLayouts(); applyKnobs(); applySlideTitles(); restoreNotes();
  setEditableText(true); setEditableNotes(true);
  showSlide(at);
  updateStage();
  return at;
}

function lcTargetDeckSupportsLayout(layout) {
  if (!layout || layout === 'default' || LAYOUT_NAMES.indexOf(layout) < 0) return false;
  if (isFixedStageDeck()) return false;
  // Only carry a source slide's layout name when the target deck actually uses semantic
  // layouts (avoids polluting a plain/fixed-stage target with another deck's layout names).
  return liveSlides().some((s) => LAYOUT_NAMES.some((n) => n !== 'default' && s.classList && s.classList.contains('layout-' + n)));
}
function lcTargetDeckSupportsKnobs() {
  return liveSlides().some((s) => !!(s.dataset && (s.dataset.knobs || '').trim()));
}
function pastePortableSlideAsNewSlide(payload) {
  const p = payload && payload.portable;
  if (!p || !Array.isArray(p.shapes)) return null;
  const opts = {
    title: payload.title || '粘贴的幻灯片',
    srcW: +p.srcW || LC_PORTABLE_W, srcH: +p.srcH || LC_PORTABLE_H,
    originX: +p.originX || 0, originY: +p.originY || 0,
    bg: p.bg || '',
    kind: 'lc-slide',
    reason: 'portable-cross-theme',
    portable: true,
    fromTheme: typeof payload.theme === 'string' ? payload.theme : '',
  };
  if (payload.notes && typeof payload.notes === 'object') {
    try { opts.notes = JSON.parse(JSON.stringify(payload.notes)); } catch (_) {}
  } else if (typeof p.notes === 'string' && p.notes.trim()) {
    opts.notes = { text: p.notes };
  }
  if (payload.layout && lcTargetDeckSupportsLayout(payload.layout)) opts.layout = payload.layout;
  if (payload.knobs && lcTargetDeckSupportsKnobs()) {
    try { opts.knobs = JSON.parse(JSON.stringify(payload.knobs)); } catch (_) {}
  }
  return pasteShapeListAsNewSlide(p.shapes, opts);
}

function pasteSlidePayloadAsNewSlide(payload) {
  if (!payload || typeof payload.html !== 'string') return null;
  // Cross-theme / cross-deck: source theme differs from the target theme → rebuild an editable
  // page in the target theme from the computed-style portable snapshot (no source-theme DOM/CSS).
  // Legacy payloads (no `theme` field) and same-theme payloads keep the exact old HTML path.
  const hasTheme = Object.prototype.hasOwnProperty.call(payload, 'theme') && typeof payload.theme === 'string';
  const curTheme = document.documentElement.dataset.theme || '';
  if (hasTheme && payload.theme !== curTheme && payload.portable && Array.isArray(payload.portable.shapes)) {
    return pastePortableSlideAsNewSlide(payload);
  }
  const node = nodeFromHTML(payload.html);
  if (!node) return null;
  const sid = 'n' + (++uid).toString(36);
  const title = payload.title || node.dataset.title || '粘贴的幻灯片';
  const oldToNew = new Map();
  const blocks = (payload.blocks || []).map((b) => {
    const c = JSON.parse(JSON.stringify(b)); const nid = nextId(); oldToNew.set(b.id, nid); c.id = nid; delete c.promoted; return c;
  });
  const patch = { blocks, title };
  if (payload.layout) patch.layout = payload.layout;
  if (payload.knobs) patch.knobs = JSON.parse(JSON.stringify(payload.knobs));
  if (payload.notes) patch.notes = JSON.parse(JSON.stringify(payload.notes));
  node.dataset.title = title;
  const prevSup = suppressHistory; suppressHistory = true;
  let newIdx = -1;
  try {
    newIdx = registerImportedSlide(node, sid, patch, editIdx + 1);
  } finally { suppressHistory = prevSup; }
  saveNow();                                   // single history entry for the whole page paste
  const sl = liveSlides()[newIdx];
  if (sl) showSlide(newIdx);
  updateStage();
  if (window.__lcDeckStudio?.sync) window.__lcDeckStudio.sync();
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(`已粘贴为新页（第 ${newIdx + 1} 页）· 文字可编辑`, { label: '撤销', run: undo });
  lastClipPaste = { kind: 'lc-slide', at: Date.now(), sid, blocks: blocks.length };
  return sid;
}

function extractExternalShapePayload(sh) {
  const el = sh.el;
  const raw = el.getAttribute('style') || '';
  const st = extStyleMap(raw);
  const tag = el.tagName;
  const out = { kind: 'text', html: '', imgSrc: '', bg: '', fsPt: 18, color: st.color || '', bold: /bold|[789]00/i.test(st['font-weight'] || ''), italic: /italic/i.test(st['font-style'] || ''), align: /^(left|center|right|justify)$/.test(st['text-align'] || '') ? st['text-align'] : 'left' };
  const fs = cssLenToPt(st['font-size']);
  if (fs && fs >= 5) out.fsPt = Math.max(6, Math.min(120, fs));
  if (tag === 'IMG') { out.kind = 'img'; out.imgSrc = el.getAttribute('src') || ''; return out; }
  const imgel = el.querySelector('img');
  if (imgel && !(el.innerText || '').trim()) { out.kind = 'img'; out.imgSrc = imgel.getAttribute('src') || ''; return out; }
  const tbl = el.querySelector('table') || (tag === 'TABLE' ? el : null);
  const txt = (el.innerText || el.textContent || '').trim();
  const bg = st['background-color'] || (/color|gradient|rgb|#/.test(st.background || '') ? st.background : '');
  if (!txt && !tbl && !imgel && bg) { out.kind = 'fill'; out.bg = bg; return out; }
  if (tbl) { out.kind = 'table'; out.html = nativeTableToCleanHtml(tbl); out.text = txt; return out; }
  out.html = cleanInlineCssHtml(el.innerHTML || '') || escapeHtml(txt);
  const innerStyled = el.querySelector('[style*="font-size"]');
  if (innerStyled && out.fsPt === 18) { const ip = cssLenToPt(extStyleMap(innerStyled.getAttribute('style'))['font-size']); if (ip) out.fsPt = Math.max(6, Math.min(120, ip)); }
  out.text = txt;
  return out;
}

// ===========================================================================
// PPTX file parser (pure browser: ZIP reader + PresentationML → shape payloads)
// ---------------------------------------------------------------------------
// No third-party libs: ZIP central directory is parsed by hand; entries stored
// (method 0) are sliced directly, deflate entries (method 8) go through
// DecompressionStream('deflate-raw'). PPTX slides are walked in p:sldIdLst order
// (via presentation.xml.rels), each slide's rels map r:embed → ppt/media/*
// bytes → data: URL. Shape payloads are plain JSON (same schema as the external
// HTML slide extractor) so the chooser / CDP probes can inspect them.
// ===========================================================================
const LC_PPTX_EMU_PER_PT = 12700;
const LC_ZIP_LOCAL_SIG = 0x04034b50, LC_ZIP_CD_SIG = 0x02014b50, LC_ZIP_EOCD_SIG = 0x06054b50;
const LC_PPTX_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp' };

function lcZipU16(u8, o) { return u8[o] | (u8[o + 1] << 8); }
function lcZipU32(u8, o) { return (u8[o] | (u8[o + 1] << 8) | (u8[o + 2] << 16) | (u8[o + 3] << 24)) >>> 0; }
function lcZipDecodeName(bytes) {
  try { return new TextDecoder('utf-8').decode(bytes); } catch (_) {
    let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s;
  }
}
function lcZipDirectory(u8) {
  if (!(u8 instanceof Uint8Array)) throw new Error('zip: 输入不是 Uint8Array');
  if (u8.length < 22) throw new Error('zip: 文件过短，不是有效的 ZIP/PPTX');
  const minPos = Math.max(0, u8.length - 65557);
  let eocd = -1;
  for (let i = u8.length - 22; i >= minPos; i--) {
    if (lcZipU32(u8, i) === LC_ZIP_EOCD_SIG && i + 22 + lcZipU16(u8, i + 20) <= u8.length) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: 找不到 EOCD 结束记录（不是有效的 ZIP/PPTX 文件）');
  const total = lcZipU16(u8, eocd + 10);
  const cdSize = lcZipU32(u8, eocd + 12);
  const cdOff = lcZipU32(u8, eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new Error('zip: 暂不支持 ZIP64 归档');
  if (cdOff + cdSize > u8.length) throw new Error('zip: 中央目录越界，文件可能已损坏');
  const entries = new Map();
  let p = cdOff, n = 0;
  while (n < total && p + 46 <= cdOff + cdSize) {
    if (lcZipU32(u8, p) !== LC_ZIP_CD_SIG) throw new Error('zip: 中央目录条目损坏');
    const flags = lcZipU16(u8, p + 8);
    const method = lcZipU16(u8, p + 10);
    const compSize = lcZipU32(u8, p + 20);
    const uncompSize = lcZipU32(u8, p + 24);
    const nameLen = lcZipU16(u8, p + 28);
    const extraLen = lcZipU16(u8, p + 30);
    const cmtLen = lcZipU16(u8, p + 32);
    const localOff = lcZipU32(u8, p + 42);
    const name = lcZipDecodeName(u8.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
    entries.set(name, { name, flags, method, compSize, uncompSize, localOff });
    p += 46 + nameLen + extraLen + cmtLen;
    n++;
  }
  if (!entries.size) throw new Error('zip: 归档为空');
  return { entries, total, cdOff, cdSize };
}
function lcZipDataOffset(u8, e) {
  const o = e.localOff;
  if (o + 30 > u8.length || lcZipU32(u8, o) !== LC_ZIP_LOCAL_SIG) throw new Error(`zip: 条目 ${e.name} 的本地头损坏`);
  return o + 30 + lcZipU16(u8, o + 26) + lcZipU16(u8, o + 28);
}
async function lcInflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持 DecompressionStream（无法解压 deflate 条目）');
  let ds;
  try { ds = new DecompressionStream('deflate-raw'); }
  catch (_) { throw new Error('当前浏览器不支持 DecompressionStream("deflate-raw")'); }
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}
async function lcZipRead(u8, dir, name) {
  const e = dir.entries.get(name);
  if (!e) throw new Error(`zip: 找不到条目 ${name}`);
  if (e.flags & 1) throw new Error(`zip: 条目 ${name} 已加密，无法读取`);
  const off = lcZipDataOffset(u8, e);
  if (off + e.compSize > u8.length) throw new Error(`zip: 条目 ${name} 数据越界，文件可能已损坏`);
  const raw = u8.subarray(off, off + e.compSize);
  let out;
  if (e.method === 0) out = raw.slice();
  else if (e.method === 8) out = await lcInflateRaw(raw);
  else throw new Error(`zip: 条目 ${name} 使用了不支持的压缩方式 ${e.method}`);
  if (e.uncompSize && out.length !== e.uncompSize) throw new Error(`zip: 条目 ${name} 解压大小不符（${out.length}≠${e.uncompSize}）`);
  return out;
}
async function lcZipText(u8, dir, name) {
  return new TextDecoder('utf-8').decode(await lcZipRead(u8, dir, name));
}

function lcXmlParse(text, what) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const pe = doc.getElementsByTagName('parsererror')[0];
  if (pe) throw new Error(`${what}: XML 解析失败`);
  return doc;
}
function lcXmlAttr(el, local) {
  if (!el || !el.attributes) return null;
  const want = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  for (const a of Array.from(el.attributes)) {
    if (a.localName === local && a.namespaceURI === want) return a.value;
  }
  for (const a of Array.from(el.attributes)) if (a.localName === local) return a.value;
  return null;
}
function lcNormZipPath(baseDir, target) {
  let t = String(target || '').replace(/\\/g, '/');
  if (t.startsWith('/')) t = t.slice(1);
  const parts = (baseDir ? baseDir.split('/') : []).concat(t.split('/'));
  const out = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop(); else out.push(seg);
  }
  return out.join('/');
}
function lcParseRelsXml(text) {
  const map = new Map();
  const doc = lcXmlParse(text, 'rels');
  for (const r of Array.from(doc.getElementsByTagNameNS('*', 'Relationship'))) {
    const id = r.getAttribute('Id') || r.getAttribute('id');
    if (!id) continue;
    map.set(id, { target: r.getAttribute('Target') || '', type: r.getAttribute('Type') || '', external: /^External$/i.test(r.getAttribute('TargetMode') || '') });
  }
  return map;
}
function lcPptxThemeColors(xmlText) {
  const out = {};
  try {
    const doc = lcXmlParse(xmlText, 'theme');
    const scheme = doc.getElementsByTagNameNS('*', 'clrScheme')[0];
    if (!scheme) return out;
    for (const c of Array.from(scheme.children || [])) {
      const srgb = c.getElementsByTagNameNS('*', 'srgbClr')[0];
      const sys = c.getElementsByTagNameNS('*', 'sysClr')[0];
      let hex = '';
      if (srgb && /^[0-9a-f]{6}$/i.test(srgb.getAttribute('val') || '')) hex = '#' + String(srgb.getAttribute('val')).toUpperCase();
      else if (sys) { const v = sys.getAttribute('lastClr') || ''; if (/^[0-9a-f]{6}$/i.test(v)) hex = '#' + v.toUpperCase(); }
      if (hex) out[c.localName] = hex;
    }
  } catch (_) {}
  const alias = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
  Object.keys(alias).forEach((k) => { if (!out[k] && out[alias[k]]) out[k] = out[alias[k]]; });
  return out;
}
const LC_PPTX_NAMED_COLORS = { black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#008000', blue: '#0000FF', yellow: '#FFFF00', gray: '#808080', grey: '#808080', orange: '#FFA500', purple: '#800080', cyan: '#00FFFF', magenta: '#FF00FF' };
// Resolve a color child under a:solidFill / a:gs / bgRef (srgbClr/schemeClr/sysClr/prstClr).
// a:alpha is 1/1000 %: missing/invalid/NaN → 100000, clamped 0..100000; <5000 skipped (transparent);
// 100000 → #RRGGBB (legacy byte-identical); 5000..99999 → rgba(R, G, B, A) with R/G/B integers,
// comma-space separators and A=Math.round((raw/100000)*1000)/1000 trimmed to at most 3 decimals.
function lcPptxColorFromFill(fillEl, theme) {
  if (!fillEl || !fillEl.children) return '';
  const finish = (hex, node) => {
    if (!hex) return '';
    const alphas = node && node.getElementsByTagNameNS ? node.getElementsByTagNameNS('*', 'alpha') : [];
    let a = 100000;
    if (alphas.length) {
      const raw = parseFloat(alphas[0].getAttribute('val') || '100000');
      if (isFinite(raw)) a = Math.max(0, Math.min(100000, raw));
    }
    if (a < 5000) return '';
    if (a >= 100000 || !/^#[0-9a-f]{6}$/i.test(hex)) return hex;
    const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    const af = Math.round((a / 100000) * 1000) / 1000;
    return `rgba(${r}, ${g}, ${b}, ${af})`;
  };
  for (const c of Array.from(fillEl.children)) {
    if (c.localName === 'srgbClr') {
      const v = (c.getAttribute('val') || '').trim();
      if (/^[0-9a-f]{6}$/i.test(v)) return finish('#' + v.toUpperCase(), c);
      return finish('', c);
    }
    if (c.localName === 'schemeClr') {
      const v = (c.getAttribute('val') || '').trim();
      const m = theme && (theme[v] || theme[{ bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' }[v]]);
      return finish(m || '', c);
    }
    if (c.localName === 'sysClr') {
      const v = c.getAttribute('lastClr') || c.getAttribute('val') || '';
      return finish(/^[0-9a-f]{6}$/i.test(v) ? '#' + v.toUpperCase() : '', c);
    }
    if (c.localName === 'prstClr') {
      const v = (c.getAttribute('val') || '').toLowerCase();
      return finish(LC_PPTX_NAMED_COLORS[v] || '', c);
    }
  }
  return '';
}
function lcPptxRunProps(rPr, theme) {
  const out = { sz: 0, bold: false, italic: false, color: '', font: '' };
  if (!rPr) return out;
  const sz = parseFloat(rPr.getAttribute('sz') || '0');
  if (sz > 0) out.sz = sz / 100;
  if (/^(1|true|on)$/i.test(rPr.getAttribute('b') || '')) out.bold = true;
  if (/^(1|true|on)$/i.test(rPr.getAttribute('i') || '')) out.italic = true;
  const sf = Array.from(rPr.children || []).find((x) => x.localName === 'solidFill');
  out.color = lcPptxColorFromFill(sf, theme);
  const latin = Array.from(rPr.children || []).find((x) => x.localName === 'latin');
  if (latin) out.font = latin.getAttribute('typeface') || '';
  return out;
}
function lcPptxTxBodyInfo(txBody, theme, isTitlePh) {
  const res = { text: '', paras: [], fsPt: 0, color: '', bold: false, italic: false, align: 'left', font: '' };
  if (!txBody) { res.fsPt = isTitlePh ? 32 : 18; return res; }
  const pEls = Array.from(txBody.children || []).filter((c) => c.localName === 'p');
  const paras = [];
  let firstRun = null;
  pEls.forEach((pEl) => {
    const pPr = Array.from(pEl.children || []).find((c) => c.localName === 'pPr');
    const algnRaw = pPr ? (pPr.getAttribute('algn') || '') : '';
    const align = /^(l|left)$/.test(algnRaw) ? 'left' : /^(ctr|center)$/.test(algnRaw) ? 'center' : /^(r|right)$/.test(algnRaw) ? 'right' : /^(just|justify|dist)$/.test(algnRaw) ? 'justify' : '';
    let text = '';
    let paraSz = 0, paraColor = '', paraBold = false, paraItalic = false, paraFont = '';
    for (const c of Array.from(pEl.children || [])) {
      if (c.localName === 'r' || c.localName === 'fld') {
        const rPrEl = Array.from(c.children || []).find((x) => x.localName === 'rPr');
        const rp = lcPptxRunProps(rPrEl, theme);
        if (rp.sz) paraSz = Math.max(paraSz, rp.sz);
        if (rp.color) paraColor = rp.color;
        if (rp.bold) paraBold = true;
        if (rp.italic) paraItalic = true;
        if (!paraFont && rp.font) paraFont = rp.font;
        if (!firstRun && (rp.sz || rp.color || rp.bold || rp.italic)) firstRun = rp;
        const tEl = Array.from(c.children || []).find((x) => x.localName === 't');
        if (tEl) text += tEl.textContent || '';
      } else if (c.localName === 'br') {
        text += '\n';
      }
    }
    if (!paraSz) {
      const endP = Array.from(pEl.children || []).find((x) => x.localName === 'endParaRPr');
      const esz = endP ? parseFloat(endP.getAttribute('sz') || '0') : 0;
      if (esz > 0) paraSz = esz / 100;
    }
    if (!paraSz && pPr) {
      const defR = Array.from(pPr.children || []).find((x) => x.localName === 'defRPr');
      const dsz = defR ? parseFloat(defR.getAttribute('sz') || '0') : 0;
      if (dsz > 0) paraSz = dsz / 100;
    }
    paras.push({ text, align, fsPt: paraSz || 0, color: paraColor, bold: paraBold, italic: paraItalic, font: paraFont });
    if (paraSz > res.fsPt) res.fsPt = paraSz;
  });
  res.text = paras.map((p) => p.text).join('\n');
  const aligned = paras.find((p) => p.align);
  res.align = aligned ? aligned.align : 'left';
  const firstStyled = paras.find((p) => p.text.trim() && (p.fsPt || p.color || p.bold || p.italic)) || paras.find((p) => p.text.trim()) || paras[0] || null;
  if (firstRun) { res.color = firstRun.color || res.color; res.bold = firstRun.bold; res.italic = firstRun.italic; res.font = firstRun.font || ''; }
  if (firstStyled) {
    if (!res.color) res.color = firstStyled.color || '';
    if (firstStyled.bold) res.bold = true;
    if (firstStyled.italic) res.italic = true;
    if (!res.font) res.font = firstStyled.font || '';
  }
  if (!res.fsPt) res.fsPt = isTitlePh ? 32 : 18;
  res.fsPt = Math.max(6, Math.min(120, res.fsPt));
  const parasOut = paras.map((p) => ({ text: p.text, align: p.align || '', fsPt: p.fsPt || 0 }));
  res.paras = parasOut;
  return res;
}
function lcPptxTextHtml(tb) {
  let paras = (tb.paras || []).slice();
  while (paras.length > 1 && !(paras[paras.length - 1].text || '').trim()) paras.pop();
  if (!paras.length) return escapeHtml(tb.text || '').replace(/\n/g, '<br>');
  if (paras.length === 1) return escapeHtml(paras[0].text || '').replace(/\n/g, '<br>');
  return paras.map((p) => {
    const al = p.align ? ` style="text-align:${p.align}"` : '';
    const t = escapeHtml(p.text || '').replace(/\n/g, '<br>');
    return `<div${al}>${t || '&nbsp;'}</div>`;
  }).join('');
}
function lcPptxTableHtml(tbl, theme) {
  const gridCols = Array.from(tbl.getElementsByTagNameNS('*', 'gridCol')).map((c) => parseFloat(c.getAttribute('w') || '0') || 0);
  const rows = Array.from(tbl.children || []).filter((c) => c.localName === 'tr');
  if (!rows.length) return { html: '', text: '', fsPt: 0 };
  const totalW = gridCols.reduce((a, b) => a + b, 0) || 0;
  let fsPt = 0, firstRun = false;
  const texts = [];
  const rowHtml = rows.map((tr) => {
    const tcs = Array.from(tr.children || []).filter((c) => c.localName === 'tc');
    const cells = tcs.map((tc) => {
      const txBody = Array.from(tc.children || []).find((c) => c.localName === 'txBody');
      const tb = lcPptxTxBodyInfo(txBody, theme, false);
      const tx = (tb.text || '').trim();
      if (tx) texts.push(tx.replace(/\s+/g, ' '));
      if (tx && !firstRun) firstRun = true;
      if (tx && tb.fsPt > fsPt) fsPt = tb.fsPt;
      const tcPr = Array.from(tc.children || []).find((c) => c.localName === 'tcPr');
      let cellStyle = `padding:3px 6px;vertical-align:middle;text-align:${tb.align || 'left'};`;
      let cellBg = '';
      if (tcPr) {
        const sf = Array.from(tcPr.children || []).find((c) => c.localName === 'solidFill');
        cellBg = lcPptxColorFromFill(sf, theme);
        const lnB = Array.from(tcPr.children || []).find((c) => c.localName === 'lnB');
        const sfB = lnB ? Array.from(lnB.children || []).find((c) => c.localName === 'solidFill') : null;
        const bc = lcPptxColorFromFill(sfB, theme);
        cellStyle += bc ? `border-bottom:1px solid ${bc};` : 'border-bottom:1px solid #d0d5dd;';
      } else {
        cellStyle += 'border-bottom:1px solid #d0d5dd;';
      }
      if (cellBg) cellStyle += `background:${cellBg};`;
      if (tb.color) cellStyle += `color:${tb.color};`;
      if (tb.bold) cellStyle += 'font-weight:700;';
      if (tb.italic) cellStyle += 'font-style:italic;';
      const cellHtml = escapeHtml(tb.text || '').replace(/\n/g, '<br>');
      return `<td style="${cellStyle}">${cellHtml || '&nbsp;'}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('');
  const colgroup = (gridCols.length && totalW > 0)
    ? '<colgroup>' + gridCols.map((w) => `<col style="width:${(w / totalW * 100).toFixed(2)}%">`).join('') + '</colgroup>'
    : '';
  const html = `<table style="border-collapse:collapse;width:100%;table-layout:fixed;">${colgroup}<tbody>${rowHtml}</tbody></table>`;
  return { html, text: texts.join(' ').slice(0, 800), fsPt: fsPt || 14 };
}
function lcPptxXfrmParse(xf) {
  if (!xf) return null;
  const off = Array.from(xf.children || []).find((c) => c.localName === 'off');
  const ext = Array.from(xf.children || []).find((c) => c.localName === 'ext');
  const chOff = Array.from(xf.children || []).find((c) => c.localName === 'chOff');
  const chExt = Array.from(xf.children || []).find((c) => c.localName === 'chExt');
  const num = (el, a) => (el ? parseFloat(el.getAttribute(a) || '0') || 0 : 0);
  const flag = (el, a) => !!el && /^(1|true)$/i.test(el.getAttribute(a) || '');
  // a:xfrm@rot is clockwise in 1/60000 deg → normalise to [0,360) rounded to 2 decimals;
  // invalid / missing / 0 / multiples of 360 → 0 (no rotation).
  const rotRaw = parseFloat(xf.getAttribute('rot') || '0');
  const rot = lcNormRotDeg(isFinite(rotRaw) ? rotRaw / 60000 : 0);
  return {
    x: num(off, 'x'), y: num(off, 'y'), w: num(ext, 'cx'), h: num(ext, 'cy'),
    chX: num(chOff, 'x'), chY: num(chOff, 'y'), chW: num(chExt, 'cx'), chH: num(chExt, 'cy'),
    hasChild: !!(chOff && chExt),
    flipH: flag(xf, 'flipH'), flipV: flag(xf, 'flipV'),
    rot,
  };
}
function lcPptxXfrmOf(containerEl) {
  if (!containerEl) return null;
  const xf = Array.from(containerEl.children || []).find((c) => c.localName === 'xfrm');
  return lcPptxXfrmParse(xf);
}
function lcPptxR2(v) { return Math.round(v * 100) / 100; }
// ---- p:grpSp group transform (& flip) & child placement ------------------------------
// A walk transform maps the current child coordinate space (group-local EMU) → slide EMU:
//   x_slide = a*x + c*y + e ,  y_slide = b*x + d*y + f    (screen coords, y down; +rot = clockwise)
// plus cumulative group scale factors kx/ky (unrotated size), the ancestor chain's net rotation
// `rot` (degrees, normalised) and net flips flipH/flipV (booleans). `pure` marks a chain with
// neither rotation nor flip anywhere; pure chains keep the legacy `dx + x*kx` geometry so a
// rot=0 / no-flip group yields payloads byte-identical to the pre-rotation implementation.
const LC_PPTX_TF_IDENTITY = { kx: 1, ky: 1, dx: 0, dy: 0, rot: 0, flipH: false, flipV: false, pure: true, a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
// p:grpSpPr/a:xfrm semantics: child coords are scaled by (w/chW, h/chH), translated by
// (x - chX*sx, y - chY*sy), then flipped about the group centre (flipH/flipV), then rotated
// clockwise by the group rot about the group centre (x+w/2, y+h/2):
//   q = C + Rg * Fg * (S*p + Tg - C)      G = Rg * Fg * Sg
// Nested groups compose (an inner group's off/ext live in the outer group's child coordinate
// space): new = ancestor ∘ group. Orientation is tracked separately from the affine:
//   O_new = O_tf * R(grot) * D(gflip):  sign = (tf.flipH XOR tf.flipV) ? -1 : 1,
//   rot_new = norm(tf.rot + sign * grot), flipH_new = tf.flipH XOR gflipH, flipV_new = tf.flipV XOR gflipV.
// Boundaries: (1) an ancestor group's NON-UNIFORM scale combined with a rotated descendant
// shears into a parallelogram in exact affine math; the free-block model has no shear, so we
// approximate with cumulative axis scale factors (kx/ky) + summed rotation angles (see
// lcPptxPlaceXfrm). (2) group flips propagate to descendants (folded into flipH/flipV + XOR);
// non-uniform group scale + flip keeps the axis-factor approximation as well.
function lcPptxGroupTransform(tf, gxf) {
  const sx = gxf.w / gxf.chW, sy = gxf.h / gxf.chH;
  const kx = tf.kx * sx, ky = tf.ky * sy;
  const tx = gxf.x - gxf.chX * sx, ty = gxf.y - gxf.chY * sy;
  const gfh = !!gxf.flipH, gfv = !!gxf.flipV;
  // Legacy fast path: no rotation and no flip anywhere in the chain (byte-identical old formula).
  if (tf.pure && !gxf.rot && !gfh && !gfv) {
    const dx = tf.dx + tf.kx * tx, dy = tf.dy + tf.ky * ty;
    return { kx, ky, dx, dy, rot: 0, flipH: false, flipV: false, pure: true, a: kx, b: 0, c: 0, d: ky, e: dx, f: dy };
  }
  // Orientation: a rotation composed after (outer) flips changes sign (D·R(θ)·D = R(-θ)).
  const sign = (tf.flipH !== tf.flipV) ? -1 : 1;
  const rot = lcNormRotDeg(tf.rot + sign * gxf.rot);
  const flipH = !!(tf.flipH !== gfh), flipV = !!(tf.flipV !== gfv);
  const fx = gfh ? -1 : 1, fy = gfv ? -1 : 1;
  const th = gxf.rot * Math.PI / 180, co = Math.cos(th), si = Math.sin(th);
  const cx = gxf.x + gxf.w / 2, cy = gxf.y + gxf.h / 2;
  // G (child → parent): Rg * Fg * Sg; Fg flips about C so the constant is C + Rg*Fg*(Tg - C)
  const sxp = fx * sx, syp = fy * sy;
  const ga = co * sxp, gb = si * sxp, gc = -si * syp, gd = co * syp;
  const ge = cx + co * fx * (tx - cx) - si * fy * (ty - cy);
  const gf = cy + si * fx * (tx - cx) + co * fy * (ty - cy);
  // A = tf (parent → slide): M = A ∘ G
  return {
    kx, ky, dx: 0, dy: 0, rot, flipH, flipV, pure: false,
    a: tf.a * ga + tf.c * gb, b: tf.b * ga + tf.d * gb,
    c: tf.a * gc + tf.c * gd, d: tf.b * gc + tf.d * gd,
    e: tf.a * ge + tf.c * gf + tf.e, f: tf.b * ge + tf.d * gf + tf.f,
  };
}
// Child a:xfrm (x,y,w,h + own rot/flips) → slide payload geometry (pt, round2) + effective
// orientation. Centre (x+w/2, y+h/2) maps through tf; x,y = mapped centre − unrotated half
// size (the DOM box translates to its unrotated top-left and rotates/flips about 50% 50% onto
// the mapped centre); w/h scale by positive cumulative group axis factors kx/ky; effective
// rotation = norm(tf.rot + signTf * own rot), net flips = tf.flip XOR own flip. Pure chains
// (no rotation/flip in the ancestor groups) keep the exact legacy dx + x*kx expression and
// payloads byte-identical to the pre-flip parser when the child has no flip.
function lcPptxPlaceXfrm(xf, tf) {
  const wEmu = xf.w * tf.kx, hEmu = xf.h * tf.ky;
  const signTf = (tf.flipH !== tf.flipV) ? -1 : 1;
  const rot = lcNormRotDeg(tf.rot + signTf * xf.rot);
  const flipH = !!(tf.flipH !== !!xf.flipH), flipV = !!(tf.flipV !== !!xf.flipV);
  let xEmu, yEmu;
  if (tf.pure) {
    xEmu = tf.dx + xf.x * tf.kx;
    yEmu = tf.dy + xf.y * tf.ky;
  } else {
    const lx = xf.x + xf.w / 2, ly = xf.y + xf.h / 2;
    xEmu = (tf.a * lx + tf.c * ly + tf.e) - wEmu / 2;
    yEmu = (tf.b * lx + tf.d * ly + tf.f) - hEmu / 2;
  }
  return {
    x: lcPptxR2(xEmu / LC_PPTX_EMU_PER_PT), y: lcPptxR2(yEmu / LC_PPTX_EMU_PER_PT),
    w: lcPptxR2(wEmu / LC_PPTX_EMU_PER_PT), h: lcPptxR2(hEmu / LC_PPTX_EMU_PER_PT), rot, flipH, flipV,
  };
}
// Common OOXML preset geometries approximated with clip-path polygons (default proportions).
// flowChartDecision maps to diamond; flowChartTerminator maps to a stadium (roundRect adj 0.5).
const LC_PPTX_CLIP_PRESETS = [
  'triangle', 'rtTriangle', 'diamond', 'parallelogram', 'trapezoid', 'pentagon', 'hexagon', 'octagon',
  'chevron', 'homePlate', 'rightArrow', 'leftArrow', 'upArrow', 'downArrow', 'plus', 'star5',
];
// a:custGeom → one closed/open sub-path sampled to a percentage polygon. Only literal numeric
// coordinates are supported (a:gdLst formulas / guide references fail closed → null, no prstGeom
// fallback). Empty a:path entries are ignored; exactly one non-empty path is required, with
// positive finite path w/h. Commands: moveTo(1 pt) starts the sole sub-path; lnTo(1 pt);
// cubicBezTo(3 pts) samples t=i/8 (8 segments); quadBezTo(2 pts) samples t=i/6 (6 segments);
// arcTo(wR/hR/stAng/swAng, 1/60000° angles) samples n=max(2,min(36,ceil(|swDeg|/15))) points;
// close ends the sub-path (any later drawing command/moveTo → null). Coordinates normalize by
// path@w/h (not the shape ext), round2, dedupe adjacent points, drop a closing duplicate of the
// first point, and reject <3 points or >400 final points.
function lcPptxCustNum(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}
function lcPptxCustPt(el) {
  if (!el) return null;
  const x = lcPptxCustNum(el.getAttribute('x'));
  const y = lcPptxCustNum(el.getAttribute('y'));
  return x == null || y == null ? null : [x, y];
}
function lcPptxCustGeomParse(cg) {
  if (!cg) return null;
  const pl = Array.from(cg.children || []).find((c) => c.localName === 'pathLst');
  if (!pl) return null;
  const nonEmpty = Array.from(pl.children || [])
    .filter((c) => c.localName === 'path' && Array.from(c.children || []).length > 0);
  if (nonEmpty.length !== 1) return null;
  const pathEl = nonEmpty[0];
  const pw = lcPptxCustNum(pathEl.getAttribute('w'));
  const ph = lcPptxCustNum(pathEl.getAttribute('h'));
  if (!(pw > 0) || !(ph > 0)) return null;
  const cmdPts = (cmd) => Array.from(cmd.children || []).filter((c) => c.localName === 'pt');
  const pts = [];
  let started = false, closed = false;
  for (const cmd of Array.from(pathEl.children || [])) {
    const ln = cmd.localName;
    if (closed) {
      if (ln === 'close') continue; // duplicate close is harmless
      return null; // drawing after close → second sub-path / illegal
    }
    if (ln === 'moveTo') {
      if (started || pts.length) return null; // repeated moveTo → multiple sub-paths
      const p = cmdPts(cmd);
      if (p.length !== 1) return null;
      const q = lcPptxCustPt(p[0]);
      if (!q) return null;
      pts.push(q); started = true;
    } else if (ln === 'lnTo') {
      if (!started || !pts.length) return null;
      const p = cmdPts(cmd);
      if (p.length !== 1) return null;
      const q = lcPptxCustPt(p[0]);
      if (!q) return null;
      pts.push(q);
    } else if (ln === 'cubicBezTo') {
      if (!started || !pts.length) return null;
      const p = cmdPts(cmd);
      if (p.length !== 3) return null;
      const q = p.map(lcPptxCustPt);
      if (q.some((v) => !v)) return null;
      const [p0, p1, p2, p3] = [pts[pts.length - 1], q[0], q[1], q[2]];
      for (let i = 1; i <= 8; i++) {
        const t = i / 8, u = 1 - t;
        pts.push([
          u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
          u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
        ]);
      }
    } else if (ln === 'quadBezTo') {
      if (!started || !pts.length) return null;
      const p = cmdPts(cmd);
      if (p.length !== 2) return null;
      const q = p.map(lcPptxCustPt);
      if (q.some((v) => !v)) return null;
      const [p0, p1, p2] = [pts[pts.length - 1], q[0], q[1]];
      for (let i = 1; i <= 6; i++) {
        const t = i / 6, u = 1 - t;
        pts.push([
          u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
          u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
        ]);
      }
    } else if (ln === 'arcTo') {
      if (!started || !pts.length) return null;
      const wR = lcPptxCustNum(cmd.getAttribute('wR'));
      const hR = lcPptxCustNum(cmd.getAttribute('hR'));
      const stAng = lcPptxCustNum(cmd.getAttribute('stAng'));
      const swAng = lcPptxCustNum(cmd.getAttribute('swAng'));
      if (wR == null || hR == null || stAng == null || swAng == null) return null;
      if (!(wR > 0) || !(hR > 0)) return null;
      const p0 = pts[pts.length - 1];
      const stRad = (stAng / 60000) * Math.PI / 180;
      const swDeg = swAng / 60000;
      const swRad = swDeg * Math.PI / 180;
      const cx = p0[0] - wR * Math.cos(stRad);
      const cy = p0[1] - hR * Math.sin(stRad);
      const n = Math.max(2, Math.min(36, Math.ceil(Math.abs(swDeg) / 15)));
      for (let i = 1; i <= n; i++) {
        const ang = stRad + swRad * i / n;
        pts.push([cx + wR * Math.cos(ang), cy + hR * Math.sin(ang)]);
      }
    } else if (ln === 'close') {
      if (!started || !pts.length) return null;
      closed = true;
    } else {
      return null;
    }
  }
  if (!pts.length) return null;
  const norm = [];
  for (const p of pts) {
    const q = [lcPptxR2((p[0] / pw) * 100), lcPptxR2((p[1] / ph) * 100)];
    const last = norm[norm.length - 1];
    if (last && last[0] === q[0] && last[1] === q[1]) continue;
    norm.push(q);
  }
  if (norm.length > 1 && norm[norm.length - 1][0] === norm[0][0] && norm[norm.length - 1][1] === norm[0][1]) norm.pop();
  if (norm.length < 3 || norm.length > 400) return null;
  return { prst: 'custom', pts: norm };
}
function lcPptxGeomParse(spPr) {
  if (!spPr) return null;
  const cg = Array.from(spPr.children || []).find((c) => c.localName === 'custGeom');
  if (cg) return lcPptxCustGeomParse(cg); // invalid custGeom → null (no prstGeom fallback)
  const pg = Array.from(spPr.children || []).find((c) => c.localName === 'prstGeom');
  if (!pg) return null;
  let prst = pg.getAttribute('prst') || '';
  if (prst === 'flowChartDecision') prst = 'diamond';
  else if (prst === 'flowChartTerminator') return { prst: 'roundRect', adj: 0.5 };
  if (prst === 'ellipse') return { prst: 'ellipse' };
  if (prst === 'roundRect') {
    let n = 16667; // OOXML default adj
    const av = Array.from(pg.children || []).find((c) => c.localName === 'avLst');
    const gd = av ? Array.from(av.children || []).find((c) => c.localName === 'gd' && (c.getAttribute('name') || '') === 'adj') : null;
    const m = gd ? /val\s+(-?\d+(?:\.\d+)?)/.exec(gd.getAttribute('fmla') || '') : null;
    if (m) { const v = parseFloat(m[1]); if (isFinite(v)) n = v; }
    const closed = Math.max(0, Math.min(50000, n));
    const frac = Math.round((closed / 100000) * 10000) / 10000;
    if (frac > 0) return { prst: 'roundRect', adj: frac };
  }
  if (LC_PPTX_CLIP_PRESETS.indexOf(prst) >= 0) return { prst };
  return null; // rect / unknown presets → no geom (plain rectangle)
}
// Gradient fill (a:gradFill). Stops resolve srgbClr/schemeClr/sysClr/prstClr with alpha:
// alpha < 5000 skipped; alpha 100000 → #RRGGBB; otherwise rgba(R, G, B, A) with A rounded to 3 decimals.
// Linear: a:lin@ang is 1/60000 deg; CSS deg = (ang/60000 + 90) mod 360 (missing a:lin → 90deg).
// Radial a:path path="circle"|"rect": center from a:fillToRect l/t/r/b (0..100000 or "N%", missing=0,
// invalid/out-of-range → whole rect falls back to 50% 50%): cx=(l+1-r)/2, cy=(t+1-b)/2, 2-decimal %.
// path="shape"/missing/unknown path → full-stop 90deg linear-gradient fallback.
// Returns { css, solid } (css = gradient(<deg>deg|circle at ...|ellipse farthest-side at ..., <all stops>)
// for >=2 valid stops, solid = single-colour fallback for 1 stop) or null when no valid stop remains.
function lcPptxGradFillRectVal(raw) {
  if (raw == null) return 0;
  const s = String(raw).trim();
  if (!s) return null;
  const pm = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/.exec(s);
  if (pm) {
    const n = parseFloat(pm[1]);
    return isFinite(n) && n >= 0 && n <= 100 ? n / 100 : null;
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = parseFloat(s);
  return isFinite(n) && n >= 0 && n <= 100000 ? n / 100000 : null;
}
function lcPptxGradFillCenter(pathEl, kids) {
  const ftr = (pathEl && pathEl.getElementsByTagNameNS && pathEl.getElementsByTagNameNS('*', 'fillToRect')[0])
    || (kids || []).find((c) => c.localName === 'fillToRect');
  if (!ftr) return [50, 50];
  const vals = ['l', 't', 'r', 'b'].map((k) => lcPptxGradFillRectVal(ftr.getAttribute(k)));
  if (vals.some((v) => v == null)) return [50, 50];
  const cx = (vals[0] + 1 - vals[2]) / 2;
  const cy = (vals[1] + 1 - vals[3]) / 2;
  const fmt = (v) => String(Math.round(v * 10000) / 100 + 0);
  return [fmt(cx), fmt(cy)];
}
function lcPptxGradFillParse(gradFill, theme) {
  if (!gradFill) return null;
  const kids = Array.from(gradFill.children || []);
  const gsLst = kids.find((c) => c.localName === 'gsLst');
  const stops = [];
  if (gsLst) {
    for (const gs of Array.from(gsLst.children || [])) {
      if (gs.localName !== 'gs') continue;
      const col = lcPptxColorFromFill(gs, theme); // alpha < 5000 (transparent) → '' → skipped
      if (!col) continue;
      let pos = parseFloat(gs.getAttribute('pos') || '0');
      if (!isFinite(pos)) pos = 0;
      pos = Math.max(0, Math.min(100000, pos));
      stops.push({ c: col, p: pos, i: stops.length });
    }
  }
  if (!stops.length) return null;
  if (stops.length === 1) return { css: '', solid: stops[0].c };
  stops.sort((a, b) => (a.p - b.p) || (a.i - b.i));
  const lin = kids.find((c) => c.localName === 'lin');
  const path = kids.find((c) => c.localName === 'path');
  const pct = (p) => (Math.round(p / 10) / 100) + '%';
  const stopText = (list) => list.map((s) => `${s.c} ${pct(s.p)}`).join(', ');
  let css = '';
  if (lin) {
    const ang = parseFloat(lin.getAttribute('ang') || '0') || 0;
    let d = (ang / 60000 + 90) % 360;
    if (d < 0) d += 360;
    const deg = Math.round(d * 100) / 100;
    css = `linear-gradient(${deg}deg, ${stopText(stops)})`;
  } else if (path) {
    const ptype = (path.getAttribute('path') || '').trim().toLowerCase();
    if (ptype === 'circle' || ptype === 'rect') {
      const [cx, cy] = lcPptxGradFillCenter(path, kids);
      const shape = ptype === 'circle' ? 'circle' : 'ellipse farthest-side';
      css = `radial-gradient(${shape} at ${cx}% ${cy}%, ${stopText(stops)})`;
    } else {
      css = `linear-gradient(90deg, ${stopText(stops)})`;
    }
  } else {
    css = `linear-gradient(90deg, ${stopText(stops)})`;
  }
  return { css, solid: '' };
}
// Natural pixel size of a data-URL image (PNG/JPEG/GIF/WebP) via Image() decode; null on failure.
function lcPptxImageSize(dataUrl) {
  return new Promise((resolve) => {
    try {
      const im = new Image();
      im.onload = () => resolve({ w: im.naturalWidth || im.width || 0, h: im.naturalHeight || im.height || 0 });
      im.onerror = () => resolve(null);
      im.src = dataUrl;
    } catch (_) { resolve(null); }
  });
}
// a:tile attribute parsing: ST_Percentage sx/sy (number/100000 or "N%" → fraction; ≤0/non-finite → 1;
// clamp 0.01..100, 4 decimals), ST_Coordinate tx/ty (EMU → pt, round 2), algn/flip whitelists.
function lcPptxTileParse(tileEl) {
  const pct = (v) => {
    if (v == null || String(v).trim() === '') return 1;
    const str = String(v).trim();
    const n = /%$/.test(str) ? parseFloat(str) / 100 : parseFloat(str) / 100000;
    if (!isFinite(n) || n <= 0) return 1;
    return Math.round(Math.max(0.01, Math.min(100, n)) * 10000) / 10000;
  };
  const emuPt = (v) => {
    const n = parseFloat(v || '0');
    return isFinite(n) ? Math.round((n / LC_PPTX_EMU_PER_PT) * 100) / 100 : 0;
  };
  const algnRaw = tileEl.getAttribute('algn') || '';
  const flipRaw = tileEl.getAttribute('flip') || '';
  return {
    sx: pct(tileEl.getAttribute('sx')), sy: pct(tileEl.getAttribute('sy')),
    tx: emuPt(tileEl.getAttribute('tx')), ty: emuPt(tileEl.getAttribute('ty')),
    algn: /^(tl|t|tr|l|ctr|r|bl|b|br)$/.test(algnRaw) ? algnRaw : 'tl',
    flip: /^(none|x|y|xy)$/.test(flipRaw) ? flipRaw : 'none',
  };
}
// Shared a:blipFill parser for p:pic and p:sp picture fills.
// a:stretch wins when both stretch and tile are present. Stretch → { src, crop, opacity }.
// tile-only → decodes the image for its natural pixel size and returns
// { src, crop?, opacity, tile:{sx,sy,tx,ty,algn,w,h,nw,nh,flip?} } with 96dpi tile-cell size
// w=round2(nw*cropW*0.75*sx), h=round2(nh*cropH*0.75*sy). Undecodable image / non-positive cell →
// { unsupported:true } (p:pic counts as skipped, p:sp falls back to solidFill/gradFill/text). null otherwise.
async function lcPptxBlipFillParse(blipFill, ctx) {
  if (!blipFill) return null;
  const kids = Array.from(blipFill.children || []);
  const tileEl = kids.find((c) => c.localName === 'tile');
  const hasTile = !!tileEl;
  const hasStretch = kids.some((c) => c.localName === 'stretch');
  const blip = blipFill.getElementsByTagNameNS('*', 'blip')[0] || kids.find((c) => c.localName === 'blip');
  const rid = blip ? lcXmlAttr(blip, 'embed') : null;
  if (!rid) return null;
  const rel = ctx.srels.get(rid);
  if (!rel || rel.external) return null;
  const mediaPath = lcNormZipPath(ctx.sdir, rel.target);
  const dataUrl = await ctx.readMediaDataUrl(mediaPath);
  if (!dataUrl) return null;
  // a:srcRect crop (ST_Percentage 1/1000 % → fraction; negatives clamp to 0; invisible crop ignored)
  let crop = null;
  const srcRect = kids.find((c) => c.localName === 'srcRect');
  if (srcRect) {
    const pct = (a) => { const v = parseFloat(srcRect.getAttribute(a) || '0'); return (isFinite(v) && v > 0) ? Math.round((v / 100000) * 10000) / 10000 : 0; };
    const cl = pct('l'), ct = pct('t'), cr = pct('r'), cb = pct('b');
    if ((cl > 0 || ct > 0 || cr > 0 || cb > 0) && (cl + cr < 0.98) && (ct + cb < 0.98)) crop = { l: cl, t: ct, r: cr, b: cb };
  }
  // a:alphaModFix (1/1000 %; 100000 = opaque)
  let opacity = 1;
  const alphaFix = blip ? Array.from(blip.children || []).find((c) => c.localName === 'alphaModFix') : null;
  if (alphaFix) {
    const amt = parseFloat(alphaFix.getAttribute('amt') || '100000');
    if (isFinite(amt)) opacity = Math.round(Math.max(0, Math.min(1, amt / 100000)) * 1000) / 1000;
  }
  if (hasTile && !hasStretch) {
    const sz = await lcPptxImageSize(dataUrl);
    if (!sz || !(sz.w > 0) || !(sz.h > 0)) return { unsupported: true };
    const ta = lcPptxTileParse(tileEl);
    const cw = 1 - (crop ? crop.l : 0) - (crop ? crop.r : 0);
    const ch = 1 - (crop ? crop.t : 0) - (crop ? crop.b : 0);
    const tw = Math.round(sz.w * cw * 0.75 * ta.sx * 100) / 100;
    const th = Math.round(sz.h * ch * 0.75 * ta.sy * 100) / 100;
    if (!(tw > 0) || !(th > 0)) return { unsupported: true };
    const tile = {
      sx: ta.sx, sy: ta.sy, tx: ta.tx, ty: ta.ty, algn: ta.algn, w: tw, h: th, nw: sz.w, nh: sz.h,
      ...(ta.flip !== 'none' ? { flip: ta.flip } : {}),
    };
    return { src: dataUrl, ...(crop ? { crop } : {}), opacity, tile };
  }
  return { src: dataUrl, crop, opacity };
}

async function lcPptxWalkSpTree(treeEl, tf, ctx, out) {
  for (const el of Array.from(treeEl.children || [])) {
    const ln = el.localName;
    if (ln === 'nvGrpSpPr' || ln === 'grpSpPr') continue;
    if (ln === 'AlternateContent') {
      const pick = Array.from(el.children || []).find((c) => c.localName === 'Choice') || Array.from(el.children || []).find((c) => c.localName === 'Fallback');
      if (pick) await lcPptxWalkSpTree(pick, tf, ctx, out);
      continue;
    }
    if (ln === 'grpSp') {
      const gspPr = Array.from(el.children || []).find((c) => c.localName === 'grpSpPr');
      const gxf = lcPptxXfrmOf(gspPr);
      let ctf = tf;
      if (gxf) {
        if (!(gxf.w > 0 && gxf.h > 0 && gxf.chW > 0 && gxf.chH > 0 && gxf.hasChild)) { out.skipped++; continue; }
        ctf = lcPptxGroupTransform(tf, gxf);
      }
      await lcPptxWalkSpTree(el, ctf, ctx, out);
      continue;
    }
    if (ln === 'cxnSp') { out.skipped++; continue; }
    if (ln === 'sp') {
      const spPr = Array.from(el.children || []).find((c) => c.localName === 'spPr');
      const xf = lcPptxXfrmOf(spPr);
      if (!xf || !(xf.w > 0) || !(xf.h > 0)) { out.skipped++; continue; }
      const pg = lcPptxPlaceXfrm(xf, tf);
      if (pg.w < 0.5 || pg.h < 0.5) continue;
      const sf = spPr ? Array.from(spPr.children || []).find((c) => c.localName === 'solidFill') : null;
      const fillCol = lcPptxColorFromFill(sf, ctx.theme);
      // a:gradFill (linear): used as text background when there is no solidFill, or as the fill of a
      // no-text, no-solidFill, no-blipFill shape. solidFill keeps priority.
      const gradEl = spPr ? Array.from(spPr.children || []).find((c) => c.localName === 'gradFill') : null;
      const gradBgOf = () => { if (!gradEl) return ''; const g = lcPptxGradFillParse(gradEl, ctx.theme); return g ? (g.css || g.solid || '') : ''; };
      const txBody = Array.from(el.children || []).find((c) => c.localName === 'txBody');
      const nvSpPr = Array.from(el.children || []).find((c) => c.localName === 'nvSpPr');
      let isTitlePh = false;
      if (nvSpPr) {
        const nvPr = Array.from(nvSpPr.children || []).find((c) => c.localName === 'nvPr');
        if (nvPr) {
          const ph = Array.from(nvPr.children || []).find((c) => c.localName === 'ph');
          if (ph && /^(title|ctrTitle)$/.test(ph.getAttribute('type') || '')) isTitlePh = true;
        }
      }
      const tb = lcPptxTxBodyInfo(txBody, ctx.theme, isTitlePh);
      const txt = (tb.text || '').trim();
      // p:sp picture fill (a:blipFill stretch or tile-only) is parsed once for both text and no-text
      // shapes. a valid blipFill is the shape fill (wins over solidFill/gradFill); a null/unsupported
      // one falls back completely to the old text bg logic / no-text fill path.
      const spBfEl = spPr ? Array.from(spPr.children || []).find((c) => c.localName === 'blipFill') : null;
      const spBf = spBfEl ? await lcPptxBlipFillParse(spBfEl, ctx) : null;
      const geom = lcPptxGeomParse(spPr);
      if (txt) {
        let imgFill = null;
        if (spBf && !spBf.unsupported && spBf.src) {
          imgFill = { src: spBf.src };
          if (spBf.crop) imgFill.crop = spBf.crop;
          if (typeof spBf.opacity === 'number' && spBf.opacity < 0.999) imgFill.opacity = spBf.opacity;
          if (spBf.tile) imgFill.tile = spBf.tile;
          if (geom) imgFill.geom = geom;
        }
        const textBg = imgFill ? '' : (fillCol || gradBgOf());
        const textBgGeom = (!imgFill && textBg && geom) ? geom : null;
        out.shapes.push({
          kind: 'text', x: pg.x, y: pg.y, w: pg.w, h: pg.h,
          text: tb.text, html: lcPptxTextHtml(tb), fsPt: tb.fsPt,
          color: tb.color || '', bold: !!tb.bold, italic: !!tb.italic, align: tb.align || 'left',
          font: tb.font || '', ...(textBg ? { bg: textBg } : {}),
          ...(textBgGeom ? { bgGeom: textBgGeom, bgGeomW: pg.w, bgGeomH: pg.h } : {}),
          ...(imgFill ? { imgFill } : {}), ...(isTitlePh ? { isTitle: true } : {}),
          ...(pg.rot ? { rot: pg.rot } : {}), ...(pg.flipH ? { flipH: true } : {}), ...(pg.flipV ? { flipV: true } : {}),
        });
      } else {
        if (spBf && !spBf.unsupported && spBf.src) {
          out.shapes.push({
            kind: 'img', x: pg.x, y: pg.y, w: pg.w, h: pg.h, src: spBf.src,
            ...(spBf.crop ? { crop: spBf.crop } : {}), ...(pg.flipH ? { flipH: true } : {}), ...(pg.flipV ? { flipV: true } : {}),
            ...(spBf.opacity < 0.999 ? { opacity: spBf.opacity } : {}), ...(geom ? { geom } : {}),
            ...(spBf.tile ? { tile: spBf.tile } : {}), ...(pg.rot ? { rot: pg.rot } : {}),
          });
        } else if (fillCol) {
          out.shapes.push({ kind: 'fill', x: pg.x, y: pg.y, w: pg.w, h: pg.h, bg: fillCol, ...(geom ? { geom } : {}), ...(pg.rot ? { rot: pg.rot } : {}), ...(pg.flipH ? { flipH: true } : {}), ...(pg.flipV ? { flipV: true } : {}) });
        } else {
          const gb = gradBgOf();
          if (gb) out.shapes.push({ kind: 'fill', x: pg.x, y: pg.y, w: pg.w, h: pg.h, bg: gb, ...(geom ? { geom } : {}), ...(pg.rot ? { rot: pg.rot } : {}), ...(pg.flipH ? { flipH: true } : {}), ...(pg.flipV ? { flipV: true } : {}) });
        }
      }
      // empty shape (no text, no visible fill) → no block
      continue;
    }
    if (ln === 'pic') {
      const spPr = Array.from(el.children || []).find((c) => c.localName === 'spPr');
      const xf = lcPptxXfrmOf(spPr);
      if (!xf || !(xf.w > 0) || !(xf.h > 0)) { out.skipped++; continue; }
      const blipFill = Array.from(el.children || []).find((c) => c.localName === 'blipFill');
      const bf = await lcPptxBlipFillParse(blipFill, ctx);
      if (!bf || bf.unsupported || !bf.src) { out.skipped++; continue; } // unsupported tile / undecodable media
      const pg = lcPptxPlaceXfrm(xf, tf);
      if (pg.w < 0.5 || pg.h < 0.5) continue;
      const geom = lcPptxGeomParse(spPr);
      out.shapes.push({
        kind: 'img', x: pg.x, y: pg.y, w: pg.w, h: pg.h, src: bf.src,
        ...(bf.crop ? { crop: bf.crop } : {}), ...(pg.flipH ? { flipH: true } : {}), ...(pg.flipV ? { flipV: true } : {}),
        ...(bf.opacity < 0.999 ? { opacity: bf.opacity } : {}), ...(geom ? { geom } : {}),
        ...(bf.tile ? { tile: bf.tile } : {}), ...(pg.rot ? { rot: pg.rot } : {}),
      });
      continue;
    }
    if (ln === 'graphicFrame') {
      const xfEl = Array.from(el.children || []).find((c) => c.localName === 'xfrm');
      const xf = lcPptxXfrmParse(xfEl);
      const tbl = el.getElementsByTagNameNS('*', 'tbl')[0];
      if (!tbl || !xf || !(xf.w > 0) || !(xf.h > 0)) { out.skipped++; continue; } // chart / SmartArt / OLE
      const info = lcPptxTableHtml(tbl, ctx.theme);
      if (!info.html) { out.skipped++; continue; }
      const pg = lcPptxPlaceXfrm(xf, tf);
      out.shapes.push({ kind: 'table', x: pg.x, y: pg.y, w: pg.w, h: pg.h, html: info.html, text: info.text, fsPt: info.fsPt, ...(pg.rot ? { rot: pg.rot } : {}), ...(pg.flipH ? { flipH: true } : {}), ...(pg.flipV ? { flipV: true } : {}) });
      continue;
    }
  }
}
async function lcPptxParseSlide(sdoc, ctx) {
  const out = { shapes: [], skipped: 0, bg: '' };
  const cSld = sdoc.getElementsByTagNameNS('*', 'cSld')[0];
  if (cSld) {
    const bg = Array.from(cSld.children || []).find((c) => c.localName === 'bg');
    if (bg) {
      const bgPr = Array.from(bg.children || []).find((c) => c.localName === 'bgPr');
      const bgRef = Array.from(bg.children || []).find((c) => c.localName === 'bgRef');
      if (bgPr) {
        const sf = Array.from(bgPr.children || []).find((c) => c.localName === 'solidFill');
        let col = lcPptxColorFromFill(sf, ctx.theme);
        if (!col) {
          const grad = Array.from(bgPr.children || []).find((c) => c.localName === 'gradFill');
          if (grad) {
            const g = lcPptxGradFillParse(grad, ctx.theme);
            if (g) col = g.css || g.solid || '';
          }
        }
        if (col) out.bg = col;
      } else if (bgRef) {
        const col = lcPptxColorFromFill(bgRef, ctx.theme);
        if (col) out.bg = col;
      }
    }
  }
  const spTree = sdoc.getElementsByTagNameNS('*', 'spTree')[0];
  if (!spTree) throw new Error('slide 缺少 p:spTree');
  await lcPptxWalkSpTree(spTree, LC_PPTX_TF_IDENTITY, ctx, out);
  return out;
}

// Pure-browser PPTX parser. input: Uint8Array | ArrayBuffer.
// Returns { slides:[{index,title,text,bg,shapes,skipped,error?}], count, sizePt:{w,h}, size }.
async function parsePptxBytes(input) {
  let u8;
  if (input instanceof Uint8Array) u8 = input;
  else if (input instanceof ArrayBuffer) u8 = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) u8 = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else throw new Error('pptx: 需要 Uint8Array 或 ArrayBuffer');
  const dir = lcZipDirectory(u8);
  if (!dir.entries.has('ppt/presentation.xml')) throw new Error('pptx: 缺少 ppt/presentation.xml（不是有效的 PowerPoint 文件）');
  const presDoc = lcXmlParse(await lcZipText(u8, dir, 'ppt/presentation.xml'), 'ppt/presentation.xml');
  const sldSz = presDoc.getElementsByTagNameNS('*', 'sldSz')[0];
  let cx = sldSz ? parseFloat(sldSz.getAttribute('cx') || '0') || 0 : 0;
  let cy = sldSz ? parseFloat(sldSz.getAttribute('cy') || '0') || 0 : 0;
  if (!(cx > 0 && cy > 0)) { cx = 12192000; cy = 6858000; }
  const sizePt = { w: cx / LC_PPTX_EMU_PER_PT, h: cy / LC_PPTX_EMU_PER_PT };
  let presRels = new Map();
  if (dir.entries.has('ppt/_rels/presentation.xml.rels')) {
    presRels = lcParseRelsXml(await lcZipText(u8, dir, 'ppt/_rels/presentation.xml.rels'));
  }
  let theme = null;
  try {
    const themeEntry = Array.from(dir.entries.keys()).find((k) => /^ppt\/theme\/theme\d+\.xml$/i.test(k));
    if (themeEntry) theme = lcPptxThemeColors(await lcZipText(u8, dir, themeEntry));
  } catch (_) {}
  const slidePaths = [];
  const seen = new Set();
  for (const sidEl of Array.from(presDoc.getElementsByTagNameNS('*', 'sldId'))) {
    const rid = lcXmlAttr(sidEl, 'id');
    if (!rid) continue;
    const rel = presRels.get(rid);
    if (!rel || rel.external) continue;
    const p = lcNormZipPath('ppt', rel.target);
    if (!dir.entries.has(p) || seen.has(p)) continue;
    seen.add(p);
    slidePaths.push(p);
  }
  if (!slidePaths.length) {
    const fallback = Array.from(dir.entries.keys())
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => parseInt(/(\d+)\.xml$/.exec(a)[1], 10) - parseInt(/(\d+)\.xml$/.exec(b)[1], 10));
    slidePaths.push(...fallback);
  }
  if (!slidePaths.length) throw new Error('pptx: 未找到任何幻灯片（ppt/slides/*.xml）');
  const mediaCache = new Map();
  const readMediaDataUrl = async (path) => {
    if (mediaCache.has(path)) return mediaCache.get(path);
    const m = /\.([a-z0-9]+)$/i.exec(path || '');
    const mime = m ? (LC_PPTX_MIME[m[1].toLowerCase()] || '') : '';
    let out = '';
    if (mime && dir.entries.has(path)) {
      try {
        const bytes = await lcZipRead(u8, dir, path);
        let bin = '';
        const CH = 0x8000;
        for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
        out = `data:${mime};base64,` + btoa(bin);
      } catch (_) { out = ''; }
    }
    mediaCache.set(path, out);
    return out;
  };
  const slides = [];
  for (let si = 0; si < slidePaths.length; si++) {
    const sp = slidePaths[si];
    try {
      const sdoc = lcXmlParse(await lcZipText(u8, dir, sp), sp);
      const sdir = sp.replace(/[^/]+$/, '');
      const srelPath = sdir + '_rels/' + sp.slice(sdir.length) + '.rels';
      let srels = new Map();
      if (dir.entries.has(srelPath)) srels = lcParseRelsXml(await lcZipText(u8, dir, srelPath));
      const sh = await lcPptxParseSlide(sdoc, { u8, dir, srels, sdir, theme, readMediaDataUrl, sizePt });
      const texts = sh.shapes.filter((s) => s.kind === 'text' && s.text && s.text.trim());
      // Title = title placeholder if present, else the first non-trivial text shape (skip bare
      // page-number fields like "2"), else the first text shape, else 第 N 页.
      const normTxt = (s) => s.text.replace(/\s+/g, ' ').trim();
      const titleShape = texts.find((s) => s.isTitle && normTxt(s)) || texts.find((s) => normTxt(s).length >= 4) || texts[0];
      const titleSrc = titleShape ? normTxt(titleShape) : '';
      slides.push({
        index: si,
        path: sp,
        title: titleSrc ? titleSrc.slice(0, 24) : `第 ${si + 1} 页`,
        text: texts.map((s) => s.text.trim()).join('\n').slice(0, 1200),
        bg: sh.bg || '',
        shapes: sh.shapes,
        skipped: sh.skipped || 0,
      });
    } catch (err) {
      slides.push({ index: si, path: sp, title: `第 ${si + 1} 页`, text: '', bg: '', shapes: [], skipped: 0, error: String((err && err.message) || err) });
    }
  }
  return {
    slides,
    count: slides.length,
    sizePt: { w: Math.round(sizePt.w * 100) / 100, h: Math.round(sizePt.h * 100) / 100 },
    size: u8.length,
  };
}

// Shared placement: put a list of shape payloads (x/y/w/h in source pt) onto a fresh page.
// opts: { title, srcW, srcH, originX, originY, bg, reason, kind, flowHtml, batch }
//   - batch:true → caller owns history/save/toast (returns {sid, blocks});
//   - otherwise saves one history entry, shows the page, toasts with undo, returns sid.
const LC_GEOM_POLY = {
  triangle: '50% 0%, 100% 100%, 0% 100%',
  rtTriangle: '0% 0%, 0% 100%, 100% 100%',
  diamond: '50% 0%, 100% 50%, 50% 100%, 0% 50%',
  parallelogram: '25% 0%, 100% 0%, 75% 100%, 0% 100%',
  trapezoid: '25% 0%, 75% 0%, 100% 100%, 0% 100%',
  pentagon: '50% 0%, 100% 38%, 82% 100%, 18% 100%, 0% 38%',
  hexagon: '25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%',
  octagon: '30% 0%, 70% 0%, 100% 30%, 100% 70%, 70% 100%, 30% 100%, 0% 70%, 0% 30%',
  chevron: '0% 0%, 75% 0%, 100% 50%, 75% 100%, 0% 100%, 25% 50%',
  homePlate: '0% 0%, 75% 0%, 100% 50%, 75% 100%, 0% 100%',
  rightArrow: '0% 30%, 65% 30%, 65% 0%, 100% 50%, 65% 100%, 65% 70%, 0% 70%',
  leftArrow: '100% 30%, 35% 30%, 35% 0%, 0% 50%, 35% 100%, 35% 70%, 100% 70%',
  upArrow: '30% 100%, 30% 35%, 0% 35%, 50% 0%, 100% 35%, 70% 35%, 70% 100%',
  downArrow: '30% 0%, 30% 65%, 0% 65%, 50% 100%, 100% 65%, 70% 65%, 70% 0%',
  plus: '35% 0%, 65% 0%, 65% 35%, 100% 35%, 100% 65%, 65% 65%, 65% 100%, 35% 100%, 35% 65%, 0% 65%, 0% 35%, 35% 35%',
  star5: '50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%',
};
let lcTilePatSeq = 0;
// a:tile alignment → fractional anchor within the shape: l/ctr/r → 0/0.5/1, t/ctr/b → 0/0.5/1
// (single-letter 't'/'b' centers horizontally, 'l'/'r' centers vertically; unknown → tl).
function lcTileAlign(algn) {
  const a = /^(tl|t|tr|l|ctr|r|bl|b|br)$/.test(algn || '') ? algn : 'tl';
  const ax = (a === 'l' || a === 'tl' || a === 'bl') ? 0 : (a === 'r' || a === 'tr' || a === 'br') ? 1 : 0.5;
  const ay = (a === 't' || a === 'tl' || a === 'tr') ? 0 : (a === 'b' || a === 'bl' || a === 'br') ? 1 : 0.5;
  return { ax, ay };
}
// Inline SVG tile pattern for a:blipFill a:tile shape. Uses viewBox = source pt box so the pattern
// cell (tile.w × tile.h pt at 96dpi) scales with the shape. flip x/y/xy doubles the cell and draws
// mirrored copies via <g transform="translate(...) scale(±1,±1)">. crop draws each tile inside a
// nested <svg viewBox="cx cy cw ch"> so only the srcRect region is stretched into tile.w × tile.h.
function lcTileSvgContent(p, src, useOp, op, geomCss) {
  const tile = p.tile;
  const fmt = (n) => String(Math.round(n * 1000) / 1000);
  const tw = +tile.w, th = +tile.h;
  const nw = +tile.nw > 0 ? +tile.nw : tw, nh = +tile.nh > 0 ? +tile.nh : th;
  const { ax, ay } = lcTileAlign(tile.algn);
  const ttx = isFinite(+tile.tx) ? +tile.tx : 0, tty = isFinite(+tile.ty) ? +tile.ty : 0;
  const ogx = Math.round((ax * (p.w - tw) + ttx) * 1000) / 1000;
  const ogy = Math.round((ay * (p.h - th) + tty) * 1000) / 1000;
  const cr = p.crop && typeof p.crop === 'object' ? p.crop : null;
  const cL = cr ? Math.max(0, Math.min(1, +cr.l || 0)) : 0, cT = cr ? Math.max(0, Math.min(1, +cr.t || 0)) : 0;
  const cR = cr ? Math.max(0, Math.min(1, +cr.r || 0)) : 0, cB = cr ? Math.max(0, Math.min(1, +cr.b || 0)) : 0;
  const vw = 1 - cL - cR, vh = 1 - cT - cB;
  const useCrop = !!cr && vw > 0.02 && vh > 0.02;
  const eSrc = escapeHtml(src);
  const draw = () => useCrop
    ? `<svg x="0" y="0" width="${fmt(tw)}" height="${fmt(th)}" viewBox="${fmt(cL * nw)} ${fmt(cT * nh)} ${fmt(vw * nw)} ${fmt(vh * nh)}" preserveAspectRatio="none"><image href="${eSrc}" x="0" y="0" width="${fmt(nw)}" height="${fmt(nh)}" preserveAspectRatio="none"/></svg>`
    : `<image href="${eSrc}" x="0" y="0" width="${fmt(tw)}" height="${fmt(th)}" preserveAspectRatio="none"/>`;
  const tf = tile.flip === 'x' || tile.flip === 'y' || tile.flip === 'xy' ? tile.flip : 'none';
  const cellW = tw * (tf === 'x' || tf === 'xy' ? 2 : 1);
  const cellH = th * (tf === 'y' || tf === 'xy' ? 2 : 1);
  let body = draw();
  if (tf !== 'none') {
    const parts = [draw()];
    if (tf === 'x' || tf === 'xy') parts.push(`<g transform="translate(${fmt(2 * tw)} 0) scale(-1,1)">${draw()}</g>`);
    if (tf === 'y' || tf === 'xy') parts.push(`<g transform="translate(0 ${fmt(2 * th)}) scale(1,-1)">${draw()}</g>`);
    if (tf === 'xy') parts.push(`<g transform="translate(${fmt(2 * tw)} ${fmt(2 * th)}) scale(-1,-1)">${draw()}</g>`);
    body = parts.join('');
  }
  const pid = 'lctp' + (++lcTilePatSeq);
  const opCss = useOp ? `opacity:${op.toFixed(3)};` : '';
  return `<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;${geomCss}"><svg class="lc-tile" width="100%" height="100%" viewBox="0 0 ${fmt(p.w)} ${fmt(p.h)}" preserveAspectRatio="none" style="width:100%;height:100%;display:block;${opCss}"><defs><pattern id="${pid}" patternUnits="userSpaceOnUse" width="${fmt(cellW)}" height="${fmt(cellH)}" x="${fmt(ogx)}" y="${fmt(ogy)}">${body}</pattern></defs><rect width="100%" height="100%" fill="url(#${pid})"/></svg></div>`;
}
function lcGeomCss(geom, w, h) {
  if (!geom || typeof geom !== 'object') return '';
  if (geom.prst === 'css') return lcPortableGeomCssSafe(geom.css || '');
  if (geom.prst === 'ellipse') return 'border-radius:50%;';
  if (geom.prst === 'roundRect') {
    const adj = Math.max(0, Math.min(0.5, +geom.adj || 0));
    const w0 = +w || 0, h0 = +h || 0;
    if (adj > 0 && w0 > 0 && h0 > 0) {
      const rad = adj * Math.min(w0, h0);
      return `border-radius:${(rad / w0 * 100).toFixed(3)}% / ${(rad / h0 * 100).toFixed(3)}%;`;
    }
    return '';
  }
  if (geom.prst === 'custom') {
    const pts = geom.pts;
    if (!Array.isArray(pts) || pts.length < 3) return '';
    for (const pt of pts) {
      if (!Array.isArray(pt) || pt.length < 2) return '';
      const x = pt[0], y = pt[1];
      if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) return '';
    }
    return `clip-path:polygon(${pts.map(([x, y]) => `${x}% ${y}%`).join(', ')});`;
  }
  if (Object.prototype.hasOwnProperty.call(LC_GEOM_POLY, geom.prst)) return `clip-path:polygon(${LC_GEOM_POLY[geom.prst]});`;
  return '';
}
// Shared picture-fill / img content markup: p carries { crop, opacity, geom, tile, w, h }
// (w/h are source pt box for tile viewBox + geom percentages; img blocks pass their parsed shape
// payload, text imgFill blocks pass the preserved source pt box). Exact legacy markup for plain img.
function lcImgPayloadContentHtml(p, src) {
  const cr = p.crop && typeof p.crop === 'object' ? p.crop : null;
  const cL = cr ? Math.max(0, Math.min(1, +cr.l || 0)) : 0, cT = cr ? Math.max(0, Math.min(1, +cr.t || 0)) : 0;
  const cR = cr ? Math.max(0, Math.min(1, +cr.r || 0)) : 0, cB = cr ? Math.max(0, Math.min(1, +cr.b || 0)) : 0;
  const vw = 1 - cL - cR, vh = 1 - cT - cB;
  const useCrop = !!cr && vw > 0.02 && vh > 0.02;
  const op = (typeof p.opacity === 'number' && isFinite(p.opacity)) ? Math.max(0, Math.min(1, p.opacity)) : 1;
  const useOp = op < 0.999;
  const geomCss = lcGeomCss(p.geom, p.w, p.h);
  const tileOk = p.tile && typeof p.tile === 'object' && +p.tile.w > 0 && +p.tile.h > 0;
  if (tileOk) return lcTileSvgContent(p, src, useOp, op, geomCss);
  if (!useCrop && !useOp && !geomCss) {
    return `<img src="${escapeHtml(src)}" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">`;
  }
  const f3 = (n) => n.toFixed(3);
  const imgStyle = useCrop
    ? `position:absolute;width:${f3(100 / vw)}%;height:${f3(100 / vh)}%;left:${f3(-(cL / vw) * 100)}%;top:${f3(-(cT / vh) * 100)}%;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent;display:block;object-fit:fill`
    : `width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent`;
  const opCss = useOp ? `;opacity:${f3(op)}` : '';
  return `<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;${geomCss}"><img src="${escapeHtml(src)}" style="${imgStyle}${opCss};" alt=""></div>`;
}
// ImgFill layer for text blocks: imgFill keeps only {src,crop,opacity,tile,geom} in the model; the
// optional source pt box (imgFillW/imgFillH) rides on the block model so tile viewBox/origins/cells
// and roundRect aspect match a same-source `kind:'img'` block at render/reload time.
function lcBlockImgFillBox(model) {
  const w = model && typeof model.imgFillW === 'number' && model.imgFillW > 0 ? model.imgFillW : (model && +model.w > 0 ? +model.w : 1);
  const h = model && typeof model.imgFillH === 'number' && model.imgFillH > 0 ? model.imgFillH : (model && +model.h > 0 ? +model.h : 1);
  return { w, h };
}
function lcBlockImgFillHtml(model) {
  const f = model && model.imgFill;
  if (!f || typeof f !== 'object') return '';
  const src = f.src || '';
  if (!/^(data:|https?:|blob:)/i.test(src)) return '';
  const box = lcBlockImgFillBox(model);
  return lcImgPayloadContentHtml({ src, crop: f.crop, opacity: f.opacity, tile: f.tile, geom: f.geom, w: box.w, h: box.h }, src);
}
function lcBlockImgFillKey(model) {
  const f = model && model.imgFill;
  if (!f || typeof f !== 'object' || !/^(data:|https?:|blob:)/i.test(f.src || '')) return '';
  const box = lcBlockImgFillBox(model);
  return box.w + 'x' + box.h + '|' + JSON.stringify(f);
}
// Shape geometry background for text blocks with solidFill/gradFill: model.bgGeom (+ source pt box
// bgGeomW/bgGeomH, same parity as imgFillW/imgFillH) renders as a separate layer so clip-path /
// border-radius clips only the background, never the editable text. Missing/invalid geometry
// falls back to a plain rectangular layer; no bgGeom keeps the legacy content background markup.
function lcBlockBgGeomBox(model) {
  const w = model && typeof model.bgGeomW === 'number' && model.bgGeomW > 0 ? model.bgGeomW : (model && +model.w > 0 ? +model.w : 1);
  const h = model && typeof model.bgGeomH === 'number' && model.bgGeomH > 0 ? model.bgGeomH : (model && +model.h > 0 ? +model.h : 1);
  return { w, h };
}
function lcBlockBgGeomHtml(model) {
  if (!model || !model.bgGeom || typeof model.bgGeom !== 'object') return '';
  const bg = String(model.bg == null ? '' : model.bg);
  if (!bg || !lcSafeInlineBackground(bg)) return '';
  const box = lcBlockBgGeomBox(model);
  const geomCss = lcGeomCss(model.bgGeom, box.w, box.h);
  return `<div style="width:100%;height:100%;background:${escapeHtml(bg)};${geomCss}"></div>`;
}
function lcBlockBgGeomKey(model) {
  if (!model || !model.bgGeom || typeof model.bgGeom !== 'object') return '';
  const bg = String(model.bg == null ? '' : model.bg);
  if (!bg || !lcSafeInlineBackground(bg)) return '';
  const box = lcBlockBgGeomBox(model);
  let g = '';
  try { g = JSON.stringify(model.bgGeom); } catch (_) { return ''; }
  return 'bgg|' + box.w + 'x' + box.h + '|' + bg + '|' + g;
}
function lcBlockTextBgHtml(model) {
  const fillHtml = lcBlockImgFillHtml(model);
  if (fillHtml) return fillHtml;
  return lcBlockBgGeomHtml(model);
}
function pasteShapeListAsNewSlide(shapes, opts) {
  opts = opts || {};
  const title = opts.title || '粘贴的幻灯片';
  const node = createPastedSlideSkeleton(title);
  const sid = 'n' + (++uid).toString(36);
  const patch = { title };
  if (opts.notes && typeof opts.notes === 'object') {
    try { patch.notes = JSON.parse(JSON.stringify(opts.notes)); } catch (_) {}
  }
  if (opts.layout) patch.layout = opts.layout;
  if (opts.knobs && typeof opts.knobs === 'object') {
    try { patch.knobs = JSON.parse(JSON.stringify(opts.knobs)); } catch (_) {}
  }
  const hasBg = !!(opts.bg && /color|gradient|rgb|#/.test(opts.bg));
  if (hasBg && !isFixedStageDeck()) { node.style.background = opts.bg; }
  const prevSup = suppressHistory; suppressHistory = true;
  let atIdx = -1;
  const list = (shapes || []).filter(Boolean);
  // Normalized whole-page layout (shapes mapped from srcW×srcH onto the slide box, equivalent
  // to a PowerPoint 16:9 page): mark the page so updateStage keeps fit=1 — rotated/cropped
  // shapes bleeding past the page edge are clipped like PowerPoint, never fit-zoomed. The
  // marker rides on the slide node, so store.created / undo / duplicate / reload all keep it.
  if (list.length >= 1 && opts.srcW && opts.srcH) node.dataset.lcPageFit = '1';
  try {
    atIdx = registerImportedSlide(node, sid, patch, editIdx + 1);
    const slide = liveSlides()[atIdx];
    // Fixed-stage themes paint the page via .stage-canvas; apply the parsed slide background there.
    if (hasBg && isFixedStageDeck(slide)) { const cv = slide.querySelector('.stage-canvas'); if (cv) cv.style.background = opts.bg; }
    // Flow themes pad slides for text. Zeroing the padding on an imported full-slide page keeps
    // contentNeed <= avail (fit-zoom stays 1) so the normalized placement below stays 1:1 with
    // the slide box; with padding intact the fit-zoom shrank/offset every pasted block.
    if (!isFixedStageDeck(slide)) { slide.style.padding = '0'; updateStage(); }
    const sr = slideCanvasScreenRect(slide);
    const sc = slideLocalScale(slide) || 1;
    const srcW = opts.srcW, srcH = opts.srcH, ox = opts.originX || 0, oy = opts.originY || 0;
    if (list.length >= 1 && srcW && srcH) {
      let skippedImgs = 0;
      list.forEach((p) => {
        const nx = (p.x - ox) / srcW, ny = (p.y - oy) / srcH, nw = p.w / srcW, nh = p.h / srcH;
        if (!(nw >= 0.01) || !(nh >= 0.005)) return;
        const kind = p.kind || 'text';
        let content = '', fixedH = false, imgFill = null, rawBgGeom = null;
        const fxCss = lcPortableFxCss(p.fx, (sr.w / srcW) / sc);
        if (kind === 'img') {
          const src = p.src || p.imgSrc || '';
          if (/^(data:|https?:|blob:)/i.test(src)) {
            // Shape flips (p.flipH/p.flipV) are NOT written on the inner wrapper: they live on the
            // free-block model and apply via the `.edit-block` outer transform (single source of truth
            // for render / drag / resize / copy / undo / reload / Office HTML). a:tile@flip pattern
            // mirroring inside lcTileSvgContent is unrelated and stays.
            // a:tile picture fill → inline SVG pattern (invalid tile w/h falls back to the plain img path).
            content = lcImgPayloadContentHtml(p, src);
            if (fxCss) content = `<div style="width:100%;height:100%;${fxCss}">${content}</div>`;
            fixedH = true;
          } else { skippedImgs++; return; }
        } else if (kind === 'fill') {
          const geomCss = lcGeomCss(p.geom, p.w, p.h);
          if (fxCss) {
            content = geomCss
              ? `<div style="width:100%;height:100%;background:${escapeHtml(p.bg || '#ffffff')};${geomCss}${fxCss}"></div>`
              : `<div style="width:100%;height:100%;background:${escapeHtml(p.bg || '#ffffff')};border-radius:2px;${fxCss}"></div>`;
          } else {
            content = geomCss
              ? `<div style="width:100%;height:100%;background:${escapeHtml(p.bg || '#ffffff')};${geomCss}"></div>`
              : `<div style="width:100%;height:100%;background:${escapeHtml(p.bg || '#ffffff')};border-radius:2px"></div>`;
          }
          fixedH = true;
        } else if (kind === 'table') {
          // Portable table snapshots carry fontFamily/lineHeight and need the same normalized
          // fs scaling as text; legacy PPTX table shapes (no fontFamily) keep the exact old markup.
          let tStyle;
          if (p.fontFamily || p.lineHeight) {
            const tFs = Math.max(12, Math.round((p.fsPt || 18) * (sr.w / srcW) / sc));
            const tLh = p.lineHeight ? String(p.lineHeight) : '1.3';
            const tFam = p.fontFamily ? `font-family:${cssFontFamily(p.fontFamily)};` : '';
            tStyle = `font-size:${tFs}px;line-height:${tLh};${tFam}`;
          } else {
            tStyle = `font-size:${Math.max(10, Math.round((p.fsPt || 18) * 1.333))}px;line-height:1.3`;
          }
          content = `<div style="${tStyle}${fxCss}">${p.html || ''}</div>`;
          if (p.fixedH) fixedH = true;
        } else {
          const fsLocal = Math.max(12, Math.round((p.fsPt || 18) * (sr.w / srcW) / sc));
          const rawFill = (p.imgFill && typeof p.imgFill === 'object' && /^(data:|https?:|blob:)/i.test(p.imgFill.src || '')) ? JSON.parse(JSON.stringify(p.imgFill)) : null;
          imgFill = rawFill;
          rawBgGeom = null;
          if (!imgFill && p.bg && p.bgGeom && typeof p.bgGeom === 'object') {
            try { rawBgGeom = JSON.parse(JSON.stringify(p.bgGeom)); } catch (_) { rawBgGeom = null; }
          }
          const hasBgGeom = !!rawBgGeom;
          const bgCss = (!imgFill && !hasBgGeom && p.bg) ? 'background:' + p.bg + ';' : '';
          const lhCss = p.lineHeight ? 'line-height:' + p.lineHeight + ';' : 'line-height:1.28;';
          const tFamCss = p.fontFamily ? 'font-family:' + cssFontFamily(p.fontFamily) + ';' : '';
          const wsCss = p.whiteSpace ? 'white-space:' + p.whiteSpace + ';' : '';
          content = `<div style="font-size:${fsLocal}px;${lhCss}${p.color ? 'color:' + p.color + ';' : ''}${p.bold ? 'font-weight:700;' : ''}${p.italic ? 'font-style:italic;' : ''}${tFamCss}${wsCss}${bgCss}text-align:${p.align || 'left'};${fxCss}">${p.html || escapeHtml(p.text || '')}</div>`;
          if (imgFill || hasBgGeom || p.fixedH) fixedH = true;
        }
        const wScreen = Math.max(24, nw * sr.w);
        const cx = sr.x + (nx + nw / 2) * sr.w;
        const cy = sr.y + (ny + nh / 2) * sr.h;
        const pRot = lcBlockRot(p.rot);
        const model = { id: nextId(), type: 'html', content, w: Math.max(40, Math.round(wScreen / sc)),
          ...(pRot ? { rot: pRot } : {}), ...(p.flipH ? { flipH: true } : {}), ...(p.flipV ? { flipV: true } : {}) };
        if (imgFill) { model.imgFill = imgFill; model.imgFillW = p.w; model.imgFillH = p.h; }
        else if (rawBgGeom) { model.bg = p.bg; model.bgGeom = rawBgGeom; model.bgGeomW = p.w; model.bgGeomH = p.h; }
        // Set the final box height up front for fills / asynchronously-decoded images so
        // the placement maths measures the real footprint (not a not-yet-loaded img).
        if (fixedH) model.h = Math.max(12, Math.round((nh * sr.h) / sc));
        placeModelAtScreen(slide, sid, model, wScreen, cx, cy, false);
      });
      if (skippedImgs && window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(`${skippedImgs} 张原图未随剪贴板传入，已跳过（可用「贴成整页图片」保留整页外观）`);
    } else if (opts.flowHtml) {
      // No absolute geometry: flow the cleaned HTML into readable stacked text/table blocks.
      const clean = cleanHtmlFragmentForPaste(opts.flowHtml, 20);
      const groups = splitExternalHtmlGroups(clean.html || '');
      let ny = 0.08;
      groups.forEach((g) => {
        const isTbl = /<table[\s>]/i.test(g);
        const nw = isTbl ? 0.86 : 0.82;
        const nx = 0.07;
        const wScreen = nw * sr.w;
        const content = `<div style="font-size:${Math.max(12, Math.round(20 / sc))}px;line-height:1.38;">${g}</div>`;
        const model = { id: nextId(), type: 'html', content, w: Math.max(40, Math.round(wScreen / sc)) };
        const el = placeModelAtScreen(slide, sid, model, wScreen, sr.x + (nx + nw / 2) * sr.w, sr.y + ny * sr.h, true);
        if (el) { const rr = screenRectOf(el); ny = Math.min(0.95, (rr.y + rr.h + 12 - sr.y) / sr.h); }
      });
    }
    updateStage();
    // Keep the persisted page markup in sync with the post-registration geometry fixes
    // (flow padding=0 / fixed-stage background / data-lc-page-fit) so reload reproduces it.
    try { if (slide && store.created[sid]) store.created[sid] = cleanSlideOuterHTML(slide, sid); } catch (_) {}
  } finally { suppressHistory = prevSup; }
  const blocks = (slideStoreBySid(sid).blocks || []).length;
  if (opts.batch) return { sid, blocks };
  saveNow();
  const newIdx = liveSlides().findIndex((s) => sidOf(s) === sid);
  if (newIdx >= 0) showSlide(newIdx);
  updateStage();
  if (window.__lcDeckStudio?.sync) window.__lcDeckStudio.sync();
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(`已粘贴为新页（第 ${newIdx + 1} 页）· ${blocks} 个可编辑对象`, { label: '撤销', run: undo });
  lastClipPaste = { kind: opts.kind || 'ext-slide', at: Date.now(), sid, blocks, reason: opts.reason || '',
    ...(opts.portable ? { portable: true, fromTheme: opts.fromTheme || '' } : {}) };
  return sid;
}

async function pasteExternalSlideAsNewSlide(cls, parts) {
  const ext = cls.ext || detectExternalSlide(parts);
  const domShapes = (ext.shapes || []).map((sh) => {
    const p = extractExternalShapePayload(sh);
    p.x = sh.x; p.y = sh.y; p.w = sh.w; p.h = sh.h;
    if (p.kind === 'img' && !p.src) p.src = p.imgSrc || '';
    return p;
  });
  return pasteShapeListAsNewSlide(domShapes, {
    title: ext.title, srcW: ext.srcW, srcH: ext.srcH, originX: ext.originX, originY: ext.originY,
    bg: ext.bg, reason: ext.reason, kind: 'ext-slide', flowHtml: (parts && parts.html) || '',
  });
}

// Paste one parsed PPTX slide (parsed comes from parsePptxBytes) as a new editable page.
// opts.batch → returns {sid, blocks} without saving/toasting (used by paste-all).
async function pastePptxSlideAsNewSlide(parsed, idx, opts) {
  if (!parsed || !Array.isArray(parsed.slides)) throw new Error('pptx: 无效的解析结果');
  const i = Math.max(0, Math.min(parsed.slides.length - 1, idx == null ? 0 : Number(idx) | 0));
  const s = parsed.slides[i];
  if (!s) throw new Error('pptx: 页序号越界');
  if (s.error) throw new Error(`第 ${i + 1} 页解析失败：${s.error}`);
  const sizePt = parsed.sizePt || { w: 960, h: 540 };
  return pasteShapeListAsNewSlide(s.shapes || [], {
    title: s.title || `第 ${i + 1} 页`,
    srcW: sizePt.w, srcH: sizePt.h, originX: 0, originY: 0,
    bg: s.bg || '', reason: 'pptx-file', kind: 'pptx-slide',
    batch: !!(opts && opts.batch),
  });
}
// Paste several parsed PPTX slides at once under a single undo entry.
async function pastePptxSlidesAsNewSlides(parsed, indices) {
  if (!parsed || !Array.isArray(parsed.slides) || !parsed.slides.length) throw new Error('pptx: 没有可插入的页');
  const list = (indices && indices.length ? indices : parsed.slides.map((_, i) => i))
    .filter((i) => parsed.slides[i] && !parsed.slides[i].error);
  if (!list.length) throw new Error('pptx: 所选页均解析失败，无法插入');
  const prevSup = suppressHistory; suppressHistory = true;
  const sids = [];
  let totalBlocks = 0;
  try {
    for (const i of list) {
      const r = await pastePptxSlideAsNewSlide(parsed, i, { batch: true });
      if (r && r.sid) { sids.push(r.sid); totalBlocks += r.blocks || 0; }
    }
  } finally { suppressHistory = prevSup; }
  if (!sids.length) throw new Error('pptx: 未能插入任何页');
  saveNow();
  const lastSid = sids[sids.length - 1];
  const newIdx = liveSlides().findIndex((s) => sidOf(s) === lastSid);
  if (newIdx >= 0) showSlide(newIdx);
  updateStage();
  if (window.__lcDeckStudio?.sync) window.__lcDeckStudio.sync();
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(`已插入 ${sids.length} 页（可编辑）· 共 ${totalBlocks} 个对象`, { label: '撤销', run: undo });
  lastClipPaste = { kind: 'pptx-slides', at: Date.now(), sids, blocks: totalBlocks };
  return sids;
}

function imageBlobDims(blob) {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { const r = { w: img.naturalWidth || 0, h: img.naturalHeight || 0, url }; resolve(r); };
      img.onerror = () => { try { URL.revokeObjectURL(url); } catch (_) {} resolve({ w: 0, h: 0, url: '' }); };
      img.src = url;
    } catch (_) { resolve({ w: 0, h: 0, url: '' }); }
  });
}
function blobToDataUrl(blob) {
  return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => resolve(null); r.readAsDataURL(blob); });
}

async function pasteImageAsSlide(imgBlobOrUrl, title) {
  let src = '';
  if (typeof imgBlobOrUrl === 'string') src = imgBlobOrUrl;
  else if (imgBlobOrUrl) src = await blobToDataUrl(imgBlobOrUrl);
  if (!src) return null;
  const ttl = title || '粘贴的幻灯片';
  const node = createPastedSlideSkeleton(ttl);
  node.dataset.lcPageFit = '1';          // full-bleed picture page → never fit-zoom (see contentNeed)
  const sid = 'n' + (++uid).toString(36);
  const prevSup = suppressHistory; suppressHistory = true;
  let atIdx = -1;
  try {
    atIdx = registerImportedSlide(node, sid, { title: ttl }, editIdx + 1);
    const slide = liveSlides()[atIdx];
    // Flow themes (example deck): the edit fit-zoom shrinks overflowing content to fit the
    // padded content box, and its zoom changes the slide's CSS layout box. For a full-bleed
    // picture page we zero the padding first so avail == slide height, the fit stays 1 and the
    // 1:1 layout box equals slide.offsetWidth × offsetHeight (fixed-stage thu-ppt is untouched).
    if (!isFixedStageDeck(slide)) { slide.style.padding = '0'; updateStage(); }
    const sr = slideCanvasScreenRect(slide);
    const sc = slideLocalScale(slide) || 1;
    const content = `<img src="${src}" style="width:100%;height:100%;object-fit:fill;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">`;
    // Authoritative 1:1 size: the slide's own layout box (captures zoom/transform state at
    // settle, incl. Studio fit-zoom on flow themes). Fall back to screen rect / local scale.
    const Lw = Math.max(40, Math.round((slide.offsetWidth && Math.abs(slide.offsetWidth - sr.w) > 2) ? slide.offsetWidth : (sr.w / sc)));
    const Lh = Math.max(40, Math.round((slide.offsetHeight && Math.abs(slide.offsetHeight - sr.h) > 2) ? slide.offsetHeight : (sr.h / sc)));
    // The <img> is decoded asynchronously: give the block its final height BEFORE
    // placeModelAtScreen measures it, and anchor it top-left to the slide/stage origin.
    // (Measuring a not-yet-loaded img would centre a ~1px-tall block and then the
    //  loaded full-height block would push the slide past `avail`, shrinking the fit.)
    const model = { id: nextId(), type: 'html', content, w: Lw, h: Lh };
    placeModelAtScreen(slide, sid, model, sr.w, sr.x, sr.y, true);
    updateStage();
    // Post-condition: block screen footprint must equal the slide's visible canvas; if a
    // late layout pass (fonts / fit-zoom) changed the box, re-sync once.
    try {
      const elb = slide.querySelector(`.edit-block[data-bid="${model.id}"]`);
      const rb = elb && screenRectOf(elb);
      const sr2 = slideCanvasScreenRect(slide);
      const sc2 = slideLocalScale(slide) || 1;
      if (rb && sr2.w > 20 && (Math.abs(rb.w - sr2.w) > 3 || Math.abs(rb.h - sr2.h) > 3 || Math.abs(rb.x - sr2.x) > 3 || Math.abs(rb.y - sr2.y) > 3)) {
        model.w = Math.max(40, Math.round(sr2.w / sc2));
        model.h = Math.max(40, Math.round(sr2.h / sc2));
        if (elb) { elb.style.width = model.w + 'px'; elb.style.height = model.h + 'px'; lcApplyBlockTransform(elb, model); }
        model.x = 0; model.y = 0;
        updateStage();
      }
    } catch (_) {}
  } finally { suppressHistory = prevSup; }
  saveNow();
  const newIdx = liveSlides().findIndex((s) => sidOf(s) === sid);
  if (newIdx >= 0) showSlide(newIdx);
  updateStage();
  if (window.__lcDeckStudio?.sync) window.__lcDeckStudio.sync();
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(`已粘贴为新页（第 ${newIdx + 1} 页）· 整页图片`, { label: '撤销', run: undo });
  lastClipPaste = { kind: 'slide-image', at: Date.now(), sid };
  return sid;
}

// ---- clipboard classification ----
function classifyClipboardParts(parts) {
  parts = parts || {};
  const html = parts.html || '';
  const sp = parts.slidePayload || parseLcSlideMarker(html);
  if (sp && sp.kind === 'slide' && typeof sp.html === 'string') return { kind: 'lc-slide', payload: sp };
  const op = (parts.payload && Array.isArray(parts.payload.items) && parts.payload) || parseLcClipMarker(html);
  if (op && op.items && op.items.length) return { kind: 'lc-objects', payload: op };
  if (parts.pptxFile) return { kind: 'pptx-file', file: parts.pptxFile, ext: { reason: 'pptx-file', name: parts.pptxFile.name || '演示文稿.pptx' } };
  if (parts.pptxUri) {
    const hasHigher = !!(html || parts.imgBlob || clipboardSlidePayload || clipboardModel);
    if (!hasHigher) {
      const uri = String(parts.pptxUri.uri || '').trim();
      const name = String(parts.pptxUri.name || '').trim() || '演示文稿.pptx';
      return { kind: 'pptx-uri', uri, name };
    }
  }
  if (html) {
    const ext = detectExternalSlide(parts);
    if (ext.isSlide) return { kind: 'ext-slide', ext };
    return { kind: 'html' };
  }
  const rtfParsed = rtfParsedOf(parts);
  if (rtfParsed) return { kind: 'rtf', rtf: rtfParsed };
  if (parts.plain && parts.plain.trim()) return { kind: 'plain-text' };
  if (parts.imgBlob) return { kind: 'image' };
  if (clipboardSlidePayload) return { kind: 'lc-slide', payload: clipboardSlidePayload, mem: true };
  if (clipboardModel) return { kind: 'lc-objects', payload: clipboardModel, mem: true };
  return { kind: 'empty' };
}

// ---- paste chooser popover (external slide-like clipboard → user picks) ----
function ensurePasteChooserCss() {
  if (document.getElementById('lc-paste-chooser-css')) return;
  const st = document.createElement('style');
  st.id = 'lc-paste-chooser-css'; st.dataset.editorChrome = '1';
  st.textContent = `
  #lc-paste-chooser { position:fixed; left:50%; top:50%; transform:translate(-50%,-50%); z-index:100003; width:min(460px, calc(100vw - 48px));
    background:#11151d; color:#e8ecf3; border:1px solid rgba(148,163,184,.32); border-radius:14px; box-shadow:0 24px 70px rgba(0,0,0,.55);
    font:13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; padding:16px 16px 12px; }
  #lc-paste-chooser .lcp-head { display:flex; flex-direction:column; gap:2px; margin-bottom:10px; }
  #lc-paste-chooser .lcp-title { font-size:14px; font-weight:700; letter-spacing:.02em; }
  #lc-paste-chooser .lcp-sub { font-size:11px; color:#94a3b8; }
  #lc-paste-chooser .lcp-preview { width:100%; aspect-ratio:16/9; background:#fff; border-radius:8px; overflow:hidden; margin-bottom:12px; display:flex; align-items:center; justify-content:center; border:1px solid rgba(148,163,184,.25); }
  #lc-paste-chooser .lcp-preview img { width:100%; height:100%; object-fit:contain; display:block; }
  #lc-paste-chooser .lcp-preview .lcp-flow { width:100%; height:100%; overflow:hidden; padding:10px 14px; box-sizing:border-box; color:#111; font-size:7px; line-height:1.25; background:#fff; }
  #lc-paste-chooser .lcp-actions { display:flex; flex-direction:column; gap:6px; }
  #lc-paste-chooser .lcp-actions button { display:flex; align-items:center; justify-content:space-between; width:100%; padding:9px 11px; border-radius:9px; border:1px solid rgba(148,163,184,.28);
    background:#1a2230; color:#e8ecf3; font-size:13px; cursor:pointer; text-align:left; }
  #lc-paste-chooser .lcp-actions button:hover { background:#223047; border-color:rgba(56,189,248,.55); }
  #lc-paste-chooser .lcp-actions button.primary { background:#0e7490; border-color:#22d3ee; font-weight:700; }
  #lc-paste-chooser .lcp-actions button.primary:hover { background:#0891b2; }
  #lc-paste-chooser .lcp-actions button small { color:#94a3b8; font-weight:400; font-size:11px; }
  #lc-paste-chooser .lcp-hint { margin-top:9px; font-size:11px; color:#64748b; }
  #lc-paste-chooser .lcp-select { width:100%; margin:0 0 10px; padding:8px 10px; border-radius:8px; background:#1a2230; color:#e8ecf3; border:1px solid rgba(148,163,184,.28); font-size:13px; }
  #lc-paste-chooser .lcp-select:disabled { opacity:.55; }
  #lc-paste-chooser .lcp-error { color:#f87171; font-size:12px; line-height:1.55; padding:10px 12px; word-break:break-word; }
  #lc-paste-chooser .lcp-spin { color:#94a3b8; font-size:12px; }
  #lc-paste-chooser .lcp-actions button:disabled { opacity:.45; cursor:default; background:#151b26; border-color:rgba(148,163,184,.18); }
  #lc-paste-chooser:focus { outline:none; }
  @keyframes lcpFlash { 0% { box-shadow:0 24px 70px rgba(0,0,0,.55), 0 0 0 0 rgba(251,191,36,.85); } 100% { box-shadow:0 24px 70px rgba(0,0,0,.55), 0 0 0 14px rgba(251,191,36,0); } }
  #lc-paste-chooser.lcp-flash { animation:lcpFlash .45s ease-out; }
  `;
  document.head.appendChild(st);
}
function lcPasteChooserOpen() {
  return !!(document.getElementById('lc-paste-chooser') || pendingPasteChooser);
}
function lcNotifyPasteChooserBusy() {
  const box = document.getElementById('lc-paste-chooser');
  if (box) {
    box.classList.remove('lcp-flash');
    try { void box.offsetWidth; } catch (_) {}
    box.classList.add('lcp-flash');
    box.dataset.lcpBusyAt = String(Date.now());
  }
  if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('请先处理当前粘贴选择器（Enter / Esc）');
}
// Which keyboard context owns this keydown? 'field' = select/input/textarea/contenteditable
// (native Enter/digit behaviour matters: picking a PPTX page must never paste), 'button' =
// a focused button (native Enter/Space click; we must not fire the first action instead).
function lcPasteChooserKeyContext(ev) {
  const inter = 'select, input, textarea, [contenteditable="true"], [contenteditable=""]';
  const t = (ev && ev.target && ev.target.nodeType === 1 && typeof ev.target.closest === 'function') ? ev.target : null;
  const ae = (document.activeElement && document.activeElement.nodeType === 1 && typeof document.activeElement.closest === 'function') ? document.activeElement : null;
  if ((t && t.closest(inter)) || (ae && ae.closest(inter))) return 'field';
  if ((t && t.closest('button')) || (ae && ae.closest('button'))) return 'button';
  return '';
}
function lcFocusChooserBox(box) {
  if (!box || !box.isConnected) return;
  const ae = document.activeElement;
  if (ae && ae !== box && box.contains(ae)) return;   // user already moved focus inside the dialog
  try { box.focus({ preventScroll: true }); } catch (_) { try { box.focus(); } catch (__) {} }
}
// Shared key handler for both choosers (normal + PPTX):
//   Esc always closes (even from a select/input);
//   focus in a field → Enter/digits are left to the control (no paste);
//   focus on a button → Enter/Space/Spacebar left to the native click (no hijack);
//   otherwise Enter = first enabled action, 1-9 = the matching action;
//   while a PPTX is still parsing Enter/digits are swallowed.
function attachPasteChooserKeys(actions) {
  const keyHandler = (ev) => {
    if (!document.getElementById('lc-paste-chooser')) { document.removeEventListener('keydown', keyHandler, true); return; }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopImmediatePropagation(); closePasteChooser(true); return; }
    const fk = lcPasteChooserKeyContext(ev);
    if (fk === 'field') return;
    if (pendingPasteChooser && pendingPasteChooser.parsing) {
      if (ev.key === 'Enter' || /^[1-9]$/.test(ev.key)) { ev.preventDefault(); ev.stopImmediatePropagation(); }
      return;
    }
    if (fk === 'button') return;
    if (ev.key === 'Enter') { ev.preventDefault(); ev.stopImmediatePropagation(); const b = actions.find((x) => !x.disabled); if (b) b.click(); }
    else if (/^[1-9]$/.test(ev.key)) { const b = actions[Number(ev.key) - 1]; if (b && !b.disabled) { ev.preventDefault(); ev.stopImmediatePropagation(); b.click(); } }
  };
  document.addEventListener('keydown', keyHandler, true);
  return keyHandler;
}
function closePasteChooser(canceled) {
  const el = document.getElementById('lc-paste-chooser');
  if (el) el.remove();
  if (pendingPasteChooser) {
    const p = pendingPasteChooser; pendingPasteChooser = null;
    if (p.keyHandler) document.removeEventListener('keydown', p.keyHandler, true);
    if (p.url) { try { URL.revokeObjectURL(p.url); } catch (_) {} }
  }
  if (canceled && window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('已取消粘贴');
}
// PPTX-file chooser: opens immediately with a parsing state, then turns into a page picker
// (select + 贴成新页 / 插入全部 / 取消). Parse errors stay visible in the dialog (red text) + toast.
function openPptxChooser(cls, parts) {
  closePasteChooser(false);
  ensurePasteChooserCss();
  const file = (cls && cls.file) || (parts && parts.pptxFile) || null;
  const fname = (file && file.name) || (cls && cls.ext && cls.ext.name) || '演示文稿.pptx';
  const box = document.createElement('div');
  box.id = 'lc-paste-chooser'; box.dataset.editorChrome = '1'; box.setAttribute('role', 'dialog');
  box.tabIndex = -1;
  box.setAttribute('aria-label', '粘贴 PPTX 文件');
  box.innerHTML = `<div class="lcp-head"><span class="lcp-title">检测到 PPTX 文件</span><span class="lcp-sub">文件：${escapeHtml(fname)} · 解析中…</span></div>
    <div class="lcp-preview"><span class="lcp-spin">解析中…</span></div>
    <select class="lcp-select" aria-label="选择要粘贴的页" disabled hidden></select>
    <div class="lcp-actions"></div><div class="lcp-hint">Enter 选第一项 · Esc 取消（仅本次生效，不改写剪贴板）</div>`;
  const actWrap = box.querySelector('.lcp-actions');
  const mkBtn = (label, hint, clsName) => {
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = `<span>${label}</span>${hint ? `<small>${hint}</small>` : ''}`;
    if (clsName) b.className = clsName;
    actWrap.appendChild(b);
    return b;
  };
  const bOne = mkBtn('贴成新页（可编辑）', '插入所选页 · 文字/表格/图片保留为可编辑块', 'primary');
  const bAll = mkBtn('插入全部页（可编辑）', '一次撤销整批', '');
  const bCancel = mkBtn('取消', 'Esc', '');
  bOne.disabled = true; bAll.disabled = true;
  const actions = [bOne, bAll, bCancel];
  bCancel.addEventListener('click', () => closePasteChooser(true));
  document.body.appendChild(box);
  const keyHandler = attachPasteChooserKeys(actions);
  pendingPasteChooser = { keyHandler, url: '', parsing: true };
  lcFocusChooserBox(box);
  (async () => {
    try {
      let bytes = null;
      if (parts && parts.pptxBytes) bytes = parts.pptxBytes;
      else if (file && typeof file.arrayBuffer === 'function') bytes = new Uint8Array(await file.arrayBuffer());
      else throw new Error('没有可读取的 PPTX 字节');
      const parsed = await parsePptxBytes(bytes);
      if (document.getElementById('lc-paste-chooser') !== box) return;   // superseded / closed meanwhile
      if (!parsed || !Array.isArray(parsed.slides) || !parsed.slides.length) throw new Error('未找到任何幻灯片');
      pendingPasteChooser.parsing = false;
      const kb = parsed.size ? ` · ${Math.max(1, Math.round(parsed.size / 1024))} KB` : '';
      const sz = parsed.sizePt ? `${Math.round(parsed.sizePt.w)}×${Math.round(parsed.sizePt.h)}pt` : '';
      box.querySelector('.lcp-sub').textContent = `文件：${fname} · 共 ${parsed.count} 页 · ${sz}${kb}`;
      const sel = box.querySelector('.lcp-select');
      sel.innerHTML = parsed.slides.map((s, i) => `<option value="${i}">${i + 1} · ${escapeHtml(String(s.title || `第 ${i + 1} 页`).slice(0, 28))}${s.error ? '（解析失败）' : ''}</option>`).join('');
      sel.disabled = false; sel.hidden = false;
      const prev = box.querySelector('.lcp-preview');
      const renderPrev = (i) => {
        const s = parsed.slides[i];
        prev.innerHTML = '';
        if (!s) return;
        if (s.error) {
          const e = document.createElement('div'); e.className = 'lcp-error';
          e.textContent = `第 ${i + 1} 页解析失败：${s.error}`;
          prev.appendChild(e);
          return;
        }
        const flow = document.createElement('div'); flow.className = 'lcp-flow';
        if (s.bg && /^#[0-9a-f]{6}$/i.test(s.bg)) flow.style.background = s.bg;
        flow.textContent = (s.text || '').slice(0, 700) || '（此页无可提取文字）';
        prev.appendChild(flow);
      };
      renderPrev(0);
      sel.addEventListener('change', () => renderPrev(Math.max(0, Number(sel.value) | 0)));
      bAll.innerHTML = `<span>插入全部 ${parsed.count} 页（可编辑）</span><small>一次撤销整批</small>`;
      bOne.disabled = false; bAll.disabled = false;
      bOne.addEventListener('click', async () => {
        const i = Math.max(0, Math.min(parsed.count - 1, Number(sel.value) | 0));
        closePasteChooser(false);
        try { await pastePptxSlideAsNewSlide(parsed, i); }
        catch (e) { if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('PPTX 粘贴失败：' + ((e && e.message) || e)); }
      });
      bAll.addEventListener('click', async () => {
        closePasteChooser(false);
        try { await pastePptxSlidesAsNewSlides(parsed); }
        catch (e) { if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('PPTX 粘贴失败：' + ((e && e.message) || e)); }
      });
      lastPptxParsed = parsed;   // debug handle for probes (kept in memory only)
      box.dataset.pptxCount = String(parsed.count);
      box.dataset.pptxState = 'ready';
      lcFocusChooserBox(box);
    } catch (err) {
      if (document.getElementById('lc-paste-chooser') !== box) return;
      if (pendingPasteChooser) pendingPasteChooser.parsing = false;
      const msg = String((err && err.message) || err);
      box.dataset.pptxState = 'error';
      box.querySelector('.lcp-sub').textContent = `文件：${fname} · 解析失败`;
      const prev = box.querySelector('.lcp-preview');
      prev.innerHTML = '';
      const e = document.createElement('div'); e.className = 'lcp-error';
      e.textContent = '无法解析该 PPTX：' + msg;
      prev.appendChild(e);
      if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('PPTX 解析失败：' + msg);
      lcFocusChooserBox(box);
    }
  })();
  return box;
}
function openPasteChooser(cls, parts) {
  if (cls && cls.kind === 'pptx-file') return openPptxChooser(cls, parts);
  closePasteChooser(false);
  ensurePasteChooserCss();
  const ext = cls.ext || {};
  const isImgSlide = cls.kind === 'slide-image';
  const imgStd = isImgSlide && !!ext.stdSlide;
  const hasEditable = cls.kind === 'ext-slide' && !!(parts && parts.html && parts.html.trim());
  const box = document.createElement('div');
  box.id = 'lc-paste-chooser'; box.dataset.editorChrome = '1'; box.setAttribute('role', 'dialog');
  box.tabIndex = -1;
  box.setAttribute('aria-label', '粘贴为幻灯片');
  const titleTxt = isImgSlide ? (imgStd ? '检测到 16:9 整页图片' : '检测到 16:9 图片（可能是整页截图）') : '检测到整页幻灯片（PowerPoint / WPS）';
  const subTxt = isImgSlide ? `图片尺寸 ${ext.imgW || ''}×${ext.imgH || ''}${imgStd ? '' : ' · 可贴到当前页，或作为新页插入'}` : `${escapeHtml(ext.reason || '')}`;
  box.innerHTML = `<div class="lcp-head"><span class="lcp-title">${titleTxt}</span><span class="lcp-sub">${subTxt}</span></div>
    <div class="lcp-preview"></div><div class="lcp-actions"></div><div class="lcp-hint">Enter 选第一项 · Esc 取消（仅本次生效，不改写剪贴板）</div>`;
  const prev = box.querySelector('.lcp-preview');
  let url = '';
  if (parts && parts.imgBlob) {
    url = URL.createObjectURL(parts.imgBlob);
    const im = document.createElement('img'); im.src = url; im.alt = '幻灯片预览'; prev.appendChild(im);
  } else if (parts && parts.html) {
    const flow = document.createElement('div'); flow.className = 'lcp-flow';
    try {
      const clean = cleanHtmlFragmentForPaste(parts.html, 12);
      flow.innerHTML = clean.html || escapeHtml((parts.plain || '').slice(0, 600));
    } catch (_) { flow.textContent = (parts && parts.plain || '').slice(0, 600); }
    prev.appendChild(flow);
  } else {
    prev.innerHTML = '<span style="color:#64748b;font-size:12px">无可视预览</span>';
  }
  const actions = [];
  const addBtn = (label, hint, clsName, fn, disabled) => {
    const b = document.createElement('button'); b.type = 'button';
    b.innerHTML = `<span>${label}</span>${hint ? `<small>${hint}</small>` : ''}`;
    if (clsName) b.className = clsName;
    if (disabled) b.disabled = true; else b.addEventListener('click', async () => { closePasteChooser(false); try { await fn(); } catch (e) { if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('粘贴失败：' + (e && e.message || e)); } });
    actions.push(b); box.querySelector('.lcp-actions').appendChild(b);
  };
  // Ordering = Enter default: std 16:9 slide image → new page primary; ambiguous 16:9 image
  // (screenshots, selection renders like WPS 1768×1004) → "current page" primary so a plain
  // browser image copy never hijacks the deck into an unwanted new page.
  const curPageBtn = () => addBtn(isImgSlide ? '只贴到当前页（图片对象）' : '只贴到当前页',
    isImgSlide ? '不新建页，作为可拖动图片对象放在当前页' : '按对象粘贴（不新建页）',
    (isImgSlide && !imgStd) ? 'primary' : '', () => doPasteObjects(parts));
  if (isImgSlide && !imgStd) curPageBtn();
  if (hasEditable) addBtn('贴成新页（可编辑）', '文字/表格/图片保留为可编辑块', 'primary', () => pasteExternalSlideAsNewSlide(cls, parts));
  addBtn('贴成新页（整页图片）', '版式 100% 保真、不可编辑文字', (isImgSlide && !imgStd) ? '' : (hasEditable ? '' : 'primary'), async () => {
    if (parts && parts.imgBlob) return pasteImageAsSlide(parts.imgBlob, '粘贴的幻灯片');
    if (cls.kind === 'ext-slide' && parts.html) {
      // no bitmap on clipboard: render current cleaned html as a data-URL image? fall back to editable instead
      if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('剪贴板未带图片预览，已改用可编辑方式粘贴');
      return pasteExternalSlideAsNewSlide(cls, parts);
    }
    return null;
  }, !(parts && parts.imgBlob) && cls.kind !== 'ext-slide');
  if (!isImgSlide) curPageBtn();
  if (isImgSlide && imgStd) curPageBtn();
  addBtn('取消', 'Esc', '', async () => { closePasteChooser(true); });
  document.body.appendChild(box);
  const keyHandler = attachPasteChooserKeys(actions);
  pendingPasteChooser = { keyHandler, url };
  lcFocusChooserBox(box);
  return box;
}

// ---- top-level dispatcher: slide kinds first, else object pipeline ----
async function doPasteParts(parts) {
  if (!editing) return 0;
  parts = parts || {};
  if (lcPasteChooserOpen()) { lcNotifyPasteChooserBusy(); return 0; }
  const cls = classifyClipboardParts(parts);
  let kind = cls.kind;
  // Promote a 16:9 landscape image (no text/html) to a slide-image candidate → chooser.
  if (kind === 'image' && parts.imgBlob && !parts.html && !(parts.plain || '').trim()) {
    try {
      const dims = await imageBlobDims(parts.imgBlob);
      const ar = dims.w && dims.h ? dims.w / dims.h : 0;
      if (dims.w >= 900 && ar >= 1.6 && ar <= 1.9) {
        cls.kind = 'slide-image';
        // Standard slide raster sizes (WPS 960×540, FHD/WQHD/UHD 16:9 renders): confidently a full slide.
        const w = dims.w, h = dims.h;
        const STD = [[960, 540], [1280, 720], [1366, 768], [1600, 900], [1920, 1080], [2048, 1152], [2560, 1440], [3840, 2160]];
        const stdSlide = STD.some(([a, b]) => a === w && b === h) || (w >= 1280 && Math.abs(ar - 16 / 9) < 0.004);
        cls.ext = { imgW: w, imgH: h, stdSlide, reason: `${w}×${h} · ${stdSlide ? '标准 16:9 整页' : '16:9 图片'}` };
        try { URL.revokeObjectURL(dims.url); } catch (_) {}
        kind = 'slide-image';
      } else { try { URL.revokeObjectURL(dims.url); } catch (_) {} }
    } catch (_) {}
  }
  lastClipPaste = { kind, at: Date.now(), reason: cls.ext ? cls.ext.reason : '' };
  if (kind === 'pptx-uri') {
    lastClipPaste.uri = cls.uri || '';
    lastClipPaste.name = cls.name || '';
    lastClipPaste.reason = 'pptx-uri';
    if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast(lcPptxUriToastText(cls.name || ''));
    return 0;
  }
  if (kind === 'lc-slide') {
    const sid = pasteSlidePayloadAsNewSlide(cls.payload);
    return sid ? 1 : 0;
  }
  if (kind === 'ext-slide' || kind === 'slide-image' || kind === 'pptx-file') {
    openPasteChooser(cls, parts);
    return 0;
  }
  if (kind === 'empty') return 0;
  return doPasteObjects(parts);
}

// --- convenience ops shared by the Studio context menu / inspect panel ---------
// Duplicate the selection: copy models, paste offset by a small delta, select the copy.
function duplicateSelected() {
  const info = selectedInfo();
  if (!info) return false;
  const slide = info.slide;
  const sid = info.sid;
  const s = store.slides[sid];
  if (!s || !s.blocks) return false;
  const srcEls = selectionEls();
  const clones = srcEls.map((el) => {
    const m = s.blocks.find((b) => b.id === el.dataset.bid);
    if (!m) return null;
    const copy = JSON.parse(JSON.stringify(m));
    delete copy.id; delete copy.promoted;
    copy.x = (m.x || 0) + 24; copy.y = (m.y || 0) + 24;
    return { src: el, model: copy };
  }).filter(Boolean);
  if (!clones.length) return false;
  const dupEls = [];
  clones.forEach(({ model }) => {
    model.id = nextId();
    s.blocks.push(model);
    const el = renderBlock(slide, sid, model);
    if (el) dupEls.push(el);
  });
  if (!dupEls.length) return false;
  applySelectionSets(dupEls, []);
  saveNow();
  paintSelLayer(); updateStageHint();
  if (window.__lcDeckStudio?.selectionChanged) window.__lcDeckStudio.selectionChanged();
  return true;
}
// Every free block on the active slide (DOM order).
function blockElsOnActiveSlide() {
  const slide = liveSlides()[editIdx];
  if (!slide) return [];
  return Array.from(slide.querySelectorAll('.edit-block'));
}
function selectAllBlocks() {
  const els = blockElsOnActiveSlide();
  if (!els.length) return false;
  clearExtraSel();
  selectBlock(els[0]);
  els.slice(1).forEach((el) => toggleExtraSel(el));
  return true;
}
// Tab / Shift+Tab: move the primary selection to the next/previous block on this slide.
function cycleBlockSelection(dir) {
  const els = blockElsOnActiveSlide();
  if (els.length < 2) return false;
  const cur = selectedBlockEl;
  const i = cur ? els.indexOf(cur) : -1;
  const next = els[(i + dir + els.length) % els.length];
  clearExtraSel();
  selectBlock(next);
  return true;
}
// Match multi-selection width ('w') or height ('h') to the primary block's size.
function equalSize(mode) {
  const ctx = arrangeModels();
  if (!ctx || ctx.items.length < 2) return;
  const primary = ctx.items.find((i) => i.el === selectedBlockEl) || ctx.items[0];
  const target = mode === 'w' ? primary.m.w || primary.el.offsetWidth : primary.m.h || primary.el.offsetHeight;
  ctx.items.forEach((i) => { if (i === primary) return; if (mode === 'w') i.m.w = target; else i.m.h = target; });
  ctx.items.forEach(({ el, m }) => {
    if (m.w) el.style.width = m.w + 'px';
    if (m.h) el.style.height = m.h + 'px';
  });
  saveNow();
  updateStage();
}
// Apply a geometry patch {x,y,w,h} to the selected block from a numeric input.
function setBlockGeom(info, patch) {
  if (!info) return;
  const m = info.model;
  if (patch.x != null) m.x = Math.round(patch.x);
  if (patch.y != null) m.y = Math.round(patch.y);
  if (patch.w != null) m.w = Math.max(MIN_W, Math.round(patch.w));
  if (patch.h != null) m.h = Math.max(MIN_H, Math.round(patch.h));
  lcApplyBlockTransform(info.el, m);
  if (m.w) info.el.style.width = m.w + 'px';
  if (m.h) info.el.style.height = m.h + 'px';
  saveNow();
  updateStage();
}
function canUndo() { return editing && histIdx > 0; }
function canRedo() { return editing && histIdx < history.length - 1; }
function canPaste() { return editing || !!clipboardModel; }

// --- bounded undo/redo over deep-cloned STORE snapshots (edit-mode only) ---
const HIST_MAX = 50;
const HIST_KEY = 'lcdeck-hist::' + DECK_ID;
let history = [];
let histIdx = -1;
let historyReady = false;
function persistHistory() {
  try { sessionStorage.setItem(HIST_KEY, JSON.stringify({ stack: history, idx: histIdx })); } catch (_) {}
}
const normSnap = (str) => String(str || '').replace(/"savedAt":\d+/g, '"savedAt":0');
function recordHistory() {              // called AFTER a mutating op has updated `store`
  if (!historyReady) return;
  ensureOrder();                                      // every snapshot carries full page order
  const snap = JSON.stringify(store);
  if (normSnap(snap) === normSnap(history[histIdx])) { // dedup timestamp-only no-op saves
    history[histIdx] = snap; persistHistory(); return;
  }
  history = history.slice(0, histIdx + 1);            // truncate any redo tail
  history.push(snap);
  if (history.length > HIST_MAX) history.shift();      // drop oldest
  histIdx = history.length - 1;
  persistHistory();
  if (typeof window.__lcDeckStudio?.historyChanged === 'function') window.__lcDeckStudio.historyChanged();
}
function loadHistory() {
  ensureOrder();
  try {
    const raw = sessionStorage.getItem(HIST_KEY);
    if (raw) {
      const o = JSON.parse(raw);
      if (o && Array.isArray(o.stack) && o.stack.length) {
        history = o.stack;
        histIdx = Math.min((o.idx == null ? o.stack.length - 1 : o.idx), o.stack.length - 1);
        historyReady = true;
        if (normSnap(history[histIdx]) !== normSnap(JSON.stringify(store))) { history = [JSON.stringify(store)]; histIdx = 0; }
        persistHistory();
        return;
      }
    }
  } catch (_) {}
  history = [JSON.stringify(store)]; histIdx = 0; historyReady = true;
  persistHistory();
}
// Does the persisted slide set/order differ from the live DOM? (slide add/delete/
// duplicate/reorder undo needs deck.js to re-capture -> reload with the resume flag.)
function structuralDiffers() {
  const liveSids = liveSlides().map(sidOf);
  const want = Array.isArray(store.order) ? store.order : liveSids;
  if (want.length !== liveSids.length) return true;
  for (let i = 0; i < want.length; i++) if (want[i] !== liveSids[i]) return true;
  return false;
}
// Re-render the whole deck from `store` so the DOM matches a restored snapshot:
// text overrides, free blocks, promotions, notes. (Slide-structure changes take the
// reload path in restoreSnapshot.)
function applyStructureFromStore() {
  if (!Array.isArray(store.order) || !store.order.length) return;
  const curSid = sidOf(liveSlides()[editIdx]);
  const bySid = new Map(liveSlides().map((s) => [sidOf(s), s]));
  const anchor = slideAnchor();
  const desired = [];
  for (const sid of store.order) {
    let node = bySid.get(sid);
    const html = store.created[sid] || pristineSlideHtml.get(sid);
    if (!node && html) { node = nodeFromHTML(html); if (node) node.dataset.sid = sid; }
    if (node) desired.push(node);
  }
  if (!desired.length) return;
  const keep = new Set(desired);
  liveSlides().forEach((s) => { if (!keep.has(s)) s.remove(); });
  desired.forEach((node) => document.body.insertBefore(node, anchor));
  slides = liveSlides();
  // Re-tag fresh nodes and restore per-slide decorations for slides rebuilt from HTML.
  slides.forEach((s) => {
    const sid = sidOf(s);
    const st = store.slides[sid];
    if (st && st.title) s.dataset.title = st.title;
  });
  assignEids(); assignPids();
  const foundIdx = liveSlides().findIndex((s) => sidOf(s) === curSid);
  editIdx = foundIdx >= 0 ? foundIdx : Math.max(0, Math.min(editIdx, liveSlides().length - 1));
  structureDirty = true;
}

function rehydrateFromStore() {
  if (textEditEl) { textEditEl.removeAttribute('contenteditable'); textEditEl = null; }
  clearAuthoredSelection(true);
  clearSelection(true);
  liveSlides().forEach((slide) => {
    const sid = sidOf(slide);
    const s = store.slides[sid];
    slide.querySelectorAll('[data-eid]').forEach((el) => {
      if (el.closest('.edit-overlay')) return;
      const eid = el.dataset.eid;
      if (s && s.texts && Object.prototype.hasOwnProperty.call(s.texts, eid)) el.innerHTML = s.texts[eid];
      else if (pristineText.has(eid)) el.innerHTML = pristineText.get(eid);
    });
    slide.querySelectorAll('.edit-block').forEach((n) => n.remove());   // drop all free blocks
  });
  document.querySelectorAll('.promoted-hidden').forEach((n) => n.classList.remove('promoted-hidden'));
  liveSlides().forEach((slide) => LAYOUT_NAMES.forEach((n) => slide.classList.remove('layout-' + n)));
  restoreBlocks();                       // rebuild free blocks from store (decorates when editing)
  applyPromotions();                     // re-hide originals recorded as promoted
  applyLayouts();                        // re-apply persisted named layouts
  applyKnobs();                          // re-apply persisted knob values
  applySlideTitles();                    // re-apply persisted page titles
  applyTextStyles();                     // re-apply authored inline typography overrides
  setEditableNotes(false);               // unwrap any note editing chrome
  restoreNotes();                        // reapply persisted note text (recreates asides)
  if (editing) { setEditableText(true); setEditableNotes(true); }
}
function restoreSnapshot(snapJSON) {
  suppressHistory = true;
  store = Object.assign(emptyStore(), JSON.parse(snapJSON));
  store.created ||= {}; store.slides ||= {};
  try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch (_) {}
  applyStructureFromStore();            // materialise slide add/delete/reorder in place (no reload)
  rehydrateFromStore();
  suppressHistory = false;
  showSlide(editIdx);
  updateStage();
  if (typeof window.__lcDeckStudio?.sync === 'function') window.__lcDeckStudio.sync();
}
function flushPendingHistorySave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer); saveTimer = null;
  if (normSnap(JSON.stringify(store)) !== normSnap(history[histIdx] || '')) saveNow();
}
function undo() {
  if (!editing) return;
  flushPendingHistorySave();
  if (histIdx <= 0) return;
  histIdx--;
  restoreSnapshot(history[histIdx]);
  persistHistory();
  if (typeof window.__lcDeckStudio?.historyChanged === 'function') window.__lcDeckStudio.historyChanged();
}
function redo() {
  if (!editing) return;
  flushPendingHistorySave();
  if (histIdx >= history.length - 1) return;
  histIdx++;
  restoreSnapshot(history[histIdx]);
  persistHistory();
  if (typeof window.__lcDeckStudio?.historyChanged === 'function') window.__lcDeckStudio.historyChanged();
}


document.addEventListener('keydown', (e) => {
  // Studio overlays (command palette, shortcut sheet, export menu) own every
  // key while open. This listener was registered before studio.js, so stand
  // down here or Escape would exit edit mode underneath the open overlay.
  if (editing && document.querySelector('#lcs-palette.open, #lcs-help.open, #lc-studio .lcs-menu, .lcs-ctx-menu.show, #lc-paste-chooser')) return;
  const typing = e.target.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '');
  const meta = e.metaKey || e.ctrlKey;
  // --- PowerPoint-grade edit ops. PRECEDENCE: while `typing`, we do NOTHING here for
  //     Cmd/Ctrl+C/X/V/Z/Y so the browser's native TEXT editing (caret copy/paste,
  //     contenteditable undo) works untouched. These only fire when NOT typing.
  if (editing && meta && (e.key || '').toLowerCase() === 's') {
    e.preventDefault(); e.stopImmediatePropagation(); saveNow();
    if (window.__lcDeckStudio && typeof window.__lcDeckStudio.toast === 'function') window.__lcDeckStudio.toast('已保存全部修改');
    return;
  }
  if (editing && !typing && meta) {
    const k = (e.key || '').toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); undo(); return; }
    if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); e.stopPropagation(); redo(); return; }
    if (k === 'd') { e.preventDefault(); e.stopImmediatePropagation(); if (selectedBlockEl || allSelectedAuthored().length) duplicateAnySelected(); else { duplicateSlide(editIdx); if (window.__lcDeckStudio) window.__lcDeckStudio.sync(); } return; }
    if (k === 'c' && (selectedBlockEl || allSelectedAuthored().length)) {
      const selEls = allSelectedEls();
      const isSingleImg = selEls.length === 1 && (selEls[0].tagName === 'IMG' || (selEls[0].dataset && selEls[0].dataset.type === 'image'));
      if (isSingleImg) { e.preventDefault(); e.stopPropagation(); copySelected(); return; }
      // Let native 'copy' event fire with real user clipboard transaction (sync text/html+plain on OS pasteboard).
      clipboardModel = collectSelectionClipboardPayload();
      return;
    }
    if (k === 'x' && selectedBlockEl) { e.preventDefault(); e.stopPropagation(); cutSelected(); return; }
    if (k === 'a') { e.preventDefault(); e.stopPropagation(); selectAllObjects(); return; }
  }
  // Tab / Shift+Tab cycles all selectable objects on the slide (native + free blocks),
  // keeping focus on canvas objects instead of letting the browser tab into UI chrome.
  if (editing && !typing && !meta && e.key === 'Tab') {
    e.preventDefault(); e.stopPropagation();
    cycleAnySelection(e.shiftKey ? -1 : 1);
    return;
  }
  if (editing && !typing && !meta && (e.key === 'Delete' || e.key === 'Backspace') && (selectedBlockEl || allSelectedAuthored().length)) {
    e.preventDefault(); e.stopPropagation(); deleteAnySelected(); return;
  }
  // Arrow-key nudge of ALL selected objects (native + free blocks): 1px, Shift = 10px.
  // Never flips slides while at least one movable object is selected.
  if (editing && !typing && !meta && /^Arrow(Left|Right|Up|Down)$/.test(e.key)) {
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    if (nudgeAnySelection(dx, dy)) { e.preventDefault(); e.stopPropagation(); return; }
  }
  if (e.key === 'Escape' && editing) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (formatBrush) { deactivateFormatBrush(); updateStageHint(); if (window.__lcDeckStudio?.toast) window.__lcDeckStudio.toast('已退出格式刷'); return; }
    if (pickMode) { setPickMode(pickMode); return; }
    if (textEditEl) { endTextEdit(true); return; }
    if (blockEditPanel && blockEditPanel.style.display !== 'none') { blockEditPanel.style.display = 'none'; return; }
    if (selectedBlockEl || selectedAuthoredEl || selectionEls().length) {
      clearSelection(); clearAuthoredSelection(); return;
    }
    return;
  }
  if (e.key.toLowerCase() === 'e' && !e.shiftKey && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault(); e.stopPropagation();
    if (editing) exitToPresent(); else enterEdit();
  } else if (e.key.toLowerCase() === 't' && !e.shiftKey && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault(); e.stopPropagation();
    cycleTheme();
  } else if (editing && !typing && (e.key === 'ArrowRight' || e.key === 'PageDown')) {
    e.preventDefault(); e.stopPropagation(); showSlide(editIdx + 1);
  } else if (editing && !typing && (e.key === 'ArrowLeft' || e.key === 'PageUp')) {
    e.preventDefault(); e.stopPropagation(); showSlide(editIdx - 1);
  }
}, true); // capture: run before deck.js so we can stop nav propagation in edit mode

// ===========================================================================
// 14. Boot
// ===========================================================================
if (store.theme) document.documentElement.dataset.theme = store.theme;  // apply persisted theme
assignEids();
assignPids();                                      // stable ids for promotable authored els
// Pristine authored text per eid (captured BEFORE overrides) so undo can restore the
// original innerHTML when a snapshot has no override for that element.
const pristineText = new Map();
liveSlides().forEach((slide) => {
  slide.querySelectorAll('[data-eid]').forEach((el) => {
    if (el.closest('.edit-overlay')) return;
    if (!pristineText.has(el.dataset.eid)) pristineText.set(el.dataset.eid, el.innerHTML);
  });
});
applyTextOverrides();
applyTextStyles();
restoreBlocks();                                   // edits visible in present mode too
applyPromotions();                                 // hide originals that were promoted (no dup)
applyLayouts();                                    // apply each slide's persisted named layout
applyKnobs();                                      // apply each slide's persisted knob values
applySlideTitles();                                // apply persisted page titles
restoreNotes();                                    // recreate persisted notes (hidden for audience)
slides = liveSlides();
loadHistory();                                     // undo/redo baseline (survives our reloads)

// Automation / probe handle: module scope is not visible to page eval, so expose the
// edit operations explicitly. Read-only for the deck model; mutations go through the
// listed ops (they record history + persist like any UI action).
window.__lcDeckEditor = {
  liveSlides, selectedInfo, selectionEls, blockElsOnActiveSlide,
  copySelected, cutSelected, pasteClipboard, duplicateSelected, deleteSelected,
  bumpLayer, toggleLock, alignSelection, distributeSelection, equalSize,
  selectAllBlocks, cycleBlockSelection, setBlockGeom,
  allSelectedEls, allSelectedAuthored, alignAnySelection, distributeAnySelection, equalSizeAny,
  selectAllObjects, cycleAnySelection, deleteAnySelected, duplicateAnySelected,
  toggleFormatBrush, resetSelectedAuthoredAll, toggleHiddenAuthoredSelected, localBoxOf, overlayScale,
  selectAuthored, selectBlock, paintSelLayer,
  canUndo, canRedo, canPaste, undo, redo, addBlock,
  showSlide, enterEdit, exitToPresent, slideStoreBySid, renderBlock, nextId,
  refreshNoteChips, pasteParts: doPasteParts,
  promoteElement, promoteAllOnSlide, eligiblePromote, demoteBlock,
  copySlideToClipboard, copySlideAsImage, buildCopiedSlidePayload, buildOfficeSlideHtml, rasterizeSlideToPng,
  readClipboardPartsSync, classifyClipboardParts, detectExternalSlide, pasteSlidePayloadAsNewSlide, pasteExternalSlideAsNewSlide, pasteImageAsSlide,
  parsePptxBytes, pastePptxSlideAsNewSlide, pastePptxSlidesAsNewSlides, parseRtfToHtml,
  openPasteChooser, openPptxChooser, closePasteChooser,
  get lastPptxParsed() { return lastPptxParsed; },
  get clipboardSlidePayload() { return clipboardSlidePayload; },
  get lastClipCopy() { return lastClipCopy; }, get lastClipPaste() { return lastClipPaste; },
  get store() { return store; }, get editIdx() { return editIdx; },
};

if (sessionStorage.getItem(RESUME_KEY) === '1' || new URLSearchParams(location.search).has('edit')) {  // resume or ?edit=1 deep link
  sessionStorage.removeItem(RESUME_KEY);
  // deck.js boots after us and sets .active from the hash; enter edit on next tick.
  setTimeout(enterEdit, 0);
}

console.info('[editor] ready — "e" edit · "t" theme · deck="%s" · %d slides', DECK_TITLE, slides.length);

// ===========================================================================
// 15. ?selftest=1 — in-page assertions for the EDIT-ONLY behaviour
// ---------------------------------------------------------------------------
// Why in-page: snapping / align / nudge / lock / the knob console only exist
// after a real pointer or keyboard interaction, which `chrome --dump-dom` cannot
// produce and which no Playwright is installed here to drive. So the suite runs
// itself inside the page and writes its verdict into #lcdeck-selftest, where
// qa_smoke.py reads it out of the dumped DOM. Only active with the query flag,
// so a delivered deck never runs it. It mutates the store, hence the reset at
// the end — never point it at a deck whose edits you care about.
// ===========================================================================
if (new URLSearchParams(location.search).has('selftest')) setTimeout(async () => {
  const results = [];
  const t = (name, ok, detail) => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  try {
    enterEdit();
    const slide = liveSlides()[editIdx];
    const sid = sidOf(slide);
    slideStoreBySid(sid).blocks = [];
    const mk2 = (x, y) => {
      const m = { id: nextId(), type: 'html', content: '<p>t</p>', x, y, w: 200, h: 100 };
      slideStoreBySid(sid).blocks.push(m);
      return { m, el: renderBlock(slide, sid, m) };
    };
    const a = mk2(100, 100), b = mk2(303, 400);   // b.x is 3px off a.x -> inside SNAP_TOL

    const snap = computeSnap(slide, sid, { x: 303, y: 400, w: 200, h: 100 }, b.m.id);
    t('snap pulls a near-flush edge into line', snap.dx === -3, `dx=${snap.dx}`);
    t('snap emits a guide for the matched axis', snap.guides.some((g) => g.axis === 'v'),
      JSON.stringify(snap.guides));
    // Pick a box position provably clear of every vertical target on this viewport
    // (hardcoded 717 accidentally sits 3px from slide centre when viewport width is 1440).
    const ovw = overlayBox(slide).w || 1280;
    const vCheck = [0, ovw / 2, ovw, a.m.x, a.m.x + 100, a.m.x + 200];
    let farX = null;
    for (let c = 30; c <= ovw - 230; c += 3) {
      if ([c, c + 100, c + 200].every((p) => vCheck.every((tv) => Math.abs(tv - p) > SNAP_TOL + 1))) { farX = c; break; }
    }
    const far = computeSnap(slide, sid, { x: farX == null ? 40 : farX, y: 613, w: 200, h: 100 }, b.m.id);
    t('snap stays off beyond the tolerance on the unmatched axis',
      farX != null && far.dx === 0 && !far.guides.some((g) => g.axis === 'v'),
      `farX=${farX} dx=${far.dx} guides=${JSON.stringify(far.guides)}`);

    selectBlock(a.el); toggleExtraSel(b.el);
    t('shift-click builds a multi-selection', selectionEls().length === 2,
      String(selectionEls().length));
    alignSelection('left');
    t('align-left flushes the selection', a.m.x === 100 && b.m.x === 100,
      `${a.m.x}/${b.m.x}`);
    nudgeSelection(0, -5);
    t('arrow nudge moves every selected block', a.m.y === 95 && b.m.y === 395,
      `${a.m.y}/${b.m.y}`);
    bumpLayer('front');
    t('layer bump writes a z on the model', (a.m.z || 0) > 0, String(a.m.z));
    clearExtraSel(); selectBlock(b.el); toggleLock();
    t('lock flag set + reflected on the element',
      b.m.locked === true && b.el.classList.contains('eb-locked'));

    // --- convenience ops: duplicate / select-all / equal-size / numeric geometry ---
    clearExtraSel(); selectBlock(a.el);
    const ax = a.m.x, ay = a.m.y;
    duplicateSelected();
    const dupInfo = selectedInfo();
    t('duplicateSelected makes an offset copy',
      !!dupInfo && dupInfo.model.x === ax + 24 && dupInfo.model.y === ay + 24,
      `${dupInfo && dupInfo.model.x}/${dupInfo && dupInfo.model.y}`);
    selectAllBlocks();
    t('selectAllBlocks selects every block on the slide', selectionEls().length === 3,
      String(selectionEls().length));
    equalSize('w');
    const ws = selectionEls().map((el) =>
      slideStoreBySid(sid).blocks.find((x) => x.id === el.dataset.bid).w);
    t('equalSize matches width to the primary', ws.every((w) => w === ws[0]), JSON.stringify(ws));
    setBlockGeom(selectedInfo(), { x: 50, y: 60, w: 220, h: 110 });
    const gi = selectedInfo();
    t('geom input writes x/y/w/h on the model',
      gi.model.x === 50 && gi.model.y === 60 && gi.model.w === 220 && gi.model.h === 110,
      `${gi.model.x}/${gi.model.y}/${gi.model.w}/${gi.model.h}`);

    // --- distribute: 3+ blocks spread evenly between the two extremes ---
    b.m.locked = false; b.el.classList.remove('eb-locked');
    const dModels = slideStoreBySid(sid).blocks;
    dModels[0].x = 0; dModels[1].x = 300; dModels[2].x = 900;
    selectAllBlocks();
    distributeSelection('h');
    const dxs = dModels.map((m) => m.x).sort((p, q) => p - q);
    const centers = dModels.map((m) => m.x + (m.w || 0) / 2);
    const cs = centers.slice().sort((p, q) => p - q);
    t('distribute h evens the center gaps',
      Math.abs((cs[1] - cs[0]) - (cs[2] - cs[1])) <= 1, JSON.stringify(cs));
    t('distribute h keeps extremes in place', dxs[0] === 0 && dxs[2] === 900, JSON.stringify(dxs));

    // --- promote / demote round-trip on a synthetic authored element (same path as thu-ppt) ---
    // thu-ppt text frames (div.thu-t) are editable through the EXTRA_TEXT_SEL pass
    // (leaf divs/spans) — assert the behaviour, not selector membership.
    const probeThut = document.createElement('div');
    probeThut.className = 'thu-t';
    probeThut.textContent = 'probe-t';
    slide.appendChild(probeThut);
    assignEids();
    t('thu-t text frame gets an editable eid', !!probeThut.dataset.eid);
    probeThut.remove();
    assignEids();
    t('promote selector covers thu primitives',
      PROMOTE_SEL.includes('.thu-t') && PROMOTE_SEL.includes('.thu-pic') &&
      PROMOTE_SEL.includes('.thu-table') && PROMOTE_SEL.includes('.thu-chartbox'));
    const probeAuth = document.createElement('div');
    probeAuth.className = 'thu-t';
    probeAuth.textContent = 'probe-authored';
    slide.appendChild(probeAuth);
    assignPids();
    t('authored element gets a pid for promotion', !!probeAuth.dataset.pid);
    const probePromoted = promoteElement(probeAuth);
    t('promoteElement clones to a free block', !!probePromoted);
    t('original is hidden after promote', probeAuth.classList.contains('promoted-hidden'));
    const probePm = probePromoted && slideStoreBySid(sid).blocks.find((b) => b.id === probePromoted.dataset.bid);
    t('promoted block keeps geometry', !!probePm && probePm.x != null && probePm.w > 0);
    if (probePm) demoteBlock(slide, sid, probePm, probePromoted);
    t('demote restores the original', !probeAuth.classList.contains('promoted-hidden'));
    probeAuth.remove();

    // --- note chip: card collapsed by default, chip toggles open/closed ---
    const note = noteEl(slide);
    if (note) {
      const chip = note.parentElement.querySelector(':scope > .notes-chip');
      t('note chip renders in edit mode', !!chip);
      t('note card starts collapsed', !note.classList.contains('notes-open'));
      if (chip) { chip.click(); t('chip click opens the card', note.classList.contains('notes-open')); chip.click(); t('second chip click collapses it', !note.classList.contains('notes-open')); }
    } else t('note chip (no note aside in this deck)', true, 'skipped');

    // --- round-3 unified selection / snap / geo invariants ---
    const snapT = { W: 1280, H: 720, vT: [0, 640, 1280], hT: [0, 360, 720] };
    const snapNear = computeAuthoredSnap(snapT, { x: 637, y: 100, w: 100, h: 50 });
    t('authored snap aligns right edge to slide centre within tolerance', snapNear.dx === 3, `dx=${snapNear.dx}`);
    const outerD = document.createElement('div'), innerD = document.createElement('div');
    outerD.appendChild(innerD);
    const topOnly = topLevelItems([outerD, innerD], true);
    t('multi-move ignores nested child already moved by parent', topOnly.length === 1 && topOnly[0] === outerD, String(topOnly.length));
    clearExtraSel(); clearAuthoredSelection(true);
    selectAllObjects();
    t('selectAllObjects selects objects across selection model', allSelectedEls().length > 0, String(allSelectedEls().length));
    const tabOk = cycleAnySelection(1);
    t('Tab cycles across all object types', tabOk && allSelectedEls().length === 1, String(allSelectedEls().length));
    clearSelection(true); clearAuthoredSelection(true); updateStageHint(); if (window.__lcDeckStudio?.sync) window.__lcDeckStudio.sync();

    t('history can undo after a mutation', canUndo(), `histIdx=${histIdx}`);
    const beforeUndo = histIdx;
    undo();
    t('undo steps back in the history stack', histIdx === beforeUndo - 1, `${beforeUndo}->${histIdx}`);

    const knobSlide = liveSlides().find((s) => s.dataset.knobs);
    if (knobSlide) {
      showSlide(liveSlides().indexOf(knobSlide));
      const panel = document.getElementById('deck-knobs');
      const inputs = panel ? panel.querySelectorAll('input,select').length : 0;
      t('knob console renders one control per declared knob',
        !!panel && panel.style.display === 'block' && inputs === parseKnobs(knobSlide).length,
        `${inputs}/${parseKnobs(knobSlide).length}`);
    } else t('knob console (no knobbed slide in this deck)', true, 'skipped');
    const probeNote = document.createElement('aside');
    probeNote.className = 'notes notes-editing';
    probeNote.innerHTML = '<div class="notes-body">probe</div>';
    liveSlides()[editIdx].appendChild(probeNote);
    t('studio keeps speaker notes out of the canvas',
      getComputedStyle(probeNote).display === 'none',
      getComputedStyle(probeNote).display);
    probeNote.remove();
    t('studio mounts its notes editor in the inspector', !!document.getElementById('lcs-notes'));

    // --- clipboard v2: whole-slide copy/paste payloads, office html, external-slide sniffing ---
    {
      const s0 = liveSlides()[0];
      const pay = buildCopiedSlidePayload(0);
      t('clip: buildCopiedSlidePayload emits a kind:slide payload',
        !!pay && pay.__lcDeckClipboard === 2 && pay.kind === 'slide' && typeof pay.html === 'string' && pay.html.length > 200,
        pay ? `html=${pay.html.length} blocks=${(pay.blocks || []).length}` : 'null');
      t('clip: serialized slide drops editor chrome and re-stamps data-sid',
        !/edit-overlay|data-eid=|contenteditable/.test(pay.html) && /data-sid=/.test(pay.html));
      const mk = '<!--lcdeck-slide:' + b64EncodeUtf8(JSON.stringify(pay)) + '-->';
      const parsed = parseLcSlideMarker(mk);
      t('clip: parseLcSlideMarker round-trips the base64 marker',
        !!parsed && parsed.kind === 'slide' && parsed.title === pay.title);
      t('clip: marker HTML classifies as lc-slide',
        classifyClipboardParts({ html: mk }).kind === 'lc-slide');
      const office = buildOfficeSlideHtml(s0);
      t('clip: buildOfficeSlideHtml emits a 960×540pt abs-positioned snapshot',
        /width:960pt/.test(office) && /height:540pt/.test(office) && /position:absolute/.test(office),
        `len=${office.length}`);
      t('clip: office html has no NaN geometry', !/NaN/.test(office));
      const badFFm = /style="[^"]*font-family:"/.exec(office);
      t('clip: office html font-family values do not break the style attribute',
        !badFFm, badFFm ? office.slice(Math.max(0, badFFm.index - 60), badFFm.index + 80) : '');
      const odoc = new DOMParser().parseFromString(office, 'text/html');
      const oabs = Array.from(odoc.querySelectorAll('div')).filter((d) => d.style.position === 'absolute');
      t('clip: DOMParser keeps every absolute box intact with positive pt sizes',
        oabs.length >= 3 && oabs.every((d) => /pt$/.test(d.style.width) && parseFloat(d.style.width) > 0 && parseFloat(d.style.left) >= 0 && !/NaN/.test(d.getAttribute('style') || '')),
        `parsed=${oabs.length}`);
      t('clip: plain text classifies as plain-text', classifyClipboardParts({ plain: 'hello' }).kind === 'plain-text');
      const fakePPT = '<html xmlns:p="urn:schemas-microsoft-com:office:powerpoint"><head><meta name="ProgId" content="PowerPoint.Slide"></head><body>' +
        '<div style="position:relative;width:960pt;height:540pt">' +
        '<div style="position:absolute;left:50pt;top:40pt;width:700pt;height:60pt;font-size:30pt">整页标题</div>' +
        '<div style="position:absolute;left:50pt;top:150pt;width:700pt;height:60pt;font-size:18pt">正文对象</div>' +
        '</div></body></html>';
      const ext = detectExternalSlide({ html: fakePPT });
      t('clip: PowerPoint/WPS slide HTML is sniffed as an external slide', !!ext && ext.isSlide === true && ext.shapes.length === 2,
        ext && ext.reason);
      const art = detectExternalSlide({ html: '<p>just a paragraph of text</p>' });
      t('clip: ordinary body HTML is not mistaken for a slide', !art.isSlide);
      const np0 = liveSlides().length;
      const sidNew = pasteSlidePayloadAsNewSlide(pay);
      t('clip: pasteSlidePayloadAsNewSlide appends a page with editable blocks',
        !!sidNew && liveSlides().length === np0 + 1 && (slideStoreBySid(sidNew).blocks || []).length === (pay.blocks || []).length,
        `pages=${liveSlides().length}`);
      undo();
      t('clip: one undo removes the pasted page', liveSlides().length === np0, `pages=${liveSlides().length}`);
      showSlide(0);

      // --- clipboard v2 / PPTX file: in-page stored-ZIP fixture → parse → classify → paste ---
      {
        const enc = new TextEncoder();
        const abs64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const zipStore = (files) => {
          const u16 = (a, v) => { a.push(v & 255, (v >> 8) & 255); };
          const u32 = (a, v) => { a.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); };
          const parts = [], central = [];
          let off = 0;
          files.forEach(([name, data]) => {
            const nb = enc.encode(name);
            const db = (data instanceof Uint8Array) ? data : enc.encode(String(data));
            const lh = []; u32(lh, 0x04034b50); u16(lh, 20); u16(lh, 0); u16(lh, 0); u16(lh, 0); u16(lh, 0);
            u32(lh, 0); u32(lh, db.length); u32(lh, db.length); u16(lh, nb.length); u16(lh, 0);
            parts.push(new Uint8Array(lh), nb, db);
            const ch = []; u32(ch, 0x02014b50); u16(ch, 20); u16(ch, 20); u16(ch, 0); u16(ch, 0); u16(ch, 0); u16(ch, 0);
            u32(ch, 0); u32(ch, db.length); u32(ch, db.length); u16(ch, nb.length); u16(ch, 0); u16(ch, 0); u16(ch, 0); u16(ch, 0);
            u32(ch, 0); u32(ch, off);
            central.push(new Uint8Array(ch), nb);
            off += lh.length + nb.length + db.length;
          });
          let cdSize = 0; central.forEach((c) => { cdSize += c.length; });
          const eo = []; u32(eo, 0x06054b50); u16(eo, 0); u16(eo, 0); u16(eo, files.length); u16(eo, files.length);
          u32(eo, cdSize); u32(eo, off); u16(eo, 0);
          const chunks = parts.concat(central, [new Uint8Array(eo)]);
          let total = 0; chunks.forEach((c) => { total += c.length; });
          const out = new Uint8Array(total); let p = 0;
          chunks.forEach((c) => { out.set(c, p); p += c.length; });
          return out;
        };
        const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
        const presXml = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
        const presRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>';
        const slide1Xml = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg><p:spTree>' +
          '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Fill"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="AABBCC"/></a:solidFill></p:spPr></p:sp>' +
          '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="304800" y="228600"/><a:ext cx="6096000" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="3200" b="1"><a:solidFill><a:srgbClr val="112233"/></a:solidFill><a:latin typeface="Microsoft YaHei"/></a:rPr><a:t>标题页一</a:t></a:r></a:p></p:txBody></p:sp>' +
          '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="304800" y="1524000"/><a:ext cx="2540000" cy="635000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="1270000"/></a:tblGrid><a:tr h="635000"><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:rPr><a:t>甲</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400"/><a:t>乙</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>' +
          '</p:spTree></p:cSld></p:sld>';
        const slide2Xml = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>' +
          '<p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="1270000" y="635000"/><a:ext cx="2540000" cy="1270000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>' +
          '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="381000" y="3048000"/><a:ext cx="5080000" cy="635000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000"/><a:t>第二页文字</a:t></a:r></a:p></p:txBody></p:sp>' +
          '</p:spTree></p:cSld></p:sld>';
        const slide2Rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/img1.png"/></Relationships>';
        const png1x1 = abs64('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
        const pptxFixture = zipStore([
          ['ppt/presentation.xml', presXml],
          ['ppt/_rels/presentation.xml.rels', presRels],
          ['ppt/slides/slide1.xml', slide1Xml],
          ['ppt/slides/slide2.xml', slide2Xml],
          ['ppt/slides/_rels/slide2.xml.rels', slide2Rels],
          ['ppt/media/img1.png', png1x1],
        ]);
        const parsedP = await parsePptxBytes(pptxFixture);
        const s2 = parsedP.slides[0], s1 = parsedP.slides[1];
        t('clip: parsePptxBytes reads a stored-ZIP PPTX in sldIdLst order (2 slides, 960×540pt)',
          parsedP.count === 2 && s2.path === 'ppt/slides/slide2.xml' && s1.path === 'ppt/slides/slide1.xml' && Math.round(parsedP.sizePt.w) === 960 && Math.round(parsedP.sizePt.h) === 540,
          `count=${parsedP.count} ${parsedP.slides.map((s) => s.path).join(',')} ${parsedP.sizePt.w}×${parsedP.sizePt.h}`);
        const s2img = s2.shapes.find((x) => x.kind === 'img');
        const s2txt = s2.shapes.find((x) => x.kind === 'text');
        t('clip: PPTX picture resolves its media rel to a data URL with pt geometry',
          !!s2img && /^data:image\/png;base64,/.test(s2img.src || '') && s2img.x === 100 && s2img.y === 50 && s2img.w === 200 && s2img.h === 100,
          s2img ? `${s2img.x},${s2img.y} ${s2img.w}×${s2img.h} ${String(s2img.src).slice(0, 30)}` : 'none');
        t('clip: PPTX text shape keeps run size/coords and paragraph text',
          !!s2txt && s2txt.text === '第二页文字' && s2txt.fsPt === 20 && s2txt.x === 30 && s2txt.y === 240 && s2txt.w === 400 && s2txt.h === 50,
          s2txt ? `${s2txt.text} ${s2txt.fsPt}pt @${s2txt.x},${s2txt.y}` : 'none');
        const s1txt = s1.shapes.find((x) => x.kind === 'text');
        const s1fill = s1.shapes.find((x) => x.kind === 'fill');
        const s1tbl = s1.shapes.find((x) => x.kind === 'table');
        t('clip: PPTX rect fill + styled title + table parse with slide background',
          !!s1txt && s1txt.text === '标题页一' && s1txt.fsPt === 32 && s1txt.bold === true && s1txt.color === '#112233' && s1txt.x === 24 && s1txt.y === 18 && s1txt.w === 480 && s1txt.h === 60
            && !!s1fill && s1fill.bg === '#AABBCC' && s1fill.w === 100 && s1fill.h === 50
            && !!s1tbl && /<td/.test(s1tbl.html || '') && s1tbl.text === '甲 乙' && s1.bg === '#FFFFFF',
          `txt=${s1txt && s1txt.text} fill=${s1fill && s1fill.bg} tbl=${s1tbl ? 'ok' : 'no'} bg=${s1.bg}`);
        t('clip: PPTX slide title comes from the first text shape',
          s2.title === '第二页文字' && s1.title === '标题页一', `${s2.title} | ${s1.title}`);
        const fP = new File([pptxFixture], '夹具.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
        t('clip: a .pptx File classifies as pptx-file', classifyClipboardParts({ pptxFile: fP }).kind === 'pptx-file');
        let badErr = '';
        try { await parsePptxBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])); } catch (e) { badErr = String((e && e.message) || e); }
        t('clip: corrupt PPTX bytes reject with a diagnostic error', /zip|pptx/i.test(badErr), badErr.slice(0, 60));
        const npP = liveSlides().length;
        const sidP = await pastePptxSlideAsNewSlide(parsedP, 0);
        const pBlocks = sidP ? (slideStoreBySid(sidP).blocks || []) : [];
        t('clip: pastePptxSlideAsNewSlide appends a page with one editable block per shape',
          !!sidP && liveSlides().length === npP + 1 && pBlocks.length === s2.shapes.length && pBlocks.some((b) => /第二页文字/.test(b.content || '')),
          `pages=${liveSlides().length} blocks=${pBlocks.length}/${s2.shapes.length}`);
        let allIn = false;
        const pEl = liveSlides().find((s) => sidOf(s) === sidP);
        if (pEl && pBlocks.length) {
          const srP = slideCanvasScreenRect(pEl);
          allIn = pBlocks.every((b) => {
            const be = pEl.querySelector(`.edit-block[data-bid="${b.id}"]`);
            if (!be) return false;
            const r = screenRectOf(be);
            return r.w > 0 && r.h > 0 && r.x >= srP.x - 8 && r.y >= srP.y - 8 && r.x + r.w <= srP.x + srP.w + 8 && r.y + r.h <= srP.y + srP.h + 10;
          });
        }
        t('clip: pasted PPTX blocks stay inside the slide canvas', allIn);
        undo();
        t('clip: one undo removes the pasted PPTX page', liveSlides().length === npP, `pages=${liveSlides().length}`);
        const sidsAll = await pastePptxSlidesAsNewSlides(parsedP);
        t('clip: pastePptxSlidesAsNewSlides inserts every page in one batch',
          Array.isArray(sidsAll) && sidsAll.length === 2 && liveSlides().length === npP + 2,
          `pages=${liveSlides().length} sids=${sidsAll && sidsAll.length}`);
        undo();
        t('clip: one undo removes the whole pasted PPTX batch', liveSlides().length === npP, `pages=${liveSlides().length}`);
        showSlide(0);

        // --- PPTX picture geometry/effects: a:srcRect crop + flipH/flipV + a:alphaModFix opacity ---
        {
          const gEmu = (pt) => Math.round(pt * 12700);
          const gPic = (id, name, x, y, w, h, opts) => {
            opts = opts || {};
            return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${opts.blip || '<a:blip r:embed="rId2"/>'}${opts.srcRect || ''}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm${opts.xfrm || ''}><a:off x="${gEmu(x)}" y="${gEmu(y)}"/><a:ext cx="${gEmu(w)}" cy="${gEmu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
          };
          const gSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + gPic(2, 'Crop', 80, 60, 300, 200, { srcRect: '<a:srcRect l="10000" t="20000" r="30000" b="10000"/>' })
            + gPic(3, 'FlipHV', 420, 60, 180, 120, { xfrm: ' flipH="1" flipV="1"' })
            + gPic(4, 'Alpha', 640, 60, 180, 120, { blip: '<a:blip r:embed="rId2"><a:alphaModFix amt="40000"/></a:blip>' })
            + gPic(5, 'Plain', 80, 300, 180, 120)
            + gPic(6, 'BadCrop', 300, 300, 180, 120, { srcRect: '<a:srcRect l="60000" r="60000"/>' })
            + '<p:sp><p:nvSpPr><p:cNvPr id="7" name="Caption"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="6604000" y="3810000"/><a:ext cx="4064000" cy="889000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000"/><a:t>几何保真对照</a:t></a:r></a:p></p:txBody></p:sp>'
            + '</p:spTree></p:cSld></p:sld>';
          const gPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const gPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const gSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/geom.png"/></Relationships>';
          const gPptx = zipStore([
            ['ppt/presentation.xml', gPres], ['ppt/_rels/presentation.xml.rels', gPresRels],
            ['ppt/slides/slide1.xml', gSlide], ['ppt/slides/_rels/slide1.xml.rels', gSlideRels],
            ['ppt/media/geom.png', png1x1],
          ]);
          const gParsed = await parsePptxBytes(gPptx);
          const gShapeList = (gParsed.slides[0] && gParsed.slides[0].shapes) || [];
          const gImgs = gShapeList.filter((x) => x.kind === 'img');
          const gCrop = gImgs[0] || {}, gFlip = gImgs[1] || {}, gAlpha = gImgs[2] || {}, gPlain = gImgs[3] || {}, gBad = gImgs[4] || {};
          const gTxt = gShapeList.find((x) => x.kind === 'text') || {};
          t('clip: PPTX pic parses srcRect crop (fractions), flipH/flipV and alphaModFix opacity',
            gImgs.length === 5 && gCrop.x === 80 && gCrop.y === 60 && gCrop.w === 300 && gCrop.h === 200
              && !!gCrop.crop && gCrop.crop.l === 0.1 && gCrop.crop.t === 0.2 && gCrop.crop.r === 0.3 && gCrop.crop.b === 0.1
              && !('flipH' in gCrop) && !('flipV' in gCrop) && !('opacity' in gCrop)
              && gFlip.flipH === true && gFlip.flipV === true && !('crop' in gFlip) && !('opacity' in gFlip)
              && gAlpha.opacity === 0.4 && !('crop' in gAlpha) && !('flipH' in gAlpha) && !('flipV' in gAlpha)
              && !('crop' in gPlain) && !('flipH' in gPlain) && !('flipV' in gPlain) && !('opacity' in gPlain),
            JSON.stringify({ crop: gCrop.crop, flip: [gFlip.flipH, gFlip.flipV], op: gAlpha.opacity }));
          t('clip: invalid srcRect (l+r>=98%) is ignored and text shape gets no picture fields',
            !('crop' in gBad) && !('flipH' in gBad) && !('opacity' in gBad) && gTxt.text === '几何保真对照' && !('crop' in gTxt) && !('flipH' in gTxt),
            JSON.stringify(gBad).slice(0, 80));
          const npG = liveSlides().length;
          const sidG = await pastePptxSlideAsNewSlide(gParsed, 0);
          const gBlocks = sidG ? (slideStoreBySid(sidG).blocks || []) : [];
          const gEl = liveSlides().find((s) => sidOf(s) === sidG);
          const gCropBlk = gBlocks.find((b) => /position:absolute;width:166\.667%;height:142\.857%;left:-16\.667%;top:-28\.571%;/.test(b.content || '')) || {};
          const gFlipBlk = gBlocks.find((b) => b.flipH === true && b.flipV === true) || {};
          const gAlphaBlk = gBlocks.find((b) => /;opacity:0\.400;/.test(b.content || '')) || {};
          const gPlainBlks = gBlocks.filter((b) => /<img /.test(b.content || '') && !/<div style="position:relative/.test(b.content || ''));
          t('clip: pasted crop pic renders wrapper + source-rect stretched img at fixed percentages',
            !!sidG && liveSlides().length === npG + 1 && gBlocks.length === 6 && !!gCropBlk.id && gCropBlk.h > 0
              && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;"><img /.test(gCropBlk.content || '')
              && /object-fit:fill/.test(gCropBlk.content || ''),
            `pages=${liveSlides().length} blocks=${gBlocks.length} crop=${(gCropBlk.content || '').slice(0, 90)}`);
          t('clip: pasted flip pic keeps ONE source of truth — flipH/flipV on the block model, inner content is a plain <img> (no wrapper scale); alphaModFix renders opacity 0.400',
            !!gFlipBlk.id && gFlipBlk.flipH === true && gFlipBlk.flipV === true
              && /^<img src="data:image\/png;base64,[^"]+" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">$/.test(gFlipBlk.content || '')
              && !/scaleX|scaleY/.test(gFlipBlk.content || '')
              && !!gAlphaBlk.id && !('flipH' in gAlphaBlk) && !('flipV' in gAlphaBlk)
              && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;"><img /.test(gAlphaBlk.content || '')
              && /;opacity:0\.400;/.test(gAlphaBlk.content || ''),
            `flip=${JSON.stringify({ fh: gFlipBlk.flipH, fv: gFlipBlk.flipV, c: (gFlipBlk.content || '').slice(0, 60) })}`);
          t('clip: plain, invalid-crop and flipped pics keep the original single <img> markup (no wrapper)',
            gPlainBlks.length === 3 && gPlainBlks.every((b) => /^<img src="data:image\/png;base64,[^"]+" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">$/.test(b.content || '') && !/scale[XY]/.test(b.content || '')),
            `count=${gPlainBlks.length}`);
          let gDomOk = false, gIn = false, gCropRatio = [];
          if (gEl && gCropBlk.id && gFlipBlk.id && gAlphaBlk.id) {
            try {
              const cBe = gEl.querySelector(`.edit-block[data-bid="${gCropBlk.id}"]`);
              const cWrap = cBe && cBe.querySelector('div[style*="position:relative"]');
              const cImg = cWrap && cWrap.querySelector('img');
              if (cWrap && cImg) {
                const wr = cWrap.getBoundingClientRect(), ir = cImg.getBoundingClientRect();
                gCropRatio = [ir.width / wr.width, ir.height / wr.height, (ir.left - wr.left) / wr.width, (ir.top - wr.top) / wr.height];
                gDomOk = wr.width > 0 && Math.abs(gCropRatio[0] - 100 / 60) < 0.03 && Math.abs(gCropRatio[1] - 100 / 70) < 0.03
                  && Math.abs(gCropRatio[2] + 10 / 60) < 0.03 && Math.abs(gCropRatio[3] + 20 / 70) < 0.03;
                const fBe = gEl.querySelector(`.edit-block[data-bid="${gFlipBlk.id}"]`);
                const fTf = fBe ? getComputedStyle(fBe).transform : '';
                const fInner = fBe ? getComputedStyle(fBe.querySelector('img')).transform : '';
                gDomOk = gDomOk && /matrix\(-1,\s*0,\s*0,\s*-1,/.test(fTf)
                  && fInner === 'none' && fBe.style.transformOrigin === '50% 50%';
                const aBe = gEl.querySelector(`.edit-block[data-bid="${gAlphaBlk.id}"]`);
                const aImg = aBe && aBe.querySelector('img');
                const aOp = aImg ? parseFloat(getComputedStyle(aImg).opacity) : -1;
                gDomOk = gDomOk && Math.abs(aOp - 0.4) < 0.01;
                const pBe = gEl.querySelector(`.edit-block[data-bid="${gPlainBlks[0] && gPlainBlks[0].id}"]`);
                gDomOk = gDomOk && !!pBe && !pBe.querySelector('div[style*="position:relative"]');
              }
              const srG = slideCanvasScreenRect(gEl);
              gIn = gBlocks.every((b) => {
                const be = gEl.querySelector(`.edit-block[data-bid="${b.id}"]`);
                if (!be) return false;
                const r = screenRectOf(be);
                return r.w > 0 && r.h > 0 && r.x >= srG.x - 8 && r.y >= srG.y - 8 && r.x + r.w <= srG.x + srG.w + 8 && r.y + r.h <= srG.y + srG.h + 10;
              });
            } catch (_) {}
          }
          t('clip: crop/flip/opacity DOM computed geometry matches the contract', gDomOk, JSON.stringify(gCropRatio.map((n) => Math.round(n * 1000) / 1000)));
          t('clip: pasted geometry-fixture blocks stay inside the slide canvas', gIn);
          undo();
          t('clip: one undo removes the pasted geometry-fixture page', liveSlides().length === npG, `pages=${liveSlides().length}`);
          showSlide(0);
        }

        // --- PPTX p:sp picture fill (a:blipFill + stretch) + preset geometry (roundRect / ellipse) ---
        {
          const fPx = (pt) => Math.round(pt * 12700);
          const fXf = (x, y, w, h, attrs) => `<a:xfrm${attrs || ''}><a:off x="${fPx(x)}" y="${fPx(y)}"/><a:ext cx="${fPx(w)}" cy="${fPx(h)}"/></a:xfrm>`;
          const fGeom = (kind, adj) => (kind === 'roundRect' && typeof adj === 'number')
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`
            : `<a:prstGeom prst="${kind || 'rect'}"><a:avLst/></a:prstGeom>`;
          const FSTR = '<a:stretch><a:fillRect/></a:stretch>';
          const FTILE = '<a:tile tx="0" ty="0" sx="100000" sy="100000"/>';
          const fPicXml = (id, nm, x, y, w, h, o) => {
            o = o || {};
            return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${o.bf || ('<a:blip r:embed="rId2"/>' + FSTR)}</p:blipFill><p:spPr>${fXf(x, y, w, h)}${fGeom(o.geom, o.adj)}</p:spPr></p:pic>`;
          };
          const fSpXml = (id, nm, x, y, w, h, fill, o) => {
            o = o || {};
            return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${nm}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${fXf(x, y, w, h, o.xfrm)}${fGeom(o.geom, o.adj)}${fill || ''}</p:spPr>${o.txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000"/><a:t>${o.txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          };
          const fSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + fPicXml(2, 'PicRoundRect', 40, 40, 200, 150, { geom: 'roundRect', adj: 25000 })
            + fPicXml(3, 'PicEllipse', 260, 40, 200, 150, { geom: 'ellipse' })
            + fSpXml(4, 'SpBlipCrop', 480, 40, 200, 150, '<a:blipFill><a:blip r:embed="rId2"/><a:srcRect l="10000" t="10000" r="20000" b="10000"/>' + FSTR + '</a:blipFill>')
            + fSpXml(5, 'SpBlipFlip', 700, 40, 180, 150, '<a:blipFill><a:blip r:embed="rId2"/>' + FSTR + '</a:blipFill>', { xfrm: ' flipH="1" flipV="1"' })
            + fSpXml(6, 'SpBlipAlphaRound', 40, 230, 200, 150, '<a:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="40000"/></a:blip>' + FSTR + '</a:blipFill>', { geom: 'roundRect' })
            + fSpXml(7, 'SpSolidEllipse', 260, 230, 200, 150, '<a:solidFill><a:srgbClr val="3366CC"/></a:solidFill>', { geom: 'ellipse' })
            + fSpXml(8, 'SpSolidRect', 480, 230, 200, 150, '<a:solidFill><a:srgbClr val="AABBCC"/></a:solidFill>')
            + fSpXml(9, 'SpSolidRoundClamp', 700, 230, 180, 150, '<a:solidFill><a:srgbClr val="EE8822"/></a:solidFill>', { geom: 'roundRect', adj: 90000 })
            + fPicXml(10, 'PicRoundZero', 40, 420, 160, 80, { geom: 'roundRect', adj: 0 })
            + fPicXml(11, 'PicTile', 220, 420, 160, 80, { bf: '<a:blip r:embed="rId2"/>' + FTILE })
            + fSpXml(12, 'SpTileFallback', 400, 420, 160, 80, '<a:blipFill><a:blip r:embed="rId2"/>' + FTILE + '</a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>')
            + fSpXml(13, 'Caption', 600, 420, 300, 60, '', { txt: '填充与几何对照' })
            + '</p:spTree></p:cSld></p:sld>';
          const fPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const fPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const fSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const fPptx = zipStore([
            ['ppt/presentation.xml', fPres], ['ppt/_rels/presentation.xml.rels', fPresRels],
            ['ppt/slides/slide1.xml', fSlide], ['ppt/slides/_rels/slide1.xml.rels', fSlideRels],
            ['ppt/media/quad.png', png1x1],
          ]);
          const fParsed = await parsePptxBytes(fPptx);
          const fS0 = fParsed.slides[0] || {};
          const fSl = fS0.shapes || [];
          const fImgs = fSl.filter((x) => x.kind === 'img');
          const fFills = fSl.filter((x) => x.kind === 'fill');
          const fText = fSl.find((x) => x.kind === 'text') || {};
          const fI1 = fImgs[0] || {}, fI2 = fImgs[1] || {}, fI3 = fImgs[2] || {}, fI4 = fImgs[3] || {}, fI5 = fImgs[4] || {}, fI9 = fImgs[5] || {};
          const fI11 = fImgs[6] || {}, fI12 = fImgs[7] || {};
          const fF6 = fFills[0] || {}, fF7 = fFills[1] || {}, fF8 = fFills[2] || {};
          t('clip: PPTX preset geometry parses ellipse + roundRect adj (default 16667, clamp 0..50000)',
            !!fI1.geom && fI1.geom.prst === 'roundRect' && fI1.geom.adj === 0.25
              && !!fI2.geom && fI2.geom.prst === 'ellipse' && !('adj' in fI2.geom)
              && fI1.x === 40 && fI1.y === 40 && fI1.w === 200 && fI1.h === 150
              && !!fF8.geom && fF8.geom.prst === 'roundRect' && fF8.geom.adj === 0.5
              && !!fF6.geom && fF6.geom.prst === 'ellipse'
              && !('geom' in fI9) && !('geom' in fF7),
            JSON.stringify({ i1: fI1.geom, i2: fI2.geom, f6: fF6.geom, f8: fF8.geom, i9: fI9.geom }));
          t('clip: p:sp blipFill parses as img with srcRect crop / flip / alphaModFix + roundRect (default adj)',
            fImgs.length === 8 && fFills.length === 3 && fS0.skipped === 0 && fText.text === '填充与几何对照'
              && fI3.src === fI1.src && fI3.x === 480 && fI3.y === 40 && fI3.w === 200 && fI3.h === 150
              && !!fI3.crop && fI3.crop.l === 0.1 && fI3.crop.t === 0.1 && fI3.crop.r === 0.2 && fI3.crop.b === 0.1 && !('geom' in fI3)
              && fI4.flipH === true && fI4.flipV === true && !('geom' in fI4) && !('crop' in fI4)
              && fI5.opacity === 0.4 && !!fI5.geom && fI5.geom.prst === 'roundRect' && fI5.geom.adj === 0.1667 && !('crop' in fI5),
            JSON.stringify({ n: fSl.length, imgs: fImgs.length, fills: fFills.length, sk: fS0.skipped, g5: fI5.geom }));
          t('clip: a:tile-only blipFill parses as img with tile (p:pic + p:sp; blipFill beats solidFill)',
            fI11.kind === 'img' && !!fI11.tile && fI11.tile.w === 0.75 && fI11.tile.h === 0.75 && fI11.tile.nw === 1 && fI11.tile.nh === 1
              && fI11.tile.sx === 1 && fI11.tile.sy === 1 && fI11.tile.tx === 0 && fI11.tile.ty === 0 && fI11.tile.algn === 'tl' && !('flip' in fI11.tile)
              && !('crop' in fI11) && !('geom' in fI11)
              && fI12.kind === 'img' && !!fI12.tile && fI12.tile.w === 0.75 && fI12.tile.h === 0.75 && fI12.tile.algn === 'tl' && !('crop' in fI12)
              && fI9.kind === 'img' && !('geom' in fI9) && !('crop' in fI9) && !('opacity' in fI9) && !('tile' in fI9)
              && fF7.bg === '#AABBCC' && fS0.skipped === 0 && fFills.length === 3,
            JSON.stringify({ t11: fI11.tile, t12: fI12.tile, fills: fFills.length }).slice(0, 160));
          const npF = liveSlides().length;
          const sidF = await pastePptxSlideAsNewSlide(fParsed, 0);
          const fBlocks = sidF ? (slideStoreBySid(sidF).blocks || []) : [];
          const fEl = liveSlides().find((s) => sidOf(s) === sidF);
          const fbRound = fBlocks.find((b) => /border-radius:18\.750% \/ 25\.000%;/.test(b.content || '')) || {};
          const fbEllipsePic = fBlocks.find((b) => /<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;border-radius:50%;"><img /.test(b.content || '')) || {};
          const fbCrop = fBlocks.find((b) => /position:absolute;width:142\.857%;height:125\.000%;left:-14\.286%;top:-12\.500%;/.test(b.content || '')) || {};
          const fbFlip = fBlocks.find((b) => b.flipH === true && b.flipV === true) || {};
          const rad5 = 0.1667 * 150;
          const f5Exp = `border-radius:${(rad5 / 200 * 100).toFixed(3)}% / ${(rad5 / 150 * 100).toFixed(3)}%;`;
          const fbAlphaRound = fBlocks.find((b) => /;opacity:0\.400;/.test(b.content || '') && (b.content || '').includes(f5Exp)) || {};
          const fbFillEllipse = fBlocks.find((b) => (b.content || '') === '<div style="width:100%;height:100%;background:#3366CC;border-radius:50%;"></div>') || {};
          const fbFillRect = fBlocks.find((b) => (b.content || '') === '<div style="width:100%;height:100%;background:#AABBCC;border-radius:2px"></div>') || {};
          const fbFillClamp = fBlocks.find((b) => /border-radius:41\.667% \/ 50\.000%;/.test(b.content || '')) || {};
          const fbTileImgs = fBlocks.filter((b) => /<svg class="lc-tile" /.test(b.content || ''));
          t('clip: pasted preset-geometry pics/fills render border-radius (50% ellipse, roundRect % from adj)',
            !!sidF && liveSlides().length === npF + 1 && fBlocks.length === 12
              && !!fbRound.id && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;border-radius:18\.750% \/ 25\.000%;"><img src="data:image\/png/.test(fbRound.content || '')
              && !!fbEllipsePic.id && !!fbFillEllipse.id && !!fbFillRect.id && !!fbFillClamp.id && fbTileImgs.length === 2
              && fbAlphaRound.id && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;border-radius:[^"]+"><img /.test(fbAlphaRound.content || ''),
            `pages=${liveSlides().length} blocks=${fBlocks.length} round=${(fbRound.content || '').slice(0, 96)}`);
          t('clip: sp blipFill keeps crop/alphaModFix rendering; flip lives on the block model (inner plain img, no wrapper scale); plain pic markup unchanged',
            !!fbCrop.id && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;"><img src="data:image\/png;base64,[^"]+" style="position:absolute;width:142\.857%;height:125\.000%;left:-14\.286%;top:-12\.500%;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent;display:block;object-fit:fill;" alt=""><\/div>$/.test(fbCrop.content || '')
              && !!fbFlip.id && fbFlip.flipH === true && fbFlip.flipV === true
              && /^<img src="data:image\/png;base64,[^"]+" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">$/.test(fbFlip.content || '')
              && fBlocks.filter((b) => /^<img src="data:image\/png;base64,[^"]+" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">$/.test(b.content || '')).length === 2,
            `crop=${!!fbCrop.id} flip=${!!fbFlip.id} fh=${fbFlip.flipH} fv=${fbFlip.flipV}`);
          const tileRe = /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;"><svg class="lc-tile" width="100%" height="100%" viewBox="0 0 160 80" preserveAspectRatio="none" style="width:100%;height:100%;display:block;"><defs><pattern id="(lctp\d+)" patternUnits="userSpaceOnUse" width="0\.75" height="0\.75" x="0" y="0"><image href="data:image\/png;base64,[^"]+" x="0" y="0" width="0\.75" height="0\.75" preserveAspectRatio="none"\/><\/pattern><\/defs><rect width="100%" height="100%" fill="url\(#\1\)"\/><\/svg><\/div>$/;
          t('clip: a:tile-only img renders an inline SVG pattern (viewBox=shape box, 0.75×0.75pt cell, unique pattern ids)',
            fbTileImgs.length === 2 && fbTileImgs.every((b) => tileRe.test(b.content || ''))
              && !fBlocks.some((b) => (b.content || '').includes('background:#22AA66')),
            fbTileImgs.map((b) => (b.content || '').slice(0, 120)).join(' | ').slice(0, 200));
          let fDomOk = false, fIn = false, fSvgDom = false, fFlipDom = false;
          if (fEl && fbRound.id && fbEllipsePic.id && fbFillEllipse.id) {
            try {
              const rBe = fEl.querySelector(`.edit-block[data-bid="${fbRound.id}"]`);
              const rWrap = rBe && rBe.querySelector('div[style*="position:relative"]');
              const rBr = rWrap ? getComputedStyle(rWrap).borderTopLeftRadius : '';
              const eBe = fEl.querySelector(`.edit-block[data-bid="${fbEllipsePic.id}"]`);
              const eWrap = eBe && eBe.querySelector('div[style*="position:relative"]');
              const eBr = eWrap ? getComputedStyle(eWrap).borderTopLeftRadius : '';
              const feBe = fEl.querySelector(`.edit-block[data-bid="${fbFillEllipse.id}"]`);
              const feEl = feBe && feBe.querySelector('div[style*="border-radius:50%"]');
              const feBr = feEl ? getComputedStyle(feEl).borderTopLeftRadius : '';
              const frBe = fEl.querySelector(`.edit-block[data-bid="${fbFillRect.id}"]`);
              const frEl = frBe && frBe.querySelector('div[style*="border-radius:2px"]');
              fDomOk = !!rWrap && !!rBr && rBr !== '0px' && !!eWrap && !!eBr && eBr !== '0px' && !!feEl && !!feBr && feBr !== '0px' && !!frEl;
              const flBe = fEl.querySelector(`.edit-block[data-bid="${fbFlip && fbFlip.id}"]`);
              fFlipDom = !!flBe && /matrix\(-1,\s*0,\s*0,\s*-1,/.test(getComputedStyle(flBe).transform)
                && getComputedStyle(flBe.querySelector('img')).transform === 'none' && flBe.style.transformOrigin === '50% 50%';
              const srF = slideCanvasScreenRect(fEl);
              fIn = fBlocks.every((b) => {
                const be = fEl.querySelector(`.edit-block[data-bid="${b.id}"]`);
                if (!be) return false;
                const r = screenRectOf(be);
                return r.w > 0 && r.h > 0 && r.x >= srF.x - 8 && r.y >= srF.y - 8 && r.x + r.w <= srF.x + srF.w + 8 && r.y + r.h <= srF.y + srF.h + 10;
              });
            } catch (_) {}
          }
          t('clip: preset-geometry DOM has non-zero computed border-radius; flip block outer transform is matrix(-1,0,0,-1) with inner img untransformed; all blocks inside canvas', fDomOk && fIn && fFlipDom);
          if (fEl && fbTileImgs.length === 2) {
            try {
              const svgT = fEl.querySelector(`.edit-block[data-bid="${fbTileImgs[0].id}"] svg.lc-tile`);
              const rT = svgT ? svgT.getBoundingClientRect() : null;
              const patT = svgT ? svgT.querySelector('pattern') : null;
              const rectT = svgT ? svgT.querySelector('rect') : null;
              const patId = patT ? patT.getAttribute('id') : '';
              fSvgDom = !!svgT && getComputedStyle(svgT).display === 'block' && !!rT && rT.width > 10 && rT.height > 5
                && /^lctp\d+$/.test(patId || '') && (rectT ? rectT.getAttribute('fill') : '') === `url(#${patId})`;
            } catch (_) {}
          }
          t('clip: tile SVG resolves in DOM (block display, real box, rect fill → its own pattern id)', fSvgDom);
          undo();
          t('clip: one undo removes the pasted fill/geometry fixture page', liveSlides().length === npF, `pages=${liveSlides().length}`);
          showSlide(0);
        }

        // — PPTX preset clip-path geometry + a:gradFill (sorted stops, angle 0/90/270, schemeClr,
        //   single-stop fallback, transparent stops skipped, radial a:path circle at 50% 50%) —
        try {
          const ggXf = (x, y, w, h) => `<a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const ggGeom = (k, adj) => k === 'roundRect' && adj != null
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`
            : `<a:prstGeom prst="${k || 'rect'}"><a:avLst/></a:prstGeom>`;
          const ggGs = (pos, body) => `<a:gs pos="${pos}">${body}</a:gs>`;
          const ggGrad = (stops, tail) => `<a:gradFill><a:gsLst>${stops}</a:gsLst>${tail || ''}</a:gradFill>`;
          const ggSolid = (c) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
          const ggLin = (ang) => `<a:lin ang="${ang}" scaled="1"/>`;
          const ggSp = (id, x, y, w, h, fill, o) => {
            o = o || {};
            return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${ggXf(x, y, w, h)}${ggGeom(o.geom, o.adj)}${fill || ''}</p:spPr>${o.txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${o.txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          };
          const ggPic = (id, x, y, w, h, o) => {
            o = o || {};
            return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="P${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${ggXf(x, y, w, h)}${ggGeom(o.geom, o.adj)}</p:spPr></p:pic>`;
          };
          const GG_POLY = {
            triangle: '50% 0%, 100% 100%, 0% 100%',
            rtTriangle: '0% 0%, 0% 100%, 100% 100%',
            diamond: '50% 0%, 100% 50%, 50% 100%, 0% 50%',
            parallelogram: '25% 0%, 100% 0%, 75% 100%, 0% 100%',
            trapezoid: '25% 0%, 75% 0%, 100% 100%, 0% 100%',
            pentagon: '50% 0%, 100% 38%, 82% 100%, 18% 100%, 0% 38%',
            hexagon: '25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%',
            octagon: '30% 0%, 70% 0%, 100% 30%, 100% 70%, 70% 100%, 30% 100%, 0% 70%, 0% 30%',
            chevron: '0% 0%, 75% 0%, 100% 50%, 75% 100%, 0% 100%, 25% 50%',
            homePlate: '0% 0%, 75% 0%, 100% 50%, 75% 100%, 0% 100%',
            rightArrow: '0% 30%, 65% 30%, 65% 0%, 100% 50%, 65% 100%, 65% 70%, 0% 70%',
            leftArrow: '100% 30%, 35% 30%, 35% 0%, 0% 50%, 35% 100%, 35% 70%, 100% 70%',
            upArrow: '30% 100%, 30% 35%, 0% 35%, 50% 0%, 100% 35%, 70% 35%, 70% 100%',
            downArrow: '30% 0%, 30% 65%, 0% 65%, 50% 100%, 100% 65%, 70% 65%, 70% 0%',
            plus: '35% 0%, 65% 0%, 65% 35%, 100% 35%, 100% 65%, 65% 65%, 65% 100%, 35% 100%, 35% 65%, 0% 65%, 0% 35%, 35% 35%',
            star5: '50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%',
          };
          const GG_P = Object.keys(GG_POLY);
          const ggBg = '<p:bg><p:bgPr>' + ggGrad(ggGs(100000, '<a:srgbClr val="112233"/>') + ggGs(0, '<a:srgbClr val="AABBCC"/>'), ggLin(5400000)) + '</p:bgPr></p:bg>';
          const ggSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld>' + ggBg + '<p:spTree>'
            + GG_P.map((p, i) => ggSp(2 + i, 10 + i * 50, 20, 40, 30, ggSolid('3366CC'), { geom: p })).join('')
            + ggSp(20, 10, 80, 80, 50, ggSolid('2E7D32'), { geom: 'flowChartDecision' })
            + ggSp(21, 100, 80, 80, 50, ggSolid('6A1B9A'), { geom: 'flowChartTerminator' })
            + ggPic(22, 190, 80, 80, 50, { geom: 'hexagon' })
            + ggSp(23, 280, 80, 80, 50, ggGrad(ggGs(100000, '<a:srgbClr val="223344"/>') + ggGs(0, '<a:schemeClr val="accent1"/>'), ggLin(5400000)), { geom: 'ellipse' })
            + ggSp(24, 370, 80, 80, 50, ggGrad(ggGs(0, '<a:srgbClr val="00FF00"/>') + ggGs(60000, '<a:srgbClr val="FF0000"/>'), ggLin(16200000)))
            + ggSp(25, 460, 80, 80, 50, ggGrad(ggGs(0, '<a:srgbClr val="445566"/>'), ggLin(0)))
            + ggSp(26, 550, 80, 80, 50, ggGrad(ggGs(0, '<a:srgbClr val="ABCDEF"/>') + ggGs(50000, '<a:srgbClr val="000000"><a:alpha val="1000"/></a:srgbClr>') + ggGs(100000, '<a:srgbClr val="123456"/>'), ggLin(0)))
            + ggSp(27, 10, 150, 150, 60, ggGrad(ggGs(0, '<a:srgbClr val="FFCC00"/>') + ggGs(100000, '<a:srgbClr val="CC3300"/>'), ggLin(0)), { txt: '渐变底' })
            + ggSp(28, 170, 150, 150, 60, ggSolid('EEEEEE'), { txt: '纯色底' })
            + ggSp(29, 330, 150, 150, 60, ggSolid('AABBCC'))
            + ggSp(30, 490, 150, 150, 60, ggGrad(ggGs(0, '<a:srgbClr val="112233"/>') + ggGs(50000, '<a:srgbClr val="FFFFFF"/>') + ggGs(100000, '<a:srgbClr val="998877"/>'), '<a:path path="circle"/>'))
            + ggSp(31, 650, 150, 150, 60, ggSolid('22AA66') + ggGrad(ggGs(0, '<a:srgbClr val="FF00FF"/>') + ggGs(100000, '<a:srgbClr val="00FFFF"/>'), ggLin(0)))
            + ggPic(32, 10, 230, 150, 60)
            + ggSp(33, 170, 230, 150, 60, ggGrad(ggGs(0, '<a:srgbClr val="FFFFFF"/>') + ggGs(100000, '<a:srgbClr val="000000"/>'), ggLin(0)), { geom: 'roundRect', adj: 25000 })
            + ggSp(34, 330, 230, 150, 60, ggGrad(ggGs(0, '<a:srgbClr val="FFFFFF"/>') + ggGs(100000, '<a:srgbClr val="000000"/>'), ggLin(0)), { geom: 'triangle' })
            + ggSp(35, 490, 230, 150, 60, '', { txt: '普通文本' })
            + ggSp(36, 650, 230, 150, 60, ggGrad(ggGs(0, '<a:srgbClr val="112233"><a:alpha val="1000"/></a:srgbClr>') + ggGs(100000, '<a:srgbClr val="445566"><a:alpha val="1000"/></a:srgbClr>'), ggLin(0)))
            + ggSp(37, 810, 230, 60, 60, ggSolid('3366CC'), { geom: 'ellipse' })
            + ggPic(38, 810, 300, 120, 60, { geom: 'roundRect', adj: 25000 })
            + '</p:spTree></p:cSld></p:sld>';
          const ggPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const ggPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const ggSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const ggTheme = '<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
          const ggPptx = zipStore([
            ['ppt/presentation.xml', ggPres], ['ppt/_rels/presentation.xml.rels', ggPresRels],
            ['ppt/slides/slide1.xml', ggSlide], ['ppt/slides/_rels/slide1.xml.rels', ggSlideRels],
            ['ppt/theme/theme1.xml', ggTheme], ['ppt/media/quad.png', png1x1],
          ]);
          const ggParsed = await parsePptxBytes(ggPptx);
          const ggS0 = ggParsed.slides[0] || {};
          const ggSl = ggS0.shapes || [];
          const ggImgs = ggSl.filter((x) => x.kind === 'img');
          const ggFills = ggSl.filter((x) => x.kind === 'fill');
          const ggTexts = ggSl.filter((x) => x.kind === 'text');
          const ggPresetsOk = GG_P.every((p, i) => {
            const s = ggFills[i] || {};
            return !!s.geom && s.geom.prst === p && Object.keys(s.geom).length === 1 && s.bg === '#3366CC';
          });
          const ggFD = ggFills.find((x) => x.bg === '#2E7D32') || {};
          const ggFT = ggFills.find((x) => x.bg === '#6A1B9A') || {};
          const ggHexPic = ggImgs.find((x) => !!x.geom) || {};
          const ggRectCtl = ggFills.find((x) => x.bg === '#AABBCC') || {};
          const ggPlainPic = ggImgs.find((x) => !('geom' in x)) || {};
          t('clip: PPTX prstGeom maps 16 common presets to {prst} clip-path geoms (rect/unknown stays null)',
            ggPresetsOk && GG_P.length === 16 && GG_P.every((p) => lcGeomCss({ prst: p }, 100, 70) === `clip-path:polygon(${GG_POLY[p]});`)
              && lcGeomCss({ prst: 'rect' }, 100, 70) === '' && lcGeomCss({ prst: 'unknownShape' }, 100, 70) === ''
              && lcPptxGeomParse(null) === null,
            JSON.stringify(ggFills.slice(0, 2).map((x) => x.geom)));
          t('clip: flowChartDecision→diamond, flowChartTerminator→roundRect adj 0.5; p:pic carries preset geom',
            !!ggFD.geom && ggFD.geom.prst === 'diamond' && Object.keys(ggFD.geom).length === 1
              && !!ggFT.geom && ggFT.geom.prst === 'roundRect' && ggFT.geom.adj === 0.5
              && !!ggHexPic.geom && ggHexPic.geom.prst === 'hexagon' && ggHexPic.kind === 'img'
              && !('geom' in ggRectCtl) && !('geom' in ggPlainPic) && ggImgs.length === 3 && ggTexts.length === 3,
            JSON.stringify({ fd: ggFD.geom, ft: ggFT.geom, pic: ggHexPic.geom, imgs: ggImgs.length, texts: ggTexts.length }));
          const ggFillOf = (bg) => ggFills.find((x) => x.bg === bg) || {};
          const ggG23 = ggFills.find((x) => !!x.geom && x.geom.prst === 'ellipse' && /linear-gradient/.test(x.bg || '')) || {};
          const ggG24 = ggFillOf('linear-gradient(0deg, #00FF00 0%, #FF0000 60%)');
          const ggG25 = ggFillOf('#445566');
          const ggG26 = ggFillOf('linear-gradient(90deg, #ABCDEF 0%, #123456 100%)');
          const ggG30 = ggFillOf('radial-gradient(circle at 50% 50%, #112233 0%, #FFFFFF 50%, #998877 100%)');
          const ggG31 = ggFillOf('#22AA66');
          t('clip: slide background gradFill sorts stops and maps ang=90° → 180deg linear-gradient',
            ggS0.bg === 'linear-gradient(180deg, #AABBCC 0%, #112233 100%)', String(ggS0.bg));
          t('clip: gradFill stops sort, schemeClr resolves, ang 90°/270°/0° → 180deg/0deg/90deg, single-stop falls back to solid; radial circle keeps all stops',
            ggG23.bg === 'linear-gradient(180deg, #4472C4 0%, #223344 100%)'
              && !!ggG24.bg && !!ggG25.bg && !!ggG26.bg && !!ggG30.bg && !!ggG31.bg
              && ggG30.bg === 'radial-gradient(circle at 50% 50%, #112233 0%, #FFFFFF 50%, #998877 100%)'
              && ggFills.filter((x) => x.bg === '#445566').length === 1
              && !ggFills.some((x) => x.bg === 'linear-gradient(90deg, #112233 0%, #998877 100%)'),
            JSON.stringify([ggG23.bg, ggG24.bg, ggG26.bg, ggG30.bg]));
          const ggT27 = ggTexts.find((x) => x.text === '渐变底') || {};
          const ggT28 = ggTexts.find((x) => x.text === '纯色底') || {};
          const ggT35 = ggTexts.find((x) => x.text === '普通文本') || {};
          t('clip: text shape uses gradFill as bg only without solidFill; solidFill keeps priority; plain text has no bg',
            ggT27.bg === 'linear-gradient(90deg, #FFCC00 0%, #CC3300 100%)' && ggT28.bg === '#EEEEEE' && !('bg' in ggT35),
            JSON.stringify([ggT27.bg, ggT28.bg]));
          const npGG = liveSlides().length;
          const sidGG = await pastePptxSlideAsNewSlide(ggParsed, 0);
          const ggBlocks = sidGG ? (slideStoreBySid(sidGG).blocks || []) : [];
          const ggEl = liveSlides().find((s) => sidOf(s) === sidGG);
          const ggHas = (re) => ggBlocks.some((b) => re.test(b.content || ''));
          t('clip: pasted clip-path presets render polygon CSS on fills and on the img wrapper',
            ggBlocks.length === 34 && liveSlides().length === npGG + 1 && ggEl
              && GG_P.every((p) => ggBlocks.some((b) => (b.content || '') === `<div style="width:100%;height:100%;background:#3366CC;clip-path:polygon(${GG_POLY[p]});"></div>`))
              && ggHas(/^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;clip-path:polygon\(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%\);"><img src="data:image\/png/),
            `blocks=${ggBlocks.length} pages=${liveSlides().length}`);
          t('clip: pasted gradFill fills combine gradient background with clip-path / border-radius; solidFill markup unchanged',
            ggBlocks.some((b) => (b.content || '') === `<div style="width:100%;height:100%;background:${'linear-gradient(90deg, #FFFFFF 0%, #000000 100%)'};border-radius:10.000% / 25.000%;"></div>`)
              && ggBlocks.some((b) => (b.content || '') === `${'<div style="width:100%;height:100%;background:linear-gradient(90deg, #FFFFFF 0%, #000000 100%);clip-path:polygon(50% 0%, 100% 100%, 0% 100%);"></div>'}`)
              && ggBlocks.some((b) => (b.content || '') === `<div style="width:100%;height:100%;background:${'linear-gradient(180deg, #4472C4 0%, #223344 100%)'};border-radius:50%;"></div>`)
              && ggBlocks.some((b) => (b.content || '') === '<div style="width:100%;height:100%;background:#AABBCC;border-radius:2px"></div>')
              && ggBlocks.some((b) => (b.content || '') === '<div style="width:100%;height:100%;background:#22AA66;border-radius:2px"></div>')
              && ggBlocks.filter((b) => /^<img src="data:image\/png;base64,[^"]+" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">$/.test(b.content || '')).length === 1
              && ggBlocks.some((b) => /;background:linear-gradient\(90deg, #FFCC00 0%, #CC3300 100%\);text-align:left;">/.test(b.content || '')),
            `blocks=${ggBlocks.length}`);
          let ggDomOk = false, ggIn = false;
          if (ggEl) {
            try {
              const triB = ggBlocks.find((b) => /clip-path:polygon\(50% 0%, 100% 100%, 0% 100%\)/.test(b.content || '') && /background:#3366CC/.test(b.content || '')) || {};
              const triBe = triB.id ? ggEl.querySelector(`.edit-block[data-bid="${triB.id}"]`) : null;
              const triDiv = triBe && triBe.querySelector('div[style*="clip-path"]');
              const triCp = triDiv ? getComputedStyle(triDiv).clipPath : '';
              const hexB = ggBlocks.find((b) => /^<div style="position:relative;.*clip-path:polygon\(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%\)/.test(b.content || '')) || {};
              const hexBe = hexB.id ? ggEl.querySelector(`.edit-block[data-bid="${hexB.id}"]`) : null;
              const hexWrap = hexBe && hexBe.querySelector('div[style*="position:relative"]');
              const hexCp = hexWrap ? getComputedStyle(hexWrap).clipPath : '';
              const hexBr = hexWrap ? getComputedStyle(hexWrap).borderTopLeftRadius : '';
              const cvGG = ggEl.querySelector('.stage-canvas') || ggEl;
              const bgImg = getComputedStyle(cvGG).backgroundImage || '';
              ggDomOk = /^polygon\(/.test(triCp) && triCp !== 'none' && /^polygon\(/.test(hexCp) && hexCp !== 'none' && (!hexBr || hexBr === '0px');
              const srGG = slideCanvasScreenRect(ggEl);
              ggIn = ggBlocks.every((b) => {
                const be = ggEl.querySelector(`.edit-block[data-bid="${b.id}"]`);
                if (!be) return false;
                const r = screenRectOf(be);
                return r.w > 0 && r.h > 0 && r.x >= srGG.x - 8 && r.y >= srGG.y - 8 && r.x + r.w <= srGG.x + srGG.w + 8 && r.y + r.h <= srGG.y + srGG.h + 10;
              });
              ggDomOk = ggDomOk && (/linear-gradient/.test(bgImg) || /linear-gradient/.test(ggEl.style.background || ''));
            } catch (_) {}
          }
          t('clip: grad/clip DOM has computed polygon clip-path on wrapper and fill, gradient background applied; blocks inside canvas', ggDomOk && ggIn);
          undo();
          t('clip: one undo removes the pasted grad/clip fixture page', liveSlides().length === npGG, `pages=${liveSlides().length}`);
          showSlide(0);
        } catch (e) { t('clip: grad/clip fixture selftest block', false, String(e)); }

        // — PPTX gradFill fidelity: alpha color stops (srgb/scheme/sys/prst, threshold/rounding/single-stop
        //   fallback), true radial circle/rect with a:fillToRect center/fallback, path=shape/missing/unknown
        //   full-stop 90deg fallback, pasted model DOM / object copy / Office HTML / whole-slide wrapper —
        try {
          const agXf = (x, y, w, h) => `<a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const agSp = (id, fill, txt, geom) => {
            const i = id - 2;
            const x = 10 + (i % 8) * 110, y = 20 + Math.floor(i / 8) * 70;
            return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="AG${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${agXf(x, y, 100, 50)}<a:prstGeom prst="${geom || 'rect'}"><a:avLst/></a:prstGeom>${fill}</p:spPr>${txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          };
          const agGs = (pos, body) => `<a:gs pos="${pos}">${body}</a:gs>`;
          const agGrad = (stops, tail) => `<a:gradFill><a:gsLst>${stops}</a:gsLst>${tail || ''}</a:gradFill>`;
          const agLin = (ang) => `<a:lin ang="${ang}" scaled="1"/>`;
          const agSolid = (c) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
          const agA = (hex, a) => `<a:srgbClr val="${hex}">${a == null ? '' : `<a:alpha val="${a}"/>`}</a:srgbClr>`;
          const agSA = (name, a) => `<a:schemeClr val="${name}">${a == null ? '' : `<a:alpha val="${a}"/>`}</a:schemeClr>`;
          const agPath = (pt, ftr) => `<a:path${pt == null ? '' : ` path="${pt}"`}>${ftr || ''}</a:path>`;
          const agRect = (l, t, r, b) => `<a:fillToRect${l == null ? '' : ` l="${l}"`}${t == null ? '' : ` t="${t}"`}${r == null ? '' : ` r="${r}"`}${b == null ? '' : ` b="${b}"`}/>`;
          const agBg = '<p:bg><p:bgPr>' + agGrad(
            agGs(0, agA('FF0000', 50000)) + agGs(100000, '<a:srgbClr val="0000FF"/>'),
            agPath('circle', agRect(50000, 50000, 50000, 50000))) + '</p:bgPr></p:bg>';
          const agSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld>' + agBg + '<p:spTree>'
            + agSp(2, agGrad(agGs(100000, '<a:srgbClr val="0000FF"/>') + agGs(0, agA('FF0000', 50000)), agLin(0)))
            + agSp(3, agGrad(agGs(0, agSA('accent1', 25000)) + agGs(100000, agSA('accent2', 60000)), agLin(0)))
            + agSp(4, agGrad(agGs(0, '<a:sysClr val="windowText" lastClr="112233"><a:alpha val="5000"/></a:sysClr>') + agGs(50000, '<a:prstClr val="red"><a:alpha val="75000"/></a:prstClr>') + agGs(100000, agA('FFFFFF', 100000)), agLin(0)))
            + agSp(5, agGrad(agGs(0, agSA('accent1', 4999)) + agGs(50000, agA('ABCDEF', 1000)) + agGs(100000, '<a:srgbClr val="123456"/>'), agLin(0)))
            + agSp(6, agGrad(agGs(0, agA('FF0000', 50000)), agLin(0)))
            + agSp(7, agGrad(agGs(0, '<a:srgbClr val="112233"/>') + agGs(50000, agA('FFFFFF', 50000)) + agGs(100000, '<a:srgbClr val="998877"/>'), agPath('circle')))
            + agSp(8, agGrad(agGs(0, '<a:srgbClr val="FF00FF"/>') + agGs(100000, '<a:srgbClr val="00FFFF"/>'), agPath('circle', agRect(0, 0, 100000, 100000))))
            + agSp(9, agGrad(agGs(0, '<a:srgbClr val="111111"/>') + agGs(25000, '<a:srgbClr val="222222"/>') + agGs(100000, '<a:srgbClr val="333333"/>'), agPath('rect', agRect(25000, 50000, 25000, 0))))
            + agSp(10, agGrad(agGs(0, '<a:srgbClr val="AABBCC"/>') + agGs(100000, '<a:srgbClr val="DDEEFF"/>'), agPath('circle', agRect('25%', '10%', '75%', '90%'))))
            + agSp(11, agGrad(agGs(0, '<a:srgbClr val="123ABC"/>') + agGs(100000, '<a:srgbClr val="DEF456"/>'), agPath('circle', agRect('-10', 'abc', '200000', '50%'))))
            + agSp(12, agGrad(agGs(0, agA('AA0000', 50000)) + agGs(50000, '<a:srgbClr val="00BB00"/>') + agGs(100000, '<a:srgbClr val="0000CC"/>'), agPath('shape', agRect(0, 0, 0, 0))))
            + agSp(13, agGrad(agGs(0, '<a:srgbClr val="101010"/>') + agGs(50000, '<a:srgbClr val="202020"/>') + agGs(100000, '<a:srgbClr val="303030"/>'), agPath(null)))
            + agSp(14, agGrad(agGs(0, '<a:srgbClr val="404040"/>') + agGs(50000, '<a:srgbClr val="505050"/>') + agGs(100000, '<a:srgbClr val="606060"/>'), agPath('weird')))
            + agSp(15, agGrad(agGs(0, agA('112233', 50000)), agPath('circle')))
            + agSp(16, agSolid('2E7D32') + agGrad(agGs(0, '<a:srgbClr val="FF0000"/>') + agGs(100000, '<a:srgbClr val="0000FF"/>'), agPath('circle')))
            + agSp(17, agGrad(agGs(0, agA('FF0000', 50000)) + agGs(100000, '<a:srgbClr val="0000FF"/>'), agPath('rect', agRect(0, 0, 50000, 50000))), '径向半透文字')
            + agSp(18, agGrad(agGs(0, agA('FF0000', 50000)) + agGs(100000, '<a:srgbClr val="0000FF"/>'), agPath('circle', agRect(50000, 50000, 50000, 50000))), '', 'ellipse')
            + agSp(19, agGrad(agGs(0, agA('FF0000', 50000)) + agGs(100000, '<a:srgbClr val="0000FF"/>'), agLin(0)), '线性半透文字')
            + agSp(20, agGrad(agGs(0, '<a:srgbClr val="AA0000"/>') + agGs(100000, '<a:srgbClr val="00AA00"/>'), agLin(0) + agPath('circle')))
            + agSp(21, agGrad(agGs(0, '<a:srgbClr val="102030"/>') + agGs(100000, '<a:srgbClr val="304050"/>'), agPath('circle', agRect(0, null, 100000, null))))
            + agSp(22, agGrad(agGs(0, '<a:srgbClr val="506070"/>') + agGs(100000, '<a:srgbClr val="8090A0"/>'), agPath('circle', agRect('50000', '0', '0', '100000'))))
            + agSp(23, agGrad(agGs(0, '<a:srgbClr val="708090"/>') + agGs(100000, '<a:srgbClr val="A0B0C0"/>'), agPath('circle', agRect('0', '0', '66667', '33333'))))
            + '</p:spTree></p:cSld></p:sld>';
          const agPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const agPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const agSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>';
          const agTheme = '<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2></a:clrScheme></a:themeElements></a:theme>';
          const agPptx = zipStore([
            ['ppt/presentation.xml', agPres], ['ppt/_rels/presentation.xml.rels', agPresRels],
            ['ppt/slides/slide1.xml', agSlide], ['ppt/slides/_rels/slide1.xml.rels', agSlideRels],
            ['ppt/theme/theme1.xml', agTheme],
          ]);
          const agParsed = await parsePptxBytes(agPptx);
          const agS0 = agParsed.slides[0] || {};
          const agShapes = agS0.shapes || [];
          const agFills = agShapes.filter((x) => x.kind === 'fill');
          const agTexts = agShapes.filter((x) => x.kind === 'text');
          const agBgOf = (bg) => agFills.find((x) => x.bg === bg) || {};
          const agT17 = agTexts.find((x) => x.text === '径向半透文字') || {};
          const agT19 = agTexts.find((x) => x.text === '线性半透文字') || {};
          const AG_EXP = {
            s2: 'linear-gradient(90deg, rgba(255, 0, 0, 0.5) 0%, #0000FF 100%)',
            s3: 'linear-gradient(90deg, rgba(68, 114, 196, 0.25) 0%, rgba(237, 125, 49, 0.6) 100%)',
            s4: 'linear-gradient(90deg, rgba(17, 34, 51, 0.05) 0%, rgba(255, 0, 0, 0.75) 50%, #FFFFFF 100%)',
            s5: '#123456',
            s6: 'rgba(255, 0, 0, 0.5)',
            s7: 'radial-gradient(circle at 50% 50%, #112233 0%, rgba(255, 255, 255, 0.5) 50%, #998877 100%)',
            s8: 'radial-gradient(circle at 0% 0%, #FF00FF 0%, #00FFFF 100%)',
            s9: 'radial-gradient(ellipse farthest-side at 50% 75%, #111111 0%, #222222 25%, #333333 100%)',
            s10: 'radial-gradient(circle at 25% 10%, #AABBCC 0%, #DDEEFF 100%)',
            s11: 'radial-gradient(circle at 50% 50%, #123ABC 0%, #DEF456 100%)',
            s12: 'linear-gradient(90deg, rgba(170, 0, 0, 0.5) 0%, #00BB00 50%, #0000CC 100%)',
            s13: 'linear-gradient(90deg, #101010 0%, #202020 50%, #303030 100%)',
            s14: 'linear-gradient(90deg, #404040 0%, #505050 50%, #606060 100%)',
            s15: 'rgba(17, 34, 51, 0.5)',
            s16: '#2E7D32',
            s17: 'radial-gradient(ellipse farthest-side at 25% 25%, rgba(255, 0, 0, 0.5) 0%, #0000FF 100%)',
            s18: 'radial-gradient(circle at 50% 50%, rgba(255, 0, 0, 0.5) 0%, #0000FF 100%)',
            s19: 'linear-gradient(90deg, rgba(255, 0, 0, 0.5) 0%, #0000FF 100%)',
            s20: 'linear-gradient(90deg, #AA0000 0%, #00AA00 100%)',
            s21: 'radial-gradient(circle at 0% 50%, #102030 0%, #304050 100%)',
            s22: 'radial-gradient(circle at 75% 0%, #506070 0%, #8090A0 100%)',
            s23: 'radial-gradient(circle at 16.67% 33.33%, #708090 0%, #A0B0C0 100%)',
            page: 'radial-gradient(circle at 50% 50%, rgba(255, 0, 0, 0.5) 0%, #0000FF 100%)',
          };
          const agAlphaOk = agS0.bg === AG_EXP.page
            && agShapes.length === 22 && agFills.length === 20 && agTexts.length === 2
            && Object.keys(AG_EXP).filter((k) => /^s(2|3|4|5|6)$/.test(k)).every((k) => !!agBgOf(AG_EXP[k]).bg)
            && agT17.bg === AG_EXP.s17 && agT19.bg === AG_EXP.s19
            && Object.keys(AG_EXP).filter((k) => /^s(1[5-9]|2[0-3])$/.test(k)).every((k) => {
              if (k === 's16') return !!agBgOf(AG_EXP[k]).bg;
              if (k === 's17') return !!agT17.bg;
              if (k === 's19') return !!agT19.bg;
              return !!agBgOf(AG_EXP[k]).bg;
            });
          t('clip: gradFill alpha stops — rgba(R, G, B, A) 3-decimal trimmed for srgb/scheme/sys/prst (≥5000), #hex at 100000, <5000 skipped, single-stop rgba fallback; radial/fallback/lin-priority/page bg exact',
            agAlphaOk,
            JSON.stringify({ n: agShapes.length, f: agFills.length, t: agTexts.length, got: agShapes.map((x) => x.bg || x.text) }).slice(0, 1000));
          t('clip: gradFill circle/rect radial — all stops kept, fillToRect numeric/percent/partial/invalid/default centers, shape/missing/unknown path 90deg full-stop fallback',
            !agFills.some((x) => !x.bg) && agT17.bg === AG_EXP.s17 && agT19.bg === AG_EXP.s19
              && agFills.filter((x) => /^radial-gradient\(/.test(x.bg || '')).length === 9
              && agFills.filter((x) => /^linear-gradient\(/.test(x.bg || '')).length === 7,
            JSON.stringify({ radial: agFills.filter((x) => /^radial-gradient\(/.test(x.bg || '')).map((x) => x.bg), linear: agFills.filter((x) => /^linear-gradient\(/.test(x.bg || '')).map((x) => x.bg) }).slice(0, 900));
          const npAG = liveSlides().length;
          const sidAG = await pastePptxSlideAsNewSlide(agParsed, 0);
          const agBlocks = sidAG ? (slideStoreBySid(sidAG).blocks || []) : [];
          const agEl = liveSlides().find((s) => sidOf(s) === sidAG);
          const agHas = (re) => agBlocks.some((b) => re.test(b.content || ''));
          const agBgBlock = (bg, geomCss) => agBlocks.some((b) => (b.content || '') === `<div style="width:100%;height:100%;background:${bg};${geomCss || 'border-radius:2px'}"></div>`);
          const agPasteChecks = {
            n: agBlocks.length === 22 && liveSlides().length === npAG + 1 && !!agEl,
            s2: agBgBlock(AG_EXP.s2), s6: agBgBlock(AG_EXP.s6), s15: agBgBlock(AG_EXP.s15),
            s7: agBgBlock(AG_EXP.s7), s9: agBgBlock(AG_EXP.s9), s12: agBgBlock(AG_EXP.s12),
            s18: agBgBlock(AG_EXP.s18, 'border-radius:50%;'),
            t17: agHas(new RegExp(';background:' + AG_EXP.s17.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ';text-align:left;">径向半透文字')),
            t19: agHas(new RegExp(';background:' + AG_EXP.s19.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ';text-align:left;">线性半透文字')),
          };
          const agPasteOk = Object.keys(agPasteChecks).every((k) => agPasteChecks[k]);
          t('clip: pasted gradFill alpha/radial fills and text shapes keep exact rgba/radial CSS + ellipse geometry; 22 blocks',
            agPasteOk, `blocks=${agBlocks.length} pages=${liveSlides().length} checks=${JSON.stringify(agPasteChecks)}`);
          let agDomOk = false;
          let agDomDbg = {};
          if (agEl) {
            try {
              const cvAG = agEl.querySelector('.stage-canvas') || agEl;
              const bgI = getComputedStyle(cvAG).backgroundImage || '';
              const bgS = cvAG.style.background || cvAG.style.backgroundImage || '';
              const tB = agBlocks.find((b) => /径向半透文字/.test(b.content || '')) || {};
              const tE = tB.id ? agEl.querySelector(`.edit-block[data-bid="${tB.id}"]`) : null;
              const tBgEl = tE ? (tE.querySelector('div[style*="radial-gradient"]') || tE) : null;
              const tBgI = tBgEl ? getComputedStyle(tBgEl).backgroundImage || '' : '';
              agDomOk = /radial-gradient\(circle/.test(bgI) && /rgba\(255, 0, 0, 0\.5\)/.test(bgI)
                && /radial-gradient\(/.test(tBgI) && /25% 25%/.test(tBgI) && /rgba\(255, 0, 0, 0\.5\)/.test(tBgI)
                && /radial-gradient\(circle/.test(bgS);
              agDomDbg = { bgI: bgI.slice(0, 160), bgS: bgS.slice(0, 160), tE: !!tE, tBgI: tBgI.slice(0, 160) };
            } catch (_) {}
          }
          t('clip: pasted radial+rgba page background and text shape background resolve in DOM (no escaping/attribute break)', agDomOk, JSON.stringify(agDomDbg).slice(0, 360));
          let agCopyOk = false, agOffOk = false, agPlainOk = false, agSlideStrOk = false;
          let agDbg = {};
          if (agEl) {
            clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
            const agTB = agBlocks.find((b) => /径向半透文字/.test(b.content || '')) || {};
            const agTE = agTB.id ? agEl.querySelector(`.edit-block[data-bid="${agTB.id}"]`) : null;
            if (agTE) selectBlock(agTE);
            const agPay = collectSelectionClipboardPayload();
            const agIt = agPay && agPay.items && agPay.items[0];
            const agStr = agPay ? copyPayloadStrings(agPay) : { html: '', plain: '' };
            agCopyOk = !!(agIt && agIt.kind === 'block' && agIt.model
              && String(agIt.model.content || '').includes(`background:${AG_EXP.s17}`)
              && String(agIt.html || '').includes(`background:${AG_EXP.s17}`)
              && String(agStr.html || '').startsWith('<!--lcdeck-clip:') && String(agStr.html || '').includes(`background:${AG_EXP.s17}`)
              && /径向半透文字/.test(agIt.plain || '') && !/radial-gradient/.test(agIt.plain || '')
              && !/&quot;|&#34;|&amp;quot;/.test(String(agIt.html || '')));
            const agOff = buildOfficeSlideHtml(agEl) || '';
            const agDoc = new DOMParser().parseFromString(agOff, 'text/html');
            const agWrap = agDoc.body.firstElementChild;
            const agWS = agWrap ? agWrap.getAttribute('style') || '' : '';
            agOffOk = !!agWrap && agWrap.style.width === '960pt' && agWrap.style.height === '540pt'
              && /radial-gradient\(circle/.test(agWrap.style.backgroundImage || '')
              && /rgba\(255, 0, 0, 0\.5\)/.test(agWrap.style.backgroundImage || '')
              && /background-color:[^;]+/.test(agWS)
              && agOff.includes(`background:${AG_EXP.s17}`)
              && agOff.includes(`background:${AG_EXP.s18}`)
              && agOff.includes(`background:${AG_EXP.s19}`)
              && agOff.includes(`background:${AG_EXP.s2}`)
              && agOff.includes(`background:${AG_EXP.s6}`)
              && agOff.includes(`background:${AG_EXP.s15}`)
              && agOff.includes('background:#2E7D32')
              && !/&quot;|&#34;|&amp;quot;/.test(agOff);
            Object.assign(agDbg, { w: agWrap ? agWrap.style.width : '', h: agWrap ? agWrap.style.height : '', bi: agWrap ? (agWrap.style.backgroundImage || '').slice(0, 140) : '', ws: agWS.slice(0, 220), has17: agOff.includes(`background:${AG_EXP.s17}`), has18: agOff.includes(`background:${AG_EXP.s18}`), has19: agOff.includes(`background:${AG_EXP.s19}`), has2: agOff.includes(`background:${AG_EXP.s2}`), has6: agOff.includes(`background:${AG_EXP.s6}`), has15: agOff.includes(`background:${AG_EXP.s15}`), has16: agOff.includes('background:#2E7D32'), offSnip: agOff.slice(0, 260) });
            const agSlideStr = slidePayloadStrings({ title: 'AG', html: '', plain: '' }, agEl) || {};
            agSlideStrOk = /background-image:radial-gradient\(circle/.test(String(agSlideStr.html || ''))
              && /rgba\(255, 0, 0, 0\.5\)/.test(String(agSlideStr.html || ''))
              && String(agSlideStr.html || '').includes(`background:${AG_EXP.s17}`);
            Object.assign(agDbg, { slHas: /background-image:radial-gradient\(circle/.test(String(agSlideStr.html || '')), slSnip: String(agSlideStr.html || '').slice(0, 220) });
            const agPlainSlide = liveSlides().find((s) => s !== agEl);
            let agPlainOff = '';
            if (agPlainSlide) {
              const pc = agPlainSlide.querySelector('.stage-canvas') || agPlainSlide;
              const prevBg = pc.style.background;
              try { pc.style.background = '#FAFAFA'; agPlainOff = buildOfficeSlideHtml(agPlainSlide) || ''; }
              finally { pc.style.background = prevBg; }
            }
            const agPlainWrap = new DOMParser().parseFromString(agPlainOff, 'text/html').body.firstElementChild;
            const agPlainStyle = agPlainWrap ? agPlainWrap.getAttribute('style') || '' : '';
            agPlainOk = !!agPlainWrap && !/background-image/.test(agPlainStyle)
              && agPlainOff.startsWith('<div style="position:relative;width:960pt;height:540pt;overflow:hidden;background-color:rgb(250, 250, 250);margin:0;padding:0;">');
            Object.assign(agDbg, { plainStyle: agPlainStyle.slice(0, 300), plainHead: agPlainOff.slice(0, 150) });
            clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
          }
          t('clip: gradFill rgba/radial object copy payload + external HTML + plain stay intact (no escaping); Office HTML keeps page wrapper gradient + text/fill gradients; plain wrapper unchanged',
            agCopyOk && agOffOk && agSlideStrOk && agPlainOk,
            JSON.stringify({ agCopyOk, agOffOk, agSlideStrOk, agPlainOk, agDbg }).slice(0, 1800));
          undo();
          t('clip: one undo removes the pasted gradFill alpha/radial fixture page', liveSlides().length === npAG, `pages=${liveSlides().length}`);
          showSlide(0);
        } catch (e) { t('clip: gradFill alpha/radial fixture selftest block', false, String(e)); }

        // — PPTX solidFill a:alpha fidelity: rgba(R, G, B, A) across p:sp fill/text-bg/fallback/run colors,
        //   p:bg bgPr/bgRef, table cell bg/lnB border/run color, legacy #hex controls, DOM/Office/copy/re-paste/undo.
        try {
          const saXf = (x, y, w, h) => `<a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const saClr = (tag, attr, alpha) => {
            let a = '';
            if (alpha === 'noval') a = '<a:alpha/>';
            else if (alpha !== undefined && alpha !== null) a = `<a:alpha val="${alpha}"/>`;
            return `<a:${tag} ${attr}>${a}</a:${tag}>`;
          };
          const saSolid = (tag, attr, alpha) => `<a:solidFill>${saClr(tag, attr, alpha)}</a:solidFill>`;
          const saGrad = '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="00FF00"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill>';
          const saBadBlip = '<a:blipFill><a:blip r:embed="rId999"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
          const saDefRun = '<a:solidFill><a:srgbClr val="1F2937"/></a:solidFill>';
          const saSpXml = (id, x, y, w, h, fill, opt) => {
            opt = opt || {};
            const tx = opt.txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800">${opt.run || saDefRun}</a:rPr><a:t>${opt.txt}</a:t></a:r></a:p></p:txBody>` : '';
            return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="SA${id}"/><p:cNvSpPr${opt.txt ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${saXf(x, y, w, h)}<a:prstGeom prst="${opt.geom || 'rect'}"><a:avLst/></a:prstGeom>${fill}</p:spPr>${tx}</p:sp>`;
          };
          const saSpParts = [];
          let saNextId = 2;
          const saAddSp = (fill, opt) => {
            const i = saSpParts.length;
            saSpParts.push(saSpXml(saNextId++, 10 + (i % 8) * 115, 15 + Math.floor(i / 8) * 55, 100, 45, fill, opt || {}));
          };
          // Row 1-2: fills (srgb/scheme/sys/prst alpha, 100000/no-alpha/invalid/clamp/missing-val/rounding,
          // <5000 skip, bad-blip fallback, solid-beats-grad)
          saAddSp(saSolid('srgbClr', 'val="FF0000"', 50000), { geom: 'ellipse' });
          saAddSp(saSolid('schemeClr', 'val="accent1"', 25000));
          saAddSp(saSolid('sysClr', 'val="windowText" lastClr="112233"', 5000));
          saAddSp(saSolid('prstClr', 'val="red"', 75000));
          saAddSp(saSolid('srgbClr', 'val="AABBCC"', 100000));
          saAddSp(saSolid('srgbClr', 'val="AABBCC"'));
          saAddSp(saSolid('srgbClr', 'val="FF0000"', 4999)); // transparent → skipped, no block
          saAddSp(saSolid('srgbClr', 'val="AABBCC"', 'abc'));
          saAddSp(saSolid('srgbClr', 'val="AABBCC"', 200000));
          saAddSp(saSolid('srgbClr', 'val="AABBCC"', 99999));
          saAddSp(saSolid('srgbClr', 'val="AABBCC"', 12345));
          saAddSp(saSolid('srgbClr', 'val="AABBCC"', 'noval'));
          saAddSp(saBadBlip + saSolid('srgbClr', 'val="00AA00"', 50000));
          saAddSp(saSolid('srgbClr', 'val="0000FF"', 40000) + saGrad);
          // Row 3-4: text shape backgrounds (solid alpha, solid+grad, bad-blip fallback) + run colors
          saAddSp(saSolid('srgbClr', 'val="FF0000"', 50000), { txt: '半透文字底' });
          saAddSp(saSolid('srgbClr', 'val="00AA00"', 50000) + saGrad, { txt: '半透文字底+渐变' });
          saAddSp(saBadBlip + saSolid('srgbClr', 'val="0000FF"', 50000), { txt: '半透文字底+坏图' });
          saAddSp('', { txt: '半透字色', run: saSolid('srgbClr', 'val="FF0000"', 50000) });
          saAddSp('', { txt: 'scheme字色', run: saSolid('schemeClr', 'val="accent2"', 25000) });
          saAddSp('', { txt: 'sys字色', run: saSolid('sysClr', 'val="windowText" lastClr="112233"', 5000) });
          saAddSp('', { txt: 'prst字色', run: saSolid('prstClr', 'val="blue"', 75000) });
          saAddSp(saSolid('srgbClr', 'val="FF0000"', 4999), { txt: '透明底文字' });
          // Table: 5 cells — solid alpha bg across 4 color types, lnB alpha border, run alpha color, opaque control
          const saTc = (bg, border, run, txt) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400">${run}</a:rPr><a:t>${txt}</a:t></a:r></a:p></a:txBody><a:tcPr>${bg}${border}</a:tcPr></a:tc>`;
          const saRun = (tag, attr, alpha) => saSolid(tag, attr, alpha);
          const saLnB = (tag, attr, alpha) => `<a:lnB>${saSolid(tag, attr, alpha)}</a:lnB>`;
          const saCells =
            saTc(saSolid('srgbClr', 'val="FF0000"', 50000), '', saRun('srgbClr', 'val="AABBCC"'), '甲')
            + saTc(saSolid('schemeClr', 'val="accent1"', 25000), '', saRun('srgbClr', 'val="223344"'), '乙')
            + saTc(saSolid('sysClr', 'val="windowText" lastClr="112233"', 5000), '', saRun('srgbClr', 'val="445566"'), '丙')
            + saTc(saSolid('prstClr', 'val="red"', 75000), saLnB('srgbClr', 'val="008000"', 25000), saRun('srgbClr', 'val="0000FF"', 75000), '丁')
            + saTc(saSolid('srgbClr', 'val="EEEEEE"'), saLnB('srgbClr', 'val="112233"', 100000), saRun('srgbClr', 'val="333333"'), '戊');
          const saTable = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="99" name="SolidAlphaTable"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${20 * 12700}" y="${220 * 12700}"/><a:ext cx="${900 * 12700}" cy="${90 * 12700}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="${180 * 12700}"/><a:gridCol w="${180 * 12700}"/><a:gridCol w="${180 * 12700}"/><a:gridCol w="${180 * 12700}"/><a:gridCol w="${180 * 12700}"/></a:tblGrid><a:tr h="${90 * 12700}">${saCells}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
          const saSlide = (bg, body) => `<?xml version="1.0" encoding="UTF-8"?><p:sld ${NS}><p:cSld>${bg}<p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
          const saBg1 = '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="AABBCC"><a:alpha val="50000"/></a:srgbClr></a:solidFill></p:bgPr></p:bg>';
          const saBg2 = '<p:bg><p:bgRef idx="1001"><a:schemeClr val="accent2"><a:alpha val="40000"/></a:schemeClr></p:bgRef></p:bg>';
          const saBg3 = '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FF0000"><a:alpha val="4999"/></a:srgbClr></a:solidFill></p:bgPr></p:bg>';
          const saPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const saPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/></Relationships>';
          const saSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>';
          const saTheme = '<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements><a:clrScheme name="T"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2></a:clrScheme></a:themeElements></a:theme>';
          const saSlide2Body = saSpXml(2, 20, 20, 300, 60, '', { txt: 'bgRef 页' });
          const saSlide3Body = saSpXml(2, 20, 20, 300, 60, '', { txt: '透明背景页' });
          const saPptx = zipStore([
            ['ppt/presentation.xml', saPres], ['ppt/_rels/presentation.xml.rels', saPresRels],
            ['ppt/slides/slide1.xml', saSlide(saBg1, saSpParts.join('') + saTable)],
            ['ppt/slides/slide2.xml', saSlide(saBg2, saSlide2Body)],
            ['ppt/slides/slide3.xml', saSlide(saBg3, saSlide3Body)],
            ['ppt/slides/_rels/slide1.xml.rels', saSlideRels],
            ['ppt/slides/_rels/slide2.xml.rels', saSlideRels],
            ['ppt/slides/_rels/slide3.xml.rels', saSlideRels],
            ['ppt/theme/theme1.xml', saTheme],
          ]);
          const saParsed = await parsePptxBytes(saPptx);
          const saS0 = saParsed.slides[0] || {};
          const saS1 = saParsed.slides[1] || {};
          const saS2 = saParsed.slides[2] || {};
          const saSh = saS0.shapes || [];
          const saFills = saSh.filter((x) => x.kind === 'fill');
          const saTexts = saSh.filter((x) => x.kind === 'text');
          const saTblSh = saSh.find((x) => x.kind === 'table') || {};
          const saTblHtml = saTblSh.html || '';
          const saCountOf = (bg) => saFills.filter((x) => x.bg === bg).length;
          const saText = (txt) => saTexts.find((x) => x.text === txt) || {};
          const SA_EXP = {
            half: 'rgba(255, 0, 0, 0.5)', scheme: 'rgba(68, 114, 196, 0.25)', sys: 'rgba(17, 34, 51, 0.05)',
            prst: 'rgba(255, 0, 0, 0.75)', round1: 'rgba(170, 187, 204, 1)', round123: 'rgba(170, 187, 204, 0.123)',
            fallback: 'rgba(0, 170, 0, 0.5)', solidBeats: 'rgba(0, 0, 255, 0.4)',
            textHalf: 'rgba(255, 0, 0, 0.5)', textGrad: 'rgba(0, 170, 0, 0.5)', textBad: 'rgba(0, 0, 255, 0.5)',
            tScheme: 'rgba(237, 125, 49, 0.25)', tPrst: 'rgba(0, 0, 255, 0.75)',
            page: 'rgba(170, 187, 204, 0.5)', pageRef: 'rgba(237, 125, 49, 0.4)',
          };
          const saParsedOk = saS0.bg === SA_EXP.page && saS1.bg === SA_EXP.pageRef && saS2.bg === ''
            && saSh.length === 22 && saFills.length === 13 && saTexts.length === 8 && !!saTblSh.html
            && saCountOf('#AABBCC') === 5 && saCountOf(SA_EXP.half) === 1 && saCountOf(SA_EXP.scheme) === 1 && saCountOf(SA_EXP.sys) === 1
            && saCountOf(SA_EXP.prst) === 1 && saCountOf(SA_EXP.round1) === 1 && saCountOf(SA_EXP.round123) === 1
            && saCountOf(SA_EXP.fallback) === 1 && saCountOf(SA_EXP.solidBeats) === 1
            && !!saFills.find((x) => x.bg === SA_EXP.half && x.geom && x.geom.prst === 'ellipse')
            && saText('半透文字底').bg === SA_EXP.textHalf && saText('半透文字底').color === '#1F2937'
            && saText('半透文字底+渐变').bg === SA_EXP.textGrad
            && saText('半透文字底+坏图').bg === SA_EXP.textBad
            && saText('半透字色').color === SA_EXP.half && !saText('半透字色').bg
            && saText('scheme字色').color === SA_EXP.tScheme && !saText('scheme字色').bg
            && saText('sys字色').color === SA_EXP.sys && !saText('sys字色').bg
            && saText('prst字色').color === SA_EXP.tPrst && !saText('prst字色').bg
            && !saText('透明底文字').bg && saText('透明底文字').color === '#1F2937';
          t('clip: solidFill alpha — srgb/scheme/sys/prst rgba values, <5000 skip, clamp/invalid/missing-val defaults, 100000/no-alpha legacy #hex, bad-blip/solid-vs-grad fallback, page bgPr/bgRef/skip exact',
            saParsedOk,
            JSON.stringify({ bg: saS0.bg, bgRef: saS1.bg, bgSkip: saS2.bg, n: saSh.length, f: saFills.length, t: saTexts.length, fills: saFills.map((x) => x.bg), texts: saTexts.map((x) => [x.text, x.bg || null, x.color]) }).slice(0, 1400));
          const saTblOk = (saTblHtml.match(/<td /g) || []).length === 5
            && saTblHtml.includes('background:rgba(255, 0, 0, 0.5);')
            && saTblHtml.includes('background:rgba(68, 114, 196, 0.25);')
            && saTblHtml.includes('background:rgba(17, 34, 51, 0.05);')
            && saTblHtml.includes('background:rgba(255, 0, 0, 0.75);')
            && saTblHtml.includes('border-bottom:1px solid rgba(0, 128, 0, 0.25);')
            && saTblHtml.includes('color:rgba(0, 0, 255, 0.75);')
            && saTblHtml.includes('background:#EEEEEE;')
            && saTblHtml.includes('border-bottom:1px solid #112233;')
            && saTblHtml.includes('color:#333333;');
          t('clip: solidFill alpha — table cell bg (srgb/scheme/sys/prst), lnB border + run color rgba; opaque control keeps legacy #hex markup',
            saTblOk, saTblHtml.slice(0, 900));

          const saN0 = liveSlides().length;
          const saSid = await pastePptxSlideAsNewSlide(saParsed, 0);
          const saEl = liveSlides().find((s) => sidOf(s) === saSid) || null;
          const saBlocks = saSid ? (slideStoreBySid(saSid).blocks || []) : [];
          const saFindFill = (bg, ellipse) => saBlocks.find((b) => (b.content || '') === `<div style="width:100%;height:100%;background:${bg};${ellipse ? 'border-radius:50%;' : 'border-radius:2px'}"></div>`) || {};
          const saFillModel = saFindFill(SA_EXP.half, true);
          const saOpaqueModel = saFindFill('#AABBCC', false);
          const saTxtBgModel = saBlocks.find((b) => (b.content || '').includes(`background:${SA_EXP.textHalf};`) && (b.content || '').includes('半透文字底') && !(b.content || '').includes('+')) || {};
          const saTxtGradModel = saBlocks.find((b) => (b.content || '').includes(`background:${SA_EXP.textGrad};`) && (b.content || '').includes('半透文字底+渐变')) || {};
          const saTxtColorModel = saBlocks.find((b) => (b.content || '').includes(`color:${SA_EXP.half};`) && (b.content || '').includes('半透字色')) || {};
          const saTxtNoBgModel = saBlocks.find((b) => (b.content || '').includes('透明底文字')) || {};
          const saTableModel = saBlocks.find((b) => /<table/.test(b.content || '') && (b.content || '').includes('甲')) || {};
          const saContentOk = saBlocks.length === 22 && liveSlides().length === saN0 + 1 && !!saEl
            && !!saFillModel.id && !!saOpaqueModel.id && !!saTxtBgModel.id && !!saTxtGradModel.id && !!saTxtColorModel.id && !!saTableModel.id
            && /;background:rgba\(0, 170, 0, 0\.5\);text-align:left;">半透文字底\+渐变/.test(saTxtGradModel.content || '')
            && !/background:/.test(saTxtNoBgModel.content || '')
            && (saTableModel.content || '').includes('background:rgba(255, 0, 0, 0.5);')
            && (saTableModel.content || '').includes('border-bottom:1px solid rgba(0, 128, 0, 0.25);')
            && (saTableModel.content || '').includes('color:rgba(0, 0, 255, 0.75);');
          t('clip: solidFill alpha paste — 22 blocks (13 fill + 8 text + table), exact rgba content for fill/text-bg/run-color/table, transparent skipped/no-bg, opaque legacy markup unchanged',
            saContentOk,
            JSON.stringify({ n: saBlocks.length, pages: liveSlides().length - saN0, ids: [!!saFillModel.id, !!saOpaqueModel.id, !!saTxtBgModel.id, !!saTxtGradModel.id, !!saTxtColorModel.id, !!saTableModel.id], fill: saFillModel.content, noBg: saTxtNoBgModel.content }).slice(0, 1100));
          let saDomOk = false, saDomDbg = {};
          if (saEl) {
            try {
              const cv = saEl.querySelector('.stage-canvas') || saEl;
              const bgComp = getComputedStyle(cv).backgroundColor || '';
              const elOf = (m) => m && m.id ? saEl.querySelector(`.edit-block[data-bid="${m.id}"]`) : null;
              const fEl = elOf(saFillModel), tEl = elOf(saTxtBgModel), tcEl = elOf(saTxtColorModel), tbEl = elOf(saTableModel);
              const fIn = fEl && fEl.querySelector('div[style*="background:rgba(255, 0, 0, 0.5)"]');
              const tIn = tEl && tEl.querySelector('div[style*="background:rgba(255, 0, 0, 0.5)"]');
              const tcIn = tcEl && tcEl.querySelector('div[style*="color:rgba(255, 0, 0, 0.5)"]');
              const tds = tbEl ? Array.from(tbEl.querySelectorAll('td')) : [];
              const cs = (el, k) => el ? getComputedStyle(el)[k] || '' : '';
              saDomOk = bgComp === SA_EXP.page
                && cs(fIn, 'backgroundColor') === SA_EXP.half && cs(fIn, 'borderTopLeftRadius') === '50%'
                && cs(tIn, 'backgroundColor') === SA_EXP.half
                && cs(tcIn, 'color') === SA_EXP.half
                && tds.length === 5
                && cs(tds[0], 'backgroundColor') === SA_EXP.half && cs(tds[0], 'color') === 'rgb(170, 187, 204)'
                && cs(tds[1], 'backgroundColor') === SA_EXP.scheme
                && cs(tds[2], 'backgroundColor') === SA_EXP.sys
                && cs(tds[3], 'backgroundColor') === SA_EXP.prst && cs(tds[3], 'borderBottomColor') === 'rgba(0, 128, 0, 0.25)' && cs(tds[3], 'color') === 'rgba(0, 0, 255, 0.75)'
                && cs(tds[4], 'backgroundColor') === 'rgb(238, 238, 238)' && cs(tds[4], 'borderBottomColor') === 'rgb(17, 34, 51)' && cs(tds[4], 'color') === 'rgb(51, 51, 51)';
              saDomDbg = { bgComp, fBg: cs(fIn, 'backgroundColor'), fRad: cs(fIn, 'borderTopLeftRadius'), tBg: cs(tIn, 'backgroundColor'), tcColor: cs(tcIn, 'color'), tds: tds.map((td) => [cs(td, 'backgroundColor'), cs(td, 'borderBottomColor'), cs(td, 'color')]) };
            } catch (_) {}
          }
          t('clip: solidFill alpha DOM — page/fill/text-bg/run-color/table cell bg + lnB bottom border resolve to rgba in computed styles; opaque control rgb unchanged',
            saDomOk, JSON.stringify(saDomDbg).slice(0, 1100));
          // Re-render idempotence: renderBlock twice keeps exact rgba content and computed styles.
          let saRerenderOk = false;
          if (saEl && saFillModel.id && saTxtBgModel.id && saTableModel.id) {
            try {
              const before = [saFillModel.content, saTxtBgModel.content, saTableModel.content].join('|');
              renderBlock(saEl, saSid, saFillModel);
              renderBlock(saEl, saSid, saTxtBgModel);
              renderBlock(saEl, saSid, saTableModel);
              const after = [saFillModel.content, saTxtBgModel.content, saTableModel.content].join('|');
              const fEl = saEl.querySelector(`.edit-block[data-bid="${saFillModel.id}"]`);
              const tbEl = saEl.querySelector(`.edit-block[data-bid="${saTableModel.id}"]`);
              const fIn = fEl && fEl.querySelector('div[style*="background:rgba(255, 0, 0, 0.5)"]');
              const tds = tbEl ? Array.from(tbEl.querySelectorAll('td')) : [];
              saRerenderOk = before === after && (slideStoreBySid(saSid).blocks || []).length === 22
                && !!fIn && getComputedStyle(fIn).backgroundColor === SA_EXP.half
                && tds.length === 5 && getComputedStyle(tds[3]).borderBottomColor === 'rgba(0, 128, 0, 0.25)'
                && !!tbEl.querySelector('table') && /background:rgba\(255, 0, 0, 0\.5\)/.test(tbEl.innerHTML);
            } catch (_) {}
          }
          t('clip: solidFill alpha re-render is idempotent — rgba content/model/DOM preserved after renderBlock', saRerenderOk);

          // Office HTML: page solid rgba wrapper + free-block fill/text rgba + table cell rgba bg/border/color.
          let saOffOk = false, saOffDbg = {};
          if (saEl) {
            try {
              const off = buildOfficeSlideHtml(saEl) || '';
              const od = new DOMParser().parseFromString(off, 'text/html');
              const wrap = od.body.firstElementChild;
              const ws = wrap ? wrap.getAttribute('style') || '' : '';
              const offTds = Array.from(od.querySelectorAll('td'));
              const offTd = (txt) => offTds.find((td) => (td.textContent || '').trim() === txt) || null;
              const osOf = (el) => el ? el.getAttribute('style') || '' : '';
              const ts甲 = osOf(offTd('甲')), ts丁 = osOf(offTd('丁')), ts戊 = osOf(offTd('戊'));
              saOffDbg = { ws: ws.slice(0, 220), hasFill: /background:\s*rgba\(255, 0, 0, 0\.5\)/.test(off), hasTextBg: /background:\s*rgba\(0, 170, 0, 0\.5\)/.test(off), hasColor: /color:\s*rgba\(255, 0, 0, 0\.5\)/.test(off), t甲: ts甲, t丁: ts丁, t戊: ts戊 };
              saOffOk = !!wrap && wrap.style.width === '960pt' && wrap.style.height === '540pt'
                && /background-color:\s*rgba\(170, 187, 204, 0\.5\)/.test(ws)
                && saOffDbg.hasFill && saOffDbg.hasTextBg && saOffDbg.hasColor
                && /background:\s*rgba\(255, 0, 0, 0\.5\)/.test(ts甲) && /color:\s*#AABBCC/.test(ts甲)
                && /background:\s*rgba\(255, 0, 0, 0\.75\)/.test(ts丁)
                && /border-bottom:\s*1px solid rgba\(0, 128, 0, 0\.25\)/.test(ts丁)
                && /color:\s*rgba\(0, 0, 255, 0\.75\)/.test(ts丁)
                && /background:\s*#EEEEEE/.test(ts戊) && /color:\s*#333333/.test(ts戊) && !/rgba\(/.test(ts戊)
                && !/&quot;|&#34;|&amp;quot;/.test(off);
            } catch (_) {}
          }
          t('clip: solidFill alpha Office HTML — 960×540pt wrapper background-color rgba, fill/text-bg/run-color rgba, table cell background-color/border-bottom-color/color rgba; no escaping',
            saOffOk, JSON.stringify(saOffDbg).slice(0, 1300));

          // Object copy payload / external HTML + whole-slide copy payload/strings for fill/text/table.
          let saPayOk = false, saSlideCopyOk = false, saPayDbg = {};
          if (saEl && saFillModel.id && saTxtColorModel.id && saTableModel.id) {
            try {
              const readPay = (model) => {
                clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
                const el = saEl.querySelector(`.edit-block[data-bid="${model.id}"]`);
                if (el) selectBlock(el);
                const pay = collectSelectionClipboardPayload();
                const it = pay && pay.items && pay.items[0];
                const str = pay ? copyPayloadStrings(pay) : { html: '', plain: '' };
                clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
                return { it, str };
              };
              const pf = readPay(saFillModel), pt = readPay(saTxtColorModel), ptab = readPay(saTableModel);
              const chk = (r, needle) => !!(r.it && r.it.kind === 'block' && r.it.model && String(r.it.model.content || '').includes(needle) && String(r.it.html || '').includes(needle) && String(r.str.html || '').startsWith('<!--lcdeck-clip:') && String(r.str.html || '').includes(needle) && !/&quot;|&#34;|&amp;quot/.test(String(r.it.html || '')));
              saPayOk = chk(pf, `background:${SA_EXP.half}`) && !/rgba\(255, 0, 0, 0\.5\)/.test(pf.it.plain || '')
                && chk(pt, `color:${SA_EXP.half}`) && !/rgba\(255, 0, 0, 0\.5\)/.test(pt.it.plain || '')
                && chk(ptab, 'background:rgba(255, 0, 0, 0.5);') && chk(ptab, 'border-bottom:1px solid rgba(0, 128, 0, 0.25);') && chk(ptab, 'color:rgba(0, 0, 255, 0.75);')
                && !/rgba\(255, 0, 0, 0\.5\)/.test(ptab.it.plain || '');
              const idx = liveSlides().indexOf(saEl);
              const spPayload = buildCopiedSlidePayload(idx);
              const spStr = slidePayloadStrings(spPayload, saEl);
              const blocksStr = JSON.stringify((spPayload && spPayload.blocks) || []);
              saSlideCopyOk = !!spPayload && blocksStr.includes(`background:${SA_EXP.half}`)
                && blocksStr.includes('border-bottom:1px solid rgba(0, 128, 0, 0.25);')
                && String(spPayload.html || '').includes(SA_EXP.page)
                && String(spStr.html || '').includes(SA_EXP.page)
                && String(spStr.office || '').includes(`background:${SA_EXP.half}`)
                && String(spStr.office || '').includes('border-bottom:1px solid rgba(0, 128, 0, 0.25)');
              saPayDbg = { pf: chk(pf, `background:${SA_EXP.half}`), pt: chk(pt, `color:${SA_EXP.half}`), ptab: chk(ptab, 'background:rgba(255, 0, 0, 0.5);'), slide: saSlideCopyOk, blocksBg: blocksStr.includes(`background:${SA_EXP.half}`), blocksBd: blocksStr.includes('border-bottom:1px solid rgba(0, 128, 0, 0.25);'), pageInHtml: String(spPayload && spPayload.html || '').includes(SA_EXP.page), pageInStr: String(spStr.html || '').includes(SA_EXP.page), offBg: String(spStr.office || '').includes(`background:${SA_EXP.half}`), offBd: String(spStr.office || '').includes('border-bottom:1px solid rgba(0, 128, 0, 0.25)') };
            } catch (_) {}
          }
          t('clip: solidFill alpha object copy payload + external HTML keeps fill/text/table rgba (plain stays text); whole-slide copy payload/strings keep page + block rgba',
            saPayOk && saSlideCopyOk, JSON.stringify(saPayDbg).slice(0, 900));

          // Whole-slide re-paste + undo chain (no alpha loss); then bgRef page paste.
          let saReOk = false, saReDbg = {};
          if (saEl && saSid) {
            try {
              const idx = liveSlides().indexOf(saEl);
              const spPayload = buildCopiedSlidePayload(idx);
              const nBeforeRe = liveSlides().length;
              const reSid = pasteSlidePayloadAsNewSlide(spPayload);
              const reEl = liveSlides().find((s) => sidOf(s) === reSid) || null;
              const reBlocks = reSid ? (slideStoreBySid(reSid).blocks || []) : [];
              const reCv = reEl ? (reEl.querySelector('.stage-canvas') || reEl) : null;
              const reBg = reCv ? getComputedStyle(reCv).backgroundColor || '' : '';
              saReOk = !!reSid && liveSlides().length === nBeforeRe + 1 && !!reEl && reBg === SA_EXP.page
                && reBlocks.length === 22
                && reBlocks.some((b) => (b.content || '').includes(`background:${SA_EXP.half};`))
                && reBlocks.some((b) => (b.content || '').includes('border-bottom:1px solid rgba(0, 128, 0, 0.25);'))
                && reBlocks.some((b) => (b.content || '').includes(`color:${SA_EXP.half};`));
              undo();
              const nAfterReUndo = liveSlides().length;
              undo();
              const nAfterAllUndo = liveSlides().length;
              saReOk = saReOk && nAfterReUndo === nBeforeRe && nAfterAllUndo === saN0;
              saReDbg = { re: !!reSid, reBg, reBlocks: reBlocks.length, nAfterReUndo, nAfterAllUndo, saN0 };
            } catch (_) {}
          }
          t('clip: solidFill alpha whole-slide copy re-paste preserves page + block rgba; two undos restore pages to baseline',
            saReOk, JSON.stringify(saReDbg));
          let saRefOk = false, saRefBg = '';
          try {
            const nRef0 = liveSlides().length;
            const refSid = await pastePptxSlideAsNewSlide(saParsed, 1);
            const refEl = liveSlides().find((s) => sidOf(s) === refSid) || null;
            const refCv = refEl ? (refEl.querySelector('.stage-canvas') || refEl) : null;
            saRefBg = refCv ? getComputedStyle(refCv).backgroundColor || '' : '';
            saRefOk = !!refSid && liveSlides().length === nRef0 + 1 && saRefBg === SA_EXP.pageRef;
            undo();
            saRefOk = saRefOk && liveSlides().length === nRef0;
          } catch (_) {}
          t('clip: solidFill alpha p:bg bgRef rgba pasted as page background and undo restores pages', saRefOk, `bg=${saRefBg}`);
          showSlide(0);
        } catch (e) { t('clip: solidFill alpha fixture selftest block', false, String(e)); }

        // — PPTX a:custGeom custom geometry paths → percentage polygon clip-path —
        //   parse moveTo/lnTo/cubic(8)/quad(6)/arcTo(n)/close normalization by path@w/h, fallback
        //   controls (no prstGeom fallback), renderer polygon CSS, paste/DOM/rot/group/imgFill,
        //   object copy + re-paste + single undo, whole-slide re-paste, Office HTML, preset controls.
        try {
          const cgMkEl = (inner) => new DOMParser().parseFromString('<p:spPr ' + NS + '>' + inner + '</p:spPr>', 'application/xml').documentElement;
          const cgMv = (x, y) => `<a:moveTo><a:pt x="${x}" y="${y}"/></a:moveTo>`;
          const cgLn = (x, y) => `<a:lnTo><a:pt x="${x}" y="${y}"/></a:lnTo>`;
          const cgCb = (a, b, c) => `<a:cubicBezTo>${[a, b, c].map((q) => `<a:pt x="${q[0]}" y="${q[1]}"/>`).join('')}</a:cubicBezTo>`;
          const cgQb = (a, b) => `<a:quadBezTo>${[a, b].map((q) => `<a:pt x="${q[0]}" y="${q[1]}"/>`).join('')}</a:quadBezTo>`;
          const cgArc = (wR, hR, st, sw) => `<a:arcTo wR="${wR}" hR="${hR}" stAng="${st}" swAng="${sw}"/>`;
          const cgClose = '<a:close/>';
          const cgPath = (inner, w, h, opt) => {
            opt = opt || {};
            const wa = opt.omitW ? '' : ` w="${w == null ? 100 : w}"`;
            const ha = opt.omitH ? '' : ` h="${h == null ? 100 : h}"`;
            return `<a:path${wa}${ha}>${inner}</a:path>`;
          };
          const cgCust = (...paths) => `<a:custGeom><a:gdLst><a:gd name="ignored" fmla="val 42"/></a:gdLst><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>${paths.join('')}</a:pathLst></a:custGeom>`;
          const cgParse = (inner) => lcPptxGeomParse(cgMkEl(inner));
          const cgEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
          const cgEllipsePrst = '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>';
          const CG_CUBIC = [[0, 0], [4.3, 32.81], [15.63, 56.25], [31.64, 70.31], [50, 75], [68.36, 70.31], [84.38, 56.25], [95.7, 32.81], [100, 0]];
          const CG_QUAD = [[0, 0], [16.67, 27.78], [33.33, 44.44], [50, 50], [66.67, 44.44], [83.33, 27.78], [100, 0]];
          const CG_ARC = [[100, 50], [98.3, 62.94], [93.3, 75], [85.36, 85.36], [75, 93.3], [62.94, 98.3], [50, 100], [37.06, 98.3], [25, 93.3], [14.64, 85.36], [6.7, 75], [1.7, 62.94], [0, 50]];
          const cgPathStraight = cgPath(cgMv(0, 0) + cgLn(200, 0) + cgLn(200, 100) + cgLn(0, 100) + cgClose, 200, 100);
          const cgP1 = cgParse(cgCust(cgPathStraight));
          const cgP2 = cgParse(cgCust(cgPath(cgMv(0, 0) + cgLn(200, 0) + cgLn(200, 100) + cgLn(0, 100), 200, 100)));
          const cgP3 = cgParse(cgCust(cgPath(cgMv(-50, 0) + cgLn(150, 0) + cgLn(50, 200), 100, 100)));
          const cgP4 = cgParse(cgCust(cgPath(cgMv(0, 0) + cgLn(0, 0) + cgLn(100, 0) + cgLn(100, 100) + cgLn(0, 0) + cgClose, 100, 100)));
          const cgMoveOk = cgEq(cgP1, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 100]] })
            && cgEq(cgP2, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 100]] })
            && cgEq(cgP3, { prst: 'custom', pts: [[-50, 0], [150, 0], [50, 200]] })
            && cgEq(cgP4, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100]] });
          t('clip: custGeom parse — moveTo/lnTo/close normalize by path w/h, negative/over-100% preserved, adjacent + closing duplicates removed, open path accepted',
            cgMoveOk, JSON.stringify({ p1: cgP1, p3: cgP3, p4: cgP4 }).slice(0, 360));

          const cgCubic = cgParse(cgCust(cgPath(cgMv(0, 0) + cgCb([0, 100], [100, 100], [100, 0]) + cgClose, 100, 100)));
          const cgQuad = cgParse(cgCust(cgPath(cgMv(0, 0) + cgQb([50, 100], [100, 0]) + cgClose, 100, 100)));
          t('clip: custGeom parse — cubicBezTo samples 8 points (t=i/8) and quadBezTo samples 6 points (t=i/6), exact round2 percentages',
            cgEq(cgCubic, { prst: 'custom', pts: CG_CUBIC }) && cgEq(cgQuad, { prst: 'custom', pts: CG_QUAD }),
            JSON.stringify({ cubic: cgCubic && cgCubic.pts, quad: cgQuad && cgQuad.pts }).slice(0, 320));

          const cgArcHalf = cgParse(cgCust(cgPath(cgMv(200, 100) + cgArc(100, 100, 0, 10800000) + cgClose, 200, 200)));
          const cgArcNeg = cgParse(cgCust(cgPath(cgMv(200, 100) + cgArc(100, 100, 0, -5400000) + cgClose, 200, 200)));
          const cgArcCap = cgParse(cgCust(cgPath(cgMv(200, 100) + cgArc(100, 100, 0, 720 * 60000) + cgClose, 200, 200)));
          const cgArcMin = cgParse(cgCust(cgPath(cgMv(200, 100) + cgArc(100, 100, 0, 5 * 60000) + cgClose, 200, 200)));
          t('clip: custGeom parse — arcTo half circle samples n=12 (stAng 0, swAng 10800000), negative sweep n=6, n clamp 2..36',
            cgEq(cgArcHalf, { prst: 'custom', pts: CG_ARC })
              && !!cgArcNeg && cgArcNeg.pts.length === 7 && cgEq(cgArcNeg.pts[1], [98.3, 37.06]) && cgEq(cgArcNeg.pts[6], [50, 0])
              && !!cgArcCap && cgArcCap.pts.length === 36
              && !!cgArcMin && cgArcMin.pts.length === 3,
            JSON.stringify({ half: cgArcHalf && cgArcHalf.pts.length, neg: cgArcNeg && cgArcNeg.pts.length, cap: cgArcCap && cgArcCap.pts.length, min: cgArcMin && cgArcMin.pts.length }).slice(0, 220));

          const cgBad = [
            ['multi path', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose), cgPath(cgMv(0, 0) + cgLn(50, 0) + cgLn(50, 100) + cgClose))],
            ['empty only', cgCust('<a:path w="100" h="100"/>')],
            ['no pathLst', '<a:custGeom/>'],
            ['missing w', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100, { omitW: true }))],
            ['missing h', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100, { omitH: true }))],
            ['w zero', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 0, 100))],
            ['w negative', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, -100, 100))],
            ['w nonnumeric', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 'abc', 100))],
            ['multi moveTo', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgMv(50, 50) + cgLn(100, 50) + cgLn(50, 100) + cgClose, 100, 100))],
            ['guide ref', cgCust(cgPath(cgMv('#val 1', 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100))],
            ['nonnumeric y', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 'abc') + cgLn(50, 100) + cgClose, 100, 100))],
            ['unknown command', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + '<a:for><a:pt x="10" y="10"/></a:for>', 100, 100))],
            ['close then ln', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose + cgLn(0, 100), 100, 100))],
            ['close then move', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose + cgMv(0, 0) + cgLn(20, 20), 100, 100))],
            ['two points', cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0), 100, 100))],
            ['lnTo before move', cgCust(cgPath(cgLn(100, 0) + cgLn(50, 100), 100, 100))],
            ['moveTo 2 pts', cgCust(cgPath('<a:moveTo><a:pt x="0" y="0"/><a:pt x="10" y="10"/></a:moveTo>' + cgLn(100, 0) + cgClose, 100, 100))],
            ['cubic 2 pts', cgCust(cgPath(cgMv(0, 0) + '<a:cubicBezTo><a:pt x="0" y="0"/><a:pt x="10" y="10"/></a:cubicBezTo>' + cgLn(50, 100) + cgClose, 100, 100))],
            ['quad 1 pt', cgCust(cgPath(cgMv(0, 0) + '<a:quadBezTo><a:pt x="50" y="100"/></a:quadBezTo>' + cgLn(50, 100) + cgClose, 100, 100))],
            ['arc before move', cgCust(cgPath(cgArc(10, 10, 0, 5400000), 100, 100))],
            ['arc zero radius', cgCust(cgPath(cgMv(0, 0) + cgArc(0, 10, 0, 5400000), 100, 100))],
            ['arc nonnumeric', cgCust(cgPath(cgMv(100, 100) + cgArc(10, 10, 0, 'abc'), 100, 100))],
            ['arc missing hR', cgCust(cgPath(cgMv(100, 100) + '<a:arcTo wR="10" stAng="0" swAng="5400000"/>', 100, 100))],
          ];
          const cgBadNames = cgBad.filter(([, xml]) => cgParse(xml) !== null).map(([n]) => n);
          let cgMany = cgMv(0, 0);
          for (let i = 1; i <= 399; i++) cgMany += cgLn(i, 0);
          const cg400 = cgParse(cgCust(cgPath(cgMany, 1000, 100)));
          const cg401 = cgParse(cgCust(cgPath(cgMany + cgLn(400, 0), 1000, 100)));
          const cgNoFallback = cgParse(cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgMv(50, 50) + cgLn(50, 100), 100, 100)) + cgEllipsePrst) === null;
          const cgCustWins = cgParse(cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose)) + cgEllipsePrst);
          const cgEmptyIgnored = cgParse(cgCust('<a:path w="100" h="100"/>' + cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(100, 100) + cgClose)));
          t('clip: custGeom fallback — multi path/moveTo, missing/invalid path w/h, guide/non-numeric coords, unknown command, close+draw, <3 pts, >400 pts → null (no prstGeom fallback); empty path/gdLst ignored; custom wins over prstGeom',
            cgBadNames.length === 0 && !!cg400 && cg400.pts.length === 400 && cg401 === null && cgNoFallback
              && cgEq(cgCustWins, { prst: 'custom', pts: [[0, 0], [100, 0], [50, 100]] })
              && cgEq(cgEmptyIgnored, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100]] }),
            JSON.stringify({ bad: cgBadNames, n400: cg400 && cg400.pts.length, n401: cg401, noFb: cgNoFallback, wins: cgCustWins && cgCustWins.prst }).slice(0, 420));

          const cgCssGood = lcGeomCss({ prst: 'custom', pts: [[0, 0], [100, 0], [50, 100]] }, 150, 60) === 'clip-path:polygon(0% 0%, 100% 0%, 50% 100%);';
          const cgCssNeg = lcGeomCss(cgP3, 150, 60) === 'clip-path:polygon(-50% 0%, 150% 0%, 50% 200%);';
          const cgCssBadList = [
            { prst: 'custom' }, { prst: 'custom', pts: null }, { prst: 'custom', pts: [[0, 0], [1, 1]] },
            { prst: 'custom', pts: [[0, 0], [100, 100], [NaN, 0]] },
            { prst: 'custom', pts: [[0, 0], [Infinity, 0], [50, 100]] },
            { prst: 'custom', pts: [[0, 0], [100, 0], ['50', 100]] },
            { prst: 'custom', pts: [[0, 0], [100, 0], [50]] },
          ];
          const cgCssBad = cgCssBadList.every((g) => lcGeomCss(g, 100, 50) === '');
          const cgCssOld = lcGeomCss({ prst: 'ellipse' }, 100, 50) === 'border-radius:50%;'
            && lcGeomCss({ prst: 'roundRect', adj: 0.25 }, 100, 50) === 'border-radius:12.500% / 25.000%;'
            && lcGeomCss({ prst: 'triangle' }, 100, 50) === 'clip-path:polygon(50% 0%, 100% 100%, 0% 100%);'
            && lcGeomCss({ prst: 'rect' }, 100, 50) === '';
          t('clip: custGeom lcGeomCss — custom pts → polygon percentages (JS String), negative over-100% preserved, bad pts → empty; ellipse/roundRect/preset/rect outputs byte-identical',
            cgCssGood && cgCssNeg && cgCssBad && cgCssOld,
            JSON.stringify({ good: cgCssGood, neg: cgCssNeg, bad: cgCssBad, old: cgCssOld }).slice(0, 240));

          // Synthetic 2-slide PPTX for full parse/paste pipeline.
          const cgXf = (x, y, w, h, rot) => `<a:xfrm${rot ? ` rot="${rot * 60000}"` : ''}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const cgSolid = (c) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
          const cgPrst = (k, adj) => k === 'roundRect'
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`
            : `<a:prstGeom prst="${k}"><a:avLst/></a:prstGeom>`;
          const cgSpXml = (id, x, y, w, h, geom, fill, txt, rot) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="CG${id}"/><p:cNvSpPr${txt ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${cgXf(x, y, w, h, rot)}${geom}${fill || ''}</p:spPr>${txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>${txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          const cgPicXml = (id, x, y, w, h, geom) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="CGP${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${cgXf(x, y, w, h)}${geom}</p:spPr></p:pic>`;
          const cgBlipFill = '<a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
          const cgGroup = '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="CGGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
            + '<p:grpSpPr><a:xfrm><a:off x="' + (480 * 12700) + '" y="' + (110 * 12700) + '"/><a:ext cx="' + (150 * 12700) + '" cy="' + (60 * 12700) + '"/>'
            + '<a:chOff x="0" y="0"/><a:chExt cx="' + (300 * 12700) + '" cy="' + (120 * 12700) + '"/></a:xfrm></p:grpSpPr>'
            + cgSpXml(21, 0, 0, 300, 120, cgCust(cgPath(cgMv(0, 0) + cgLn(300, 0) + cgLn(150, 120) + cgClose, 300, 120)), cgSolid('7C3AED'))
            + '</p:grpSp>';
          const cgSlide1 = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + cgSpXml(2, 20, 20, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(200, 0) + cgLn(200, 100) + cgLn(100, 100) + cgLn(0, 60) + cgClose, 200, 100)), cgSolid('3366CC'))
            + cgSpXml(3, 190, 20, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgCb([0, 100], [100, 100], [100, 0]) + cgClose, 100, 100)), cgSolid('2E7D32'))
            + cgSpXml(4, 360, 20, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgQb([50, 100], [100, 0]) + cgClose, 100, 100)), cgSolid('6A1B9A'))
            + cgSpXml(5, 530, 20, 150, 60, cgCust(cgPath(cgMv(200, 100) + cgArc(100, 100, 0, 10800000) + cgClose, 200, 200)), cgSolid('C2185B'))
            + cgPicXml(6, 700, 20, 150, 60, cgCust(cgPath(cgMv(50, 0) + cgLn(100, 100) + cgLn(0, 100) + cgClose, 100, 100)))
            + cgSpXml(7, 20, 110, 240, 70, cgCust(cgPath(cgMv(50, 0) + cgLn(100, 50) + cgLn(50, 100) + cgLn(0, 50) + cgClose, 100, 100)), cgBlipFill, '自定义图片底')
            + cgSpXml(8, 290, 110, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(200, 0) + cgLn(150, 100) + cgLn(50, 100) + cgLn(0, 60) + cgClose, 200, 100)), cgSolid('F57C00'), '', 30)
            + cgGroup
            + cgSpXml(9, 660, 110, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100)) + cgEllipsePrst, cgSolid('0EA5E9'))
            + cgSpXml(10, 20, 230, 150, 60, cgCust('<a:path w="100" h="100"/>' + cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(100, 100) + cgClose, 100, 100)), cgSolid('009688'))
            + '</p:spTree></p:cSld></p:sld>';
          const cgSlide2 = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + cgSpXml(30, 20, 30, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(100, 100) + cgClose, 100, 100), cgPath(cgMv(0, 0) + cgLn(50, 0) + cgLn(50, 100) + cgClose, 100, 100)) + cgEllipsePrst, cgSolid('999999'))
            + cgSpXml(31, 190, 30, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgMv(50, 50) + cgLn(100, 50) + cgLn(50, 100) + cgClose, 100, 100)), cgSolid('888888'))
            + cgSpXml(32, 360, 30, 150, 60, cgCust(cgPath(cgMv('#val 1', 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100)), cgSolid('777777'))
            + cgSpXml(33, 530, 30, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100, { omitW: true })), cgSolid('666666'))
            + cgSpXml(34, 700, 30, 150, 60, cgCust(cgPath(cgMv(0, 0) + cgLn(100, 0) + cgLn(50, 100) + cgClose, 100, 100, { omitH: true })), cgSolid('555555'))
            + cgSpXml(35, 20, 130, 150, 60, cgPrst('roundRect', 25000), cgSolid('4477AA'))
            + cgPicXml(36, 190, 130, 150, 60, cgPrst('ellipse'))
            + cgSpXml(37, 360, 130, 150, 60, cgPrst('triangle'), cgSolid('AA7744'))
            + cgSpXml(38, 530, 130, 150, 60, cgPrst('rect'), cgSolid('CCCCCC'))
            + '</p:spTree></p:cSld></p:sld>';
          const cgPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const cgPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>';
          const cgSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const cgPptx = zipStore([
            ['ppt/presentation.xml', cgPres], ['ppt/_rels/presentation.xml.rels', cgPresRels],
            ['ppt/slides/slide1.xml', cgSlide1], ['ppt/slides/slide2.xml', cgSlide2],
            ['ppt/slides/_rels/slide1.xml.rels', cgSlideRels], ['ppt/slides/_rels/slide2.xml.rels', cgSlideRels],
            ['ppt/media/quad.png', png1x1],
          ]);
          const cgParsed = await parsePptxBytes(cgPptx);
          const cgS0 = cgParsed.slides[0] || {}, cgS1 = cgParsed.slides[1] || {};
          const cgSh1 = cgS0.shapes || [], cgSh2 = cgS1.shapes || [];
          const cgF1 = cgSh1.filter((x) => x.kind === 'fill');
          const cgBy = (arr, bg) => arr.find((x) => x.bg === bg) || {};
          const cgA = cgBy(cgF1, '#3366CC'), cgB = cgBy(cgF1, '#2E7D32'), cgC = cgBy(cgF1, '#6A1B9A'), cgD = cgBy(cgF1, '#C2185B');
          const cgE = cgSh1.find((x) => x.kind === 'img') || {};
          const cgF = cgSh1.find((x) => x.kind === 'text') || {};
          const cgG = cgBy(cgF1, '#F57C00'), cgH = cgBy(cgF1, '#7C3AED'), cgI = cgBy(cgF1, '#0EA5E9'), cgJ = cgBy(cgF1, '#009688');
          const cgFb2 = cgSh2.filter((x) => x.kind === 'fill');
          const cgFbA = cgBy(cgFb2, '#999999'), cgFbB = cgBy(cgFb2, '#888888'), cgFbC = cgBy(cgFb2, '#777777'), cgFbD = cgBy(cgFb2, '#666666'), cgFbE = cgBy(cgFb2, '#555555');
          const cgRR = cgBy(cgFb2, '#4477AA'), cgTri = cgBy(cgFb2, '#AA7744'), cgPlain = cgBy(cgFb2, '#CCCCCC');
          const cgEllPic = cgSh2.find((x) => x.kind === 'img') || {};
          const cgParseOk = cgSh1.length === 10 && cgSh2.length === 9 && cgS0.skipped === 0 && cgS1.skipped === 0
            && cgF1.length === 8 && cgSh1.filter((x) => x.kind === 'img').length === 1 && cgSh1.filter((x) => x.kind === 'text').length === 1
            && cgEq(cgA.geom, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [50, 100], [0, 60]] })
            && cgA.w === 150 && cgA.h === 60
            && cgEq(cgB.geom, { prst: 'custom', pts: CG_CUBIC })
            && cgEq(cgC.geom, { prst: 'custom', pts: CG_QUAD })
            && cgEq(cgD.geom, { prst: 'custom', pts: CG_ARC })
            && cgEq(cgE.geom, { prst: 'custom', pts: [[50, 0], [100, 100], [0, 100]] })
            && cgF.kind === 'text' && cgF.text === '自定义图片底' && cgF.imgFill && cgEq(cgF.imgFill.geom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] })
            && cgEq(cgG.geom, { prst: 'custom', pts: [[0, 0], [100, 0], [75, 100], [25, 100], [0, 60]] }) && cgG.rot === 30
            && cgEq(cgH.geom, { prst: 'custom', pts: [[0, 0], [100, 0], [50, 100]] }) && cgH.x === 480 && cgH.y === 110 && cgH.w === 150 && cgH.h === 60
            && cgEq(cgI.geom, { prst: 'custom', pts: [[0, 0], [100, 0], [50, 100]] })
            && cgEq(cgJ.geom, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100]] })
            && [cgFbA, cgFbB, cgFbC, cgFbD, cgFbE].every((x) => !!x.bg && !('geom' in x))
            && cgRR.geom && cgRR.geom.prst === 'roundRect' && cgRR.geom.adj === 0.25
            && cgEllPic.geom && cgEllPic.geom.prst === 'ellipse'
            && cgTri.geom && cgTri.geom.prst === 'triangle' && !('geom' in cgPlain);
          t('clip: custGeom PPTX parse — straight/cubic/quad/arcTo, pic/text imgFill, rot30, group child, custom beats prst, empty path ignored; fallback controls null (no ellipse fallback); presets intact',
            cgParseOk, JSON.stringify({ n0: cgSh1.length, n1: cgSh2.length, a: cgA.geom, b: cgB.geom, e: cgE.geom, f: cgF.imgFill && cgF.imgFill.geom, h: cgH.geom && { g: cgH.geom, x: cgH.x, w: cgH.w }, fb: [cgFbA.geom, cgFbB.geom, cgFbC.geom, cgFbD.geom, cgFbE.geom], rr: cgRR.geom, ep: cgEllPic.geom, tri: cgTri.geom }).slice(0, 620));

          const npCG = liveSlides().length;
          const sidCG = await pastePptxSlideAsNewSlide(cgParsed, 0);
          await new Promise((r) => setTimeout(r, 120));
          const cgEl = liveSlides().find((s) => sidOf(s) === sidCG) || null;
          const cgBlocks = sidCG ? (slideStoreBySid(sidCG).blocks || []) : [];
          const cgBF = (bg) => cgBlocks.find((b) => (b.content || '').includes(`background:${bg};`)) || {};
          const cgBA = cgBF('#3366CC'), cgBB = cgBF('#2E7D32'), cgBC = cgBF('#6A1B9A'), cgBD = cgBF('#C2185B');
          const cgBE = [...cgBlocks].find((b) => /^<div style="position:relative;[^"]*clip-path:polygon\(50% 0%, 100% 100%, 0% 100%\);/.test(b.content || '') && /<img /.test(b.content || '')) || {};
          const cgBT = cgBlocks.find((b) => (b.content || '').includes('自定义图片底') && b.imgFill) || {};
          const cgBG = cgBF('#F57C00'), cgBH = cgBF('#7C3AED'), cgBI = cgBF('#0EA5E9'), cgBJ = cgBF('#009688');
          const cgPoly = (pts) => 'clip-path:polygon(' + pts.map((p) => `${p[0]}% ${p[1]}%`).join(', ') + ');';
          const cgFillExact = (bg, pts) => `<div style="width:100%;height:100%;background:${bg};${cgPoly(pts)}"></div>`;
          const cgContentOk = !!sidCG && liveSlides().length === npCG + 1 && cgBlocks.length === 10 && !!cgEl
            && (cgBA.content || '') === cgFillExact('#3366CC', [[0, 0], [100, 0], [100, 100], [50, 100], [0, 60]])
            && (cgBB.content || '') === cgFillExact('#2E7D32', CG_CUBIC)
            && (cgBC.content || '') === cgFillExact('#6A1B9A', CG_QUAD)
            && (cgBD.content || '') === cgFillExact('#C2185B', CG_ARC)
            && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;clip-path:polygon\(50% 0%, 100% 100%, 0% 100%\);"><img src="data:image\/png/.test(cgBE.content || '')
            && !!cgBT.id && cgBT.type === 'html' && cgBT.imgFill && cgEq(cgBT.imgFill.geom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] }) && (cgBT.content || '').includes('自定义图片底')
            && !/data:image|<img|eb-fillbg/.test(cgBT.content || '')
            && (cgBG.content || '') === cgFillExact('#F57C00', [[0, 0], [100, 0], [75, 100], [25, 100], [0, 60]]) && cgBG.rot === 30
            && (cgBH.content || '') === cgFillExact('#7C3AED', [[0, 0], [100, 0], [50, 100]])
            && (cgBI.content || '') === cgFillExact('#0EA5E9', [[0, 0], [100, 0], [50, 100]])
            && (cgBJ.content || '') === cgFillExact('#009688', [[0, 0], [100, 0], [100, 100]])
            && !/NaN/.test(JSON.stringify(cgBlocks));
          t('clip: custGeom paste — 10 blocks: straight/cubic/quad/arc fills, pic wrapper, text imgFill.geom (content text-only), rot30, group child triangle, custom wins, empty path ignored; exact polygon CSS',
            cgContentOk, JSON.stringify({ n: cgBlocks.length, pages: liveSlides().length - npCG, a: cgBA.content, b: (cgBB.content || '').slice(0, 120), e: (cgBE.content || '').slice(0, 130), t: cgBT.id, g: cgBG.rot }).slice(0, 500));

          let cgDomOk = false, cgDomDbg = {};
          if (cgEl) {
            try {
              const beOf = (b) => b && b.id ? cgEl.querySelector(`.edit-block[data-bid="${b.id}"]`) : null;
              const cpOf = (b, sel) => {
                const be = beOf(b); const el = be && be.querySelector(sel);
                return el ? getComputedStyle(el).clipPath || '' : '';
              };
              const cpA = cpOf(cgBA, 'div[style*="clip-path"]');
              const cpE = cpOf(cgBE, 'div[style*="position:relative"]');
              const tBe = beOf(cgBT);
              const tBg = tBe && tBe.querySelector('.eb-fillbg');
              const tIn = tBg && tBg.querySelector('div[style*="clip-path"]');
              const cpT = tIn ? getComputedStyle(tIn).clipPath || '' : '';
              const gBe = beOf(cgBG);
              const gIn = gBe && gBe.querySelector('div[style*="clip-path"]');
              const cpG = gIn ? getComputedStyle(gIn).clipPath || '' : '';
              const hBe = beOf(cgBH);
              const hIn = hBe && hBe.querySelector('div[style*="clip-path"]');
              const cpH = hIn ? getComputedStyle(hIn).clipPath || '' : '';
              const kids = tBe ? Array.from(tBe.children) : [];
              const bgIdx = kids.indexOf(tBg), bodyIdx = kids.indexOf(tBe && tBe.querySelector('.eb-body'));
              const rotStyle = gBe ? (gBe.getAttribute('style') || '') : '';
              cgDomOk = /^polygon\(/.test(cpA) && cpA !== 'none'
                && /^polygon\(/.test(cpE) && cpE !== 'none'
                && /^polygon\(/.test(cpT) && cpT !== 'none'
                && /^polygon\(/.test(cpG) && cpG !== 'none' && /rotate\(30deg\)/.test(rotStyle)
                && /^polygon\(/.test(cpH) && cpH !== 'none'
                && !!tBg && !!tBe.querySelector('.eb-body') && bgIdx >= 0 && bodyIdx > bgIdx
                && !/NaN/.test(JSON.stringify(cgBlocks));
              cgDomDbg = { cpA, cpE, cpT, cpG, cpH, rotStyle: rotStyle.slice(0, 120), bgIdx, bodyIdx };
            } catch (_) {}
          }
          t('clip: custGeom DOM — computed polygon clip-path on fill, pic wrapper, text .eb-fillbg (before .eb-body), rot30 block transform, group child; no NaN',
            cgDomOk, JSON.stringify(cgDomDbg).slice(0, 520));

          let cgRerenderOk = false;
          if (cgEl && cgBA.id && cgBT.id) {
            try {
              const before = [cgBA.content, cgBB.content, cgBT.content].join('|');
              renderBlock(cgEl, sidCG, cgBA); renderBlock(cgEl, sidCG, cgBT); renderBlock(cgEl, sidCG, cgBG);
              const after = [cgBA.content, cgBB.content, cgBT.content].join('|');
              const aBe = cgEl.querySelector(`.edit-block[data-bid="${cgBA.id}"]`);
              const aDiv = aBe && aBe.querySelector('div[style*="clip-path"]');
              const tBe = cgEl.querySelector(`.edit-block[data-bid="${cgBT.id}"]`);
              const tIn = tBe && tBe.querySelector('.eb-fillbg div[style*="clip-path"]');
              cgRerenderOk = before === after && cgBlocks.length === 10
                && /^polygon\(/.test(aDiv ? getComputedStyle(aDiv).clipPath || '' : '')
                && /^polygon\(/.test(tIn ? getComputedStyle(tIn).clipPath || '' : '')
                && cgEq(cgBT.imgFill && cgBT.imgFill.geom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] });
            } catch (_) {}
          }
          t('clip: custGeom re-render is idempotent — model content/imgFill.geom and computed polygon clip-path survive renderBlock', cgRerenderOk);

          let cgCopyOk = false, cgRePasteOk = false, cgRePasteUndoOk = false, cgCopyDbg = {};
          if (cgEl && cgBA.id && cgBE.id && cgBT.id) {
            try {
              const readPay = (model) => {
                clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
                const el = cgEl.querySelector(`.edit-block[data-bid="${model.id}"]`);
                if (el) selectBlock(el);
                const pay = collectSelectionClipboardPayload();
                const str = pay ? copyPayloadStrings(pay) : { html: '', plain: '' };
                clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
                return { pay, str, it: pay && pay.items && pay.items[0] };
              };
              const pF = readPay(cgBA), pE = readPay(cgBE), pT = readPay(cgBT);
              const nA = cgPoly([[0, 0], [100, 0], [100, 100], [50, 100], [0, 60]]);
              const nE = cgPoly([[50, 0], [100, 100], [0, 100]]);
              const nT = cgPoly([[50, 0], [100, 50], [50, 100], [0, 50]]);
              cgCopyOk = !!(pF.it && pF.it.kind === 'block' && pF.it.model && String(pF.it.model.content || '').includes(nA)
                  && String(pF.it.html || '').includes(nA) && String(pF.str.html || '').startsWith('<!--lcdeck-clip:')
                  && String(pF.str.html || '').includes(nA) && !/clip-path/.test(pF.it.plain || ''))
                && !!(pE.it && pE.it.kind === 'block' && String(pE.it.model && pE.it.model.content || '').includes(nE)
                  && String(pE.it.html || '').includes(nE) && !/clip-path/.test(pE.it.plain || ''))
                && !!(pT.it && pT.it.kind === 'block' && pT.it.model && pT.it.model.imgFill
                  && cgEq(pT.it.model.imgFill.geom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] })
                  && String(pT.it.html || '').includes(nT) && String(pT.str.html || '').includes(nT)
                  && /自定义图片底/.test(pT.it.plain || '') && !/clip-path/.test(pT.it.plain || ''));
              const nBlk0 = ((slideStoreBySid(sidCG) || {}).blocks || []).length;
              const nPages0 = liveSlides().length;
              const added = pF.pay ? await doPasteParts({ html: pF.str.html, plain: pF.str.plain, payload: pF.pay }) : 0;
              await new Promise((r) => setTimeout(r, 100));
              const curBlocks = (slideStoreBySid(sidCG) || {}).blocks || [];
              const addedB = curBlocks.find((b) => b !== cgBA && (b.content || '') === (cgBA.content || ''));
              let addedCp = '';
              if (addedB && addedB.id) {
                const be = cgEl.querySelector(`.edit-block[data-bid="${addedB.id}"]`);
                const dv = be && be.querySelector('div[style*="clip-path"]');
                addedCp = dv ? getComputedStyle(dv).clipPath || '' : '';
              }
              cgRePasteOk = added >= 1 && liveSlides().length === nPages0 && curBlocks.length === nBlk0 + added
                && !!addedB && /^polygon\(/.test(addedCp);
              undo();
              await new Promise((r) => setTimeout(r, 60));
              const afterUndoBlocks = (slideStoreBySid(sidCG) || {}).blocks || [];
              cgRePasteUndoOk = afterUndoBlocks.length === nBlk0 && liveSlides().length === nPages0;
              clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
              cgCopyDbg = { pF: !!(pF.it && pF.it.kind === 'block'), pE: !!(pE.it && pE.it.kind === 'block'), pT: !!(pT.it && pT.it.kind === 'block'), added, nBlk0, now: curBlocks.length, afterUndo: afterUndoBlocks.length, addedCp: addedCp.slice(0, 40) };
            } catch (_) {}
          }
          t('clip: custGeom object copy payload/HTML keeps polygon clip-path (text imgFill geom deep copy, plain text only); paste payload back preserves polygon + single undo restores block count',
            cgCopyOk && cgRePasteOk && cgRePasteUndoOk, JSON.stringify({ copy: cgCopyOk, re: cgRePasteOk, undo: cgRePasteUndoOk, d: cgCopyDbg }).slice(0, 420));

          let cgSlideCopyOk = false, cgSlideReOk = false;
          if (cgEl) {
            try {
              const idx = liveSlides().indexOf(cgEl);
              const sp = buildCopiedSlidePayload(idx);
              const spStr = slidePayloadStrings(sp, cgEl);
              const bs = JSON.stringify((sp && sp.blocks) || []);
              const polyA = cgPoly([[0, 0], [100, 0], [100, 100], [50, 100], [0, 60]]);
              const spTxt = ((sp && sp.blocks) || []).find((b) => b && b.imgFill && (b.content || '').includes('自定义图片底')) || {};
              cgSlideCopyOk = !!sp && bs.includes(polyA) && bs.includes('clip-path:polygon(')
                && cgEq(spTxt.imgFill && spTxt.imgFill.geom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] })
                && String(spStr.office || '').length > 0 && !/NaN/.test(String(spStr.office || ''))
                && String(spStr.html || '').includes('lcdeck-slide:');
              const nBefore = liveSlides().length;
              const reSid = pasteSlidePayloadAsNewSlide(sp);
              await new Promise((r) => setTimeout(r, 100));
              const reEl = liveSlides().find((s) => sidOf(s) === reSid) || null;
              const reBlocks = reSid ? (slideStoreBySid(reSid).blocks || []) : [];
              const reFill = reBlocks.find((b) => (b.content || '') === (cgBA.content || '')) || {};
              let reCp = '';
              if (reEl && reFill.id) {
                const be = reEl.querySelector(`.edit-block[data-bid="${reFill.id}"]`);
                const dv = be && be.querySelector('div[style*="clip-path"]');
                reCp = dv ? getComputedStyle(dv).clipPath || '' : '';
              }
              const reTxt = reBlocks.find((b) => b.imgFill && (b.content || '').includes('自定义图片底')) || {};
              cgSlideReOk = !!reSid && liveSlides().length === nBefore + 1 && reBlocks.length === 10
                && !!reFill.id && /^polygon\(/.test(reCp)
                && !!reTxt.id && cgEq(reTxt.imgFill.geom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] });
              undo();
              await new Promise((r) => setTimeout(r, 60));
              const afterRe = liveSlides().length === nBefore;
              undo();
              await new Promise((r) => setTimeout(r, 60));
              cgSlideReOk = cgSlideReOk && afterRe && liveSlides().length === npCG;
              clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
              showSlide(0);
            } catch (_) {}
          }
          t('clip: custGeom whole-slide copy payload/Office strings keep polygon + imgFill.geom; re-paste new page preserves custom clip-path, two undos restore pages to baseline',
            cgSlideCopyOk && cgSlideReOk, JSON.stringify({ copy: cgSlideCopyOk, re: cgSlideReOk }).slice(0, 200));

          // Slide 2 fallback paste: invalid custom → rectangle border-radius:2px (not ellipse); preset controls intact.
          let cgFbPasteOk = false, cgFbDomOk = false, cgFbDbg = {};
          try {
            const nFb0 = liveSlides().length;
            const sidFb = await pastePptxSlideAsNewSlide(cgParsed, 1);
            await new Promise((r) => setTimeout(r, 120));
            const fbEl = liveSlides().find((s) => sidOf(s) === sidFb) || null;
            const fbBlocks = sidFb ? (slideStoreBySid(sidFb).blocks || []) : [];
            const fbFill = (bg) => `<div style="width:100%;height:100%;background:${bg};border-radius:2px"></div>`;
            const fbByBg = (bg) => fbBlocks.find((b) => (b.content || '').includes(`background:${bg};`)) || {};
            const b999 = fbByBg('#999999'), b888 = fbByBg('#888888'), b777 = fbByBg('#777777'), b666 = fbByBg('#666666'), b555 = fbByBg('#555555');
            const bRR = fbByBg('#4477AA'), bTri = fbByBg('#AA7744'), bPlain = fbByBg('#CCCCCC');
            const bEll = fbBlocks.find((b) => /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;border-radius:50%;"><img /.test(b.content || '')) || {};
            const rrExact = `<div style="width:100%;height:100%;background:#4477AA;border-radius:10.000% / 25.000%;"></div>`;
            const triExact = `<div style="width:100%;height:100%;background:#AA7744;clip-path:polygon(50% 0%, 100% 100%, 0% 100%);"></div>`;
            cgFbPasteOk = !!sidFb && liveSlides().length === nFb0 + 1 && fbBlocks.length === 9
              && [b999, b888, b777, b666, b555].every((b, i) => (b.content || '') === fbFill(['#999999', '#888888', '#777777', '#666666', '#555555'][i]))
              && (bRR.content || '') === rrExact && (bTri.content || '') === triExact
              && (bPlain.content || '') === fbFill('#CCCCCC') && !!bEll.id;
            if (fbEl) {
              const cpOf = (b, sel) => {
                const be = b && b.id ? fbEl.querySelector(`.edit-block[data-bid="${b.id}"]`) : null;
                const el = be && be.querySelector(sel);
                return el ? getComputedStyle(el).clipPath || '' : '';
              };
              const cp999 = cpOf(b999, 'div[style*="background:#999999"]');
              const cpRR = cpOf(bRR, 'div[style*="border-radius"]');
              const cpTri = cpOf(bTri, 'div[style*="clip-path"]');
              const eBe = bEll.id ? fbEl.querySelector(`.edit-block[data-bid="${bEll.id}"]`) : null;
              const eWrap = eBe && eBe.querySelector('div[style*="position:relative"]');
              const eBr = eWrap ? getComputedStyle(eWrap).borderTopLeftRadius : '';
              cgFbDomOk = cp999 === 'none' && /^polygon\(/.test(cpTri)
                && (cpRR === 'none' || cpRR === '') && !!eWrap && eBr && eBr !== '0px';
              cgFbDbg = { cp999, cpRR, cpTri, eBr, content999: b999.content };
            }
            undo();
            await new Promise((r) => setTimeout(r, 60));
            cgFbPasteOk = cgFbPasteOk && liveSlides().length === nFb0 && cgFbDomOk;
            showSlide(0);
          } catch (_) {}
          t('clip: custGeom fallback paste — 5 invalid customs render rectangle border-radius:2px (no clip-path, ellipse prst ignored); roundRect/triangle/ellipse pic/plain controls unchanged; one undo removes page',
            cgFbPasteOk, JSON.stringify(cgFbDbg).slice(0, 320));

          // Office HTML export with custom geometry must not break escaping/geometry (free-block clean CSS unchanged).
          let cgOffOk = false, cgOffDbg = {};
          try {
            const sidOff = await pastePptxSlideAsNewSlide(cgParsed, 0);
            await new Promise((r) => setTimeout(r, 120));
            const offEl = liveSlides().find((s) => sidOf(s) === sidOff) || null;
            if (offEl) {
              const off = buildOfficeSlideHtml(offEl) || '';
              const od = new DOMParser().parseFromString(off, 'text/html');
              const wrap = od.body.firstElementChild;
              const oabs = Array.from(od.querySelectorAll('div')).filter((d) => d.style.position === 'absolute');
              cgOffOk = !!wrap && wrap.style.width === '960pt' && wrap.style.height === '540pt'
                && !/NaN/.test(off) && !/&quot;|&#34;|&amp;quot/.test(off)
                && /自定义图片底/.test(off) && oabs.length >= 8;
              cgOffDbg = { len: off.length, abs: oabs.length, nan: /NaN/.test(off), text: /自定义图片底/.test(off) };
              undo();
              await new Promise((r) => setTimeout(r, 60));
              cgOffOk = cgOffOk && liveSlides().length === npCG;
              showSlide(0);
            }
          } catch (_) {}
          t('clip: custGeom Office HTML export — 960×540pt wrapper, no NaN/broken quotes, text kept, absolute blocks parse (free-block clean CSS unchanged); undo removes page',
            cgOffOk, JSON.stringify(cgOffDbg).slice(0, 220));
          showSlide(0);
        } catch (e) { t('clip: custGeom fixture selftest block', false, String(e)); }

// — PPTX p:sp text shape solidFill/gradFill background geometry (bgGeom): preset/custom
        //   geometry clips only a separate background layer, text stays unclipped/editable, legacy
        //   no-geom / rect / no-fill blocks keep old DOM/content; copy, re-paste, undo/redo, Office HTML —
        try {
          const tbgCv = document.createElement('canvas'); tbgCv.width = 4; tbgCv.height = 2;
          const tbgCx = tbgCv.getContext('2d');
          tbgCx.fillStyle = '#DC1E1E'; tbgCx.fillRect(0, 0, 2, 2); tbgCx.fillStyle = '#1EAA3C'; tbgCx.fillRect(2, 0, 2, 2);
          tbgCx.fillStyle = '#1E46DC'; tbgCx.fillRect(0, 1, 2, 1); tbgCx.fillStyle = '#F0C81E'; tbgCx.fillRect(2, 1, 2, 1);
          const tbgPng = Uint8Array.from(atob(tbgCv.toDataURL('image/png').split(',')[1]), (c) => c.charCodeAt(0));
          const tbgXf = (x, y, w, h, a) => `<a:xfrm${a || ''}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const tbgGeom = (k, adj) => k === 'roundRect' && adj != null
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`
            : (k ? `<a:prstGeom prst="${k}"><a:avLst/></a:prstGeom>` : '');
          const tbgCust = (inner) => `<a:custGeom><a:avLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100">${inner}</a:path></a:pathLst></a:custGeom>`;
          const tbgMove = (x, y) => `<a:moveTo><a:pt x="${x}" y="${y}"/></a:moveTo>`;
          const tbgLn = (x, y) => `<a:lnTo><a:pt x="${x}" y="${y}"/></a:lnTo>`;
          const tbgClose = '<a:close/>';
          const tbgSolid = (h) => `<a:solidFill><a:srgbClr val="${h}"/></a:solidFill>`;
          const tbgGs = (pos, h, alpha) => `<a:gs pos="${pos}"><a:srgbClr val="${h}">${alpha == null ? '' : `<a:alpha val="${alpha}"/>`}</a:srgbClr></a:gs>`;
          const tbgGrad = (stops, ang) => `<a:gradFill><a:gsLst>${stops}</a:gsLst><a:lin ang="${ang || 0}" scaled="1"/></a:gradFill>`;
          const tbgBlip = (rel) => `<a:blipFill><a:blip r:embed="${rel}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`;
          const tbgSp = (id, name, x, y, w, h, geomXml, fillXml, txt, xf) =>
            `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`
            + `<p:spPr>${xf || tbgXf(x, y, w, h)}${geomXml || ''}${fillXml || ''}</p:spPr>`
            + `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>${txt}</a:t></a:r></a:p></p:txBody></p:sp>`;
          const tbgWid = 220, tbgHei = 78;
          const tbgCols = [20, 250, 480, 710], tbgRows = [20, 112, 204, 296, 388];
          const tbgDiamond = tbgCust(tbgMove(50, 0) + tbgLn(100, 50) + tbgLn(50, 100) + tbgLn(0, 50) + tbgClose);
          const tbgQuad = tbgCust(tbgMove(0, 0) + tbgLn(100, 0) + tbgLn(100, 100) + tbgLn(0, 60) + tbgClose);
          const tbgBadCust = '<a:custGeom><a:avLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>'
            + `<a:path w="100" h="100">${tbgMove(0, 0) + tbgLn(100, 0) + tbgLn(100, 100) + tbgClose}</a:path>`
            + `<a:path w="100" h="100">${tbgMove(0, 0) + tbgLn(50, 0) + tbgLn(50, 100) + tbgClose}</a:path></a:pathLst></a:custGeom>`
            + tbgGeom('ellipse');
          const tbgGrp = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="TxtBgGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`
            + `<p:grpSpPr><a:xfrm><a:off x="${tbgCols[3] * 12700}" y="${tbgRows[2] * 12700}"/><a:ext cx="${tbgWid * 12700}" cy="${tbgHei * 12700}"/>`
            + `<a:chOff x="0" y="0"/><a:chExt cx="${tbgWid * 2 * 12700}" cy="${tbgHei * 2 * 12700}"/></a:xfrm></p:grpSpPr>`
            + tbgSp(21, 'TxtGroupTri', 0, 0, tbgWid * 2, tbgHei * 2, tbgGeom('triangle'), tbgSolid('7C3AED'), '组内三角')
            + '</p:grpSp>';
          const tbgEG = 'linear-gradient(90deg, #FF0000 0%, #0000FF 100%)';
          const tbgTAG = 'linear-gradient(90deg, rgba(255, 0, 0, 0.5) 0%, rgba(0, 128, 0, 0.75) 100%)';
          const tbgRG = 'linear-gradient(90deg, #AABBCC 0%, #112233 100%)';
          const tbgCG = 'linear-gradient(90deg, rgba(46, 125, 50, 0.75) 0%, #FFEB3B 100%)';
          const tbgSlideXml = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + tbgSp(2, 'TxtEllipseSolid', tbgCols[0], tbgRows[0], tbgWid, tbgHei, tbgGeom('ellipse'), tbgSolid('3366CC'), '椭圆实色')
            + tbgSp(3, 'TxtRoundSolid', tbgCols[1], tbgRows[0], tbgWid, tbgHei, tbgGeom('roundRect', 25000), tbgSolid('2E7D32'), '圆角实色')
            + tbgSp(4, 'TxtTriSolid', tbgCols[2], tbgRows[0], tbgWid, tbgHei, tbgGeom('triangle'), tbgSolid('6A1B9A'), '三角实色')
            + tbgSp(5, 'TxtRectSolid', tbgCols[3], tbgRows[0], tbgWid, tbgHei, tbgGeom('rect'), tbgSolid('EEEEEE'), '矩形实色对照')
            + tbgSp(6, 'TxtEllipseGrad', tbgCols[0], tbgRows[1], tbgWid, tbgHei, tbgGeom('ellipse'), tbgGrad(tbgGs(0, 'FF0000') + tbgGs(100000, '0000FF'), 0), '椭圆渐变')
            + tbgSp(7, 'TxtTriAlphaGrad', tbgCols[1], tbgRows[1], tbgWid, tbgHei, tbgGeom('triangle'), tbgGrad(tbgGs(0, 'FF0000', 50000) + tbgGs(100000, '008000', 75000), 0), '三角半透渐变')
            + tbgSp(8, 'TxtCustSolid', tbgCols[2], tbgRows[1], tbgWid, tbgHei, tbgDiamond, tbgSolid('F57C00'), '自定义实色')
            + tbgSp(9, 'TxtRectGrad', tbgCols[3], tbgRows[1], tbgWid, tbgHei, tbgGeom('rect'), tbgGrad(tbgGs(0, 'AABBCC') + tbgGs(100000, '112233'), 0), '渐变对照')
            + tbgSp(10, 'TxtCustGrad', tbgCols[0], tbgRows[2], tbgWid, tbgHei, tbgQuad, tbgGrad(tbgGs(0, '2E7D32', 75000) + tbgGs(100000, 'FFEB3B'), 0), '自定义渐变')
            + tbgSp(11, 'TxtRotEllipse', tbgCols[1], tbgRows[2], tbgWid, tbgHei, tbgGeom('ellipse'), tbgSolid('C2185B'), '旋转椭圆', tbgXf(tbgCols[1], tbgRows[2], tbgWid, tbgHei, ' rot="1800000"'))
            + tbgSp(12, 'TxtFlipRound', tbgCols[2], tbgRows[2], tbgWid, tbgHei, tbgGeom('roundRect', 25000), tbgSolid('0EA5E9'), '翻转圆角', tbgXf(tbgCols[2], tbgRows[2], tbgWid, tbgHei, ' flipH="1"'))
            + tbgGrp
            + tbgSp(13, 'TxtNoFill', tbgCols[0], tbgRows[3], tbgWid, tbgHei, tbgGeom('ellipse'), '', '无底对照')
            + tbgSp(14, 'TxtBadCust', tbgCols[1], tbgRows[3], tbgWid, tbgHei, tbgBadCust, tbgSolid('DDDDDD'), '非法几何回退')
            + tbgSp(15, 'TxtNoGeom', tbgCols[2], tbgRows[3], tbgWid, tbgHei, '', tbgSolid('BBBBBB'), '缺失几何回退')
            + tbgSp(16, 'TxtBlipWins', tbgCols[3], tbgRows[3], tbgWid, tbgHei, tbgGeom('ellipse'), tbgSolid('123456') + tbgBlip('rId2'), '图片优先')
            + tbgSp(17, 'TxtBadBlipFallback', tbgCols[0], tbgRows[4], tbgWid, tbgHei, tbgGeom('ellipse'), tbgSolid('22AA66') + tbgBlip('rIdMissing'), '坏图回退')
            + '</p:spTree></p:cSld></p:sld>';
          const tbgPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const tbgPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const tbgSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const tbgPptx = zipStore([
            ['ppt/presentation.xml', tbgPres], ['ppt/_rels/presentation.xml.rels', tbgPresRels],
            ['ppt/slides/slide1.xml', tbgSlideXml], ['ppt/slides/_rels/slide1.xml.rels', tbgSlideRels],
            ['ppt/media/quad.png', tbgPng],
          ]);
          const tbgParsed = await parsePptxBytes(tbgPptx);
          const tbgS0 = tbgParsed.slides[0] || {};
          const tbgSh = tbgS0.shapes || [];
          const tbgP = (txt) => tbgSh.find((s) => s.text === txt) || {};
          const tbgEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
          const TP1 = tbgP('椭圆实色'), TP2 = tbgP('圆角实色'), TP3 = tbgP('三角实色'), TP4 = tbgP('矩形实色对照');
          const TP5 = tbgP('椭圆渐变'), TP6 = tbgP('三角半透渐变'), TP7 = tbgP('自定义实色'), TP8 = tbgP('渐变对照');
          const TP9 = tbgP('自定义渐变'), TP10 = tbgP('旋转椭圆'), TP11 = tbgP('翻转圆角'), TP12 = tbgP('组内三角');
          const TP13 = tbgP('无底对照'), TP14 = tbgP('非法几何回退'), TP15 = tbgP('缺失几何回退'), TP16 = tbgP('图片优先'), TP17 = tbgP('坏图回退');
          t('clip: text bgGeom parse — 17 text shapes; preset ellipse/roundRect(adj)/triangle + solid/grad fills carry bg/bgGeom/bgGeomW/H; rgba gradient, rot30, flipH, group scale 0.5 preserved',
            tbgS0.skipped === 0 && tbgSh.length === 17 && tbgSh.every((s) => s.kind === 'text')
              && TP1.bg === '#3366CC' && tbgEq(TP1.bgGeom, { prst: 'ellipse' }) && TP1.bgGeomW === 220 && TP1.bgGeomH === 78
              && TP2.bg === '#2E7D32' && tbgEq(TP2.bgGeom, { prst: 'roundRect', adj: 0.25 }) && TP2.bgGeomW === 220 && TP2.bgGeomH === 78
              && TP3.bg === '#6A1B9A' && tbgEq(TP3.bgGeom, { prst: 'triangle' }) && TP3.bgGeomW === 220 && TP3.bgGeomH === 78
              && TP5.bg === tbgEG && tbgEq(TP5.bgGeom, { prst: 'ellipse' }) && TP5.bgGeomW === 220 && TP5.bgGeomH === 78
              && TP6.bg === tbgTAG && tbgEq(TP6.bgGeom, { prst: 'triangle' }) && TP6.bgGeomW === 220 && TP6.bgGeomH === 78
              && TP10.bg === '#C2185B' && tbgEq(TP10.bgGeom, { prst: 'ellipse' }) && TP10.rot === 30
              && TP11.bg === '#0EA5E9' && tbgEq(TP11.bgGeom, { prst: 'roundRect', adj: 0.25 }) && TP11.flipH === true
              && TP12.x === 710 && TP12.y === 204 && TP12.w === 220 && TP12.h === 78 && TP12.bg === '#7C3AED' && tbgEq(TP12.bgGeom, { prst: 'triangle' }) && TP12.bgGeomW === 220 && TP12.bgGeomH === 78,
            JSON.stringify({ n: tbgSh.length, p1: [TP1.bg, TP1.bgGeom], p2: [TP2.bg, TP2.bgGeom], p6: [TP6.bg, TP6.bgGeom], p12: [TP12.x, TP12.y, TP12.w, TP12.h, TP12.bgGeom] }).slice(0, 360));
          t('clip: text bgGeom parse — custom diamond/quad paths + solid/rgba gradient; rect controls/no-fill/invalid custom/missing geom keep legacy background (no bgGeom); bad blip falls back to solid+geom, valid blip wins',
            TP7.bg === '#F57C00' && tbgEq(TP7.bgGeom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] }) && TP7.bgGeomW === 220 && TP7.bgGeomH === 78
              && TP9.bg === tbgCG && tbgEq(TP9.bgGeom, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 60]] }) && TP9.bgGeomW === 220 && TP9.bgGeomH === 78
              && TP4.bg === '#EEEEEE' && !('bgGeom' in TP4)
              && TP8.bg === tbgRG && !('bgGeom' in TP8)
              && !('bg' in TP13) && !('bgGeom' in TP13)
              && TP14.bg === '#DDDDDD' && !('bgGeom' in TP14)
              && TP15.bg === '#BBBBBB' && !('bgGeom' in TP15)
              && !!TP16.imgFill && tbgEq(TP16.imgFill.geom, { prst: 'ellipse' }) && !('bg' in TP16) && !('bgGeom' in TP16)
              && TP17.bg === '#22AA66' && tbgEq(TP17.bgGeom, { prst: 'ellipse' }),
            JSON.stringify({ p7: [TP7.bg, TP7.bgGeom], p9: [TP9.bg, TP9.bgGeom], t4: 'bgGeom' in TP4, t13: 'bg' in TP13, t14: 'bgGeom' in TP14, t16img: TP16.imgFill && TP16.imgFill.geom, t17: [TP17.bg, TP17.bgGeom] }).slice(0, 360));
          const tbgN0 = liveSlides().length;
          const sidB = await pastePptxSlideAsNewSlide(tbgParsed, 0);
          await new Promise((r) => setTimeout(r, 120));
          const tbgLive = () => liveSlides().find((s) => sidOf(s) === sidB) || null;
          const blkB = sidB ? (slideStoreBySid(sidB).blocks || []) : [];
          const tbgByTxt = (txt) => blkB.find((b) => {
            const d = document.createElement('div'); d.innerHTML = b.content || '';
            return (d.textContent || '').trim() === txt;
          }) || {};
          const b1 = tbgByTxt('椭圆实色'), b2 = tbgByTxt('圆角实色'), b3 = tbgByTxt('三角实色'), b4 = tbgByTxt('矩形实色对照');
          const b5 = tbgByTxt('椭圆渐变'), b6 = tbgByTxt('三角半透渐变'), b7 = tbgByTxt('自定义实色'), b8 = tbgByTxt('渐变对照');
          const b9 = tbgByTxt('自定义渐变'), b10 = tbgByTxt('旋转椭圆'), b11 = tbgByTxt('翻转圆角'), b12 = tbgByTxt('组内三角');
          const b13 = tbgByTxt('无底对照'), b14 = tbgByTxt('非法几何回退'), b15 = tbgByTxt('缺失几何回退'), b16 = tbgByTxt('图片优先'), b17 = tbgByTxt('坏图回退');
          const tbgBare = (b, txt) => new RegExp('^<div style="font-size:\\d+px;line-height:1\\.28;color:#1F2937;text-align:left;">' + txt + '</div>$').test(b.content || '')
            && !/background:|clip-path|border-radius|linear-gradient/.test(b.content || '');
          const tbgLegacy = (b, bgCss, txt) => {
            const s = b.content || '';
            return s.startsWith('<div style="font-size:') && s.includes('line-height:1.28;color:#1F2937;background:' + bgCss + ';text-align:left;">' + txt + '</div>')
              && !('bg' in b) && !('bgGeom' in b) && !('h' in b) && !/clip-path|border-radius/.test(s);
          };
          t('clip: text bgGeom paste — geometry text models carry bg/bgGeom/bgGeomW/H + fixed height, content is bare text (no background/clip-path); preset/custom/gradient/rgba/rot/flip/group/fallback all mapped',
            !!sidB && liveSlides().length === tbgN0 + 1 && blkB.length === 17
              && b1.type === 'html' && b1.bg === '#3366CC' && tbgEq(b1.bgGeom, { prst: 'ellipse' }) && b1.bgGeomW === 220 && b1.bgGeomH === 78 && typeof b1.h === 'number' && b1.h > 0 && tbgBare(b1, '椭圆实色')
              && b2.bg === '#2E7D32' && tbgEq(b2.bgGeom, { prst: 'roundRect', adj: 0.25 }) && tbgBare(b2, '圆角实色')
              && b3.bg === '#6A1B9A' && tbgEq(b3.bgGeom, { prst: 'triangle' }) && tbgBare(b3, '三角实色')
              && b5.bg === tbgEG && tbgEq(b5.bgGeom, { prst: 'ellipse' }) && tbgBare(b5, '椭圆渐变')
              && b6.bg === tbgTAG && tbgEq(b6.bgGeom, { prst: 'triangle' }) && tbgBare(b6, '三角半透渐变')
              && b7.bg === '#F57C00' && tbgEq(b7.bgGeom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] }) && tbgBare(b7, '自定义实色')
              && b9.bg === tbgCG && tbgEq(b9.bgGeom, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 60]] }) && tbgBare(b9, '自定义渐变')
              && b10.rot === 30 && b10.bg === '#C2185B' && tbgEq(b10.bgGeom, { prst: 'ellipse' }) && tbgBare(b10, '旋转椭圆')
              && b11.flipH === true && b11.bg === '#0EA5E9' && tbgEq(b11.bgGeom, { prst: 'roundRect', adj: 0.25 }) && tbgBare(b11, '翻转圆角')
              && b12.bg === '#7C3AED' && tbgEq(b12.bgGeom, { prst: 'triangle' }) && b12.bgGeomW === 220 && b12.bgGeomH === 78 && tbgBare(b12, '组内三角')
              && b17.bg === '#22AA66' && tbgEq(b17.bgGeom, { prst: 'ellipse' }) && tbgBare(b17, '坏图回退')
              && !/NaN/.test(JSON.stringify(blkB)),
            JSON.stringify({ n: blkB.length, b1: [b1.bg, b1.bgGeom, b1.bgGeomW, b1.bgGeomH, b1.content], b7: [b7.bg, b7.bgGeom], b12: [b12.bg, b12.bgGeom], b17: [b17.bg, b17.bgGeom] }).slice(0, 420));
          t('clip: text bgGeom paste controls — rect solid/grad, no-fill, invalid custom, missing geom keep exact legacy content background + no new model keys/fixed height; imgFill priority (ellipse geom, no bgGeom) kept',
            tbgLegacy(b4, '#EEEEEE', '矩形实色对照')
              && tbgLegacy(b8, 'linear-gradient(90deg, #AABBCC 0%, #112233 100%)', '渐变对照')
              && tbgBare(b13, '无底对照') && !('bg' in b13) && !('bgGeom' in b13) && !('h' in b13)
              && tbgLegacy(b14, '#DDDDDD', '非法几何回退')
              && tbgLegacy(b15, '#BBBBBB', '缺失几何回退')
              && b16.type === 'html' && !!b16.imgFill && tbgEq(b16.imgFill.geom, { prst: 'ellipse' }) && !('bg' in b16) && !('bgGeom' in b16) && typeof b16.h === 'number' && b16.h > 0 && tbgBare(b16, '图片优先'),
            JSON.stringify({ b4: [b4.content, 'bgGeom' in b4, 'h' in b4], b8: [b8.content, 'bgGeom' in b8], b13: b13.content, b14: [b14.content, 'bgGeom' in b14], b16: [!!b16.imgFill, b16.imgFill && b16.imgFill.geom, 'bgGeom' in b16, b16.content] }).slice(0, 420));

          const tbgBe = (b) => (b && b.id && tbgLive()) ? tbgLive().querySelector(`.edit-block[data-bid="${b.id}"]`) : null;
          const tbgInfo = (b) => {
            const be = tbgBe(b), body = be && be.querySelector('.eb-body'), layer = be && be.querySelector(':scope > .eb-bgshape');
            const inner = layer && layer.firstElementChild, cs = inner ? getComputedStyle(inner) : null;
            const bcs = body ? getComputedStyle(body) : null;
            return {
              be, body, layer, inner, style: inner ? inner.getAttribute('style') || '' : '',
              clip: cs ? cs.clipPath || '' : '', br: cs ? cs.borderTopLeftRadius || '' : '', bgc: cs ? cs.backgroundColor || '' : '', bgi: cs ? cs.backgroundImage || '' : '',
              bodyClip: bcs ? bcs.clipPath || '' : '', bodyText: body ? (body.innerText || '').trim() : '',
              kids: be ? Array.from(be.children) : [],
            };
          };
          const tbgLayerOk = (inf, txt) => {
            if (!inf.be || !inf.body || !inf.layer || !inf.inner) return false;
            const bi = inf.kids.indexOf(inf.layer), ti = inf.kids.indexOf(inf.body);
            return bi >= 0 && ti > bi && inf.be.querySelectorAll(':scope > .eb-bgshape').length === 1
              && inf.layer.style.position === 'absolute' && inf.layer.style.inset === '0px' && inf.layer.style.pointerEvents === 'none'
              && !inf.layer.innerText.replace(/\s+/g, '') && inf.layer.textContent === '' && !inf.layer.hasAttribute('data-bid')
              && inf.body.style.position === 'relative' && inf.body.style.zIndex === '1'
              && inf.bodyClip === 'none' && inf.bodyText === txt
              && !inf.body.querySelector('.eb-bgshape') && !/background:|clip-path|border-radius/.test(inf.body.getAttribute('style') || '');
          };
          let tbgDomPreset = false, tbgDomCustom = false, tbgDomTf = false, tbgDomLegacy = false, tbgDomDbg = {};
          if (tbgLive()) {
            try {
              const i1 = tbgInfo(b1), i2 = tbgInfo(b2), i3 = tbgInfo(b3), i5 = tbgInfo(b5), i6 = tbgInfo(b6);
              tbgDomPreset = tbgLayerOk(i1, '椭圆实色') && i1.br === '50%' && i1.style === 'width:100%;height:100%;background:#3366CC;border-radius:50%;' && i1.bgc === 'rgb(51, 102, 204)'
                && tbgLayerOk(i2, '圆角实色') && i2.style === 'width:100%;height:100%;background:#2E7D32;border-radius:8.864% / 25.000%;' && /^8\.864% 25%/.test(i2.br)
                && tbgLayerOk(i3, '三角实色') && i3.style === 'width:100%;height:100%;background:#6A1B9A;clip-path:polygon(50% 0%, 100% 100%, 0% 100%);' && /^polygon\(/.test(i3.clip) && i3.bgc === 'rgb(106, 27, 154)'
                && tbgLayerOk(i5, '椭圆渐变') && i5.br === '50%' && i5.style.includes('background:' + tbgEG + ';') && /^linear-gradient\(/.test(i5.bgi)
                && tbgLayerOk(i6, '三角半透渐变') && i6.style.includes('rgba(255, 0, 0, 0.5)') && i6.style.includes('rgba(0, 128, 0, 0.75)') && /^polygon\(/.test(i6.clip) && /^linear-gradient\(/.test(i6.bgi);
              tbgDomDbg = { i1: [i1.br, i1.style, i1.bgc], i2: [i2.br, i2.style], i3: [i3.clip.slice(0, 30), i3.style], i5: [i5.br, i5.bgi.slice(0, 40)], i6: [i6.clip.slice(0, 30), i6.style.slice(0, 95)] };
            } catch (_) {}
          }
          t('clip: text bgGeom DOM preset — separate .eb-bgshape layer before .eb-body; ellipse 50%, roundRect 8.864%/25%, triangle polygon clip on layer only; body clip none, position relative/z1, text exact editable; gradient + rgba kept',
            tbgDomPreset, JSON.stringify(tbgDomDbg).slice(0, 420));
          if (tbgLive()) {
            try {
              const i7 = tbgInfo(b7), i9 = tbgInfo(b9);
              tbgDomCustom = tbgLayerOk(i7, '自定义实色') && i7.style === 'width:100%;height:100%;background:#F57C00;clip-path:polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);' && /^polygon\(/.test(i7.clip)
                && tbgLayerOk(i9, '自定义渐变') && i9.style === 'width:100%;height:100%;background:' + tbgCG + ';clip-path:polygon(0% 0%, 100% 0%, 100% 100%, 0% 60%);' && /^polygon\(/.test(i9.clip) && /^linear-gradient\(/.test(i9.bgi);
              tbgDomDbg.custom = { i7: [i7.clip.slice(0, 40), i7.style], i9: [i9.clip.slice(0, 40), i9.style.slice(0, 120)] };
            } catch (_) {}
          }
          t('clip: text bgGeom DOM custom — custom polygon clip-path on background layer; custom gradient rgba/hex gradient + quad polygon; .eb-body unclipped, layer has no text', tbgDomCustom, JSON.stringify(tbgDomDbg.custom || {}).slice(0, 360));
          if (tbgLive()) {
            try {
              const i10 = tbgInfo(b10), i11 = tbgInfo(b11), i12 = tbgInfo(b12);
              const be10 = i10.be, be11 = i11.be;
              tbgDomTf = tbgLayerOk(i10, '旋转椭圆') && /rotate\(30deg\)/.test((be10 && be10.getAttribute('style')) || '') && i10.br === '50%'
                && tbgLayerOk(i11, '翻转圆角') && /scaleX\(-1\)/.test((be11 && be11.getAttribute('style')) || '') && i11.style.includes('border-radius:8.864% / 25.000%;')
                && tbgLayerOk(i12, '组内三角') && /^polygon\(/.test(i12.clip) && i12.style === 'width:100%;height:100%;background:#7C3AED;clip-path:polygon(50% 0%, 100% 100%, 0% 100%);'
                && (be10 && be10.querySelector(':scope > .eb-bgshape') && getComputedStyle(be10.querySelector(':scope > .eb-bgshape')).transform === 'none')
                && !/NaN/.test(tbgLive().innerHTML);
              tbgDomDbg.tf = { r: (be10 && be10.getAttribute('style')) || '', f: (be11 && be11.getAttribute('style')) || '', i12: i12.clip.slice(0, 40) };
            } catch (_) {}
          }
          t('clip: text bgGeom DOM transforms/group — rot30 outer transform and flipH scaleX(-1) apply to bg layer + body together; grouped triangle child carries triangle layer; no NaN, inner layer untransformed', tbgDomTf, JSON.stringify(tbgDomDbg.tf || {}).slice(0, 300));
          if (tbgLive()) {
            try {
              const e4 = tbgInfo(b4), e8 = tbgInfo(b8), e13 = tbgInfo(b13), e14 = tbgInfo(b14), e15 = tbgInfo(b15), e16 = tbgInfo(b16), e17 = tbgInfo(b17);
              const beAny = (inf) => inf.be;
              const noLayerBody = (inf, txt) => inf.be && inf.body && !inf.be.querySelector(':scope > .eb-bgshape') && !inf.be.querySelector(':scope > .eb-fillbg')
                && inf.body.style.position === '' && inf.body.style.zIndex === '' && inf.bodyClip === 'none' && inf.bodyText === txt;
              const innerBgStyle = (b) => { const be = tbgBe(b); const body = be && be.querySelector('.eb-body'); const d = body && body.querySelector('div'); return d ? d.getAttribute('style') || '' : ''; };
              const be16 = beAny(e16), be17 = beAny(e17);
              const fb16 = be16 && be16.querySelector(':scope > .eb-fillbg'), bs16 = be16 && be16.querySelector(':scope > .eb-bgshape');
              const fb17 = be17 && be17.querySelector(':scope > .eb-fillbg');
              tbgDomLegacy = noLayerBody(e4, '矩形实色对照') && innerBgStyle(b4).includes('background:#EEEEEE;')
                && noLayerBody(e8, '渐变对照') && innerBgStyle(b8).includes('background:linear-gradient(90deg, #AABBCC 0%, #112233 100%);')
                && noLayerBody(e13, '无底对照') && !/background:/.test(innerBgStyle(b13) || '')
                && noLayerBody(e14, '非法几何回退') && innerBgStyle(b14).includes('background:#DDDDDD;')
                && noLayerBody(e15, '缺失几何回退') && innerBgStyle(b15).includes('background:#BBBBBB;')
                && !!be16 && !!fb16 && !bs16 && fb16.innerHTML.includes('border-radius:50%;') && /data:image\/png/.test(fb16.innerHTML) && e16.bodyClip === 'none' && e16.bodyText === '图片优先' && e16.body.style.position === 'relative'
                && !!be17 && !fb17 && !!e17.layer && e17.br === '50%' && e17.style.includes('background:#22AA66;border-radius:50%;') && e17.bodyClip === 'none' && e17.bodyText === '坏图回退'
                && !/NaN/.test(tbgLive().innerHTML);
              tbgDomDbg.leg = { b4: innerBgStyle(b4), b8: innerBgStyle(b8).slice(0, 80), b13: innerBgStyle(b13), b16fb: !!fb16, b16bg: !!bs16, b17: e17.br };
            } catch (_) {}
          }
          t('clip: text bgGeom legacy DOM controls — rect/no-fill/invalid/missing keep old content background, no .eb-bgshape/.eb-fillbg, body position/zIndex empty; imgFill block keeps .eb-fillbg (ellipse) with no bg shape; bad blip fallback renders .eb-bgshape ellipse', tbgDomLegacy, JSON.stringify(tbgDomDbg.leg || {}).slice(0, 360));

          let tbgRerenderOk = false, tbgRerenderDbg = {};
          if (tbgLive() && b1.id && b7.id && b2.id && b12.id) {
            try {
              const el0 = tbgLive(), be1a = tbgBe(b1), be7a = tbgBe(b7), lay1a = be1a && be1a.querySelector(':scope > .eb-bgshape'), lay7a = be7a && be7a.querySelector(':scope > .eb-bgshape');
              const html1a = lay1a ? lay1a.innerHTML : '', html7a = lay7a ? lay7a.innerHTML : '';
              const contentBefore = [b1.content, b7.content, b2.content, b12.content].join('|');
              const modelBefore = JSON.stringify([b1.bg, b1.bgGeom, b1.bgGeomW, b1.bgGeomH]);
              renderBlock(el0, sidB, b1); renderBlock(el0, sidB, b7); renderBlock(el0, sidB, b2); renderBlock(el0, sidB, b12);
              const el1 = tbgLive(), be1b = tbgBe(b1), be7b = tbgBe(b7), lay1b = be1b && be1b.querySelector(':scope > .eb-bgshape'), lay7b = be7b && be7b.querySelector(':scope > .eb-bgshape');
              const contentAfter = [b1.content, b7.content, b2.content, b12.content].join('|');
              const modelAfter = JSON.stringify([b1.bg, b1.bgGeom, b1.bgGeomW, b1.bgGeomH]);
              const sameLayers = lay1b === lay1a && lay7b === lay7a && lay1b.innerHTML === html1a && lay7b.innerHTML === html7a
                && be1b.querySelectorAll(':scope > .eb-bgshape').length === 1 && be7b.querySelectorAll(':scope > .eb-bgshape').length === 1;
              const stillGeom = getComputedStyle(lay1b.firstElementChild).borderTopLeftRadius === '50%' && /^polygon\(/.test(getComputedStyle(lay7b.firstElementChild).clipPath || '');
              const stillLayerOk = tbgLayerOk(tbgInfo(b1), '椭圆实色') && tbgLayerOk(tbgInfo(b7), '自定义实色');
              const savedGeom = b1.bgGeom;
              b1.bgGeom = null;
              renderBlock(el1, sidB, b1);
              const offBe = tbgBe(b1), offBody = offBe && offBe.querySelector('.eb-body');
              const offOk = !!offBe && !offBe.querySelector(':scope > .eb-bgshape') && !!offBody && offBody.style.position === '' && offBody.style.zIndex === '' && offBody.innerText.trim() === '椭圆实色';
              b1.bgGeom = savedGeom;
              renderBlock(el1, sidB, b1);
              const backBe = tbgBe(b1), backBody = backBe && backBe.querySelector('.eb-body'), backLay = backBe && backBe.querySelector(':scope > .eb-bgshape');
              const backOk = !!backLay && backLay.nextSibling === backBody && getComputedStyle(backLay.firstElementChild).borderTopLeftRadius === '50%'
                && backBody.style.position === 'relative' && backBody.style.zIndex === '1' && getComputedStyle(backBody).clipPath === 'none' && backBody.innerText.trim() === '椭圆实色';
              tbgRerenderOk = sameLayers && contentBefore === contentAfter && modelBefore === modelAfter && stillGeom && stillLayerOk && offOk && backOk;
              tbgRerenderDbg = { sameLayers, content: contentBefore === contentAfter, model: modelBefore === modelAfter, stillGeom, stillLayerOk, offOk, backOk };
            } catch (_) {}
          }
          t('clip: text bgGeom re-render is idempotent — same .eb-bgshape layer node/innerHTML, single layer before body, model/content unchanged, computed geometry survives; removing bgGeom drops layer + body stacking styles, restoring re-inserts layer before body', tbgRerenderOk, JSON.stringify(tbgRerenderDbg).slice(0, 320));

          let tbgHelperOk = false;
          try {
            const h1 = lcBlockBgGeomHtml({ bg: '#ABCDEF', bgGeom: { prst: 'custom', pts: [] }, bgGeomW: 100, bgGeomH: 50 });
            const h2 = lcBlockBgGeomHtml({ bg: '#ABCDEF', bgGeom: { prst: 'ellipse' }, bgGeomW: 0, bgGeomH: 0, w: 200, h: 100 });
            const h3 = lcBlockBgGeomHtml({ bg: 'url(javascript:alert(1))', bgGeom: { prst: 'ellipse' }, bgGeomW: 100, bgGeomH: 50 });
            const k0 = lcBlockBgGeomKey({ bg: '#ABCDEF', bgGeom: null });
            const k1 = lcBlockBgGeomKey({ bg: '#ABCDEF', bgGeom: { prst: 'ellipse' }, bgGeomW: 100, bgGeomH: 50 });
            const h4 = lcBlockBgGeomHtml({ bg: '#ABCDEF' });
            const h5 = lcBlockTextBgHtml(b1);
            const pri = !b16 || (lcBlockTextBgHtml(b16) === lcBlockImgFillHtml(b16) && !/123456/.test(lcBlockTextBgHtml(b16)));
            tbgHelperOk = h1 === '<div style="width:100%;height:100%;background:#ABCDEF;"></div>'
              && h2 === '<div style="width:100%;height:100%;background:#ABCDEF;border-radius:50%;"></div>'
              && h3 === '' && h4 === '' && k0 === '' && k1 === 'bgg|100x50|#ABCDEF|{"prst":"ellipse"}'
              && h5 === '<div style="width:100%;height:100%;background:#3366CC;border-radius:50%;"></div>' && pri;
          } catch (_) {}
          t('clip: text bgGeom helpers — invalid geom falls back rectangular layer, missing/invalid bg returns empty (never unsafe url), box falls back to model w/h, key stable, lcBlockTextBgHtml preserves imgFill priority', tbgHelperOk);

          let tbgEditOk = false, tbgEditDbg = {};
          if (tbgLive() && b1.id) {
            try {
              const elE = tbgLive(), be1 = tbgBe(b1), body1 = be1 && be1.querySelector('.eb-body'), lay1 = be1 && be1.querySelector(':scope > .eb-bgshape');
              const baseContent = b1.content, baseBg = b1.bg, baseGeom = JSON.stringify(b1.bgGeom), layerHtml = lay1 ? lay1.innerHTML : '';
              const r = body1 ? body1.getBoundingClientRect() : null;
              const beforeEditText = !textEditEl && body1 && !body1.hasAttribute('contenteditable');
              if (body1 && r) body1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8 }));
              const entered = textEditEl === body1 && body1.getAttribute('contenteditable') === 'true';
              const leaf = body1 && body1.firstElementChild;
              if (leaf) leaf.textContent = '椭圆实色改';
              if (body1) body1.dispatchEvent(new Event('input', { bubbles: true }));
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
              const curB = () => ((slideStoreBySid(sidB) || {}).blocks || []).find((x) => x.id === b1.id) || {};
              const curInf = () => tbgInfo(curB());
              const b1e = curB(), infE = curInf();
              const outOk = !textEditEl && /椭圆实色改/.test(b1e.content || '') && !/background:|clip-path/.test(b1e.content || '')
                && b1e.bg === baseBg && JSON.stringify(b1e.bgGeom) === baseGeom
                && !!infE.layer && infE.br === '50%' && infE.bodyClip === 'none' && infE.bodyText === '椭圆实色改'
                && (infE.layer.innerHTML === layerHtml);
              undo(); await new Promise((res) => setTimeout(res, 50));
              const b1u = curB(), infU = curInf();
              const undoOk = b1u.content === baseContent && b1u.bg === baseBg && JSON.stringify(b1u.bgGeom) === baseGeom
                && !!infU.layer && infU.br === '50%' && infU.bodyClip === 'none' && infU.bodyText === '椭圆实色';
              redo(); await new Promise((res) => setTimeout(res, 50));
              const b1r = curB(), infR = curInf();
              const redoOk = /椭圆实色改/.test(b1r.content || '') && JSON.stringify(b1r.bgGeom) === baseGeom
                && !!infR.layer && infR.br === '50%' && infR.bodyText === '椭圆实色改';
              undo(); await new Promise((res) => setTimeout(res, 50));
              const b1b = curB(), infB = curInf();
              const backOk = b1b.content === baseContent && JSON.stringify(b1b.bgGeom) === baseGeom && !!infB.layer && infB.br === '50%' && infB.bodyText === '椭圆实色';
              tbgEditOk = beforeEditText && entered && outOk && undoOk && redoOk && backOk;
              tbgEditDbg = { beforeEditText, entered, outOk, undoOk, redoOk, backOk, body: (b1b.content || '').slice(-30) };
            } catch (_) {}
          }
          t('clip: text bgGeom inline edit — dblclick/beginTextEdit on unclipped body; input updates model.content only (bg/bgGeom/layer unchanged); Esc exits; single undo/redo restores text with ellipse layer preserved', tbgEditOk, JSON.stringify(tbgEditDbg).slice(0, 320));

          const tbgReadPay = (model) => {
            clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
            const el = tbgLive() && model && model.id ? tbgLive().querySelector(`.edit-block[data-bid="${model.id}"]`) : null;
            if (el) selectBlock(el);
            const pay = collectSelectionClipboardPayload();
            const str = pay ? copyPayloadStrings(pay) : { html: '', plain: '' };
            clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
            return { pay, str, it: pay && pay.items && pay.items[0] };
          };
          const tbgClipOnlyBg = (html, txt) => {
            const d = document.createElement('div'); d.innerHTML = html || '';
            const clipped = Array.from(d.querySelectorAll('*')).filter((el) => /clip-path|border-radius/.test(el.getAttribute('style') || ''));
            const leaves = Array.from(d.querySelectorAll('*')).filter((el) => (el.textContent || '').trim() === txt && el.children.length === 0);
            return clipped.length > 0 && clipped.every((el) => !(el.textContent || '').includes(txt))
              && leaves.length >= 1 && leaves.every((el) => {
                let p = el;
                while (p) { if (/clip-path/.test((p.getAttribute && p.getAttribute('style')) || '')) return false; p = p.parentElement; }
                return true;
              });
          };
          let tbgCopyOk = false, tbgCopyDbg = {};
          if (b1.id && b7.id && b9.id) {
            try {
              const p1 = tbgReadPay(b1), p7 = tbgReadPay(b7), p9 = tbgReadPay(b9);
              const it1 = p1.it || {}, it7 = p7.it || {}, it9 = p9.it || {};
              const polyD = 'clip-path:polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);';
              const polyQ = 'clip-path:polygon(0% 0%, 100% 0%, 100% 100%, 0% 60%);';
              const plainClean = (it, str, txt) => String(it.plain || '').trim() === txt && !/background|clip-path|border-radius|linear-gradient/.test(String(it.plain || ''))
                && String(str.plain || '').includes(txt) && !/clip-path|border-radius/.test(String(str.plain || ''));
              tbgCopyOk = !!(it1.kind === 'block' && it1.model && it1.model.bg === '#3366CC' && tbgEq(it1.model.bgGeom, { prst: 'ellipse' }) && it1.model.bgGeomW === 220 && it1.model.bgGeomH === 78
                  && !/background:|clip-path/.test(it1.model.content || '') && (it1.html || '').includes('background:#3366CC;border-radius:50%;') && tbgClipOnlyBg(it1.html, '椭圆实色')
                  && String(p1.str.html || '').startsWith('<!--lcdeck-clip:') && (p1.str.html || '').includes('background:#3366CC;border-radius:50%;') && plainClean(it1, p1.str, '椭圆实色'))
                && !!(it7.kind === 'block' && it7.model && it7.model.bg === '#F57C00' && tbgEq(it7.model.bgGeom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] })
                  && (it7.html || '').includes('background:#F57C00;' + polyD) && tbgClipOnlyBg(it7.html, '自定义实色') && (p7.str.html || '').includes(polyD) && plainClean(it7, p7.str, '自定义实色'))
                && !!(it9.kind === 'block' && it9.model && it9.model.bg === tbgCG && tbgEq(it9.model.bgGeom, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 60]] })
                  && (it9.html || '').includes(tbgCG) && (it9.html || '').includes(polyQ) && tbgClipOnlyBg(it9.html, '自定义渐变') && (p9.str.html || '').includes(polyQ) && plainClean(it9, p9.str, '自定义渐变'));
              tbgCopyDbg = { p1: [it1.kind, it1.model && it1.model.bgGeom, (it1.html || '').length], p7: [it7.kind, it7.model && it7.model.bgGeom, (it7.html || '').length], p9: [it9.kind, it9.model && it9.model.bg, (it9.html || '').length] };
              // keep payloads for object re-paste test below
              window.__tbgPays = { p1, p7, p9 };
            } catch (_) {}
          }
          t('clip: text bgGeom object copy — payload deep keeps bg/bgGeom/bgGeomW/H; item HTML and clip strings carry background layer clip/border-radius with text unclipped; plain text only (no CSS/geometry tokens)', tbgCopyOk, JSON.stringify(tbgCopyDbg).slice(0, 360));

          let tbgObjRePasteOk = false, tbgObjRePasteDbg = [];
          if (window.__tbgPays && b1.id && b7.id && b9.id) {
            try {
              const pays = window.__tbgPays;
              const cases = [
                { p: pays.p1, txt: '椭圆实色', geom: { prst: 'ellipse' }, poly: false, bg: '#3366CC' },
                { p: pays.p7, txt: '自定义实色', geom: { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] }, poly: true, bg: '#F57C00' },
                { p: pays.p9, txt: '自定义渐变', geom: { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 60]] }, poly: true, bg: tbgCG },
              ];
              let allOk = true;
              for (const c of cases) {
                const curBefore = (slideStoreBySid(sidB) || {}).blocks || [];
                const nb = curBefore.length, np = liveSlides().length;
                const beforeIds = new Set(curBefore.map((x) => x.id));
                const added = c.p.pay ? await doPasteParts({ html: c.p.str.html, plain: c.p.str.plain, payload: c.p.pay }) : 0;
                await new Promise((res) => setTimeout(res, 100));
                const cur = (slideStoreBySid(sidB) || {}).blocks || [];
                const addedB = cur.find((x) => !beforeIds.has(x.id));
                let ok = !!addedB && added >= 1 && liveSlides().length === np && cur.length === nb + added;
                let cp = '', br = '';
                if (ok) {
                  const elNow = tbgLive();
                  const be = elNow && elNow.querySelector(`.edit-block[data-bid="${addedB.id}"]`);
                  const body = be && be.querySelector('.eb-body');
                  const lay = be && be.querySelector(':scope > .eb-bgshape');
                  const inr = lay && lay.firstElementChild;
                  const cs = inr ? getComputedStyle(inr) : null;
                  cp = cs ? cs.clipPath || '' : ''; br = cs ? cs.borderTopLeftRadius || '' : '';
                  ok = tbgEq(addedB.bgGeom, c.geom) && addedB.bg === c.bg && addedB.bgGeomW === 220 && addedB.bgGeomH === 78
                    && !/background:|clip-path/.test(addedB.content || '') && !/NaN/.test(JSON.stringify(addedB))
                    && !!be && !!lay && !!body && body.innerText.trim() === c.txt
                    && getComputedStyle(body).clipPath === 'none' && body.style.position === 'relative'
                    && (c.poly ? /^polygon\(/.test(cp) : br === '50%')
                    && !/NaN/.test(elNow.innerHTML);
                }
                allOk = allOk && ok;
                undo(); await new Promise((res) => setTimeout(res, 60));
                const back = (slideStoreBySid(sidB) || {}).blocks || [];
                const elBack = tbgLive();
                const okUndo = back.length === nb && liveSlides().length === np && !!back.find((x) => x.id === b1.id) && !!back.find((x) => x.id === b7.id)
                  && !!elBack && !!elBack.querySelector(`.edit-block[data-bid="${b1.id}"] > .eb-bgshape`)
                  && !!elBack.querySelector(`.edit-block[data-bid="${b7.id}"] > .eb-bgshape`);
                allOk = allOk && okUndo;
                tbgObjRePasteDbg.push({ txt: c.txt, added: !!addedB, ok, undo: okUndo, cp: cp.slice(0, 26), br });
                clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
              }
              tbgObjRePasteOk = allOk;
            } catch (_) {}
          }
          t('clip: text bgGeom object re-paste — payload paste back preserves bg model + rendered .eb-bgshape ellipse/custom polygon + unclipped text; single undo per case restores original block count and existing layers', tbgObjRePasteOk, JSON.stringify(tbgObjRePasteDbg).slice(0, 360));

          let tbgSlideCopyOk = false, tbgSlideCopyDbg = {};
          let tbgSpB = null;
          if (tbgLive()) {
            try {
              const idx = liveSlides().indexOf(tbgLive());
              tbgSpB = buildCopiedSlidePayload(idx);
              const spStr = slidePayloadStrings(tbgSpB, tbgLive());
              const spBlocks = (tbgSpB && tbgSpB.blocks) || [];
              const sB1 = spBlocks.find((b) => b && b.bg === '#3366CC' && tbgEq(b.bgGeom, { prst: 'ellipse' })) || {};
              const sB7 = spBlocks.find((b) => b && b.bg === '#F57C00' && b.bgGeom && b.bgGeom.prst === 'custom') || {};
              const sB9 = spBlocks.find((b) => b && b.bg === tbgCG && b.bgGeom && b.bgGeom.prst === 'custom') || {};
              const sB12 = spBlocks.find((b) => b && b.bg === '#7C3AED' && b.bgGeom && b.bgGeom.prst === 'triangle') || {};
              const sB4 = spBlocks.find((b) => b && (b.content || '').includes('矩形实色对照')) || {};
              const sB16 = spBlocks.find((b) => b && (b.content || '').includes('图片优先')) || {};
              const off = String(spStr.office || ''), html = String(spStr.html || ''), plain = String(spStr.plain || '');
              tbgSlideCopyOk = !!tbgSpB && spBlocks.length === 17
                && !!sB1.id && sB1.bgGeomW === 220 && sB1.bgGeomH === 78 && tbgBare(sB1, '椭圆实色')
                && !!sB7.id && tbgEq(sB7.bgGeom, { prst: 'custom', pts: [[50, 0], [100, 50], [50, 100], [0, 50]] })
                && !!sB9.id && tbgEq(sB9.bgGeom, { prst: 'custom', pts: [[0, 0], [100, 0], [100, 100], [0, 60]] })
                && !!sB12.id && sB12.bgGeomW === 220 && sB12.bgGeomH === 78
                && !('bgGeom' in sB4) && !('bg' in sB4) && (sB4.content || '').includes('background:#EEEEEE;')
                && !!sB16.imgFill && tbgEq(sB16.imgFill.geom, { prst: 'ellipse' }) && !('bgGeom' in sB16)
                && off.length > 0 && !/NaN/.test(off)
                && off.includes('background:#3366CC;border-radius:50%;')
                && off.includes('background:#F57C00;') && off.includes('clip-path:polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);')
                && off.includes(tbgCG) && off.includes('clip-path:polygon(0% 0%, 100% 0%, 100% 100%, 0% 60%);')
                && off.includes('background:#2E7D32;') && off.includes('background:#6A1B9A;') && off.includes('background:#7C3AED;')
                && html.includes('lcdeck-slide:') && !/NaN/.test(html) && html.includes('background:#3366CC;border-radius:50%;')
                && plain.includes('椭圆实色') && plain.includes('自定义渐变') && !/clip-path|border-radius|linear-gradient/.test(plain)
                && !/NaN/.test(JSON.stringify(spBlocks));
              tbgSlideCopyDbg = { n: spBlocks.length, s1: !!sB1.id, s7: !!sB7.id, s9: !!sB9.id, s12: !!sB12.id, off: off.length, html: html.length, plain: plain.length };
            } catch (_) {}
          }
          t('clip: text bgGeom whole-slide copy — payload keeps all 17 models with bg/bgGeom/boxes (legacy no-geom controls unmodified); Office/HTML strings carry clipped background layers + text, plain only text; no NaN', tbgSlideCopyOk, JSON.stringify(tbgSlideCopyDbg).slice(0, 320));

          let tbgOfficeOk = false, tbgOfficeDbg = {};
          if (tbgLive()) {
            try {
              const off = buildOfficeSlideHtml(tbgLive()) || '';
              const od = new DOMParser().parseFromString(off, 'text/html');
              const wrap = od.body.firstElementChild;
              const allDivs = Array.from(od.querySelectorAll('div'));
              const clipLayers = allDivs.filter((d) => /clip-path:polygon\(|border-radius:/.test(d.getAttribute('style') || ''));
              const targetTexts = ['椭圆实色', '圆角实色', '三角实色', '椭圆渐变', '三角半透渐变', '自定义实色', '自定义渐变', '旋转椭圆', '翻转圆角', '组内三角', '坏图回退'];
              const clipHasText = clipLayers.some((d) => /(椭圆实色|自定义实色|自定义渐变|三角半透渐变|旋转椭圆|翻转圆角|组内三角|坏图回退)/.test(d.textContent || ''));
              const ancClip = (node) => { let p = node.parentElement; while (p) { if (/clip-path/.test((p.getAttribute && p.getAttribute('style')) || '')) return true; p = p.parentElement; } return false; };
              const textUnclipped = targetTexts.every((txt) => {
                const leaves = allDivs.filter((d) => (d.textContent || '').trim() === txt);
                return leaves.length >= 1 && leaves.every((d) => !/clip-path|border-radius/.test(d.getAttribute('style') || '') && !ancClip(d));
              });
              const occ = (s) => off.split(s).length - 1;
              tbgOfficeOk = !!wrap && wrap.style.width === '960pt' && wrap.style.height === '540pt'
                && !/NaN/.test(off) && !/&quot;|&#34;|&amp;quot/.test(off)
                && clipLayers.length >= 8 && !clipHasText && textUnclipped
                && targetTexts.every((t) => occ(t) === 1)
                && off.includes('background:#3366CC;border-radius:50%;')
                && off.includes('background:#2E7D32;border-radius:8.864% / 25.000%;')
                && off.includes('background:#6A1B9A;clip-path:polygon(50% 0%, 100% 100%, 0% 100%);')
                && off.includes('background:#F57C00;clip-path:polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);')
                && off.includes(tbgCG) && off.includes('linear-gradient(90deg, #FF0000 0%, #0000FF 100%)')
                && off.includes('rgba(255, 0, 0, 0.5)') && off.includes('rgba(0, 128, 0, 0.75)')
                && off.includes('rotate(30deg)') && off.includes('scaleX(-1)')
                && off.includes('background:#EEEEEE;') && off.includes('background:#22AA66;border-radius:50%;')
                && off.includes('background:#0EA5E9;border-radius:8.864% / 25.000%;');
              tbgOfficeDbg = { wrap: [wrap && wrap.style.width, wrap && wrap.style.height], clipLayers: clipLayers.length, clipHasText, textUnclipped, nan: /NaN/.test(off), len: off.length, occ: targetTexts.map((t) => occ(t)) };
            } catch (_) {}
          }
          t('clip: text bgGeom Office HTML — geometry/rgba gradient/rot/flip layers on background only; text appears once unclipped (no clip ancestor); legacy content backgrounds intact; no NaN/broken quotes', tbgOfficeOk, JSON.stringify(tbgOfficeDbg).slice(0, 360));

          let tbgSlideReOk = false, tbgSlideReDbg = {};
          if (tbgSpB) {
            try {
              const nBefore = liveSlides().length;
              const reSid = pasteSlidePayloadAsNewSlide(tbgSpB);
              await new Promise((r) => setTimeout(r, 100));
              const reEl = liveSlides().find((s) => sidOf(s) === reSid) || null;
              const reBlocks = reSid ? (slideStoreBySid(reSid).blocks || []) : [];
              const rb1 = reBlocks.find((b) => b && b.bg === '#3366CC' && tbgEq(b.bgGeom, { prst: 'ellipse' })) || {};
              const rb7 = reBlocks.find((b) => b && b.bg === '#F57C00' && b.bgGeom && b.bgGeom.prst === 'custom') || {};
              const rb9 = reBlocks.find((b) => b && b.bg === tbgCG && b.bgGeom && b.bgGeom.prst === 'custom') || {};
              const rb12 = reBlocks.find((b) => b && b.bg === '#7C3AED' && b.bgGeom && b.bgGeom.prst === 'triangle') || {};
              const rb4 = reBlocks.find((b) => b && (b.content || '').includes('矩形实色对照')) || {};
              let domOk = false;
              if (reEl) {
                const be = (b) => (b && b.id) ? reEl.querySelector(`.edit-block[data-bid="${b.id}"]`) : null;
                const lay = (b) => { const x = be(b); const l = x && x.querySelector(':scope > .eb-bgshape'); return l ? l.firstElementChild : null; };
                const l1 = lay(rb1), l7 = lay(rb7), l9 = lay(rb9), l12 = lay(rb12), b4e = be(rb4);
                const body1 = be(rb1) && be(rb1).querySelector('.eb-body');
                const b4body = b4e && b4e.querySelector('.eb-body'), b4in = b4body && b4body.querySelector('div');
                domOk = !!l1 && getComputedStyle(l1).borderTopLeftRadius === '50%'
                  && !!l7 && /^polygon\(/.test(getComputedStyle(l7).clipPath || '')
                  && !!l9 && /^polygon\(/.test(getComputedStyle(l9).clipPath || '') && /rgba\(46, 125, 50, 0\.75\)/.test(l9.getAttribute('style') || '')
                  && !!l12 && /^polygon\(/.test(getComputedStyle(l12).clipPath || '')
                  && !!b4e && !b4e.querySelector(':scope > .eb-bgshape') && /background:#EEEEEE;/.test((b4in && b4in.getAttribute('style')) || '')
                  && !!body1 && getComputedStyle(body1).clipPath === 'none' && body1.innerText.trim() === '椭圆实色'
                  && !/NaN/.test(reEl.innerHTML);
              }
              tbgSlideReOk = !!reSid && liveSlides().length === nBefore + 1 && reBlocks.length === 17
                && !!rb1.id && !!rb7.id && !!rb9.id && !!rb12.id && domOk && !/NaN/.test(JSON.stringify(reBlocks));
              undo(); await new Promise((r) => setTimeout(r, 60));
              const after1 = liveSlides().length === nBefore;
              undo(); await new Promise((r) => setTimeout(r, 60));
              const after2 = liveSlides().length === tbgN0;
              tbgSlideReOk = tbgSlideReOk && after1 && after2;
              tbgSlideReDbg = { re: !!reSid, n: reBlocks.length, rb1: !!rb1.id, dom: domOk, after1, after2 };
              clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
              showSlide(0);
            } catch (_) {}
          }
          t('clip: text bgGeom whole-slide re-paste — new page keeps 17 models + ellipse/custom gradient/triangle/group layers + legacy rect background; two undos restore baseline pages', tbgSlideReOk, JSON.stringify(tbgSlideReDbg).slice(0, 300));

          let tbgGuard = 0;
          while (liveSlides().length > tbgN0 && tbgGuard++ < 12) { undo(); await new Promise((r) => setTimeout(r, 50)); }
          t('clip: text bgGeom paste — undo history removes the pasted fixture page and restores baseline page count', liveSlides().length === tbgN0, `pages=${liveSlides().length} guards=${tbgGuard}`);
          showSlide(0);
        } catch (e) { t('clip: text bgGeom fixture selftest block', false, String(e)); }

        // — Cross-theme / cross-deck whole-slide clipboard: computed-style portable snapshot —
        //   Source payload records `theme` + `portable`; target theme mismatch rebuilds an editable
        //   page via pasteShapeListAsNewSlide (flow padding=0/fit=1/zoom empty; fixed stage-frame),
        //   preserving title/notes/free blocks/bgGeom/imgFill/rot/flip/fixed h. Legacy (no theme)
        //   and same-theme payloads keep the old exact HTML path.
        try {
          const ctCurTheme = document.documentElement.dataset.theme || '';
          const ctOtherTheme = ctCurTheme === 'thu-ppt' ? 'atlas' : 'thu-ppt';
          const ctPrevSlideClip = clipboardSlidePayload;
          const ctPrevClipModel = clipboardModel;
          const ctPrevLastCopy = lastClipCopy;
          const ctTick = (ms) => new Promise((r) => setTimeout(r, ms || 60));
          const ctLineCount = (root) => {
            if (!root) return 0;
            try {
              const range = document.createRange(); range.selectNodeContents(root);
              const rects = Array.from(range.getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5).sort((a, b) => a.top - b.top);
              let lines = 0, curBottom = -Infinity;
              rects.forEach((x) => {
                if (x.top >= curBottom - 1) { lines++; curBottom = x.bottom; }
                else curBottom = Math.max(curBottom, x.bottom);
              });
              return Math.max(1, lines);
            } catch (_) { return 0; }
          };
          const ctTextMetric = (root) => {
            if (!root) return { fs: 0, lh: 0, lines: 0 };
            try {
              const cs = getComputedStyle(root);
              const r = root.getBoundingClientRect();
              const sc = (root.offsetWidth > 0.5 && r.width > 0.5) ? (r.width / root.offsetWidth) : 1;
              const fs = parseFloat(cs.fontSize) || 0;
              const lhRaw = parseFloat(cs.lineHeight);
              let topsDbg = [];
              try { const rr = document.createRange(); rr.selectNodeContents(root); topsDbg = Array.from(rr.getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5).map((x) => [Math.round(x.left), Math.round(x.top), Math.round(x.width), Math.round(x.height)]); } catch (_) {}
              return { fs: fs * sc, lh: (fs > 0 && isFinite(lhRaw) && lhRaw > 0) ? (lhRaw / fs) : 0, lines: ctLineCount(root), rw: +r.width.toFixed(1), ow: root.offsetWidth, cw: root.clientWidth, sw: root.scrollWidth, tops: topsDbg };
            } catch (_) { return { fs: 0, lh: 0, lines: 0 }; }
          };
          const ctBlockTextRoot = (slide, block) => {
            const el = slide && block && block.id ? slide.querySelector(`.edit-block[data-bid="${CSS.escape(block.id)}"]`) : null;
            const body = el ? el.querySelector(':scope > .eb-body') : null;
            return body ? (body.firstElementChild || body) : (el || null);
          };
          const ctCv = document.createElement('canvas'); ctCv.width = 8; ctCv.height = 4;
          const ctCx = ctCv.getContext('2d');
          ctCx.fillStyle = '#DC1E1E'; ctCx.fillRect(0, 0, 4, 2);
          ctCx.fillStyle = '#1EAA3C'; ctCx.fillRect(4, 0, 4, 2);
          ctCx.fillStyle = '#1E46DC'; ctCx.fillRect(0, 2, 4, 2);
          ctCx.fillStyle = '#F0C81E'; ctCx.fillRect(4, 2, 4, 2);
          const ctPng = ctCv.toDataURL('image/png');
          const ctSrcSid = '__ct_src_slide';
          const ctSrcHtml = `<section class="slide" data-sid="${ctSrcSid}" data-title="跨主题源页" style="padding:0;background:linear-gradient(120deg, rgba(10, 40, 90, 0.9), rgba(220, 90, 30, 0.7));">`
            + `<div class="ct-fill" style="position:absolute;left:40px;top:30px;width:180px;height:100px;background:rgba(102, 8, 116, 0.75);border-radius:24px;clip-path:polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);"></div>`
            + `<div class="ct-title" style="position:absolute;left:30px;top:150px;width:600px;height:52px;font-size:36px;line-height:1.2;font-weight:700;color:rgb(18, 18, 18);">跨主题标题字体保真不得放大换行</div>`
            + `<ul class="ct-list" style="position:absolute;left:36px;top:220px;width:420px;margin:0;padding-left:28px;font-size:20px;color:rgb(30, 30, 30);"><li>列表一</li><li style="background:rgba(240, 200, 30, 0.5);">列表二</li></ul>`
            + `<table class="ct-table" style="position:absolute;left:36px;top:310px;width:340px;border-collapse:collapse;font-size:14px;color:#111;"><tr><th style="border:1px solid #333;background:#eef;padding:4px;">列A</th><th style="border:1px solid #333;padding:4px;">列B</th></tr><tr><td style="border:1px solid #333;padding:4px;">值1</td><td style="border:1px solid #333;padding:4px;">值2</td></tr></table>`
            + `<img class="ct-img" src="${ctPng}" style="position:absolute;left:420px;top:60px;width:80px;height:50px;object-fit:contain;">`
            + `<div class="ct-card" style="position:absolute;left:420px;top:240px;width:360px;height:74px;background:linear-gradient(90deg, rgba(10, 120, 120, 0.8), rgba(20, 200, 100, 0.25));border-radius:18px;font-size:22px;color:#fff;padding:8px;">渐变圆角段落</div>`
            + `<aside class="notes"><div class="notes-body"><p>跨主题备注</p></div></aside>`
            + `</section>`;
          const ctSrcNode = nodeFromHTML(ctSrcHtml);
          const ctAnchor = slideAnchor();
          document.body.insertBefore(ctSrcNode, ctAnchor);
          const ctStSrc = slideStoreBySid(ctSrcSid);
          ctStSrc.title = '跨主题源页';
          ctStSrc.layout = 'two-cols';
          ctStSrc.knobs = { accent: '#123456' };
          const ctMk = (m) => { ctStSrc.blocks.push(m); renderBlock(ctSrcNode, ctSrcSid, m); return m; };
          const ctBGeom = ctMk({ id: nextId(), type: 'html', content: '<p>几何底自由块</p>', x: 40, y: 420, w: 220, h: 70, bg: 'rgba(10, 30, 120, 0.65)', bgGeom: { prst: 'ellipse' }, bgGeomW: 220, bgGeomH: 70, rot: 15 });
          const ctBImg = ctMk({ id: nextId(), type: 'image', src: ctPng, x: 300, y: 420, w: 120, h: 70, flipH: true });
          const ctBFill = ctMk({ id: nextId(), type: 'html', content: '<p>图片底自由块</p>', x: 460, y: 420, w: 220, h: 70, imgFill: { src: ctPng, geom: { prst: 'roundRect', adj: 25000 } }, imgFillW: 220, imgFillH: 70 });
          showSlide(liveSlides().indexOf(ctSrcNode));
          await ctTick(80);
          const ctSrcTitleMetric = ctTextMetric(ctSrcNode.querySelector('.ct-title'));
          const ctSrcListMetric = ctTextMetric(ctSrcNode.querySelector('.ct-list'));
          const ctSrcFillEl = ctSrcNode.querySelector('.ct-fill');
          const ctSrcCardEl = ctSrcNode.querySelector('.ct-card');
          const ctFillGeomExp = lcPortableGeomFromEl(ctSrcFillEl, getComputedStyle(ctSrcFillEl), ctSrcFillEl.offsetWidth, ctSrcFillEl.offsetHeight) || {};
          const ctCardGeomExp = lcPortableGeomFromEl(ctSrcCardEl, getComputedStyle(ctSrcCardEl), ctSrcCardEl.offsetWidth, ctSrcCardEl.offsetHeight) || {};
          const ctPayload = buildCopiedSlidePayload(liveSlides().indexOf(ctSrcNode));
          const ctPs = (ctPayload && ctPayload.portable) || {};
          const ctShapes = Array.isArray(ctPs.shapes) ? ctPs.shapes : [];
          const ctTxt = ctShapes.filter((s) => s.kind === 'text');
          const ctFills = ctShapes.filter((s) => s.kind === 'fill');
          const ctTables = ctShapes.filter((s) => s.kind === 'table');
          const ctImgs = ctShapes.filter((s) => s.kind === 'img');
          const ctTitleS = ctTxt.find((s) => (s.text || '').includes('跨主题标题')) || {};
          const ctListS = ctTxt.find((s) => (s.text || '').includes('列表一')) || {};
          const ctCardS = ctTxt.find((s) => (s.text || '').includes('渐变圆角段落')) || {};
          const ctFillS = ctFills.find((s) => /102,\s*8,\s*116/.test(s.bg || '')) || {};
          const ctImgS = ctImgs.find((s) => /^data:image\/png;base64,/.test(s.src || '')) || {};
          const ctTableS = ctTables.find((s) => (s.html || '').includes('列A')) || {};
          const ctGeomS = ctTxt.find((s) => (s.text || '').includes('几何底自由块')) || {};
          const ctImgBlkS = ctImgs.find((s) => s.flipH === true) || {};
          const ctFillBlkS = ctTxt.find((s) => (s.text || '').includes('图片底自由块')) || {};
          const ctSnapshotNativeOk = !!ctPayload && ctPayload.theme === ctCurTheme
            && ctPs.srcW === 960 && ctPs.srcH === 540 && /gradient\(/.test(ctPs.bg || '')
            && !!ctTitleS.html && !!ctListS.html && /<ul/i.test(ctListS.html) && /<li/i.test(ctListS.html)
            && !!ctTableS.html && /<table/i.test(ctTableS.html) && /列A/.test(ctTableS.html) && /值2/.test(ctTableS.html)
            && !!ctImgS.src && !!ctFillS.bg && !!ctFillS.geom && ctFillS.geom.prst === 'css' && /(?:clip-path|border-radius)/.test(ctFillS.geom.css || '')
            && !!ctFillGeomExp.css && ctFillS.geom.css === ctFillGeomExp.css && /border-radius:13\.333% \/ 24%/.test(ctFillGeomExp.css || '')
            && /gradient\(/.test(ctCardS.bg || '') && !!ctCardS.bgGeom && ctCardS.bgGeom.prst === 'css'
            && !!ctCardGeomExp.css && ctCardS.bgGeom.css === ctCardGeomExp.css && /border-radius:/.test(ctCardGeomExp.css || '')
            && /跨主题备注/.test(ctPs.notes || '') && ctShapes.length >= 6 && ctShapes.every((s) => s.fixedH === true)
            && !/NaN/.test(JSON.stringify(ctPs)) && !/eb-handle|data-editor-chrome/.test(JSON.stringify(ctPs));
          t('clip: cross-theme snapshot — payload records source theme + 960×540 computed portable shapes (title/list/table/img/fill/gradient/bg/notes/fixed h, no NaN/editor chrome)',
            ctSnapshotNativeOk, JSON.stringify({ n: ctShapes.length, kinds: ctShapes.reduce((m, s) => { m[s.kind] = (m[s.kind] || 0) + 1; return m; }, {}), bg: !!ctPs.bg, notes: /跨主题备注/.test(ctPs.notes || '') }).slice(0, 260));
          const ctSnapshotFreeOk = !!ctGeomS.bgGeom && ctGeomS.bgGeom.prst === 'ellipse' && ctGeomS.rot === 15
            && /rgba\(10,\s*30,\s*120/.test(ctGeomS.bg || '')
            && !!ctImgBlkS.src && ctImgBlkS.flipH === true && ctImgBlkS.fixedH === true
            && !!ctFillBlkS.imgFill && ctFillBlkS.imgFill.geom && ctFillBlkS.imgFill.geom.prst === 'roundRect' && ctFillBlkS.fixedH === true;
          t('clip: cross-theme snapshot — overlay free blocks keep image/bgGeom/imgFill/rot/flip/fixed h and are separate from native shapes',
            ctSnapshotFreeOk, JSON.stringify({ geom: ctGeomS.bgGeom && ctGeomS.bgGeom.prst, rot: ctGeomS.rot, bg: ctGeomS.bg, img: !!ctImgBlkS.src, flip: ctImgBlkS.flipH, imgFix: ctImgBlkS.fixedH, fill: ctFillBlkS.imgFill && ctFillBlkS.imgFill.geom && ctFillBlkS.imgFill.geom.prst, fillFix: ctFillBlkS.fixedH, all: ctShapes.map((s) => [s.kind, (s.text || '').slice(0, 6), s.rot || 0, !!s.flipH]) }).slice(0, 360));

          const ctStrings = slidePayloadStrings(ctPayload, ctSrcNode) || {};
          const ctMkPayload = parseLcSlideMarker(ctStrings.html || '');
          const ctOffice = ctStrings.office || '';
          const ctPlain = ctStrings.plain || '';
          const ctCopyStringsOk = !!ctMkPayload && ctMkPayload.theme === ctCurTheme && !!ctMkPayload.portable
            && Array.isArray(ctMkPayload.portable.shapes) && ctMkPayload.portable.shapes.length === ctShapes.length
            && /lcdeck-slide:/.test(ctStrings.html || '') && /data-lc-slide-clip/.test(ctStrings.html || '')
            && ctOffice.length > 0 && !/NaN/.test(ctOffice) && !/&quot;|&#34;|&amp;quot/.test(ctOffice)
            && /跨主题标题/.test(ctOffice) && /列表一/.test(ctOffice) && /列A/.test(ctOffice)
            && /跨主题标题/.test(ctPlain) && !/bgGeom|portable|fsPt|srcW|fromTheme/.test(ctPlain);
          t('clip: cross-theme payload strings — marker + Office HTML keep computed shapes/theme, plain text carries no geometry metadata, no NaN/broken quotes',
            ctCopyStringsOk, JSON.stringify({ marker: !!ctMkPayload, officeLen: ctOffice.length, plainLen: ctPlain.length, portable: ctMkPayload && ctMkPayload.portable && ctMkPayload.portable.shapes && ctMkPayload.portable.shapes.length }).slice(0, 240));

          let ctSyncCopyOk = false, ctSyncCopyDbg = {};
          try {
            clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
            const dt = new DataTransfer();
            const ev = new Event('copy', { bubbles: true, cancelable: true });
            Object.defineProperty(ev, 'clipboardData', { value: dt });
            document.dispatchEvent(ev);
            const dtHtml = dt.getData('text/html') || '';
            const dtMime = dt.getData(LC_CLIP_MIME_SLIDE) || '';
            let mp = null; try { mp = JSON.parse(dtMime); } catch (_) {}
            const mkp = parseLcSlideMarker(dtHtml);
            ctSyncCopyOk = !!mkp && mkp.theme === ctCurTheme && !!mkp.portable && Array.isArray(mkp.portable.shapes)
              && mkp.portable.shapes.length === ctShapes.length
              && !!mp && mp.theme === ctCurTheme && !!mp.portable && Array.isArray(mp.portable.shapes)
              && mp.portable.shapes.length === ctShapes.length && /lcdeck-slide:/.test(dtHtml);
            ctSyncCopyDbg = { marker: !!mkp, mime: !!mp, n: mkp && mkp.portable && mkp.portable.shapes && mkp.portable.shapes.length, htmlLen: dtHtml.length };
          } catch (e) { ctSyncCopyDbg = { err: String(e && e.message || e) }; }
          t('clip: cross-theme sync copy event — text/html marker, text/plain and custom MIME all carry theme + portable snapshot',
            ctSyncCopyOk, JSON.stringify(ctSyncCopyDbg).slice(0, 220));

          let ctAsyncCopyOk = true, ctAsyncCopyDbg = {};
          try {
            if (typeof ClipboardItem !== 'undefined' && navigator.clipboard) {
              const ctOrigClip = navigator.clipboard;
              const ctCap = {};
              try {
                Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
                  write: async (items) => {
                    const it = items && items[0];
                    if (!it) throw new Error('no clipboard item');
                    try { ctCap.html = await (await it.getType('text/html')).text(); } catch (_) {}
                    try { ctCap.mime = await (await it.getType(LC_CLIP_MIME_SLIDE)).text(); } catch (_) {}
                  },
                } });
                const ctOkCopy = await copySlideToClipboard(liveSlides().indexOf(ctSrcNode));
                const ctMkp = parseLcSlideMarker(ctCap.html || '');
                let ctMp = null; try { ctMp = JSON.parse(ctCap.mime || 'null'); } catch (_) {}
                const ctVia = lastClipCopy && lastClipCopy.via;
                ctAsyncCopyOk = ctOkCopy === true && !!ctMkp && ctMkp.theme === ctCurTheme
                  && !!ctMkp.portable && Array.isArray(ctMkp.portable.shapes)
                  && ctMkp.portable.shapes.length === ctShapes.length
                  && (ctVia !== 'async+mime' || (!!ctMp && ctMp.theme === ctCurTheme && !!ctMp.portable && Array.isArray(ctMp.portable.shapes)));
                ctAsyncCopyDbg = { ok: ctOkCopy, via: ctVia, marker: !!ctMkp, mime: !!ctMp, n: ctMkp && ctMkp.portable && ctMkp.portable.shapes && ctMkp.portable.shapes.length };
              } finally {
                try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: ctOrigClip }); } catch (_) {}
              }
            } else { ctAsyncCopyDbg = { skipped: 'no ClipboardItem/navigator.clipboard' }; }
          } catch (e) { ctAsyncCopyOk = false; ctAsyncCopyDbg = { err: String(e && e.message || e) }; }
          t('clip: cross-theme async copySlideToClipboard — ClipboardItem text/html + custom MIME (when supported) carry theme + portable snapshot; Office HTML intact',
            ctAsyncCopyOk, JSON.stringify(ctAsyncCopyDbg).slice(0, 220));
          clipboardSlidePayload = ctPrevSlideClip;
          clipboardModel = ctPrevClipModel;
          lastClipCopy = ctPrevLastCopy;

          // Remove the synthetic source page before measuring/pasting target pages.
          ctSrcNode.remove(); delete store.slides[ctSrcSid];
          showSlide(0); await ctTick(80);
          const ctBaseN = liveSlides().length;
          const ctTargetFixed = isFixedStageDeck();
          const ctCrossPayload = JSON.parse(JSON.stringify(ctPayload));
          ctCrossPayload.theme = ctOtherTheme;
          const ctNewSid = pasteSlidePayloadAsNewSlide(ctCrossPayload);
          await ctTick(100);
          const ctNewSlide = liveSlides().find((s) => sidOf(s) === ctNewSid) || null;
          const ctStNew = ctNewSid ? slideStoreBySid(ctNewSid) : {};
          const ctBlocks = ctStNew.blocks || [];
          const ctNewIdx = liveSlides().findIndex((s) => sidOf(s) === ctNewSid);
          const ctHasFrame = !!(ctNewSlide && ctNewSlide.querySelector('.stage-frame'));
          const ctHasCanvas = !!(ctNewSlide && ctNewSlide.querySelector('.stage-canvas'));
          const ctLayoutSupported = lcTargetDeckSupportsLayout('two-cols');
          const ctKnobsSupported = lcTargetDeckSupportsKnobs();
          const ctSkeletonOk = !!ctNewSid && liveSlides().length === ctBaseN + 1 && !!ctNewSlide
            && ctNewSlide.classList.contains('lc-imported-slide') && ctNewSlide.dataset.lcPageFit === '1'
            && ctNewSlide.style.zoom === ''
            && (ctTargetFixed
              ? (ctHasFrame && ctHasCanvas && !ctNewSlide.style.padding)
              : (!ctHasFrame && !ctHasCanvas && !ctNewSlide.classList.contains('thu-slide') && ctNewSlide.style.padding === '0px'))
            && !/NaN/.test(ctNewSlide.innerHTML || '');
          t('clip: cross-theme paste — target theme mismatch rebuilds a normalized editable page (flow: no thu-slide/stage-frame, padding=0/fit=1/zoom empty; fixed: stage-frame/stage-canvas), no NaN',
            ctSkeletonOk, JSON.stringify({ fixed: ctTargetFixed, cls: ctNewSlide && ctNewSlide.className, frame: ctHasFrame, canvas: ctHasCanvas, pad: ctNewSlide && ctNewSlide.style.padding, fit: ctNewSlide && ctNewSlide.dataset.lcPageFit, zoom: ctNewSlide && ctNewSlide.style.zoom }).slice(0, 260));

          const ctNBgGeom = ctBlocks.find((b) => (b.content || '').includes('几何底自由块')) || {};
          const ctNImg = ctBlocks.find((b) => (b.content || '').includes('<img') && b.flipH === true) || {};
          const ctNImgFill = ctBlocks.find((b) => b.imgFill && b.imgFill.geom && b.imgFill.geom.prst === 'roundRect' && (b.content || '').includes('图片底自由块')) || {};
          const ctNFill = ctBlocks.find((b) => (b.content || '').includes('102, 8, 116') && /polygon|clip-path/.test(b.content || '')) || {};
          const ctNCard = ctBlocks.find((b) => b.bgGeom && b.bg && /gradient\(/.test(b.bg) && (b.content || '').includes('渐变圆角段落')) || {};
          const ctNTable = ctBlocks.find((b) => (b.content || '').includes('<table') && (b.content || '').includes('列A')) || {};
          const ctNTitle = ctBlocks.find((b) => (b.content || '').includes('跨主题标题')) || {};
          const ctNotesOk = !!(ctStNew.notes && String(ctStNew.notes.text || '').includes('跨主题备注'));
          const ctTitleOk = !!ctNewSlide && ctNewSlide.dataset.title === ctPayload.title && ctStNew.title === ctPayload.title;
          const ctCardEl = ctNewSlide && ctNCard.id ? ctNewSlide.querySelector(`.edit-block[data-bid="${ctNCard.id}"]`) : null;
          const ctCardBg = ctCardEl && ctCardEl.querySelector(':scope > .eb-bgshape');
          const ctCardBody = ctCardEl && ctCardEl.querySelector(':scope > .eb-body');
          const ctCardBgOk = !!(ctCardBg && ctCardBg.firstElementChild && ctCardBody
            && /radius|polygon/.test(ctCardBg.innerHTML || '')
            && getComputedStyle(ctCardBg.firstElementChild).borderTopLeftRadius !== '0px'
            && (getComputedStyle(ctCardBody).clipPath === 'none' || !getComputedStyle(ctCardBody).clipPath));
          const ctContentOk = !!ctNewSlide && ctBlocks.length === ctShapes.length && ctBlocks.length >= 8
            && !!ctNBgGeom.id && ctNBgGeom.bgGeom && ctNBgGeom.bgGeom.prst === 'ellipse' && ctNBgGeom.rot === 15
            && /rgba\(10,\s*30,\s*120/.test(ctNBgGeom.bg || '') && ctNBgGeom.h > 0
            && !!ctNImg.id && ctNImg.flipH === true && ctNImg.h > 0
            && !!ctNImgFill.id && ctNImgFill.imgFill && ctNImgFill.imgFill.geom && ctNImgFill.imgFill.geom.prst === 'roundRect' && ctNImgFill.h > 0 && ctNCard.h > 0
            && !!ctNTable.id && !!ctNTitle.id && !!ctNFill.id && !!ctNCard.id && ctCardBgOk
            && ctTitleOk && ctNotesOk
            && ctNewSlide.querySelectorAll('.edit-block').length === ctBlocks.length
            && !/bgGeom|portable|srcW|fromTheme|fsPt/.test(ctNewSlide.innerText || '')
            && !/NaN/.test(JSON.stringify(ctBlocks));
          t('clip: cross-theme paste — preserves title/notes, text/list/table/img/fill/gradient clipping layers, free-block bgGeom/imgFill/rot/flip/fixed h; metadata never leaks into innerText; all blocks editable',
            ctContentOk, JSON.stringify({ n: ctBlocks.length, exp: ctShapes.length, title: ctTitleOk, notes: ctNotesOk, bg: !!ctNBgGeom.id, img: !!ctNImg.id, imgFill: !!ctNImgFill.id, fill: !!ctNFill.id, card: !!ctNCard.id, cardBg: ctCardBgOk, editable: ctNewSlide && ctNewSlide.querySelectorAll('.edit-block').length }).slice(0, 300));

          const ctNList = ctBlocks.find((b) => (b.content || '').includes('列表一')) || {};
          const ctTgtTitleMetric = ctTextMetric(ctBlockTextRoot(ctNewSlide, ctNTitle));
          const ctTgtListMetric = ctTextMetric(ctBlockTextRoot(ctNewSlide, ctNList));
          const ctTitleFontRatio = ctSrcTitleMetric.fs > 0 ? (ctTgtTitleMetric.fs / ctSrcTitleMetric.fs) : 0;
          const ctListFontRatio = ctSrcListMetric.fs > 0 ? (ctTgtListMetric.fs / ctSrcListMetric.fs) : 0;
          const ctFontOk = !!ctNTitle.id && !!ctNList.id && ctSrcTitleMetric.fs > 4 && ctSrcListMetric.fs > 4
            && ctTgtTitleMetric.fs > 4 && ctTgtListMetric.fs > 4
            && Math.abs(ctTitleFontRatio - 1) <= 0.15 && Math.abs(ctListFontRatio - 1) <= 0.15
            && Math.abs(ctTgtTitleMetric.lh - ctSrcTitleMetric.lh) <= 0.08
            && ctTgtTitleMetric.lines === ctSrcTitleMetric.lines && ctTgtTitleMetric.lines === 1;
          t('clip: cross-theme paste — target screen font-size within ±15% (title/list), title line-height ratio preserved; single-line title does not wrap',
            ctFontOk, JSON.stringify({ srcTitle: ctSrcTitleMetric, tgtTitle: ctTgtTitleMetric, titleRatio: +ctTitleFontRatio.toFixed(3), srcList: ctSrcListMetric, tgtList: ctTgtListMetric, listRatio: +ctListFontRatio.toFixed(3), fixed: ctTargetFixed }).slice(0, 330));

          const ctMetaOk = ctNewSlide && ((ctLayoutSupported && ctNewSlide.classList.contains('layout-two-cols') && ctStNew.layout === 'two-cols')
              || (!ctLayoutSupported && !ctNewSlide.classList.contains('layout-two-cols') && !ctStNew.layout))
            && ((ctKnobsSupported && ctStNew.knobs && ctStNew.knobs.accent === '#123456') || (!ctKnobsSupported && !ctStNew.knobs));
          t('clip: cross-theme paste — source layout/knobs applied only when the target deck supports them (fixed-stage target not polluted)',
            ctMetaOk, JSON.stringify({ layoutSupported: ctLayoutSupported, knobsSupported: ctKnobsSupported, layout: ctStNew.layout, cls: ctNewSlide && ctNewSlide.className, knobs: ctStNew.knobs }).slice(0, 240));

          const ctLp = lastClipPaste || {};
          const ctDiagOk = ctLp.kind === 'lc-slide' && ctLp.portable === true && ctLp.fromTheme === ctOtherTheme && ctLp.sid === ctNewSid && ctLp.blocks === ctBlocks.length;
          t('clip: cross-theme paste — lastClipPaste keeps kind=lc-slide plus portable/fromTheme diagnostics; toast keeps editable + undo',
            ctDiagOk, JSON.stringify({ kind: ctLp.kind, portable: ctLp.portable, from: ctLp.fromTheme, blocks: ctLp.blocks }).slice(0, 200));

          undo(); await ctTick(80);
          const ctUndoN = liveSlides().length;
          redo(); await ctTick(120);
          const ctRedoN = liveSlides().length;
          const ctRedoSlide = liveSlides().find((s) => sidOf(s) === ctNewSid) || null;
          const ctUndoRedoOk = ctUndoN === ctBaseN && ctRedoN === ctBaseN + 1 && !!ctRedoSlide
            && ((slideStoreBySid(ctNewSid).blocks || []).length === ctBlocks.length);
          t('clip: cross-theme paste — one undo restores page count/state; one redo restores the normalized page and its blocks',
            ctUndoRedoOk, JSON.stringify({ base: ctBaseN, undo: ctUndoN, redo: ctRedoN, blocks: ctRedoSlide ? (slideStoreBySid(ctNewSid).blocks || []).length : -1 }).slice(0, 200));

          // Portable page re-copy: snapshot the normalized target page and paste across themes again.
          let ctRecopyOk = false, ctRecopyDbg = {};
          let ctRecFontOk = false, ctRecFontDbg = {};
          try {
            const ctRecIdx = liveSlides().findIndex((s) => sidOf(s) === ctNewSid);
            const ctP2 = ctRecIdx >= 0 ? buildCopiedSlidePayload(ctRecIdx) : null;
            const ctP2e = ctP2 ? JSON.parse(JSON.stringify(ctP2)) : null;
            if (ctP2e) ctP2e.theme = '__ct_portable_again__';
            const ctSid2 = ctP2e ? pasteSlidePayloadAsNewSlide(ctP2e) : null;
            await ctTick(100);
            const ctSl2 = liveSlides().find((s) => sidOf(s) === ctSid2) || null;
            const ctB2 = ctSid2 ? (slideStoreBySid(ctSid2).blocks || []) : [];
            const ctP2Shapes = ctP2 && ctP2.portable && ctP2.portable.shapes || [];
            const ctGeom2 = ctB2.find((b) => b.bgGeom && b.bgGeom.prst === 'ellipse') || {};
            const ctImgFill2 = ctB2.find((b) => b.imgFill && b.imgFill.geom && b.imgFill.geom.prst === 'roundRect') || {};
            const ctFlip2 = ctB2.find((b) => b.flipH === true) || {};
            const ctFill2 = ctB2.find((b) => (b.content || '').includes('102, 8, 116') && /polygon|clip-path/.test(b.content || '')) || {};
            const ctP2FillS = ctP2Shapes.find((s) => s.kind === 'fill' && /102, 8, 116/.test(s.bg || '')) || {};
            const ctTitle2 = ctB2.find((b) => (b.content || '').includes('跨主题标题')) || {};
            const ctList2 = ctB2.find((b) => (b.content || '').includes('列表一')) || {};
            const ctRecTitleMetric = ctTextMetric(ctBlockTextRoot(ctSl2, ctTitle2));
            const ctRecListMetric = ctTextMetric(ctBlockTextRoot(ctSl2, ctList2));
            const ctRecTitleRatio = ctTgtTitleMetric.fs > 0 ? (ctRecTitleMetric.fs / ctTgtTitleMetric.fs) : 0;
            const ctRecSrcRatio = ctSrcTitleMetric.fs > 0 ? (ctRecTitleMetric.fs / ctSrcTitleMetric.fs) : 0;
            const ctRecListRatio = ctTgtListMetric.fs > 0 ? (ctRecListMetric.fs / ctTgtListMetric.fs) : 0;
            ctRecFontOk = !!ctTitle2.id && !!ctList2.id && ctTgtTitleMetric.fs > 4 && ctRecTitleMetric.fs > 4
              && Math.abs(ctRecTitleRatio - 1) <= 0.15 && Math.abs(ctRecSrcRatio - 1) <= 0.15 && Math.abs(ctRecListRatio - 1) <= 0.15
              && Math.abs(ctRecTitleMetric.lh - ctTgtTitleMetric.lh) <= 0.08
              && ctRecTitleMetric.lines === ctTgtTitleMetric.lines && ctRecTitleMetric.lines === 1;
            ctRecFontDbg = { srcTitle: ctSrcTitleMetric, tgtTitle: ctTgtTitleMetric, recTitle: ctRecTitleMetric, recRatio: +ctRecTitleRatio.toFixed(3), recSrcRatio: +ctRecSrcRatio.toFixed(3), recListRatio: +ctRecListRatio.toFixed(3), recHtml: String(ctTitle2.content || '').slice(0, 520) };
            const ctNotes2 = ctSid2 && slideStoreBySid(ctSid2).notes && String(slideStoreBySid(ctSid2).notes.text || '').includes('跨主题备注');
            ctRecopyOk = !!ctSid2 && liveSlides().length === ctBaseN + 2 && !!ctSl2
              && ctB2.length === ctBlocks.length && ctP2Shapes.length === ctBlocks.length
              && ctP2Shapes.some((s) => s.kind === 'fill' && /102, 8, 116/.test(s.bg || ''))
              && !!ctP2FillS.geom && /13\.333%/.test(ctP2FillS.geom.css || '') && /24%/.test(ctP2FillS.geom.css || '')
              && !!ctGeom2.id && ctGeom2.rot === 15 && !!ctImgFill2.id && !!ctFlip2.id && !!ctFill2.id && ctNotes2
              && ctSl2.dataset.lcPageFit === '1' && !/NaN/.test(ctSl2.innerHTML || '');
            ctRecopyDbg = { sid: !!ctSid2, pages: liveSlides().length - ctBaseN, blocks: ctB2.length, expBlocks: ctBlocks.length, shapes: ctP2Shapes.length, fill: !!ctFill2.id, fillGeom: ctP2FillS.geom && ctP2FillS.geom.css, geom: !!ctGeom2.id, rot: ctGeom2.rot, imgFill: !!ctImgFill2.id, flip: !!ctFlip2.id, notes: ctNotes2, fit: ctSl2 && ctSl2.dataset.lcPageFit, nan: ctSl2 && /NaN/.test(ctSl2.innerHTML || '') };
            undo(); await ctTick(80);
            undo(); await ctTick(80);
            ctRecopyOk = ctRecopyOk && liveSlides().length === ctBaseN;
          } catch (e) { ctRecopyDbg = { err: String(e && e.message || e) }; }
          t('clip: cross-theme portable page re-copy — normalized page snapshots its free blocks, pastes again across themes with bgGeom/imgFill/flip/notes intact; two undos restore baseline',
            ctRecopyOk, JSON.stringify(ctRecopyDbg).slice(0, 260));
          t('clip: cross-theme portable page re-copy — screen font-size/line-height/wrap stay within ±15% of the first normalized page and original source (title/list), title remains one line',
            ctRecFontOk, JSON.stringify(ctRecFontDbg).slice(0, 1000));

          // Legacy payload (no theme field) and same-theme payload must keep the exact old HTML path,
          // ignoring portable even if a portable block would otherwise render.
          const ctOldPayload = (themeVal, marker) => {
            const p = {
              __lcDeckClipboard: 2, kind: 'slide', v: 1, title: marker + '页', layout: '', knobs: null, notes: null,
              html: `<section class="slide lc-${marker}-slide" data-title="${marker}页"><p class="${marker}-marker" style="position:absolute;left:24px;top:24px">${marker}_OK</p></section>`,
              blocks: [], plain: marker + '_OK',
              portable: { srcW: 960, srcH: 540, shapes: [{ kind: 'text', x: 0, y: 0, w: 10, h: 10, fixedH: true, text: 'SHOULD_NOT_RENDER_' + marker, html: 'SHOULD_NOT_RENDER_' + marker }] },
            };
            if (themeVal !== undefined) p.theme = themeVal;
            return p;
          };
          let ctLegacyOk = false, ctSameOk = false, ctOldDbg = {};
          try {
            const ctLpOld = ctOldPayload(undefined, 'legacy');
            const ctSidOld = pasteSlidePayloadAsNewSlide(ctLpOld);
            await ctTick(60);
            const ctSlOld = liveSlides().find((s) => sidOf(s) === ctSidOld) || null;
            const ctOldAfterN = liveSlides().length;
            const ctOldText = ctSlOld ? (ctSlOld.innerText || '') : '';
            ctLegacyOk = !!ctSidOld && ctOldAfterN === ctBaseN + 1 && !!ctSlOld
              && !!ctSlOld.querySelector('.legacy-marker')
              && /legacy_OK/i.test(ctOldText) && !/SHOULD_NOT_RENDER/.test(ctOldText)
              && (slideStoreBySid(ctSidOld).blocks || []).length === 0;
            undo(); await ctTick(60);
            const ctLpOldAfter = lastClipPaste || {};
            ctLegacyOk = ctLegacyOk && liveSlides().length === ctBaseN && ctLpOldAfter.kind === 'lc-slide' && ctLpOldAfter.portable !== true;
            ctOldDbg = { legacy: ctLegacyOk, pagesAfter: ctOldAfterN, base: ctBaseN, oldSid: !!ctSidOld, oldMark: !!(ctSlOld && ctSlOld.querySelector('.legacy-marker')), oldText: ctOldText.slice(0, 60), oldBlocks: ctSidOld ? (slideStoreBySid(ctSidOld).blocks || []).length : -1, lpOld: (lastClipPaste && { k: lastClipPaste.kind, p: lastClipPaste.portable }) || null };
            const ctLpSame = ctOldPayload(ctCurTheme, 'same');
            const ctSidSame = pasteSlidePayloadAsNewSlide(ctLpSame);
            await ctTick(60);
            const ctSlSame = liveSlides().find((s) => sidOf(s) === ctSidSame) || null;
            ctSameOk = !!ctSidSame && liveSlides().length === ctBaseN + 1 && !!ctSlSame
              && !!ctSlSame.querySelector('.same-marker')
              && /same_OK/i.test(ctSlSame.innerText || '') && !/SHOULD_NOT_RENDER/.test(ctSlSame.innerText || '')
              && (slideStoreBySid(ctSidSame).blocks || []).length === 0
              && lastClipPaste && lastClipPaste.kind === 'lc-slide' && lastClipPaste.portable !== true;
            undo(); await ctTick(60);
            ctSameOk = ctSameOk && liveSlides().length === ctBaseN;
            ctOldDbg = Object.assign(ctOldDbg || {}, { legacy: ctLegacyOk, same: ctSameOk, pages: liveSlides().length, sameSid: !!ctSidSame, sameMark: !!(ctSlSame && ctSlSame.querySelector('.same-marker')), sameText: ctSlSame ? (ctSlSame.innerText || '').slice(0, 50) : '', sameBlocks: ctSidSame ? (slideStoreBySid(ctSidSame).blocks || []).length : -1, lpSame: (lastClipPaste && { k: lastClipPaste.kind, p: lastClipPaste.portable }) || null });
          } catch (e) { ctOldDbg = { legacy: ctLegacyOk, same: ctSameOk, err: String(e && e.message || e) }; }
          t('clip: legacy payload without theme keeps old exact HTML path (no portable rendering) and one undo restores baseline',
            ctLegacyOk, JSON.stringify(ctOldDbg).slice(0, 260));
          t('clip: same-theme payload keeps old exact HTML path (portable ignored) and one undo restores baseline',
            ctSameOk, JSON.stringify(ctOldDbg).slice(0, 300));
          clearSelection(true); clearAuthoredSelection(true); clearExtraSel();
          showSlide(0);
        } catch (e) { t('clip: cross-theme slide selftest block', false, String(e)); }

        // — Portable cross-theme snapshot: root/descendant/cell/free-block effects + pseudo content —
        try {
          const cteTick = (ms) => new Promise((r) => setTimeout(r, ms));
          const cteCurTheme = document.documentElement.dataset.theme || '';
          const cteOtherTheme = cteCurTheme + '-other';
          const cteSm = (st) => { const o = {}; String(st || '').split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); }); return o; };
          const ctePxNums = (v) => (String(v || '').match(/-?(?:\d+\.?\d*|\.\d+)px/g) || []).map((x) => parseFloat(x));
          const cteNear = (a, b, tol) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
          const cteRatioOk = (src, tgt, k, tol) => {
            const a = ctePxNums(src), b = ctePxNums(tgt);
            if (!a.length || a.length !== b.length) return false;
            return a.every((v, i) => cteNear(b[i], v * k, Math.max(0.3, Math.abs(v * k) * (tol || 0.22))));
          };
          const ctePseudoStyle = document.createElement('style');
          ctePseudoStyle.textContent = '.slide .cte-root::before{content:"\\201C";color:rgb(160, 40, 20);font-size:1.2em;margin-right:.1em;padding:0 .05em;border-right:1px solid rgb(90, 20, 20);}'
            + '.slide .cte-root::after{content:"ABS_SKIP";position:absolute;left:0;}'
            + '.slide .cte-child::before{content:"<b>&";color:rgb(20, 120, 60);font-weight:700;}'
            + '.slide .cte-abs::before{content:"ABS_CHILD_SKIP";position:absolute;left:0;}'
            + '.slide .cte-table::before{content:"TBL";color:rgb(90, 20, 120);font-size:.8em;}'
            + '.slide .cte-cell::before{content:"[C]";color:rgb(210, 80, 20);font-weight:700;}'
            + '.slide .cte-cell::after{content:"ABS_CELL_SKIP";position:absolute;left:0;}'
            + '.slide .cte-free::before{content:"\\201C";color:rgb(30, 90, 210);}'
            + '.slide .cte-free-child::after{content:"\\2192";color:rgb(180, 30, 60);}'
            + '.slide .cte-free-abs::before{content:"ABS_FREE_SKIP";position:absolute;left:0;}';
          document.head.appendChild(ctePseudoStyle);
          const cteCv = document.createElement('canvas'); cteCv.width = 8; cteCv.height = 4;
          const cteCx = cteCv.getContext('2d'); cteCx.fillStyle = '#DC1E1E'; cteCx.fillRect(0, 0, 4, 2); cteCx.fillStyle = '#1EAA3C'; cteCx.fillRect(4, 0, 4, 2);
          const ctePng = cteCv.toDataURL('image/png');
          const cteSrcSid = '__cte_src_slide';
          const cteSrcHtml = `<section class="slide" data-sid="${cteSrcSid}" data-title="便携特效源页" style="padding:0;background:rgb(245, 245, 245);">`
            + `<div class="cte-root" style="position:absolute;left:30px;top:30px;width:520px;font-size:20px;line-height:1.4;color:rgb(20, 30, 40);opacity:.8;text-shadow:1px 2px 3px rgb(200, 10, 20);box-shadow:2px 4px 6px 1px rgba(0, 0, 0, 0.3);filter:blur(2px) drop-shadow(1px 2px 3px rgb(0, 0, 0));">`
            + `根文字 <span class="cte-child" style="opacity:.6;text-shadow:2px 3px 4px rgb(10, 20, 30);box-shadow:1px 1px 2px rgba(0, 0, 0, 0.4);filter:blur(1px);">子特效</span> <span class="cte-abs">绝对装饰</span></div>`
            + `<table class="cte-table" style="position:absolute;left:30px;top:150px;width:360px;border-collapse:collapse;font-size:14px;color:rgb(17, 17, 17);opacity:.9;box-shadow:2px 2px 4px rgba(0, 0, 0, 0.35);filter:blur(1px);">`
            + `<tr><td class="cte-cell" style="border:1px solid rgb(51, 51, 51);padding:4px;background:rgb(240, 230, 210);opacity:.7;text-shadow:1px 2px 3px rgb(5, 10, 15);box-shadow:1px 1px 2px rgba(0, 0, 0, 0.25);filter:blur(0.5px);">单元格甲</td>`
            + `<td style="border:1px solid rgb(51, 51, 51);padding:4px;">单元格乙</td></tr></table>`
            + `<div class="cte-fill" style="position:absolute;left:430px;top:30px;width:140px;height:80px;background:rgba(80, 30, 140, 0.8);border-radius:12px;opacity:.85;box-shadow:2px 3px 5px rgba(0, 0, 0, 0.3);filter:blur(1px);"></div>`
            + `<img class="cte-img" src="${ctePng}" style="position:absolute;left:430px;top:150px;width:100px;height:60px;opacity:.65;box-shadow:2px 2px 4px rgba(0, 0, 0, 0.3);filter:blur(1px);">`
            + `</section>`;
          const cteSrcNode = nodeFromHTML(cteSrcHtml);
          const cteAnchor = slideAnchor();
          document.body.insertBefore(cteSrcNode, cteAnchor);
          const cteStSrc = slideStoreBySid(cteSrcSid);
          cteStSrc.title = '便携特效源页';
          const cteFreeModel = { id: nextId(), type: 'html',
            content: '<div class="cte-free" style="opacity:.75;text-shadow:1px 2px 3px rgb(30, 90, 210);box-shadow:1px 2px 3px rgba(0, 0, 0, 0.25);filter:blur(1px);">自由块文字<span class="cte-free-child" style="opacity:.65;text-shadow:2px 1px 2px rgb(180, 40, 20);box-shadow:1px 1px 1px rgba(0, 0, 0, 0.3);">自由块子</span><span class="cte-free-abs">自由块绝对</span></div>',
            x: 40, y: 360, w: 420, h: 90 };
          cteStSrc.blocks.push(cteFreeModel); renderBlock(cteSrcNode, cteSrcSid, cteFreeModel);
          showSlide(liveSlides().indexOf(cteSrcNode));
          await cteTick(20);
          const cteSrcRoot = cteSrcNode.querySelector('.cte-root'), cteSrcChild = cteSrcNode.querySelector('.cte-child');
          const cteSrcTable = cteSrcNode.querySelector('.cte-table'), cteSrcCell = cteSrcNode.querySelector('.cte-cell');
          const cteSrcFill = cteSrcNode.querySelector('.cte-fill'), cteSrcImg = cteSrcNode.querySelector('.cte-img');
          const cteSrcFree = cteSrcNode.querySelector('.cte-free'), cteSrcFreeChild = cteSrcNode.querySelector('.cte-free-child');
          const cteMetric = (el) => {
            if (!el) return { fs: 0, lh: 0, lines: 0 };
            try {
              const cs = getComputedStyle(el), r = el.getBoundingClientRect();
              const sc = (el.offsetWidth > 0.5 && r.width > 0.5) ? (r.width / el.offsetWidth) : 1;
              const fs = parseFloat(cs.fontSize) || 0, lhRaw = parseFloat(cs.lineHeight);
              const range = document.createRange(); range.selectNodeContents(el);
              const lines = new Set(Array.from(range.getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5).map((x) => Math.round(x.top))).size || 0;
              return { fs: fs * sc, rawFs: fs, lh: (fs > 0 && isFinite(lhRaw) && lhRaw > 0) ? lhRaw / fs : 0, lines, op: parseFloat(cs.opacity), ts: cs.textShadow, bs: cs.boxShadow, fl: cs.filter, col: cs.backgroundColor || cs.color };
            } catch (_) { return { fs: 0, lh: 0, lines: 0 }; }
          };
          const cteSrc = { root: cteMetric(cteSrcRoot), child: cteMetric(cteSrcChild), table: cteMetric(cteSrcTable), cell: cteMetric(cteSrcCell),
            fill: cteMetric(cteSrcFill), img: cteMetric(cteSrcImg), free: cteMetric(cteSrcFree), freeChild: cteMetric(cteSrcFreeChild) };
          const ctePayload = buildCopiedSlidePayload(liveSlides().indexOf(cteSrcNode));
          const cteShapes = (ctePayload && ctePayload.portable && ctePayload.portable.shapes) || [];
          const cteRootS = cteShapes.find((x) => x.kind === 'text' && (x.text || '').includes('根文字')) || {};
          const cteTableS = cteShapes.find((x) => x.kind === 'table' && (x.html || '').includes('单元格甲')) || {};
          const cteFillS = cteShapes.find((x) => x.kind === 'fill' && /80,\s*30,\s*140/.test(x.bg || '')) || {};
          const cteImgS = cteShapes.find((x) => x.kind === 'img' && /^data:image\/png;base64,/.test(x.src || '')) || {};
          const cteFreeS = cteShapes.find((x) => x.kind === 'text' && (x.text || '').includes('自由块文字')) || {};
          const cteRootFx = cteRootS.fx || {}, cteTableFx = cteTableS.fx || {}, cteFillFx = cteFillS.fx || {}, cteImgFx = cteImgS.fx || {}, cteFreeFx = cteFreeS.fx || {};
          const cteRootPageK = (cteRootS.fsPt && cteSrc.root.rawFs) ? (cteRootS.fsPt / cteSrc.root.rawFs) : 1;
          const cteSnapRootOk = cteNear(cteRootFx.opacity, 0.8, 0.01) && /rgb\(200,\s*10,\s*20\)/.test(cteRootFx.textShadow || '')
            && cteRatioOk(cteSrc.root.ts, cteRootFx.textShadow, cteRootPageK, 0.06)
            && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(cteRootFx.boxShadow || '') && cteRatioOk(cteSrc.root.bs, cteRootFx.boxShadow, cteRootPageK, 0.06)
            && /blur\(/.test(cteRootFx.filter || '') && /drop-shadow\(/.test(cteRootFx.filter || '') && cteRatioOk(cteSrc.root.fl, cteRootFx.filter, cteRootPageK, 0.06)
            && !/url\s*\(/i.test(JSON.stringify(cteRootFx)) && !('transform' in cteRootFx)
            && cteNear(cteTableFx.opacity, 0.9, 0.01) && /rgba\(0,\s*0,\s*0,\s*0\.35\)/.test(cteTableFx.boxShadow || '') && /blur\(/.test(cteTableFx.filter || '')
            && cteNear(cteFillFx.opacity, 0.85, 0.01) && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(cteFillFx.boxShadow || '') && /blur\(/.test(cteFillFx.filter || '')
            && cteNear(cteImgFx.opacity, 0.65, 0.01) && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(cteImgFx.boxShadow || '') && /blur\(/.test(cteImgFx.filter || '')
            && cteNear(cteFreeFx.opacity, 0.75, 0.01) && /rgb\(30,\s*90,\s*210\)/.test(cteFreeFx.textShadow || '') && /rgba\(0,\s*0,\s*0,\s*0\.25\)/.test(cteFreeFx.boxShadow || '') && /blur\(/.test(cteFreeFx.filter || '');
          t('clip: portable extras snapshot — root text/table/fill/img/free fx record opacity/colors/safe filter and page-unit shadows; no transform/url/NaN',
            cteSnapRootOk && !/NaN/.test(JSON.stringify(ctePayload && ctePayload.portable)),
            JSON.stringify({ rootPageK: +cteRootPageK.toFixed(3), src: cteSrc, rootFx: cteRootFx, tableFx: cteTableFx, fillFx: cteFillFx, imgFx: cteImgFx, freeFx: cteFreeFx }).slice(0, 900));
          const cteRootDoc = new DOMParser().parseFromString(cteRootS.html || '', 'text/html');
          const cteTableDoc = new DOMParser().parseFromString(cteTableS.html || '', 'text/html');
          const cteFreeDoc = new DOMParser().parseFromString(cteFreeS.html || '', 'text/html');
          const cteSnapRootHtml = String(cteRootS.html || ''), cteSnapFreeHtml = String(cteFreeS.html || '');
          const ctePChild = Array.from(cteRootDoc.querySelectorAll('span')).find((e) => (e.textContent || '').includes('子特效')) || null;
          const ctePChildSt = cteSm(ctePChild && ctePChild.getAttribute('style'));
          const ctePDanger = Array.from(cteRootDoc.querySelectorAll('span')).find((e) => e.textContent === '<b>&') || null;
          const ctePDangerSt = cteSm(ctePDanger && ctePDanger.getAttribute('style'));
          const ctePCell = cteTableDoc.querySelector('td.cte-cell, td') || null;
          const ctePCellSt = cteSm(ctePCell && ctePCell.getAttribute('style'));
          const cteCteCellSpan = Array.from(cteTableDoc.querySelectorAll('span')).find((e) => (e.textContent || '').includes('单元格甲')) || null;
          const ctePFreeChild = Array.from(cteFreeDoc.querySelectorAll('span')).find((e) => (e.textContent || '').includes('自由块子')) || null;
          const ctePFreeChildSt = cteSm(ctePFreeChild && ctePFreeChild.getAttribute('style'));
          const ctePseudoParts = {
            rootQuote: cteSnapRootHtml.includes('“'), rootEscape: cteSnapRootHtml.includes('&lt;b&gt;&amp;'), rootNoB: !cteRootDoc.querySelector('b'),
            pChild: !!ctePChild && ctePChildSt['opacity'] === '0.6' && /em/.test(ctePChildSt['text-shadow'] || '') && /rgba\(0,\s*0,\s*0,\s*0\.4\)/.test(ctePChildSt['box-shadow'] || '') && /blur\(/.test(ctePChildSt['filter'] || ''),
            pDanger: !!ctePDanger && /rgb\(20,\s*120,\s*60\)/.test(ctePDangerSt['color'] || '') && ctePDangerSt['font-weight'] === '700',
            rootAbs: !cteSnapRootHtml.includes('ABS_SKIP') && !cteSnapRootHtml.includes('ABS_CHILD_SKIP'), rootNoDup: !cteSnapRootHtml.includes('rgb(200, 10, 20)'),
            tablePseudo: !!cteTableS.html && cteTableS.html.includes('TBL') && cteTableS.html.includes('[C]') && !cteTableS.html.includes('ABS_CELL_SKIP'),
            cellBg: ctePCellSt['background-color'] === 'rgb(240, 230, 210)' || ctePCellSt['background'] === 'rgb(240, 230, 210)',
            cellStyle: /opacity:0\.7\b/.test(ctePCell && ctePCell.getAttribute('style') || '') && /text-shadow:/.test(ctePCell && ctePCell.getAttribute('style') || '')
              && /box-shadow:/.test(ctePCell && ctePCell.getAttribute('style') || '') && /filter:blur\(/.test(ctePCell && ctePCell.getAttribute('style') || ''),
            cellText: !!ctePCell && (ctePCell.textContent || '').includes('单元格甲'),
            freePseudo: cteSnapFreeHtml.includes('“') && cteSnapFreeHtml.includes('→') && !cteSnapFreeHtml.includes('ABS_FREE_SKIP'),
            freeChild: !!ctePFreeChild && ctePFreeChildSt['opacity'] === '0.65' && /rgb\(180,\s*40,\s*20\)/.test(ctePFreeChildSt['text-shadow'] || ''),
            freeNoDup: !/text-shadow:[^;"]*rgb\(30,\s*90,\s*210\)/.test(cteSnapFreeHtml),
            noLeak: !/class=|data-eid/.test(JSON.stringify([cteRootS.html, cteTableS.html, cteFreeS.html])),
          };
          const ctePseudoOk = Object.keys(ctePseudoParts).every((k) => ctePseudoParts[k]);
          t('clip: portable extras snapshot — descendant/cell/free/pseudo effects use relative em, pseudo text is escaped, absolute pseudo skipped, root fx not duplicated, no class/data-eid leak',
            ctePseudoOk, JSON.stringify({ parts: ctePseudoParts, childSt: ctePChildSt, dangerSt: ctePDangerSt, cellStyle: ctePCell && ctePCell.getAttribute('style'), freeChildSt: ctePFreeChildSt, rootHtml: cteSnapRootHtml.slice(0, 240), tablePseudo: cteTableS.html && cteTableS.html.slice(0, 240), freeHtml: cteSnapFreeHtml.slice(0, 260) }).slice(0, 900));

          // Remove the source page, then cross-theme paste and check target computed styles / pseudo / recopy / undo.
          cteSrcNode.remove(); delete store.slides[cteSrcSid];
          showSlide(0); await cteTick(20);
          const cteBaseN = liveSlides().length;
          const cteCross = JSON.parse(JSON.stringify(ctePayload));
          cteCross.theme = cteOtherTheme;
          const cteNewSid = pasteSlidePayloadAsNewSlide(cteCross);
          await cteTick(20);
          const cteNewSlide = liveSlides().find((x) => sidOf(x) === cteNewSid) || null;
          const cteStNew = cteNewSid ? slideStoreBySid(cteNewSid) : {};
          const cteBlocks = cteStNew.blocks || [];
          const cteBlockRoot = (sl, b) => {
            const el = sl && b && b.id ? sl.querySelector(`.edit-block[data-bid="${CSS.escape(b.id)}"]`) : null;
            const body = el ? el.querySelector(':scope > .eb-body') : null;
            return body ? (body.firstElementChild || body) : (el || null);
          };
          const cteBlockByText = (txt) => cteBlocks.find((b) => String(b.content || '').includes(txt)) || {};
          const cteBRoot = cteBlockByText('根文字'), cteBTable = cteBlockByText('单元格甲'), cteBFill = cteBlockByText('80, 30, 140');
          const cteBImg = cteBlocks.find((b) => String(b.content || '').includes('<img')) || {};
          const cteBFree = cteBlockByText('自由块文字');
          const cteTRoot = cteBlockRoot(cteNewSlide, cteBRoot), cteTTableWrap = cteBlockRoot(cteNewSlide, cteBTable);
          const cteTFill = cteBlockRoot(cteNewSlide, cteBFill), cteTImgWrap = cteBlockRoot(cteNewSlide, cteBImg), cteTFree = cteBlockRoot(cteNewSlide, cteBFree);
          if (cteTImgWrap && cteTImgWrap.tagName === 'IMG') { /* no wrapper when fx absent */ }
          const cteRootRatio = cteSrc.root.rawFs > 0 && cteTRoot ? (parseFloat(getComputedStyle(cteTRoot).fontSize) / cteSrc.root.rawFs) : 0;
          const cteTRootCs = cteTRoot ? getComputedStyle(cteTRoot) : null;
          const cteTChild = cteTRoot ? Array.from(cteTRoot.querySelectorAll('span')).find((e) => (e.textContent || '').includes('子特效')) : null;
          const cteTChildCs = cteTChild ? getComputedStyle(cteTChild) : null;
          const cteChildRatio = cteSrc.child.rawFs > 0 && cteTChildCs ? (parseFloat(cteTChildCs.fontSize) / cteSrc.child.rawFs) : 0;
          const cteTTable = cteTTableWrap ? cteTTableWrap.querySelector('table') : null;
          const cteTCell = cteTTable ? Array.from(cteTTable.querySelectorAll('td')).find((e) => (e.textContent || '').includes('单元格甲')) : null;
          const cteTCellCs = cteTCell ? getComputedStyle(cteTCell) : null;
          const cteTCellRatio = cteSrc.cell.rawFs > 0 && cteTCellCs ? (parseFloat(cteTCellCs.fontSize) / cteSrc.cell.rawFs) : 0;
          const cteTFreeCs = cteTFree ? getComputedStyle(cteTFree) : null;
          const cteTFreeChild = cteTFree ? Array.from(cteTFree.querySelectorAll('span')).find((e) => (e.textContent || '').includes('自由块子')) : null;
          const cteTFreeChildCs = cteTFreeChild ? getComputedStyle(cteTFreeChild) : null;
          const cteTPseudoSpan = cteTRoot ? Array.from(cteTRoot.querySelectorAll('span')).find((e) => e.textContent === '“') : null;
          const cteTPseudoCs = cteTPseudoSpan ? getComputedStyle(cteTPseudoSpan) : null;
          const cteFirstPseudo = cteTPseudoCs ? { mr: parseFloat(cteTPseudoCs.marginRight) || 0, pr: parseFloat(cteTPseudoCs.paddingRight) || 0, br: parseFloat(cteTPseudoCs.borderRightWidth) || 0 } : {};
          const cteFirstCell = cteTCellCs ? { fs: parseFloat(cteTCellCs.fontSize) || 0, ts: cteTCellCs.textShadow, bs: cteTCellCs.boxShadow } : {};
          const cteTPasteOk = !!cteNewSid && liveSlides().length === cteBaseN + 1 && !!cteNewSlide
            && cteBlocks.length === cteShapes.length
            && !!cteTRootCs && cteNear(parseFloat(cteTRootCs.opacity), 0.8, 0.03)
            && /rgb\(200,\s*10,\s*20\)/.test(cteTRootCs.textShadow) && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(cteTRootCs.boxShadow)
            && /blur\(/.test(cteTRootCs.filter) && /drop-shadow\(/.test(cteTRootCs.filter) && cteTRootCs.transform === 'none'
            && cteRatioOk(cteSrc.root.ts, cteTRootCs.textShadow, cteRootRatio, 0.12)
            && cteRatioOk(cteSrc.root.bs, cteTRootCs.boxShadow, cteRootRatio, 0.12)
            && cteRatioOk(cteSrc.root.fl, cteTRootCs.filter, cteRootRatio, 0.12)
            && (cteTRoot.textContent || '').includes('“') && (cteTRoot.textContent || '').includes('子特效')
            && (cteTRoot.textContent || '').includes('<b>&') && (cteTRoot.textContent || '').includes('绝对装饰')
            && !(cteTRoot.textContent || '').includes('ABS_SKIP') && !(cteTRoot.textContent || '').includes('ABS_CHILD_SKIP') && !cteTRoot.querySelector('b')
            && !!cteTChildCs && cteNear(parseFloat(cteTChildCs.opacity), 0.6, 0.03) && /rgb\(10,\s*20,\s*30\)/.test(cteTChildCs.textShadow)
            && /rgba\(0,\s*0,\s*0,\s*0\.4\)/.test(cteTChildCs.boxShadow) && /blur\(/.test(cteTChildCs.filter)
            && cteRatioOk(cteSrc.child.ts, cteTChildCs.textShadow, cteChildRatio, 0.12)
            && cteRatioOk(cteSrc.child.bs, cteTChildCs.boxShadow, cteChildRatio, 0.12)
            && !!cteTTableWrap && !!cteTTable && cteNear(parseFloat(getComputedStyle(cteTTableWrap).opacity), 0.9, 0.03)
            && /rgba\(0,\s*0,\s*0,\s*0\.35\)/.test(getComputedStyle(cteTTableWrap).boxShadow) && /blur\(/.test(getComputedStyle(cteTTableWrap).filter)
            && (cteTTableWrap.textContent || '').includes('TBL') && (cteTTableWrap.textContent || '').includes('[C]')
            && !(cteTTableWrap.textContent || '').includes('ABS_CELL_SKIP')
            && !!cteTCellCs && cteNear(parseFloat(cteTCellCs.opacity), 0.7, 0.03) && /rgb\(5,\s*10,\s*15\)/.test(cteTCellCs.textShadow)
            && /rgba\(0,\s*0,\s*0,\s*0\.25\)/.test(cteTCellCs.boxShadow) && /blur\(/.test(cteTCellCs.filter)
            && cteRatioOk(cteSrc.cell.bs, cteTCellCs.boxShadow, cteTCellRatio, 0.12)
            && !!cteTFill && cteNear(parseFloat(getComputedStyle(cteTFill).opacity), 0.85, 0.03)
            && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(getComputedStyle(cteTFill).boxShadow) && /blur\(/.test(getComputedStyle(cteTFill).filter)
            && /80,\s*30,\s*140/.test(getComputedStyle(cteTFill).backgroundColor)
            && !!cteTImgWrap && cteNear(parseFloat(getComputedStyle(cteTImgWrap).opacity), 0.65, 0.03)
            && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(getComputedStyle(cteTImgWrap).boxShadow) && /blur\(/.test(getComputedStyle(cteTImgWrap).filter)
            && !!cteTImgWrap.querySelector('img')
            && !!cteTFreeCs && cteNear(parseFloat(cteTFreeCs.opacity), 0.75, 0.03) && /rgb\(30,\s*90,\s*210\)/.test(cteTFreeCs.textShadow)
            && /rgba\(0,\s*0,\s*0,\s*0\.25\)/.test(cteTFreeCs.boxShadow) && /blur\(/.test(cteTFreeCs.filter)
            && (cteTFree.textContent || '').includes('“') && (cteTFree.textContent || '').includes('→') && !(cteTFree.textContent || '').includes('ABS_FREE_SKIP')
            && !!cteTFreeChildCs && cteNear(parseFloat(cteTFreeChildCs.opacity), 0.65, 0.03) && /rgb\(180,\s*40,\s*20\)/.test(cteTFreeChildCs.textShadow)
            && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(cteTFreeChildCs.boxShadow)
            && !/NaN/.test(cteNewSlide.innerHTML || '') && !/bgGeom|portable|srcW|fromTheme|fsPt/.test(cteNewSlide.innerText || '')
            && lastClipPaste && lastClipPaste.kind === 'lc-slide' && lastClipPaste.portable === true;
          t('clip: portable extras cross-theme paste — root/child/cell/free/img effects scale to target computed styles, escaped pseudo + arrow survive, absolute skipped, metadata not visible, lastClipPaste portable',
            cteTPasteOk, JSON.stringify({ blocks: cteBlocks.length, exp: cteShapes.length, rootRatio: +cteRootRatio.toFixed(3), src: cteSrc, childRatio: +cteChildRatio.toFixed(3), cellRatio: +cteTCellRatio.toFixed(3), rootTs: cteTRootCs && cteTRootCs.textShadow, rootBs: cteTRootCs && cteTRootCs.boxShadow, rootFl: cteTRootCs && cteTRootCs.filter, childTs: cteTChildCs && cteTChildCs.textShadow, cellBs: cteTCellCs && cteTCellCs.boxShadow, freeTs: cteTFreeCs && cteTFreeCs.textShadow, rootText: cteTRoot && (cteTRoot.textContent || '').slice(0, 100) }).slice(0, 950));

          // Recopy the pasted page and paste across themes again; verify effects + pseudo survive and two undos restore baseline.
          let cteRecOk = false, cteRecDbg = {};
          let cteRecSpanOk = false, cteRecCellScaleOk = false, cteRecSpanDbg = {}, cteRecCellDbg = {};
          try {
            const cteRecIdx = liveSlides().findIndex((x) => sidOf(x) === cteNewSid);
            const cteP2 = cteRecIdx >= 0 ? buildCopiedSlidePayload(cteRecIdx) : null;
            const cteP2Shapes = cteP2 && cteP2.portable && cteP2.portable.shapes || [];
            const cteP2Root = cteP2Shapes.find((x) => x.kind === 'text' && (x.text || '').includes('根文字')) || {};
            const cteP2Table = cteP2Shapes.find((x) => x.kind === 'table' && (x.html || '').includes('单元格甲'))
              || cteP2Shapes.find((x) => String(x.html || '').includes('单元格甲') || String(x.text || '').includes('单元格甲')) || {};
            const cteP2Fill = cteP2Shapes.find((x) => x.kind === 'fill' && /80,\s*30,\s*140/.test(x.bg || '')) || {};
            const cteP2Img = cteP2Shapes.find((x) => x.kind === 'img' && /^data:image\/png;base64,/.test(x.src || '')) || {};
            const cteP2Free = cteP2Shapes.find((x) => x.kind === 'text' && (x.text || '').includes('自由块文字')) || {};
            const cteP2e = cteP2 ? JSON.parse(JSON.stringify(cteP2)) : null;
            if (cteP2e) cteP2e.theme = cteOtherTheme;
            const cteSid2 = cteP2e ? pasteSlidePayloadAsNewSlide(cteP2e) : null;
            await cteTick(20);
            const cteSl2 = liveSlides().find((x) => sidOf(x) === cteSid2) || null;
            const cteB2 = cteSid2 ? (slideStoreBySid(cteSid2).blocks || []) : [];
            const cte2Root = cteB2.find((b) => String(b.content || '').includes('根文字')) || {};
            const cte2Free = cteB2.find((b) => String(b.content || '').includes('自由块文字')) || {};
            const cte2CellBlock = cteB2.find((b) => String(b.content || '').includes('单元格甲')) || {};
            const cte2RootEl = cteBlockRoot(cteSl2, cte2Root), cte2FreeEl = cteBlockRoot(cteSl2, cte2Free), cte2TableWrap = cteBlockRoot(cteSl2, cte2CellBlock);
            const cte2RootCs = cte2RootEl ? getComputedStyle(cte2RootEl) : null;
            const cte2FreeCs = cte2FreeEl ? getComputedStyle(cte2FreeEl) : null;
            const cte2Cell = cte2TableWrap ? Array.from(cte2TableWrap.querySelectorAll('td')).find((e) => (e.textContent || '').includes('单元格甲')) : null;
            const cte2CellCs = cte2Cell ? getComputedStyle(cte2Cell) : null;
            const cte2PseudoSpan = cte2RootEl ? Array.from(cte2RootEl.querySelectorAll('span')).find((e) => e.textContent === '“') : null;
            const cte2PseudoCs = cte2PseudoSpan ? getComputedStyle(cte2PseudoSpan) : null;
            const cte2Pseudo = cte2PseudoCs ? { mr: parseFloat(cte2PseudoCs.marginRight) || 0, pr: parseFloat(cte2PseudoCs.paddingRight) || 0, br: parseFloat(cte2PseudoCs.borderRightWidth) || 0 } : {};
            const cte2PseudoStyle = cte2PseudoSpan ? String(cte2PseudoSpan.getAttribute('style') || '') : '';
            cteRecSpanOk = !!cte2PseudoCs && !!cte2PseudoSpan && cteFirstPseudo.mr > 0.5 && cte2Pseudo.mr > 0.5
              && cteNear(cte2Pseudo.mr, cteFirstPseudo.mr, Math.max(0.35, cteFirstPseudo.mr * 0.15))
              && cteFirstPseudo.pr > 0.1 && cte2Pseudo.pr > 0.1 && cteNear(cte2Pseudo.pr, cteFirstPseudo.pr, Math.max(0.3, cteFirstPseudo.pr * 0.2))
              && cteFirstPseudo.br > 0.5 && cte2Pseudo.br > 0.5 && cteNear(cte2Pseudo.br, cteFirstPseudo.br, Math.max(0.35, cteFirstPseudo.br * 0.15))
              && /(?:^|;)margin:/.test(cte2PseudoStyle) && /(?:^|;)padding:/.test(cte2PseudoStyle) && /(?:^|;)border-right:/.test(cte2PseudoStyle);
            cteRecSpanDbg = { first: cteFirstPseudo, rec: cte2Pseudo, style: cte2PseudoStyle.slice(0, 180) };
            const cte2CellFont = cte2CellCs ? (parseFloat(cte2CellCs.fontSize) || 0) : 0;
            cteRecCellScaleOk = !!cte2CellCs && cteFirstCell.fs > 4 && cte2CellFont > 4
              && cteNear(cte2CellFont / cteFirstCell.fs, 1, 0.06)
              && cteRatioOk(cteFirstCell.ts, cte2CellCs.textShadow, 1, 0.16)
              && cteRatioOk(cteFirstCell.bs, cte2CellCs.boxShadow, 1, 0.16);
            cteRecCellDbg = { first: cteFirstCell, rec: { fs: cte2CellFont, ts: cte2CellCs && cte2CellCs.textShadow, bs: cte2CellCs && cte2CellCs.boxShadow }, tableStyle: cte2TableWrap && cte2TableWrap.querySelector('table') && cte2TableWrap.querySelector('table').getAttribute('style') };
            cteRecOk = !!cteP2 && !!cteSid2 && !!cteSl2 && cteB2.length === cteBlocks.length
              && !/NaN/.test(JSON.stringify(cteP2.portable || {})) && !/NaN/.test(cteSl2.innerHTML || '')
              && cteNear(cteP2Root.fx && cteP2Root.fx.opacity, 0.8, 0.04) && /rgb\(200,\s*10,\s*20\)/.test((cteP2Root.fx && cteP2Root.fx.textShadow) || '')
              && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test((cteP2Root.fx && cteP2Root.fx.boxShadow) || '') && /blur\(/.test((cteP2Root.fx && cteP2Root.fx.filter) || '')
              && /“|&lt;b&gt;&amp;|\u201c/.test(String(cteP2Root.html || '')) && !String(cteP2Root.html || '').includes('ABS_SKIP')
              && cteNear(cteP2Table.fx && cteP2Table.fx.opacity, 0.9, 0.04) && /rgba\(0,\s*0,\s*0,\s*0\.35\)/.test((cteP2Table.fx && cteP2Table.fx.boxShadow) || '')
              && /\[C\]/.test(String(cteP2Table.html || '')) && /text-shadow/.test(String(cteP2Table.html || ''))
              && cteNear(cteP2Fill.fx && cteP2Fill.fx.opacity, 0.85, 0.04) && /blur\(/.test((cteP2Fill.fx && cteP2Fill.fx.filter) || '')
              && cteNear(cteP2Img.fx && cteP2Img.fx.opacity, 0.65, 0.04) && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test((cteP2Img.fx && cteP2Img.fx.boxShadow) || '')
              && cteNear(cteP2Free.fx && cteP2Free.fx.opacity, 0.75, 0.04) && /rgb\(30,\s*90,\s*210\)/.test((cteP2Free.fx && cteP2Free.fx.textShadow) || '')
              && /→/.test(String(cteP2Free.html || '')) && /rgb\(180,\s*40,\s*20\)/.test(String(cteP2Free.html || ''))
              && !!cte2RootCs && cteNear(parseFloat(cte2RootCs.opacity), 0.8, 0.04) && /rgb\(200,\s*10,\s*20\)/.test(cte2RootCs.textShadow)
              && /rgba\(0,\s*0,\s*0,\s*0\.3\)/.test(cte2RootCs.boxShadow) && /blur\(/.test(cte2RootCs.filter)
              && (cte2RootEl.textContent || '').includes('<b>&') && (cte2RootEl.textContent || '').includes('“') && !cte2RootEl.querySelector('b')
              && !!cte2FreeCs && cteNear(parseFloat(cte2FreeCs.opacity), 0.75, 0.04) && /rgb\(30,\s*90,\s*210\)/.test(cte2FreeCs.textShadow)
              && (cte2FreeEl.textContent || '').includes('→') && !(cte2FreeEl.textContent || '').includes('ABS_FREE_SKIP')
              && !!cte2CellCs && /rgb\(5,\s*10,\s*15\)/.test(cte2CellCs.textShadow) && /rgba\(0,\s*0,\s*0,\s*0\.25\)/.test(cte2CellCs.boxShadow)
              && !/bgGeom|portable|srcW|fromTheme|fsPt/.test(cteSl2.innerText || '');
            cteRecDbg = { sid2: !!cteSid2, blocks: cteB2.length, exp: cteBlocks.length, p2N: cteP2Shapes.length, rootFx: cteP2Root.fx, tableFx: cteP2Table.fx, fillFx: cteP2Fill.fx, imgFx: cteP2Img.fx, freeFx: cteP2Free.fx, rootText: cte2RootEl && (cte2RootEl.textContent || '').slice(0, 80), nan: cteSl2 && /NaN/.test(cteSl2.innerHTML || '') };
            if (cteSid2) { undo(); await cteTick(20); }
            undo(); await cteTick(20);
            cteRecOk = cteRecOk && liveSlides().length === cteBaseN;
          } catch (e) { cteRecDbg = { err: String(e && e.stack || e) }; }
          t('clip: portable extras recopy — pasted page snapshots fx/pseudo again, second cross-theme paste preserves computed effects/content, two undos restore baseline',
            cteRecOk, JSON.stringify(cteRecDbg).slice(0, 950));
          t('clip: portable extras recopy — materialized pseudo SPAN keeps margin/padding/border box styles across recopy',
            cteRecSpanOk, JSON.stringify(cteRecSpanDbg).slice(0, 700));
          t('clip: portable extras recopy — pasted table pins font-size:1em so cell font and em-based shadows keep screen scale across themes',
            cteRecCellScaleOk, JSON.stringify(cteRecCellDbg).slice(0, 700));

          // Old portable payload without fx fields, legacy payload (no theme), same-theme payload: old output paths stay unchanged.
          let cteOldOk = false, cteOldDbg = {};
          try {
            const cteBase2 = liveSlides().length;
            const cteOldPortable = {
              __lcDeckClipboard: 2, kind: 'slide', v: 1, title: '旧载荷', theme: cteOtherTheme,
              layout: '', knobs: null, notes: null,
              html: '<section class="slide"><div style="position:absolute;left:20px;top:20px">OLD_HTML</div></section>',
              blocks: [], plain: '旧载荷无特效',
              portable: { srcW: 960, srcH: 540, originX: 0, originY: 0, bg: '', notes: '',
                shapes: [{ kind: 'text', x: 20, y: 20, w: 300, h: 40, html: '旧载荷无特效', text: '旧载荷无特效', fsPt: 18, color: 'rgb(10, 10, 10)', bold: false, italic: false, align: 'left', fontFamily: 'sans-serif', lineHeight: 1.3, fixedH: true }] },
            };
            const cteSidOld = pasteSlidePayloadAsNewSlide(cteOldPortable); await cteTick(20);
            const cteSlOld = liveSlides().find((x) => sidOf(x) === cteSidOld) || null;
            const cteOldB = cteSidOld ? (slideStoreBySid(cteSidOld).blocks || []) : [];
            const cteOldContent = String(cteOldB[0] && cteOldB[0].content || '');
            const cteOldOk1 = !!cteSidOld && !!cteSlOld && liveSlides().length === cteBase2 + 1 && cteOldB.length === 1
              && /^<div style="font-size:\d+px;line-height:1\.3;color:rgb\(10, 10, 10\);font-family:sans-serif;text-align:left;">旧载荷无特效<\/div>$/.test(cteOldContent)
              && !/text-shadow|box-shadow|filter|opacity/.test(cteOldContent);
            undo(); await cteTick(20);
            const cteLegacyPayload = {
              __lcDeckClipboard: 2, kind: 'slide', v: 1, title: 'legacy页', layout: '', knobs: null, notes: null,
              html: '<section class="slide lc-legacy-slide" data-title="legacy页"><p class="cte-legacy-marker" style="position:absolute;left:20px;top:20px">legacy_OK</p></section>',
              blocks: [], plain: 'legacy_OK',
              portable: { srcW: 960, srcH: 540, shapes: [{ kind: 'text', x: 0, y: 0, w: 100, h: 30, fixedH: true, text: 'NO_PORTABLE', html: 'NO_PORTABLE', fx: { opacity: 0.5, textShadow: 'rgb(1, 2, 3) 1px 1px 1px' } }] },
            };
            const cteSidLegacy = pasteSlidePayloadAsNewSlide(cteLegacyPayload); await cteTick(20);
            const cteSlLegacy = liveSlides().find((x) => sidOf(x) === cteSidLegacy) || null;
            const cteLegacyOk = !!cteSidLegacy && !!cteSlLegacy && liveSlides().length === cteBase2 + 1
              && !!cteSlLegacy.querySelector('.cte-legacy-marker') && /legacy_OK/i.test(cteSlLegacy.innerText || '')
              && !/NO_PORTABLE/.test(cteSlLegacy.innerText || '') && !/text-shadow/.test(cteSlLegacy.innerHTML || '')
              && lastClipPaste && lastClipPaste.kind === 'lc-slide' && lastClipPaste.portable !== true;
            undo(); await cteTick(20);
            const cteSamePayload = JSON.parse(JSON.stringify(cteLegacyPayload));
            cteSamePayload.theme = cteCurTheme;
            cteSamePayload.html = '<section class="slide" data-title="same页"><p class="cte-same-marker" style="position:absolute;left:20px;top:20px">same_OK</p></section>';
            cteSamePayload.plain = 'same_OK';
            const cteSidSame = pasteSlidePayloadAsNewSlide(cteSamePayload); await cteTick(20);
            const cteSlSame = liveSlides().find((x) => sidOf(x) === cteSidSame) || null;
            const cteSameOk = !!cteSidSame && !!cteSlSame && liveSlides().length === cteBase2 + 1
              && !!cteSlSame.querySelector('.cte-same-marker') && /same_OK/i.test(cteSlSame.innerText || '')
              && !/NO_PORTABLE/.test(cteSlSame.innerText || '') && !/text-shadow/.test(cteSlSame.innerHTML || '')
              && lastClipPaste && lastClipPaste.kind === 'lc-slide' && lastClipPaste.portable !== true;
            undo(); await cteTick(20);
            cteOldOk = cteOldOk1 && cteLegacyOk && cteSameOk && liveSlides().length === cteBase2;
            cteOldDbg = { old1: cteOldOk1, legacy: cteLegacyOk, same: cteSameOk, oldContent: cteOldContent.slice(0, 220), pages: liveSlides().length, base: cteBase2 };
          } catch (e) { cteOldDbg = { err: String(e && e.stack || e) }; }
          t('clip: portable extras old payload without fx keeps old wrapper, legacy/no-theme and same-theme payloads keep exact old HTML path (portable ignored), single undos restore baseline',
            cteOldOk, JSON.stringify(cteOldDbg).slice(0, 760));
          try { clearSelection(true); clearAuthoredSelection(true); clearExtraSel(); showSlide(0); } catch (_) {}
          if (ctePseudoStyle.parentNode) ctePseudoStyle.remove();
          await cteTick(20);
        } catch (e) { t('clip: portable extras selftest block', false, String(e && e.stack || e)); }

        // — PPTX a:tile picture fills (p:pic + p:sp tile-only): 96dpi natural-size cell, align/offset,
        //   flip none/x/y/xy, crop+alpha+geom combination, stretch priority, tile+text still text —
        try {
          const cvT = document.createElement('canvas'); cvT.width = 160; cvT.height = 90;
          const cxT = cvT.getContext('2d');
          cxT.fillStyle = '#DC1E1E'; cxT.fillRect(0, 0, 80, 45); cxT.fillStyle = '#1EAA3C'; cxT.fillRect(80, 0, 80, 45);
          cxT.fillStyle = '#1E46DC'; cxT.fillRect(0, 45, 80, 45); cxT.fillStyle = '#F0C81E'; cxT.fillRect(80, 45, 80, 45);
          const pngT = Uint8Array.from(atob(cvT.toDataURL('image/png').split(',')[1]), (c) => c.charCodeAt(0));
          const tXf = (x, y, w, h, a) => `<a:xfrm${a || ''}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const tGeom = (k, adj) => k === 'roundRect' && adj != null
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`
            : `<a:prstGeom prst="${k || 'rect'}"><a:avLst/></a:prstGeom>`;
          const tTile = (attrs) => `<a:tile${attrs ? ' ' + attrs : ''}/>`;
          const tPic = (id, x, y, w, h, bf, o) => {
            o = o || {};
            return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="TP${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${bf}</p:blipFill><p:spPr>${tXf(x, y, w, h)}${tGeom(o.geom, o.adj)}</p:spPr></p:pic>`;
          };
          const tSp = (id, x, y, w, h, fill, o) => {
            o = o || {};
            return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TS${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${tXf(x, y, w, h, o.xfrm)}${tGeom(o.geom, o.adj)}${fill || ''}</p:spPr>${o.txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"/><a:t>${o.txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          };
          const tB = '<a:blip r:embed="rId2"/>';
          const tSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + tPic(2, 20, 20, 200, 120, tB + tTile(''))
            + tPic(3, 240, 20, 200, 120, tB + tTile('sx="50000" sy="25000" tx="635000" ty="-127000" algn="ctr"'))
            + tPic(4, 460, 20, 200, 120, tB + tTile('sx="200%" sy="150%" algn="br" flip="x"'))
            + tSp(5, 680, 20, 200, 120, '<a:blipFill>' + tB + tTile('flip="y" algn="t"') + '</a:blipFill>')
            + tSp(6, 20, 170, 200, 120, '<a:blipFill>' + tB + tTile('flip="xy" algn="r"') + '</a:blipFill>')
            + tSp(7, 240, 170, 200, 120, '<a:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="50000"/></a:blip><a:srcRect l="25000" r="25000" b="50000"/>' + tTile('') + '</a:blipFill>', { geom: 'roundRect', adj: 25000, xfrm: ' flipH="1"' })
            + tSp(8, 460, 170, 200, 120, '<a:blipFill>' + tB + tTile('') + '</a:blipFill>', { txt: '平铺上文字' })
            + tPic(9, 680, 170, 200, 120, tB + '<a:stretch><a:fillRect/></a:stretch>' + tTile('sx="50000"'))
            + tSp(10, 20, 320, 200, 120, '<a:blipFill>' + tB + tTile('') + '</a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>')
            + tPic(11, 240, 320, 200, 120, tB + tTile('tx="-1270000" ty="1270000" algn="bl" sx="0.00001" sy="10000000"'))
            + tPic(12, 460, 320, 200, 120, tB + tTile('algn="weird" flip="zz" sx="0" sy="-5"'))
            + tSp(13, 680, 320, 200, 120, '', { txt: '平铺对照' })
            + '</p:spTree></p:cSld></p:sld>';
          const tPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const tPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const tSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const tPptx = zipStore([
            ['ppt/presentation.xml', tPres], ['ppt/_rels/presentation.xml.rels', tPresRels],
            ['ppt/slides/slide1.xml', tSlide], ['ppt/slides/_rels/slide1.xml.rels', tSlideRels],
            ['ppt/media/quad.png', pngT],
          ]);
          const tParsed = await parsePptxBytes(tPptx);
          const tS0 = tParsed.slides[0] || {};
          const tSl = tS0.shapes || [];
          const tI = tSl.filter((x) => x.kind === 'img');
          const tF = tSl.filter((x) => x.kind === 'fill');
          const tTx = tSl.filter((x) => x.kind === 'text');
          const T0 = tI[0] || {}, T1 = tI[1] || {}, T2 = tI[2] || {}, T3 = tI[3] || {}, T4 = tI[4] || {};
          const T5 = tI[5] || {}, T6 = tI[6] || {}, T7 = tI[7] || {}, T8 = tI[8] || {}, T9 = tI[9] || {};
          const tTxtTile = tTx.find((x) => /平铺上文字/.test(x.text || '')) || {};
          const tTxtPlain = tTx.find((x) => /平铺对照/.test(x.text || '')) || {};
          t('clip: a:tile parse — 96dpi cell from natural PNG size, sx/sy (number + %, clamp), tx/ty pt, bad attrs fallback',
            tS0.skipped === 0 && tSl.length === 12 && tI.length === 10 && tF.length === 0 && tTx.length === 2
              && !!T0.tile && T0.tile.sx === 1 && T0.tile.sy === 1 && T0.tile.tx === 0 && T0.tile.ty === 0 && T0.tile.algn === 'tl'
              && T0.tile.w === 120 && T0.tile.h === 67.5 && T0.tile.nw === 160 && T0.tile.nh === 90 && !('flip' in T0.tile) && !('crop' in T0)
              && !!T1.tile && T1.tile.sx === 0.5 && T1.tile.sy === 0.25 && T1.tile.tx === 50 && T1.tile.ty === -10 && T1.tile.algn === 'ctr'
              && T1.tile.w === 60 && T1.tile.h === 16.88 && !('flip' in T1.tile)
              && !!T2.tile && T2.tile.sx === 2 && T2.tile.sy === 1.5 && T2.tile.algn === 'br' && T2.tile.w === 240 && T2.tile.h === 101.25 && T2.tile.flip === 'x'
              && !!T8.tile && T8.tile.tx === -100 && T8.tile.ty === 100 && T8.tile.algn === 'bl' && T8.tile.sx === 0.01 && T8.tile.sy === 100 && T8.tile.w === 1.2 && T8.tile.h === 6750
              && !!T9.tile && T9.tile.sx === 1 && T9.tile.sy === 1 && T9.tile.algn === 'tl' && T9.tile.w === 120 && T9.tile.h === 67.5 && !('flip' in T9.tile),
            JSON.stringify({ t0: T0.tile, t1: T1.tile, t2: T2.tile, t8: T8.tile, t9: T9.tile }).slice(0, 300));
          t('clip: a:tile parse — flip y/xy, stretch beats tile, p:sp tile beats solidFill, p:sp with text keeps text + imgFill tile',
            !!T3.tile && T3.tile.flip === 'y' && T3.tile.algn === 't' && T3.tile.w === 120 && T3.tile.h === 67.5
              && !!T4.tile && T4.tile.flip === 'xy' && T4.tile.algn === 'r'
              && T6.kind === 'img' && !('tile' in T6) && !('crop' in T6) && !('geom' in T6)
              && !!T7.tile && T7.tile.w === 120 && T7.tile.h === 67.5 && T7.kind === 'img'
              && tF.length === 0 && !('tile' in tTxtTile) && !('bg' in tTxtTile) && !('bg' in tTxtPlain)
              && tTxtTile.kind === 'text' && !!tTxtTile.imgFill && !!tTxtTile.imgFill.tile
              && !('flip' in tTxtTile.imgFill.tile) && tTxtTile.imgFill.tile.algn === 'tl' && tTxtTile.imgFill.tile.w === 120 && tTxtTile.imgFill.tile.h === 67.5
              && tTxtPlain.kind === 'text' && !('imgFill' in tTxtPlain)
              && /平铺上文字/.test(tTxtTile.text || '') && /平铺对照/.test(tTxtPlain.text || ''),
            JSON.stringify({ t3: T3.tile, t4: T4.tile, t6tile: 'tile' in T6, t7: !!T7.tile, txt: tTxtTile.kind, imgFill: !!tTxtTile.imgFill, tile: tTxtTile.imgFill && tTxtTile.imgFill.tile }).slice(0, 260));
          t('clip: a:tile parse — srcRect crop shrinks cell; alphaModFix → opacity; shape flipH + roundRect geom kept; stretch parity',
            !!T5.tile && T5.tile.w === 60 && T5.tile.h === 33.75 && T5.tile.nw === 160 && T5.tile.nh === 90 && T5.tile.algn === 'tl' && !('flip' in T5.tile)
              && !!T5.crop && T5.crop.l === 0.25 && T5.crop.t === 0 && T5.crop.r === 0.25 && T5.crop.b === 0.5
              && T5.opacity === 0.5 && T5.flipH === true && !T5.flipV
              && !!T5.geom && T5.geom.prst === 'roundRect' && T5.geom.adj === 0.25,
            JSON.stringify({ t5: T5.tile, crop: T5.crop, op: T5.opacity, g: T5.geom }).slice(0, 220));
          const npT = liveSlides().length;
          const sidT = await pastePptxSlideAsNewSlide(tParsed, 0);
          const tBlocks = sidT ? (slideStoreBySid(sidT).blocks || []) : [];
          const tEl = liveSlides().find((s) => sidOf(s) === sidT);
          const tSvgBlocks = tBlocks.filter((b) => /<svg class="lc-tile" /.test(b.content || ''));
          const tb0 = tSvgBlocks[0] || {}, tb1 = tSvgBlocks[1] || {}, tb2 = tSvgBlocks[2] || {}, tb3 = tSvgBlocks[3] || {};
          const tb4 = tSvgBlocks[4] || {}, tb5 = tSvgBlocks[5] || {}, tb6 = tSvgBlocks[6] || {}, tb7 = tSvgBlocks[7] || {}, tb8 = tSvgBlocks[8] || {};
          // svg blocks: T0..T5 (6) + T7 SpTileBeatsSolid (tb6) + T8 PicTileNegShift (tb7) + T9 PicTileBadAttrs (tb8)
          t('clip: a:tile render — default cell at algn tl origin (0,0); ctr + tx/ty shift; clamped tiny/huge cell; bad attrs = default',
            tBlocks.length === 12 && tSvgBlocks.length === 9
              && (tb0.content || '').includes('<pattern id="lctp') && (tb0.content || '').includes('patternUnits="userSpaceOnUse" width="120" height="67.5" x="0" y="0"><image href="data:image/png;base64,') && (tb0.content || '').includes('x="0" y="0" width="120" height="67.5" preserveAspectRatio="none"/></pattern></defs><rect width="100%" height="100%" fill="url(#')
              && (tb1.content || '').includes('width="60" height="16.88" x="120" y="41.56"><image href="data:image/png;base64,')
              && (tb7.content || '').includes('width="1.2" height="6750" x="-100" y="-6530"><image href="data:image/png;base64,')
              && (tb8.content || '').includes('width="120" height="67.5" x="0" y="0"><image href="data:image/png;base64,')
              && (tb6.content || '').includes('width="120" height="67.5" x="0" y="0"><image href="data:image/png;base64,'),
            JSON.stringify({ n: tBlocks.length, svg: tSvgBlocks.length, p0: (tb0.content || '').match(/<pattern[^>]*>/)?.[0] || '', p1: (tb1.content || '').match(/<pattern[^>]*>/)?.[0] || '' }).slice(0, 300));
          const cntImg = (s) => ((s || '').match(/<image /g) || []).length;
          t('clip: a:tile render — flip x doubles cell + 1 mirrored <g>, flip y vertical, flip xy 4 tiles (2w×2h cell)',
            cntImg(tb0.content) === 1 && !/<g transform/.test(tb0.content || '')
              && cntImg(tb2.content) === 2 && (tb2.content || '').includes('width="480" height="101.25" x="-40" y="18.75"') && (tb2.content || '').includes('<g transform="translate(480 0) scale(-1,1)">')
              && cntImg(tb3.content) === 2 && (tb3.content || '').includes('width="120" height="135" x="40" y="0"') && (tb3.content || '').includes('<g transform="translate(0 135) scale(1,-1)">')
              && cntImg(tb4.content) === 4 && (tb4.content || '').includes('width="240" height="135" x="80" y="26.25"')
              && (tb4.content || '').includes('<g transform="translate(240 0) scale(-1,1)">') && (tb4.content || '').includes('<g transform="translate(0 135) scale(1,-1)">') && (tb4.content || '').includes('<g transform="translate(240 135) scale(-1,-1)">'),
            JSON.stringify({ i0: cntImg(tb0.content), ix: cntImg(tb2.content), iy: cntImg(tb3.content), ixy: cntImg(tb4.content), p2: (tb2.content || '').match(/<pattern[^>]*>/)?.[0] || '' }).slice(0, 220));
          t('clip: a:tile render — crop draws each tile via nested viewBox svg; alphaModFix → svg opacity; flipH on block model + roundRect on wrapper (no inner scale); stretch/text controls unchanged',
            !!tb5.id && tb5.flipH === true && !tb5.flipV && !/scale[XY]/.test(tb5.content || '')
              && /^<div style="position:relative;width:100%;height:100%;overflow:hidden;display:block;border-radius:15\.000% \/ 25\.000%;"><svg class="lc-tile" width="100%" height="100%" viewBox="0 0 200 120" preserveAspectRatio="none" style="width:100%;height:100%;display:block;opacity:0\.500;"><defs><pattern id="lctp\d+" patternUnits="userSpaceOnUse" width="60" height="33\.75" x="0" y="0"><svg x="0" y="0" width="60" height="33\.75" viewBox="40 0 80 45" preserveAspectRatio="none"><image href="data:image\/png;base64,[^"]+" x="0" y="0" width="160" height="90" preserveAspectRatio="none"\/><\/svg><\/pattern><\/defs><rect width="100%" height="100%" fill="url\(#lctp\d+\)"\/><\/svg><\/div>$/.test(tb5.content || '')
              && tBlocks.filter((b) => /^<img src="data:image\/png;base64,[^"]+" style="width:100%;height:100%;object-fit:contain;display:block;max-width:none;max-height:none;border:0;border-radius:0;box-shadow:none;background:transparent" alt="">$/.test(b.content || '')).length === 1
              && !tBlocks.some((b) => /平铺上文字/.test(b.content || '') && /lc-tile|background:/.test(b.content || ''))
              && !tBlocks.some((b) => (b.content || '').includes('background:#22AA66')),
            JSON.stringify({ t5: (tb5.content || '').slice(0, 150) }).slice(0, 220));
          let tDomOk = false, tIn = false;
          if (tEl && tb0.id && tb5.id) {
            try {
              const svg0 = tEl.querySelector(`.edit-block[data-bid="${tb0.id}"] svg.lc-tile`);
              const r0 = svg0 ? svg0.getBoundingClientRect() : null;
              const pat0 = svg0 ? svg0.querySelector('pattern') : null;
              const rect0 = svg0 ? svg0.querySelector('rect') : null;
              const pid0 = pat0 ? pat0.getAttribute('id') : '';
              const allIds = Array.from(tEl.querySelectorAll('svg.lc-tile pattern')).map((n) => n.getAttribute('id'));
              // 9 tile img blocks (content) + 1 text imgFill background layer (.eb-fillbg)
              const uniqIds = new Set(allIds).size === allIds.length && allIds.length === 10;
              const be5 = tEl.querySelector(`.edit-block[data-bid="${tb5.id}"]`);
              const wrap5 = be5 && be5.querySelector('div[style*="position:relative"]');
              const svg5 = be5 && be5.querySelector('svg.lc-tile');
              const w5tr = wrap5 ? getComputedStyle(wrap5).transform : '';
              const b5tr = be5 ? getComputedStyle(be5).transform : '';
              const w5br = wrap5 ? getComputedStyle(wrap5).borderTopLeftRadius : '';
              const svg5op = svg5 ? getComputedStyle(svg5).opacity : '';
              tDomOk = !!svg0 && getComputedStyle(svg0).display === 'block' && !!r0 && r0.width > 10 && r0.height > 5
                && /^lctp\d+$/.test(pid0 || '') && (rect0 ? rect0.getAttribute('fill') : '') === `url(#${pid0})` && uniqIds
                && w5tr === 'none' && /matrix\(-1,\s*0,\s*0,\s*1,/.test(b5tr) && be5.style.transformOrigin === '50% 50%'
                && !!w5br && w5br !== '0px' && svg5op === '0.5';
              const srT = slideCanvasScreenRect(tEl);
              tIn = tBlocks.every((b) => {
                const be = tEl.querySelector(`.edit-block[data-bid="${b.id}"]`);
                if (!be) return false;
                const r = be.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && r.left >= srT.x - 8 && r.top >= srT.y - 8 && r.right <= srT.x + srT.w + 8 && r.bottom <= srT.y + srT.h + 10;
              });
            } catch (_) {}
          }
          t('clip: a:tile DOM — svg.lc-tile rendered with real box, 9 unique pattern ids matched by rect fill, flipH on outer block transform (inner wrapper untransformed)/opacity/border-radius computed, blocks in canvas', tDomOk && tIn);
          undo();
          t('clip: one undo removes the pasted tile fixture page', liveSlides().length === npT, `pages=${liveSlides().length}`);
          showSlide(0);
        } catch (e) { t('clip: tile fixture selftest block', false, String(e)); }

        // — PPTX p:sp picture fill + text overlay: parse imgFill (stretch/tile/crop/opacity/geom),
        //   fallbacks (missing/external rel, undecodable tile) to solidFill/gradFill/none, paste model +
        //   .eb-fillbg/.eb-body layering (same-source tile parity with kind img), re-render idempotence,
        //   inline edit + undo/redo, object copy payload, Office HTML —
        try {
          const cvF = document.createElement('canvas'); cvF.width = 160; cvF.height = 90;
          const cxF = cvF.getContext('2d');
          cxF.fillStyle = '#DC1E1E'; cxF.fillRect(0, 0, 80, 45); cxF.fillStyle = '#1EAA3C'; cxF.fillRect(80, 0, 80, 45);
          cxF.fillStyle = '#1E46DC'; cxF.fillRect(0, 45, 80, 45); cxF.fillStyle = '#F0C81E'; cxF.fillRect(80, 45, 80, 45);
          const pngF = Uint8Array.from(atob(cvF.toDataURL('image/png').split(',')[1]), (c) => c.charCodeAt(0));
          const fXf = (x, y, w, h, attrs) => `<a:xfrm${attrs || ''}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const fGeom = (prst, adj) => prst === 'roundRect' && adj != null
            ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`
            : `<a:prstGeom prst="${prst || 'rect'}"><a:avLst/></a:prstGeom>`;
          const fTxt = (txt) => `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>${txt}</a:t></a:r></a:p></p:txBody>`;
          const fSp = (id, name, x, y, w, h, xfAttrs, geomXml, fillXml, txt) =>
            `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${txt ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${fXf(x, y, w, h, xfAttrs)}${geomXml}${fillXml || ''}</p:spPr>${txt ? fTxt(txt) : ''}</p:sp>`;
          const fTileB = '<a:tile sx="50000" sy="25000" tx="635000" ty="-127000" algn="ctr" flip="y"/>';
          const fSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + fSp(2, 'SpFillTextA', 40, 40, 240, 120, ' rot="1800000" flipH="1"', fGeom('roundRect', 25000),
                '<a:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="60000"/></a:blip><a:srcRect l="10000" t="10000" r="20000" b="10000"/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>', '填充文字A')
            + fSp(3, 'SpFillTextTileB', 300, 40, 200, 120, '', fGeom('ellipse'),
                '<a:blipFill><a:blip r:embed="rId2"/>' + fTileB + '</a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>', '平铺文字B')
            + fSp(4, 'SpFillTextSameTileImg', 540, 40, 200, 120, '', fGeom('rect'),
                '<a:blipFill><a:blip r:embed="rId2"/>' + fTileB + '</a:blipFill>', '')
            + fSp(5, 'SpFillTextFallbackSolidC', 40, 200, 240, 100, '', fGeom('rect'),
                '<a:blipFill><a:blip r:embed="rId999"/></a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>', '回退文字C')
            + fSp(6, 'SpFillTextFallbackGradD', 300, 200, 240, 100, '', fGeom('rect'),
                '<a:blipFill><a:blip r:embed="rId4"/><a:tile/></a:blipFill><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0" scaled="1"/></a:gradFill>', '回退文字D')
            + fSp(7, 'SpFillTextControlE', 560, 200, 200, 100, '', fGeom('rect'), '', '对照文字E')
            + fSp(8, 'SpFillTextExternalF', 300, 330, 240, 80, '', fGeom('rect'),
                '<a:blipFill><a:blip r:embed="rId5"/></a:blipFill><a:solidFill><a:srgbClr val="334455"/></a:solidFill>', '外链回退F')
            + '</p:spTree></p:cSld></p:sld>';
          const fPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const fPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const fSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
            + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/>'
            + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/bad.png"/>'
            + '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="http://example.invalid/x.png" TargetMode="External"/>'
            + '</Relationships>';
          const fPptx = zipStore([
            ['ppt/presentation.xml', fPres], ['ppt/_rels/presentation.xml.rels', fPresRels],
            ['ppt/slides/slide1.xml', fSlide], ['ppt/slides/_rels/slide1.xml.rels', fSlideRels],
            ['ppt/media/quad.png', pngF], ['ppt/media/bad.png', Uint8Array.from([1, 2, 3, 4])],
          ]);
          const fParsed = await parsePptxBytes(fPptx);
          const fS0 = fParsed.slides[0] || {};
          const fSl = fS0.shapes || [];
          const fTx = fSl.filter((x) => x.kind === 'text');
          const fIm = fSl.filter((x) => x.kind === 'img');
          const shA = fTx.find((x) => /填充文字A/.test(x.text || '')) || {};
          const shB = fTx.find((x) => /平铺文字B/.test(x.text || '')) || {};
          const shC = fTx.find((x) => /回退文字C/.test(x.text || '')) || {};
          const shD = fTx.find((x) => /回退文字D/.test(x.text || '')) || {};
          const shE = fTx.find((x) => /对照文字E/.test(x.text || '')) || {};
          const shF = fTx.find((x) => /外链回退F/.test(x.text || '')) || {};
          const shI = fIm[0] || {};
          t('clip: p:sp text+blipFill parse — stretch text keeps text + imgFill(src/crop/opacity/geom) beats solidFill; tile text gets imgFill.tile; shape rot/flip stay top-level; no-text img unchanged',
            fS0.skipped === 0 && fSl.length === 7 && fTx.length === 6 && fIm.length === 1
              && shA.kind === 'text' && shA.imgFill && /^data:image\/png;base64,/.test(shA.imgFill.src || '')
              && shA.imgFill.crop && shA.imgFill.crop.l === 0.1 && shA.imgFill.crop.t === 0.1 && shA.imgFill.crop.r === 0.2 && shA.imgFill.crop.b === 0.1
              && shA.imgFill.opacity === 0.6 && !('tile' in shA.imgFill) && shA.imgFill.geom && shA.imgFill.geom.prst === 'roundRect' && shA.imgFill.geom.adj === 0.25
              && !('bg' in shA) && shA.rot === 30 && shA.flipH === true && !shA.flipV
              && !('rot' in shA.imgFill) && !('flipH' in shA.imgFill) && !('flipV' in shA.imgFill)
              && shB.kind === 'text' && shB.imgFill && shB.imgFill.tile && shB.imgFill.tile.sx === 0.5 && shB.imgFill.tile.sy === 0.25
              && shB.imgFill.tile.tx === 50 && shB.imgFill.tile.ty === -10 && shB.imgFill.tile.algn === 'ctr' && shB.imgFill.tile.flip === 'y'
              && shB.imgFill.tile.w === 60 && shB.imgFill.tile.h === 16.88 && shB.imgFill.geom && shB.imgFill.geom.prst === 'ellipse'
              && !('crop' in shB.imgFill) && !('opacity' in shB.imgFill) && !('bg' in shB)
              && shI.kind === 'img' && shI.tile && shI.tile.w === 60 && shI.tile.h === 16.88 && !('imgFill' in shI),
            JSON.stringify({ n: fSl.length, tx: fTx.length, im: fIm.length, a: shA.imgFill && { crop: shA.imgFill.crop, op: shA.imgFill.opacity, g: shA.imgFill.geom, rot: shA.rot, fh: shA.flipH }, bTile: shB.imgFill && shB.imgFill.tile, iTile: shI.tile }).slice(0, 420));
          t('clip: p:sp text+blipFill fallbacks — missing rel → solidFill bg; undecodable tile → gradFill bg; external rel → solidFill bg; plain text keeps no bg/imgFill',
            shC.kind === 'text' && !shC.imgFill && shC.bg === '#22AA66'
              && shD.kind === 'text' && !shD.imgFill && /linear-gradient/.test(shD.bg || '')
              && shE.kind === 'text' && !shE.imgFill && !('bg' in shE)
              && shF.kind === 'text' && !shF.imgFill && shF.bg === '#334455',
            JSON.stringify({ c: shC.bg, d: shD.bg, e: shE.bg, f: shF.bg, cFill: !!shC.imgFill, dFill: !!shD.imgFill, fFill: !!shF.imgFill }).slice(0, 300));

          const npF = liveSlides().length;
          const sidF = await pastePptxSlideAsNewSlide(fParsed, 0);
          const fBlocks = sidF ? (slideStoreBySid(sidF).blocks || []) : [];
          const fEl = liveSlides().find((s) => sidOf(s) === sidF);
          const bA = fBlocks.find((b) => /填充文字A/.test(b.content || '')) || {};
          const bB = fBlocks.find((b) => /平铺文字B/.test(b.content || '')) || {};
          const bI = fBlocks.find((b) => !b.imgFill && /<svg class="lc-tile"/.test(b.content || '')) || {};
          const bC = fBlocks.find((b) => /回退文字C/.test(b.content || '')) || {};
          const bD = fBlocks.find((b) => /回退文字D/.test(b.content || '')) || {};
          const bE = fBlocks.find((b) => /对照文字E/.test(b.content || '')) || {};
          const bF = fBlocks.find((b) => /外链回退F/.test(b.content || '')) || {};
          let elA = fEl && bA.id ? fEl.querySelector(`.edit-block[data-bid="${bA.id}"]`) : null;
          let bgA = elA ? elA.querySelector(':scope > .eb-fillbg') : null;
          const bodyA = elA ? elA.querySelector(':scope > .eb-body') : null;
          const elB = fEl && bB.id ? fEl.querySelector(`.edit-block[data-bid="${bB.id}"]`) : null;
          const bgB = elB ? elB.querySelector(':scope > .eb-fillbg') : null;
          const bodyB = elB ? elB.querySelector(':scope > .eb-body') : null;
          const elI = fEl && bI.id ? fEl.querySelector(`.edit-block[data-bid="${bI.id}"]`) : null;
          const bodyI = elI ? elI.querySelector(':scope > .eb-body') : null;
          const svgB = bgB ? bgB.querySelector('svg.lc-tile') : null;
          const patB = svgB ? svgB.querySelector('pattern') : null;
          const svgI = bodyI ? bodyI.querySelector('svg.lc-tile') : null;
          const patI = svgI ? svgI.querySelector('pattern') : null;
          const tileAttrSame = !!(patB && patI && svgB && svgI && ['width', 'height', 'x', 'y'].every((k) => patB.getAttribute(k) === patI.getAttribute(k)));
          const bgAComp = bgA ? getComputedStyle(bgA) : {};
          const bodyAComp = bodyA ? getComputedStyle(bodyA) : {};
          const A1 = !!(bA.imgFill && fBlocks.length === 7 && elA && bgA && bodyA);
          const A2 = !!(elA && bgA && bodyA && Array.from(elA.children).indexOf(bgA) >= 0 && Array.from(elA.children).indexOf(bgA) < Array.from(elA.children).indexOf(bodyA) && bgA.previousElementSibling !== bodyA && bodyA.previousElementSibling === bgA);
          const A3 = !!(bgA && bodyA && bgA.style.position === 'absolute' && bgA.style.overflow === 'hidden' && bgA.style.pointerEvents === 'none' && bgAComp.top === '0px' && bgAComp.right === '0px' && bgAComp.bottom === '0px' && bgAComp.left === '0px' && bodyA.style.position === 'relative' && bodyAComp.zIndex === '1');
          const A4 = !!(bodyA && bgA && !bodyA.querySelector('.eb-fillbg') && !bodyA.querySelector('img') && !/data:image/.test(bodyA.innerHTML) && /data:image\/png;base64,/.test(bgA.innerHTML));
          const A5 = !!(bgA && bgA.innerHTML.includes('width:142.857%') && bgA.innerHTML.includes('height:125.000%') && bgA.innerHTML.includes('left:-14.286%') && bgA.innerHTML.includes('top:-12.500%') && bgA.innerHTML.includes('opacity:0.600;') && bgA.innerHTML.includes('border-radius:12.500% / 25.000%;'));
          const A6 = !!(bodyA && /填充文字A/.test(bodyA.innerText || '') && /填充文字A/.test(bA.content || '') && !/data:image|<img|<svg|eb-fillbg/.test(bA.content || '') && bA.rot === 30 && bA.flipH === true && bA.imgFillW === 240 && bA.imgFillH === 120);
          const A7 = !!(elA && /rotate\(30deg\) scaleX\(-1\)/.test(elA.style.transform || '') && getComputedStyle(bgA).transform === 'none' && bodyAComp.transform === 'none');
          const A8 = !!(bB.imgFill && bB.imgFill.tile && bB.imgFill.tile.flip === 'y' && bB.imgFillW === 200 && bB.imgFillH === 120 && !!svgB && !!patB && patB.getAttribute('width') === '60' && patB.getAttribute('height') === '33.76' && patB.getAttribute('x') === '120' && patB.getAttribute('y') === '41.56' && svgB.getAttribute('viewBox') === '0 0 200 120' && /<g transform="translate\(0 33.76\) scale\(1,-1\)">/.test(bgB.innerHTML));
          const A9 = !!(tileAttrSame && !!svgI && svgI.getAttribute('viewBox') === '0 0 200 120' && !/<svg|data:image/.test(bB.content || '') && /平铺文字B/.test(bodyB.innerText || ''));
          const AOk = A1 && A2 && A3 && A4 && A5 && A6 && A7 && A8 && A9;
          t('clip: p:sp text+imgFill paste — model keeps imgFill (+source pt box); .eb-fillbg direct child before .eb-body (abs inset0 pointer-events none), body relative z1; stretch crop/opacity/geom + tile DOM match same-source img tile; bg not in content/body', AOk,
            JSON.stringify({ A1, A2, A3, A4, A5, A6, A7, A8, A9, n: fBlocks.length, bg: !!bgA, order: elA && bgA && bodyA ? Array.from(elA.children).map((n) => n.className || n.tagName) : [], aTf: elA && elA.style.transform, bgSt: bgA ? [bgA.style.position, bgA.style.overflow, bgA.style.pointerEvents, bgAComp.top, bgAComp.right, bgAComp.bottom, bgAComp.left, bgA.style.inset, bgAComp.inset] : [], bTf: getComputedStyle(bgA).transform, bodyTf: bodyAComp.transform, bgHtml: bgA ? bgA.innerHTML.replace(/base64,[^"']+/, 'base64,...').slice(0, 500) : '', patB: patB ? patB.outerHTML.slice(0, 150) : '', patI: patI ? patI.outerHTML.slice(0, 150) : '', same: tileAttrSame, bBfill: bB.imgFill && { w: bB.imgFillW, h: bB.imgFillH, tile: bB.imgFill.tile } }).slice(0, 900));
          const elC = fEl && bC.id ? fEl.querySelector(`.edit-block[data-bid="${bC.id}"]`) : null;
          const elE = fEl && bE.id ? fEl.querySelector(`.edit-block[data-bid="${bE.id}"]`) : null;
          const elF = fEl && bF.id ? fEl.querySelector(`.edit-block[data-bid="${bF.id}"]`) : null;
          const ctrlOk = !!(elC && elE && elF
            && !elC.querySelector(':scope > .eb-fillbg') && !elE.querySelector(':scope > .eb-fillbg') && !elF.querySelector(':scope > .eb-fillbg')
            && !bC.imgFill && !bE.imgFill && !bF.imgFill
            && elC.querySelector(':scope > .eb-body').style.position === '' && elC.querySelector(':scope > .eb-body').style.zIndex === ''
            && elE.querySelector(':scope > .eb-body').style.position === '' && elE.querySelector(':scope > .eb-body').style.zIndex === ''
            && /background:#22AA66/.test(bC.content || '') && !/background:/.test(bE.content || '')
            && /linear-gradient/.test(bD.content || '') && /334455/.test(bF.content || ''));
          t('clip: p:sp text+imgFill controls — no-imgFill blocks (solid/grad fallback + plain text) have no .eb-fillbg and keep legacy body style/background markup', ctrlOk,
            JSON.stringify({ c: elC && elC.querySelector(':scope > .eb-fillbg'), e: elE && elE.querySelector(':scope > .eb-fillbg'), cPos: elC && elC.querySelector(':scope > .eb-body').style.position, bC: (bC.content || '').slice(0, 120), bE: (bE.content || '').slice(0, 120) }).slice(0, 360));

          // re-render idempotence + removal cleanup
          const bgAHtml0 = bgA ? bgA.innerHTML : '';
          const patIdB0 = patB ? patB.getAttribute('id') : '';
          const reA = renderBlock(fEl, sidF, bA);
          const bgARe = reA.querySelector(':scope > .eb-fillbg');
          const idemA = !!(bgARe && bgARe === bgA && reA.querySelectorAll(':scope > .eb-fillbg').length === 1 && bgARe.innerHTML === bgAHtml0);
          const reB = renderBlock(fEl, sidF, bB);
          const bgBRe = reB.querySelector(':scope > .eb-fillbg');
          const patB1 = bgBRe && bgBRe.querySelector('pattern') ? bgBRe.querySelector('pattern').getAttribute('id') : '';
          const idemB = !!(bgBRe && bgBRe === bgB && patIdB0 && patB1 === patIdB0 && reB.querySelectorAll(':scope > .eb-fillbg').length === 1);
          const idemStable = idemA && idemB;
          const noModel = Object.assign({}, bA); delete noModel.imgFill; delete noModel.imgFillW; delete noModel.imgFillH;
          const reNo = renderBlock(fEl, sidF, noModel);
          const noBody = reNo.querySelector(':scope > .eb-body');
          const removeOk = !reNo.querySelector(':scope > .eb-fillbg') && noBody && noBody.style.position === '' && noBody.style.zIndex === ''
            && /填充文字A/.test(noBody.innerText || '');
          const reBack = renderBlock(fEl, sidF, bA);
          const bgBack = reBack.querySelector(':scope > .eb-fillbg');
          const bodyBack = reBack.querySelector(':scope > .eb-body');
          const restoreOk = !!bgBack && !!bodyBack && bgBack.nextElementSibling === bodyBack
            && reBack.querySelectorAll(':scope > .eb-fillbg').length === 1
            && bodyBack.style.position === 'relative' && getComputedStyle(bodyBack).zIndex === '1'
            && /填充文字A/.test(bodyBack.innerText || '');
          t('clip: p:sp text+imgFill renderBlock re-render is idempotent (same .eb-fillbg node/pattern id), removes layer+body stacking when imgFill dropped, recreates before .eb-body when restored',
            idemStable && removeOk && restoreOk,
            JSON.stringify({ idemA, idemB, idemStable, removeOk, restoreOk, patB0: patIdB0, patB1 }).slice(0, 260));
          elA = reBack; bgA = bgBack; const bodyA2 = bodyBack;

          // object copy payload: model imgFill preserved, external HTML self-contained bg + text, plain text only
          clearSelection(true); clearAuthoredSelection(true); clearExtraSel(); if (elA) selectBlock(elA);
          const fPay = collectSelectionClipboardPayload();
          const fIt = fPay && fPay.items && fPay.items[0];
          const fStr = fPay ? copyPayloadStrings(fPay) : { html: '', plain: '' };
          const payOk = !!(fIt && fIt.kind === 'block' && fIt.model && fIt.model.imgFill
            && JSON.stringify(fIt.model.imgFill) === JSON.stringify(bA.imgFill)
            && fIt.isImg === false && /填充文字A/.test(fIt.plain || '') && !/data:image/.test(fIt.plain || '')
            && /data:image\/png;base64,/.test(fIt.html || '') && /填充文字A/.test(fIt.html || '')
            && /opacity:0\.600/.test(fIt.html || '') && /border-radius:12\.500% \/ 25\.000%/.test(fIt.html || '')
            && fStr.html.startsWith('<!--lcdeck-clip:') && /data:image\/png;base64,/.test(fStr.html) && /填充文字A/.test(fStr.html)
            && /填充文字A/.test(fStr.plain || '') && !/data:image/.test(fStr.plain || ''));
          let payCOk = false;
          if (elC) {
            clearExtraSel(); clearSelection(true); selectBlock(elC);
            const fPayC = collectSelectionClipboardPayload();
            const fItC = fPayC && fPayC.items && fPayC.items[0];
            payCOk = !!(fItC && fItC.model && !fItC.model.imgFill && !/data:image/.test(fItC.html || '') && /回退文字C/.test(fItC.html || '') && /回退文字C/.test(fItC.plain || ''));
          }
          clearExtraSel(); clearSelection(true);
          t('clip: p:sp text+imgFill object copy — payload model.imgFill preserved; external HTML self-contained (data URL bg + text, opacity/geom) while plain stays text only; control no data image', payOk && payCOk,
            JSON.stringify({ payOk, payCOk, html: fIt ? fIt.html.slice(0, 180) : '', plain: fIt ? fIt.plain : '' }).slice(0, 360));

          // Office HTML: single absolute box per block with bg layer + text layer, transform preserved, no duplicate text/box; controls no fill layer
          const offF = fEl ? (buildOfficeSlideHtml(fEl) || '') : '';
          const fillLayerCnt = (offF.match(/position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;pointer-events:none;/g) || []).length;
          const offOk = /transform:rotate\(30deg\) scaleX\(-1\)/.test(offF) && /transform-origin:50% 50%/.test(offF)
            && (offF.match(/transform:rotate\(30deg\) scaleX\(-1\)/g) || []).length === 1
            && (offF.match(/填充文字A/g) || []).length === 1 && (offF.match(/平铺文字B/g) || []).length === 1
            && (offF.match(/回退文字C/g) || []).length === 1 && (offF.match(/对照文字E/g) || []).length === 1
            && fillLayerCnt === 2
            && /data:image\/png;base64,/.test(offF) && /<svg class="lc-tile"/.test(offF)
            && /border-radius:12\.500% \/ 25\.000%/.test(offF) && /opacity:0\.600/.test(offF);
          t('clip: p:sp text+imgFill Office HTML — one absolute box with bg layer + text layer inside; rot/flip transform kept; tile/crop/opacity/geom present; text appears once; only imgFill blocks get fill layer', offOk,
            JSON.stringify({ fillLayerCnt, aOnce: (offF.match(/填充文字A/g) || []).length, cOnce: (offF.match(/回退文字C/g) || []).length, tf: (offF.match(/transform:rotate[^;]+/) || []).slice(0, 2) }).slice(0, 300));

          // inline edit + undo/redo (flipH+rot block: counter only on .eb-body, bg layer stays, model.imgFill constant)
          const baseContent = bA.content;
          const baseFill = JSON.stringify(bA.imgFill);
          const rA2 = bodyA2.getBoundingClientRect();
          bodyA2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: rA2.left + 8, clientY: rA2.top + 8 }));
          const edEnter = textEditEl === bodyA2;
          const editInOk = edEnter === true && textEditEl === bodyA2 && bodyA2.dataset.lcEditCounter === '1'
            && bodyA2.style.transform === 'scaleX(-1)' && bodyA2.classList.contains('lc-inline-editing')
            && !!elA.querySelector(':scope > .eb-fillbg') && !elA.querySelector(':scope > .eb-fillbg').hasAttribute('data-lc-edit-counter')
            && getComputedStyle(elA.querySelector(':scope > .eb-fillbg')).transform === 'none';
          const txtNode = bodyA2.firstElementChild;
          if (txtNode) txtNode.textContent = '填充文字A改';
          bodyA2.dispatchEvent(new Event('input', { bubbles: true }));
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          const bAe = slideStoreBySid(sidF).blocks.find((b) => b.id === bA.id) || {};
          const editOutOk = textEditEl == null && bodyA2.style.transform === '' && !bodyA2.hasAttribute('data-lc-edit-counter')
            && /填充文字A改/.test(bAe.content || '') && JSON.stringify(bAe.imgFill) === baseFill
            && !!elA.querySelector(':scope > .eb-fillbg') && /填充文字A改/.test((elA.querySelector(':scope > .eb-body') || {}).innerText || '');
          undo();
          const bAu = slideStoreBySid(sidF).blocks.find((b) => b.id === bA.id) || {};
          const elAu = fEl.querySelector(`.edit-block[data-bid="${bA.id}"]`);
          const undOk = bAu.content === baseContent || (!/填充文字A改/.test(bAu.content || '') && /填充文字A/.test(bAu.content || ''));
          const undoOk = !!(elAu && elAu.querySelector(':scope > .eb-fillbg') && elAu.querySelector(':scope > .eb-fillbg').innerHTML.includes('data:image/png;base64,')
            && /填充文字A/.test((elAu.querySelector(':scope > .eb-body') || {}).innerText || '')
            && JSON.stringify(bAu.imgFill) === baseFill && undOk);
          redo();
          const bAr = slideStoreBySid(sidF).blocks.find((b) => b.id === bA.id) || {};
          const elAr = fEl.querySelector(`.edit-block[data-bid="${bA.id}"]`);
          const redoOk = !!(elAr && elAr.querySelector(':scope > .eb-fillbg') && elAr.querySelector(':scope > .eb-fillbg').innerHTML.includes('data:image/png;base64,')
            && /填充文字A改/.test(bAr.content || '') && JSON.stringify(bAr.imgFill) === baseFill
            && /填充文字A改/.test((elAr.querySelector(':scope > .eb-body') || {}).innerText || ''));
          t('clip: p:sp text+imgFill inline edit — dblclick/beginTextEdit counter only on .eb-body (bg layer stays under outer transform); input updates model.content, Esc clears; single undo/redo restores text + bg model.imgFill', editInOk && editOutOk && undoOk && redoOk,
            JSON.stringify({ editInOk, editOutOk, undoOk, redoOk, bAu: (bAu.content || '').slice(-40), bAr: (bAr.content || '').slice(-40) }).slice(0, 380));

          let fGuard = 0;
          while (liveSlides().length > npF && fGuard++ < 12) undo();
          t('clip: p:sp text+imgFill paste — undo history removes the pasted page', liveSlides().length === npF, `pages=${liveSlides().length} guards=${fGuard}`);
          showSlide(0);
        } catch (e) { t('clip: sp image fill + text overlay selftest block', false, String(e)); }

        // — PPTX a:xfrm@rot (shape rotation): parse (positive / negative / >360 / zero / invalid /
        //   fractional rounding), payload passthrough, DOM inline+computed transform, rotated
        //   drag/resize (local-axis projection + fixed anchor), handle counter-rotation, undo/redo, Office HTML —
        try {
          const cvR = document.createElement('canvas'); cvR.width = 160; cvR.height = 90;
          const cxR = cvR.getContext('2d');
          cxR.fillStyle = '#DC1E1E'; cxR.fillRect(0, 0, 80, 45); cxR.fillStyle = '#1EAA3C'; cxR.fillRect(80, 0, 80, 45);
          cxR.fillStyle = '#1E46DC'; cxR.fillRect(0, 45, 80, 45); cxR.fillStyle = '#F0C81E'; cxR.fillRect(80, 45, 80, 45);
          const pngR = Uint8Array.from(atob(cvR.toDataURL('image/png').split(',')[1]), (c) => c.charCodeAt(0));
          const rXf = (x, y, w, h, rot) => `<a:xfrm${rot == null ? '' : ` rot="${rot}"`}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
          const rGeom = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
          const rBlip = '<a:blip r:embed="rId2"/>';
          const rStr = '<a:stretch><a:fillRect/></a:stretch>';
          const rPic = (id, name, x, y, w, h, rot) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${rBlip}${rStr}</p:blipFill><p:spPr>${rXf(x, y, w, h, rot)}${rGeom}</p:spPr></p:pic>`;
          const rSp = (id, name, x, y, w, h, rot, fill, txt) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${txt ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${rXf(x, y, w, h, rot)}${rGeom}${fill || ''}</p:spPr>${txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>${txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          const rCell = (t) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:rPr><a:t>${t}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
          const rTbl = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="11" name="TableRot60"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm rot="3600000"><a:off x="${240 * 12700}" y="${320 * 12700}"/><a:ext cx="${200 * 12700}" cy="${120 * 12700}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="${100 * 12700}"/><a:gridCol w="${100 * 12700}"/></a:tblGrid><a:tr h="${60 * 12700}">${rCell('表A1')}${rCell('表B1')}</a:tr><a:tr h="${60 * 12700}">${rCell('表A2')}${rCell('表B2')}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
          const rGrp = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="13" name="GrpRot"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm rot="1800000"><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/><a:chOff x="0" y="0"/><a:chExt cx="12192000" cy="6858000"/></a:xfrm></p:grpSpPr>${rPic(14, 'GrpChildPic', 680, 320, 200, 120, null)}</p:grpSp>`;
          const rSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + rPic(2, 'PicRot30', 20, 20, 200, 120, 1800000)
            + rPic(3, 'PicRotNeg90', 240, 20, 200, 120, -5400000)
            + rPic(4, 'PicRot450', 460, 20, 200, 120, 27000000)
            + rPic(5, 'PicRotZero', 680, 20, 200, 120, 0)
            + rPic(6, 'PicRotBad', 20, 170, 200, 120, 'abc')
            + rSp(7, 'SpTextRot45', 240, 170, 200, 120, 2700000, '', '旋转文本')
            + rSp(8, 'SpFillRot90', 460, 170, 200, 120, 5400000, '<a:solidFill><a:srgbClr val="3366CC"/></a:solidFill>', '')
            + rSp(9, 'SpImgRot120', 680, 170, 200, 120, 7230000, '<a:blipFill>' + rBlip + rStr + '</a:blipFill>', '')
            + rSp(10, 'SpTileRot60', 20, 320, 200, 120, 3600000, '<a:blipFill>' + rBlip + '<a:tile/></a:blipFill>', '')
            + rTbl
            + rSp(12, 'TextControl', 460, 320, 200, 120, null, '', '旋转对照')
            + rGrp
            + '</p:spTree></p:cSld></p:sld>';
          const rPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const rPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const rSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const rPptx = zipStore([
            ['ppt/presentation.xml', rPres], ['ppt/_rels/presentation.xml.rels', rPresRels],
            ['ppt/slides/slide1.xml', rSlide], ['ppt/slides/_rels/slide1.xml.rels', rSlideRels],
            ['ppt/media/quad.png', pngR],
          ]);
          const rParsed = await parsePptxBytes(rPptx);
          const rS0 = rParsed.slides[0] || {};
          const rSl = rS0.shapes || [];
          const rI = rSl.filter((x) => x.kind === 'img'), rF = rSl.filter((x) => x.kind === 'fill'), rTx = rSl.filter((x) => x.kind === 'text'), rTb = rSl.filter((x) => x.kind === 'table');
          const rRotOf = (x) => (x && 'rot' in x ? x.rot : null);
          const rT1 = rTx.find((x) => /旋转文本/.test(x.text || '')) || {};
          const rT2 = rTx.find((x) => /旋转对照/.test(x.text || '')) || {};
          // GrpRot: full-slide group (sx=sy=1) rotated 30° clockwise about the slide centre
          // (480,270); its child pic 680,320,200×120 (centre 780,380) must land at the rotated
          // centre − half size, keep w/h, and inherit rot=30 (own rot 0 + ancestor 30).
          const rGTh = 30 * Math.PI / 180;
          const rGex = 480 + 300 * Math.cos(rGTh) - 110 * Math.sin(rGTh) - 100;
          const rGey = 270 + 300 * Math.sin(rGTh) + 110 * Math.cos(rGTh) - 60;
          t('clip: a:xfrm@rot parses — positive 30°, negative -90°→270°, >360° 450°→90°, zero/invalid → no rot field',
            rS0.skipped === 0 && rSl.length === 12 && rI.length === 8 && rF.length === 1 && rTx.length === 2 && rTb.length === 1
              && rRotOf(rI[0]) === 30 && rRotOf(rI[1]) === 270 && rRotOf(rI[2]) === 90 && rRotOf(rI[3]) === null && rRotOf(rI[4]) === null
              && !('rot' in rI[3]) && !('rot' in rI[4]),
            JSON.stringify(rSl.map((x) => ({ k: x.kind, r: rRotOf(x) }))).slice(0, 300));
          t('clip: a:xfrm@rot — text/fill/img/tile/table payloads carry rot; fractional 120.5° → 2 decimals; grpSp rot propagates to the child (rot summed, centre rotated about group centre)',
            rRotOf(rT1) === 45 && !!rT1.html && rRotOf(rT2) === null
              && rRotOf(rF[0]) === 90
              && rRotOf(rI[5]) === 120.5 && rRotOf(rI[6]) === 60 && !!rI[6].tile && rI[6].tile.w === 120 && rI[6].tile.h === 67.5
              && rRotOf(rTb[0]) === 60
              && rRotOf(rI[7]) === 30 && Math.abs(rI[7].x - rGex) <= 0.011 && Math.abs(rI[7].y - rGey) <= 0.011
              && rI[7].w === 200 && rI[7].h === 120,
            JSON.stringify({ t1: rRotOf(rT1), f: rRotOf(rF[0]), i5: rRotOf(rI[5]), i6: rRotOf(rI[6]), tb: rRotOf(rTb[0]),
              g: { rot: rRotOf(rI[7]), x: rI[7].x, y: rI[7].y, w: rI[7].w, h: rI[7].h, ex: +rGex.toFixed(2), ey: +rGey.toFixed(2) } }).slice(0, 300));
          const npR = liveSlides().length;
          const sidR = await pastePptxSlideAsNewSlide(rParsed, 0);
          const rBlocks = sidR ? (slideStoreBySid(sidR).blocks || []) : [];
          const rElSlide = liveSlides().find((s) => sidOf(s) === sidR);
          let rDomOk = false, rOfficeOk = false, rResizeOk = false, rAnchorOk = false, rDragOk = false, rUndoOk = false, rRedoOk = false, rGeomKeepOk = false;
          let rCapFallbackOk = false, rCapFallbackDetail = '';
          let rFlowFitOk = false, rFlowFitDetail = '';
          if (rElSlide && rBlocks.length === 12) {
            const rEl0 = rElSlide.querySelector(`.edit-block[data-bid="${rBlocks[0].id}"]`);
            const rEl1 = rElSlide.querySelector(`.edit-block[data-bid="${rBlocks[1].id}"]`);
            const rEl3 = rElSlide.querySelector(`.edit-block[data-bid="${rBlocks[3].id}"]`);
            const rHd0 = rEl0 && rEl0.querySelector(':scope > .eb-handle');
            const rHd3 = rEl3 && rEl3.querySelector(':scope > .eb-handle');
            // paste normalises 960pt-wide source coords onto the slide's local box; the non-rotated
            // control (same 200x120pt box) gives the local pt→px factor, so the rotated 30° block
            // must carry the same layout w/h and the same proportional 20pt inset.
            const rK = rBlocks[3].w / 200;
            const rExpIn20 = Math.round(20 * rK);
            rDomOk = !!rEl0 && !!rEl1 && !!rEl3
              && rBlocks[0].x === rExpIn20 && rBlocks[0].y === rExpIn20
              && rBlocks[0].w === rBlocks[3].w && rBlocks[0].h === rBlocks[3].h && rBlocks[0].rot === 30
              && rBlocks[3].h === Math.round(120 * rK)
              && rBlocks[1].rot === 270 && rBlocks[2].rot === 90 && !('rot' in rBlocks[3]) && !('rot' in rBlocks[4])
              && rBlocks[5].rot === 45 && rBlocks[6].rot === 90 && rBlocks[7].rot === 120.5 && rBlocks[8].rot === 60 && rBlocks[9].rot === 60
              && !('rot' in rBlocks[10]) && rBlocks[11].rot === 30
              && Math.abs(rBlocks[11].x - Math.round((rGex + 100) * rK - 100 * rK)) <= 1
              && Math.abs(rBlocks[11].y - Math.round((rGey + 60) * rK - 60 * rK)) <= 1
              && Math.abs(rBlocks[11].w - rBlocks[3].w) <= 1 && Math.abs(rBlocks[11].h - rBlocks[3].h) <= 1
              && rEl0.style.transform === `translate(${rBlocks[0].x}px, ${rBlocks[0].y}px) rotate(30deg)`
              && rEl0.style.transformOrigin === '50% 50%'
              && /^matrix\(0\.866025, 0\.5, -0\.5, 0\.866025, /.test(getComputedStyle(rEl0).transform)
              && (rEl1.style.transform || '').includes('rotate(270deg)')
              && rEl3.style.transform === `translate(${rBlocks[3].x}px, ${rBlocks[3].y}px)`
              && rEl3.style.transformOrigin === ''
              && /^matrix\(1, 0, 0, 1, /.test(getComputedStyle(rEl3).transform)
              && rEl0.querySelectorAll(':scope > .eb-rs').length === 8
              && !!rHd0 && rHd0.style.transform === 'rotate(-30deg)'
              && !!rHd3 && rHd3.style.transform === '',
              JSON.stringify({ rots: rBlocks.map((b) => (b.rot == null ? null : b.rot)), t0: rEl0 && rEl0.style.transform, cs0: rEl0 && getComputedStyle(rEl0).transform, h0: rHd0 && rHd0.style.transform }).slice(0, 300);
            const rOffice = buildOfficeSlideHtml(rElSlide) || '';
            const rCR = slideCanvasScreenRect(rElSlide);
            const rPtPerPx = 960 / Math.max(1, rCR.w);
            const rOv = rElSlide.querySelector('.edit-overlay');
            const rSc = (rOv && rOv.offsetWidth) ? (rOv.getBoundingClientRect().width / rOv.offsetWidth) : 1;
            const rWPt = ((rEl0.offsetWidth || 0) * rSc * rPtPerPx).toFixed(1), rHPt = ((rEl0.offsetHeight || 0) * rSc * rPtPerPx).toFixed(1);
            rOfficeOk = (rOffice.match(/transform:rotate\(/g) || []).length === 9
              && !/rotate\(0deg\)/.test(rOffice)
              && rOffice.includes(`width:${rWPt}pt;height:${rHPt}pt;transform:rotate(30deg);transform-origin:50% 50%;`)
              && rOffice.includes('transform:rotate(270deg);')
              && rOffice.includes('transform:rotate(120.5deg);')
              && rOffice.includes('transform:rotate(60deg);');
            // --- rotated resize: pointer projected onto local axes, NW anchor stays put ---
            const rSe = rEl0.querySelector(':scope > .eb-rs-se');
            const rX0 = rBlocks[0].x, rY0 = rBlocks[0].y, rW0 = rBlocks[0].w, rH0 = rBlocks[0].h;
            const rTh = 30 * Math.PI / 180, rCo = Math.cos(rTh), rSi = Math.sin(rTh);
            const rAnchor = (x, y, w, h) => ({ x: x + w / 2 + rCo * (-w / 2) - rSi * (-h / 2), y: y + h / 2 + rSi * (-w / 2) + rCo * (-h / 2) });
            const rA0 = rAnchor(rX0, rY0, rW0, rH0);
            const rPe = (type, x, y, pid) => new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: pid });
            let rRx = rX0, rRy = rY0, rRw = rW0, rRh = rH0, rEw = rW0, rEh = rH0;
            if (rSe) {
              const rSeR = rSe.getBoundingClientRect();
              const rsx = rSeR.left + rSeR.width / 2, rsy = rSeR.top + rSeR.height / 2;
              rSe.dispatchEvent(rPe('pointerdown', rsx, rsy, 41));
              rSe.dispatchEvent(rPe('pointermove', rsx + 70, rsy + 60, 41));
              const rLx = 70 / rSc, rLy = 60 / rSc;
              const rDu = rCo * rLx + rSi * rLy, rDv = -rSi * rLx + rCo * rLy;
              rEw = Math.round(rW0 + rDu); rEh = Math.round(rH0 + rDv);
              rRw = rBlocks[0].w; rRh = rBlocks[0].h; rRx = rBlocks[0].x; rRy = rBlocks[0].y;
              const rA1 = rAnchor(rRx, rRy, rRw, rRh);
              rAnchorOk = Math.hypot(rA1.x - rA0.x, rA1.y - rA0.y) <= 1.5;
              rResizeOk = Math.abs(rRw - rEw) <= 1 && Math.abs(rRh - rEh) <= 1 && rRw !== rW0 && rRh !== rH0 && rBlocks[0].rot === 30
                && rEl0.style.transform === `translate(${rRx}px, ${rRy}px) rotate(30deg)`
                && rEl0.style.width === rRw + 'px' && rEl0.style.height === rRh + 'px'
                && ((rEl0.querySelector(':scope > .eb-handle') || {}).style || {}).transform === 'rotate(-30deg)';
              rSe.dispatchEvent(rPe('pointerup', rsx + 70, rsy + 60, 41));
              saveNow();
            }
            // --- rotated drag: slideLocalScale delta (not AABB), no snap, rot kept ---
            const rGx0 = rBlocks[0].x, rGy0 = rBlocks[0].y;
            const rElR = rEl0.getBoundingClientRect();
            const rCx = rElR.left + rElR.width / 2, rCy = rElR.top + rElR.height / 2;
            rEl0.dispatchEvent(rPe('pointerdown', rCx, rCy, 42));
            window.dispatchEvent(rPe('pointermove', rCx + 64, rCy + 32, 42));
            const rEx = Math.round(rGx0 + 64 / rSc), rEy = Math.round(rGy0 + 32 / rSc);
            rDragOk = rBlocks[0].x === rEx && rBlocks[0].y === rEy && rBlocks[0].rot === 30
              && rEl0.style.transform === `translate(${rEx}px, ${rEy}px) rotate(30deg)`;
            window.dispatchEvent(rPe('pointerup', rCx + 64, rCy + 32, 42));
            saveNow();
            // --- undo/redo keep rot: undo → post-resize, undo → initial, redo ×2 → drag-final ---
            const rModel0 = () => ((slideStoreBySid(sidR).blocks || []).find((b) => b.id === rBlocks[0].id) || {});
            // undo/redo can rebuild the slide node, so always re-resolve the live element (a stale
            // detached node has no selectedInfo and would break selectBlock-rooted geometry ops).
            const rSlideNow = () => liveSlides().find((s) => sidOf(s) === sidR) || rElSlide;
            const rEl0Now = () => rSlideNow().querySelector(`.edit-block[data-bid="${rBlocks[0].id}"]`);
            undo();
            const rU1 = rModel0();
            rUndoOk = rU1.w === rRw && rU1.h === rRh && rU1.x === rRx && rU1.y === rRy && rU1.rot === 30
              && (rEl0Now() || {}).style.transform === `translate(${rU1.x}px, ${rU1.y}px) rotate(30deg)`;
            undo();
            const rU2 = rModel0();
            rUndoOk = rUndoOk && rU2.x === rX0 && rU2.y === rY0 && rU2.w === rW0 && rU2.h === rH0 && rU2.rot === 30;
            redo(); redo();
            const rD2 = rModel0();
            rRedoOk = rD2.x === rEx && rD2.y === rEy && rD2.w === rRw && rD2.h === rRh && rD2.rot === 30
              && (rEl0Now() || {}).style.transform === `translate(${rD2.x}px, ${rD2.y}px) rotate(30deg)`;
            // numeric geometry / nudge / align all write through lcApplyBlockTransform → rot kept.
            // (Snapshot primitives: the store model object is mutated in place by each op.)
            selectBlock(rEl0Now());
            const rGb0 = rModel0();
            const rGbx = rGb0.x, rGby = rGb0.y;
            setBlockGeom(selectedInfo(), { x: rGbx + 11 });
            const rGa = rModel0(), rGel = rEl0Now();
            const rGax = rGa.x, rGay = rGa.y;
            const rGeomOk1 = rGax === rGbx + 11 && rGay === rGby && rGa.rot === 30
              && rGel.style.transform === `translate(${rGax}px, ${rGay}px) rotate(30deg)`;
            nudgeAnySelection(5, 0);
            const rGn = rModel0(), rGnel = rEl0Now();
            const rGnx = rGn.x, rGny = rGn.y;
            const rGeomOk2 = rGn.rot === 30 && rGny === rGay && Math.abs(rGnx - (rGax + 5 / rSc)) <= 1
              && rGnel.style.transform === `translate(${rGnx}px, ${rGny}px) rotate(30deg)`;
            const rAab = rGnel.getBoundingClientRect();
            const rScr = slideCanvasScreenRect(rSlideNow());
            alignAnySelection('left');
            const rGl = rModel0(), rGlel = rEl0Now();
            const rExpAlignX = rGnx + (rScr.x - rAab.left) / rSc;
            const rGeomOk3 = rGl.rot === 30 && Math.abs(rGl.x - rExpAlignX) <= 1
              && rGlel.style.transform === `translate(${rGl.x}px, ${rGl.y}px) rotate(30deg)`;
            rGeomKeepOk = rGeomOk1 && rGeomOk2 && rGeomOk3;
            // --- pointer capture unavailable / lost: resize must still follow the pointer ---
            // pointerdown lands on the handle, but setPointerCapture throws (or capture is lost
            // mid-gesture), so move/up/cancel are delivered outside the handle (document.body,
            // like .stage-canvas in the field report). Window listeners must drive the resize,
            // ignore foreign pointerIds, and detach after pointerup (no leak / double save).
            {
              const rKeepRoot = rSlideNow();
              const rEl2 = rKeepRoot.querySelector(`.edit-block[data-bid="${rBlocks[2].id}"]`);
              const rSe2 = rEl2 && rEl2.querySelector(':scope > .eb-rs-se');
              if (rEl2 && rSe2) {
                const rOv2 = rKeepRoot.querySelector('.edit-overlay');
                const rSc2 = (rOv2 && rOv2.offsetWidth) ? (rOv2.getBoundingClientRect().width / rOv2.offsetWidth) : rSc;
                const rModel2 = () => ((slideStoreBySid(sidR).blocks || []).find((b) => b.id === rBlocks[2].id) || {});
                const rM20 = rModel2(), r2x0 = rM20.x, r2y0 = rM20.y, r2w0 = rM20.w, r2h0 = rM20.h;
                const r2Th = 90 * Math.PI / 180, r2Co = Math.cos(r2Th), r2Si = Math.sin(r2Th);
                const r2Anchor = (x, y, w, h) => ({ x: x + w / 2 + r2Co * (-w / 2) - r2Si * (-h / 2), y: y + h / 2 + r2Si * (-w / 2) + r2Co * (-h / 2) });
                const r2A0 = r2Anchor(r2x0, r2y0, r2w0, r2h0);
                const r2Set0 = rSe2.setPointerCapture, r2Rel0 = rSe2.releasePointerCapture;
                rSe2.setPointerCapture = () => { throw new Error('capture unavailable'); };
                rSe2.releasePointerCapture = () => { throw new Error('capture unavailable'); };
                try {
                  const r2R = rSe2.getBoundingClientRect();
                  const r2hx = r2R.left + r2R.width / 2, r2hy = r2R.top + r2R.height / 2;
                  rSe2.dispatchEvent(rPe('pointerdown', r2hx, r2hy, 43));
                  document.body.dispatchEvent(rPe('pointermove', r2hx + 80, r2hy + 40, 43));
                  const r2Lx = 80 / rSc2, r2Ly = 40 / rSc2;
                  const r2Du = r2Co * r2Lx + r2Si * r2Ly, r2Dv = -r2Si * r2Lx + r2Co * r2Ly;
                  const r2Ew = Math.round(r2w0 + r2Du), r2Eh = Math.round(r2h0 + r2Dv);
                  const rM21 = rModel2();
                  const r2A1 = r2Anchor(rM21.x, rM21.y, rM21.w, rM21.h);
                  const r2FollowOk = Math.abs(rM21.w - r2Ew) <= 1 && Math.abs(rM21.h - r2Eh) <= 1
                    && rM21.w !== r2w0 && rM21.h !== r2h0 && rM21.rot === 90
                    && rEl2.style.transform === `translate(${rM21.x}px, ${rM21.y}px) rotate(90deg)`
                    && Math.hypot(r2A1.x - r2A0.x, r2A1.y - r2A0.y) <= 1.5;
                  // a foreign pointerId must not drive the resize, including its pointerup
                  const rM21s = { x: rM21.x, y: rM21.y, w: rM21.w, h: rM21.h };
                  document.body.dispatchEvent(rPe('pointermove', r2hx + 500, r2hy + 500, 99));
                  document.body.dispatchEvent(rPe('pointerup', r2hx + 500, r2hy + 500, 99));
                  const rM22 = rModel2();
                  const r2FilterOk = rM22.x === rM21s.x && rM22.y === rM21s.y && rM22.w === rM21s.w && rM22.h === rM21s.h
                    && rEl2.classList.contains('dragging');
                  // pointerup outside the handle finishes the gesture and detaches window listeners
                  document.body.dispatchEvent(rPe('pointerup', r2hx + 80, r2hy + 40, 43));
                  const rM23 = rModel2();
                  const rEndedOk = !rEl2.classList.contains('dragging')
                    && rM23.x === rM22.x && rM23.y === rM22.y && rM23.w === rM22.w && rM23.h === rM22.h;
                  document.body.dispatchEvent(rPe('pointermove', r2hx + 300, r2hy + 300, 43));
                  const rM24 = rModel2();
                  const r2DetachedOk = rM24.x === rM23.x && rM24.y === rM23.y && rM24.w === rM23.w && rM24.h === rM23.h;
                  rCapFallbackOk = r2FollowOk && r2FilterOk && rEndedOk && r2DetachedOk;
                  rCapFallbackDetail = JSON.stringify({ follow: r2FollowOk, filter: r2FilterOk, ended: rEndedOk, detached: r2DetachedOk, w: rM23.w, h: rM23.h, expW: r2Ew, expH: r2Eh }).slice(0, 240);
                } finally {
                  rSe2.setPointerCapture = r2Set0;
                  rSe2.releasePointerCapture = r2Rel0;
                }
              }
            }
            // --- flow-theme imported page: whole-page normalized layout must keep fit=1 ---
            // A rotated + cropped shape bleeding past the page bottom (PowerPoint clips at the
            // page edge) must not make updateStage shrink the page via fit-zoom, and contentNeed
            // must count each .edit-block's outer box only (never clipped/rotated descendants).
            try {
              const rSynGif = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
              const rSynParsed = { slides: [{ title: 'flow-fit-selftest', bg: '', shapes: [
                { kind: 'img', src: rSynGif, crop: { l: 0.25, t: 0, r: 0, b: 0 }, x: 40, y: 452, w: 300, h: 76, rot: 60 },
                { kind: 'text', text: 'T', html: 'T', x: 40, y: 20, w: 200, h: 60, fsPt: 18, rot: 0 },
              ] }], sizePt: { w: 960, h: 540 }, count: 1 };
              const rSynSid = await pastePptxSlideAsNewSlide(rSynParsed, 0);
              await new Promise((r) => setTimeout(r, 100));
              const rSynSlide = liveSlides().find((s) => sidOf(s) === rSynSid);
              const rSynBlocks = rSynSlide ? (slideStoreBySid(rSynSid).blocks || []) : [];
              if (rSynSlide && rSynBlocks.length === 2) {
                const rSynOv = rSynSlide.querySelector('.edit-overlay');
                const rSynSc = slideLocalScale(rSynSlide);
                const rSynZoom = rSynSlide.style.zoom || '';
                const rSynExp = [[190 / 960, 490 / 540], [140 / 960, 50 / 540]];
                const rSynEls = rSynBlocks.map((b) => rSynSlide.querySelector(`.edit-block[data-bid="${b.id}"]`));
                const rSynCentersOk = rSynBlocks.every((b, i) => {
                  const el = rSynEls[i] || {};
                  const bh = (b.h != null) ? b.h : (el.offsetHeight || 0);
                  const nx = (b.x + b.w / 2) / (rSynOv ? rSynOv.offsetWidth : 1);
                  const ny = (b.y + bh / 2) / (rSynOv ? rSynOv.offsetHeight : 1);
                  return Math.abs(nx - rSynExp[i][0]) <= 0.012 && Math.abs(ny - rSynExp[i][1]) <= 0.012;
                });
                const rSynMarkOk = rSynSlide.dataset.lcPageFit === '1' && contentNeed(rSynSlide) === 0
                  && (rSynZoom === '' || rSynZoom === '1') && rSynSc > 0.2 && rSynSc < 2;
                // contentNeed on natural layout: outer block boxes only, clipped/rotated children ignored
                const rSynZ0 = rSynSlide.style.zoom, rSynT0 = rSynSlide.style.transform, rSynO0 = rSynSlide.style.transformOrigin;
                rSynSlide.style.zoom = ''; rSynSlide.style.transform = 'none'; rSynSlide.style.transformOrigin = '0 0';
                let rSynMn = Infinity, rSynMx = -Infinity;
                rSynSlide.querySelectorAll('*').forEach((e) => {
                  if (/^deck-/.test(e.id || '')) return;
                  if (e.closest('aside.notes') || e.closest('.eb-handle') || e.classList.contains('notes-handle') || e.classList.contains('eb-rs') || e.classList.contains('edit-overlay')) return;
                  const o = e.closest('.edit-block');
                  if (o && e !== o) return;          // expected: block descendants ignored
                  const rr = e.getBoundingClientRect();
                  if (!rr.height || !rr.width) return;
                  if (rr.top < rSynMn) rSynMn = rr.top;
                  if (rr.bottom > rSynMx) rSynMx = rr.bottom;
                });
                const rSynExpNeed = rSynMx - rSynMn;
                const rSynSaved = rSynSlide.dataset.lcPageFit;
                delete rSynSlide.dataset.lcPageFit;
                const rSynNeedNoMark = contentNeed(rSynSlide);
                const rSynBlk0 = rSynSlide.querySelector('.edit-block');
                const rSynChild = document.createElement('div');
                rSynChild.style.cssText = 'position:absolute;left:0;top:-700px;width:400px;height:40px;';
                if (rSynBlk0) rSynBlk0.appendChild(rSynChild);
                const rSynNeedWithChild = contentNeed(rSynSlide);
                if (rSynChild.parentNode) rSynChild.remove();
                if (rSynSaved) rSynSlide.dataset.lcPageFit = rSynSaved;
                rSynSlide.style.zoom = rSynZ0; rSynSlide.style.transform = rSynT0; rSynSlide.style.transformOrigin = rSynO0;
                const rSynNeedOk = Math.abs(rSynNeedNoMark - rSynExpNeed) <= 1.5 && rSynNeedWithChild === rSynNeedNoMark;
                updateStage();
                const rSynZoomAfter = rSynSlide.style.zoom || '';
                rFlowFitOk = rSynMarkOk && rSynCentersOk && rSynNeedOk && (rSynZoomAfter === '' || rSynZoomAfter === '1');
                rFlowFitDetail = JSON.stringify({ zoom: rSynZoom, sc: +rSynSc.toFixed(4), centers: rSynCentersOk, marked: rSynSlide.dataset.lcPageFit === '1',
                  need: rSynNeedNoMark, expNeed: +rSynExpNeed.toFixed(1), withChild: rSynNeedWithChild, after: rSynZoomAfter }).slice(0, 240);
              }
            } catch (e) { rFlowFitDetail = String(e).slice(0, 160); }
          }
          t('clip: a:xfrm@rot paste — payload rot lands on block models; inline translate+rotate(30deg) + transform-origin 50% 50%; computed matrix; non-rot blocks keep old transform', rDomOk);
          t('clip: a:xfrm@rot Office HTML — rotated blocks use layout-size box at AABB centre + transform:rotate(deg); unrotated keep old box (no rotate)', rOfficeOk);
          t('clip: a:xfrm@rot resize — pointer delta projected on local axes (30°): w/h grow along local u/v and NW anchor stays within 1.5px', rResizeOk && rAnchorOk, `resize=${rResizeOk} anchor=${rAnchorOk}`);
          t('clip: a:xfrm@rot drag — slideLocalScale delta, no snap, transform keeps rotate(30deg)', rDragOk);
          t('clip: a:xfrm@rot undo/redo — undo restores size then position, redo replays, rot kept in model + inline transform', rUndoOk && rRedoOk, `undo=${rUndoOk} redo=${rRedoOk}`);
          t('clip: a:xfrm@rot numeric geometry — setBlockGeom / arrow-nudge / align keep rotate(deg) in model and inline transform', rGeomKeepOk);
          t('clip: a:xfrm@rot resize — pointer capture unavailable/lost: move/up outside the handle still resize via window listeners, filtered by pointerId, detached after end', rCapFallbackOk, rCapFallbackDetail);
          t('clip: a:xfrm@rot flow-theme imported page — normalized whole page keeps fit=1 (zoom empty) and centres unscaled; contentNeed ignores clipped/rotated block children', rFlowFitOk, rFlowFitDetail);
          let rGuard = 0;
          while (liveSlides().length > npR && rGuard++ < 12) undo();
          t('clip: undo rolls back the pasted rotation fixture page and its rot history entries', liveSlides().length === npR, `pages=${liveSlides().length}`);
          showSlide(0);
        } catch (e) { t('clip: rot fixture selftest block', false, String(e)); }

        // — PPTX p:grpSp group rotation propagation: a group's a:xfrm (off/ext/chOff/chExt/rot)
        //   maps child coords by scale (sx=w/chW, sy=h/chH) → translate (x−chX*sx, y−chY*sy) →
        //   clockwise rotate about the group centre (x+w/2, y+h/2); nested groups compose; child
        //   centres map through the full chain, effective rot = norm(own + ancestors), w/h scale
        //   by cumulative axis factors (kx, ky). Covers 90° group, 0.5× scale + 270°, nested
        //   two-level rotation, child own rot summed (75°), rot=0 legacy-exact control, group
        //   flipH ignored, invalid chExt skipped, plus paste DOM / Office HTML rotate count —
        try {
          const gCv = document.createElement('canvas'); gCv.width = 160; gCv.height = 90;
          const gCx = gCv.getContext('2d');
          gCx.fillStyle = '#DC1E1E'; gCx.fillRect(0, 0, 80, 45);
          gCx.fillStyle = '#1EAA3C'; gCx.fillRect(80, 0, 80, 45);
          gCx.fillStyle = '#1E46DC'; gCx.fillRect(0, 45, 80, 45);
          gCx.fillStyle = '#F0C81E'; gCx.fillRect(80, 45, 80, 45);
          const gPng = Uint8Array.from(atob(gCv.toDataURL('image/png').split(',')[1]), (c) => c.charCodeAt(0));
          const gE = (v) => Math.round(v * 12700);
          const gXf = (x, y, w, h, rot) => `<a:xfrm${rot == null ? '' : ` rot="${rot}"`}><a:off x="${gE(x)}" y="${gE(y)}"/><a:ext cx="${gE(w)}" cy="${gE(h)}"/></a:xfrm>`;
          const gGeom = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
          const gBlip = '<a:blip r:embed="rId2"/>';
          const gStr = '<a:stretch><a:fillRect/></a:stretch>';
          const gPic = (id, name, x, y, w, h, rot) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill>${gBlip}${gStr}</p:blipFill><p:spPr>${gXf(x, y, w, h, rot)}${gGeom}</p:spPr></p:pic>`;
          const gSp = (id, name, x, y, w, h, fill, txt, rot) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr${txt ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr><p:spPr>${gXf(x, y, w, h, rot)}${gGeom}${fill || ''}</p:spPr>${txt ? `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>${txt}</a:t></a:r></a:p></p:txBody>` : ''}</p:sp>`;
          const gCell = (t) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:rPr><a:t>${t}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
          const gTbl = (id, name, x, y, w, h) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${gXf(x, y, w, h, null)}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="${gE(w / 2)}"/><a:gridCol w="${gE(w / 2)}"/></a:tblGrid><a:tr h="${gE(h / 2)}">${gCell('表A1')}${gCell('表B1')}</a:tr><a:tr h="${gE(h / 2)}">${gCell('表A2')}${gCell('表B2')}</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
          const gGrp = (id, name, ox, oy, ow, oh, chox, choy, chow, choh, rotEmu, extra, child) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm${rotEmu == null ? '' : ` rot="${rotEmu}"`}${extra || ''}><a:off x="${gE(ox)}" y="${gE(oy)}"/><a:ext cx="${gE(ow)}" cy="${gE(oh)}"/><a:chOff x="${gE(chox)}" y="${gE(choy)}"/><a:chExt cx="${gE(chow)}" cy="${gE(choh)}"/></a:xfrm></p:grpSpPr>${child}</p:grpSp>`;
          const gFlipPicH = (id, name, x, y, w, h) => gPic(id, name, x, y, w, h, null).replace('<a:xfrm>', '<a:xfrm flipH="1">');
          const gFlipPicV = (id, name, x, y, w, h) => gPic(id, name, x, y, w, h, null).replace('<a:xfrm>', '<a:xfrm flipV="1">');
          const gMix90 = gGrp(30, 'GrpMix90', 40, 20, 240, 135, 0, 0, 240, 135, 5400000, '',
            gPic(31, 'Grp90Pic', 130, 30, 100, 60, null)
            + gSp(32, 'Grp90Text', 130, 100, 100, 40, '', '组内文本')
            + gSp(33, 'Grp90Fill', 200, 40, 40, 30, '<a:solidFill><a:srgbClr val="CC6633"/></a:solidFill>', ''));
          const gScale270 = gGrp(40, 'GrpScale270', 300, 20, 240, 135, 0, 0, 480, 270, 16200000, '',
            gSp(41, 'GrpScaledFill', 60, 60, 120, 80, '<a:solidFill><a:srgbClr val="2E9E5B"/></a:solidFill>', '')
            + gSp(42, 'GrpScaledTile', 40, 140, 240, 135, '<a:blipFill>' + gBlip + '<a:tile/></a:blipFill>', ''));
          const gInner = gGrp(44, 'GrpInner', 100, 80, 160, 100, 0, 0, 160, 100, 3600000, '',
            gSp(45, 'GrpInnerText', 40, 30, 120, 50, '', '嵌套组'));
          const gNested = gGrp(43, 'GrpNested', 40, 220, 300, 200, 0, 0, 300, 200, 1800000, '',
            gInner + gPic(46, 'GrpOuterPic', 20, 20, 100, 60, 2700000));
          const gZero = gGrp(50, 'GrpRotZero', 380, 220, 240, 120, 0, 0, 480, 240, 0, '',
            gSp(51, 'GrpZeroText', 40, 40, 200, 80, '', '零旋转对照') + gTbl(52, 'GrpZeroTable', 260, 120, 180, 90));
          const gOwn = gGrp(60, 'GrpChildOwnRot', 700, 230, 200, 120, 0, 0, 230, 120, 2700000, '',
            gPic(61, 'GrpOwnRotPic', 20, 20, 160, 80, 1800000));
          const gFlip = gGrp(70, 'GrpFlip', 700, 20, 200, 120, 0, 0, 200, 120, 0, ' flipH="1"',
            gSp(71, 'GrpFlipText', 20, 20, 120, 50, '', '组翻转忽略')
            + gFlipPicH(72, 'GrpFlipPicOwnH', 20, 75, 60, 30)
            + gFlipPicV(73, 'GrpFlipPicOwnV', 130, 75, 60, 30));
          const gFlipMix = gGrp(100, 'GrpFlipMix', 40, 380, 240, 135, 0, 0, 240, 135, 0, ' flipH="1"',
            gSp(101, 'GrpFlipMixText', 30, 20, 100, 40, '', '组翻转文本')
            + gSp(102, 'GrpFlipMixFill', 150, 30, 60, 40, '<a:solidFill><a:srgbClr val="CC6633"/></a:solidFill>', '')
            + gPic(103, 'GrpFlipMixPic', 20, 90, 80, 40, null)
            + gTbl(104, 'GrpFlipMixTable', 150, 90, 80, 40));
          const gFlipOwnRot = gGrp(110, 'GrpFlipOwnRot', 300, 380, 160, 120, 0, 0, 160, 120, 0, ' flipH="1"',
            gPic(111, 'GrpFlipOwnRotPic', 20, 20, 100, 60, 1800000));
          const gFlipBoth = gGrp(120, 'GrpFlipBoth', 480, 380, 160, 120, 0, 0, 160, 120, 0, ' flipH="1" flipV="1"',
            gPic(121, 'GrpFlipBothPic', 20, 20, 100, 60, 1800000));
          const gFlipRot90 = gGrp(130, 'GrpFlipRot90', 660, 380, 120, 100, 0, 0, 120, 100, 5400000, ' flipH="1"',
            gSp(131, 'GrpFlipRot90Fill', 20, 20, 60, 30, '<a:solidFill><a:srgbClr val="2E9E5B"/></a:solidFill>', ''));
          const gFlipInner = gGrp(141, 'GrpFlipInner', 20, 20, 80, 60, 0, 0, 80, 60, 1800000, ' flipH="1"',
            gSp(142, 'GrpFlipInnerText', 10, 10, 40, 30, '', '嵌套双翻'));
          const gFlipOuter = gGrp(140, 'GrpFlipOuter', 560, 20, 120, 100, 0, 0, 120, 100, 0, ' flipH="1"', gFlipInner);
          const gFlipScale = gGrp(150, 'GrpFlipScale', 700, 150, 140, 72, 0, 0, 280, 180, 0, ' flipH="1"',
            gPic(151, 'GrpFlipScalePic', 40, 20, 200, 80, null));
          const gBad = gGrp(80, 'GrpBadChExt', 700, 420, 200, 100, 0, 0, 0, 100, 1800000, '',
            gPic(81, 'GrpBadChild', 10, 10, 80, 40, null));
          const gSlide = '<?xml version="1.0" encoding="UTF-8"?><p:sld ' + NS + '><p:cSld><p:spTree>'
            + gMix90 + gScale270 + gNested + gZero + gOwn + gFlip
            + gSp(90, 'CtrlOutside', 700, 380, 200, 100, '', '旋转对照')
            + gFlipMix + gFlipOwnRot + gFlipBoth + gFlipRot90 + gFlipOuter + gFlipScale + gBad
            + '</p:spTree></p:cSld></p:sld>';
          const gPres = '<?xml version="1.0" encoding="UTF-8"?><p:presentation ' + NS + '><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>';
          const gPresRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>';
          const gSlideRels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/quad.png"/></Relationships>';
          const gPptx = zipStore([
            ['ppt/presentation.xml', gPres], ['ppt/_rels/presentation.xml.rels', gPresRels],
            ['ppt/slides/slide1.xml', gSlide], ['ppt/slides/_rels/slide1.xml.rels', gSlideRels],
            ['ppt/media/quad.png', gPng],
          ]);
          const gParsed = await parsePptxBytes(gPptx);
          const gS0 = gParsed.slides[0] || {};
          const gS = gS0.shapes || [];
          const gRotOf = (x) => (x && 'rot' in x ? x.rot : null);
          const gFl = (s) => (s && s.flipH ? 'H' : '') + (s && s.flipV ? 'V' : '');
          // Geometry expectations, hand-derived from the contract transform (pt, rounded to 0.01):
          // [x, y, w, h, rot|null, kind, flips: ''|'H'|'V'|'HV']
          const gExp = [
            [117.5, 117.5, 100, 60, 90, 'img', ''],       // Grp90Pic: 90° group, centre (180,60) → (167.5,147.5)
            [57.5, 127.5, 100, 40, 90, 'text', ''],       // Grp90Text
            [152.5, 172.5, 40, 30, 90, 'fill', ''],       // Grp90Fill
            [372.5, 127.5, 60, 40, 270, 'fill', ''],      // GrpScaledFill: 0.5× scale + 270° group
            [396.25, 93.75, 120, 67.5, 270, 'img', ''],   // GrpScaledTile: tile 120×67.5, scaled 0.5×
            [135.98, 355.98, 120, 50, 90, 'text', ''],    // GrpInnerText: nested 60° inside 30° → 90°
            [95.72, 206.7, 100, 60, 75, 'img', ''],       // GrpOuterPic: own 45° + outer 30° → 75°
            [400, 240, 100, 40, null, 'text', ''],        // GrpZeroText: rot=0 control, legacy formula exact
            [510, 280, 90, 45, null, 'table', ''],        // GrpZeroTable: rot=0 control
            [721.21, 240.78, 139.13, 80, 75, 'img', ''],  // GrpOwnRotPic: sx=20/23 axis scale + own 30° + group 45°
            [760, 40, 120, 50, null, 'text', 'H'],        // GrpFlipText: flipH group mirrors centre about (800,80)
            [820, 95, 60, 30, null, 'img', ''],           // GrpFlipPicOwnH: group flipH XOR own flipH = no flip
            [710, 95, 60, 30, null, 'img', 'HV'],         // GrpFlipPicOwnV: group flipH + own flipV
            [700, 380, 200, 100, null, 'text', ''],       // CtrlOutside: group-free control
            [150, 400, 100, 40, null, 'text', 'H'],       // GrpFlipMixText: fill/text/pic/table mirrored by flipH
            [70, 410, 60, 40, null, 'fill', 'H'],         // GrpFlipMixFill
            [180, 470, 80, 40, null, 'img', 'H'],         // GrpFlipMixPic
            [50, 470, 80, 40, null, 'table', 'H'],        // GrpFlipMixTable
            [340, 400, 100, 60, 330, 'img', 'H'],         // GrpFlipOwnRotPic: flipH group + own 30° → 330
            [520, 420, 100, 60, 30, 'img', 'HV'],         // GrpFlipBothPic: flipH+flipV parity even → own 30° kept
            [705, 425, 60, 30, 90, 'fill', 'H'],          // GrpFlipRot90Fill: q = C + R90·F·(p−C)
            [588.84, 55.67, 40, 30, 330, 'text', ''],     // GrpFlipInnerText: outer flipH + inner flipH + rot30 → 330, no flips
            [720, 158, 100, 32, null, 'img', 'H'],        // GrpFlipScalePic: non-uniform sx=0.5 sy=0.4 + flipH
          ];
          const gRowOk = (s, e) => s && s.kind === e[5] && gRotOf(s) === e[4] && gFl(s) === e[6]
            && Math.abs(s.x - e[0]) <= 0.031 && Math.abs(s.y - e[1]) <= 0.031
            && Math.abs(s.w - e[2]) <= 0.031 && Math.abs(s.h - e[3]) <= 0.031;
          const gParseOk = gS.length === 23 && gS0.skipped === 1 && gS.every((s, i) => gRowOk(s, gExp[i]));
          t('clip: grpSp rotation — group xfrm scale→translate→rotate about group centre; 90°/270°+0.5× scale/nested 30°+60°/own 30°+45°/axis scale kx,ky; tile/table/text/fill/img payloads',
            gParseOk && /\u7ec4\u5185\u6587\u672c/.test(gS[1] && gS[1].text || '') && /\u5d4c\u5957\u7ec4/.test(gS[5] && gS[5].text || '')
              && !!gS[4].tile && gS[4].tile.w === 120 && gS[4].tile.h === 67.5 && gS[1].html,
            JSON.stringify(gS.map((s) => ({ k: s.kind, x: s.x, y: s.y, w: s.w, h: s.h, r: gRotOf(s), f: gFl(s) }))).slice(0, 340));
          t('clip: grpSp rotation — rot=0 no-flip group (scale 0.5) keeps legacy translation/scale byte-exact, invalid chExt skipped, rot/flip omitted when neutral',
            gS.length === 23 && gS0.skipped === 1
              && gS[7].x === 400 && gS[7].y === 240 && gS[7].w === 100 && gS[7].h === 40 && !('rot' in gS[7]) && !('flipH' in gS[7]) && !('flipV' in gS[7])
              && gS[8].x === 510 && gS[8].y === 280 && gS[8].w === 90 && gS[8].h === 45 && !('rot' in gS[8]) && !('flipH' in gS[8]) && !('flipV' in gS[8])
              && gS[13].x === 700 && gS[13].y === 380 && gS[13].w === 200 && gS[13].h === 100 && !('rot' in gS[13]) && !('flipH' in gS[13]) && !('flipV' in gS[13])
              && !gS.some((s) => 'rot' in s && !(s.rot > 0)),
            JSON.stringify({ zero: gS[7], tbl: gS[8], ctrl: gS[13], skipped: gS0.skipped }).slice(0, 300));
          t('clip: grpSp flip — flipH propagates to text/fill/img/table (centre mirrored about group centre); flipH+own rot30 → 330; flipH+flipV → rot kept + both flips; flipH+rot90 uses Rg·Fg order; nested double flipH + rot30 → rot 330 no flips; non-uniform scale + flip; img own flip XOR group flip',
            gS.length === 23 && gS.every((s, i) => gRowOk(s, gExp[i]))
              && gS[10].flipH === true && !('flipV' in gS[10]) && gS[10].x === 760 && gS[10].y === 40
              && gS[11].x === 820 && !('flipH' in gS[11]) && !('flipV' in gS[11])
              && gS[12].flipH === true && gS[12].flipV === true
              && gS[14].flipH === true && gS[15].flipH === true && gS[16].flipH === true && gS[17].flipH === true
              && gS[18].rot === 330 && gS[18].flipH === true
              && gS[19].rot === 30 && gS[19].flipH === true && gS[19].flipV === true
              && gS[20].rot === 90 && gS[20].flipH === true && gS[20].x === 705 && gS[20].y === 425
              && gS[21].rot === 330 && !('flipH' in gS[21]) && !('flipV' in gS[21])
              && gS[22].flipH === true && gS[22].w === 100 && gS[22].h === 32,
            JSON.stringify([10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22].map((i) => ({ i, x: gS[i].x, y: gS[i].y, w: gS[i].w, h: gS[i].h, r: gRotOf(gS[i]), f: gFl(gS[i]) }))).slice(0, 420));
          const npG = liveSlides().length;
          const sidG = await pastePptxSlideAsNewSlide(gParsed, 0);
          const gBlocks = sidG ? (slideStoreBySid(sidG).blocks || []) : [];
          const gElSlide = liveSlides().find((s) => sidOf(s) === sidG);
          let gDomOk = false, gOfficeOk = false, gDomDetail = '';
          if (gElSlide && gBlocks.length === 23) {
            const gK = gBlocks[13].w / 200;
            const gExpRot = gExp.map((e) => e[4]);
            const gRots = gBlocks.map((b) => ('rot' in b ? b.rot : null));
            const gFlipsOk = gBlocks.every((b, i) => (!!b.flipH) === (gExp[i][6].includes('H')) && (!!b.flipV) === (gExp[i][6].includes('V')));
            const gElOf = (i) => gElSlide.querySelector(`.edit-block[data-bid="${(gBlocks[i] || {}).id}"]`);
            const gEl0 = gElOf(0), gEl4 = gElOf(4), gEl8 = gElOf(8), gEl10 = gElOf(10), gEl12 = gElOf(12), gEl20 = gElOf(20), gEl21 = gElOf(21);
            // img/fill blocks keep fixed geometry from the payload; text/table blocks auto-measure
            // their height from rendered content, so only their rot/flip is asserted below.
            const gBoxIdx = [0, 2, 3, 4, 6, 9, 11, 12, 15, 16, 18, 19, 20, 22];
            const gBoxOk = gBoxIdx.every((i) => { const b = gBlocks[i]; return !!b
              && Math.abs(b.x - Math.round(gExp[i][0] * gK)) <= 2
              && Math.abs(b.y - Math.round(gExp[i][1] * gK)) <= 2
              && Math.abs(b.w - Math.round(gExp[i][2] * gK)) <= 2
              && Math.abs(b.h - Math.round(gExp[i][3] * gK)) <= 2; });
            const gHd = (el) => el && el.querySelector(':scope > .eb-handle');
            gDomOk = gRots.every((r, i) => r === gExpRot[i]) && gFlipsOk && gBoxOk
              && !!gEl0 && gEl0.style.transform === `translate(${gBlocks[0].x}px, ${gBlocks[0].y}px) rotate(90deg)`
              && gEl0.style.transformOrigin === '50% 50%'
              && !!gEl4 && (gEl4.style.transform || '').includes('rotate(270deg)')
              && !!gEl8 && gEl8.style.transform === `translate(${gBlocks[8].x}px, ${gBlocks[8].y}px)`
              && gEl8.style.transformOrigin === ''
              && !!gEl10 && gEl10.style.transform === `translate(${gBlocks[10].x}px, ${gBlocks[10].y}px) scaleX(-1)`
              && gEl10.style.transformOrigin === '50% 50%' && gHd(gEl10).style.transform === 'scaleX(-1)'
              && !/scale[XY]/.test((gEl10.querySelector(':scope > .eb-body') || {}).innerHTML || '')
              && !/scale[XY]/.test((gEl12.querySelector(':scope > .eb-body') || {}).innerHTML || '')
              && !!gEl12 && gEl12.style.transform === `translate(${gBlocks[12].x}px, ${gBlocks[12].y}px) scaleX(-1) scaleY(-1)`
              && gHd(gEl12).style.transform === 'scaleX(-1) scaleY(-1)'
              && !!gEl20 && gEl20.style.transform === `translate(${gBlocks[20].x}px, ${gBlocks[20].y}px) rotate(90deg) scaleX(-1)`
              && gHd(gEl20).style.transform === 'scaleX(-1) rotate(-90deg)'
              && !!gEl21 && gEl21.style.transform === `translate(${gBlocks[21].x}px, ${gBlocks[21].y}px) rotate(330deg)`
              && gHd(gEl21).style.transform === 'rotate(-330deg)'
              && /matrix\(-1,\s*0,\s*0,\s*1,/.test(getComputedStyle(gEl10).transform)
              && getComputedStyle(gEl10.firstElementChild).transform === 'none'
              && gEl0.querySelectorAll(':scope > .eb-rs').length === 8
              && gEl10.querySelectorAll(':scope > .eb-rs').length === 8;
            gDomDetail = JSON.stringify({ rots: gRots, flipsOk: gFlipsOk, boxOk: gBoxOk, t10: gEl10 && gEl10.style.transform, t20: gEl20 && gEl20.style.transform }).slice(0, 340);
            const gOffice = buildOfficeSlideHtml(gElSlide) || '';
            gOfficeOk = (gOffice.match(/transform:rotate\(/g) || []).length === 12
              && !/rotate\(0deg\)/.test(gOffice)
              && gOffice.includes('transform:rotate(90deg);')
              && gOffice.includes('transform:rotate(270deg);')
              && gOffice.includes('transform:rotate(75deg);')
              && gOffice.includes('transform:rotate(330deg) scaleX(-1);')
              && gOffice.includes('transform:rotate(90deg) scaleX(-1);')
              && gOffice.includes('transform:rotate(30deg) scaleX(-1) scaleY(-1);')
              && gOffice.includes('transform:scaleX(-1);transform-origin:50% 50%;')
              && gOffice.includes('transform:scaleX(-1) scaleY(-1);transform-origin:50% 50%;')
              && !/transform:scaleX\(-1\)[^;]*;[^"]*transform:rotate\(/.test(gOffice);
          }
          t('clip: grpSp rot+flip paste — block models carry summed rot + flipH/flipV; outer transform translate/rotate/scaleX/scaleY (inner content never scaled); handle gains D·R(-rot); Office HTML emits 12 rotate boxes and flip-only scale boxes', gDomOk && gOfficeOk, gDomDetail);
          // --- flipped-block resize: anchors stay fixed, flip preserved, undo/redo one step ---
          let gResOk = false, gResDetail = '';
          if (gElSlide && gBlocks.length === 23) {
            const gPe = (type, x, y, pid) => new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerId: pid, altKey: true });
            const gDragHandle = (i, side, dx, dy, pid) => {
              const el = gElSlide.querySelector(`.edit-block[data-bid="${gBlocks[i].id}"]`);
              const rs = el && el.querySelector(`:scope > .eb-rs-${side}`);
              if (!rs) return false;
              const r = rs.getBoundingClientRect();
              const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
              rs.dispatchEvent(gPe('pointerdown', cx, cy, pid));
              window.dispatchEvent(gPe('pointermove', cx + dx, cy + dy, pid));
              window.dispatchEvent(gPe('pointerup', cx + dx, cy + dy, pid));
              return true;
            };
            const rA = JSON.parse(JSON.stringify(gBlocks[16]));   // img flipH only (non-rotated)
            const rB = JSON.parse(JSON.stringify(gBlocks[20]));   // fill rot90 + flipH
            const gSc = slideLocalScale(gElSlide) || 1;
            const gDl = Math.round(15 / gSc);   // 15 client px → slide-local px
            const okA0 = gDragHandle(16, 'e', 15, 0, 71); saveNow();
            const okA = okA0 && gBlocks[16].flipH === true && !gBlocks[16].flipV
              && Math.abs(gBlocks[16].w - (rA.w - gDl)) <= 1 && gBlocks[16].h === rA.h
              && Math.abs(gBlocks[16].x - (rA.x + gDl)) <= 1 && gBlocks[16].y === rA.y
              && (gBlocks[16].x + gBlocks[16].w) === (rA.x + rA.w);          // box-east (visual opposite) fixed
            // rB: rot 90 + flipH → drag the east handle along its local +x world direction (R90·(1,0) = (0,1))
            const okB0 = gDragHandle(20, 'e', 0, 15, 72); saveNow();
            const bTh = 90 * Math.PI / 180, bCo = Math.cos(bTh), bSi = Math.sin(bTh), bFx = -1;
            const bRw = Math.round(rB.w + bFx * 1 * gDl), bRh = rB.h;
            const bc0x = rB.x + rB.w / 2, bc0y = rB.y + rB.h / 2;
            const ba0x = -rB.w / 2, ba0y = 0;
            const bawx = bc0x + bCo * (bFx * ba0x) - bSi * (0), bawy = bc0y + bSi * (bFx * ba0x) + bCo * 0;
            const ba1x = -bRw / 2, ba1y = 0;
            const bncx = bawx - (bCo * (bFx * ba1x) - bSi * 0), bncy = bawy - (bSi * (bFx * ba1x) + bCo * 0);
            const bX = Math.round(bncx - bRw / 2), bY = Math.round(bncy - bRh / 2);
            const okB = okB0 && gBlocks[20].rot === 90 && gBlocks[20].flipH === true && gBlocks[20].w === bRw && gBlocks[20].h === bRh
              && gBlocks[20].x === bX && gBlocks[20].y === bY
              && /rotate\(90deg\) scaleX\(-1\)/.test((gElSlide.querySelector(`.edit-block[data-bid="${gBlocks[20].id}"]`) || {}).style.transform || '');
            // undo/redo can rebuild slide nodes: resolve models by id from the store each time
            const gNow = (id) => ((slideStoreBySid(sidG).blocks || []).find((b) => b.id === id) || {});
            undo();
            const u1a = gNow(rA.id), u1b = gNow(rB.id);
            const okU1 = liveSlides().length === npG + 1
              && Math.abs(u1a.w - (rA.w - gDl)) <= 1 && Math.abs(u1a.x - (rA.x + gDl)) <= 1 && u1a.flipH === true
              && u1b.w === rB.w && u1b.x === rB.x && u1b.y === rB.y && u1b.rot === 90 && u1b.flipH === true;
            undo();
            const u2a = gNow(rA.id), u2b = gNow(rB.id);
            const okU2 = liveSlides().length === npG + 1
              && u2a.w === rA.w && u2a.x === rA.x && u2a.y === rA.y && u2a.flipH === true && !u2a.flipV
              && u2b.w === rB.w && u2b.x === rB.x && u2b.y === rB.y && u2b.h === rB.h && u2b.rot === 90 && u2b.flipH === true;
            redo(); redo();
            const r2a = gNow(rA.id), r2b = gNow(rB.id);
            const okR1 = Math.abs(r2a.w - (rA.w - gDl)) <= 1 && Math.abs(r2a.x - (rA.x + gDl)) <= 1 && r2a.flipH === true
              && r2b.w === bRw && r2b.x === bX && r2b.y === bY && r2b.rot === 90 && r2b.flipH === true
              && /rotate\(90deg\) scaleX\(-1\)/.test((gElSlide.querySelector(`.edit-block[data-bid="${rB.id}"]`) || {}).style.transform || '');
            gResOk = okA && okB && okU1 && okR1 && okU2;
            gResDetail = JSON.stringify({ okA, okB, okU1, okR1, okU2, gSc, gDl, a16: [gBlocks[16].x, gBlocks[16].y, gBlocks[16].w, gBlocks[16].h], rA: [rA.x, rA.y, rA.w, rA.h], b20: [gBlocks[20].x, gBlocks[20].y, gBlocks[20].w, gBlocks[20].h], expB: [bX, bY, bRw, bRh], u1a: [u1a.x, u1a.y, u1a.w], u2a: [u2a.x, u2a.w], r2b: [r2b.x, r2b.w], pages: liveSlides().length, npG }).slice(0, 560);
          }
          t('clip: flipped-block resize — non-rot flipH east handle reverses width delta with opposite box edge fixed (flip kept); rot90+flipH projects pointer onto local axis and anchors the flipped opposite edge; undo/redo one step restores/removes flip-kept geometry', gResOk, gResDetail);
          // --- flipped-block inline text editing: `.eb-body` counter transform only while editing ---
          {
            const gSNow = () => liveSlides().find((s) => sidOf(s) === sidG) || gElSlide;
            const gElNow2 = (i) => gSNow().querySelector(`.edit-block[data-bid="${gBlocks[i].id}"]`);
            const gBodyOf = (i) => { const e = gElNow2(i); return e && e.querySelector(':scope > .eb-body'); };
            const gModelNow = (i) => (slideStoreBySid(sidG).blocks || []).find((b) => b.id === gBlocks[i].id) || {};
            const gSnap = (i) => { const b = gModelNow(i); return { rot: 'rot' in b ? b.rot : null, fh: !!b.flipH, fv: !!b.flipV, content: b.content, x: b.x, y: b.y, w: b.w, h: b.h }; };
            const gModelSame = (i, s) => { const b = gModelNow(i); return ('rot' in b ? b.rot : null) === s.rot && !!b.flipH === s.fh && !!b.flipV === s.fv && b.content === s.content && b.x === s.x && b.y === s.y && b.w === s.w && b.h === s.h; };
            const gNoCounter = (b) => !!b && b.style.transform === '' && b.style.transformOrigin === '' && !b.hasAttribute('data-lc-edit-counter');
            const gEdKey = (k) => { const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); document.dispatchEvent(ev); };
            // A) flipH text block (index 10): entered through the real dblclick path
            const s10 = gSnap(10);
            const e10b = gElNow2(10), b10 = gBodyOf(10);
            const pre10 = gNoCounter(b10) && e10b.style.transform === `translate(${s10.x}px, ${s10.y}px) scaleX(-1)`;
            const r10 = b10.getBoundingClientRect();
            b10.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: r10.left + 8, clientY: r10.top + 8 }));
            const enter10 = textEditEl === b10 && b10.getAttribute('contenteditable') === 'true'
              && b10.classList.contains('lc-inline-editing') && b10.dataset.lcEditCounter === '1'
              && b10.style.transform === 'scaleX(-1)' && b10.style.transformOrigin === '50% 50%'
              && b10.innerHTML === s10.content
              && e10b.style.transform === `translate(${s10.x}px, ${s10.y}px) scaleX(-1)`
              && ((e10b.querySelector(':scope > .eb-handle') || {}).style || {}).transform === 'scaleX(-1)'
              && /^matrix\(-1, 0, 0, 1, /.test(getComputedStyle(b10).transform || '')
              && gModelSame(10, s10);
            gEdKey('Escape');
            const exit10 = textEditEl == null && gNoCounter(b10) && b10.getAttribute('contenteditable') == null
              && !b10.classList.contains('lc-inline-editing') && gModelSame(10, s10)
              && e10b.style.transform === `translate(${s10.x}px, ${s10.y}px) scaleX(-1)`;
            const re10 = renderBlock(gSNow(), sidG, gModelNow(10));
            const rerender10 = gNoCounter(re10.querySelector(':scope > .eb-body')) && re10.style.transform === `translate(${s10.x}px, ${s10.y}px) scaleX(-1)`;
            // B) flipH+flipV img block (index 12): blank-click exit
            const s12 = gSnap(12);
            const e12b = gElNow2(12), b12 = gBodyOf(12);
            const pre12 = gNoCounter(b12) && e12b.style.transform.endsWith('scaleX(-1) scaleY(-1)');
            const r12 = beginTextEdit(b12, 0, 0);
            const enter12 = r12 === true && textEditEl === b12 && b12.style.transform === 'scaleX(-1) scaleY(-1)'
              && b12.style.transformOrigin === '50% 50%' && b12.dataset.lcEditCounter === '1' && gModelSame(12, s12);
            document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 0, clientY: 0, button: 0, pointerId: 82 }));
            const exit12 = textEditEl == null && gNoCounter(b12) && gModelSame(12, s12)
              && e12b.style.transform.endsWith('scaleX(-1) scaleY(-1)');
            // C) rot90 + flipH fill block (index 20): switching selection (selectBlock) exits
            const s20b = gSnap(20);
            const e20b2 = gElNow2(20), b20b = gBodyOf(20);
            const r20b = beginTextEdit(b20b, 0, 0);
            const enter20 = r20b === true && textEditEl === b20b && b20b.style.transform === 'scaleX(-1)'
              && b20b.style.transformOrigin === '50% 50%' && b20b.dataset.lcEditCounter === '1'
              && e20b2.style.transform === `translate(${s20b.x}px, ${s20b.y}px) rotate(90deg) scaleX(-1)` && gModelSame(20, s20b);
            selectBlock(gElNow2(0));
            const exit20 = textEditEl == null && gNoCounter(b20b) && gModelSame(20, s20b)
              && e20b2.style.transform === `translate(${s20b.x}px, ${s20b.y}px) rotate(90deg) scaleX(-1)`;
            t('clip: flipped-block inline edit — flipH/flipHV/rot90+flipH .eb-body gets counter scaleX/scaleY (composite unmirrored); Esc / blank click / selectBlock clear it, model rot/flip/geometry/content untouched',
              pre10 && enter10 && exit10 && rerender10 && pre12 && enter12 && exit12 && enter20 && exit20,
              JSON.stringify({ pre10, enter10, exit10, rerender10, pre12, enter12, exit12, enter20, exit20, b10: b10.style.transform, b12: b12.style.transform, b20: b20b.style.transform }).slice(0, 420));
            // D) non-flip control: rot-only block 0 must keep old DOM (no counter style/attr at all)
            const s0c = gSnap(0);
            const e0c = gElNow2(0), b0c = gBodyOf(0);
            const b0Style0 = b0c.getAttribute('style');
            const r0c = beginTextEdit(b0c, 0, 0);
            const ctrlIn = r0c === true && textEditEl === b0c
              && b0c.style.transform === '' && b0c.style.transformOrigin === '' && !b0c.hasAttribute('data-lc-edit-counter')
              && b0c.getAttribute('style') === b0Style0
              && e0c.style.transform === `translate(${s0c.x}px, ${s0c.y}px) rotate(90deg)`;
            gEdKey('Escape');
            const ctrlOut = textEditEl == null && gNoCounter(b0c) && b0c.getAttribute('style') === b0Style0 && gModelSame(0, s0c);
            // E) flipV-only temporary block: typing updates model.content without counter leaking; Office HTML keeps outer flip only
            const gSidNow = sidOf(gSNow());
            const vModel = { id: nextId(), type: 'html', x: 420, y: 610, w: 300, flipV: true, content: '<div style="font-size:24px;line-height:1.3;">flipV edit</div>' };
            slideStoreBySid(gSidNow).blocks.push(vModel);
            const vEl = renderBlock(gSNow(), gSidNow, vModel);
            const vBody = vEl.querySelector(':scope > .eb-body');
            const vPre = gNoCounter(vBody) && vEl.style.transform === `translate(${vModel.x}px, ${vModel.y}px) scaleY(-1)`;
            const rV = beginTextEdit(vBody, 0, 0);
            const vIn = rV === true && textEditEl === vBody && vBody.style.transform === 'scaleY(-1)'
              && vBody.style.transformOrigin === '50% 50%' && vBody.dataset.lcEditCounter === '1'
              && vModel.flipV === true && !vModel.flipH && !('rot' in vModel);
            vBody.firstElementChild.textContent = 'flipV edited';
            vBody.dispatchEvent(new Event('input', { bubbles: true }));
            endTextEdit(true);
            const vOut = textEditEl == null && gNoCounter(vBody) && vModel.flipV === true && !vModel.flipH && !('rot' in vModel)
              && /flipV edited/.test(vModel.content || '')
              && !/scale[XY]|lc-edit-counter|lcEditCounter|transform-origin/.test(vModel.content || '')
              && vEl.style.transform === `translate(${vModel.x}px, ${vModel.y}px) scaleY(-1)`;
            const vOff = buildOfficeSlideHtml(gSNow()) || '';
            const vOffice = /transform:scaleY\(-1\);transform-origin:50% 50%;/.test(vOff)
              && /flipV edited/.test(vOff) && !/data-lc-edit-counter|lcEditCounter/.test(vOff);
            try { if (selectedBlockEl === vEl) clearSelection(true); } catch (_) {}
            vEl.remove();
            const vArr = slideStoreBySid(gSidNow).blocks || [];
            const vIdx = vArr.indexOf(vModel); if (vIdx >= 0) vArr.splice(vIdx, 1);
            clearSelection(true); clearAuthoredSelection(true);
            t('clip: flipped-block inline edit — rot-only control keeps legacy DOM exactly; flipV-only counter scaleY(-1) edits + persists text, clears on endTextEdit; counter never in model.content/Office HTML',
              ctrlIn && ctrlOut && vPre && vIn && vOut && vOffice,
              JSON.stringify({ ctrlIn, ctrlOut, vPre, vIn, vOut, vOffice, vTf: vBody.style.transform, vContent: (vModel.content || '').slice(0, 120) }).slice(0, 360));
          }
          let gGuard = 0;
          while (liveSlides().length > npG && gGuard++ < 12) undo();
          t('clip: grpSp rotation — undo rolls back the pasted group fixture page', liveSlides().length === npG, `pages=${liveSlides().length}`);
          showSlide(0);
        } catch (e) { t('clip: grp fixture selftest block', false, String(e)); }


        // object-level copy HTML must keep style attributes intact when the computed font stack has quotes
        const cff = cssFontFamily(getComputedStyle(document.body).fontFamily || '');
        t('clip: cssFontFamily strips double quotes from computed font stacks', cff.length > 0 && !/"/.test(cff), cff.slice(0, 48));
        let objCopyHtml = '';
        try {
          const ae7 = Array.from(liveSlides()[0].querySelectorAll('[data-eid]')).find((el) => el.tagName !== 'IMG' && el.tagName !== 'TABLE');
          if (ae7) {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(ae7);
            const pc7 = collectSelectionClipboardPayload();
            objCopyHtml = (pc7 && pc7.items && pc7.items[0] && pc7.items[0].html) || '';
          }
        } catch (_) {}
        try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
        const bad7 = /style="[^"]*font-family:"/.exec(objCopyHtml || '');
        let objStyleOk = false;
        if (objCopyHtml) {
          const d7 = new DOMParser().parseFromString(objCopyHtml, 'text/html');
          const dv = d7.body.querySelector('div');
          const st7 = dv ? (dv.getAttribute('style') || '') : '';
          objStyleOk = !!dv && /\d+pt/.test(st7) && !/"/.test(st7);
        }
        t('clip: object-level copy html keeps style intact with quoted computed font-family',
          !objCopyHtml || (!bad7 && objStyleOk), bad7 ? objCopyHtml.slice(0, 80) : `len=${(objCopyHtml || '').length}`);

        // --- object-level clipboard fidelity: overlay-scaled native text + live-style table ---
        try {
          const ofSleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const ofPrevIdx = editIdx;
          const ofMetric = (el) => {
            if (!el) return { screenFs: 0, lhRatio: 0, rectW: 0, rectH: 0, lines: 0, text: '' };
            const cs = getComputedStyle(el), r = el.getBoundingClientRect();
            const sc = (r.width > 0.5 && el.offsetWidth > 0.5) ? r.width / el.offsetWidth : 1;
            const fs = parseFloat(cs.fontSize) || 0;
            const lhr = parseFloat(cs.lineHeight);
            let lines = 1;
            try {
              const rg = document.createRange(); rg.selectNodeContents(el);
              const rects = Array.from(rg.getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5).sort((a, b) => a.top - b.top);
              let cb = -Infinity; lines = 0;
              rects.forEach((x) => { if (x.top >= cb - 1) { lines++; cb = x.bottom; } else cb = Math.max(cb, x.bottom); });
              if (!lines) lines = 1;
            } catch (_) {}
            return {
              screenFs: +(fs * sc).toFixed(2), lhRatio: (isFinite(lhr) && fs > 0) ? +(lhr / fs).toFixed(3) : 0,
              rectW: +r.width.toFixed(1), rectH: +r.height.toFixed(1), lines,
              text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
            };
          };
          const ofStyleMap = (st) => {
            const o = {};
            String(st || '').split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); });
            return o;
          };
          const ofRel = (got, want, tol) => !!(got && want && Math.abs(got / want - 1) <= tol);
          const ofTitleIdx = liveSlides().length > 1 ? 1 : 0;
          showSlide(ofTitleIdx); await ofSleep(450);
          const ofTitleSlide = liveSlides()[ofTitleIdx];
          const ofTitleCands = Array.from(ofTitleSlide.querySelectorAll('[data-eid]')).filter((el) => el.tagName !== 'TABLE' && el.tagName !== 'IMG'
            && !el.closest('.edit-overlay, table, aside.notes') && !isStaticDecorEl(el) && (el.innerText || el.textContent || '').trim().length >= 4);
          const ofTitleEl = ofTitleCands.find((el) => /^H[1-6]$/.test(el.tagName) || /title/i.test(el.className || '')) || ofTitleCands[0] || null;
          if (ofTitleEl) {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(ofTitleEl);
            const ofSrcMet = ofMetric(ofTitleEl);
            const ofSrcCs = getComputedStyle(ofTitleEl);
            const ofSrcFsLocal = parseFloat(ofSrcCs.fontSize) || 0;
            const ofSrcLhRatio = lcClipLineHeightRatio(ofSrcCs);
            const ofSrcAlign = /^(left|right|center|justify)$/.test(ofSrcCs.textAlign || '') ? ofSrcCs.textAlign : (ofSrcCs.textAlign === 'start' ? 'left' : ofSrcCs.textAlign === 'end' ? 'right' : 'left');
            const ofK = lcClipOverlayScale(ofTitleSlide, ofTitleEl);
            const ofStage = ofTitleSlide.querySelector('.stage-canvas');
            const ofStageK = ofStage ? (overlayFor(ofTitleSlide).offsetWidth / Math.max(1, ofStage.offsetWidth)) : 1;
            const ofPay = collectSelectionClipboardPayload();
            const ofIt = ofPay && ofPay.items && ofPay.items[0];
            const ofItStyle = (ofIt && ofIt.style) || '';
            const ofStM = ofStyleMap(ofItStyle);
            const ofExpPt = (Math.abs(ofK - 1) < 0.005) ? Math.round(ofSrcFsLocal * 0.75) : Math.round(ofSrcFsLocal * ofK * 0.75 * 10) / 10;
            const ofFsOk = !!ofIt && Math.abs(parseFloat(ofStM['font-size'] || '0') - ofExpPt) <= 0.11;
            const ofScaleOk = ofStage
              ? (Math.abs(ofK - 1.25) <= 0.04 && Math.abs(ofK - ofStageK) <= 0.06)
              : (Math.abs(ofK - 1) <= 0.03);
            t('clip: native authored text payload uses overlay scale (fixed 1.25x / flow 1x) for font-size (k=1 keeps legacy integer pt)',
              ofFsOk && ofScaleOk && /^\d+(?:\.\d+)?pt$/.test(ofStM['font-size'] || ''),
              JSON.stringify({ k: +ofK.toFixed(3), stageK: +ofStageK.toFixed(3), expPt: ofExpPt, got: ofItStyle.slice(0, 100) }).slice(0, 320));
            const ofLhOk = Math.abs(parseFloat(ofStM['line-height'] || '0') - ofSrcLhRatio) <= 0.025;
            const ofAlignOk = ofStM['text-align'] === ofSrcAlign;
            t('clip: native authored text payload preserves computed line-height ratio and text-align',
              !!ofIt && ofLhOk && ofAlignOk && !/"/.test(ofItStyle) && /color:/.test(ofItStyle) && /font-family:/.test(ofItStyle),
              JSON.stringify({ srcLh: ofSrcLhRatio, gotLh: ofStM['line-height'], srcAlign: ofSrcAlign, gotAlign: ofStM['text-align'], style: ofItStyle.slice(0, 130) }).slice(0, 360));
            // synthetic inline span font-size scaling via cleanInlineCssHtml(scale) + white-space/letter spacing
            const ofHost = ofTitleSlide.querySelector('.stage-canvas') || ofTitleSlide;
            const ofTmp = document.createElement('div');
            ofTmp.dataset.eid = sidOf(ofTitleSlide) + ':ofclip98';
            ofTmp.style.cssText = 'position:absolute;left:24px;top:24px;width:320px;font-size:20px;line-height:1.25;text-align:center;white-space:nowrap;color:rgb(10, 20, 30);font-weight:600;font-style:italic;';
            ofTmp.innerHTML = '外<span style="font-size:20px;color:rgb(200, 0, 0);">内</span><span style="font-size:12pt;">点</span>';
            ofHost.appendChild(ofTmp);
            let ofTmpClone = null, ofTmpK = 1;
            try {
              clearSelection(true); clearAuthoredSelection(true);
              selectAuthored(ofTmp);
              ofTmpK = lcClipOverlayScale(ofTitleSlide, ofTmp);
              const ofTmpPay = collectSelectionClipboardPayload();
              const ofTmpIt = ofTmpPay && ofTmpPay.items && ofTmpPay.items[0];
              const ofTmpSt = ofStyleMap((ofTmpIt && ofTmpIt.style) || '');
              const ofTmpDoc = new DOMParser().parseFromString((ofTmpIt && ofTmpIt.html) || '', 'text/html');
              const ofTmpSpans = Array.from(ofTmpDoc.querySelectorAll('span'));
              const ofSp0 = ofStyleMap(ofTmpSpans[0] && ofTmpSpans[0].getAttribute('style'));
              const ofSp1 = ofStyleMap(ofTmpSpans[1] && ofTmpSpans[1].getAttribute('style'));
              const ofExpTmpPt = (Math.abs(ofTmpK - 1) < 0.005) ? Math.round(20 * 0.75) : Math.round(20 * ofTmpK * 0.75 * 10) / 10;
              const ofExpInlinePx = Math.round(20 * ofTmpK * 100) / 100;
              const ofExpInlinePtPx = Math.round(16 * ofTmpK * 100) / 100;
              const ofStrip = (v) => String(v || '').replace(/\.0+$/, '');
              ofTmpClone = {
                ok: !!ofTmpIt && parseFloat(ofTmpSt['font-size'] || '0') === ofExpTmpPt
                  && ofTmpSt['line-height'] === '1.25' && ofTmpSt['text-align'] === 'center' && ofTmpSt['white-space'] === 'nowrap'
                  && ofTmpSt['font-weight'] === '600' && ofTmpSt['font-style'] === 'italic'
                  && ofSp0['font-size'] === ofStrip(ofExpInlinePx) + 'px' && ofSp0['color'] === 'rgb(200, 0, 0)'
                  && ofSp1['font-size'] === ofStrip(ofExpInlinePtPx) + 'px',
                k: +ofTmpK.toFixed(3), outer: (ofTmpIt && ofTmpIt.style || '').slice(0, 130), sp0: ofSp0, sp1: ofSp1,
              };
            } finally {
              try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
              if (ofTmp.parentNode) ofTmp.remove();
            }
            t('clip: native authored payload scales inline px/pt font-size into overlay px; keeps text-align/white-space/weight/style',
              !!(ofTmpClone && ofTmpClone.ok), JSON.stringify(ofTmpClone).slice(0, 360));
            // same-deck object paste of the real native title: screen font/lh/width/line preserved + single undo
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(ofTitleEl);
            const ofPayAgain = collectSelectionClipboardPayload();
            const ofStr = copyPayloadStrings(ofPayAgain);
            const ofSid = sidOf(ofTitleSlide);
            const ofB0 = ((slideStoreBySid(ofSid) || {}).blocks || []).length;
            const ofAdded = await doPasteParts({ html: ofStr.html, plain: ofStr.plain, payload: ofPayAgain });
            await ofSleep(120);
            const ofBs = (slideStoreBySid(ofSid) || {}).blocks || [];
            const ofNewM = ofBs[ofBs.length - 1];
            const ofNewEl = ofNewM ? ofTitleSlide.querySelector(`.edit-block[data-bid="${ofNewM.id}"]`) : null;
            const ofRoot = ofNewEl ? (ofNewEl.querySelector(':scope > .eb-body')?.firstElementChild || ofNewEl.querySelector(':scope > .eb-body')) : null;
            const ofTgtMet = ofMetric(ofRoot);
            const ofPasteFontOk = ofAdded === 1 && ofBs.length === ofB0 + 1 && ofRel(ofTgtMet.screenFs, ofSrcMet.screenFs, 0.05)
              && Math.abs(ofTgtMet.lhRatio - ofSrcMet.lhRatio) <= 0.03;
            const ofPasteWidthOk = ofRel(ofTgtMet.rectW, ofSrcMet.rectW, 0.05) && ofTgtMet.lines === ofSrcMet.lines
              && ofTgtMet.text.replace(/\s+/g, '').includes(ofSrcMet.text.replace(/\s+/g, '').slice(0, 10));
            t('clip: native authored text same-deck paste preserves screen font (±5%) and line-height ratio',
              ofPasteFontOk, JSON.stringify({ src: ofSrcMet, got: ofTgtMet, added: ofAdded }).slice(0, 360));
            t('clip: native authored text same-deck paste preserves width (±5%), text/lines, and one undo restores blocks',
              ofPasteWidthOk && ofAdded === 1, JSON.stringify({ src: { w: ofSrcMet.rectW, lines: ofSrcMet.lines }, got: { w: ofTgtMet.rectW, lines: ofTgtMet.lines }, added: ofAdded }).slice(0, 300));
            undo(); await ofSleep(120);
            const ofUndoOk = ((slideStoreBySid(ofSid) || {}).blocks || []).length === ofB0;
            t('clip: native authored text object paste single undo removes the pasted block', ofUndoOk, `b0=${ofB0} now=${(((slideStoreBySid(ofSid) || {}).blocks) || []).length}`);
            clearSelection(true); clearAuthoredSelection(true);
          }

          // --- native table: live-cell computed style + overlay-scaled col/row/padding/fs ---
          let ofTblIdx = -1;
          for (let i = 0; i < liveSlides().length; i++) {
            const sl = liveSlides()[i];
            const tb = Array.from(sl.querySelectorAll('table')).find((x) => !x.closest('.edit-overlay, .edit-block'));
            if (tb) { ofTblIdx = i; break; }
          }
          const ofTblTemp = ofTblIdx < 0;
          if (ofTblTemp) ofTblIdx = 0;
          showSlide(ofTblIdx); await ofSleep(450);
          const ofTblSlide = liveSlides()[ofTblIdx];
          let ofTbl = Array.from(ofTblSlide.querySelectorAll('table')).find((x) => !x.closest('.edit-overlay, .edit-block'));
          if (!ofTbl) {
            ofTbl = document.createElement('table');
            ofTbl.dataset.eid = sidOf(ofTblSlide) + ':ofclip99';
            ofTbl.style.cssText = 'position:absolute;left:30px;top:30px;width:300px;border-collapse:collapse;table-layout:fixed;font-size:20px;line-height:1.2;color:rgb(51, 51, 51);';
            ofTbl.innerHTML = '<colgroup><col style="width:120px"><col style="width:180px"></colgroup><tbody>'
              + '<tr style="height:60px"><td style="background:#EEE5F2;padding:3px 14px;border-bottom:1px solid rgb(223, 216, 226);font-size:16px;color:rgb(102, 8, 116);font-weight:700;text-align:right;vertical-align:middle;">指标甲</td>'
              + '<td style="background:rgb(255, 255, 255);padding:3px 14px;border-bottom:1px solid rgb(223, 216, 226);font-size:16px;color:rgb(55, 49, 61);text-align:left;vertical-align:middle;">数值乙</td></tr>'
              + '<tr style="height:60px"><td style="background:rgb(255, 255, 255);padding:3px 14px;border-bottom:1px solid rgb(223, 216, 226);font-size:16px;color:rgb(55, 49, 61);text-align:left;">行二</td>'
              + '<td style="background:rgb(255, 255, 255);padding:3px 14px;border-bottom:1px solid rgb(223, 216, 226);font-size:16px;color:rgb(55, 49, 61);text-align:left;">值二</td></tr></tbody>';
            (ofTblSlide.querySelector('.stage-canvas') || ofTblSlide).appendChild(ofTbl);
          }
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(ofTbl);
            const ofTblSid = sidOf(ofTblSlide);
            const ofTblK = lcClipOverlayScale(ofTblSlide, ofTbl);
            const ofTableBox = localBoxOf(ofTblSlide, ofTbl);
            const ofTblSrcMet = ofMetric(ofTbl);
            const ofTblRectSrc = ofTbl.getBoundingClientRect();
            const ofTblCells = Array.from(ofTbl.querySelectorAll('td,th'));
            const ofCellSrc = ofTblCells.find((c) => getComputedStyle(c).textAlign === 'right' && getComputedStyle(c).borderBottomStyle !== 'none')
              || ofTblCells.find((c) => getComputedStyle(c).textAlign === 'right') || ofTblCells[1] || ofTblCells[0];
            const ofCellIdx = ofTblCells.indexOf(ofCellSrc);
            const ofCellSrcCs = getComputedStyle(ofCellSrc);
            const ofCellSrcR = ofCellSrc.getBoundingClientRect();
            const ofCellSrcSc = (ofCellSrcR.width > 0.5 && ofCellSrc.offsetWidth > 0.5) ? ofCellSrcR.width / ofCellSrc.offsetWidth : 1;
            const ofCellSrcM = {
              fs: parseFloat(ofCellSrcCs.fontSize) || 0,
              screenFs: +((parseFloat(ofCellSrcCs.fontSize) || 0) * ofCellSrcSc).toFixed(2),
              lhRatio: lcClipLineHeightRatio(ofCellSrcCs), align: ofCellSrcCs.textAlign, bg: ofCellSrcCs.backgroundColor,
              color: ofCellSrcCs.color, weight: parseInt(ofCellSrcCs.fontWeight, 10) || 400,
              padLScr: +((parseFloat(ofCellSrcCs.paddingLeft) || 0) * ofCellSrcSc).toFixed(2),
              padTScr: +((parseFloat(ofCellSrcCs.paddingTop) || 0) * ofCellSrcSc).toFixed(2),
              padL: parseFloat(ofCellSrcCs.paddingLeft) || 0, padT: parseFloat(ofCellSrcCs.paddingTop) || 0,
              borderColor: ofCellSrcCs.borderBottomColor, borderStyle: ofCellSrcCs.borderBottomStyle, borderW: parseFloat(ofCellSrcCs.borderBottomWidth) || 0,
            };
            const ofCellK = lcClipOverlayScale(ofTblSlide, ofCellSrc);
            const ofTblPay = collectSelectionClipboardPayload();
            const ofTblIt = ofTblPay && ofTblPay.items && ofTblPay.items[0];
            const ofTblDoc = new DOMParser().parseFromString((ofTblIt && ofTblIt.html) || '', 'text/html');
            const ofTableEl = ofTblDoc.querySelector('table');
            const ofTableSt = ofStyleMap(ofTableEl && ofTableEl.getAttribute('style'));
            const ofCols = Array.from(ofTblDoc.querySelectorAll('col')).map((c) => parseFloat(((/width\s*:\s*([\d.]+)px/.exec(c.getAttribute('style') || '') || [])[1]) || '0'));
            const ofRowEls = Array.from(ofTblDoc.querySelectorAll('tr'));
            const ofRowSt0 = ofStyleMap(ofRowEls[0] && ofRowEls[0].getAttribute('style'));
            const ofCellEls = Array.from(ofTblDoc.querySelectorAll('td,th'));
            const ofCellEl = ofCellEls[ofCellIdx] || ofCellEls[0];
            const ofCellSt = ofStyleMap(ofCellEl && ofCellEl.getAttribute('style'));
            const ofPadParts = String(ofCellSt['padding'] || '').split(/\s+/).map((x) => parseFloat(x) || 0);
            const ofColsSum = ofCols.reduce((a, b) => a + b, 0);
            const ofTblFsExp = Math.round(parseFloat(getComputedStyle(ofTbl).fontSize) * ofTblK * 0.75 * 10) / 10;
            const ofCellFsExp = Math.round(ofCellSrcM.fs * ofCellK * 0.75 * 10) / 10;
            const ofRow0 = ofTbl.querySelector('tr');
            const ofRow0H = ofRow0 ? localBoxOf(ofTblSlide, ofRow0).h : 0;
            const ofTblGeometryOk = !!ofTableEl
              && ofTableSt['border-collapse'] === 'collapse' && ofTableSt['table-layout'] === 'fixed'
              && ofTableSt['width'] === '100%'
              && Math.abs(parseFloat(ofTableSt['font-size'] || '0') - ofTblFsExp) <= 0.11
              && Math.abs(parseFloat(ofTableSt['line-height'] || '0') - lcClipLineHeightRatio(getComputedStyle(ofTbl))) <= 0.03
              && ofCols.length >= 2 && ofRow0H > 0 && ofRel(ofColsSum, ofTableBox.w, 0.03)
              && Math.abs(parseFloat(ofRowSt0['height'] || '0') - ofRow0H) <= 0.15;
            t('clip: native table payload uses overlay px for table font/col widths/row heights (live computed, fixed 1.25x / flow 1x)',
              ofTblGeometryOk,
              JSON.stringify({ k: +ofTblK.toFixed(3), boxW: +ofTableBox.w.toFixed(1), cols: ofCols.map((x) => +x.toFixed(1)), sum: +ofColsSum.toFixed(1), rowH: ofRowSt0['height'], srcRowH: +ofRow0H.toFixed(2), tableStyle: ofTableEl && ofTableEl.getAttribute('style') }).slice(0, 380));
            const ofCellStyleOk = !!ofCellEl
              && Math.abs(parseFloat(ofCellSt['font-size'] || '0') - ofCellFsExp) <= 0.11
              && Math.abs(parseFloat(ofCellSt['line-height'] || '0') - ofCellSrcM.lhRatio) <= 0.03
              && ofCellSt['color'] === ofCellSrcM.color
              && ofCellSt['background-color'] === ofCellSrcM.bg
              && ofCellSt['text-align'] === ofCellSrcM.align
              && (ofCellSrcM.weight < 600 || ofCellSt['font-weight'] === '700')
              && ofCellSt['border-bottom'] && ofCellSt['border-bottom'] !== 'none' && ofCellSt['border-bottom'].includes(ofCellSrcM.borderColor)
              && ofPadParts.length >= 2
              && Math.abs(ofPadParts[0] - Math.round(ofCellSrcM.padT * ofCellK * 100) / 100) <= 0.08
              && Math.abs(ofPadParts[1] - Math.round(ofCellSrcM.padL * ofCellK * 100) / 100) <= 0.08;
            t('clip: native table live cell keeps font/lh/color/bg/align/weight/padding/border (not detached clone; no uniform #c2c8d0)',
              ofCellStyleOk,
              JSON.stringify({ expPt: ofCellFsExp, cellStyle: ofCellEl && ofCellEl.getAttribute('style'), src: ofCellSrcM }).slice(0, 420));
            const ofTblStr = copyPayloadStrings(ofTblPay);
            const ofTblB0 = ((slideStoreBySid(ofTblSid) || {}).blocks || []).length;
            const ofTblAdded = await doPasteParts({ html: ofTblStr.html, plain: ofTblStr.plain, payload: ofTblPay });
            await ofSleep(120);
            const ofTblBs = (slideStoreBySid(ofTblSid) || {}).blocks || [];
            const ofTblNewM = ofTblBs[ofTblBs.length - 1];
            const ofTblElNew = ofTblNewM ? ofTblSlide.querySelector(`.edit-block[data-bid="${ofTblNewM.id}"]`) : null;
            const ofTblRoot = ofTblElNew ? (ofTblElNew.querySelector(':scope > .eb-body')?.firstElementChild || ofTblElNew.querySelector(':scope > .eb-body')) : null;
            const ofTblTgtMet = ofMetric(ofTblRoot);
            const ofTgtRect = ofTblRoot ? ofTblRoot.getBoundingClientRect() : { width: 0, height: 0 };
            const ofTgtCells = ofTblRoot ? Array.from(ofTblRoot.querySelectorAll('td,th')) : [];
            const ofTgtCell = ofTgtCells[ofCellIdx] || ofTgtCells[0];
            const ofTgtCellCs = ofTgtCell ? getComputedStyle(ofTgtCell) : null;
            const ofTgtCellR = ofTgtCell ? ofTgtCell.getBoundingClientRect() : { width: 0 };
            const ofTgtCellSc = (ofTgtCell && ofTgtCellR.width > 0.5 && ofTgtCell.offsetWidth > 0.5) ? ofTgtCellR.width / ofTgtCell.offsetWidth : 1;
            const ofTgtCellM = ofTgtCell ? {
              screenFs: +((parseFloat(ofTgtCellCs.fontSize) || 0) * ofTgtCellSc).toFixed(2),
              lhRatio: lcClipLineHeightRatio(ofTgtCellCs), align: ofTgtCellCs.textAlign, bg: ofTgtCellCs.backgroundColor,
              padLScr: +((parseFloat(ofTgtCellCs.paddingLeft) || 0) * ofTgtCellSc).toFixed(2),
              padTScr: +((parseFloat(ofTgtCellCs.paddingTop) || 0) * ofTgtCellSc).toFixed(2),
            } : {};
            const ofTblPasteOk = ofTblAdded === 1 && ofTblBs.length === ofTblB0 + 1 && !!ofTblRoot
              && ofRel(ofTblTgtMet.screenFs, ofTblSrcMet.screenFs, 0.07)
              && Math.abs(ofTblTgtMet.lhRatio - ofTblSrcMet.lhRatio) <= 0.04
              && ofRel(ofTgtRect.width, ofTblRectSrc.width, 0.07)
              && ofRel(ofTgtRect.height, ofTblRectSrc.height, 0.10);
            t('clip: native table same-deck paste preserves table screen font/lh/width/height (±7/±10%)',
              ofTblPasteOk,
              JSON.stringify({ src: { fs: ofTblSrcMet.screenFs, lh: ofTblSrcMet.lhRatio, w: +ofTblRectSrc.width.toFixed(1), h: +ofTblRectSrc.height.toFixed(1) }, got: { fs: ofTblTgtMet.screenFs, lh: ofTblTgtMet.lhRatio, w: +ofTgtRect.width.toFixed(1), h: +ofTgtRect.height.toFixed(1) }, added: ofTblAdded }).slice(0, 380));
            const ofTblCellPasteOk = ofRel(ofTgtCellM.screenFs, ofCellSrcM.screenFs, 0.06)
              && Math.abs(ofTgtCellM.lhRatio - ofCellSrcM.lhRatio) <= 0.04
              && ofTgtCellM.align === ofCellSrcM.align && ofTgtCellM.bg === ofCellSrcM.bg
              && ofRel(ofTgtCellM.padLScr, ofCellSrcM.padLScr, 0.12) && ofRel(ofTgtCellM.padTScr, ofCellSrcM.padTScr, 0.12);
            t('clip: native table pasted cell preserves screen font/lh/align/bg/padding (±12%)',
              ofTblCellPasteOk,
              JSON.stringify({ src: ofCellSrcM, got: ofTgtCellM }).slice(0, 380));
            undo(); await ofSleep(120);
            const ofTblUndoOk = ((slideStoreBySid(ofTblSid) || {}).blocks || []).length === ofTblB0;
            t('clip: native table object paste single undo restores blocks', ofTblUndoOk, `b0=${ofTblB0} now=${(((slideStoreBySid(ofTblSid) || {}).blocks) || []).length}`);
            // legacy nativeTableToCleanHtml + Office export must stay byte-compatible (old default table CSS)
            const ofLegacy = nativeTableToCleanHtml(ofTbl);
            const ofLegacyDoc = new DOMParser().parseFromString(ofLegacy, 'text/html');
            const ofLegacyTd = ofLegacyDoc.querySelector('td');
            const ofLegacySt = ofStyleMap(ofLegacyTd && ofLegacyTd.getAttribute('style'));
            const ofLegacyTableSt = ofStyleMap(ofLegacyDoc.querySelector('table') && ofLegacyDoc.querySelector('table').getAttribute('style'));
            const ofLegacyOk = ofLegacySt['border'] === '1px solid #c2c8d0' && ofLegacySt['padding'] === '5px 9px'
              && ofLegacySt['line-height'] === '1.3' && ofLegacyTableSt['line-height'] === '1.3'
              && !ofLegacy.includes('text-align:right') && !ofLegacy.includes('background-color:rgb(238, 229, 242)');
            const ofOffice = buildOfficeSlideHtml(ofTblSlide) || '';
            const ofOfficeDoc = new DOMParser().parseFromString(ofOffice, 'text/html');
            const ofOfficeTd = ofOfficeDoc.querySelector('td');
            const ofOfficeTdSt = ofStyleMap(ofOfficeTd && ofOfficeTd.getAttribute('style'));
            const ofOfficeOk = !ofOfficeDoc.querySelector('table') || (ofOfficeTdSt['border'] === '1px solid #c2c8d0' && ofOfficeTdSt['padding'] === '5px 9px' && ofOfficeTdSt['line-height'] === '1.3');
            t('clip: legacy nativeTableToCleanHtml + Office table export output stays unchanged (old default table CSS, no live-cell overrides)',
              ofLegacyOk && ofOfficeOk, JSON.stringify({ legacyTd: ofLegacySt, officeTd: ofOfficeTdSt, legacy: ofLegacy.slice(0, 180) }).slice(0, 360));
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (ofTblTemp && ofTbl && ofTbl.parentNode) ofTbl.remove();
          }
          try { showSlide(ofPrevIdx); clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
        } catch (e) { t('clip: object fidelity selftest block', false, String(e && e.stack || e)); }

        // --- object clipboard rich inline + lists + merged-cell table grid ---
        try {
          const orSleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const orPrevIdx = editIdx;
          const orStyleMap = (st) => {
            const o = {};
            String(st || '').split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); });
            return o;
          };
          const orNum = (v, dp) => { const n = Number(v); if (!isFinite(n)) return '0'; const p = Math.pow(10, dp == null ? 2 : dp); return String(Math.round(n * p) / p); };
          const orScaledPx = (v, k) => orNum((parseFloat(v) || 0) * k, 2) + 'px';
          const orTransparent = (v) => !v || /^transparent$/i.test(v) || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/i.test(v);
          const orRadiusScaled = (v, k) => String(v || '').trim().split(/\s+/).map((t) => /%$/.test(t) ? t : (isFinite(parseFloat(t)) ? orNum(parseFloat(t) * k, 2) + 'px' : t)).join(' ');
          const orRadiusActive = (v) => String(v || '').split(/[\s/]+/).filter(Boolean).some((t) => Math.abs(parseFloat(t) || 0) > .001);
          const orRichCheck = (parsedEl, liveEl, parentCs, k) => {
            const fails = [];
            if (!parsedEl) return ['missing'];
            const cs = getComputedStyle(liveEl), st = orStyleMap(parsedEl.getAttribute('style'));
            const chk = (ok, name) => { if (!ok) fails.push(name + ' got=' + (st[name] || '') + ' want=' + cs); };
            if (cs.color !== parentCs.color && st['color'] !== cs.color) fails.push('color got=' + (st['color'] || '') + ' want=' + cs.color);
            if (cs.fontWeight !== parentCs.fontWeight && st['font-weight'] !== cs.fontWeight) fails.push('font-weight got=' + (st['font-weight'] || '') + ' want=' + cs.fontWeight);
            if (cs.fontStyle !== parentCs.fontStyle && st['font-style'] !== cs.fontStyle) fails.push('font-style got=' + (st['font-style'] || '') + ' want=' + cs.fontStyle);
            if (cs.fontFamily !== parentCs.fontFamily) {
              const wantFf = String(cs.fontFamily).replace(/["\\]/g, "'").replace(/\s+/g, ' ').trim();
              if (st['font-family'] !== wantFf) fails.push('font-family got=' + (st['font-family'] || '') + ' want=' + wantFf);
            }
            if (cs.fontSize !== parentCs.fontSize && st['font-size'] !== orScaledPx(cs.fontSize, k)) fails.push('font-size got=' + (st['font-size'] || '') + ' want=' + orScaledPx(cs.fontSize, k));
            if (!orTransparent(cs.backgroundColor) && st['background-color'] !== cs.backgroundColor) fails.push('background-color got=' + (st['background-color'] || '') + ' want=' + cs.backgroundColor);
            if (cs.backgroundImage && cs.backgroundImage !== 'none' && lcSafeInlineBackground(cs.backgroundImage) && st['background-image'] !== cs.backgroundImage) fails.push('background-image got=' + (st['background-image'] || '') + ' want=' + cs.backgroundImage);
            if (parseFloat(cs.opacity) < .999 && Math.abs(parseFloat(st['opacity'] || '1') - parseFloat(cs.opacity)) > .002) fails.push('opacity got=' + (st['opacity'] || '') + ' want=' + cs.opacity);
            if (cs.textDecorationLine && cs.textDecorationLine !== 'none' && st['text-decoration-line'] !== cs.textDecorationLine) fails.push('text-decoration-line got=' + (st['text-decoration-line'] || '') + ' want=' + cs.textDecorationLine);
            ['top', 'right', 'bottom', 'left'].forEach((side) => {
              const bw = parseFloat(cs[`border${side[0].toUpperCase() + side.slice(1)}Width`]) || 0;
              const bs = cs[`border${side[0].toUpperCase() + side.slice(1)}Style`] || 'none';
              if (bw > 0 && bs !== 'none' && bs !== 'hidden') {
                const got = st['border-' + side] || '';
                const bc = cs[`border${side[0].toUpperCase() + side.slice(1)}Color`] || cs.color;
                const want = `${orNum(bw * k, 2)}px ${bs} ${bc}`;
                if (got !== want) fails.push('border-' + side + ' got=' + got + ' want=' + want);
              }
            });
            if (orRadiusActive(cs.borderRadius) && st['border-radius'] !== orRadiusScaled(cs.borderRadius, k)) fails.push('border-radius got=' + (st['border-radius'] || '') + ' want=' + orRadiusScaled(cs.borderRadius, k));
            const pop = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => parseFloat(v) || 0);
            if (pop.some((x) => x > .01)) {
              const wantPad = pop.map((x) => orNum(x * k, 2) + 'px').join(' ');
              if (st['padding'] !== wantPad) fails.push('padding got=' + (st['padding'] || '') + ' want=' + wantPad);
            }
            return fails;
          };
          // pick a fresh host slide (slide 1) after previous block reset
          const orRichSlideIdx = liveSlides().length > 1 ? 1 : 0;
          showSlide(orRichSlideIdx); await orSleep(420);
          const orRichSlide = liveSlides()[orRichSlideIdx];
          const orRichHost = orRichSlide.querySelector('.stage-canvas') || orRichSlide;
          const orTmp = document.createElement('div');
          orTmp.dataset.eid = sidOf(orRichSlide) + ':orclip90';
          orTmp.style.cssText = 'position:absolute;left:20px;top:20px;width:560px;font-size:22px;line-height:1.4;color:rgb(20, 30, 40);font-weight:400;text-align:left;overflow-wrap:anywhere;word-break:break-word;text-transform:uppercase;';
          const orPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
          orTmp.innerHTML = '<strong id="or-strong" class="x y">粗体词</strong> <em id="or-em">斜体词</em> <code id="or-code">inlineCode()</code> '
            + '<span class="cite" id="or-cite">[引用来源]</span> <a id="or-a" href="https://example.com/a?x=1&amp;y=2" title="示例链接">链接文字</a> '
            + '<a id="or-bad-a" href="javascript:alert(1)">坏链</a> <img id="or-img" src="' + orPng + '" alt="点图" style="width:18px;height:12px;vertical-align:middle;border-radius:3px;"> '
            + '<span id="or-box" style="font-size:14px;line-height:1.6;letter-spacing:1px;text-transform:capitalize;color:rgb(150, 30, 20);text-decoration:underline dotted rgb(200, 0, 0);text-decoration-thickness:2px;text-underline-offset:3px;background:linear-gradient(rgb(200, 0, 0), rgb(0, 0, 255));border:1px solid rgb(10, 20, 30);border-radius:4px;padding:2px 4px;">样式盒</span> '
            + '<span id="or-hidden" style="display:none">隐藏词</span><script>window.__orBad=1;</script>';
          orRichHost.appendChild(orTmp);
          let orRichOk = false, orRichDbg = {};
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(orTmp);
            const orRichK = lcClipOverlayScale(orRichSlide, orTmp);
            const orRichPay = collectSelectionClipboardPayload();
            const orRichIt = orRichPay && orRichPay.items && orRichPay.items[0];
            const orRichOuter = orStyleMap((orRichIt && orRichIt.style) || '');
            const orRichDoc = new DOMParser().parseFromString((orRichIt && orRichIt.html) || '', 'text/html');
            const orRootDiv = orRichDoc.body.firstElementChild;
            const orFindByText = (txt) => Array.from(orRootDiv ? orRootDiv.querySelectorAll('*') : []).find((e) => (e.textContent || '').trim() === txt) || null;
            const orStrong = orRootDiv && orRootDiv.querySelector('strong');
            const orEm = orRootDiv && orRootDiv.querySelector('em');
            const orCode = orRootDiv && orRootDiv.querySelector('code');
            const orLink = Array.from(orRootDiv ? orRootDiv.querySelectorAll('a') : []).find((a) => (a.textContent || '').trim() === '链接文字') || null;
            const orBadLink = Array.from(orRootDiv ? orRootDiv.querySelectorAll('a') : []).find((a) => (a.textContent || '').trim() === '坏链') || null;
            const orCiteLive = orTmp.querySelector('#or-cite');
            const orCiteParsed = orFindByText('[引用来源]');
            const orBoxLive = orTmp.querySelector('#or-box');
            const orBoxParsed = orFindByText('样式盒');
            const orRootCs = getComputedStyle(orTmp);
            const orParentOf = (sel) => getComputedStyle(orTmp);
            const orFails = [];
            if (!orRichIt) orFails.push('no payload');
            if (orRichDoc.querySelector('script')) orFails.push('script kept');
            if ((orRootDiv && orRootDiv.textContent || '').includes('隐藏词')) orFails.push('hidden kept');
            if (orFails.length === 0) {
              const orLiveStrong = orTmp.querySelector('#or-strong');
              const orLiveEm = orTmp.querySelector('#or-em');
              const orLiveCode = orTmp.querySelector('#or-code');
              const orLiveLink = orTmp.querySelector('#or-a');
              const orC1 = orRichCheck(orStrong, orLiveStrong, orRootCs, orRichK);
              const orC2 = orRichCheck(orEm, orLiveEm, orRootCs, orRichK);
              const orC3 = orRichCheck(orCode, orLiveCode, orRootCs, orRichK);
              const orC4 = orRichCheck(orCiteParsed, orCiteLive, orRootCs, orRichK);
              const orC5 = orRichCheck(orLink, orLiveLink, orRootCs, orRichK);
              if (orC1.length) orFails.push('strong:' + orC1.join(','));
              if (orC2.length) orFails.push('em:' + orC2.join(','));
              if (orC3.length) orFails.push('code:' + orC3.join(','));
              if (orC4.length) orFails.push('cite:' + orC4.join(','));
              if (orC5.length) orFails.push('a:' + orC5.join(','));
              if (!orLink || orLink.getAttribute('href') !== 'https://example.com/a?x=1&y=2' || orLink.getAttribute('title') !== '示例链接') orFails.push('link attrs');
              if (orBadLink && orBadLink.getAttribute('href')) orFails.push('js href kept');
              // class/id/data stripped everywhere
              const orLeaks = Array.from(orRootDiv ? orRootDiv.querySelectorAll('*') : []).filter((e) => e.hasAttribute('class') || e.hasAttribute('id') || Array.from(e.attributes).some((a) => a.name.startsWith('data-'))).map((e) => e.tagName);
              if (orLeaks.length) orFails.push('attr leak:' + orLeaks.join(','));
              // inline box style
              const orBoxSt = orStyleMap(orBoxParsed && orBoxParsed.getAttribute('style'));
              const orBoxLiveCs = getComputedStyle(orBoxLive);
              const orBoxChecks = [
                ['font-size', orScaledPx(orBoxLiveCs.fontSize, orRichK)],
                ['line-height', String(Math.round(parseFloat(orBoxLiveCs.lineHeight) / parseFloat(orBoxLiveCs.fontSize) * 100) / 100)],
                ['letter-spacing', orScaledPx(orBoxLiveCs.letterSpacing, orRichK)],
                ['text-transform', orBoxLiveCs.textTransform],
                ['text-decoration-line', orBoxLiveCs.textDecorationLine],
                ['text-decoration-style', orBoxLiveCs.textDecorationStyle],
                ['text-decoration-color', orBoxLiveCs.textDecorationColor],
                ['text-decoration-thickness', orScaledPx(orBoxLiveCs.textDecorationThickness, orRichK)],
                ['text-underline-offset', orScaledPx(orBoxLiveCs.textUnderlineOffset, orRichK)],
                ['border-top', `${orNum(parseFloat(orBoxLiveCs.borderTopWidth) * orRichK, 2)}px ${orBoxLiveCs.borderTopStyle} ${orBoxLiveCs.borderTopColor}`],
                ['border-radius', orRadiusScaled(orBoxLiveCs.borderRadius, orRichK)],
                ['padding', [orBoxLiveCs.paddingTop, orBoxLiveCs.paddingRight, orBoxLiveCs.paddingBottom, orBoxLiveCs.paddingLeft].map((v) => orScaledPx(v, orRichK)).join(' ')],
              ];
              orBoxChecks.forEach(([name, want]) => { if (orBoxSt[name] !== want) orFails.push('box.' + name + ' got=' + (orBoxSt[name] || '') + ' want=' + want); });
              if (!String(orBoxSt['background-image'] || '').includes('linear-gradient')) orFails.push('box gradient missing');
              // outer wrapper extras (overflow-wrap / word-break / text-transform)
              if (orRichOuter['overflow-wrap'] !== 'anywhere') orFails.push('outer overflow-wrap');
              if (orRichOuter['word-break'] !== 'break-word') orFails.push('outer word-break');
              if (orRichOuter['text-transform'] !== 'uppercase') orFails.push('outer text-transform');
              // inline img
              const orImgLive = orTmp.querySelector('#or-img');
              const orImgParsed = orRootDiv && orRootDiv.querySelector('img');
              if (!orImgParsed) orFails.push('img missing');
              else {
                const orImgSt = orStyleMap(orImgParsed.getAttribute('style'));
                const orImgK = lcClipOverlayScale(orRichSlide, orImgLive);
                const orImgBox = localBoxOf(orRichSlide, orImgLive);
                if (orImgParsed.getAttribute('src') !== orPng) orFails.push('img src');
                if (orImgParsed.getAttribute('alt') !== '点图') orFails.push('img alt');
                if (orImgSt['width'] !== orScaledPx(String(orImgBox.w) + 'px', 1)) orFails.push('img w got=' + orImgSt['width'] + ' want=' + orScaledPx(String(orImgBox.w) + 'px', 1));
                if (orImgSt['height'] !== orScaledPx(String(orImgBox.h) + 'px', 1)) orFails.push('img h got=' + orImgSt['height'] + ' want=' + orScaledPx(String(orImgBox.h) + 'px', 1));
                if (orImgSt['vertical-align'] !== 'middle') orFails.push('img va got=' + orImgSt['vertical-align']);
                if (orImgSt['border-radius'] !== orRadiusScaled('3px', orImgK)) orFails.push('img rad got=' + orImgSt['border-radius']);
              }
            }
            orRichOk = orFails.length === 0;
            orRichDbg = { k: +orRichK.toFixed(3), fails: orFails, html: String((orRichIt && orRichIt.html) || '').slice(0, 420) };
            t('clip: native rich inline serializer inlines class-driven computed styles (strong/em/code/.cite/a/img) with overlay scale, strips attrs, keeps href/alt, skips hidden/script',
              orRichOk, JSON.stringify(orRichDbg).slice(0, 620));
            // root payload sanity: outer style still has legacy font-size/lh/align fields
            if (orRichIt) {
              const orOuterOk = !!orRichOuter['font-size'] && !!orRichOuter['line-height'] && orRichOuter['text-align'] === 'left'
                && /^\d+(?:\.\d+)?pt$/.test(orRichOuter['font-size']);
              t('clip: rich native text keeps div wrapper legacy style fields (font-size pt/line-height/text-align)', orOuterOk, JSON.stringify(orRichOuter).slice(0, 260));
            }
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (orTmp.parentNode) orTmp.remove();
          }

          // --- root list container + nested list marker/indent ---
          const orList = document.createElement('ul');
          orList.dataset.eid = sidOf(orRichSlide) + ':orclip91';
          orList.style.cssText = 'position:absolute;left:30px;top:30px;width:420px;font-size:20px;line-height:1.4;color:rgb(30, 40, 50);';
          orList.innerHTML = '<li>一级 <strong>粗</strong><ul><li>二级 <span class="cite">[引]</span></li></ul></li><li>另一个</li>';
          const orOl = document.createElement('ol');
          orOl.dataset.eid = sidOf(orRichSlide) + ':orclip92';
          orOl.start = '3';
          orOl.style.cssText = 'position:absolute;left:30px;top:180px;width:420px;font-size:20px;line-height:1.4;color:rgb(30, 40, 50);';
          orOl.innerHTML = '<li>有序甲</li><li>有序乙</li>';
          orRichHost.appendChild(orList); orRichHost.appendChild(orOl);
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(orList);
            const orListK = lcClipOverlayScale(orRichSlide, orList);
            const orListPay = collectSelectionClipboardPayload();
            const orListIt = orListPay && orListPay.items && orListPay.items[0];
            const orListDoc = new DOMParser().parseFromString((orListIt && orListIt.html) || '', 'text/html');
            const orOuterD = orListDoc.body.firstElementChild;
            const orUl = orOuterD && orOuterD.querySelector('ul');
            const orNested = orUl ? orUl.querySelector('ul') : null;
            const orUls = orOuterD ? Array.from(orOuterD.querySelectorAll('ul')) : [];
            const orLis = orOuterD ? Array.from(orOuterD.querySelectorAll('li')) : [];
            const orUlSt = orStyleMap(orUl && orUl.getAttribute('style'));
            const orNestSt = orStyleMap(orNested && orNested.getAttribute('style'));
            const orListOuterSt = orStyleMap(orOuterD && orOuterD.getAttribute('style'));
            const orListCs = getComputedStyle(orList);
            const orLiCs = getComputedStyle(orList.querySelector('li'));
            const orListChecks = [];
            if (!orOuterD || orOuterD.tagName.toLowerCase() !== 'div') orListChecks.push('no outer div');
            if (orListOuterSt['padding'] || orListOuterSt['border-top']) orListChecks.push('outer list wrapper duplicates list box (padding/border)');
            if (!orUl || orUl.tagName.toLowerCase() !== 'ul') orListChecks.push('root ul container missing');
            if (!orNested || orUls.length !== 2) orListChecks.push('nested ul count=' + orUls.length);
            if (orLis.length !== 3) orListChecks.push('li count=' + orLis.length);
            if (orUlSt['list-style-type'] !== orListCs.listStyleType) orListChecks.push('ul list-style got=' + orUlSt['list-style-type'] + ' want=' + orListCs.listStyleType);
            const orExpPad = `0 0 0 ${orNum(parseFloat(orListCs.paddingLeft) * orListK, 2)}px`;
            if (orUlSt['padding'] !== orExpPad) orListChecks.push('ul padding got=' + orUlSt['padding'] + ' want=' + orExpPad);
            if (orUlSt['margin'] !== '0') orListChecks.push('ul margin got=' + orUlSt['margin']);
            if (orNested) {
              const orNestCs = getComputedStyle(orList.querySelector('ul'));
              const orExpNest = `0 0 0 ${orNum(parseFloat(orNestCs.paddingLeft) * orListK, 2)}px`;
              if (orNestSt['padding'] !== orExpNest) orListChecks.push('nested padding got=' + orNestSt['padding'] + ' want=' + orExpNest);
              if (orNestSt['margin'] !== '0') orListChecks.push('nested margin got=' + orNestSt['margin']);
              if (orNestSt['list-style-type'] !== orNestCs.listStyleType) orListChecks.push('nested list-style got=' + orNestSt['list-style-type'] + ' want=' + orNestCs.listStyleType);
            }
            const orLiParsedSt = orStyleMap(orLis[0] && orLis[0].getAttribute('style'));
            const orLiMg = [orLiCs.marginTop, orLiCs.marginRight, orLiCs.marginBottom, orLiCs.marginLeft].map((v) => orNum((parseFloat(v) || 0) * orListK, 2) + 'px').join(' ');
            if (orLiParsedSt['margin'] !== orLiMg) orListChecks.push('li margin got=' + orLiParsedSt['margin'] + ' want=' + orLiMg);
            t('clip: list root keeps ul/ol container, nested list levels, marker list-style-type, scaled padding-left and margin reset',
              orListChecks.length === 0, JSON.stringify({ k: +orListK.toFixed(3), checks: orListChecks, ulStyle: orUl && orUl.getAttribute('style'), nested: orNested && orNested.getAttribute('style') }).slice(0, 460));
            // ordered list start + marker type
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(orOl);
            const orOlK = lcClipOverlayScale(orRichSlide, orOl);
            const orOlPay = collectSelectionClipboardPayload();
            const orOlIt = orOlPay && orOlPay.items && orOlPay.items[0];
            const orOlDoc = new DOMParser().parseFromString((orOlIt && orOlIt.html) || '', 'text/html');
            const orOlEl = orOlDoc.querySelector('ol');
            const orOlSt = orStyleMap(orOlEl && orOlEl.getAttribute('style'));
            const orOlCs = getComputedStyle(orOl);
            const orOlOk = !!orOlEl && orOlEl.getAttribute('start') === '3' && orOlSt['list-style-type'] === orOlCs.listStyleType
              && orOlSt['padding'] === `0 0 0 ${orNum(parseFloat(orOlCs.paddingLeft) * orOlK, 2)}px` && orOlSt['margin'] === '0';
            t('clip: ordered list root keeps <ol start> + computed list-style-type and overlay padding-left',
              orOlOk, JSON.stringify({ start: orOlEl && orOlEl.getAttribute('start'), style: orOlEl && orOlEl.getAttribute('style') }).slice(0, 300));
            // list same-deck paste visual + undo
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(orList);
            const orLpPay = collectSelectionClipboardPayload();
            const orLpStr = copyPayloadStrings(orLpPay);
            const orLpSid = sidOf(orRichSlide);
            const orLpB0 = ((slideStoreBySid(orLpSid) || {}).blocks || []).length;
            const orLpAdded = await doPasteParts({ html: orLpStr.html, plain: orLpStr.plain, payload: orLpPay });
            await orSleep(120);
            const orLpBs = (slideStoreBySid(orLpSid) || {}).blocks || [];
            const orLpM = orLpBs[orLpBs.length - 1];
            const orLpEl = orLpM ? orRichSlide.querySelector(`.edit-block[data-bid="${orLpM.id}"]`) : null;
            const orLpRoot = orLpEl ? (orLpEl.querySelector(':scope > .eb-body')?.firstElementChild || orLpEl.querySelector(':scope > .eb-body')) : null;
            const orLpUl = orLpRoot ? orLpRoot.querySelector('ul') : null;
            const orLpNested = orLpUl ? orLpUl.querySelector('ul') : null;
            const orLpUlCs = orLpUl ? getComputedStyle(orLpUl) : null;
            const orLpNestCs = orLpNested ? getComputedStyle(orLpNested) : null;
            const orLpUlSc = orLpUl && orLpUl.offsetWidth > 0 ? orLpUl.getBoundingClientRect().width / orLpUl.offsetWidth : 1;
            const orLpSrcUlSc = orList.offsetWidth > 0 ? orList.getBoundingClientRect().width / orList.offsetWidth : 1;
            const orLpUlBoxW = localBoxOf(orRichSlide, orLpUl).w, orSrcUlBoxW = localBoxOf(orRichSlide, orList).w;
            const orLpVisualOk = !!orLpRoot && !!orLpUl && !!orLpNested && orLpAdded === 1
              && orLpUlCs.listStyleType === orListCs.listStyleType
              && Math.abs(parseFloat(orLpUlCs.paddingLeft) * orLpUlSc - parseFloat(orListCs.paddingLeft) * orLpSrcUlSc) <= 1.5
              && Math.abs(orLpUlBoxW / orSrcUlBoxW - 1) <= 0.06
              && orLpNestCs.listStyleType === getComputedStyle(orList.querySelector('ul')).listStyleType
              && orLpRoot.querySelectorAll('li').length === 3;
            t('clip: list same-deck paste preserves marker type, screen indent, nested level and item count',
              orLpVisualOk,
              JSON.stringify({ added: orLpAdded, srcType: orListCs.listStyleType, gotType: orLpUlCs && orLpUlCs.listStyleType, srcPad: +(parseFloat(orListCs.paddingLeft) * orLpSrcUlSc).toFixed(2), gotPad: orLpUlCs ? +(parseFloat(orLpUlCs.paddingLeft) * orLpUlSc).toFixed(2) : 0, srcW: +orSrcUlBoxW.toFixed(1), gotW: +orLpUlBoxW.toFixed(1), li: orLpRoot ? orLpRoot.querySelectorAll('li').length : 0 }).slice(0, 360));
            undo(); await orSleep(100);
            const orLpUndoOk = ((slideStoreBySid(orLpSid) || {}).blocks || []).length === orLpB0;
            t('clip: list object paste single undo removes pasted list block', orLpUndoOk, `b0=${orLpB0}`);
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (orList.parentNode) orList.remove();
            if (orOl.parentNode) orOl.remove();
          }

          // --- merged-cell table grid: rowspan/colspan, uneven columns, rich cell, borders, undo ---
          const orTbl = document.createElement('table');
          orTbl.dataset.eid = sidOf(orRichSlide) + ':orclip93';
          orTbl.style.cssText = 'position:absolute;left:20px;top:20px;border-collapse:collapse;table-layout:auto;font-size:16px;line-height:1.2;color:rgb(40, 40, 40);';
          orTbl.innerHTML = '<tbody>'
            + '<tr style="height:44px"><td colspan="2" rowspan="2" style="width:240px;background:#EEE5F2;border:1px solid rgb(150, 100, 170);border-bottom:2px solid rgb(120, 80, 160);padding:4px 8px;font-size:15px;text-align:left;vertical-align:middle;"><strong>合并重点</strong> <em>斜体</em> <span class="cite">引用</span> <a href="https://example.com/x">链接</a> <img src="' + orPng + '" alt="点" style="width:14px;height:10px;vertical-align:middle;border-radius:2px;"></td>'
            + '<td colspan="2" style="width:240px;background:rgb(245, 240, 250);border:1px solid rgb(180, 160, 200);padding:4px 8px;text-align:right;">跨两列</td></tr>'
            + '<tr style="height:40px"><td style="width:80px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">C列</td><td style="width:160px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">D列</td></tr>'
            + '<tr style="height:42px"><td style="width:100px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">A列</td><td style="width:140px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">B列</td><td style="width:80px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">C二</td><td rowspan="2" style="width:160px;border:1px solid rgb(200, 180, 210);padding:4px 8px;background:rgb(250, 245, 235);">跨两行</td></tr>'
            + '<tr style="height:38px"><td style="width:100px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">A二</td><td style="width:140px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">B二</td><td style="width:80px;border:1px solid rgb(200, 180, 210);padding:4px 8px;">C三</td></tr>'
            + '</tbody>';
          const orColSpanTbl = document.createElement('table');
          orColSpanTbl.dataset.eid = sidOf(orRichSlide) + ':orclip94';
          orColSpanTbl.style.cssText = 'position:absolute;left:20px;top:300px;width:240px;border-collapse:collapse;table-layout:fixed;font-size:14px;line-height:1.2;color:rgb(30, 30, 30);';
          orColSpanTbl.innerHTML = '<colgroup><col span="2" style="width:60px"><col style="width:120px"></colgroup><tbody><tr style="height:30px"><td style="border:1px solid rgb(180, 180, 180);padding:2px 4px;">甲</td><td style="border:1px solid rgb(180, 180, 180);padding:2px 4px;">乙</td><td style="border:1px solid rgb(180, 180, 180);padding:2px 4px;">丙</td></tr></tbody>';
          orRichHost.appendChild(orTbl); orRichHost.appendChild(orColSpanTbl);
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(orTbl);
            await orSleep(80);
            const orTblK = lcClipOverlayScale(orRichSlide, orTbl);
            const orTblBox = localBoxOf(orRichSlide, orTbl);
            const orTblSrcRect = orTbl.getBoundingClientRect();
            const orTblRows = Array.from(orTbl.querySelectorAll('tr'));
            const orTblRow3Cells = Array.from(orTblRows[2].children);
            const orTblSrcW = orTblRow3Cells.map((c) => localBoxOf(orRichSlide, c).w);
            const orFirstCell = orTbl.querySelector('tr:first-child td');
            const orFirstCellK = lcClipOverlayScale(orRichSlide, orFirstCell);
            const orFirstCellRectSrc = orFirstCell.getBoundingClientRect();
            const orFirstCs = getComputedStyle(orFirstCell);
            const orSrcImg = orFirstCell.querySelector('img');
            const orSrcImgRect = orSrcImg.getBoundingClientRect();
            const orSrcStrongCs = getComputedStyle(orFirstCell.querySelector('strong'));
            const orTblPay = collectSelectionClipboardPayload();
            const orTblIt = orTblPay && orTblPay.items && orTblPay.items[0];
            const orTblDoc = new DOMParser().parseFromString((orTblIt && orTblIt.html) || '', 'text/html');
            const orTblEl = orTblDoc.querySelector('table');
            const orTblSt = orStyleMap(orTblEl && orTblEl.getAttribute('style'));
            const orCols = Array.from(orTblDoc.querySelectorAll('col')).map((c) => parseFloat(((/width\s*:\s*([\d.]+)px/.exec(c.getAttribute('style') || '') || [])[1]) || '0'));
            const orTblTrs = Array.from(orTblDoc.querySelectorAll('tr'));
            const orRowChecks = orTblTrs.length === 4 && orTblTrs.every((tr, ri) => {
              const want = localBoxOf(orRichSlide, orTblRows[ri]).h;
              const got = parseFloat((orStyleMap(tr.getAttribute('style'))['height'] || '0'));
              return Math.abs(got - want) <= 0.25;
            });
            const orTblGridOk = orCols.length === 4 && orCols.every((w) => w > 0)
              && orTblSt['table-layout'] === 'fixed' && orTblSt['border-collapse'] === 'collapse' && orTblSt['width'] === '100%'
              && Math.abs(orCols.reduce((a, b) => a + b, 0) - orTblBox.w) <= orTblBox.w * 0.03
              && orCols.every((w, i) => orTblSrcW[i] > 0 && Math.abs(w / orTblSrcW[i] - 1) <= 0.05)
              && orCols[1] > orCols[0] * 1.15 && orCols[3] > orCols[2] * 1.5 && orRowChecks;
            t('clip: merged table grid derives 4 unequal column widths from live cells (first-row colspan + rowspan rows), normalizes to table width, keeps per-row heights',
              orTblGridOk,
              JSON.stringify({ k: +orTblK.toFixed(3), box: +orTblBox.w.toFixed(1), cols: orCols.map((x) => +x.toFixed(1)), srcW: orTblSrcW.map((x) => +x.toFixed(1)), rows: orTblTrs.map((tr) => orStyleMap(tr.getAttribute('style'))['height']), rowChecks: orRowChecks }).slice(0, 420));
            const orT0 = orTblDoc.querySelector('tr:nth-child(1)');
            const orT0Cells = orT0 ? Array.from(orT0.querySelectorAll('td,th')) : [];
            const orMergedA = orT0Cells[0];
            const orMergedASt = orStyleMap(orMergedA && orMergedA.getAttribute('style'));
            const orT2 = orTblDoc.querySelector('tr:nth-child(3)');
            const orT2Cells = orT2 ? Array.from(orT2.querySelectorAll('td,th')) : [];
            const orT3Cells = orTblDoc.querySelector('tr:nth-child(4)') ? Array.from(orTblDoc.querySelector('tr:nth-child(4)').querySelectorAll('td,th')) : [];
            const orBorderOk = !!orMergedA && orMergedA.getAttribute('colspan') === '2' && orMergedA.getAttribute('rowspan') === '2'
              && orMergedASt['border-bottom'] === `${orNum(parseFloat(orFirstCs.borderBottomWidth) * orFirstCellK, 2)}px solid ${orFirstCs.borderBottomColor}`
              && orMergedASt['border-top'] === `${orNum(parseFloat(orFirstCs.borderTopWidth) * orFirstCellK, 2)}px solid ${orFirstCs.borderTopColor}`
              && orMergedASt['border-bottom'] !== orMergedASt['border-top']
              && orT2Cells.length === 4 && orT2Cells[3].getAttribute('rowspan') === '2' && orT3Cells.length === 3;
            t('clip: merged table payload preserves colspan/rowspan grid, per-cell computed borders (no uniform #c2c8d0), and short row after rowspan',
              orBorderOk,
              JSON.stringify({ colspan: orMergedA && orMergedA.getAttribute('colspan'), rowspan: orMergedA && orMergedA.getAttribute('rowspan'), bt: orMergedASt['border-top'], bb: orMergedASt['border-bottom'], ck: +orFirstCellK.toFixed(3), t2: orT2Cells.length, t3: orT3Cells.length }).slice(0, 360));
            // rich content inside merged cell
            const orMergedStrong = orMergedA && orMergedA.querySelector('strong');
            const orMergedEm = orMergedA && orMergedA.querySelector('em');
            const orMergedAEl = orMergedA && orMergedA.querySelector('a');
            const orMergedImg = orMergedA && orMergedA.querySelector('img');
            const orMergedStrongCs = orMergedStrong ? orStyleMap(orMergedStrong.getAttribute('style')) : {};
            const orMergedEmCs = orMergedEm ? orStyleMap(orMergedEm.getAttribute('style')) : {};
            const orRichCellOk = !!orMergedStrong && !!orMergedEm && !!orMergedAEl && !!orMergedImg
              && orMergedAEl.getAttribute('href') === 'https://example.com/x'
              && (orSrcStrongCs.fontWeight === orFirstCs.fontWeight || orMergedStrongCs['font-weight'] === orSrcStrongCs.fontWeight)
              && (getComputedStyle(orFirstCell.querySelector('em')).fontStyle === orFirstCs.fontStyle || orMergedEmCs['font-style'] === getComputedStyle(orFirstCell.querySelector('em')).fontStyle)
              && !orMergedA.querySelector('[class],[id]') && !Array.from(orMergedA.querySelectorAll('*')).some((e) => Array.from(e.attributes).some((a) => a.name.startsWith('data-')))
              && (!orMergedImg.getAttribute('style') || /width:[\d.]+px/.test(orMergedImg.getAttribute('style')));
            t('clip: merged table cell uses live rich serializer for strong/em/cite-class/a/img without class/id/data leaks',
              orRichCellOk,
              JSON.stringify({ strong: orMergedStrongCs, em: orMergedEmCs, link: orMergedAEl && orMergedAEl.getAttribute('href'), img: orMergedImg && orMergedImg.getAttribute('style') }).slice(0, 360));
            // paste merged table same deck, check screen geometry / merged cell / rich content / undo
            const orTblStr = copyPayloadStrings(orTblPay);
            const orSid = sidOf(orRichSlide);
            const orB0 = ((slideStoreBySid(orSid) || {}).blocks || []).length;
            const orAdded = await doPasteParts({ html: orTblStr.html, plain: orTblStr.plain, payload: orTblPay });
            await orSleep(160);
            const orBs = (slideStoreBySid(orSid) || {}).blocks || [];
            const orNewM = orBs[orBs.length - 1];
            const orNewEl = orNewM ? orRichSlide.querySelector(`.edit-block[data-bid="${orNewM.id}"]`) : null;
            const orNewRoot = orNewEl ? (orNewEl.querySelector(':scope > .eb-body')?.firstElementChild || orNewEl.querySelector(':scope > .eb-body')) : null;
            const orNewTbl = orNewRoot && orNewRoot.tagName === 'TABLE' ? orNewRoot : (orNewRoot ? orNewRoot.querySelector('table') : null);
            const orNewRect = orNewTbl ? orNewTbl.getBoundingClientRect() : { width: 0, height: 0 };
            const orNewMerged = orNewTbl ? orNewTbl.querySelector('tr:first-child td') : null;
            const orNewMergedRect = orNewMerged ? orNewMerged.getBoundingClientRect() : { width: 0, height: 0 };
            const orNewImg = orNewMerged ? orNewMerged.querySelector('img') : null;
            const orNewImgRect = orNewImg ? orNewImg.getBoundingClientRect() : { width: 0, height: 0 };
            const orNewRows = orNewTbl ? Array.from(orNewTbl.querySelectorAll('tr')) : [];
            const orPasteOk = orAdded === 1 && orBs.length === orB0 + 1 && !!orNewTbl && orNewTbl.querySelectorAll('col').length === 4
              && orNewMerged && orNewMerged.colSpan === 2 && orNewMerged.rowSpan === 2
              && orNewRows.length === 4 && orNewRows[3].children.length === 3
              && Math.abs(orNewRect.width / orTblSrcRect.width - 1) <= 0.07
              && Math.abs(orNewRect.height / orTblSrcRect.height - 1) <= 0.10
              && Math.abs(orNewMergedRect.width / orFirstCellRectSrc.width - 1) <= 0.08
              && Math.abs(orNewMergedRect.height / orFirstCellRectSrc.height - 1) <= 0.11
              && orNewImg && Math.abs(orNewImgRect.width / orSrcImgRect.width - 1) <= 0.12
              && Math.abs(orNewImgRect.height / orSrcImgRect.height - 1) <= 0.12;
            t('clip: merged table same-deck paste preserves table/merged-cell geometry, short row grid, inline image size (±10-12%)',
              orPasteOk,
              JSON.stringify({ src: { w: +orTblSrcRect.width.toFixed(1), h: +orTblSrcRect.height.toFixed(1), mw: +orFirstCellRectSrc.width.toFixed(1), mh: +orFirstCellRectSrc.height.toFixed(1), iw: +orSrcImgRect.width.toFixed(1), ih: +orSrcImgRect.height.toFixed(1) }, got: { w: +orNewRect.width.toFixed(1), h: +orNewRect.height.toFixed(1), mw: +orNewMergedRect.width.toFixed(1), mh: +orNewMergedRect.height.toFixed(1), iw: +orNewImgRect.width.toFixed(1), ih: +orNewImgRect.height.toFixed(1) }, rows: orNewRows.map((r) => r.children.length), added: orAdded }).slice(0, 420));
            undo(); await orSleep(120);
            const orUndoOk = ((slideStoreBySid(orSid) || {}).blocks || []).length === orB0;
            t('clip: merged table object paste single undo restores blocks', orUndoOk, `b0=${orB0}`);
            // col[span] expansion
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(orColSpanTbl);
            const orCsK = lcClipOverlayScale(orRichSlide, orColSpanTbl);
            const orCsPay = collectSelectionClipboardPayload();
            const orCsIt = orCsPay && orCsPay.items && orCsPay.items[0];
            const orCsDoc = new DOMParser().parseFromString((orCsIt && orCsIt.html) || '', 'text/html');
            const orCsCols = Array.from(orCsDoc.querySelectorAll('col')).map((c) => parseFloat(((/width\s*:\s*([\d.]+)px/.exec(c.getAttribute('style') || '') || [])[1]) || '0'));
            const orCsOk = orCsCols.length === 3
              && Math.abs(orCsCols[0] - 60 * orCsK) <= 0.15 && Math.abs(orCsCols[1] - 60 * orCsK) <= 0.15
              && Math.abs(orCsCols[2] - 120 * orCsK) <= 0.2 && Math.abs((orCsCols[0] + orCsCols[1] + orCsCols[2]) - 240 * orCsK) <= 0.4;
            t('clip: table colgroup col[span] expands to a full output colgroup with overlay-scaled widths',
              orCsOk, JSON.stringify({ k: +orCsK.toFixed(3), cols: orCsCols }).slice(0, 260));
            // legacy nativeTableToCleanHtml + Office export for the merged table remain legacy
            const orLegacy = nativeTableToCleanHtml(orTbl);
            const orLegacyDoc = new DOMParser().parseFromString(orLegacy, 'text/html');
            const orLegacyTds = Array.from(orLegacyDoc.querySelectorAll('td'));
            const orLegacyTd = orLegacyTds[0];
            const orLegacySt = orStyleMap(orLegacyTd && orLegacyTd.getAttribute('style'));
            const orLegacyAllDefault = orLegacyTds.length > 0 && orLegacyTds.every((td) => {
              const sm = orStyleMap(td.getAttribute('style'));
              return sm['border'] === '1px solid #c2c8d0' && sm['padding'] === '5px 9px' && sm['line-height'] === '1.3'
                && !sm['text-align'] && !/<td[^>]*style="[^"]*background-color:rgb\(238, 229, 242\)/.test(td.outerHTML);
            });
            const orLegacyOk = orLegacySt['border'] === '1px solid #c2c8d0' && orLegacySt['padding'] === '5px 9px'
              && orLegacySt['line-height'] === '1.3' && orLegacyAllDefault;
            const orOffice = buildOfficeSlideHtml(orRichSlide) || '';
            const orOfficeDoc = new DOMParser().parseFromString(orOffice, 'text/html');
            const orOfficeTd = orOfficeDoc.querySelector('td');
            const orOfficeSt = orStyleMap(orOfficeTd && orOfficeTd.getAttribute('style'));
            const orOfficeOk = !orOfficeDoc.querySelector('table') || (orOfficeSt['border'] === '1px solid #c2c8d0' && orOfficeSt['padding'] === '5px 9px' && orOfficeSt['line-height'] === '1.3');
            t('clip: legacy nativeTableToCleanHtml + Office export stay byte-compatible for merged/rich tables (default #c2c8d0/5px 9px/1.3)',
              orLegacyOk && orOfficeOk, JSON.stringify({ legacyTd: orLegacySt, officeTd: orOfficeSt, legacyOk: orLegacyOk, officeOk: orOfficeOk, tdCount: orLegacyTds.length }).slice(0, 320));
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (orTbl.parentNode) orTbl.remove();
            if (orColSpanTbl.parentNode) orColSpanTbl.remove();
          }
          try { showSlide(orPrevIdx); clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
        } catch (e) { t('clip: object rich/merged selftest block', false, String(e && e.stack || e)); }

        // --- selection/inline-edit chrome must not leak into clipboard computed styles ---
        try {
          const scSleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const scPrevIdx = editIdx;
          const scIdx = liveSlides().length > 1 ? 1 : 0;
          showSlide(scIdx); await scSleep(420);
          const scSlide = liveSlides()[scIdx];
          const scHost = scSlide.querySelector('.stage-canvas') || scSlide;
          const scStyleMap = (st) => {
            const o = {};
            String(st || '').split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); });
            return o;
          };
          const scNum = (v, dp) => String(Math.round(Number(v) * Math.pow(10, dp == null ? 2 : dp)) / Math.pow(10, dp == null ? 2 : dp));
          const scSid = sidOf(scSlide);
          const scPrevClipModel = clipboardModel;
          const scZero = document.createElement('div');
          scZero.dataset.eid = scSid + ':scclip90';
          scZero.style.cssText = 'position:absolute;left:30px;top:40px;width:320px;font-size:20px;line-height:1.3;color:rgb(20, 30, 40);';
          scZero.textContent = '无圆角选中文本';
          scHost.appendChild(scZero);
          await scSleep(60);
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(scZero);
            const scZeroCls = scZero.getAttribute('class');
            const scZeroSelBefore = scZero.classList.contains('lc-authored-sel');
            const scZeroChromeRadius = getComputedStyle(scZero).borderRadius;
            const scZeroK = lcClipOverlayScale(scSlide, scZero);
            const scZeroPay = collectSelectionClipboardPayload();
            const scZeroIt = scZeroPay && scZeroPay.items && scZeroPay.items[0];
            const scZeroHtml = String((scZeroIt && scZeroIt.html) || '');
            const scZeroDoc = new DOMParser().parseFromString(scZeroHtml, 'text/html');
            const scZeroRoot = scZeroDoc.body.firstElementChild;
            const scZeroSt = scStyleMap(scZeroRoot && scZeroRoot.getAttribute('style'));
            const scZeroSelAfter = scZero.getAttribute('class') === scZeroCls && scZero.classList.contains('lc-authored-sel') && selectedAuthoredEl === scZero;
            const scZeroLeakOk = scZeroSelBefore && scZeroChromeRadius === '3px'
              && !scZeroSt['border-radius'] && !scZeroSt['box-shadow']
              && !/border-radius\s*:\s*3px/.test(scZeroHtml)
              && !/lc-authored-sel|lc-inline-editing/.test(scZeroHtml);
            t('clip: selected authored text (radius=0) strips studio selection chrome radius from payload and restores selection classes',
              scZeroLeakOk && scZeroSelAfter,
              JSON.stringify({ preselected: scZeroSelBefore, chromeRadius: scZeroChromeRadius, k: +scZeroK.toFixed(3), rootStyle: scZeroSt, selAfter: scZeroSelAfter }).slice(0, 420));
            // same-deck paste: pasted root must remain square; single undo removes it
            const scZeroStr = copyPayloadStrings(scZeroPay);
            const scB0 = ((slideStoreBySid(scSid) || {}).blocks || []).length;
            const scAdded = await doPasteParts({ html: scZeroStr.html, plain: scZeroStr.plain, payload: scZeroPay });
            await scSleep(140);
            const scBs = (slideStoreBySid(scSid) || {}).blocks || [];
            const scM = scBs[scBs.length - 1];
            const scEl = scM ? scSlide.querySelector(`.edit-block[data-bid="${scM.id}"]`) : null;
            const scPRoot = scEl ? (scEl.querySelector(':scope > .eb-body')?.firstElementChild || scEl.querySelector(':scope > .eb-body')) : null;
            const scPRootCs = scPRoot ? getComputedStyle(scPRoot) : null;
            const scPasteOk = !!scPRoot && scAdded === 1 && scPRootCs.borderRadius === '0px' && !/border-radius/.test(scPRoot.getAttribute('style') || '');
            t('clip: pasted selection-chrome-stripped text stays square (0px, no 3px chrome radius)',
              scPasteOk, JSON.stringify({ added: scAdded, radius: scPRootCs && scPRootCs.borderRadius, style: scPRoot && scPRoot.getAttribute('style') }).slice(0, 340));
            undo(); await scSleep(120);
            const scUndoOk = ((slideStoreBySid(scSid) || {}).blocks || []).length === scB0;
            t('clip: selection-chrome-stripped text paste single undo restores block count', scUndoOk, `b0=${scB0}`);
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (scZero.parentNode) scZero.remove();
          }
          // authored text that really declares border-radius:4px must keep it scaled by k
          const scRound = document.createElement('div');
          scRound.dataset.eid = scSid + ':scclip91';
          scRound.style.cssText = 'position:absolute;left:30px;top:120px;width:320px;font-size:20px;line-height:1.3;color:rgb(20, 30, 40);border-radius:4px;padding:4px 8px;background:rgb(245, 240, 250);';
          scRound.textContent = '自身四像素圆角文本';
          scHost.appendChild(scRound);
          await scSleep(60);
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(scRound);
            const scRoundCls = scRound.getAttribute('class');
            const scRoundK = lcClipOverlayScale(scSlide, scRound);
            const scRoundPay = collectSelectionClipboardPayload();
            const scRoundIt = scRoundPay && scRoundPay.items && scRoundPay.items[0];
            const scRoundDoc = new DOMParser().parseFromString((scRoundIt && scRoundIt.html) || '', 'text/html');
            const scRoundRoot = scRoundDoc.body.firstElementChild;
            const scRoundSt = scStyleMap(scRoundRoot && scRoundRoot.getAttribute('style'));
            const scWantRad = scNum(4 * scRoundK, 2) + 'px';
            const scRoundSelOk = scRound.getAttribute('class') === scRoundCls && scRound.classList.contains('lc-authored-sel') && selectedAuthoredEl === scRound;
            t('clip: authored text with inline border-radius:4px keeps scaled radius (not chrome 3px) and restores selection',
              scRoundSt['border-radius'] === scWantRad && scRoundSelOk,
              JSON.stringify({ k: +scRoundK.toFixed(3), got: scRoundSt['border-radius'], want: scWantRad, selOk: scRoundSelOk }).slice(0, 300));
            // paste and verify the pasted root carries the scaled radius; single undo
            const scRoundStr = copyPayloadStrings(scRoundPay);
            const scRB0 = ((slideStoreBySid(scSid) || {}).blocks || []).length;
            const scRAdded = await doPasteParts({ html: scRoundStr.html, plain: scRoundStr.plain, payload: scRoundPay });
            await scSleep(140);
            const scRBs = (slideStoreBySid(scSid) || {}).blocks || [];
            const scRM = scRBs[scRBs.length - 1];
            const scREl = scRM ? scSlide.querySelector(`.edit-block[data-bid="${scRM.id}"]`) : null;
            const scRRoot = scREl ? (scREl.querySelector(':scope > .eb-body')?.firstElementChild || scREl.querySelector(':scope > .eb-body')) : null;
            const scRPastedRad = scRRoot ? scStyleMap(scRRoot.getAttribute('style'))['border-radius'] : '';
            t('clip: pasted inline-radius text preserves scaled border-radius through same-deck paste',
              scRAdded === 1 && scRPastedRad === scWantRad,
              JSON.stringify({ added: scRAdded, got: scRPastedRad, want: scWantRad }).slice(0, 240));
            undo(); await scSleep(120);
            t('clip: inline-radius text paste single undo restores block count',
              ((slideStoreBySid(scSid) || {}).blocks || []).length === scRB0, `b0=${scRB0}`);
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (scRound.parentNode) scRound.remove();
          }
          clipboardModel = scPrevClipModel;
          try { showSlide(scPrevIdx); clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
          await scSleep(160);
        } catch (e) { t('clip: selection chrome strip selftest block', false, String(e && e.stack || e)); }

        // --- clipboard-only pseudo content + text/box shadow/filter/transform fidelity ---
        try {
          const exSleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const exPrevIdx = editIdx;
          const exIdx = liveSlides().length > 1 ? 1 : 0;
          showSlide(exIdx); await exSleep(420);
          const exSlide = liveSlides()[exIdx];
          const exHost = exSlide.querySelector('.stage-canvas') || exSlide;
          const exStyleMap = (st) => {
            const o = {};
            String(st || '').split(';').forEach((d) => { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); });
            return o;
          };
          const exNum = (v, dp) => { const n = Number(v); if (!isFinite(n)) return '0'; const p = Math.pow(10, dp == null ? 2 : dp); return String(Math.round(n * p) / p); };
          const exScalePx = (v, k) => String(v || '').replace(/(^|[^0-9A-Za-z_.])([+-]?(?:\d+\.?\d*|\.\d+))px\b/g, (m, pre, n) => `${pre}${exNum(parseFloat(n) * k, 2)}px`);
          const exNear = (a, b, tol) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
          const exSid = sidOf(exSlide);
          const exStyleEl = document.createElement('style');
          exStyleEl.textContent = '.slide .orp-quote::before{content:"\\201C";color:rgb(160, 40, 20);font-size:1.2em;margin-right:.1em;}'
            + '.slide .orp-quote::after{content:"\\201D";position:absolute;left:0;}'
            + '.slide .orp-abs::before{content:"!!";position:absolute;left:0;top:0;}'
            + '.slide .orp-danger::before{content:"<b>&";}';
          document.head.appendChild(exStyleEl);
          const exRoot = document.createElement('div');
          exRoot.dataset.eid = exSid + ':exclip90';
          exRoot.style.cssText = 'position:absolute;left:24px;top:24px;width:560px;font-size:20px;line-height:1.4;color:rgb(20, 30, 40);'
            + 'text-shadow:1px 2px 3px rgb(200, 10, 20);box-shadow:2px 4px 6px 1px rgba(0, 0, 0, 0.3);'
            + 'filter:blur(2px) drop-shadow(1px 2px 3px rgb(0, 0, 0));transform:translate(10px, 20px);transform-origin:4px 6px;';
          exRoot.innerHTML = '<span class="cite-evid">证据引文</span> <span class="orp-quote">引语</span> <span class="orp-abs">绝对装饰</span> '
            + '<span class="orp-danger">危险</span> <span class="q">问题</span> '
            + '<span class="orp-fx" style="display:inline-block;text-shadow:1px 1px 2px rgb(10, 20, 30);transform:rotate(12deg) translate(3px, 4px);transform-origin:2px 2px;">子效果</span> '
            + '<span class="orp-badfilter" style="filter:url(#bad) drop-shadow(1px 2px 3px rgb(0, 0, 0));">坏滤镜文字</span>';
          exHost.appendChild(exRoot);
          await exSleep(80);
          const exPrevClipModel = clipboardModel;
          try {
            clearSelection(true); clearAuthoredSelection(true);
            selectAuthored(exRoot);
            const exK = lcClipOverlayScale(exSlide, exRoot);
            const exPay = collectSelectionClipboardPayload();
            const exIt = exPay && exPay.items && exPay.items[0];
            const exHtml = String((exIt && exIt.html) || '');
            const exDoc = new DOMParser().parseFromString(exHtml, 'text/html');
            const exPayRoot = exDoc.body.firstElementChild;
            const exRootSt = exStyleMap(exPayRoot && exPayRoot.getAttribute('style'));
            const exFindSpan = (pred) => Array.from(exPayRoot ? exPayRoot.querySelectorAll('span') : []).find(pred) || null;
            const exCiteLive = exRoot.querySelector('.cite-evid'), exCiteAcs = getComputedStyle(exCiteLive, '::after');
            const exCitePseudo = exFindSpan((e) => e.textContent === '¶');
            const exCitePseudoSt = exStyleMap(exCitePseudo && exCitePseudo.getAttribute('style'));
            const exCiteMarginPx = String(exCitePseudoSt['margin'] || '').split(/\s+/).map((x) => parseFloat(x) || 0);
            const exCiteOk = String(exCiteAcs.content).includes('¶') && exCiteAcs.position === 'static' && !!exCitePseudo
              && exCitePseudoSt['font-size'] === exNum(parseFloat(exCiteAcs.fontSize) * exK, 2) + 'px'
              && exNear(parseFloat(exCitePseudoSt['opacity'] || '1'), parseFloat(exCiteAcs.opacity), 0.002)
              && exCiteMarginPx.length === 4 && exNear(exCiteMarginPx[3], (parseFloat(exCiteAcs.marginLeft) || 0) * exK, 0.02);
            const exQuoteLive = exRoot.querySelector('.orp-quote'), exQuoteBcs = getComputedStyle(exQuoteLive, '::before');
            const exQuotePseudo = exFindSpan((e) => e.textContent === '“');
            const exQuoteSt = exStyleMap(exQuotePseudo && exQuotePseudo.getAttribute('style'));
            const exQuoteMarginPx = String(exQuoteSt['margin'] || '').split(/\s+/).map((x) => parseFloat(x) || 0);
            const exQuoteOk = String(exQuoteBcs.content).includes('“') && exQuoteBcs.position === 'static' && !!exQuotePseudo
              && exQuoteSt['color'] === exQuoteBcs.color
              && exQuoteSt['font-size'] === exNum(parseFloat(exQuoteBcs.fontSize) * exK, 2) + 'px'
              && exQuoteMarginPx.length === 4 && exNear(exQuoteMarginPx[1], (parseFloat(exQuoteBcs.marginRight) || 0) * exK, 0.02);
            const exDangerPseudo = exFindSpan((e) => e.textContent === '<b>&');
            const exDangerOk = !!exDangerPseudo && exHtml.includes('&lt;b&gt;&amp;') && !exDoc.querySelector('b');
            t('clip: static/relative string pseudo-elements synthesize scaled text (cite-evid ¶ + inline quote + escaped content)',
              exCiteOk && exQuoteOk && exDangerOk,
              JSON.stringify({ k: +exK.toFixed(3), citeContent: exCiteAcs.content, citeStyle: exCitePseudoSt, quoteStyle: exQuoteSt, danger: !!exDangerPseudo }).slice(0, 520));
            // absolute/fixed pseudo decorations must be skipped (h2 underline / .q❓ / .orp-abs !! / .orp-quote::after ”)
            const exAbsLive = exRoot.querySelector('.orp-abs'), exAbsBcs = getComputedStyle(exAbsLive, '::before');
            const exQLive = exRoot.querySelector('.q'), exQBcs = getComputedStyle(exQLive, '::before');
            const exAbsOk = String(exAbsBcs.position) === 'absolute' && !exHtml.includes('!!')
              && String(exQBcs.position) === 'absolute' && !exHtml.includes('❓') && exHtml.includes('问题')
              && !exHtml.includes('”');
            t('clip: absolute/fixed pseudo decorations are skipped (no forced re-layout or stray punctuation)',
              exAbsOk, JSON.stringify({ absPos: exAbsBcs.position, qPos: exQBcs.position, hasBang: exHtml.includes('!!'), hasQ: exHtml.includes('❓'), hasCloseQuote: exHtml.includes('”') }).slice(0, 260));
            // root effects: shadows/filter/transform/origin serialized; lengths × k, colors/rotation/scale untouched
            const exRootCs = getComputedStyle(exRoot);
            const exTsWant = exScalePx(exRootCs.textShadow, exK), exBsWant = exScalePx(exRootCs.boxShadow, exK), exFlWant = exScalePx(exRootCs.filter, exK);
            const exToWant = exScalePx(exRootCs.transformOrigin, exK);
            const exSrcM = /^matrix\(([^)]*)\)$/.exec(String(exRootCs.transform || ''));
            const exGotM = /^matrix\(([^)]*)\)$/.exec(String(exRootSt['transform'] || ''));
            const exSrcVals = exSrcM ? exSrcM[1].split(',').map((x) => parseFloat(x)) : [];
            const exGotVals = exGotM ? exGotM[1].split(',').map((x) => parseFloat(x)) : [];
            const exTrOk = !!exGotM && exSrcVals.length === 6 && exGotVals.length === 6
              && exSrcVals.slice(0, 4).every((v, i) => exNear(v, exGotVals[i], 0.0005))
              && exNear(exSrcVals[4] * exK, exGotVals[4], 0.03) && exNear(exSrcVals[5] * exK, exGotVals[5], 0.03);
            const exRootFxOk = exRootSt['text-shadow'] === exTsWant && exRootSt['text-shadow'].includes('rgb(200, 10, 20)')
              && exRootSt['box-shadow'] === exBsWant && exRootSt['box-shadow'].includes('rgba(0, 0, 0, 0.3)')
              && exRootSt['filter'] === exFlWant && exRootSt['filter'].includes(exNum(2 * exK, 2) + 'px')
              && exRootSt['transform-origin'] === exToWant && exTrOk;
            t('clip: text-shadow/box-shadow/filter/transform/transform-origin serialize with px lengths scaled by k and colors/angles/scale unchanged',
              exRootFxOk, JSON.stringify({ k: +exK.toFixed(3), ts: exRootSt['text-shadow'], bs: exRootSt['box-shadow'], fl: exRootSt['filter'], tr: exRootSt['transform'], to: exRootSt['transform-origin'], trOk: exTrOk }).slice(0, 560));
            // child effects + unsafe url() filter dropped
            const exChildLive = exRoot.querySelector('.orp-fx'), exChildCs = getComputedStyle(exChildLive);
            const exChildSpan = exFindSpan((e) => e.textContent === '子效果');
            const exChildSt = exStyleMap(exChildSpan && exChildSpan.getAttribute('style'));
            const exChildSrcM = /^matrix\(([^)]*)\)$/.exec(String(exChildCs.transform || ''));
            const exChildM = /^matrix\(([^)]*)\)$/.exec(String(exChildSt['transform'] || ''));
            const exChildSrcVals = exChildSrcM ? exChildSrcM[1].split(',').map((x) => parseFloat(x)) : [];
            const exChildVals = exChildM ? exChildM[1].split(',').map((x) => parseFloat(x)) : [];
            const exChildOk = !!exChildSpan && exChildSt['text-shadow'] === exScalePx(exChildCs.textShadow, exK)
              && exChildSt['transform-origin'] === exScalePx(exChildCs.transformOrigin, exK)
              && exChildM && exChildSrcVals.length === 6 && exChildVals.length === 6
              && exChildSrcVals.slice(0, 4).every((v, i) => exNear(v, exChildVals[i], 0.0005))
              && exNear(exChildSrcVals[4] * exK, exChildVals[4], 0.03) && exNear(exChildSrcVals[5] * exK, exChildVals[5], 0.03)
              && Math.abs(exChildSrcVals[0] - 1) > 0.01; // rotated child: non-translation matrix entries preserved
            const exBadFilterLive = exRoot.querySelector('.orp-badfilter');
            const exBadFilterSpan = exFindSpan((e) => e.textContent === '坏滤镜文字');
            const exBadSt = exStyleMap(exBadFilterSpan && exBadFilterSpan.getAttribute('style'));
            const exBadFilterOk = !!exBadFilterSpan && !exBadSt['filter'] && !/url\s*\(/i.test(exHtml) && !/url\s*\(/i.test(String((exIt && exIt.style) || ''));
            t('clip: child effects scale too and filters containing url() are dropped entirely',
              exChildOk && exBadFilterOk,
              JSON.stringify({ childTs: exChildSt['text-shadow'], childTr: exChildSt['transform'], childTo: exChildSt['transform-origin'], badStyle: exBadSt, hasUrl: /url\s*\(/i.test(exHtml) }).slice(0, 420));
            // same-deck paste + single undo
            const exStr = copyPayloadStrings(exPay);
            const exB0 = ((slideStoreBySid(exSid) || {}).blocks || []).length;
            const exAdded = await doPasteParts({ html: exStr.html, plain: exStr.plain, payload: exPay });
            await exSleep(180);
            const exBs = (slideStoreBySid(exSid) || {}).blocks || [];
            const exM = exBs[exBs.length - 1];
            const exEl = exM ? exSlide.querySelector(`.edit-block[data-bid="${exM.id}"]`) : null;
            const exPRoot = exEl ? (exEl.querySelector(':scope > .eb-body')?.firstElementChild || exEl.querySelector(':scope > .eb-body')) : null;
            const exPRootSt = exStyleMap(exPRoot && exPRoot.getAttribute('style'));
            const exPText = exPRoot ? exPRoot.textContent : '';
            const exPImgHtml = exPRoot ? exPRoot.innerHTML : '';
            const exPasteOk = !!exPRoot && exAdded === 1 && exPText.includes('¶') && exPText.includes('“') && exPText.includes('问题')
              && !exPText.includes('❓') && !exPText.includes('!!') && !exPText.includes('”')
              && exPRootSt['text-shadow'] && exPRootSt['box-shadow'] && exPRootSt['filter'] && exPRootSt['transform'] && !/url\s*\(/i.test(exPImgHtml);
            t('clip: same-deck paste preserves synthesized pseudo text + effects and single undo removes the pasted block',
              exPasteOk, JSON.stringify({ added: exAdded, hasPilcrow: exPText.includes('¶'), hasQuote: exPText.includes('“'), hasQ: exPText.includes('❓'), styleKeys: Object.keys(exPRootSt) }).slice(0, 340));
            undo(); await exSleep(120);
            t('clip: pseudo/effects paste single undo restores block count',
              ((slideStoreBySid(exSid) || {}).blocks || []).length === exB0, `b0=${exB0}`);
            // legacy export path unchanged: default table td styles, no pseudo/new effect props
            const exLegacyTbl = document.createElement('table');
            exLegacyTbl.innerHTML = '<tbody><tr><td style="padding:4px 8px"><span class="cite-evid">旧引文</span><span style="text-shadow:1px 2px 3px rgb(1, 2, 3);box-shadow:1px 2px 3px rgb(0, 0, 0);filter:blur(2px);transform:translate(10px, 20px);">旧效果</span></td></tr></tbody>';
            const exLegacyHtml = nativeTableToCleanHtml(exLegacyTbl);
            const exLegacyDoc = new DOMParser().parseFromString(exLegacyHtml, 'text/html');
            const exLegacySt = exStyleMap(exLegacyDoc.querySelector('td') && exLegacyDoc.querySelector('td').getAttribute('style'));
            const exLegacyClean = cleanInlineCssHtml(exLegacyTbl.querySelector('td').innerHTML, true, false, 1.25);
            const exLegacyOk = exLegacySt['border'] === '1px solid #c2c8d0' && exLegacySt['padding'] === '5px 9px' && exLegacySt['line-height'] === '1.3'
              && !/¶|text-shadow|box-shadow|filter\s*:|transform\s*:/.test(exLegacyHtml)
              && !/text-shadow|box-shadow|filter\s*:|transform\s*:/.test(exLegacyClean);
            t('clip: legacy nativeTableToCleanHtml / cleanInlineCssHtml keep old output (no pseudo content or shadow/filter/transform)',
              exLegacyOk, JSON.stringify({ legacySt: exLegacySt, legacyClean: exLegacyClean.slice(0, 180), legacy: exLegacyHtml.slice(0, 240) }).slice(0, 440));
            clipboardModel = exPrevClipModel;
          } finally {
            try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
            if (exRoot.parentNode) exRoot.remove();
            if (exStyleEl.parentNode) exStyleEl.remove();
          }
          try { showSlide(exPrevIdx); clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
          await exSleep(160);
        } catch (e) { t('clip: pseudo/effects selftest block', false, String(e && e.stack || e)); }

        // --- chooser keyboard / anti-stacking (DOM level, normal + PPTX paths) ---
        {
          const key = (el, k) => {
            const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
            (el || document.body).dispatchEvent(ev);
            return ev;
          };
          const npC0 = liveSlides().length;
          const fakeHtml = '<div style="position:relative;width:960pt;height:540pt"><div style="position:absolute;left:40pt;top:40pt;width:500pt;height:60pt;font-size:28pt">T1</div><div style="position:absolute;left:40pt;top:140pt;width:500pt;height:40pt;font-size:18pt">B2</div></div>';
          const boxN = openPasteChooser({ kind: 'ext-slide', ext: { reason: 'selftest' } }, { html: fakeHtml, plain: 'T1 B2' });
          t('clip: chooser opens with focus on the dialog box (not on a button)',
            document.activeElement === boxN && boxN.tagName === 'DIV', `active=${document.activeElement && document.activeElement.tagName}`);
          const cancelN = [...boxN.querySelectorAll('.lcp-actions button')].pop();
          cancelN.focus();
          const evBtnEnter = key(cancelN, 'Enter');
          t('clip: Enter on a focused chooser button is left to the native click (no paste, no hijack)',
            !evBtnEnter.defaultPrevented && document.getElementById('lc-paste-chooser') === boxN && liveSlides().length === npC0,
            `prevented=${evBtnEnter.defaultPrevented}`);
          key(document.body, 'Escape');
          t('clip: Esc closes the chooser even from a focused button',
            !document.getElementById('lc-paste-chooser') && !pendingPasteChooser);
          const boxN2 = openPasteChooser({ kind: 'ext-slide', ext: { reason: 'selftest' } }, { html: fakeHtml, plain: 'T1 B2' });
          const evPaste2 = new Event('paste', { bubbles: true, cancelable: true });
          document.body.dispatchEvent(evPaste2);
          t('clip: a second paste while a chooser is open does not stack/replace it (flash + preventDefault)',
            document.getElementById('lc-paste-chooser') === boxN2 && evPaste2.defaultPrevented && !!boxN2.dataset.lcpBusyAt && boxN2.classList.contains('lcp-flash') && liveSlides().length === npC0,
            `same=${document.getElementById('lc-paste-chooser') === boxN2} prevented=${evPaste2.defaultPrevented}`);
          closePasteChooser(false);

          const fP2 = new File([pptxFixture], '夹具.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
          const boxP = openPasteChooser({ kind: 'pptx-file', file: fP2 }, { pptxFile: fP2 });
          const evPEnter = key(document.body, 'Enter');
          const evP2Key = key(document.body, '2');
          t('clip: PPTX chooser swallows Enter/digits while parsing',
            evPEnter.defaultPrevented && evP2Key.defaultPrevented && document.getElementById('lc-paste-chooser') === boxP && liveSlides().length === npC0 && boxP.dataset.pptxState !== 'ready',
            `enterPrev=${evPEnter.defaultPrevented} state=${boxP.dataset.pptxState || 'parsing'}`);
          const evPasteP = new Event('paste', { bubbles: true, cancelable: true });
          document.body.dispatchEvent(evPasteP);
          t('clip: a paste event during PPTX parsing is ignored (same dialog, not reset)',
            evPasteP.defaultPrevented && document.getElementById('lc-paste-chooser') === boxP && boxP.dataset.pptxState !== 'ready' && !!pendingPasteChooser && pendingPasteChooser.parsing === true,
            `same=${document.getElementById('lc-paste-chooser') === boxP}`);
          for (let i = 0; i < 40 && boxP.dataset.pptxState !== 'ready'; i++) await new Promise((r) => setTimeout(r, 25));
          const selP = boxP.querySelector('.lcp-select');
          selP.value = '1'; selP.dispatchEvent(new Event('change'));
          selP.focus();
          const evSelEnter = key(selP, 'Enter');
          t('clip: Enter inside the PPTX page <select> is not hijacked (no paste)',
            !evSelEnter.defaultPrevented && document.getElementById('lc-paste-chooser') === boxP && liveSlides().length === npC0 && selP.value === '1' && boxP.dataset.pptxState === 'ready',
            `prevented=${evSelEnter.defaultPrevented} pages=${liveSlides().length}`);
          const evPasteReady = new Event('paste', { bubbles: true, cancelable: true });
          document.body.dispatchEvent(evPasteReady);
          t('clip: paste while PPTX chooser is ready keeps the same node and selected page',
            evPasteReady.defaultPrevented && document.getElementById('lc-paste-chooser') === boxP && boxP.dataset.pptxState === 'ready' && selP.value === '1' && boxP.querySelectorAll('.lcp-select').length === 1,
            `sel=${selP.value} state=${boxP.dataset.pptxState}`);
          const npBeforeDigit = liveSlides().length;
          boxP.focus();
          key(boxP, '2');
          for (let i = 0; i < 40 && liveSlides().length < npBeforeDigit + 2; i++) await new Promise((r) => setTimeout(r, 25));
          t('clip: digit 2 in the PPTX chooser triggers the 2nd action (insert all pages)',
            liveSlides().length === npBeforeDigit + 2 && !document.getElementById('lc-paste-chooser'), `pages=${npBeforeDigit}→${liveSlides().length}`);
          undo();
          t('clip: selftest undoes the keyboard-inserted PPTX batch', liveSlides().length === npBeforeDigit, `pages=${liveSlides().length}`);
          showSlide(0);
        }
      }

      // --- static decor (.thu-pagenum): never object-selectable / editable / copyable ---
      {
        showSlide(0);
        const s0 = liveSlides()[0];
        let pn = s0.querySelector('.thu-pagenum');
        const pnTempId = sidOf(s0) + ':99001';
        if (!pn) {
          pn = document.createElement('div'); pn.className = 'thu-pagenum'; pn.textContent = '2';
          pn.style.cssText = 'position:absolute;left:20px;top:20px;width:48px;height:24px;font-size:14px;';
          pn.dataset.eid = pnTempId;
          s0.appendChild(pn);
        }
        const pnOrigText = pn.textContent;
        try {
          clearSelection(true); clearAuthoredSelection(true);
          const pOther = Array.from(s0.querySelectorAll('[data-eid]')).find((el) => el !== pn && !isStaticDecorEl(el) && el.tagName !== 'IMG' && el.tagName !== 'TABLE' && !el.closest('.edit-overlay, aside.notes, table'));
          if (pOther) selectAuthored(pOther);
          const beforeSel = selectedAuthoredEl;
          const rSel = selectAuthored(pn);
          t('clip: .thu-pagenum is not object-selectable (selectAuthored → false, keeps prior selection)',
            rSel === false && !pn.classList.contains('lc-authored-sel') && (!pOther || selectedAuthoredEl === beforeSel),
            `ret=${rSel} priorKept=${!pOther || selectedAuthoredEl === beforeSel}`);
          const rEdit = beginTextEdit(pn, 0, 0);
          t('clip: .thu-pagenum cannot enter inline text editing',
            rEdit === false && !pn.hasAttribute('contenteditable') && !pn.classList.contains('editable-text'), `ret=${rEdit}`);
          clearSelection(true); clearAuthoredSelection(true); updateStageHint();
          const sels = selectableObjectsOnActiveSlide();
          const mq = marqueeCandidates(s0).map((c) => c.el);
          t('clip: .thu-pagenum is excluded from selectable/marquee candidates',
            sels.indexOf(pn) < 0 && mq.indexOf(pn) < 0, `selectable=${sels.length} marquee=${mq.length}`);
          pn.textContent = 'LCSTATIC7';
          selectAllObjects();
          const selAllHasPn = allSelectedAuthored().indexOf(pn) >= 0;
          const pcAll = collectSelectionClipboardPayload();
          const pnInPayload = !!(pcAll && (pcAll.items || []).some((it) => (it.plain || '').indexOf('LCSTATIC7') >= 0 || (it.html || '').indexOf('LCSTATIC7') >= 0));
          t('clip: select-all + object copy payload skip .thu-pagenum', !selAllHasPn && !pnInPayload, `selHas=${selAllHasPn} payloadHas=${pnInPayload}`);
          clearSelection(true); clearAuthoredSelection(true);
          selectedAuthoredEl = pn; pn.classList.add('lc-authored-sel');
          const pcForce = collectSelectionClipboardPayload();
          t('clip: collectSelectionClipboardPayload defensively drops .thu-pagenum',
            !pcForce || !(pcForce.items || []).length, `items=${pcForce ? (pcForce.items || []).length : 0}`);
        } finally {
          try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
          pn.textContent = pnOrigText;
          pn.classList.remove('lc-authored-sel');
          if (pn.dataset.eid === pnTempId) pn.remove();
          updateStageHint();
        }
      }

      // --- RTF fallback parser + paste path + eligiblePromote static decor filter ---
      {
        const rtfSample = '{\\rtf1\\ansi\\ansicpg936\\deff0{\\fonttbl{\\f0\\fnil\\fcharset134 SimSun;}}{\\colortbl;\\red255\\green0\\blue0;\\red0\\green0\\blue255;}{\\stylesheet{\\s0 Normal;}}{\\*\\generator TestGen;}{\\pict\\pngblip 89504e47}\\pard\\qc\\b\\fs32\\cf1 \\u20013?\\u25991?\\b0\\par \\pard\\i \\\'d6\\\'d0\\\'ce\\\'c4\\i0 \\cf2 \\ul \\strike Blue\\ulnone \\par {\\plain plain tail}}';
        const r1 = parseRtfToHtml(rtfSample);
        t('clip: parseRtfToHtml decodes \\uN (signed 16-bit) + \\\'hh GBK into 3 paragraphs',
          r1.paraCount === 3 && r1.plain === '中文\n中文Blue\nplain tail',
          JSON.stringify({ n: r1.paraCount, plain: r1.plain }));
        t('clip: RTF bold/italic/underline/strike/fs/color/alignment map to safe inline HTML',
          /<p style="[^"]*text-align:center;?[^"]*">/.test(r1.html) && /<strong>中文<\/strong>/.test(r1.html) && /font-size:16pt/.test(r1.html) && /color:#ff0000/.test(r1.html)
            && /<em>中文<\/em>/.test(r1.html) && /color:#0000ff/.test(r1.html) && /<u><s>Blue<\/s><\/u>/.test(r1.html.replace(/<span[^>]*>|<\/span>/g, '')) || /<u>.*<s>Blue<\/s>.*<\/u>/.test(r1.html),
          r1.html.slice(0, 220));
        t('clip: RTF skips fonttbl/stylesheet/pict/{\\*} destination groups',
          !/SimSun|Normal|TestGen|89504e47|pngblip/.test(r1.plain + r1.html));
        t('clip: RTF \\plain resets bold/size/color for the tail',
          /plain tail<\/p>$/.test(r1.html) && !/<strong>plain tail/.test(r1.html));
        const r0 = [parseRtfToHtml(''), parseRtfToHtml('not rtf at all'), parseRtfToHtml(null)];
        t('clip: empty/invalid RTF returns empty safely without throwing',
          r0.every((x) => x && x.html === '' && x.plain === '' && x.paraCount === 0),
          r0.map((x) => x.paraCount).join(','));
        const rLine = parseRtfToHtml('{\\rtf1\\ansi\\uc1 A\\line B\\tab C\\cell D\\row E}');
        t('clip: RTF \\line/\\tab/\\cell/\\row degrade to newline/tab text',
          rLine.plain === 'A\nB\tC\tD\nE' && /<br>/.test(rLine.html) && /&nbsp;&nbsp;&nbsp;&nbsp;/.test(rLine.html),
          JSON.stringify(rLine.plain));
        const rUc = parseRtfToHtml('{\\rtf1\\ansi\\uc2\\u25991??}');
        t('clip: RTF \\uc2 swallows two fallback characters after \\uN', rUc.plain === '文', JSON.stringify(rUc.plain));
        t('clip: classify prefers rtf over plain-text but html still wins',
          classifyClipboardParts({ rtf: rtfSample, plain: 'PLAIN_FALLBACK' }).kind === 'rtf'
            && classifyClipboardParts({ rtf: 'junk', plain: 'hello' }).kind === 'plain-text'
            && classifyClipboardParts({ rtf: rtfSample, html: '<p>H</p>' }).kind === 'html');
        showSlide(0);
        const sR = liveSlides()[0];
        const sidR = sidOf(sR);
        const bR0 = (slideStoreBySid(sidR).blocks || []).length;
        const nPasteR = await doPasteParts({ rtf: rtfSample, plain: 'PLAIN_FALLBACK' });
        const blkR = (slideStoreBySid(sidR).blocks || []);
        const lastR = blkR[blkR.length - 1] || {};
        t('clip: RTF paste adds one editable block, RTF wins over plain, bold/color kept (not fed to ext-slide)',
          nPasteR === 1 && blkR.length === bR0 + 1 && lastR.type === 'html' && /中文/.test(lastR.content || '') && /<strong>|font-size:16pt/.test(lastR.content || '')
            && !/PLAIN_FALLBACK|SimSun/.test(lastR.content || '') && lastClipPaste && lastClipPaste.kind === 'rtf',
          `n=${nPasteR} kind=${lastClipPaste && lastClipPaste.kind} len=${(lastR.content || '').length}`);
        undo();
        t('clip: one undo removes the RTF-pasted block', (slideStoreBySid(sidR).blocks || []).length === bR0, String((slideStoreBySid(sidR).blocks || []).length));
        const nHtmlWins = await doPasteParts({ html: '<p>HTML_WINS_PROBE</p>', rtf: rtfSample, plain: 'PLAIN_FALLBACK' });
        const blkH = (slideStoreBySid(sidR).blocks || []);
        const lastH = blkH[blkH.length - 1] || {};
        t('clip: HTML still wins over RTF when both are present', nHtmlWins === 1 && /HTML_WINS_PROBE/.test(lastH.content || '') && !/中文/.test(lastH.content || '') && lastClipPaste && lastClipPaste.kind === 'html');
        undo();
        // pure text/rtf (no html, no plain) via a real document paste event must be intercepted & pasted
        try {
          const bEv0 = (slideStoreBySid(sidR).blocks || []).length;
          const dtEv = new DataTransfer();
          dtEv.setData('text/rtf', rtfSample);
          const evR = new ClipboardEvent('paste', { clipboardData: dtEv, bubbles: true, cancelable: true });
          if (!evR.clipboardData || !evR.clipboardData.getData('text/rtf')) { try { Object.defineProperty(evR, 'clipboardData', { value: dtEv }); } catch (_) {} }
          document.body.dispatchEvent(evR);
          await new Promise((r) => setTimeout(r, 250));
          const blkEv = (slideStoreBySid(sidR).blocks || []);
          const lastEv = blkEv[blkEv.length - 1] || {};
          t('clip: pure text/rtf paste event is preventDefault-ed and pastes one RTF block',
            evR.defaultPrevented === true && blkEv.length === bEv0 + 1 && lastEv.type === 'html' && /中文/.test(lastEv.content || '') && /<strong>|font-size:16pt/.test(lastEv.content || '') && lastClipPaste && lastClipPaste.kind === 'rtf',
            JSON.stringify({ prev: evR.defaultPrevented, delta: blkEv.length - bEv0, kind: lastClipPaste && lastClipPaste.kind }));
          undo();
          t('clip: one undo removes the RTF-pasted block from the pure text/rtf paste event', (slideStoreBySid(sidR).blocks || []).length === bEv0, String((slideStoreBySid(sidR).blocks || []).length));
          // garbage-only rtf must not swallow a plain browser paste event
          const dtBad = new DataTransfer();
          dtBad.setData('text/rtf', 'not an rtf');
          const evBad = new ClipboardEvent('paste', { clipboardData: dtBad, bubbles: true, cancelable: true });
          if (!evBad.clipboardData || !evBad.clipboardData.getData('text/rtf')) { try { Object.defineProperty(evBad, 'clipboardData', { value: dtBad }); } catch (_) {} }
          document.body.dispatchEvent(evBad);
          await new Promise((r) => setTimeout(r, 120));
          t('clip: garbage-only text/rtf paste event is not intercepted', evBad.defaultPrevented === false && (slideStoreBySid(sidR).blocks || []).length === bEv0, String(evBad.defaultPrevented));
        } catch (e) { t('clip: pure text/rtf paste event path', false, String(e)); }
        // eligiblePromote must reject static decor (element itself and descendants)
        const fakePn = document.createElement('div');
        fakePn.className = 'thu-pagenum'; fakePn.dataset.pid = 'p99001'; fakePn.textContent = '2'; fakePn.style.cssText = 'position:absolute;left:10px;top:10px;width:40px;height:20px;';
        const fakeChild = document.createElement('span'); fakeChild.textContent = '2'; fakePn.appendChild(fakeChild);
        const fakeStatic = document.createElement('div'); fakeStatic.setAttribute('data-lc-static', '1'); fakeStatic.dataset.pid = 'p99002'; fakeStatic.textContent = 'deco';
        const fakeNormal = document.createElement('div'); fakeNormal.dataset.pid = 'p99003'; fakeNormal.textContent = 'normal';
        try {
          sR.append(fakePn, fakeStatic, fakeNormal);
          const epOk = eligiblePromote(fakePn) === null && eligiblePromote(fakeChild) === null && eligiblePromote(fakeStatic) === null && eligiblePromote(fakeNormal) === fakeNormal;
          t('clip: eligiblePromote filters .thu-pagenum / [data-lc-static] (incl. descendants) but keeps normal elements', epOk,
            `pn=${eligiblePromote(fakePn)} child=${eligiblePromote(fakeChild)} static=${eligiblePromote(fakeStatic)} normal=${eligiblePromote(fakeNormal) === fakeNormal}`);
          const s0Pn = liveSlides().map((sl) => sl.querySelector('.thu-pagenum')).find(Boolean);
          if (s0Pn) {
            t('clip: eligiblePromote rejects the real slide .thu-pagenum', eligiblePromote(s0Pn) === null && eligiblePromote(s0Pn.firstElementChild || s0Pn) === null);
          } else t('clip: eligiblePromote real .thu-pagenum (no pagenum in this deck)', true, 'skipped');
        } finally {
          try { fakePn.remove(); fakeStatic.remove(); fakeNormal.remove(); } catch (_) {}
          try { clearSelection(true); clearAuthoredSelection(true); } catch (_) {}
        }
      }

      // --- Finder/file-URL .pptx fallback (URI-list / public.file-url / text/x-moz-url) ---
      {
        const fakeClipDt = (data, items, files) => ({
          types: Object.keys(data || {}),
          getData: (t) => (Object.prototype.hasOwnProperty.call(data || {}, t) ? data[t] : ''),
          items: items || [],
          files: files || []
        });

        const uList = '# file:///tmp/comment.pptx\r\n\r\nhttps://example.com/web.pptx\r\nfile:///tmp/not.pptx.pdf\r\nfile:///Users/me/%E7%AD%94%E8%BE%A9%20%E7%A8%BF.pptx?rev=7#page=2\r\n';
        const partsUL = readClipboardPartsSync(fakeClipDt({ 'text/uri-list': uList, 'text/plain': '答辩 稿.pptx' }));
        const clsUL = classifyClipboardParts(partsUL);
        t('clip: sync text/uri-list finds file: .pptx (skips # comments/non-file), percent-decodes name, ignores query/hash',
          !!partsUL.pptxUri && partsUL.pptxUri.name === '答辩 稿.pptx'
            && partsUL.pptxUri.uri === 'file:///Users/me/%E7%AD%94%E8%BE%A9%20%E7%A8%BF.pptx?rev=7#page=2'
            && clsUL.kind === 'pptx-uri' && clsUL.name === '答辩 稿.pptx',
          JSON.stringify({ uri: partsUL.pptxUri && partsUL.pptxUri.uri, name: partsUL.pptxUri && partsUL.pptxUri.name, kind: clsUL.kind }));

        const partsPub = readClipboardPartsSync(fakeClipDt({ 'public.file-url': 'file:///tmp/My%20Deck.PPTX?x=1#y' }));
        const partsMoz = readClipboardPartsSync(fakeClipDt({ 'text/x-moz-url': 'file:///tmp/firefox%20deck.pptx\nFirefox title\nfile:///tmp/second.pptx' }));
        const partsMozBadFirst = readClipboardPartsSync(fakeClipDt({ 'text/x-moz-url': 'https://example.com/a.pptx\nfile:///tmp/real.pptx' }));
        t('clip: sync public.file-url and text/x-moz-url first-line .pptx recognized; moz second line ignored',
          !!partsPub.pptxUri && partsPub.pptxUri.name === 'My Deck.PPTX'
            && !!partsMoz.pptxUri && partsMoz.pptxUri.name === 'firefox deck.pptx'
            && !partsMozBadFirst.pptxUri,
          JSON.stringify({ pub: partsPub.pptxUri && partsPub.pptxUri.name, moz: partsMoz.pptxUri && partsMoz.pptxUri.name, badFirst: !!partsMozBadFirst.pptxUri }));

        const partsNo = readClipboardPartsSync(fakeClipDt({ 'text/uri-list': '# file:///tmp/commented.pptx\nhttps://example.com/a.pptx\nfile:///tmp/b.pdf\n//host/c.pptx\n' }));
        const badPct = readClipboardPartsSync(fakeClipDt({ 'text/uri-list': 'file:///tmp/bad%ZZ.pptx' }));
        const clsPlainLink = classifyClipboardParts({ plain: 'https://example.com/a.pptx' });
        t('clip: non-file URLs / other extensions / commented-only not hijacked; bad %-encoding decodes safely',
          !partsNo.pptxUri && clsPlainLink.kind === 'plain-text'
            && !!badPct.pptxUri && badPct.pptxUri.name === 'bad%ZZ.pptx'
            && classifyClipboardParts(badPct).kind === 'pptx-uri',
          JSON.stringify({ no: !!partsNo.pptxUri, plainKind: clsPlainLink.kind, bad: badPct.pptxUri && badPct.pptxUri.name }));

        const fReal = new File([new Uint8Array([1, 2, 3, 4])], '真实 空MIME.PPTX', { type: '' });
        const itemHit = { kind: 'file', type: '', getAsFile: () => fReal };
        const itemString = { kind: 'string', type: '', getAsFile: () => fReal };
        const fsReal = new File([new Uint8Array([1, 2, 3])], 'files 兜底.pptx', { type: 'application/octet-stream' });
        const partsItem = readClipboardPartsSync(fakeClipDt({ 'text/uri-list': 'file:///tmp/uri-fallback.pptx' }, [itemHit], []));
        const partsStringItem = readClipboardPartsSync(fakeClipDt({}, [itemString], []));
        const partsFiles = readClipboardPartsSync(fakeClipDt({}, [], [fsReal]));
        const clsItem = classifyClipboardParts(partsItem);
        const clsFiles = classifyClipboardParts(partsFiles);
        t('clip: .pptx File found via dt.items (empty MIME by name) or dt.files; real File wins over URI; string item ignored',
          partsItem.pptxFile === fReal && !!partsItem.pptxUri && clsItem.kind === 'pptx-file' && clsItem.file === fReal
            && !partsStringItem.pptxFile && partsFiles.pptxFile === fsReal && clsFiles.kind === 'pptx-file',
          JSON.stringify({ kindItem: clsItem.kind, itemUri: partsItem.pptxUri && partsItem.pptxUri.name, kindFiles: clsFiles.kind, stringHit: !!partsStringItem.pptxFile }));

        const uriObj = { uri: 'file:///tmp/uri.pptx', name: 'uri.pptx' };
        const clsHtml = classifyClipboardParts({ html: '<p>H</p>', pptxUri: uriObj });
        const clsImg = classifyClipboardParts({ imgBlob: new Blob(['x'], { type: 'image/png' }), pptxUri: uriObj });
        const clsPayload = classifyClipboardParts({ payload: { items: [{ type: 'html', html: '<p>P</p>' }] }, pptxUri: uriObj });
        const clsSlide = classifyClipboardParts({ slidePayload: { kind: 'slide', html: '<section class="slide"></section>' }, pptxUri: uriObj });
        t('clip: html/image/valid longcarve payload/slide payload still outrank pptx-uri',
          clsHtml.kind === 'html' && clsImg.kind === 'image' && clsPayload.kind === 'lc-objects' && clsSlide.kind === 'lc-slide',
          [clsHtml.kind, clsImg.kind, clsPayload.kind, clsSlide.kind].join(','));

        // real sync paste event with only a Finder-style .pptx URI (+ plain filename)
        showSlide(0);
        const sU = liveSlides()[0];
        const sidU = sidOf(sU);
        const pagesU0 = liveSlides().length;
        const blocksU0 = (slideStoreBySid(sidU).blocks || []).length;
        try { closePasteChooser(false); } catch (_) {}
        const dtU = new DataTransfer();
        dtU.setData('text/uri-list', 'file:///Users/me/%E7%AD%94%E8%BE%A9%20%E7%A8%BF.pptx?rev=3#p=1');
        dtU.setData('text/plain', '答辩 稿.pptx');
        const evU = new ClipboardEvent('paste', { clipboardData: dtU, bubbles: true, cancelable: true });
        if (!evU.clipboardData || !evU.clipboardData.getData('text/uri-list')) { try { Object.defineProperty(evU, 'clipboardData', { value: dtU }); } catch (_) {} }
        document.body.dispatchEvent(evU);
        const toastU = (document.getElementById('lc-studio-toast') && document.getElementById('lc-studio-toast').textContent) || '';
        t('clip: sync paste with only .pptx file URI shows actionable toast (PPTX + ⌘V), does not paste filename/URL or add page/block',
          evU.defaultPrevented === true && liveSlides().length === pagesU0 && (slideStoreBySid(sidU).blocks || []).length === blocksU0
            && lastClipPaste && lastClipPaste.kind === 'pptx-uri' && lastClipPaste.name === '答辩 稿.pptx'
            && lastClipPaste.uri === 'file:///Users/me/%E7%AD%94%E8%BE%A9%20%E7%A8%BF.pptx?rev=3#p=1'
            && /PPTX/.test(toastU) && /⌘V/.test(toastU) && /(文件本体|本地路径)/.test(toastU) && /Finder/.test(toastU) && !/(拖拽|拖放)/.test(toastU),
          JSON.stringify({ prev: evU.defaultPrevented, kind: lastClipPaste && lastClipPaste.kind, name: lastClipPaste && lastClipPaste.name, toast: toastU }));

        // URI-only (no plain) must still be intercepted and diagnosed
        const dtU2 = new DataTransfer();
        dtU2.setData('text/uri-list', 'file:///tmp/only%20uri.pptx');
        const evU2 = new ClipboardEvent('paste', { clipboardData: dtU2, bubbles: true, cancelable: true });
        if (!evU2.clipboardData || !evU2.clipboardData.getData('text/uri-list')) { try { Object.defineProperty(evU2, 'clipboardData', { value: dtU2 }); } catch (_) {} }
        document.body.dispatchEvent(evU2);
        t('clip: URI-only paste event (no plain fallback) is still intercepted + diagnosed without adding page/block',
          evU2.defaultPrevented === true && liveSlides().length === pagesU0 && (slideStoreBySid(sidU).blocks || []).length === blocksU0
            && lastClipPaste && lastClipPaste.kind === 'pptx-uri' && lastClipPaste.name === 'only uri.pptx',
          JSON.stringify({ prev: evU2.defaultPrevented, kind: lastClipPaste && lastClipPaste.kind, name: lastClipPaste && lastClipPaste.name }));

        // busy paste-chooser protection still blocks URI paste without overwriting lastClipPaste
        const prevBusyPaste = lastClipPaste;
        const boxB = openPasteChooser({ kind: 'ext-slide', ext: { reason: 'selftest-uri-busy' } }, { html: '<p>busy</p>', plain: 'busy' });
        const dtBusy = new DataTransfer();
        dtBusy.setData('text/uri-list', 'file:///tmp/busy.pptx');
        const evBusy = new ClipboardEvent('paste', { clipboardData: dtBusy, bubbles: true, cancelable: true });
        if (!evBusy.clipboardData || !evBusy.clipboardData.getData('text/uri-list')) { try { Object.defineProperty(evBusy, 'clipboardData', { value: dtBusy }); } catch (_) {} }
        document.body.dispatchEvent(evBusy);
        const busyStillOpen = !!document.getElementById('lc-paste-chooser');
        t('clip: open paste chooser still guards URI paste (preventDefault + no lastClipPaste overwrite)',
          evBusy.defaultPrevented === true && busyStillOpen && lastClipPaste === prevBusyPaste,
          JSON.stringify({ prev: evBusy.defaultPrevented, open: busyStillOpen, same: lastClipPaste === prevBusyPaste }));
        closePasteChooser(false);

        // inline editing keeps native paste untouched for URI clipboard
        const edTy = document.createElement('div');
        edTy.contentEditable = 'true'; edTy.textContent = 'native edit';
        document.body.appendChild(edTy);
        const prevTypingPaste = lastClipPaste;
        const dtTy = new DataTransfer();
        dtTy.setData('text/uri-list', 'file:///tmp/typing.pptx');
        dtTy.setData('text/plain', 'typing.pptx');
        const evTy = new ClipboardEvent('paste', { clipboardData: dtTy, bubbles: true, cancelable: true });
        if (!evTy.clipboardData || !evTy.clipboardData.getData('text/uri-list')) { try { Object.defineProperty(evTy, 'clipboardData', { value: dtTy }); } catch (_) {} }
        edTy.dispatchEvent(evTy);
        t('clip: inline text editing leaves URI paste to native browser behavior (not intercepted)',
          evTy.defaultPrevented === false && lastClipPaste === prevTypingPaste,
          JSON.stringify({ prev: evTy.defaultPrevented, same: lastClipPaste === prevTypingPaste }));
        try { edTy.remove(); } catch (_) {}

        // ordinary https link still goes through plain-text paste path
        const nPlainLink = await doPasteParts({ plain: 'https://example.com/web.pptx' });
        const blkPlainLink = (slideStoreBySid(sidU).blocks || []);
        const lastPlainLink = blkPlainLink[blkPlainLink.length - 1] || {};
        t('clip: ordinary https .pptx link pastes as plain text, not pptx-uri diagnostic',
          nPlainLink === 1 && blkPlainLink.length === blocksU0 + 1 && lastClipPaste && lastClipPaste.kind === 'plain-text'
            && /https:\/\/example\.com\/web\.pptx/.test(lastPlainLink.content || ''),
          JSON.stringify({ n: nPlainLink, kind: lastClipPaste && lastClipPaste.kind }));
        undo();

        // html alongside URI keeps old html paste precedence
        const nHtmlUri = await doPasteParts({ html: '<p>URI_HTML_PRIORITY</p>', plain: 'x', pptxUri: uriObj });
        const blkHtmlUri = (slideStoreBySid(sidU).blocks || []);
        const lastHtmlUri = blkHtmlUri[blkHtmlUri.length - 1] || {};
        t('clip: html alongside .pptx URI keeps html paste precedence (no URI diagnostic)',
          nHtmlUri === 1 && blkHtmlUri.length === blocksU0 + 1 && lastClipPaste && lastClipPaste.kind === 'html'
            && /URI_HTML_PRIORITY/.test(lastHtmlUri.content || ''),
          JSON.stringify({ n: nHtmlUri, kind: lastClipPaste && lastClipPaste.kind }));
        undo();

        // async navigator.clipboard.read() URI flavors
        const withMockClipboard = async (flavors, fn) => {
          const hadOwn = Object.prototype.hasOwnProperty.call(navigator, 'clipboard');
          const orig = navigator.clipboard;
          const keys = Object.keys(flavors);
          const fakeItem = {
            types: keys,
            getType: async (t) => {
              const k = keys.find((x) => x.toLowerCase() === String(t).toLowerCase());
              const val = k == null ? '' : String(flavors[k]);
              return { size: val.length, text: async () => val };
            }
          };
          let installed = false;
          try {
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read: async () => [fakeItem] } });
            installed = true;
            return await fn();
          } finally {
            if (installed) {
              try {
                if (hadOwn) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: orig });
                else delete navigator.clipboard;
              } catch (_) {
                try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: orig }); } catch (_) {}
              }
            }
          }
        };
        try {
          showSlide(0);
          const sidA = sidOf(liveSlides()[0]);
          const pagesA = liveSlides().length;
          const blocksA0 = (slideStoreBySid(sidA).blocks || []).length;
          const asyncCases = [
            ['text/uri-list', '# comment\r\nfile:///tmp/Async%20URI%20%E7%A8%BF.pptx?x=1#h\r\n', 'Async URI 稿.pptx'],
            ['public.file-url', 'file:///tmp/Async%20Public.pptx?y=2#z', 'Async Public.pptx'],
            ['text/x-moz-url', 'file:///tmp/Moz%20Deck.pptx\nMoz title', 'Moz Deck.pptx']
          ];
          for (const [flavor, val, expName] of asyncCases) {
            let retA = null;
            try {
              await withMockClipboard({ [flavor]: val, 'text/plain': expName }, async () => { retA = await pasteClipboard(); });
              const toastA = (document.getElementById('lc-studio-toast') && document.getElementById('lc-studio-toast').textContent) || '';
              t(`clip: async clipboard.read ${flavor} .pptx URI diagnosed with actionable toast, no page/block`,
                retA === false && liveSlides().length === pagesA && (slideStoreBySid(sidA).blocks || []).length === blocksA0
                  && lastClipPaste && lastClipPaste.kind === 'pptx-uri' && lastClipPaste.name === expName
                  && /PPTX/.test(toastA) && /⌘V/.test(toastA) && /(文件本体|本地路径)/.test(toastA),
                JSON.stringify({ ret: retA, kind: lastClipPaste && lastClipPaste.kind, name: lastClipPaste && lastClipPaste.name, toast: toastA }));
            } catch (e) {
              t(`clip: async clipboard.read ${flavor} .pptx URI path`, false, String(e));
            }
          }
          // async html alongside URI keeps html precedence
          let retAH = null;
          await withMockClipboard(
            { 'text/html': '<p>ASYNC_HTML_URI_PRIORITY</p>', 'text/plain': 'x', 'text/uri-list': 'file:///tmp/ignored-async.pptx' },
            async () => { retAH = await pasteClipboard(); }
          );
          const blkAH = (slideStoreBySid(sidA).blocks || []);
          const lastAH = blkAH[blkAH.length - 1] || {};
          t('clip: async html alongside .pptx URI keeps html paste precedence (no URI diagnostic)',
            retAH === true && blkAH.length === blocksA0 + 1 && lastClipPaste && lastClipPaste.kind === 'html'
              && /ASYNC_HTML_URI_PRIORITY/.test(lastAH.content || ''),
            JSON.stringify({ ret: retAH, kind: lastClipPaste && lastClipPaste.kind, delta: blkAH.length - blocksA0 }));
          undo();
        } catch (e) {
          t('clip: async clipboard.read URI mock path', false, String(e));
        }
      }
    }
  } catch (err) {
    t('suite ran without throwing', false, String(err && err.message || err));
  }
  try { localStorage.removeItem(LS_KEY); } catch (_) {}   // never leave test edits behind
  const bad = results.filter((r) => r.startsWith('FAIL'));
  const out = document.createElement('pre');
  out.id = 'lcdeck-selftest';
  out.textContent = (bad.length ? 'SELFTEST FAILED\n' : 'SELFTEST OK\n') + results.join('\n');
  document.body.appendChild(out);
}, 300);
