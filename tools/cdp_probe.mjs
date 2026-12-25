#!/usr/bin/env node
// Minimal Chrome DevTools Protocol driver — no npm deps (Node 22 global WebSocket).
// Used to drive the LongCarve editor in headless Chrome: press keys, click, eval,
// and capture screenshots, so editor UX can be verified without Playwright.
//
// Usage:
//   node cdp_probe.mjs <url> <out-prefix> [steps.json]
// steps.json: [{"key":"e"},{"eval":"..."},{"wait":500},{"shot":"edit"},{"click":"[data-x]"}]
// Each step object supports ONE of: key, eval, wait, shot, click, mouse.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const [url, outPrefix, stepsFile] = process.argv.slice(2);
if (!url || !outPrefix) { console.error('usage: cdp_probe.mjs <url> <out-prefix> [steps.json]'); process.exit(2); }
const steps = stepsFile ? JSON.parse(readFileSync(stepsFile, 'utf8')) : [
  { wait: 2500 }, { shot: 'present' }, { key: 'e' }, { wait: 1200 }, { shot: 'edit' },
];

const profile = mkdtempSync(join(tmpdir(), 'lc-cdp-'));
const port = 9000 + Math.floor(Math.random() * 1000);
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--no-default-browser-check', '--allow-file-access-from-files',
  `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`,
  '--window-size=1600,900', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function targets() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json`);
      const j = await r.json();
      const page = j.find((t) => t.type === 'page');
      if (page) return page;
    } catch (_) {}
    await sleep(150);
  }
  throw new Error('chrome devtools not reachable');
}

let id = 0;
const pending = new Map();
let ws;
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}

const errors = [];
async function main() {
  const page = await targets();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
      else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push('CONSOLE ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };
  await send('Runtime.enable');
  await send('Page.enable');
  if (process.env.CDP_CLIP === '1') {
    // Grant async clipboard read/write for this profile (used by the clipboard probes).
    try {
      await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await send('Browser.setPermission', { permission: { name: 'clipboard-read' }, setting: 'granted' });
      await send('Browser.setPermission', { permission: { name: 'clipboard-write' }, setting: 'granted' });
    } catch (e) { console.log('[clip-grant]', e.message); }
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(1800);

  for (const st of steps) {
    if (st.wait) await sleep(st.wait);
    if (st.eval) {
      const r = await send('Runtime.evaluate', { expression: st.eval, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) console.log('[eval error]', r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      else if (st.print) console.log('[eval]', JSON.stringify(r.result?.value).slice(0, 4000));
    }
    if (st.click) {
      const rect = await send('Runtime.evaluate', {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(st.click)}); if (!el) return null; const r = el.getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2}; })()`,
        returnByValue: true,
      });
      const p = rect.result?.value;
      if (!p) { console.log('[click miss]', st.click); continue; }
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await sleep(250);
    }
    if (st.key) {
      const key = st.key;
      const code = /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : key;
      const vk = key.length === 1 ? key.toUpperCase().charCodeAt(0) : ({ Enter: 13, Escape: 27, ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, ArrowUp: 38, Delete: 46, Backspace: 8, ' ': 32 }[key] || 0);
      const mods = (st.modifiers || 0);
      const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
      if (key.length === 1) await send('Input.dispatchKeyEvent', { type: 'char', ...base, text: key });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(120);
    }
    if (st.mouse) {
      const [type, x, y] = st.mouse;
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(120);
    }
    if (st.shot) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(`${outPrefix}-${st.shot}.png`, Buffer.from(r.data, 'base64'));
      console.log('[shot]', `${outPrefix}-${st.shot}.png`);
    }
  }
  if (errors.length) console.log('[page errors]', errors.slice(0, 20).join('\n'));
  else console.log('[page errors] none');
}
main().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; })
  .finally(() => {
    try { ws?.close(); } catch (_) {}
    try { chrome.kill('SIGKILL'); } catch (_) {}
    // Each run creates a fresh ~10-30 MB Chrome profile under tmpdir; leaving hundreds behind
    // fills the disk on long-running cron loops. Remove it unless explicitly debugging.
    if (process.env.CDP_KEEP_PROFILE !== '1') { try { rmSync(profile, { recursive: true, force: true }); } catch (_) {} }
    process.exit(process.exitCode || 0);
  });