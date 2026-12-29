// Shared QA helpers for V3 browser tests (real Chrome via CDP, zero deps).
import { launch, newTab, sleep, BASE } from '../../web/tests/browser/cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));
export const SHOT_DIR = resolve(__dir, 'screenshots');
export { BASE, sleep };
mkdirSync(SHOT_DIR, { recursive: true });

export async function openBrowser(port = 9410) {
  const browser = launch({ port });
  await sleep(800);
  let cdp;
  for (let i = 0; i < 20; i++) {
    try { cdp = await newTab(port); break; } catch (e) { await sleep(300); }
  }
  if (!cdp) { browser.proc.kill('SIGKILL'); throw new Error('no cdp'); }
  cdp.clean = () => { try { cdp.ws.close(); } catch {} try { browser.proc.kill('SIGKILL'); } catch {} };
  return cdp;
}

export class Q {
  constructor(cdp, suite) {
    this.cdp = cdp;
    this.suite = suite;
    this.results = [];
    this.shots = [];
  }
  pass(name, ok, detail = '') {
    this.results.push({ suite: this.suite, name, ok: !!ok, detail: String(detail ?? '').slice(0, 600) });
    console.log(`${ok ? 'PASS' : 'FAIL'} · [${this.suite}] ${name}${detail ? ' · ' + String(detail).slice(0, 300) : ''}`);
    return !!ok;
  }
  eq(name, actual, expected, detail = '') {
    return this.pass(name, actual === expected, `${detail ? detail + ' · ' : ''}actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  }
  near(name, actual, expected, digits = 2) {
    const tol = 10 ** -digits;
    return this.pass(name, typeof actual === 'number' && Math.abs(actual - expected) < tol + 1e-9, `actual=${actual} expected=${expected}`);
  }
  async has(sel) { return this.cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`); }
  async text(sel = 'body') { return this.cdp.eval(`(document.querySelector(${JSON.stringify(sel)}) || document.body).innerText`); }
  async click(sel) {
    const ok = await this.cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
    if (!ok) console.log(`  (click miss: ${sel})`);
    await sleep(180);
    return ok;
  }
  async clickText(text, scope = 'button,a,.v3-link') {
    const ok = await this.cdp.eval(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(scope)})].find(x => (x.textContent || '').trim() === ${JSON.stringify(text)} || (x.textContent || '').includes(${JSON.stringify(text)}));
      if (!el) return false; el.click(); return true;
    })()`);
    if (!ok) console.log(`  (clickText miss: ${text})`);
    await sleep(180);
    return ok;
  }
  async fill(sel, value) {
    const ok = await this.cdp.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, ${JSON.stringify(String(value))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    if (!ok) console.log(`  (fill miss: ${sel})`);
    await sleep(120);
    return ok;
  }
  async select(sel, value) { return this.fill(sel, value); }
  async nav(path) {
    await this.cdp.navigate(BASE + path);
    await sleep(550);
  }
  async waitFor(fn, timeout = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (await this.cdp.eval(fn)) return true; } catch {}
      await sleep(120);
    }
    return false;
  }
  async waitText(part, timeout = 4000, scope = 'body') {
    return this.waitFor(`(document.querySelector(${JSON.stringify(scope)}) || document.body).innerText.includes(${JSON.stringify(part)})`, timeout);
  }
  async state(expr) {
    return this.cdp.eval(`(() => { const s = window.__v3.getState(); return ${expr}; })()`);
  }
  async act(name, payload) {
    return this.cdp.eval(`window.__v3.actions[${JSON.stringify(name)}](${JSON.stringify(payload || {})})`);
  }
  async reset() {
    await this.cdp.eval(`window.__v3.setIdentity('operator'); window.__v3.resetScenario()`);
    await sleep(300);
  }
  async shot(name) {
    const p = resolve(SHOT_DIR, name.endsWith('.png') ? name : name + '.png');
    await this.cdp.screenshot(p);
    this.shots.push(p);
    console.log(`  [shot] ${name}`);
    return p;
  }
  async closeDrawer(testid) {
    const sel = `[data-testid="${testid}"] button[aria-label="关闭"]`;
    if (await this.has(sel)) await this.click(sel);
    await sleep(250);
  }
  async openDemo() {
    if (!(await this.has('[data-testid="demo-drawer"]'))) await this.click('[data-testid="demo-control-btn"]');
    await this.waitFor(`!!document.querySelector('[data-testid="demo-drawer"]')`, 2500);
  }
  async closeDemo() {
    if (await this.has('[data-testid="demo-drawer"]')) {
      await this.cdp.eval(`(document.querySelector('[data-testid="demo-drawer"] button[aria-label="关闭"]')||{click(){}}).click()`);
      await sleep(250);
    }
  }
  async resetViaUI(scenario = null) {
    await this.openDemo();
    if (scenario) {
      await this.click(`[data-testid="scenario-${scenario}"]`);
      await sleep(300);
    }
    await this.click('[data-testid="demo-reset"]');
    await this.click('[data-testid="demo-reset-confirm"]');
    await sleep(400);
    await this.closeDemo();
  }
  errors() {
    const consoleErrs = this.cdp.console.filter((c) => c.type === 'error').map((c) => c.args);
    const logs = [...(this.cdp.logs || [])];
    return { consoleErrs, logs };
  }
  async badNetwork() {
    return this.cdp.eval(`performance.getEntriesByType('resource').map(r => r.name).filter(u => /\\/(api|v1|healthz)(\\/|$)/.test(new URL(u).pathname))`);
  }
  summary() {
    const failed = this.results.filter((r) => !r.ok);
    console.log(`\n== [${this.suite}] ${this.results.length - failed.length}/${this.results.length} PASS ==`);
    if (failed.length) for (const f of failed) console.log(` - FAIL: ${f.name} ${f.detail ? '· ' + f.detail : ''}`);
    return { total: this.results.length, passed: this.results.length - failed.length, failed };
  }
  async saveReport(file) {
    const s = this.summary();
    writeFileSync(resolve(__dir, file), JSON.stringify({ suite: this.suite, at: new Date().toISOString(), ...s, results: this.results, shots: this.shots }, null, 2));
    return s;
  }
}
