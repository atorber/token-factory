
import assert from 'node:assert/strict';
import { launch, newTab } from '../../../web/tests/browser/cdp.mjs';

const base = process.env.TF_BASE || 'http://127.0.0.1:18393';
const browser = launch({ port: Number(process.env.CDP_PORT || 19393) });
let tab;
const dialog = '[role="dialog"]';
async function click(label) {
  assert(await tab.clickText(label), 'Missing button: ' + label);
}
async function open(path, id) {
  await tab.navigate(base + path);
  for (let i = 0; i < 40; i++) {
    if (await tab.eval('!!document.querySelector(' + JSON.stringify('[data-testid="page-' + id + '"]') + ')')) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(path + ' did not render ' + id);
}
async function fields(values) {
  for (const [name, value] of Object.entries(values)) {
    const selector = dialog + ' form [name="' + name + '"]';
    const tag = await tab.eval('document.querySelector(' + JSON.stringify(selector) + ')?.tagName');
    if (tag === 'SELECT') {
      await tab.eval('(() => { const el = document.querySelector(' + JSON.stringify(selector) +
        '); for (const opt of el.options) opt.selected = ' + JSON.stringify([value].flat()) +
        '.includes(opt.value); el.dispatchEvent(new Event("change", { bubbles: true })); })()');
    } else {
      await tab.fill(selector, value);
    }
  }
}
async function submit(values = {}) {
  await fields(values);
  assert(await tab.click(dialog + ' form button[type="submit"]'), 'Missing submit');
  const error = await tab.eval('document.querySelector(".cm-error")?.textContent');
  assert(!error, error);
  assert.equal(await tab.eval('document.querySelectorAll(' + JSON.stringify(dialog + ' form') + ').length'), 0, 'Form stayed open');
}
async function form(label, values) {
  await click(label);
  await submit(values);
}
async function close() {
  assert(await tab.click(dialog + ' [aria-label="关闭"]'), 'Missing close');
}
try {
  tab = await newTab(browser.port);
  await open('/compute/centers', 'P02');
  const selfcheck = await tab.eval('window.__v4SelfCheck()');
  assert(selfcheck.ok, JSON.stringify(selfcheck.failed));
  console.log('selfcheck', selfcheck.passed + '/' + selfcheck.total);
  await tab.eval('__v4.switchScenario("fresh"); __v4.resetScenario()');
  assert((await tab.text()).includes('登记中心 DC01'));
  await form('登记中心', { name: '杭州中心', region: '杭州' });
  await form('创建工厂', { name: '杭州一厂' });
  for (const [index, code] of ['NV01', 'NV02'].entries()) {
    await form('登记节点', { code, assetId: 'ASSET-' + code, address: '10.12.0.' + (index + 10), interconnect: 'NVLink' });
    await form('分配工厂');
  }
  assert.deepEqual(await tab.eval('(()=>{ const s=__v4.getState(); return [s.pools.length, s.pools[0].nodeIds.length, s.cards.length, __v4.selectors.plantCapacityAt(s,s.clock).effective]; })()'), [1, 2, 16, { in: 0, out: 0 }]);
  await open('/compute/pool?model=H800&status=idle', 'P03');
  for (const code of ['NV01', 'NV02']) {
    await click(code);
    if (code === 'NV01') {
      await form('发起接管', { cards: '7' });
      assert((await tab.text()).includes('交付与实测不一致'));
      await form('重试接管');
    } else {
      await form('发起接管');
    }
    assert((await tab.text()).includes('资产发现'));
    await close();
  }
  await open('/compute/clusters', 'P04');
  await form('创建集群', { name: 'H800 计算集群', nodeIds: ['NV01', 'NV02'] });
  await open('/compute/groups', 'P05');
  await form('创建资源组', { name: 'H800 推理组', nodeIds: ['NV01', 'NV02'] });
  assert.deepEqual(await tab.eval('(()=>{const s=__v4.getState();return s.nodes.map(n=>[n.clusterId,n.groupId,n.health,n.usage,__v4.selectors.eligibility(s,n)]);})()'),
    [['K01', 'G01', '健康', '空闲', []], ['K01', 'G01', '健康', '空闲', []]]);
  await open('/models/repository', 'P06');
  await form('新增模型', { name: '演示文本模型', vendor: '演示厂商' });
  await form('登记版本');
  await form('登记权重');
  assert(await tab.click('[role="dialog"] details details summary'));
  await form('校验权重');
  await close();
  await open('/models/images', 'P07');
  await form('登记镜像');
  await form('校验镜像');
  await form('启用镜像');
  await open('/models/recipes', 'P08');
  await form('新建配方', { weightId: 'W01', imageId: 'IMG-01' });
  assert((await tab.text()).includes('vLLM 0.7.2'));
  assert.equal(await tab.eval('Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="发布配方").disabled'), true);
  await form('校验配置');
  await form('冻结送评');
  await open('/models/qa?recipe=R01', 'P09');
  await form('手工登记评测', { reportRef: 'mock://qa/fresh/R01' });
  await form('发布标准基线');
  const result = await tab.eval('(()=>{const s=__v4.getState();const r=s.recipes[0];const b=__v4.selectors.standardBaselineOfRecipe(s,r.id);return {center:s.centers[0].code,factory:s.factory.code,pool:s.pools[0].id,nodes:s.nodes.map(n=>n.code),cards:s.cards.length,cluster:s.clusters[0].code,group:s.groups[0].code,weight:s.weights[0].precision,image:s.images[0],recipe:r,qa:s.qaRecords[0],point:b.points[0]};})()');
  assert.equal(result.recipe.status, '已发布');
  assert.equal(result.recipe.instanceSpec.nodesPerInstance, 1);
  assert.equal(result.recipe.instanceSpec.cardsPerNode, 8);
  assert.deepEqual(result.point.throughput, { in: 50000, out: 10000 });
  assert.equal(result.point.hitRate, 60);
  await open('/models/recipes?recipe=R01', 'P08');
  assert((await tab.text()).includes('已发布'));
  console.log('fresh', JSON.stringify(result));

  const ops = await tab.eval('(' + (() => {
    const v = window.__v4;
    const a = v.actions;
    v.switchScenario('ops');
    v.resetScenario();
    const reject = (fn, message) => {
      try { fn(); } catch (err) { if (String(err).includes(message)) return; throw err; }
      throw new Error('Expected failure: ' + message);
    };
    reject(() => a.registerNode({ code: 'NV01', nodeModel: 'H800' }), '重复');
    reject(() => a.createCluster({ nodeModel: 'H800', nodeIds: ['AS03'] }), '异构');
    reject(() => a.createGroup({ clusterId: 'K02', nodeIds: ['AS03'] }), '已属于');
    reject(() => a.moveNodeToGroup('AS01', null), 'L02');
    const old = v.getState().nodes.find((n) => n.id === 'AS03').cardIds[0];
    a.simulateCardFault(old);
    let state = v.getState();
    if (!v.selectors.eligibility(state, state.nodes.find((n) => n.id === 'AS03'), 'R02').length) throw new Error('Unavailable card should block 8-card recipe');
    a.replaceCard(old, 'REPLACEMENT-AS03-01');
    a.recheckNode('AS03');
    state = v.getState();
    if (!state.cards.some((c) => c.id === old && c.health === '故障') ||
        !state.cards.some((c) => c.replacedFrom === old && c.health === '健康')) throw new Error('Card history replaced');
    const clock = state.clock;
    v.advanceClock(16 * 60 * 1000);
    state = v.getState();
    const overdue = state.nodes.find((n) => n.id === 'AS03');
    if (v.selectors.nodeHealth(state, overdue) !== '未知' || !v.selectors.eligibility(state, overdue, 'R02').some((reason) => reason.includes('未知'))) {
      throw new Error('Heartbeat expiry should block domain eligibility');
    }
    v.setClock(clock);
    a.expandLine('L02');
    a.validateLine('L02');
    state = v.getState();
    if (state.nodes.find((n) => n.id === 'AS03').lineId !== 'L02' ||
        !v.selectors.nodeImpact(state, state.nodes.find((n) => n.id === 'AS03')).lines.some((l) => l.id === 'L02')) throw new Error('L02 impact missing');
    const fault = v.injectFault('L02');
    state = v.getState();
    if (v.selectors.nodeHealth(state, state.nodes.find((n) => n.id === 'AS03')) !== '故障') throw new Error('L02 fault missing');
    v.recoverFault(fault.id);
    const video = a.addModel({ name: '示例视频', category: '视频生成' });
    const mv = a.addModelVersion({ modelId: video.id, version: 'v1', capabilities: ['视频'] });
    const w = a.addWeight({ code: 'W-VIDEO', modelVersionId: mv.id, precision: 'BF16', format: 'safetensors', sizeGb: 10,
      storageRef: 's3://video/model', checksum: 'sha256:deadbeef' });
    a.validateWeight(w.id);
    reject(() => a.addRecipe({ name: '视频配方', modelVersionId: mv.id, weightId: w.id, imageId: 'IMG-H800-VLLM' }), '暂不开放');
    const r = v.getState().recipes.find((item) => item.id === 'R01');
    a.setImageEnabled(r.imageId, false);
    if (!v.selectors.recipeDeploymentReasons(v.getState(), r.id).length) throw new Error('Disabled image should block domain deployment admission');
    if (!v.selectors.modelReferences(v.getState(), r.imageId, 'image').running.length) throw new Error('Lost in-service reference');
    reject(() => a.copyRecipe(r.id, { ...r, version: 'v2' }), '已启用');
    a.setImageEnabled(r.imageId, true);
    const copy = a.copyRecipe(r.id, { ...r, version: 'v2' });
    reject(() => a.publishRecipe(copy.id), '标准基线');
    const current = v.getState();
    const evidence = current.qaRecords.find((q) => q.recipeVersionId === r.id && q.conclusion === '通过');
    a.publishSceneBaseline({ recipeVersionId: r.id, recordId: evidence.id });
    const next = a.publishStandardBaseline({ recipeVersionId: r.id, recordId: evidence.id, reason: '新增实测证据', effectiveFrom: current.clock });
    state = v.getState();
    if (v.selectors.standardBaselineOfRecipe(state, r.id).id !== next.id ||
        state.qaBaselines.filter((b) => b.kind === 'standard' && b.recipeVersionId === r.id && b.status === '生效').length !== 1) throw new Error('Baseline overlap');
    const at = '2026-12-29T08:10:00+08:00';
    const future = a.publishStandardBaseline({ recipeVersionId: r.id, recordId: evidence.id, reason: '下一窗口生效', effectiveFrom: at });
    state = v.getState();
    if (v.selectors.standardBaselineOfRecipe(state, r.id).id !== next.id ||
        v.selectors.standardBaselineOfRecipe(state, r.id, at).id !== future.id ||
        v.selectors.standardBaselineOfRecipe(state, r.id, '2026-12-28T08:00:00+08:00').id !== 'QB-01') {
      throw new Error('Incorrect historical or future baseline selection');
    }
    v.setRole('viewer');
    reject(() => a.registerCenter({ name: '拒绝写入' }), '权限');
    v.setRole('admin');
    a.validateWeight('W01');
    return { expandedNode: 'AS03', originalCard: old, replacement: 'REPLACEMENT-AS03-01', standardBaseline: next.id, copy: copy.id };
  }).toString() + ')()');
  console.log('ops', JSON.stringify(ops));
  for (const [path, page] of [['/compute/centers', 'P02'], ['/compute/pool', 'P03'], ['/compute/clusters', 'P04'], ['/compute/groups', 'P05'],
    ['/models/repository', 'P06'], ['/models/images', 'P07'], ['/models/recipes', 'P08'], ['/models/qa', 'P09']]) {
    await open(path, page);
    assert.equal(await tab.eval('!!document.querySelector(".cm-table tbody tr")'), true, page + ' has no ops rows');
  }
  assert.deepEqual(tab.network, [], 'Unexpected /api/ responses');
  console.log('PASS P02–P09, fresh steps 1–5, ops domain checks and no /api/ responses');
} catch (err) {
  if (tab) console.error((await tab.text()).slice(-3500));
  throw err;
} finally {
  tab?.ws.close();
  browser.proc.kill();
}
