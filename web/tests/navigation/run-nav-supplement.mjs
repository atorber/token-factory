// 补充复验：帮助/流程入口（图标按钮 title/aria）、字段默认隐藏、保留业务词、文案命中分类与产能页残留内部话术取证。
import { launch, newPage, setToken, hardNavigate, waitAppReady, clearDiagnostics, diagnosticsOf, pageInfo, screenshotJpeg, ensureDir, sleep, scanCopy, BASE } from './lib.mjs';
import { ROLES, mintJwt, claimsFor } from './roles.mjs';
import { loadNavModule, REPO_DIR } from './manifest.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE_URL = process.env.TF_BASE || BASE;
const SHOTS = process.env.TF_SHOTS || join(REPO_DIR, 'docs/v2/acceptance/navigation/screenshots');
const OUT = process.env.TF_OUT || '/tmp/tf-v2-navqa-supplement.json';
const A = [];
const assert = (id, pass, detail = '') => { A.push({ id, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} | ${detail}`); };
const shots = [];
const shot = async (cdp, name) => { if (shots.some(s => s.name === name)) return; await screenshotJpeg(cdp, join(SHOTS, name), 72); shots.push({ name }); };
const roleOf = (k) => ROLES.find(r => r.key === k);
const scanPage = async (cdp) => cdp.eval(`(() => { const main=document.querySelector('main.content, .content')||document.body; const attrs=[]; for(const el of document.querySelectorAll('[title],[aria-label],[placeholder]')){ for(const a of ['title','aria-label','placeholder']){ const v=el.getAttribute(a); if(v && v.trim()) attrs.push(v.trim()); } } return { main:(main.innerText||'').trim(), attrs: attrs.join('\\n'), full: document.body.innerText || '' }; })()`);

async function main() {
  ensureDir(SHOTS);
  const nav = await loadNavModule();
  const { proc, port } = launch({ port: 9498 });
  const res = { checks: A, copy: {}, screenshots: shots };
  try {
    const cdp = await newPage(port, BASE_URL);
    await sleep(500);
    const login = async (rk) => { await setToken(cdp, roleOf(rk)); await hardNavigate(cdp, BASE_URL + '/'); await waitAppReady(cdp); await sleep(450); };

    // 1) 帮助入口（浅色版图标按钮仅 aria-label/title=帮助）→ 流程演示
    await login('admin');
    const helpClicked = await cdp.eval(`(() => { const b=[...document.querySelectorAll('header button, .top button')].find(x => /帮助/.test((x.title||'')+' '+(x.getAttribute('aria-label')||'')+' '+(x.textContent||''))); if(!b) return false; b.click(); return true; })()`);
    await sleep(300);
    const helpText = await cdp.eval(`document.querySelector('.help-pop')?.innerText || ''`);
    await shot(cdp, 'help-menu-demo.jpg');
    assert('SUP-FLOW-2', helpClicked && helpText.includes('流程演示'), `点击帮助按钮=${helpClicked} 菜单=${helpText.replace(/\s+/g, ' ').slice(0, 100)}`);
    const flowClicked = await cdp.eval(`(() => { const b=[...document.querySelectorAll('.help-pop button, .help-pop [role="menuitem"]')].find(x => (x.textContent||'').includes('流程演示')); if(!b) return false; b.click(); return true; })()`);
    await sleep(600);
    const flowInfo = await pageInfo(cdp);
    const flowDiag = diagnosticsOf(cdp);
    const flowHits = scanCopy(flowInfo.bodyText || flowInfo.mainText);
    await shot(cdp, 'help-flow-demo.jpg');
    assert('SUP-FLOW-3/4', flowClicked && flowInfo.pathname === nav.FLOW_PATH && flowInfo.textLen > 100 && flowDiag.httpErrors.length === 0 && flowDiag.exceptions.length === 0 && flowHits.length === 0,
      `path=${flowInfo.pathname} title=${flowInfo.title} textLen=${flowInfo.textLen} hits=${JSON.stringify(flowHits.slice(0, 3))}`);
    const stepOk = await cdp.eval(`(() => { const b=[...document.querySelectorAll('main .card, .content .card')].find(x => x.style && x.style.cursor === 'pointer' && ((x.textContent||'').includes('算力资源接入') || (x.textContent||'').includes('算力接入'))); if(!b) return false; b.click(); return true; })()`);
    await sleep(500);
    const stepInfo = await pageInfo(cdp);
    assert('SUP-FLOW-5', stepOk && stepInfo.pathname === '/compute/cluster' && !stepInfo.mainText.includes('当前权限无法访问'),
      `步骤跳转 ${stepInfo.pathname} crumb=${stepInfo.crumb}`);

    // 2) 字段边界：finance 账户页默认全部隐藏（无切换开关，既有实现保持）；m4 利润页勾选后显示（FIELD-2 已验）
    await login('finance');
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m3-account'));
    await waitAppReady(cdp); await sleep(550);
    const accInfo = await pageInfo(cdp);
    const accDiag = diagnosticsOf(cdp);
    const hiddenN = (accInfo.mainText.match(/已隐藏/g) || []).length;
    const checkboxes = await cdp.eval(`document.querySelectorAll('main.content input[type=checkbox], .content input[type=checkbox]').length`);
    assert('SUP-FIELD-1', hiddenN > 0 && accInfo.pathname === nav.pathOfRoute('m3-account') && accDiag.httpErrors.length === 0,
      `finance 账户页默认受限字段隐藏数=${hiddenN}；页面金额切换开关数=${checkboxes}（f42c315 已补显示金额开关，默认隐藏；D4 定向复验 toggle）`);
    res.field = { hiddenN, checkboxes };

    // 3) 保留真实业务词：供应页「交付与费用」内部 Tab 保留「交付批次」
    await login('planner');
    await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m1-supply'));
    await waitAppReady(cdp); await sleep(550);
    const tabs = await cdp.eval(`[...document.querySelectorAll('main .tabs button, .content .tabs button')].map(b => (b.textContent||'').trim())`);
    await cdp.eval(`(() => { const b=[...document.querySelectorAll('main .tabs button, .content .tabs button')].find(x => /交付与费用/.test(x.textContent||'')); b?.click(); })()`);
    await sleep(350);
    const supInfo = await pageInfo(cdp);
    const hasDeliveryBatch = /交付批次/.test(supInfo.mainText);
    await shot(cdp, 'key-supply-delivery-batch.jpg');
    assert('SUP-COPY-KEEP', hasDeliveryBatch && /模拟|试租|演示/.test(supInfo.mainText),
      `供应页 tabs=${JSON.stringify(tabs)} 含交付批次=${hasDeliveryBatch}`);

    // 4) 文案审计分类：容量台账页内部技术话术残留（真缺陷）+ identity 授权数据/API 文档白名单
    const scanCapacity = async (rk) => {
      await login(rk); await clearDiagnostics(cdp);
      await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('m2-capacity'));
      await waitAppReady(cdp); await sleep(700);
      const hits = [];
      const collect = async (label) => {
        const t = await scanPage(cdp);
        for (const h of [...scanCopy(t.main), ...scanCopy(t.attrs)]) hits.push({ ...h, label });
      };
      await collect('产能台账-产线明细');
      // 变化趋势
      await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].find(x => (x.textContent||'').trim() === '变化趋势'); b?.click(); })()`);
      await sleep(450); await collect('产能台账-变化趋势');
      // 详情抽屉
      await cdp.eval(`(() => { const b=[...document.querySelectorAll('.tabs[aria-label="产能台账视图"] [role="tab"]')].find(x => (x.textContent||'').trim() === '产线明细'); b?.click(); })()`);
      await sleep(350);
      await cdp.eval(`document.querySelector('.cap-table tbody tr .cap-actions button.link')?.click()`);
      await sleep(400); await collect('产能台账-详情抽屉');
      await cdp.eval(`document.querySelector('.drawer .drawer-h .mx')?.click()`);
      await sleep(200);
      // 锁定产能弹窗
      await cdp.eval(`(() => { const b=[...document.querySelectorAll('main.content button, .content button')].find(x => /锁定产能/.test(x.textContent||'') && x.classList.contains('pri')); b?.click(); })()`);
      await sleep(350); await collect('产能台账-锁定弹窗');
      await cdp.eval(`document.querySelector('.mask .modal .modal-h .mx')?.click()`);
      await sleep(200);
      return hits;
    };
    const capHits = await scanCapacity('planner');
    const capUniq = [...new Map(capHits.map(h => [h.rule + '|' + h.match, h])).values()];
    res.copy.capacityHits = capUniq.map(h => ({ rule: h.rule, match: h.match, context: h.context, label: h.label }));
    assert('SUP-COPY-CAPACITY-CLEAN', capUniq.length === 0,
      `产能台账页面/抽屉/弹窗内部技术话术命中=${capUniq.length} 项（期望 0）: ${JSON.stringify(capUniq.slice(0, 8).map(h => h.label + ':' + h.match))}`);
    // identity-roles 授权数据仅出现动作编码（授权管理必要标识），不视为文案缺陷
    await login('admin'); await clearDiagnostics(cdp);
    await hardNavigate(cdp, BASE_URL + nav.pathOfRoute('identity-roles'));
    await waitAppReady(cdp); await sleep(600);
    const idText = await stdEval(cdp);
    const idHits = scanCopy(idText.main);
    res.copy.identityRoleHits = [...new Set(idHits.map(h => h.rule + ':' + h.match))];
    assert('SUP-COPY-IDENTITY-ALLOWLIST', idHits.every(h => h.rule === 'action'),
      `角色与授权页命中 ${idHits.length}（全部为授权动作编码数据，属鉴权管理必要标识）: ${JSON.stringify([...new Set(idHits.map(h => h.match))].slice(0, 6))}`);
    try { cdp.ws.close(); } catch {}
  } finally { try { proc.kill(); } catch {} }
  function stdEval(cdp) { return scanPage(cdp); }
  const summary = { total: A.length, passed: A.filter(x => x.pass).length, failed: A.filter(x => !x.pass).length };
  res.summary = summary;
  writeFileSync(OUT, JSON.stringify(res, null, 2));
  console.log('SUPPLEMENT SUMMARY', JSON.stringify(summary), 'shots', shots.length);
}
main().catch(e => { console.error(e); process.exit(1); });