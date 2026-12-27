// Minimal Chrome DevTools Protocol driver (zero external deps; Node >= 22 global WebSocket).
// Reusable QA helper for driving the Token Factory SPA in a real headless Chrome.
// Usage: node cdp.mjs <run.mjs>   (see run-m0.mjs / run-m1.mjs for examples)
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.TF_BASE || 'http://localhost:18080';

// ---------- process helpers ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function launch({ port = 9222, profile = null } = {}) {
  const dir = profile || mkdtempSync(join(tmpdir(), 'tf-browser-qa-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--no-sandbox', '--window-size=1440,900',
    `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`,
    '--remote-allow-origins=*',
    '--disable-background-networking', '--disable-extensions',
    'about:blank',
  ];
  const proc = spawn(CHROME, args, { stdio: 'ignore' });
  return { proc, dir, port };
}

async function getJson(url) {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(250);
  }
  throw new Error('CDP target not reachable: ' + url);
}

// ---------- CDP client ----------
export class CDP {
  constructor(tab) {
    this.ws = new WebSocket(tab.webSocketDebuggerUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = { console: [], network: [], log: [] };
    this.console = [];
    this.network = [];
    this.logs = [];
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.consoleAPICalled') {
        const args = (msg.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
        const type = msg.params.type;
        this.console.push({ type, args });
      } else if (msg.method === 'Network.responseReceived') {
        const r = msg.params.response;
        if (r.url.includes('/api/')) this.network.push({ url: r.url, status: r.status, mimeType: r.mimeType });
      } else if (msg.method === 'Log.entryAdded') {
        const e = msg.params.entry;
        if (e.level === 'error') this.logs.push(`${e.source}: ${e.text}`);
      }
    };
  }

  async send(method, params = {}) {
    await this.ready;
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async enable() {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Network.enable');
    await this.send('Log.enable');
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await this.waitLoad();
  }

  async waitLoad(timeout = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const r = await this.eval(`document.readyState`);
      if (r === 'complete') return;
      await sleep(150);
    }
  }

  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  }

  async text() {
    return this.eval('document.body.innerText');
  }

  async html(sel) {
    return this.eval(`document.querySelector(${JSON.stringify(sel)})?.innerHTML || ''`);
  }

  async screenshot(path) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path, Buffer.from(r.data, 'base64'));
    return path;
  }

  // Set an input value the React way (native setter + input event).
  async fill(sel, value) {
    const v = JSON.stringify(value);
    return this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) throw new Error('no element: ' + ${JSON.stringify(sel)});
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${v});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    })()`);
  }

  async click(sel) {
    return this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return false;
      el.click();
      return true;
    })()`);
  }

  // Click a nav item by its title (Chinese label).
  async clickNav(title) {
    const t = JSON.stringify(title);
    return this.eval(`(() => {
      const btns = [...document.querySelectorAll('.nav-item, .fs, .tabs button, .tl a, button')];
      const b = btns.find(x => (x.title || x.textContent || '').trim() === ${t});
      if (!b) return false;
      b.click();
      return true;
    })()`);
  }

  async clickText(text) {
    const t = JSON.stringify(text);
    return this.eval(`(() => {
      const all = [...document.querySelectorAll('button,a,.btn')];
      const b = all.find(x => (x.textContent || '').trim() === ${t});
      if (!b) return false;
      b.click();
      return true;
    })()`);
  }

  async clickByTextPart(part) {
    const p = JSON.stringify(part);
    return this.eval(`(() => {
      const all = [...document.querySelectorAll('button,a,.btn')];
      const b = all.find(x => (x.textContent || '').includes(${p}));
      if (!b) return false;
      b.click();
      return true;
    })()`);
  }
}

export async function newTab(port = 9222) {
  const list = await getJson(`http://127.0.0.1:${port}/json/list`);
  const t = list.find(x => x.type === 'page');
  const cdp = new CDP(t);
  await cdp.enable();
  await cdp.navigate(BASE + '/');
  await sleep(500);
  return cdp;
}

export { sleep, BASE };