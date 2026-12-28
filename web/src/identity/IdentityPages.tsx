import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, apiV2, genIdempotencyKey, ApiError, fmt } from '../api';
import { Card, Field, Modal, StatusTag } from '../components/ui';
import type { PageProps } from '../pages/ComputeModelPages';

interface Metadata {
  id: string;
  factoryId: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  actorId: string;
}
interface Factory extends Metadata { name: string; }
interface Department extends Metadata { name: string; }
interface Membership extends Metadata { subject: string; department: string; enabled: boolean; }
interface Scope { factoryId: string; tenantId: string; projectId: string; resourceId: string; }
interface RoleGrant extends Metadata {
  subject: string; department: string; role: string; action: string;
  scope: Scope; fields: string[]; effect: string; revoked: boolean;
}
interface AuditEntry extends Metadata { action: string; targetId: string; before: unknown; after: unknown; reason: string; traceId: string; }
interface List<T> { items: T[]; nextCursor: string; }
interface Me { subject: string; factoryId: string; members: Membership[]; grants: RoleGrant[]; }

const emptyScope = (): Scope => ({ factoryId: 'factory-default', tenantId: '', projectId: '', resourceId: '' });

// 与 backend/internal/identity/roles.go 的 roleActions 对齐（M0 冻结子集 + M1 读动作），
// 并追加 M2-CONTRACTS §4.4 新读/写动作（集成在 roles.go 补齐后收口）。授权预览/可授动作完整。
const ROLE_ACTIONS: Record<string, string[]> = {
  owner: ['goal.write', 'budget.write', 'profit.read', 'export', 'profit.export', 'analytics.read'],
  finance: ['allocation.write', 'bill.close', 'bill.reverse', 'profit.read', 'charge.read', 'export',
    'price.read', 'contract.read', 'bill.adjust', 'bill.pay', 'bill.invoice', 'reconciliation.read',
    'reconciliation.write', 'cost.import', 'cost.allocate', 'cost.read', 'profit.export', 'analytics.read', 'period.close'],
  sales: ['customer.write', 'customer.read', 'opportunity.write', 'opportunity.read', 'requirement.write', 'requirement.read',
    'quote.write', 'quote.read', 'price.read', 'contract.read', 'reservation.read', 'contract.write', 'contract.sign',
    'discount.submit', 'cost.read', 'request.read', 'export', 'stream'],
  commerce: ['product.write', 'price.publish', 'cost.read', 'customer.write', 'customer.read', 'opportunity.write', 'opportunity.read',
    'requirement.write', 'requirement.read', 'quote.write', 'quote.read', 'price.read', 'contract.read', 'contract.write',
    'contract.sign', 'contract.activate'],
  planner: ['demand.submit', 'offer.read', 'demand.read', 'charge.read', 'capacity.read',
    'requirement.read', 'plan.read', 'reservation.read', 'plan.write', 'reservation.write'],
  engineer: ['recipe.write', 'recipe.read', 'baseline.read'],
  qa: ['baseline.publish', 'recipe.read', 'baseline.read'],
  ops: ['line.deploy', 'line.isolate', 'line.switch', 'alert.manage', 'request.read', 'line.read', 'capacity.read', 'stream',
    'plan.read', 'reservation.read', 'reservation.write', 'contract.activate', 'cost.import', 'cost.allocate', 'cost.read',
    'profit.read', 'profit.export', 'analytics.read'],
  dispatcher: ['policy.publish', 'line.switch', 'request.read', 'line.read', 'stream'],
  admin: ['factory.read', 'department.manage', 'member.manage', 'grant.manage', 'integration.manage', 'alert.manage', 'audit.read'],
  tenant_admin: ['project.manage', 'key.manage', 'entitlement.read'],
  developer: ['invoke', 'request.read', 'export', 'stream', 'entitlement.read'],
  tenant_finance: ['bill.read', 'invoice.manage', 'export', 'price.read', 'contract.read', 'bill.invoice',
    'reconciliation.read', 'reconciliation.write', 'profit.read', 'profit.export', 'analytics.read'],
};

