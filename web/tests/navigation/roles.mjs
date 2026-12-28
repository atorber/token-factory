// Token Factory V2 · 导航整改 QA 角色清单与 JWT 工具（仅 QA 夹具使用）。
// 角色主体与授权来自 backend/acceptance/browser/seed（隔离临时 DATA_DIR），
// 与现有浏览器验收保持同一开发签名密钥与主体命名。
import { createHmac } from 'node:crypto';

export const DEV_SECRET = process.env.TF_JWT_DEV_SECRET || 'token-factory-local-dev-secret-2026';

const b64u = (s) => Buffer.from(s).toString('base64url');

export function mintJwt(claims) {
  const header = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ iat: now, exp: now + 3600, ...claims }));
  const sig = createHmac('sha256', DEV_SECRET).update(header + '.' + payload).digest('base64url');
  return header + '.' + payload + '.' + sig;
}

// kind: 'ops' = 平台/工厂运营与业务角色；'tenant' = 企业/租户侧角色。
export const ROLES = [
  { key: 'admin', label: '管理员 admin', sub: 'usr-ops-1', usr: 'admin', name: '王芳', role: 'platform_admin', avatar: '王', kind: 'ops' },
  { key: 'guosen', label: '企业 admin（国信证券）', sub: 'usr-ent-gx', usr: 'guosen', name: '张明远', role: 'enterprise_admin', tid: 't-gx', tname: '国信证券', avatar: '张', kind: 'tenant' },
  { key: 'cmb', label: '企业 admin（招商银行）', sub: 'usr-ent-cmb', usr: 'cmb', name: '李思涵', role: 'enterprise_admin', tid: 't-cmb', tname: '招商银行', avatar: '李', kind: 'tenant' },
  { key: 'planner', label: '计划员 planner', sub: 'usr-planner', usr: 'usr-planner', name: '计划员', role: 'planner', avatar: '计', kind: 'ops' },
  { key: 'engineer', label: '工程师 engineer', sub: 'usr-engineer', usr: 'usr-engineer', name: '工程师', role: 'engineer', avatar: '工', kind: 'ops' },
  { key: 'qa', label: '质量 qa', sub: 'usr-qa', usr: 'usr-qa', name: '质量', role: 'qa', avatar: '质', kind: 'ops' },
  { key: 'ops', label: '运维 ops', sub: 'usr-ops', usr: 'usr-ops', name: '运维', role: 'ops', avatar: '运', kind: 'ops' },
  { key: 'commerce', label: '商务 commerce', sub: 'usr-commerce', usr: 'usr-commerce', name: '商务', role: 'commerce', avatar: '商', kind: 'ops' },
  { key: 'sales', label: '销售 sales', sub: 'usr-sales', usr: 'usr-sales', name: '销售', role: 'sales', avatar: '销', kind: 'ops' },
  { key: 'finance', label: '财务 finance', sub: 'usr-finance', usr: 'usr-finance', name: '财务', role: 'finance', avatar: '财', kind: 'ops' },
  { key: 'owner', label: '负责人 owner', sub: 'usr-owner', usr: 'usr-owner', name: '负责人', role: 'owner', avatar: '负', kind: 'ops' },
  { key: 'dispatcher', label: '调度 dispatcher', sub: 'usr-dispatcher', usr: 'usr-dispatcher', name: '调度', role: 'dispatcher', avatar: '调', kind: 'ops' },
  { key: 'developer', label: '企业开发者 developer', sub: 'usr-developer', usr: 'usr-developer', name: '开发者', role: 'developer', tid: 't-gx', tname: '国信证券', avatar: '开', kind: 'tenant' },
  { key: 'tenant_admin', label: '企业管理员 tenant_admin', sub: 'usr-tenant-admin', usr: 'usr-tenant-admin', name: '企业管理员', role: 'tenant_admin', tid: 't-gx', tname: '国信证券', avatar: '企', kind: 'tenant' },
  { key: 'tenant_finance', label: '企业财务 tenant_finance', sub: 'usr-tenant-finance', usr: 'usr-tenant-finance', name: '企业财务', role: 'tenant_finance', tid: 't-gx', tname: '国信证券', avatar: '企', kind: 'tenant' },
];

export function claimsFor(role) {
  const { key, label, sub, usr, name, role: roleCode, tid, tname, avatar, kind } = role;
  return { sub, usr, name, role: roleCode, ...(tid ? { tid, tname } : {}), avatar };
}