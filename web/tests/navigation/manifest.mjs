// 从当前前端源码读取权威导航元数据（transpile web/src/nav.ts）与动作映射（解析 App.tsx）。
// 用于生成“角色×授权功能”期望矩阵与旧/新路由对照；不依赖人工抄写。
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = join(HERE, '..', '..');
export const REPO_DIR = join(WEB_DIR, '..');
export const SRC_DIR = process.env.TF_SRC_DIR || join(WEB_DIR, 'src');

const ESBUILD = join(WEB_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');

export async function loadNavModule() {
  const tmp = mkdtempSync(join(tmpdir(), 'tf-navq-'));
  const out = join(tmp, 'nav.mjs');
  const r = spawnSync(ESBUILD, [
    join(SRC_DIR, 'nav.ts'), '--format=esm', '--outfile=' + out, '--log-level=error',
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('esbuild nav.ts failed: ' + r.stderr);
  return await import(pathToFileURL(out).href);
}

function parseObjectLiteral(src, name) {
  const re = new RegExp(`const\\s+${name}\\s*(?::[^=]+)?=\\s*(\\{[\\s\\S]*?\\n\\});`);
  const m = src.match(re);
  if (!m) throw new Error('cannot locate map ' + name + ' in App.tsx');
  const clean = m[1].replace(/\/\/[^\n]*/g, '');
  return new Function('return (' + clean + ')')();
}

export function loadActionMaps() {
  const src = readFileSync(join(SRC_DIR, 'App.tsx'), 'utf8');
  const maps = {
    identityActions: parseObjectLiteral(src, 'identityActions'),
    m1Actions: parseObjectLiteral(src, 'm1Actions'),
    m2Actions: parseObjectLiteral(src, 'm2Actions'),
    m3Actions: parseObjectLiteral(src, 'm3Actions'),
    m4Actions: parseObjectLiteral(src, 'm4Actions'),
  };
  const entRoles = (src.match(/const\s+ENTERPRISE_ROLES\s*=\s*new Set\(\[([^\]]*)\]\)/) || [])[1] || '';
  maps.enterpriseRoles = new Set([...entRoles.matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]));
  if (!maps.enterpriseRoles.size) {
    for (const r of ['enterprise_admin', 'developer', 'tenant_admin', 'tenant_finance']) maps.enterpriseRoles.add(r);
  }
  return maps;
}

export async function fetchAccess(base, token) {
  const r = await fetch(base + '/api/v2/me', { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error('/api/v2/me ' + r.status);
  return await r.json();
}

export function actionReadable(me, subject, actions) {
  if (!me) return false;
  return me.grants.some(g => !g.revoked && g.subject === subject && actions.includes(g.action) &&
    g.scope.factoryId === me.factoryId &&
    me.members.some(m => m.enabled && m.subject === subject && m.factoryId === me.factoryId && m.department === g.department) &&
    g.effect === 'allow');
}

export function factoryAccess(me, action) {
  if (!me) return false;
  const matches = me.grants.filter(g => !g.revoked && g.subject === me.subject &&
    g.action === action && g.scope.factoryId === me.factoryId &&
    !g.scope.tenantId && !g.scope.projectId && !g.scope.resourceId &&
    me.members.some(m => m.enabled && m.subject === me.subject &&
      m.factoryId === me.factoryId && m.department === g.department));
  return matches.some(g => g.effect === 'allow') && !matches.some(g => g.effect === 'deny' && !g.fields.length);
}

// 与 App.tsx visible() 对应的独立 oracle：返回该角色应可见的 tab route id 集合。
export function expectedVisibleRoutes({ role, claims, access, maps, nav, demo = true }) {
  const isOps = claims.role === 'platform_admin' || claims.role === 'ops_operator';
  const isEnterpriseRole = !!claims.tid || maps.enterpriseRoles.has(claims.role);
  const visible = (id) => {
    if (id === nav.FLOW_ROUTE) return demo;
    if (isEnterpriseRole && !(nav.routeMeta(id)?.enterprise || id.startsWith('ent-'))) return false;
    if (maps.identityActions[id]) return access?.subject === claims.sub && factoryAccess(access, maps.identityActions[id]);
    if (maps.m1Actions[id]) return actionReadable(access, claims.sub, maps.m1Actions[id]);
    if (maps.m2Actions[id]) return actionReadable(access, claims.sub, maps.m2Actions[id]);
    if (maps.m3Actions[id]) return actionReadable(access, claims.sub, maps.m3Actions[id]);
    if (maps.m4Actions[id]) return actionReadable(access, claims.sub, maps.m4Actions[id]);
    return isOps || id.startsWith('ent-');
  };
  return { visible, isOps, isEnterpriseRole };
}

// 构造该角色“期望导航模型”：分组 → 入口（可见 tab 过滤）→ tab。
export function expectedNav({ role, claims, access, maps, nav, demo = true }) {
  const { visible, isOps, isEnterpriseRole } = expectedVisibleRoutes({ role, claims, access, maps, nav, demo });
  const baseGroups = isEnterpriseRole ? nav.ENTERPRISE_NAV : nav.NAV_GROUPS;
  const groups = baseGroups.map(g => ({
    group: g.group,
    items: g.items.map(item => {
      const tabs = item.tabs.filter(t => visible(t.id));
      return tabs.length ? { id: item.id, tx: item.tx, path: item.path, tabs } : null;
    }).filter(Boolean),
  })).filter(g => g.items.length > 0);
  let firstRoute = '';
  if (!demo && !isEnterpriseRole && visible('identity-factory')) firstRoute = 'identity-factory';
  else {
    outer: for (const g of groups) for (const { tabs } of g.items) { if (tabs.length) { firstRoute = tabs[0].id; break outer; } }
  }
  const visibleTabs = [];
  for (const g of baseGroups) for (const item of g.items) for (const t of item.tabs) if (visible(t.id)) visibleTabs.push({ group: g.group, entryId: item.id, entry: item.tx, tab: t });
  return { groups, firstRoute, isOps, isEnterpriseRole, visibleTabs, visible };
}

export function staticCopyScan() {
  // 扫描 web/src 下 .ts/.tsx 中非注释行（UI 文案），便于区分注释与界面文案。
  const files = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f)) files.push(p);
    }
  };
  walk(SRC_DIR);
  return files;
}

export const COPY_RULES_FOR_STATIC = [
  { id: 'milestone', re: /(?<![A-Za-z0-9-])M[0-5](?![A-Za-z0-9])/, desc: 'M0–M5 研发编号' },
  { id: 'stage', re: /(?<![A-Za-z0-9])S0[1-8](?![0-9])/, desc: 'S01–S08 阶段编号' },
  { id: 'batch', re: /(?:生产|经营|核算|开发|研发)批次|交付批次\s*M[0-5]|交付批次\s*·/, desc: '开发/交付批次字样' },
  { id: 'contract', re: /(?:内部契约|契约|冻结面|冻结提交|CONTRACTS|§\s*\d|R\d\s*§|留\s*M[0-5]|后端未接线|不落库|仅用于交互演示)/, desc: '内部契约/验收话术' },
  { id: 'feeLine', re: /费用行/, desc: '应改为「费用明细」' },
  { id: 'lowHit', re: /低命中压力/, desc: '应改为「缓存压力测试」' },
];

export function fileLineHits(file, re, desc) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const hits = [];
  lines.forEach((line, i) => {
    const re2 = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    let m;
    while ((m = re2.exec(line))) {
      hits.push({ file, line: i + 1, match: m[0], text: line.trim().slice(0, 180) });
      if (m[0].length === 0) re2.lastIndex++;
    }
  });
  return hits;
}