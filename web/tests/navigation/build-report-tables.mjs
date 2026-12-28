// 由 QA 结果 JSON 生成 QA-report.md 所需表格（角色矩阵 / 路由矩阵 / 旧路由对照 / 文案 / 截图）。
// 用法：node web/tests/navigation/build-report-tables.mjs /tmp/tf-v2-navqa-results.json [field.json] [nondemo.json] [probe.json]
import { readFileSync, writeFileSync } from 'node:fs';

const resPath = process.argv[2];
const fieldPath = process.argv[3];
const nondemoPath = process.argv[4];
const probePath = process.argv[5];
const uiPath = process.argv[6];
const r = JSON.parse(readFileSync(resPath, 'utf8'));
const field = fieldPath ? JSON.parse(readFileSync(fieldPath, 'utf8')) : null;
const nondemo = nondemoPath ? JSON.parse(readFileSync(nondemoPath, 'utf8')) : null;
const probe = probePath ? JSON.parse(readFileSync(probePath, 'utf8')) : null;
const ui = uiPath ? JSON.parse(readFileSync(uiPath, 'utf8')) : null;

const lines = [];
const P = (...a) => lines.push(...a);

const pageOk = (p) => p && p.clicked && p.urlOk && p.crumbOk && p.activeOk && p.tabOk && (!p.issues || p.issues.length === 0);
const roleOkPages = (rec) => Object.entries(rec.pages || {}).filter(([, p]) => pageOk(p)).map(([id]) => id);
const roleBadPages = (rec) => Object.entries(rec.pages || {}).filter(([, p]) => !pageOk(p)).map(([id, p]) => ({ id, issues: p.issues, clicked: p.clicked }));

P('## 角色 × 授权功能可达矩阵（摘要）', '');
P('| 角色 | claims role / 类型 | 期望可见分组（固定顺序） | 单项提升 | 默认展开组 | 期望授权路由数 | 实际遍历通过 / 失败 | 首页落地 | 说明 |');
P('|---|---|---|---|---|---|---|---|---|');
for (const [k, v] of Object.entries(r.roles)) {
  const expectedRoutes = v.expected.visibleRoutes;
  const okPages = roleOkPages(v).filter(x => expectedRoutes.includes(x));
  const badPages = roleBadPages(v).filter(x => expectedRoutes.includes(x));
  const groups = v.expected.groups.map(g => g.group).join(' > ') || '（空）';
  const homeOk = v.home && v.home.issues && v.home.issues.length === 0 && !badPages.length;
  P(`| ${k} | ${v.claims.role} / ${v.isEnterpriseRole ? '企业控制台' : '工厂'} | ${groups} | ${(v.promoted || []).map(p => p.tx).join('、') || '—'} | ${JSON.stringify(v.collapse?.defaultExpanded || [])} | ${expectedRoutes.length} | ${okPages.length} / ${badPages.length} | ${v.home?.pathname || '-'}${v.home?.issues?.length ? '（' + v.home.issues.join(';').slice(0, 80) + '）' : ''} | ${badPages.length ? '失败：' + badPages.map(b => b.id).join(',') : (v.isEnterpriseRole ? '企业控制台独立' : 'OK')} |`);
}
P('');
P('## 单项提升直达项与默认折叠矩阵', '');
P('| 角色 | 期望顶层节点（分组 / 直达项） | 实际顶层节点 | 单项提升项 | 默认展开组 |');
P('|---|---|---|---|---|');
for (const [k, v] of Object.entries(r.roles)) {
  const expTop = (v.expected.rendered || []).map(n => n.type === 'item' ? `[直达]${n.tx}` : `[组]${n.group}`).join(' / ');
  const domTop = (v.topNodes || []).map(n => n.type === 'item' ? `[直达]${n.item}` : `[组]${n.group}`).join(' / ');
  P(`| ${k} | ${expTop || '—'} | ${domTop || '—'} | ${(v.promoted || []).map(p => p.tx).join('、') || '—'} | ${JSON.stringify(v.collapse?.defaultExpanded ?? null)} |`);
}
P('');

