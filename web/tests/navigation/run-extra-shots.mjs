// 补充代表页/统一弹窗表单样式截图与断言（只读；在隔离服务上运行）。
import { launch, newPage, setToken, hardNavigate, waitAppReady, clearDiagnostics, diagnosticsOf, pageInfo, screenshotJpeg, ensureDir, sleep, clickEntry, BASE } from './lib.mjs';
import { ROLES } from './roles.mjs';
import { loadNavModule, REPO_DIR } from './manifest.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_URL = process.env.TF_BASE || BASE;
const SHOTS = process.env.TF_SHOTS || join(REPO_DIR, 'docs/v2/acceptance/navigation/screenshots');
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-extra.json';
const A = [];
const assert = (id, pass, detail = '') => { A.push({ id, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`); };
const shots = [];
const shot = async (cdp, name) => { if (shots.some(s => s.name === name)) return; await screenshotJpeg(cdp, join(SHOTS, name), 72); shots.push({ name }); };
const roleOf = (k) => ROLES.find(r => r.key === k);

async function main() {
  ensureDir(SHOTS);
  const nav = await loadNavModule();
  const { proc, port } = launch({ port: 9497 });
  try {
    const cdp = await newPage(port, BASE_URL);
    await sleep(600);
    const login = async (k) => {
      await setToken(cdp, roleOf(k));
      await hardNavigate(cdp, BASE_URL + '/');
      await waitAppReady(cdp); await sleep(400);
    };
    const go = async (k, routeId, name) => {
      await login(k); await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute(routeId));
      await waitAppReady(cdp); await sleep(700);
      const info = await pageInfo(cdp); const diag = diagnosticsOf(cdp);
      await shot(cdp, name);
      assert(`SHOT-${name}`, info.textLen > 80 && diag.httpErrors.length === 0 && diag.exceptions.length === 0,
        `path=${info.pathname} crumb=${info.crumb} textLen=${info.textLen} http=${JSON.stringify(diag.httpErrors)}`);
    };
    await go('admin', 'res-cluster', 'key-resource-cluster.jpg');
    await go('admin', 'model-list', 'key-model-repo.jpg');
    await go('planner', 'm2-requirement', 'key-business-requirement.jpg');
    await go('ops', 'm3-batch', 'key-dispatch-batch.jpg');
    await go('admin', 'identity-audit', 'key-system-audit.jpg');
    // 统一弹窗/表单：身份页「角色与授权」新增授权弹窗
    await login('admin');
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('identity-roles'));
    await waitAppReady(cdp); await sleep(600);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('button')].find(x => /新增授权/.test(x.textContent||'')); b?.click(); })()`);
    await sleep(400);
    const modal = await cdp.eval(`(() => {
      const m=document.querySelector('.mask .modal'); if(!m) return null;
      const s=getComputedStyle(m);
      const inp=m.querySelector('input'); const sel=m.querySelector('select'); const btn=m.querySelector('.btn.pri');
      const bs=btn?getComputedStyle(btn):null; const is=inp?getComputedStyle(inp):null; const ss=sel?getComputedStyle(sel):null;
      return { title: m.querySelector('.modal-h .mt')?.textContent||'', bg:s.backgroundColor, radius:s.borderRadius, shadow:s.boxShadow,
        inputH: inp?Math.round(inp.getBoundingClientRect().height):0, inputRadius:is?.borderRadius||'', inputBg:is?.backgroundColor||'',
        selectH: sel?Math.round(sel.getBoundingClientRect().height):0, selectRadius:ss?.borderRadius||'',
        btnBg:bs?.backgroundColor||'', btnColor:bs?.color||'', btnRadius:bs?.borderRadius||'',
        text:(m.innerText||'').replace(/\s+/g,' ').slice(0,200) };
    })()`);
    await shot(cdp, 'modal-unified.jpg');
    assert('MODAL-1-unified', !!modal && modal.bg === 'rgb(255, 255, 255)' && parseFloat(modal.radius) >= 8 && /rgb\(31, 107, 255\)/.test(modal.btnBg || '') && modal.inputRadius === modal.selectRadius && parseFloat(modal.inputRadius || '0') >= 6 && parseFloat(modal.btnRadius || '0') >= 6 && modal.inputH === modal.selectH,
      JSON.stringify(modal).slice(0, 300));
    try { cdp.ws.close(); } catch {}
  } finally { try { proc.kill(); } catch {} }
  const summary = { total: A.length, passed: A.filter(x => x.pass).length, failed: A.filter(x => !x.pass).length };
  writeFileSync(OUT, JSON.stringify({ base: BASE_URL, assertions: A, screenshots: shots, summary }, null, 2));
  console.log('EXTRA SUMMARY', JSON.stringify(summary), 'shots', shots.length);
}
main().catch(e => { console.error(e); process.exit(1); });