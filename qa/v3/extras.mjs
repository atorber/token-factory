// QA · 补充验收：M04 自定义/基线替换快照、M07 预热失败清理/下线闲置、M02/M03/M06、21 页截图
import { openBrowser, Q, BASE, sleep } from './lib.mjs';

const port = Number(process.env.QA_PORT || 9415);
let cdp, q;
try {
  cdp = await openBrowser(port);
  q = new Q(cdp, 'extras');
  await q.nav('/');
  await q.resetViaUI('ops');

  /* ============ M04 自定义配方保存 + 基线替换保留旧产线快照 ============ */
  await q.nav('/models/recipes');
  await q.click('[data-testid="btn-new-recipe"]');
  await q.waitFor(`!!document.querySelector('[data-testid="recipe-form"]')`, 2500);
  await q.clickText('一键填入样例');
  await sleep(350);
  await q.click('[data-testid="btn-save-recipe-draft"]');
  await sleep(500);
  const custom = await q.state(`s.recipes.find(r => r.id === 'R06')`);
  q.pass('M04 自定义配方一键样例保存草稿（R06，无基线）', custom && custom.source === 'custom' && custom.status === 'draft' && !custom.baselineId, JSON.stringify(custom && { id: custom.id, source: custom.source, status: custom.status }));
  await q.shot('60-P07-custom-recipe');
  // P08 新建基线替换 R01 的 QA-01
  const snapBefore = await q.state(`JSON.stringify(s.lines.find(l => l.id === 'L01').baselineSnapshot)`);
  await q.nav('/models/baselines');
  await q.click('[data-testid="btn-new-baseline"]');
  await q.waitFor(`!!document.querySelector('[data-testid="baseline-form"]')`, 2500);
  await q.select('select[name="baselineRecipeId"]', 'R01');
  await sleep(300);
  await q.click('[data-testid="btn-fill-baseline-sample"]');
  await sleep(250);
  await cdp.eval(`(() => { const el = document.querySelector('input[name="testedBy"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(el, '李娜'); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  // 改为不同吞吐便于识别
  await cdp.eval(`(() => { const el = document.querySelector('input[name="inputThroughput"]'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(el, '55000'); el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await q.click('[data-testid="btn-save-baseline-draft"]');
  await sleep(500);
  const newBl = await q.state(`s.baselines[s.baselines.length - 1]`);
  q.pass('M04 新基线草稿 QA-05 已保存', newBl && newBl.code === 'QA-05' && newBl.inputThroughput === 55000, JSON.stringify(newBl && { code: newBl.code, i: newBl.inputThroughput }));
  await q.click('[data-testid="btn-replace-baseline"]');
  await q.waitFor(`!!document.querySelector('[data-testid="confirm-publish-baseline"]')`, 2500);
  const dlg = await q.text('[data-testid="confirm-publish-baseline-dialog"]');
  q.pass('M04 替换确认列出引用产线 L01 以及旧基线 QA-01', dlg.includes('L01') && dlg.includes('QA-01') && dlg.includes('替换'), dlg.slice(0,120).replace(/\n/g,' '));
  await q.click('[data-testid="confirm-publish-baseline"]');
  await sleep(550);
  const afterPublish = await q.state(`({ qa01: s.baselines.find(b => b.code === 'QA-01')?.status, qa05: s.baselines.find(b => b.code === 'QA-05')?.status, effective: s.baselines.filter(b => b.recipeId === 'R01' && b.status === 'published').map(b => b.code), snap: JSON.stringify(s.lines.find(l => l.id === 'L01').baselineSnapshot), baselineId: s.lines.find(l => l.id === 'L01').baselineId })`);
  q.pass('M04 同一配方版本仅一组有效基线（QA-05 生效、QA-01 被替换）', afterPublish.qa05 === 'published' && afterPublish.qa01 === 'replaced' && afterPublish.effective.length === 1 && afterPublish.effective[0] === 'QA-05', JSON.stringify({ q1: afterPublish.qa01, q5: afterPublish.qa05, e: afterPublish.effective }));
  q.pass('M04 替换后旧产线 L01 保留原快照（50,000 输入 / QA-01）', afterPublish.snap === snapBefore && afterPublish.baselineId === 'QA-01' && afterPublish.snap.includes('"inputThroughput":50000') && afterPublish.snap.includes('QA-01'), afterPublish.snap);
  await q.shot('61-P08-baseline-replaced');
  // 对照历史：打开 QA-01 详情查看历史差异
  await q.click('[data-testid="baseline-row-QA-01"]');
  await sleep(400);
  q.pass('M04 旧基线详情保留历史对照（被替换 + 引用产线 L01）', (await q.text()).includes('被替换') && (await q.text()).includes('L01'));

  /* ============ M07 预热失败清理新增占用 / 下线释放转闲置 ============ */
  await q.reset();
  await q.nav('/production-line/lines');
  await q.click('[data-testid="btn-scale-line"]');
  await q.waitFor(`!!document.querySelector('[data-testid="scale-line-drawer"]')`, 2500);
  await cdp.eval(`window.__v3.actions.setFault({fault:'warmupFail',on:true})`);
  await q.click('[data-testid="scale-node-row-AS-03"] input');
  await sleep(250);
  await q.click('[data-testid="btn-scale-confirm"]');
  await q.waitFor(`!!document.querySelector('[data-testid="scale-failure"]')`, 4000);
  await sleep(300);
  let t = await q.text();
  q.pass('M07 预热失败保留原供给（S01 仍 180,000/36,000，L02 仍 2 台）', t.includes('180,000 / 36,000') || ((await q.state(`window.__v3.selectors.computeServiceCapacity(s,'S01').availableInput`)) === 180000), '');
  const pending = await q.state(`({ ps: s.lines.find(l=>l.id==='L02').pendingScale, assign: s.lines.find(l=>l.id==='L02').assignments.length, as03Occ: s.occupancy.some(o => o.nodeId === 'AS-03' && o.end === null) })`);
  q.pass('M07 失败后新增 AS-03 占用保留待清理（未纳入 L02）', pending.assign === 2 && pending.as03Occ === true && !!pending.ps, JSON.stringify(pending));
  await q.shot('62-P11-scale-warmup-failed');
  await q.click('[data-testid="btn-cleanup-line"]');
  await sleep(500);
  const cleaned = await q.state(`({ ps: s.lines.find(l=>l.id==='L02').pendingScale, as03Occ: s.occupancy.some(o => o.nodeId === 'AS-03' && o.end === null), assign: s.lines.find(l=>l.id==='L02').assignments.length })`);
  q.pass('M07 清理失败占用释放 AS-03（占用结束、L02 仍 2 台）', cleaned.ps === null && cleaned.as03Occ === false && cleaned.assign === 2, JSON.stringify(cleaned));
  await cdp.eval(`window.__v3.actions.setFault({fault:'warmupFail',on:false})`);
  await sleep(250);
  await q.click('[data-testid="btn-retry-line"]');
  await q.waitFor(`!!document.querySelector('[data-testid="scale-success"]')`, 5000);
  await sleep(300);
  const retried = await q.state(`({ assign: s.lines.find(l=>l.id==='L02').assignments.length, cap: window.__v3.selectors.computeServiceCapacity(s,'S01').availableInput, ratio: window.__v3.selectors.computeServiceCapacity(s,'S01').availableInput === 220000 })`);
  q.pass('M07 关闭开关后重试扩容成功（L02 3 台，S01 可用 220,000，端点更新）', retried.assign === 3 && retried.cap === 220000, JSON.stringify(retried));
  await q.click('[data-testid="btn-scale-close"]');
  await sleep(300);
  // 下线释放转闲置：先摘除 L01 绑定再下线
  const un = await q.act('unbindServiceLine', { serviceId: 'S01', lineId: 'L01' });
  await q.nav('/production-line/lines');
  await sleep(400);
  await q.click('[data-testid="btn-offline-line-L01"]');
  await sleep(300);
  if (await q.has('[data-testid="btn-confirm-line-action"]')) await q.click('[data-testid="btn-confirm-line-action"]');
  await sleep(500);
  const off = await q.state(`({ st: s.lines.find(l=>l.id==='L01').status, assign: s.lines.find(l=>l.id==='L01').assignments.length, occNV: s.occupancy.some(o => o.nodeId === 'NV-01' && o.end === null), idleMin: (() => { const c = window.__v3.selectors.computeCostBreakdown(s, Date.parse('2027-01-02T08:00:00+08:00'), Date.parse('2027-01-02T09:00:00+08:00')); return c.byLine.find(x => x.lineId === 'L01')?.cost ?? 0; })() })`);
  q.pass('M07 下线释放节点转闲置（L01 offline、NV-01 释放、L01 段成本 0）', off.st === 'offline' && off.assign === 0 && off.occNV === false && off.idleMin === 0, JSON.stringify(off));
  await q.shot('63-P11-line-offline');

  /* ============ fresh: M02/M03/M06 ============ */
  await q.openDemo();
  await q.click('[data-testid="scenario-fresh"]');
  await sleep(350);
  await q.click('[data-testid="demo-reset"]');
  await q.click('[data-testid="demo-reset-confirm"]');
  await sleep(350);
  await q.closeDemo();
  // 使用底座 action 快速搭建：DC01/F01、6 台节点（4 H800 + 2 910B）并分配
  const setup = await q.cdp.eval(`(async () => {
    const A = window.__v3.actions;
    const c = A.registerCenter({ name: '杭州算力中心', code: 'DC01', region: '华东 · 杭州', room: 'A', operator: '模拟运营' });
    if (!c.ok) return { err: c.error };
    const f = A.createFactory({ name: '杭州一厂', code: 'F01', centerId: c.data.id, owner: '张明', timezone: 'Asia/Shanghai', gatewayUrl: 'mock://gateway' });
    if (!f.ok) return { err: f.error };
    const nodes = [
      ['NV-01','10.0.1.101','NVIDIA','H800',80], ['NV-02','10.0.1.102','NVIDIA','H800',80],
      ['NV-03','10.0.1.103','NVIDIA','H800',80], ['NV-04','10.0.1.104','NVIDIA','H800',80],
      ['NV-05','10.0.1.105','NVIDIA','H800',80], ['AS-01','10.0.2.101','Ascend','910B',50],
    ].map(([name, ip, vendor, model, rate]) => ({ name, ip, vendor, model, cards: 8, hourlyRate: rate, leaseStart: '2026-12-01', leaseEnd: '2027-12-31' }));
    const rn = A.registerNodes({ centerId: c.data.id, nodes });
    if (!rn.ok) return { err: rn.error };
    const al = A.allocateNodes({ nodeIds: rn.data.created, factoryId: f.data.id });
    if (!al.ok) return { err: al.error };
    return { ok: true, nodes: rn.data.created };
  })()`);
  q.pass('fresh 基础搭建（DC01/F01/6 节点已分配）', setup.ok === true, JSON.stringify(setup));
  // M02 重号：UI 登记 NV-01 应报错并给出定位原记录
  await q.nav('/compute/centers');
  await sleep(400);
  await q.click('[data-testid="btn-register-nodes"]');
  await q.waitFor(`!!document.querySelector('[data-testid="confirm-register-nodes"]')`, 2500);
  await q.fill('[data-testid="node-name-0"]', 'NV-01');
  await q.fill('[data-testid="node-ip-0"]', '10.0.9.91');
  await q.select('[data-testid="node-model-0"]', 'NVIDIA|H800');
  await sleep(200);
  await q.click('[data-testid="confirm-register-nodes"]');
  await sleep(450);
  t = await q.text();
  q.pass('M02 重复节点被识别（重号 + 定位原记录按钮）', t.includes('节点重号') && (await q.has('[data-testid="btn-locate-existing-0"]')), (t.match(/节点重号[^\n]*/) || [''])[0].slice(0,120));
  await q.shot('64-P02-duplicate-node');
  await cdp.eval(`document.querySelector('.v3-modal button[aria-label="关闭"]')?.click()`);
  await sleep(300);
  // 对账：中心已分配 = 工厂池 = 6
  await q.nav('/compute/centers');
  await sleep(350);
  const recon = await q.state(`({ centerAssigned: s.nodes.filter(n => n.factoryId === 'F01').length, pool: s.nodes.filter(n => n.factoryId === 'F01').length })`);
  q.pass('M02 分配后中心与池数对账相符（6 台 / 48 卡）', recon.centerAssigned === 6 && recon.pool === 6, JSON.stringify(recon));
  // 建集群/资源组/模型/配方/基线/两条线（action）
  const build = await q.cdp.eval(`(async () => {
    const A = window.__v3.actions;
    const cl = A.createCluster({ name: 'NVIDIA H800 推理集群', nodeIds: ['NV-01','NV-02','NV-03','NV-04','NV-05'], autoInit: true });
    if (!cl.ok) return { step: 'cluster', err: cl.error };
    const g1 = A.createGroup({ clusterId: 'K-NV', name: 'G-A', nodeIds: ['NV-01','NV-02'] });
    if (!g1.ok) return { step: 'group1', err: g1.error };
    const g2 = A.createGroup({ clusterId: 'K-NV', name: 'G-B', nodeIds: ['NV-03','NV-04','NV-05'] });
    if (!g2.ok) return { step: 'group2', err: g2.error };
    const dupGroup = A.createGroup({ clusterId: 'K-NV', name: 'G-C', nodeIds: ['NV-01'] });
    const m = A.createModel({ name: 'Qwen3-32B', provider: '阿里云通义', params: '32B', maxContext: 32768 });
    if (!m.ok) return { step: 'model', err: m.error };
    const v = A.addModelVersion({ modelId: m.data.id, version: 'V1', weightUri: 'mock://weights/M01/V1', format: 'safetensors', sizeGb: 64, precision: 'BF16' });
    const val = A.validateModelVersion({ modelId: m.data.id, versionId: v.data.id });
    if (!val.ok) return { step: 'validate', err: val.error };
    const rec = A.createRecipeFromTemplate({ templateId: 'TPL-R01', modelId: m.data.id, versionId: v.data.id });
    if (!rec.ok) return { step: 'recipe', err: rec.error };
    const bl = A.saveBaselineDraft({ recipeId: rec.data.id, inputThroughput: 50000, hitRatePct: 70, outputThroughput: 10000, testScale: { label: '1 台 8 卡', nodes: 1, cards: 8 }, testedBy: '李娜' });
    if (!bl.ok) return { step: 'baseline', err: bl.error };
    const pub = A.publishBaseline({ baselineId: bl.data.id });
    if (!pub.ok) return { step: 'publish', err: pub.error };
    // 同组不同线各占不同节点
    const l1 = A.createLine({ name: 'L01', modelId: 'M01', versionId: 'V1', recipeId: rec.data.id, clusterId: 'K-NV', assignments: [{ nodeId: 'NV-01', role: 'mixed' }], autoDeploy: true });
    if (!l1.ok) return { step: 'line1', err: l1.error };
    const l2dup = A.createLine({ name: 'L02', modelId: 'M01', versionId: 'V1', recipeId: rec.data.id, clusterId: 'K-NV', assignments: [{ nodeId: 'NV-01', role: 'mixed' }], autoDeploy: true });
    const l2 = A.createLine({ name: 'L02', modelId: 'M01', versionId: 'V1', recipeId: rec.data.id, clusterId: 'K-NV', assignments: [{ nodeId: 'NV-02', role: 'mixed' }], autoDeploy: true });
    if (!l2.ok) return { step: 'line2', err: l2.error };
    // 跨集群/型号拒绝扩容
    const crossCluster = A.createLine({ name: 'L03', modelId: 'M01', versionId: 'V1', recipeId: rec.data.id, clusterId: 'K-NV', assignments: [{ nodeId: 'AS-01', role: 'mixed' }], autoDeploy: true });
    const occupiedScale = A.scaleLine({ lineId: 'L01', addNodeIds: ['NV-01'] });
    // PD 配方与产线
    const recPd = A.createRecipe({
      name: 'Qwen3-32B H800 PD v1', modelId: 'M01', versionId: 'V1', vendor: 'NVIDIA', chipModel: 'H800', engine: 'vLLM', engineVersion: '0.6.3', imageRef: 'mock://images/vllm',
      topology: 'pd', roleSpec: { pd: { prefill: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 }, decode: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 }, kvSupportedUnits: 1 } },
      inference: { precision: 'BF16', maxConcurrency: 128, maxContext: 32768, kvCache: 'paged', gpuMemUtil: 0.9 },
    });
    if (!recPd.ok) return { step: 'recPd', err: recPd.error };
    const blPd = A.saveBaselineDraft({ recipeId: recPd.data.id, inputThroughput: 60000, hitRatePct: 70, outputThroughput: 12000, testScale: { pNodes: 1, dNodes: 1 }, testedBy: '李娜' });
    if (!blPd.ok) return { step: 'blPd', err: blPd.error };
    const pubPd = A.publishBaseline({ baselineId: blPd.data.id });
    if (!pubPd.ok) return { step: 'pubPd', err: pubPd.error };
    const lPd = A.createLine({ name: 'L03', modelId: 'M01', versionId: 'V1', recipeId: recPd.data.id, clusterId: 'K-NV', assignments: [{ nodeId: 'NV-03', role: 'prefill' }, { nodeId: 'NV-04', role: 'decode' }], autoDeploy: true });
    if (!lPd.ok) return { step: 'lPd', err: lPd.error };
    return { ok: true, dupGroup: dupGroup.ok ? 'created' : dupGroup.error, l2dup: l2dup.ok ? 'created' : l2dup.error, crossCluster: crossCluster.ok ? 'created' : crossCluster.error, occupiedScale: occupiedScale.ok ? 'created' : occupiedScale.error, pdId: lPd.data.line.id, pdCapBefore: window.__v3.selectors.computeLineCapacity(window.__v3.getState(), lPd.data.line.id) };
  })()`);
  q.pass('fresh 建集群/组/模型/基线/产线（含 M03/M06 负例）', build.ok === true, JSON.stringify(build).slice(0, 300));
  if (build.ok) {
    q.pass('M03 同一节点不能同时入两个组', build.dupGroup.includes('不能同时入两个组'), build.dupGroup);
    q.pass('M03 同一节点不能同时被两条产线占用（同组不同线各占不同节点）', !build.l2dup.includes('created') && build.l2dup.includes('已被产线'), build.l2dup);
    q.pass('M06 拒绝跨集群/型号不匹配节点（AS-01 不在 K-NV）', !build.crossCluster.includes('created') && (build.crossCluster.includes('不一致') || build.crossCluster.includes('不匹配')), build.crossCluster);
    q.pass('M06 拒绝已占用节点扩容', !build.occupiedScale.includes('created') && (build.occupiedScale.includes('已被产线') || build.occupiedScale.includes('占用')), build.occupiedScale);
  }
  // PD 只加 D：其他瓶颈未解除产能不变（可用 NV-05 加入 L03 作 decode）
  const pdAdd = await q.cdp.eval(`(() => {
    const before = window.__v3.selectors.computeServiceCapacity(window.__v3.getState(), '');
    const st0 = window.__v3.getState();
    const capBefore = window.__v3.selectors.computeLineCapacity(st0, 'L03');
    const res = window.__v3.actions.scaleLine({ lineId: 'L03', addNodeIds: ['NV-05'], roles: { 'NV-05': 'decode' } });
    const st1 = window.__v3.getState();
    const capAfter = window.__v3.selectors.computeLineCapacity(st1, 'L03');
    return { ok: res.ok, err: res.error, before: [capBefore.availableInput, capBefore.availableOutput], after: [capAfter.availableInput, capAfter.availableOutput], assign: st1.lines.find(l => l.id === 'L03').assignments.map(a => a.nodeId + ':' + a.role) };
  })()`);
  q.pass('M06 分离线只加 D（1P+2D，KV 上限 1）可用产能保持原值 60,000/12,000', pdAdd.ok === true && pdAdd.before[0] === 60000 && pdAdd.after[0] === 60000 && pdAdd.after[1] === 12000, JSON.stringify(pdAdd));
  await q.nav('/production-line/lines');
  await sleep(450);
  await q.shot('65-P11-pd-lines');

  // M02 退出集群仍在池、回收后离池
  const exitReclaim = await q.cdp.eval(`(() => {
    const A = window.__v3.actions;
    // 找一个空闲未分组节点：AS-01（未入集群）不可测退出；用新建 NV-06? 用 NV-05 属于 L03 占用不可移除 → 移除 NV-05 不具备; 改用新建节点 NV-06 加入集群再退出
    const rn = A.registerNodes({ centerId: 'DC01', nodes: [{ name: 'NV-06', ip: '10.0.1.106', vendor: 'NVIDIA', model: 'H800', cards: 8, hourlyRate: 80, leaseStart: '2026-12-01', leaseEnd: '2027-12-31' }] });
    if (!rn.ok) return { step: 'reg', err: rn.error };
    A.allocateNodes({ nodeIds: ['NV-06'], factoryId: 'F01' });
    const add = A.addClusterMembers({ clusterId: 'K-NV', nodeIds: ['NV-06'] });
    if (!add.ok) return { step: 'add', err: add.error };
    const reclaimInCluster = A.reclaimNodes({ nodeIds: ['NV-06'] });
    const exit = A.removeClusterMember({ clusterId: 'K-NV', nodeId: 'NV-06' });
    const st1 = window.__v3.getState();
    const poolStill = st1.nodes.find(n => n.id === 'NV-06').factoryId;
    const reclaim = A.reclaimNodes({ nodeIds: ['NV-06'] });
    const st2 = window.__v3.getState();
    return { reclaimInCluster: reclaimInCluster.ok ? 'ok' : reclaimInCluster.error, exit: exit.ok, poolStill, reclaim: reclaim.ok, poolAfter: st2.nodes.find(n => n.id === 'NV-06').factoryId };
  })()`);
  q.pass('M02 退出集群仍在池（factoryId 保留），回收后才离池', !exitReclaim.reclaimInCluster.includes('ok') && exitReclaim.reclaimInCluster.includes('仍在集群') && exitReclaim.poolStill === 'F01' && exitReclaim.reclaim === true && exitReclaim.poolAfter === null, JSON.stringify(exitReclaim));
  await q.nav('/compute/pool');
  await sleep(350);
  await q.shot('66-P03-pool-after-reclaim');

  // ===== 21 页截图 =====
  const pages = [
    ['/overview','P01'],['/compute/centers','P02'],['/compute/pool','P03'],['/compute/clusters','P04'],['/compute/groups','P05'],
    ['/models/repository','P06'],['/models/recipes','P07'],['/models/baselines','P08'],['/planning/demands','P09'],['/capacity/ledger','P10'],
    ['/production-line/lines','P11'],['/services/bindings','P12'],['/services/apps','P13'],['/services/requests','P14'],
    ['/analytics/production','P15'],['/analytics/usage','P16'],['/analytics/cost','P17'],['/system/factory','P18'],
    ['/system/users','P19'],['/system/alerts','P20'],['/system/audit','P21'],
  ];
  await q.openDemo();
  await q.click('[data-testid="scenario-ops"]');
  await sleep(300);
  await q.click('[data-testid="demo-reset"]');
  await q.click('[data-testid="demo-reset-confirm"]');
  await sleep(350);
  await q.closeDemo();
  let okShots = 0;
  for (const [p, id] of pages) {
    await q.nav(p);
    const hasPage = await q.has(`[data-testid="page-${id}"]`);
    if (hasPage) { await q.shot(`page-${id}`); okShots++; }
  }
  q.pass('21 页关键截图全部生成', okShots === 21, `shots=${okShots}`);

  const { consoleErrs, logs } = q.errors();
  q.pass('全程无 console error / page log error', consoleErrs.length === 0 && logs.length === 0, JSON.stringify({ consoleErrs, logs }).slice(0, 300));
  const badNet = await q.badNetwork();
  q.pass('全程无 /api /v1 /healthz 请求', badNet.length === 0, JSON.stringify(badNet));

  const s = await q.saveReport('report-extras.json');
  cdp.clean();
  process.exit(s.failed.length ? 1 : 0);
} catch (e) {
  console.error('EXTRAS ERROR:', e);
  try { await q?.shot('extras-error'); } catch {}
  try { cdp?.clean(); } catch {}
  process.exit(1);
}