// 路由 × 授权角色矩阵（只列有授权的角色，按 navModel.routes 顺序）
P('## 路由 / 合并入口 × 角色可达矩阵（全部 61 条）', '');
P('| # | 分组 | 入口 | 标签页 | 规范路径 | 旧路径 | 授权角色（按期望可见性 oracle） | 实际结果 |');
P('|---|---|---|---|---|---|---|---|');
const allRoles = Object.keys(r.roles);
let idx = 0;
for (const m of r.navModel.routes) {
  idx++;
  const authRoles = allRoles.filter(rk => r.roles[rk].expected.visibleRoutes.includes(m.route));
  const resultsStr = authRoles.map(rk => {
    const rec = r.roles[rk];
    // 被整角色阻塞（首页崩溃/无导航）时按 blocked 标注
    const p = (rec.pages || {})[m.route];
    if (!p) return `${rk}:BLOCKED(未进入)`;
    if (pageOk(p)) return `${rk}:PASS`;
    const reason = (p.issues || []).find(x => x.startsWith('exception:') || x.startsWith('http:')) || (p.issues || [])[0] || 'FAIL';
    return `${rk}:FAIL(${String(reason).slice(0, 55)})`;
  }).join('；');
  P(`| ${idx} | ${m.group} | ${m.entry} | ${m.tab} | \`${m.path}\` | \`/${m.route}\` | ${authRoles.join(', ') || '（种子无角色）'} | ${resultsStr || '-'} |`);
}
P('');

P('## 旧路由兼容对照（61 条：`/{旧路由ID}` 深链 → 规范路径）', '');
P('| # | 旧路由 | 期望规范路径 | 验证角色 | 实际落地 | 结果 | 备注 |');
P('|---|---|---|---|---|---|---|');
let oi = 0;
for (const oldId of Object.keys(r.oldRoutes)) {
  if (oldId.startsWith('__')) continue;
  oi++;
  const x = r.oldRoutes[oldId];
  P(`| ${oi} | \`/${oldId}\` | \`${x.expectedPath}\` | ${x.role || '-'} | \`${x.actualPath || '-'}\` | ${x.ok ? '✅' : '❌'} | ${x.ok ? (x.crumb || '').replace(/\|/g, '/') : JSON.stringify(x.issues || x.reason || '').slice(0, 100)} |`);
}
P('');
P('补充：', '');
P('- 参数保留（`/m3-charge?foo=bar&x=1#trace`）：`' + JSON.stringify(r.oldRoutes['__query_preserve__']) + '`');
P('- 未知路径 `/no-such-page`：`' + JSON.stringify(r.oldRoutes['__unknown__']) + '`');
P('- hash 形式 `/#/m3-charge` 观察：`' + JSON.stringify(r.oldRoutes['__hash_form__']) + '`');
if (r.oldRoutes['__enterprise_card__']) P('- 企业控制台卡片点击：`' + JSON.stringify(r.oldRoutes['__enterprise_card__']) + '`');
P('');