function errMsg(e: unknown): string {
  if (e instanceof ApiError) {
    const trail = e.traceId ? `（traceId: ${e.traceId}）` : '';
    return `${e.message} ${trail}`.trim();
  }
  return e instanceof Error ? e.message : String(e);
}

const scopeText = (s?: Scope): string => {
  if (!s) return '-';
  const parts = [`factory:${s.factoryId}`];
  if (s.tenantId) parts.push(`tenant:${s.tenantId}`);
  if (s.projectId) parts.push(`project:${s.projectId}`);
  if (s.resourceId) parts.push(`resource:${s.resourceId}`);
  return parts.join(' · ');
};

const fieldsText = (f?: string[]): string => (f && f.length ? f.join(', ') : '全部/无字段');

// 审计前后值敏感字段脱敏：命中保留字键名（input/output/key/token/prompt/content/messages/secret/credential/password/accesskey/…）不显示。
const SENSITIVE_KEYS = ['input', 'output', 'key', 'token', 'prompt', 'content', 'messages',
  'secret', 'credential', 'credentials', 'password', 'accesskey', 'apikey', 'secretkey', 'privatekey', 'authorization'];
function normKey(k: string): string { return k.replace(/[-_]/g, '').toLowerCase(); }
function isSensitiveKey(k: string): boolean {
  const n = normKey(k);
  return SENSITIVE_KEYS.some(s => normKey(s) === n) || n.includes('secret') || n.includes('password') || n.includes('credential');
}
function redact(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.map(redact);
  if (typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      o[k] = isSensitiveKey(k) ? '[已脱敏]' : redact(val);
    }
    return o;
  }
  return v;
}
function beforeAfterText(v: unknown): string {
  if (v === null || v === undefined) return '-';
  const r = redact(v);
  try {
    const s = typeof r === 'string' ? r : JSON.stringify(r);
    return s && s !== '{}' && s !== '[]' ? s : '-';
  } catch { return String(v); }
}

