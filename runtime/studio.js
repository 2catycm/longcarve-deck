// ============================================================================
// studio.js — LongCarve Deck Studio (edit-mode shell)
// ----------------------------------------------------------------------------
// Concatenated AFTER editor.js inside the same ES module by build.py, so it can
// call the editor's real operations (showSlide / addSlide / reorderSlide /
// applyTheme / exportHtml / undo …) instead of clicking hidden buttons.
//
// This file is deliberately an adapter, not a second editor:
//   · editor.js owns the document model, block manipulation and persistence;
//   · studio.js owns the surrounding authoring surface (rail / inspector /
//     command palette / selection toolbar / template gallery);
//   · present mode and exported HTML never see any of it (data-editor-chrome).
// ============================================================================

(() => {
  'use strict';

  const THEME_META = {
    '':          { title: 'Dark-Tech',       sub: '基础暗色',   bg: '#0c1017', accent: '#f0b429' },
    atlas:       { title: 'Atlas 纸本',       sub: '现代学术',   bg: '#f6f2ea', accent: '#df5b3c' },
    longcarve:   { title: '雕龍 墨石',        sub: '家族深色',   bg: '#100e0d', accent: '#c8482f' },
    longcarve2:  { title: '雕龍 金石',        sub: '留白',       bg: '#f2ece1', accent: '#2f5f6e' },
    thu:         { title: '清华紫',           sub: '亮底',       bg: '#ffffff', accent: '#660874' },
    'thu-dark':  { title: '清华紫 · 夜',      sub: '暗底',       bg: '#140b18', accent: '#b58cc9' },
    minimal:     { title: 'Minimal',          sub: '纯白',       bg: '#ffffff', accent: '#2563eb' },
  };

  const LAYOUT_LABEL = {
    'default': '默认', 'two-cols': '双栏', 'three-cols': '三栏',
    'image-left': '图左', 'image-right': '图右', 'center': '居中',
    'quote': '引用', 'section': '章节', 'statement': '声明',
    'cover': '封面', 'agenda': '议程', 'timeline': '时间线',
    'compare': '对比', 'stat': '数字',
  };

  let shell = null;
  let thumbsEl = null;
  let palette = null;
  let menu = null;
  let selbar = null;
  let activeTab = 'design';
  let thumbSig = '';
  let toastTimer = null;
  let noteTimer = null;
  let storageMode = 'file';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function registry() {
    try {
      const node = document.getElementById('deck-plugin-registry');
      return node ? JSON.parse(node.textContent || '{}') : {};
    } catch (_) { return {}; }
  }

  function themeList() {
    const reg = registry();
    const seen = new Set();
    const out = [];
    (reg.themes || []).forEach((t) => {
      if (!t || !t.id || seen.has(t.id)) return;
      seen.add(t.id);
      const meta = THEME_META[t.id] || {};
      out.push({ id: t.id, title: t.title || meta.title || t.id,
                 sub: meta.sub || t.plugin || '', bg: meta.bg || '#222',
                 accent: meta.accent || '#e8b45a' });
    });
    Object.keys(THEME_META).forEach((id) => {
      if (seen.has(id)) return;
      const m = THEME_META[id];
      out.push({ id, title: m.title, sub: m.sub, bg: m.bg, accent: m.accent });
    });
    return out;
  }

  function templateList() {
    const reg = registry();
    return (reg.templates || []).filter((t) => t && t.html);
  }

  function currentSlide() { return liveSlides()[editIdx] || null; }
  function currentSid() { const s = currentSlide(); return s ? sidOf(s) : ''; }

  function slideTitle(slide) {
    if (!slide) return 'Slide';
    return (slide.dataset.title || (slide.querySelector('h1,h2,h3')?.textContent || 'Slide')).trim().slice(0, 60);
  }

  function saveLabel() {
    if (diskState === 'saving') return ['saving', '写盘中'];
    if (diskState === 'error') return ['error', '写盘失败'];
    if (diskState === 'fallback') return ['error', 'Board 离线 · 本地缓存'];
    if (diskState === 'saved') return ['saved', storageMode === 'file' ? '已写盘' : 'Board 已存'];
    if (diskState === 'local') return ['local', '仅浏览器缓存'];
    return ['saved', '自动保存'];
  }

  function toast(msg) {
    let t = document.getElementById('lc-studio-toast');
    if (!t) {
      t = el('div', 'lcs-toast');
      t.id = 'lc-studio-toast';
      t.dataset.editorChrome = '1';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  // -------------------------------------------------------------------------
  // shell
  // -------------------------------------------------------------------------
  function buildShell() {
    shell = el('div');
    shell.id = 'lc-studio';
    shell.dataset.editorChrome = '1';
    shell.innerHTML = `
      <header class="lcs-top">
        <div class="lcs-brand" title="LongCarve Deck Studio">
          <span class="lcs-seal">雕</span>
          <span class="lcs-brand-copy"><b>LongCarve</b><span>DECK STUDIO</span></span>
        </div>
        <div class="lcs-doc">
          <span class="lcs-doc-title" id="lcs-doc-title"></span>
          <span class="lcs-save" id="lcs-save">自动保存</span>
        </div>
        <div class="lcs-actions">
          <button class="lcs-btn quiet" data-act="undo" title="撤销 (Ctrl/Cmd+Z)">↶</button>
          <button class="lcs-btn quiet" data-act="redo" title="重做 (Ctrl/Cmd+Shift+Z / Ctrl+Y)">↷</button>
          <span class="lcs-divider"></span>
          <button class="lcs-btn" data-act="palette" title="命令面板 (Ctrl/Cmd+K)">⌘K <span class="lcs-kbd">命令</span></button>
          <button class="lcs-btn" data-act="insert" title="插入版式或组件">＋ 插入</button>
          <button class="lcs-btn primary" data-act="present" title="进入放映 (E)">▶ 放映</button>
          <button class="lcs-btn" data-act="export" title="导出 HTML / JSON / PDF">导出</button>
          <button class="lcs-btn quiet" data-act="exit" title="退出编辑 (E)">退出</button>
        </div>
      </header>

      <aside class="lcs-left">
        <div class="lcs-panel-head">
          <span>幻灯片</span>
          <span class="lcs-count" id="lcs-count">0</span>
          <button class="lcs-icon-btn" data-act="new-slide" title="新建幻灯片">＋</button>
        </div>
        <div class="lcs-thumbs" id="lcs-thumbs"></div>
        <div class="lcs-left-foot">拖动排序 · 悬停复制/删除<br>双击缩略图可改名（浏览器 prompt）</div>
      </aside>

      <main class="lcs-stage">
        <div class="lcs-stage-label" id="lcs-stage-label"></div>
        <div class="lcs-stage-hint">拖动定位 · 方向键微调 · Shift 多选 · Tab 切换选中 · 右键块打开菜单 · Ctrl/Cmd+滚轮缩放</div>
      </main>

      <aside class="lcs-right">
        <div class="lcs-tabs" id="lcs-tabs">
          <button class="lcs-tab active" data-tab="design">设计</button>
          <button class="lcs-tab" data-tab="insert">插入</button>
          <button class="lcs-tab" data-tab="notes">备注</button>
          <button class="lcs-tab" data-tab="inspect">检查</button>
        </div>
        <div class="lcs-panels">
          <section class="lcs-panel active" data-panel="design">
            <div class="lcs-kicker">主题</div>
            <div class="lcs-themes" id="lcs-themes"></div>
            <div class="lcs-kicker">版式 · 本页</div>
            <div class="lcs-layouts" id="lcs-layouts"></div>
            <div class="lcs-kicker">本页旋钮</div>
            <p class="lcs-copy">带 <code>data-knobs</code> 的页面会自动出现滑杆；没有声明时，用版式与组件库先定结构。</p>
            <div id="lcs-knobs"></div>
            <div class="lcs-kicker">存储 · 本 deck</div>
            <select class="lcs-storage" id="lcs-storage" aria-label="Deck 资产存储">
              <option value="file">文件（默认，权威副本）</option>
              <option value="plugin-data">Board 数据面（本地缓存保留）</option>
              <option value="board-card">Board 索引卡（隐藏 doc 卡）</option>
            </select>
            <p class="lcs-copy" id="lcs-storage-note">文件始终是构建读取的权威副本；Board 是可选同步面。切换不迁移、不删除本地文件。</p>
          </section>

          <section class="lcs-panel" data-panel="insert">
            <div class="lcs-kicker">版式库</div>
            <p class="lcs-copy">插入的是一页可继续编辑的语义 HTML，不是截图。先用版式，再改文案。</p>
            <div class="lcs-template-grid" id="lcs-templates"></div>
          </section>

          <section class="lcs-panel" data-panel="notes">
            <div class="lcs-kicker">讲者备注</div>
            <p class="lcs-copy">只出现在演讲者模式；观众窗口与导出 HTML 都不会显示。</p>
            <textarea class="lcs-notes" id="lcs-notes" placeholder="写下这一页要讲、但不想放在幻灯片上的内容…"></textarea>
            <div class="lcs-notes-meta"><span id="lcs-notes-count">0 字</span><span>自动保存</span></div>
          </section>

          <section class="lcs-panel" data-panel="inspect">
            <div class="lcs-kicker">选中对象</div>
            <div id="lcs-inspect"></div>
          </section>
        </div>
      </aside>

      <footer class="lcs-bottom">
        <span><b id="lcs-bottom-slide">1 / 1</b> · <span id="lcs-bottom-layout">默认</span></span>
        <span class="grow"></span>
        <span class="lcs-zoom">
          <button data-act="zoom-out" title="缩小舞台 (Ctrl/Cmd+滚轮)">−</button>
          <span id="lcs-zoom-label" title="舞台缩放">适应</span>
          <button data-act="zoom-in" title="放大舞台 (Ctrl/Cmd+滚轮)">＋</button>
          <button data-act="zoom-fit" title="恢复适应窗口">⌂</button>
        </span>
        <span>E 退出 · ⌘K 命令 · Del 删除 · Ctrl+D 复制一份 · H 帮助</span>
      </footer>
    `;
    document.body.appendChild(shell);

    thumbsEl = $('#lcs-thumbs', shell);

    shell.addEventListener('click', onShellClick);
    $('#lcs-tabs', shell).addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) setTab(b.dataset.tab);
    });
    $('#lcs-notes', shell).addEventListener('input', onNoteInput);
    const storageSel = $('#lcs-storage', shell);
    if (storageSel) storageSel.addEventListener('change', () => setStorage(storageSel.value));

    buildThemes();
    buildLayouts();
    buildTemplates();
    buildSelectionBar();
    buildPalette();

    document.documentElement.classList.add('lc-studio-on');
    shell.style.display = 'grid';
    thumbsEl.addEventListener('dragover', (e) => e.preventDefault());
  }

  function onShellClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const actions = {
      undo: () => { undo(); sync(); },
      redo: () => { redo(); sync(); },
      palette: openPalette,
      insert: () => { setTab('insert'); },
      present: () => exitToPresent(),
      exit: () => exitToPresent(),
      export: () => openExportMenu(b),
      'new-slide': () => { addSlide(); sync(); },
      'zoom-in': () => nudgeStageZoom(.08),
      'zoom-out': () => nudgeStageZoom(-.08),
      'zoom-fit': () => resetStageZoom(),
    };
    (actions[act] || (() => {}))();
  }

  function setTab(tab) {
    activeTab = tab;
    $$('#lcs-tabs [data-tab]', shell).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.lcs-panel', shell).forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
    if (tab === 'notes') syncNotes();
  }

  // -------------------------------------------------------------------------
  // left rail
  // -------------------------------------------------------------------------
  function buildThumbs(force) {
    if (!thumbsEl) return;
    const slides = liveSlides();
    const sig = slides.map((s) => (sidOf(s) || '') + ':' + slideTitle(s)).join('|');
    if (!force && sig === thumbSig) {
      $$('.lcs-thumb', thumbsEl).forEach((n, i) => n.classList.toggle('current', i === editIdx));
      return;
    }
    thumbSig = sig;
    thumbsEl.innerHTML = '';
    slides.forEach((slide, i) => {
      const thumb = el('div', 'lcs-thumb' + (i === editIdx ? ' current' : ''));
      thumb.draggable = true;
      thumb.dataset.idx = String(i);
      const frame = el('div', 'lcs-thumb-frame');
      const clone = slide.cloneNode(true);
      clone.removeAttribute('id');
      clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      clone.querySelectorAll('.edit-overlay, aside.notes, .notes-handle, [data-editor-chrome]').forEach((n) => n.remove());
      clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
      clone.querySelectorAll('.promoted-hidden').forEach((n) => n.classList.remove('promoted-hidden'));
      clone.classList.remove('active');
      clone.style.width = window.innerWidth + 'px';
      clone.style.height = window.innerHeight + 'px';
      clone.style.zoom = '';
      clone.style.transformOrigin = '0 0';
      frame.appendChild(clone);
      requestAnimationFrame(() => {
        if (!frame.isConnected) return;
        const scale = frame.clientWidth / Math.max(1, window.innerWidth);
        clone.style.transform = `scale(${scale})`;
      });
      const meta = el('div', 'lcs-thumb-meta');
      meta.innerHTML = `<span class="n">${String(i + 1).padStart(2, '0')}</span><span class="t">${escapeHtml(slideTitle(slide))}</span>`;
      const ops = el('div', 'lcs-thumb-ops');
      ops.innerHTML = '<button data-op="dup" title="复制">⧉</button><button data-op="del" title="删除">✕</button>';
      thumb.append(frame, meta, ops);
      thumb.addEventListener('click', (e) => {
        if (e.target.closest('[data-op]')) return;
        showSlide(i);
      });
      thumb.addEventListener('dblclick', (e) => {
        if (e.target.closest('[data-op]')) return;
        const next = prompt('页面标题（data-title）', slide.dataset.title || slideTitle(slide));
        if (next != null && next.trim()) {
          slide.dataset.title = next.trim();
          markDirty(); saveNow(); sync();
        }
      });
      ops.querySelector('[data-op="dup"]').addEventListener('click', (e) => { e.stopPropagation(); duplicateSlide(i); });
      ops.querySelector('[data-op="del"]').addEventListener('click', (e) => { e.stopPropagation(); deleteSlide(i); });
      thumb.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', String(i));
        e.dataTransfer.effectAllowed = 'move';
      });
      thumb.addEventListener('dragover', (e) => {
        e.preventDefault();
        const r = thumb.getBoundingClientRect();
        const after = (e.clientY - r.top) > r.height / 2;
        thumb.classList.toggle('drop-after', after);
        thumb.classList.toggle('drop-before', !after);
      });
      thumb.addEventListener('dragleave', () => thumb.classList.remove('drop-before', 'drop-after'));
      thumb.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
        const r = thumb.getBoundingClientRect();
        const after = (e.clientY - r.top) > r.height / 2;
        thumb.classList.remove('drop-before', 'drop-after');
        reorderSlide(from, i + (after ? 1 : 0));
      });
      thumbsEl.appendChild(thumb);
    });
  }

  // -------------------------------------------------------------------------
  // right panels
  // -------------------------------------------------------------------------
  function buildThemes() {
    const host = $('#lcs-themes', shell);
    if (!host) return;
    host.innerHTML = '';
    themeList().forEach((t) => {
      const b = el('button', 'lcs-theme');
      b.dataset.theme = t.id;
      b.innerHTML = `<span class="lcs-theme-swatch" style="--sw:${t.bg};--sw-accent:${t.accent}"></span>
        <span class="lcs-theme-name">${escapeHtml(t.title)}</span>
        <span class="lcs-theme-sub">${escapeHtml(t.sub || '')}</span>`;
      b.addEventListener('click', () => { applyTheme(t.id); sync(); });
      host.appendChild(b);
    });
  }

  function buildLayouts() {
    const host = $('#lcs-layouts', shell);
    if (!host) return;
    host.innerHTML = '';
    LAYOUTS.forEach(([id, label]) => {
      const b = el('button', 'lcs-layout');
      b.dataset.layout = id;
      b.innerHTML = `<span class="lcs-layout-icon"></span><span>${escapeHtml(LAYOUT_LABEL[id] || label)}</span>`;
      b.addEventListener('click', () => { setSlideLayout(id); sync(); });
      host.appendChild(b);
    });
  }

  function buildTemplates() {
    const host = $('#lcs-templates', shell);
    if (!host) return;
    host.innerHTML = '';
    const templates = templateList();
    if (!templates.length) {
      host.innerHTML = '<div class="lcs-empty">当前项目没有登记 deck 模板。把模板放进插件并在 <code>longcarve-plugin.json</code> 的 <code>provides.deck.templates</code> 声明，构建时会自动出现。</div>';
      return;
    }
    templates.forEach((t) => {
      const b = el('button', 'lcs-template');
      b.dataset.template = t.id;
      b.innerHTML = `<span class="lcs-template-thumb" style="--tc:${t.plugin === 'deck' ? '#df5b3c' : '#2457c5'}"></span>
        <span><span class="lcs-template-name">${escapeHtml(t.title || t.id)}</span>
        <span class="lcs-template-desc">${escapeHtml(t.description || '')}</span></span>
        <span class="lcs-template-plus">＋</span>`;
      b.addEventListener('click', () => insertTemplate(t));
      host.appendChild(b);
    });
  }

  function updateThemes() {
    const cur = document.documentElement.dataset.theme || '';
    $$('.lcs-theme', shell).forEach((b) => b.classList.toggle('active', b.dataset.theme === cur));
  }

  function updateLayouts() {
    const s = currentSlide();
    const cur = s ? layoutOf(s) : 'default';
    $$('.lcs-layout', shell).forEach((b) => b.classList.toggle('active', b.dataset.layout === cur));
  }

  function insertTemplate(t) {
    if (!t || !t.html) return;
    const node = nodeFromHTML(t.html);
    if (!node) { toast('模板 HTML 里没有 section.slide'); return; }
    const sid = 'n' + (++uid).toString(36);
    node.dataset.sid = sid;
    store.created[sid] = t.html;
    insertSlideNode(node, editIdx + 1);
    assignEids(); assignPids(); setEditableText(true); setEditableNotes(true);
    showSlide(Math.min(editIdx + 1, liveSlides().length - 1));
    sync();
    toast(`已插入：${t.title || t.id}`);
  }

  // -------------------------------------------------------------------------
  // page knobs (same model as editor.js; rendered in the inspector, not as a
  // floating panel over the stage)
  // -------------------------------------------------------------------------
  function buildKnobs() {
    const host = $('#lcs-knobs', shell);
    if (!host) return;
    const s = currentSlide();
    const knobs = s ? parseKnobs(s) : [];
    if (!knobs.length) {
      host.innerHTML = '<div class="lcs-empty" style="margin:0;padding:10px">这一页没有声明 <code>data-knobs</code>。需要可调结构时，在 section 上加旋钮声明。</div>';
      return;
    }
    const sid = currentSid();
    host.innerHTML = '';
    knobs.forEach((k) => {
      const row = el('label', 'lcs-knob-row');
      const v = knobValue(sid, k);
      row.innerHTML = `<span class="lcs-knob-name">${escapeHtml(k.name)}</span>`;
      let input;
      if (k.type === 'range') {
        input = el('input');
        input.type = 'range'; input.min = k.min; input.max = k.max; input.step = 1; input.value = v;
      } else {
        input = el('select');
        k.options.forEach((o) => {
          const op = el('option'); op.value = o; op.textContent = o;
          if (o === String(v)) op.selected = true;
          input.appendChild(op);
        });
      }
      const val = el('span', 'lcs-knob-val', String(v));
      input.addEventListener('input', () => {
        const st = slideStoreBySid(sid);
        st.knobs = st.knobs || {};
        st.knobs[k.name] = k.type === 'range' ? +input.value : input.value;
        val.textContent = String(st.knobs[k.name]);
        applyKnobsToSlide(s);
        save();
      });
      row.append(input, val);
      host.appendChild(row);
    });
  }

  // -------------------------------------------------------------------------
  // notes
  // -------------------------------------------------------------------------
  function noteText(slide) {
    const n = noteEl(slide);
    if (!n) return '';
    const body = n.querySelector('.notes-body') || n;
    return (body.innerText || body.textContent || '').trim();
  }

  function setNoteText(slide, text) {
    const sid = sidOf(slide);
    let n = noteEl(slide);
    if (!n) n = ensureNoteEl(slide, true);
    const body = n.querySelector('.notes-body') || n;
    if (n.classList.contains('notes-editing') && body.classList.contains('notes-body')) {
      body.textContent = text;
      notesModel(sid).text = noteHtml(n);
      save();
    } else {
      n.textContent = text;
      notesModel(sid).text = escapeHtml(text).replace(/\n/g, '<br>');
      save();
    }
  }

  function syncNotes() {
    if (!shell) return;
    const ta = $('#lcs-notes', shell);
    if (!ta || document.activeElement === ta) return;
    const s = currentSlide();
    ta.value = s ? noteText(s) : '';
    const c = $('#lcs-notes-count', shell);
    if (c) c.textContent = `${ta.value.length} 字`;
    if (window.__lcDeckEditor && window.__lcDeckEditor.refreshNoteChips) {
      window.__lcDeckEditor.refreshNoteChips();
    }
  }

  function onNoteInput() {
    const s = currentSlide();
    if (!s) return;
    clearTimeout(noteTimer);
    const ta = $('#lcs-notes', shell);
    const c = $('#lcs-notes-count', shell);
    if (c) c.textContent = `${ta.value.length} 字`;
    noteTimer = setTimeout(() => { setNoteText(s, ta.value); }, 180);
  }

  // -------------------------------------------------------------------------
  // inspect + selection bar
  // -------------------------------------------------------------------------
  function updateInspect() {
    const host = $('#lcs-inspect', shell);
    if (!host) return;
    const info = selectedInfo();
    if (!info) {
      host.innerHTML = `<div class="lcs-empty">没有选中自由块。点幻灯片里的自由块（虚线框）后，这里会出现位置、尺寸与层叠操作。<br><br>要改正文，直接双击文字；要加组件，用右侧「插入」。</div>`;
      hideSelbar();
      return;
    }
    const m = info.model;
    const selCount = selectionEls().length;
    const num = (v) => Math.round(v || 0);
    const field = (key, label, value) => `
      <label class="lcs-geom"><span>${label}</span>
        <input type="number" step="1" min="0" data-g="${key}" value="${num(value)}" aria-label="${label}">
      </label>`;
    host.innerHTML = `
      <div class="lcs-inspect-row"><b>类型</b><span>${escapeHtml(m.type || 'html')}${selCount > 1 ? ` · 已选 ${selCount} 块` : ''}</span></div>
      <div class="lcs-inspect-row"><b>块 id</b><span>${escapeHtml(m.id || '')}</span></div>
      <div class="lcs-geom-grid">
        ${field('x', 'X', m.x)}${field('y', 'Y', m.y)}
        ${field('w', '宽', m.w)}${field('h', '高', m.h)}
      </div>
      <div class="lcs-inspect-row"><b>锁定</b><span>${m.locked ? '是' : '否'}</span></div>
      <div class="lcs-inspect-actions">
        <button class="lcs-btn" data-sact="front">置顶</button>
        <button class="lcs-btn" data-sact="back">置底</button>
        <button class="lcs-btn" data-sact="lock">${m.locked ? '解锁' : '锁定'}</button>
        <button class="lcs-btn" data-sact="dup">复制一份</button>
        <button class="lcs-btn" data-sact="delete" style="grid-column:1/-1;color:var(--lcs-danger)">删除选中块</button>
      </div>`;
    host.querySelectorAll('[data-g]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const cur = selectedInfo();
        if (!cur) return;
        const patch = {};
        const g = inp.dataset.g;
        const v = parseInt(inp.value, 10);
        if (isFinite(v)) patch[g] = v;
        setBlockGeom(cur, patch);
        updateInspect();
      });
    });
    host.querySelectorAll('[data-sact]').forEach((b) => {
      b.addEventListener('click', () => {
        const a = b.dataset.sact;
        if (a === 'front' || a === 'back') bumpLayer(a);
        else if (a === 'lock') toggleLock();
        else if (a === 'dup') duplicateSelected();
        else if (a === 'delete') deleteSelected();
        sync();
      });
    });
    positionSelbar(info.el);
  }

  function buildSelectionBar() {
    selbar = el('div');
    selbar.id = 'lc-selbar';
    selbar.dataset.editorChrome = '1';
    selbar.innerHTML = `
      <button data-sb="front" title="置于顶层">置顶</button>
      <button data-sb="back" title="置于底层">置底</button>
      <span class="sep"></span>
      <button data-sb="lock" title="锁定/解锁">锁定</button>
      <button data-sb="dup" title="复制一份 (Ctrl+D)">复制一份</button>
      <span class="sep"></span>
      <button data-sb="delete" class="danger" title="删除 (Del)">删除</button>`;
    document.body.appendChild(selbar);
    selbar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sb]');
      if (!b) return;
      const a = b.dataset.sb;
      if (a === 'front' || a === 'back') bumpLayer(a);
      else if (a === 'lock') toggleLock();
      else if (a === 'dup') duplicateSelected();
      else if (a === 'delete') deleteSelected();
      sync();
    });
    window.addEventListener('resize', () => { if (editing) updateInspect(); });
  }

  function positionSelbar(target) {
    if (!selbar) return;
    if (!target || !target.isConnected) { hideSelbar(); return; }
    const r = target.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) { hideSelbar(); return; }
    selbar.classList.add('show');
    const w = selbar.offsetWidth || 240;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    const top = Math.max(62, r.top - 34);
    selbar.style.left = left + 'px';
    selbar.style.top = top + 'px';
    const lock = selbar.querySelector('[data-sb="lock"]');
    if (lock) lock.textContent = selectedInfo()?.model?.locked ? '解锁' : '锁定';
  }

  function hideSelbar() { if (selbar) selbar.classList.remove('show'); }

  // -------------------------------------------------------------------------
  // command palette + export menu
  // -------------------------------------------------------------------------
  function buildPalette() {
    palette = el('div');
    palette.id = 'lcs-palette';
    palette.dataset.editorChrome = '1';
    palette.innerHTML = `<div class="lcs-palette-box" role="dialog" aria-label="命令面板">
      <div class="lcs-palette-search"><span>⌘K</span><input id="lcs-palette-input" placeholder="搜索命令、页面、主题或版式…" autocomplete="off" spellcheck="false"><span style="font-size:10px">Esc 关闭</span></div>
      <div class="lcs-cmd-list" id="lcs-cmd-list"></div>
    </div>`;
    document.body.appendChild(palette);
    palette.addEventListener('click', (e) => { if (e.target === palette) closePalette(); });
    const input = $('#lcs-palette-input', palette);
    input.addEventListener('input', () => renderPalette(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
      if (e.key === 'Enter') {
        const first = $('#lcs-cmd-list .lcs-cmd', palette);
        if (first) first.click();
      }
    });
  }

  function commands() {
    const cmds = [
      { kind: '动作', label: '新建幻灯片', run: () => { addSlide(); sync(); } },
      { kind: '动作', label: '复制当前页', run: () => { duplicateSlide(editIdx); sync(); } },
      { kind: '动作', label: '进入放映', run: () => exitToPresent() },
      { kind: '动作', label: '导出 standalone HTML', run: () => exportHtml() },
      { kind: '动作', label: '导出 edits JSON', run: () => exportJson() },
      { kind: '动作', label: '导入 edits JSON', run: () => importJson() },
      { kind: '动作', label: '打开本页控制台', run: () => { const p = document.getElementById('deck-knobs'); if (p) p.style.display = 'block'; } },
      { kind: '动作', label: '重置全部编辑（危险）', run: () => resetEdits() },
    ];
    themeList().forEach((t) => cmds.push({ kind: '主题', label: `切换到主题：${t.title}`, run: () => { applyTheme(t.id); sync(); } }));
    LAYOUTS.forEach(([id, label]) => cmds.push({ kind: '版式', label: `本页版式：${LAYOUT_LABEL[id] || label}`, run: () => { setSlideLayout(id); sync(); } }));
    templateList().forEach((t) => cmds.push({ kind: '插入', label: `插入页面：${t.title}`, run: () => insertTemplate(t) }));
    liveSlides().forEach((s, i) => cmds.push({ kind: '页面', label: `跳到 p${i + 1} · ${slideTitle(s)}`, run: () => showSlide(i) }));
    return cmds;
  }

  function renderPalette(q = '') {
    const list = $('#lcs-cmd-list', palette);
    if (!list) return;
    const needle = q.trim().toLowerCase();
    const rows = commands().filter((c) => !needle || (c.label + c.kind).toLowerCase().includes(needle)).slice(0, 40);
    list.innerHTML = '';
    rows.forEach((c, i) => {
      const b = el('button', 'lcs-cmd' + (i === 0 ? ' sel' : ''));
      b.innerHTML = `<span class="kind">${escapeHtml(c.kind)}</span><span>${escapeHtml(c.label)}</span>`;
      b.addEventListener('click', () => { closePalette(); c.run(); });
      list.appendChild(b);
    });
    if (!rows.length) list.innerHTML = '<div class="lcs-empty" style="margin:8px">没有匹配的命令。</div>';
  }

  function openPalette() {
    if (!palette) buildPalette();
    closeCtxMenu();
    palette.classList.add('open');
    const input = $('#lcs-palette-input', palette);
    if (input) { input.value = ''; renderPalette(''); input.focus(); }
  }

  function closePalette() {
    if (!palette) return;
    palette.classList.remove('open');
    const input = $('#lcs-palette-input', palette);
    if (input && document.activeElement === input) input.blur();  // else later keys still count as typing
  }

  function openExportMenu(anchor) {
    closeMenu();
    closeCtxMenu();
    menu = el('div', 'lcs-menu');
    menu.dataset.editorChrome = '1';
    menu.innerHTML = `
      <button data-m="html">导出 standalone HTML <small>离线</small></button>
      <button data-m="json">导出 edits JSON <small>补丁</small></button>
      <button data-m="import">导入 edits JSON <small>恢复</small></button>
      <hr>
      <button data-m="print">打印 / 导出 PDF <small>系统</small></button>
      <button data-m="pptx">PPTX <small>命令行</small></button>
      <hr>
      <button data-m="reset" style="color:#f07a6a">重置全部编辑</button>`;
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.top = Math.max(60, r.bottom + 6) + 'px';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - 230, r.right - 210)) + 'px';
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      const m = b.dataset.m;
      closeMenu();
      if (m === 'html') exportHtml();
      else if (m === 'json') exportJson();
      else if (m === 'import') importJson();
      else if (m === 'print') window.print();
      else if (m === 'pptx') {
        const cmd = 'node export_deck.mjs <deck-dir> --pptx';
        navigator.clipboard?.writeText(cmd).catch(() => {});
        toast('PPTX 命令已复制：' + cmd);
      } else if (m === 'reset') resetEdits();
    });
    setTimeout(() => document.addEventListener('pointerdown', onDocDownForMenu, { once: true }), 0);
  }

  function onDocDownForMenu(e) {
    if (menu && !menu.contains(e.target)) closeMenu();
  }

  function closeMenu() {
    if (menu) { menu.remove(); menu = null; }
  }

  // -------------------------------------------------------------------------
  // block context menu (right-click a free block: clipboard / arrange / align)
  // -------------------------------------------------------------------------
  let ctxMenu = null;
  function buildCtxMenu() {
    if (ctxMenu) return;
    ctxMenu = el('div', 'lcs-ctx-menu');
    ctxMenu.dataset.editorChrome = '1';
    document.body.appendChild(ctxMenu);
    document.addEventListener('pointerdown', (e) => {
      if (ctxMenu && ctxMenu.classList.contains('show') && !ctxMenu.contains(e.target)) closeCtxMenu();
    }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu(); }, true);
    window.addEventListener('scroll', closeCtxMenu, true);
    window.addEventListener('wheel', closeCtxMenu, true);
  }
  function openCtxMenu(x, y) {
    buildCtxMenu();
    closeMenu();
    closePalette();
    const info = selectedInfo();
    const multi = selectionEls().length > 1;
    const dist = selectionEls().length >= 3;   // distribute needs 3+ selected blocks
    const locked = info && info.model.locked;
    const items = [
      { label: '剪切', kbd: 'Ctrl+X', run: () => cutSelected(), disabled: !info },
      { label: '复制', kbd: 'Ctrl+C', run: () => copySelected(), disabled: !info },
      { label: '粘贴', kbd: 'Ctrl+V', run: () => pasteClipboard(), disabled: !canPaste() },
      { label: '复制一份', kbd: 'Ctrl+D', run: () => duplicateSelected(), disabled: !info },
      { label: '删除', kbd: 'Del', danger: true, run: () => deleteSelected(), disabled: !info },
      'sep',
      { label: '置于顶层', run: () => bumpLayer('front'), disabled: !info },
      { label: '置于底层', run: () => bumpLayer('back'), disabled: !info },
      { label: locked ? '解锁' : '锁定', run: () => toggleLock(), disabled: !info },
      'sep',
      { label: '左对齐', run: () => alignSelection('left') },
      { label: '水平居中', run: () => alignSelection('hcen') },
      { label: '右对齐', run: () => alignSelection('right') },
      { label: '顶对齐', run: () => alignSelection('top') },
      { label: '垂直居中', run: () => alignSelection('vcen') },
      { label: '底对齐', run: () => alignSelection('bottom') },
      'sep',
      { label: '等宽', run: () => equalSize('w'), disabled: !multi },
      { label: '等高', run: () => equalSize('h'), disabled: !multi },
      'sep',
      { label: '水平分布', run: () => distributeSelection('h'), disabled: !dist },
      { label: '垂直分布', run: () => distributeSelection('v'), disabled: !dist },
    ];
    ctxMenu.innerHTML = '';
    items.forEach((it) => {
      if (it === 'sep') { ctxMenu.appendChild(el('hr')); return; }
      const b = el('button');
      if (it.disabled) b.disabled = true;
      if (it.danger) b.classList.add('danger');
      b.innerHTML = `<span>${escapeHtml(it.label)}</span>${it.kbd ? `<small>${it.kbd}</small>` : ''}`;
      b.addEventListener('click', () => {
        if (b.disabled) return;
        closeCtxMenu();
        it.run();
        sync();
      });
      ctxMenu.appendChild(b);
    });
    ctxMenu.classList.add('show');
    const r = ctxMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x));
    const top = Math.max(8, Math.min(window.innerHeight - r.height - 8, y));
    ctxMenu.style.left = left + 'px';
    ctxMenu.style.top = top + 'px';
  }
  function closeCtxMenu() { if (ctxMenu) ctxMenu.classList.remove('show'); }

  document.addEventListener('contextmenu', (e) => {
    if (!document.documentElement.classList.contains('lc-studio-on')) return;
    const t = e.target;
    if (!t.closest) return;
    // keep native menu over shell chrome, floating panels and text editors
    if (t.closest('#lc-studio, #lc-selbar, #lcs-palette, .lcs-menu, .lcs-ctx-menu, #deck-blockedit, #deck-xray, #deck-note, #deck-knobs')) return;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')) return;
    const blk = t.closest('.edit-block');
    if (!blk) return;                       // empty stage: leave the native menu alone
    e.preventDefault();
    if (!blk.classList.contains('eb-selected')) { clearExtraSel(); selectBlock(blk); }
    openCtxMenu(e.clientX, e.clientY);
  }, true);

  // -------------------------------------------------------------------------
  // stage zoom (editor's updateStage owns fit; this nudges the stage scale)
  // -------------------------------------------------------------------------
  let stageBoost = 1;
  let zoomIdx = -1;
  function applyZoomLabel() {
    const label = $('#lcs-zoom-label', shell);
    if (label) label.textContent = stageBoost === 1 ? '适应' : Math.round(stageBoost * 100) + '%';
  }
  function nudgeStageZoom(delta) {
    const slide = currentSlide();
    if (!slide) return;
    const old = stageBoost;
    stageBoost = Math.max(.5, Math.min(2, Math.round(stageBoost * 100) / 100 + delta));
    const factor = stageBoost / old;
    // updateStage() writes a transform; apply a second scale around the stage
    // centre without touching content fit. It is a presentational nudge only.
    const base = slide.style.transform.match(/scale\(([\d.]+)\)/);
    if (base) {
      const s = Math.min(4, parseFloat(base[1]) * factor);
      slide.style.transform = slide.style.transform.replace(/scale\([\d.]+\)/, `scale(${s})`);
    }
    applyZoomLabel();
  }
  function resetStageZoom() {
    stageBoost = 1;
    updateStage();
    applyZoomLabel();
  }
  // Ctrl/Cmd + wheel zooms the stage; plain wheel does nothing in edit mode.
  document.addEventListener('wheel', (e) => {
    if (!document.documentElement.classList.contains('lc-studio-on')) return;
    if (!e.ctrlKey && !e.metaKey) return;
    const stage = shell && shell.querySelector('.lcs-stage');
    if (stage && !stage.contains(e.target)) return;
    e.preventDefault();
    nudgeStageZoom(e.deltaY < 0 ? .08 : -.08);
  }, { passive: false });

  // -------------------------------------------------------------------------
  // storage adapter (serve.py is the authority; file:// stays file-only)
  // -------------------------------------------------------------------------
  function storageNote() {
    const note = $('#lcs-storage-note', shell);
    if (!note) return;
    note.textContent = storageMode === 'file'
      ? '文件是权威副本；build.py 直接读它。切到 Board 时仍保留本地缓存。'
      : storageMode === 'plugin-data'
        ? '每次保存写 Board 数据面，同时保留本地 edits.json 供 build.py 烘焙；断网自动回退。'
        : '写 Board 索引卡（kind: doc + deck_asset 元数据），二进制仍走数据面；卡默认 gtd=someday，不进任务队列。';
  }

  async function loadStorage() {
    if (!/^https?:$/.test(location.protocol)) return;
    try {
      const r = await fetch('api/deck/storage', { cache: 'no-store' });
      if (!r.ok) return;
      const info = await r.json();
      if (info && info.mode) storageMode = info.mode;
    } catch (_) {}
    const sel = $('#lcs-storage', shell);
    if (sel) sel.value = storageMode;
    storageNote();
    sync();
  }

  async function setStorage(mode) {
    const sel = $('#lcs-storage', shell);
    const previous = storageMode;
    try {
      const r = await fetch('api/deck/storage', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const info = await r.json();
      storageMode = info.mode || mode;
      if (sel) sel.value = storageMode;
      storageNote();
      toast(storageMode === 'file' ? '存储：文件（权威）' : storageMode === 'plugin-data' ? '存储：Board 数据面' : '存储：Board 索引卡');
      sync();
    } catch (err) {
      storageMode = previous;
      if (sel) sel.value = previous;
      toast('存储切换失败：' + (err.message || err));
    }
  }

  // -------------------------------------------------------------------------
  // lifecycle
  // -------------------------------------------------------------------------
  function sync() {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    const slides = liveSlides();
    const s = currentSlide();
    const doc = $('#lcs-doc-title', shell);
    if (doc) doc.textContent = DECK_TITLE || 'Untitled deck';
    const count = $('#lcs-count', shell);
    if (count) count.textContent = String(slides.length);
    const [state, label] = saveLabel();
    const save = $('#lcs-save', shell);
    if (save) { save.className = 'lcs-save ' + state; save.textContent = label; }
    // undo/redo reflect the history stack; disabled when nothing to revert
    const undoBtn = shell.querySelector('[data-act="undo"]');
    const redoBtn = shell.querySelector('[data-act="redo"]');
    if (undoBtn) undoBtn.disabled = !canUndo();
    if (redoBtn) redoBtn.disabled = !canRedo();
    // zoom follows the active slide: a freshly shown slide starts at "fit"
    if (editIdx !== zoomIdx) { zoomIdx = editIdx; stageBoost = 1; updateStage(); applyZoomLabel(); }
    buildThumbs(false);
    updateThemes();
    updateLayouts();
    buildKnobs();
    syncNotes();
    updateInspect();
    const n = editIdx + 1;
    const stage = $('#lcs-stage-label', shell);
    if (stage) stage.innerHTML = `<b>${String(n).padStart(2, '0')}</b> / ${String(slides.length).padStart(2, '0')} · ${escapeHtml((s && layoutOf(s)) || 'default')}`;
    const bs = $('#lcs-bottom-slide', shell);
    if (bs) bs.textContent = `${n} / ${slides.length}`;
    const bl = $('#lcs-bottom-layout', shell);
    if (bl) bl.textContent = s ? (LAYOUT_LABEL[layoutOf(s)] || layoutOf(s)) : '—';
    if (s) positionSelbar(selectedInfo()?.el);
  }

  function setEditing(on) {
    if (on) {
      if (!shell) buildShell();
      document.documentElement.classList.add('lc-studio-on');
      shell.style.display = 'grid';
      buildThumbs(true);
      sync();
      loadStorage();
      requestAnimationFrame(() => { if (document.documentElement.classList.contains('lc-studio-on')) updateStage(); });
    } else {
      document.documentElement.classList.remove('lc-studio-on');
      if (shell) shell.style.display = 'none';
      hideSelbar();
      closePalette();
      closeMenu();
    }
  }

  function selectionChanged() {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    updateInspect();
  }

  function historyChanged() {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    const u = shell.querySelector('[data-act="undo"]');
    const r = shell.querySelector('[data-act="redo"]');
    if (u) u.disabled = !canUndo();
    if (r) r.disabled = !canRedo();
    updateInspect();
  }

  function themeChanged() {
    if (!shell) return;
    updateThemes();
  }

  // Ctrl/Cmd+K, Escape for palette/menu; never eat keys while typing.
  document.addEventListener('keydown', (e) => {
    if (!document.documentElement.classList.contains('lc-studio-on')) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '') || e.target.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); e.stopPropagation();
      if (palette && palette.classList.contains('open')) closePalette(); else openPalette();
      return;
    }
    if (e.key === 'Escape') {
      if (palette && palette.classList.contains('open')) { e.preventDefault(); e.stopPropagation(); closePalette(); return; }
      if (menu) { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
      if (selbar && selbar.classList.contains('show')) { hideSelbar(); return; }
    }
    if (typing) return;
    if (e.key === '?' || e.key === 'h' || e.key === 'H') {
      // editor.js owns the real help overlay; let its capture handler run.
      return;
    }
  }, true);

  // Observe edit mode in case a future entry path bypasses setEditing().
  new MutationObserver(() => {
    const on = document.documentElement.classList.contains('editing');
    if (on && !document.documentElement.classList.contains('lc-studio-on')) setEditing(true);
    if (!on && document.documentElement.classList.contains('lc-studio-on')) setEditing(false);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  window.__lcDeckStudio = { setEditing, sync, selectionChanged, themeChanged, historyChanged };
  window.__lcDeckStudioVersion = 2;

  // If the editor booted straight into edit mode (session resume / ?selftest),
  // the class exists before this module evaluates; catch up on the next tick.
  setTimeout(() => {
    if (document.documentElement.classList.contains('editing')) setEditing(true);
  }, 0);
})();