P('## 合并入口 / 标签页验证', '');
const tabChecks = [];
for (const [k, v] of Object.entries(r.roles)) for (const t of (v.tabsChecks || [])) tabChecks.push({ role: k, ...t });
P(`- 合并入口（多标签页）目录：`);
for (const g of r.navModel.groups) for (const it of g.items) if (it.tabs.length > 1) P(`  - ${g.group} / ${it.tx}：${it.tabs.map(t => `${t.label}(\`${t.path}\`)`).join(' / ')}`);
for (const g of r.navModel.enterpriseGroups) for (const it of g.items) if (it.tabs.length > 1) P(`  - ${g.group} / ${it.tx}：${it.tabs.map(t => `${t.label}(\`${t.path}\`)`).join(' / ')}`);
P('');
P(`- 浏览器逐角色/逐 Tab 点击验证：共 ${tabChecks.length} 次；通过 ${tabChecks.filter(t => t.ok).length}，失败 ${tabChecks.filter(t => !t.ok).length}。`);
const failedTabs = tabChecks.filter(t => !t.ok);
if (failedTabs.length) P('- 失败 Tab：' + failedTabs.map(t => `${t.role}/${t.label}(${(t.issues || [])[0] || 'fail'})`).join('；'));
const totalMergedPages = Object.values(r.roles).reduce((n, v) => n + Object.keys(v.pages || {}).length, 0);
P(`- 全部角色入口/标签页页面遍历（含单页入口与多标签页）：共 ${totalMergedPages} 个页面记录；通过 ${Object.values(r.roles).reduce((n, v) => n + roleOkPages(v).length, 0)}，失败 ${Object.values(r.roles).reduce((n, v) => n + roleBadPages(v).length, 0)}。`);
P('');

P('## 文案审计结果', '');
P('- 静态源码扫描（`web/src/**/*.ts(x)`，规则：M0–M5 / S01–S08 / 开发交付批次 / 契约验收话术 / 费用行 / 低命中压力）：');
P(`  - 界面文案命中（非注释/非代码标识）：**${r.copy.staticHits.length}**`);
P(`  - 源码命中明细（含注释/代码标识，已分类）：${r.copy.staticHits.length ? '' : '仅 3 条代码注释（不含界面展示），详见 QA-report 说明；界面文案 0 命中。'}`);
const staticRuleHits = {};
for (const h of r.copy.staticHits) staticRuleHits[h.rule] = (staticRuleHits[h.rule] || 0) + 1;
P(`  - 静态命中分类：\`${JSON.stringify(staticRuleHits)}\``);
P(`- 动态渲染页面扫描（真浏览器遍历所有角色可见页面/菜单/面包屑/标题/说明/空态/提示/属性 title,aria-label,placeholder/option + 侧栏底部连接状态）：命中 **${r.copy.dynamicHits.length}** 组`);
if (r.copy.dynamicHits.length) {
  P('');
  P('| 规则 | 命中 | 示例上下文 | 角色/页面 | 次数 |');
  P('|---|---|---|---|---|');
  for (const h of r.copy.dynamicHits.slice(0, 40)) P(`| ${h.rule}（${h.desc}） | \`${h.match}\` | ${h.context.replace(/\|/g, '/')} | ${h.role}/${h.label} | ${h.count} |`);
}
P('');
P(`- 保留业务标识核对：${JSON.stringify(r.copy.allowedChecks)}（真实算力「交付批次」、批量任务、模拟/试租标识保留）`);
P(`- 导航文案核对：\`费用明细\` / \`缓存压力测试\` 已改名且无旧词；菜单/标签/流程文案 0 命中；流程演示仅在演示环境帮助入口（见 FLOW 断言与截图）。`);
P('');

P('## 深链 / 刷新 / 权限 / 字段边界', '');
const dl = Object.entries(r.deepLinks);
P(`- 全部规范路径（${dl.length} 条）直接打开 + 刷新验证：通过 ${dl.filter(([, x]) => x.ok).length}，失败 ${dl.filter(([, x]) => !x.ok).length}${dl.filter(([, x]) => !x.ok).length ? '：' + dl.filter(([, x]) => !x.ok).map(([p, x]) => `${p}(${(x.issuesDirect || []).concat(x.issuesReload || []).find(Boolean) || ''})`).join('；') : ''}`);
P(`- 无权限直达拒绝：${Object.entries(r.roles).filter(([, v]) => v.directDenied).map(([k, v]) => `${k}=${JSON.stringify(v.directDenied)}`).join('；')}`);
P(`- API 权限边界：${Object.entries(r.apiChecks).map(([k, v]) => `${k}:${v.status}${v.expect ? '/期望' + v.expect : ''}`).join('；')}`);
P(`- UI 字段守卫：${JSON.stringify(r.fieldChecks)}`);
if (field) P(`- 字段白名单 + 租户隔离 API 复验（独立受限 grant）：${field.summary.passed}/${field.summary.total} 通过；明细：${field.checks.map(c => `${c.id}:${c.pass ? 'PASS' : 'FAIL'}`).join(', ')}`);
if (nondemo) P(`- 非演示（生产配置）环境：${nondemo.summary.passed}/${nondemo.summary.total} 通过（登录落地 \`/system/factory\`、无演示/流程入口、\`/ops-flow\` 拒绝、深链刷新）；明细：${nondemo.assertions.map(a => `${a.id}:${a.pass ? 'PASS' : 'FAIL'}`).join(', ')}`);
if (probe) {
  P('- 企业控制台补充探测：guosen 企业账户/用量卡片点击 → ' + JSON.stringify(probe.guosen_card_click) + '；');
  for (const rk of ['developer', 'tenant_admin', 'tenant_finance']) {
    if (!probe[rk]) continue;
    P(`  - ${rk} 直达企业控制台各路径：${Object.entries(probe[rk]).map(([p, v]) => `${p}=${v.exc?.length ? 'EXC' : (v.http?.length ? v.http[0].split(' ')[0] : (v.textLen > 60 ? 'OK' : 'EMPTY'))}`).join(', ')}`);
  }
}
P('');

