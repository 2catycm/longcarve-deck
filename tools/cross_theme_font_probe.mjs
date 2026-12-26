#!/usr/bin/env node
// Real two-deck cross-theme font/geometry fidelity probe (payload transfer, no clipboard dependency).
//   M = fixed-stage midterm build, E = flow example build.
//   Checks fixed->flow (title), flow->fixed (h2 title), normalized E page -> fixed re-copy,
//   plus target screen font-size ±15%, line-height ratio, and single-line/no-wrap parity.
// usage: node tools/cross_theme_font_probe.mjs <mtUrl> <exUrl> [out.json]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [mtUrl, exUrl, outFile] = process.argv.slice(2);
if (!mtUrl || !exUrl) { console.error('usage: node cross_theme_font_probe.mjs <mtUrl> <exUrl> [out.json]'); process.exit(2); }
const profile = mkdtempSync(join(tmpdir(), 'lc-fontprobe-'));
const port = 9800 + Math.floor(Math.random() * 400);
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--allow-file-access-from-files', '--window-size=1600,900', `--user-data-dir=${profile}`,
  `--remote-debugging-port=${port}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, mid = 0; const pending = new Map(); const errors = [];
async function target() {
  for (let i = 0; i < 80; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const p = list.find((x) => x.type === 'page'); if (p) return p; } catch (_) {}
    await sleep(150);
  }
  throw new Error('devtools unreachable');
}
function send(method, params = {}) {
  return new Promise((res, rej) => { const id = ++mid; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result?.value;
}
async function nav(url) { await send('Page.navigate', { url }); await sleep(2600); }
async function key(k) { const base = { key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: k.toUpperCase().charCodeAt(0) };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base }); await send('Input.dispatchKeyEvent', { type: 'char', ...base, text: k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }); await sleep(900); }

const METRIC_JS = `(root) => {
  if (!root) return { fs: 0, lh: 0, lines: 0 };
  const cs = getComputedStyle(root), r = root.getBoundingClientRect();
  const sc = (root.offsetWidth > 0.5 && r.width > 0.5) ? (r.width / root.offsetWidth) : 1;
  const fs = parseFloat(cs.fontSize) || 0, lhRaw = parseFloat(cs.lineHeight);
  const range = document.createRange(); range.selectNodeContents(root);
  const rects = Array.from(range.getClientRects()).filter((x) => x.width > 0.5 && x.height > 0.5).sort((a, b) => a.top - b.top);
  let lines = 0, curBottom = -Infinity;
  rects.forEach((x) => { if (x.top >= curBottom - 1) { lines++; curBottom = x.bottom; } else curBottom = Math.max(curBottom, x.bottom); });
  return { fs: fs * sc, lh: (fs > 0 && isFinite(lhRaw) && lhRaw > 0) ? (lhRaw / fs) : 0, lines: Math.max(1, lines) };
}`;
const TARGET_ROOT_JS = `(sl, b) => { const el = sl && b && b.id ? sl.querySelector('.edit-block[data-bid="' + b.id + '"]') : null; const body = el ? el.querySelector(':scope > .eb-body') : null; return body ? (body.firstElementChild || body) : null; }`;
const R = { ok: false, checks: [], readings: {} };
function check(name, ok, detail) { R.checks.push({ name, ok: !!ok, detail }); R.ok = R.checks.every((c) => c.ok); }
function fontOk(src, tgt) {
  const ratio = src.fs > 0 ? tgt.fs / src.fs : 0;
  return { ok: src.fs > 4 && tgt.fs > 4 && Math.abs(ratio - 1) <= 0.15
      && Math.abs(tgt.lh - src.lh) <= 0.08 && tgt.lines === src.lines,
    ratio: +ratio.toFixed(3), src, tgt };
}
try {
  const t = await target();
  ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });

  // A) fixed-stage M slide 1 -> flow E normalized page.
  await nav(mtUrl); await key('e');
  const srcM = JSON.parse(await ev(`(async()=>{const E=window.__lcDeckEditor;E.showSlide(1);await new Promise(r=>setTimeout(r,650));
    const mt=${METRIC_JS}; const s=E.liveSlides()[1]; const t=s.querySelector('.thu-title');
    const m=mt(t); const text=(t&&t.innerText||'').trim();
    const payload=await Promise.resolve(E.buildCopiedSlidePayload(1));
    return JSON.stringify({text, m, payload});})()`));
  check('M source title metric read', !!srcM.text && srcM.m.fs > 4, srcM.m);
  await nav(exUrl); await key('e');
  const m2e = JSON.parse(await ev(`(async()=>{const E=window.__lcDeckEditor; const mt=${METRIC_JS}; const rootOf=${TARGET_ROOT_JS};
    // Capture the original E slide 1 before any cross-theme page insertion shifts indices.
    E.showSlide(1); await new Promise(r=>setTimeout(r,650));
    const es=E.liveSlides()[1]; const h2=es.querySelector('h2')||es.querySelector('h1');
    const esText=(h2&&h2.innerText||'').trim(); const esM=mt(h2);
    const esPayload=E.buildCopiedSlidePayload(1);
    const src=${JSON.stringify(srcM)}; const p=JSON.parse(JSON.stringify(src.payload)); const n0=E.liveSlides().length;
    const sid=E.pasteSlidePayloadAsNewSlide(p); await new Promise(r=>setTimeout(r,600));
    const sl=E.liveSlides().find(s=>s.dataset.sid===sid); if(sl)E.showSlide(E.liveSlides().indexOf(sl)); await new Promise(r=>setTimeout(r,450));
    const st=sid?E.slideStoreBySid(sid):{}; const bs=st.blocks||[];
    const needle=src.text.replace(/\\s+/g,'').slice(0,10); const b=bs.find(x=>((x.text||'')+(x.content||'')).replace(/\\s+/g,'').includes(needle))||{};
    const tgt=mt(rootOf(sl,b));
    const normPayload=(()=>{try{return E.buildCopiedSlidePayload(E.liveSlides().findIndex(s=>s.dataset.sid===sid));}catch(_){return null;}})();
    return JSON.stringify({pagesDelta:E.liveSlides().length-n0, sid:!!sid, cls:sl&&sl.className, hasFrame:!!(sl&&sl.querySelector('.stage-frame')), pad:sl&&sl.style.padding, fit:sl&&sl.dataset.lcPageFit, zoom:sl&&sl.style.zoom, tgt, normPayload, normTitle:(sl&&sl.dataset.title)||'', esText, esM, esPayload});})()`));
  const m2eFont = fontOk(srcM.m, m2e.tgt);
  check('fixed->flow M title screen font ±15% / line-height / no-wrap', m2eFont.ok && m2e.pagesDelta === 1 && m2e.cls.includes('lc-imported-slide') && !m2e.hasFrame && m2e.pad === '0px' && m2e.fit === '1' && m2e.zoom === '', m2eFont);
  R.readings.m2e = { src: srcM.m, tgt: m2e.tgt, ratio: m2eFont.ratio, skeleton: { cls: m2e.cls, pad: m2e.pad, fit: m2e.fit, zoom: m2e.zoom } };

  // B) flow E slide 1 -> fixed-stage M normalized page.
  await nav(mtUrl); await key('e');
  const e2m = JSON.parse(await ev(`(async()=>{const E=window.__lcDeckEditor; const mt=${METRIC_JS}; const rootOf=${TARGET_ROOT_JS};
    const src=${JSON.stringify({payload: m2e.esPayload, text: m2e.esText, m: m2e.esM})};
    const p=JSON.parse(JSON.stringify(src.payload)); const n0=E.liveSlides().length;
    const sid=E.pasteSlidePayloadAsNewSlide(p); await new Promise(r=>setTimeout(r,600));
    const sl=E.liveSlides().find(s=>s.dataset.sid===sid); if(sl)E.showSlide(E.liveSlides().indexOf(sl)); await new Promise(r=>setTimeout(r,450));
    const st=sid?E.slideStoreBySid(sid):{}; const bs=st.blocks||[];
    const needle=src.text.replace(/\\s+/g,'').slice(0,10); const b=bs.find(x=>((x.text||'')+(x.content||'')).replace(/\\s+/g,'').includes(needle))||{};
    const tgt=mt(rootOf(sl,b));
    return JSON.stringify({pagesDelta:E.liveSlides().length-n0, sid:!!sid, cls:sl&&sl.className, hasFrame:!!(sl&&sl.querySelector('.stage-frame')), hasCanvas:!!(sl&&sl.querySelector('.stage-canvas')), tgt, title:sl&&sl.dataset.title, blocks:bs.length});})()`));
  const e2mFont = fontOk(m2e.esM, e2m.tgt);
  check('flow->fixed E h2 title screen font ±15% / line-height / single-line no-wrap', e2mFont.ok && e2m.pagesDelta === 1 && e2m.cls.includes('lc-imported-slide') && e2m.hasFrame && e2m.hasCanvas, e2mFont);
  R.readings.e2m = { src: m2e.esM, tgt: e2m.tgt, ratio: e2mFont.ratio, skeleton: { frame: e2m.hasFrame, canvas: e2m.hasCanvas } };

  // C) normalized E page -> fixed-stage M again (portable re-copy chain).
  const rec = JSON.parse(await ev(`(async()=>{const E=window.__lcDeckEditor; const mt=${METRIC_JS}; const rootOf=${TARGET_ROOT_JS};
    const src=${JSON.stringify({payload: m2e.normPayload, text: srcM.text, m: srcM.m, norm: m2e.tgt})};
    if(!src.payload) return JSON.stringify({missing:true});
    const p=JSON.parse(JSON.stringify(src.payload)); const n0=E.liveSlides().length;
    const sid=E.pasteSlidePayloadAsNewSlide(p); await new Promise(r=>setTimeout(r,600));
    const sl=E.liveSlides().find(s=>s.dataset.sid===sid); if(sl)E.showSlide(E.liveSlides().indexOf(sl)); await new Promise(r=>setTimeout(r,450));
    const st=sid?E.slideStoreBySid(sid):{}; const bs=st.blocks||[];
    const needle=src.text.replace(/\\s+/g,'').slice(0,10); const b=bs.find(x=>((x.text||'')+(x.content||'')).replace(/\\s+/g,'').includes(needle))||{};
    const tgt=mt(rootOf(sl,b));
    return JSON.stringify({pagesDelta:E.liveSlides().length-n0, sid:!!sid, cls:sl&&sl.className, hasFrame:!!(sl&&sl.querySelector('.stage-frame')), hasCanvas:!!(sl&&sl.querySelector('.stage-canvas')), tgt, blocks:bs.length, title:sl&&sl.dataset.title});})()`));
  const recFont = fontOk(srcM.m, rec.tgt);
  const recNormRatio = m2e.tgt.fs > 0 ? +(rec.tgt.fs / m2e.tgt.fs).toFixed(3) : 0;
  check('normalized E -> fixed M re-copy: original M title screen font ±15% / line-height / no-wrap', recFont.ok && Math.abs(recNormRatio - 1) <= 0.15 && rec.pagesDelta === 1 && rec.hasFrame && rec.hasCanvas, Object.assign({}, recFont, { recNormRatio }));
  R.readings.recopy = { src: srcM.m, normE: m2e.tgt, tgt: rec.tgt, ratioToSrc: recFont.ratio, ratioToNorm: recNormRatio };

  check('no page errors', errors.length === 0, errors.slice(0, 4));
  R.ok = R.checks.every((c) => c.ok);
} catch (e) { R.fatal = String(e && e.stack || e); R.ok = false; }
try { ws?.close(); } catch (_) {}
try { chrome.kill('SIGKILL'); } catch (_) {}
try { rmSync(profile, { recursive: true, force: true }); } catch (_) {}
if (outFile) writeFileSync(outFile, JSON.stringify(R, null, 2));
console.log(JSON.stringify(R, null, 2));
console.log('SUMMARY ' + R.checks.filter((c) => c.ok).length + '/' + R.checks.length + (R.ok ? ' OK' : ' FAIL'));
process.exit(R.ok ? 0 : 1);