/* ==================== 工厂 ==================== */
export function FactoryPage({ notify }: PageProps) {
  const [factories, setFactories] = useState<Factory[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const load = useCallback(() => {
    apiV2<List<Factory>>('/api/v2/factories').then(r => setFactories(r.items)).catch(e => notify(errMsg(e), 'err'));
    apiFetch<Me>('/api/v2/me').then(setMe).catch(() => setMe(null));
  }, [notify]);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <div className="page-head">
        <div><div className="ph-t">工厂</div><div className="ph-d">默认工厂与当前身份上下文 · /api/v2</div></div>
        <div className="ph-a"><button className="btn" onClick={load}>↻ 刷新</button></div>
      </div>
      {factories && (
        <Card title="工厂" desc="工厂是经营核算单元，M0 单工厂">
          <table className="tbl">
            <thead><tr><th>ID</th><th>名称</th><th>版本</th><th>创建时间</th></tr></thead>
            <tbody>
              {factories.map(f => (
                <tr key={f.id}>
                  <td className="mono">{f.id}</td>
                  <td className="cell-main">{f.name}</td>
                  <td className="num">{f.revision}</td>
                  <td className="sub">{f.createdAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Card title="当前身份" desc="登录主体与生效授权" className="mt16">
        {me
          ? <div className="mb12">
              <div>主体 <b className="mono">{me.subject}</b> · 工厂 <b className="mono">{me.factoryId}</b></div>
              <div className="sub mt8">
                成员关系 {me.members.length} 条 · 生效授权 {me.grants.filter(g => !g.revoked).length} 条
              </div>
            </div>
          : <div className="sub">未取到身份上下文（/api/v2/me）</div>}
      </Card>
    </>
  );
}

/* ==================== 部门 ==================== */
export function DepartmentsPage({ notify }: PageProps) {
  const [items, setItems] = useState<Department[] | null>(null);
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    apiV2<List<Department>>('/api/v2/departments').then(r => setItems(r.items)).catch(e => notify(errMsg(e), 'err'));
  }, [notify]);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    if (!name.trim() || !reason.trim()) { notify('名称与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await apiV2<Department>('/api/v2/departments', { method: 'POST', body: JSON.stringify({ name, reason }), idempotencyKey: genIdempotencyKey() });
      notify(`已创建部门「${name}」`, 'ok'); setName(''); setReason(''); load();
    } catch (e) { notify(errMsg(e), 'err'); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="page-head">
        <div><div className="ph-t">部门</div><div className="ph-d">部门是成员与角色绑定的归属单元</div></div>
        <div className="ph-a"><button className="btn" onClick={load}>↻ 刷新</button></div>
      </div>
      <Card title="新建部门" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 200 }} placeholder="部门名称" value={name} onChange={e => setName(e.target.value)} />
          <input className="inp" style={{ width: 240 }} placeholder="原因" value={reason} onChange={e => setReason(e.target.value)} />
          <button className="btn pri" disabled={busy} onClick={create}>创建</button>
        </div>
      </Card>
      <Card title="部门列表" noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>ID</th><th>名称</th><th className="num">版本</th><th>创建时间</th><th>操作者</th></tr></thead>
            <tbody>
              {(items || []).map(d => (
                <tr key={d.id}><td className="mono">{d.id}</td><td className="cell-main">{d.name}</td><td className="num">{d.revision}</td><td className="sub">{d.createdAt}</td><td className="sub">{d.actorId}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/* ==================== 人员 ==================== */
export function MembersPage({ notify }: PageProps) {
  const [items, setItems] = useState<Membership[] | null>(null);
  const [subject, setSubject] = useState('');
  const [department, setDepartment] = useState('');
  const load = useCallback(() => {
    apiV2<List<Membership>>('/api/v2/members').then(r => setItems(r.items)).catch(e => notify(errMsg(e), 'err'));
  }, [notify]);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    if (!subject.trim() || !department.trim()) { notify('主体与部门必填', 'warn'); return; }
    try {
      await apiV2<Membership>('/api/v2/members', {
        method: 'POST', idempotencyKey: genIdempotencyKey(),
        body: JSON.stringify({ subject, department, enabled: true, reason: '加入部门' }),
      });
      notify(`已添加成员 ${subject}`, 'ok'); setSubject(''); setDepartment(''); load();
    } catch (e) { notify(errMsg(e), 'err'); }
  };
  const toggle = async (m: Membership) => {
    if (!window.confirm(`确认${m.enabled ? '停用' : '启用'} ${m.subject} 的成员关系？`)) return;
    const reason = window.prompt('变更原因', m.enabled ? '离组' : '重新启用') || '';
    if (!reason) { notify('原因必填', 'warn'); return; }
    try {
      await apiV2<Membership>(`/api/v2/members/${m.id}`, {
        method: 'PATCH', ifMatch: m.revision, idempotencyKey: genIdempotencyKey(),
        body: JSON.stringify({ enabled: !m.enabled, reason }),
      });
      notify('成员关系已更新', 'ok'); load();
    } catch (e) { notify(errMsg(e), 'err'); }
  };
  return (
    <>
      <div className="page-head">
        <div><div className="ph-t">人员</div><div className="ph-d">成员关系按工厂、主体、部门唯一，可多部门</div></div>
        <div className="ph-a"><button className="btn" onClick={load}>↻ 刷新</button></div>
      </div>
      <Card title="添加成员" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 200 }} placeholder="主体 ID (subject)" value={subject} onChange={e => setSubject(e.target.value)} />
          <input className="inp" style={{ width: 180 }} placeholder="部门 ID" value={department} onChange={e => setDepartment(e.target.value)} />
          <button className="btn pri" onClick={create}>添加</button>
        </div>
      </Card>
      <Card title="成员列表" noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>ID</th><th>主体</th><th>部门</th><th>状态</th><th className="num">版本</th><th></th></tr></thead>
            <tbody>
              {(items || []).map(m => (
                <tr key={m.id}>
                  <td className="mono">{m.id}</td><td className="cell-main">{m.subject}</td><td className="mono">{m.department}</td>
                  <td><StatusTag status={m.enabled ? 'active' : 'off'} /></td>
                  <td className="num">{m.revision}</td>
                  <td><button className="btn sm" onClick={() => toggle(m)}>{m.enabled ? '停用' : '启用'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/* ==================== 角色与授权 ==================== */
export function RolesPage({ notify }: PageProps) {
  const [items, setItems] = useState<RoleGrant[] | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ subject: '', department: '', role: 'developer', action: 'invoke', scope: emptyScope(), fields: '', effect: 'allow', reason: '' });
  const load = useCallback(() => {
    apiV2<List<RoleGrant>>('/api/v2/role-grants').then(r => setItems(r.items)).catch(e => notify(errMsg(e), 'err'));
  }, [notify]);
  useEffect(() => { load(); }, [load]);
  const set = (p: Partial<typeof form>) => setForm(f => ({ ...f, ...p }));
  const create = async () => {
    if (!form.subject.trim() || !form.department.trim() || !form.reason.trim()) { notify('主体、部门、原因必填', 'warn'); return; }
    try {
      await apiV2<RoleGrant>('/api/v2/role-grants', {
        method: 'POST', idempotencyKey: genIdempotencyKey(),
        body: JSON.stringify({
          subject: form.subject, department: form.department, role: form.role, action: form.action,
          scope: form.scope, fields: form.fields.split(',').map(s => s.trim()).filter(Boolean), effect: form.effect, reason: form.reason,
        }),
      });
      notify(`已授权 ${form.role}:${form.action}`, 'ok'); setOpen(false); load();
    } catch (e) { notify(errMsg(e), 'err'); }
  };
  const revoke = async (g: RoleGrant) => {
    if (!window.confirm(`确认撤销 ${g.subject} 的 ${g.action} 授权？撤销立即生效。`)) return;
    const reason = window.prompt('撤销原因', '调岗') || '';
    if (!reason) { notify('原因必填', 'warn'); return; }
    try {
      await apiV2<RoleGrant>(`/api/v2/role-grants/${g.id}`, {
        method: 'DELETE', ifMatch: g.revision, idempotencyKey: genIdempotencyKey(),
        body: JSON.stringify({ reason }),
      });
      notify('授权已撤销', 'ok'); load();
    } catch (e) { notify(errMsg(e), 'err'); }
  };
  const actions = ROLE_ACTIONS[form.role] || [];
  return (
    <>
      <div className="page-head">
        <div><div className="ph-t">角色与授权</div><div className="ph-d">授权 = 单动作 role_grant，按完整授权取并集，显式禁用优先</div></div>
        <div className="ph-a"><button className="btn pri" onClick={() => setOpen(true)}>＋ 新增授权</button><button className="btn" onClick={load}>↻ 刷新</button></div>
      </div>
      <Card title="授权预览" noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>主体</th><th>角色</th><th>动作</th><th>范围</th><th>可见字段</th><th>效果</th><th>状态</th><th></th></tr></thead>
            <tbody>
              {(items || []).map(g => (
                <tr key={g.id}>
                  <td className="mono">{g.subject}</td>
                  <td className="cell-main">{g.role}</td>
                  <td className="mono" title={`dept:${g.department}`}>{g.action}</td>
                  <td className="sub">{scopeText(g.scope)}</td>
                  <td className="sub">{fieldsText(g.fields)}</td>
                  <td><StatusTag status={g.effect === 'deny' ? 'err' : 'ok'} /></td>
                  <td>{g.revoked ? <StatusTag status="off" /> : <StatusTag status="active" />}</td>
                  <td>{!g.revoked && <button className="btn sm" onClick={() => revoke(g)}>撤销</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal open={open} title="新增授权" size="lg" onClose={() => setOpen(false)}
        footer={<><button className="btn" onClick={() => setOpen(false)}>取消</button><button className="btn pri" onClick={create}>创建授权</button></>}>
        <div className="grid2">
          <Field label="主体 subject" req><input className="inp w-full" value={form.subject} onChange={e => set({ subject: e.target.value })} /></Field>
          <Field label="部门 department" req><input className="inp w-full" value={form.department} onChange={e => set({ department: e.target.value })} /></Field>
          <Field label="角色" req>
            <select className="inp w-full" value={form.role} onChange={e => set({ role: e.target.value, action: (ROLE_ACTIONS[e.target.value] || [])[0] })}>
              {Object.keys(ROLE_ACTIONS).map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </Field>
          <Field label="动作" req>
            <select className="inp w-full" value={form.action} onChange={e => set({ action: e.target.value })}>
              {actions.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          </Field>
          <Field label="scope.tenantId" hint="企业角色必填"><input className="inp w-full" value={form.scope.tenantId} onChange={e => set({ scope: { ...form.scope, tenantId: e.target.value } })} /></Field>
          <Field label="scope.projectId"><input className="inp w-full" value={form.scope.projectId} onChange={e => set({ scope: { ...form.scope, projectId: e.target.value } })} /></Field>
          <Field label="可见字段 fields" hint="逗号分隔，空 = 无字段动作"><input className="inp w-full" value={form.fields} onChange={e => set({ fields: e.target.value })} /></Field>
          <Field label="effect" req>
            <select className="inp w-full" value={form.effect} onChange={e => set({ effect: e.target.value })}>
              <option value="allow">allow</option><option value="deny">deny</option>
            </select>
          </Field>
          <Field label="原因 reason" req><input className="inp w-full" value={form.reason} onChange={e => set({ reason: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ==================== 审计 ==================== */
export function AuditPage({ notify }: PageProps) {
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  const [actor, setActor] = useState('');
  const [target, setTarget] = useState('');
  const [trace, setTrace] = useState('');
  const load = useCallback(() => {
    const q = new URLSearchParams();
    if (actor) q.set('actorId', actor);
    if (target) q.set('targetId', target);
    if (trace) q.set('traceId', trace);
    const qs = q.toString();
    apiV2<List<AuditEntry>>(`/api/v2/audits${qs ? '?' + qs : ''}`).then(r => setItems(r.items)).catch(e => notify(errMsg(e), 'err'));
  }, [notify, actor, target, trace]);
  useEffect(() => { load(); }, [load]);
  return (
    <>
      <div className="page-head">
        <div><div className="ph-t">审计日志</div><div className="ph-d">记录动作、操作者、时间、原因、前后值与 traceId</div></div>
        <div className="ph-a"><button className="btn" onClick={load}>↻ 刷新</button></div>
      </div>
      <Card title="筛选" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 180 }} placeholder="actorId" value={actor} onChange={e => setActor(e.target.value)} />
          <input className="inp" style={{ width: 180 }} placeholder="targetId" value={target} onChange={e => setTarget(e.target.value)} />
          <input className="inp" style={{ width: 180 }} placeholder="traceId" value={trace} onChange={e => setTrace(e.target.value)} />
        </div>
      </Card>
      <Card title={`审计记录（${fmt((items || []).length)}）`} noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>时间</th><th>动作</th><th>目标</th><th>操作者</th><th>原因</th><th>变更前 before</th><th>变更后 after</th><th>traceId</th></tr></thead>
            <tbody>
              {(items || []).map(a => (
                <tr key={a.id}>
                  <td className="sub">{a.createdAt}</td>
                  <td className="mono">{a.action}</td>
                  <td className="mono">{a.targetId}</td>
                  <td className="cell-main">{a.actorId}</td>
                  <td className="sub">{a.reason}</td>
                  <td className="mono" title={beforeAfterText(a.before)} style={{ fontSize: 11, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{beforeAfterText(a.before)}</td>
                  <td className="mono" title={beforeAfterText(a.after)} style={{ fontSize: 11, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{beforeAfterText(a.after)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{a.traceId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}