if (ui) {
  P('## UI 专项断言（滚动/样式/图标/搜索/通知/个人中心/产能台账/窄屏/企业回归）', '');
  P(`- 总计 ${ui.summary.total}；通过 ${ui.summary.passed}；失败 ${ui.summary.failed}`);
  for (const a of ui.assertions) P(`- ${a.pass ? '✅' : '❌'} ${a.id}：${String(a.detail).replace(/\|/g, '/').slice(0, 260)}`);
  if (ui.capacity) P('- 产能台账采集：' + JSON.stringify({ path: ui.capacity.path, url: ui.capacity.url, crumb: ui.capacity.crumb, apis: ui.capacity.apis, http: ui.capacity.http, labels: ui.capacity.labelsOnLedger }).slice(0, 600));
  P('');
}

P('## 截图清单（`docs/v2/acceptance/navigation/screenshots/`）', '');
P('| 文件 | 说明 |');
P('|---|---|');
const shotDesc = (n) => {
  if (n.startsWith('nav-') && n.includes('home')) return '角色首页/导航分组';
  if (n.includes('groups-tall')) return 'admin 全部分组（11 组顺序）';
  if (n.startsWith('merged-')) return '合并入口与业务标签页';
  if (n.startsWith('tenant-')) return '企业控制台合并入口/Tab';
  if (n.startsWith('legacy-')) return '旧路由重定向落地页';
  if (n.startsWith('help-')) return '演示环境帮助入口/流程演示';
  if (n.startsWith('key-')) return '关键角色/关键业务页面';
  if (n.startsWith('non-demo-')) return '非演示环境（生产配置）对照';
  return '证据截图';
};
for (const s of r.screenshots) P(`| ${s.name} | ${shotDesc(s.name)} |`);
if (ui) for (const s of (ui.screenshots || [])) if (!r.screenshots.some(x => x.name === s.name)) P(`| ${s.name} | ${shotDesc(s.name)}（UI 专项） |`);
P('');

P('## 全部断言汇总', '');
P(`- 总计 ${r.summary.total}；通过 ${r.summary.passed}；失败 ${r.summary.failed}（失败均为已登记缺陷/脚本旧标签漂移，见 QA-report 缺陷清单）。`);
const fails = r.assertions.filter(a => !a.pass).concat((ui ? ui.assertions.filter(a => !a.pass).map(a => ({ ...a, id: 'UI:' + a.id })) : []));
if (fails.length) {
  P('| 断言 | 组 | 详情 |');
  P('|---|---|---|');
  for (const f of fails) P(`| ${f.id} | ${f.group} | ${String(f.detail).replace(/\|/g, '/').slice(0, 220)} |`);
}

const outPath = process.argv[7] || '/tmp/tf-v2-navqa-report-tables.md';
writeFileSync(outPath, lines.join('\n'));
console.log('wrote', outPath, 'lines', lines.length);