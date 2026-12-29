import { useMemo, useState, type FormEvent } from 'react';
import type { PageProps } from '../../contract';
import {
  useV3Store, deptForAppId, deptOfGrant, deptOfGuarantee, deptOfDemand, deptOfUsageRow,
} from '../../mock';
import type { ActionResult, Identity, UserRecord, V3State } from '../../mock/types';
import { IDENTITY_META, scopeHint, visibleNav } from '../../permissions';
import { AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, PageHeader, Tag } from '../../shell/ui';
import { dateTime, Field, Search, Select, Table } from './shared';

const roles: Record<string, string> = {
  admin: '管理员', compute_admin: '算力管理员', model_engineer: '模型工程师',
  qa: '质量管理员', planner: '生产计划员', ops: '运营人员', app_owner: '部门负责人', sys_admin: '系统管理员',
};
const roleOptions = Object.entries(roles);

/** 用户范围按部门展示：优先 scope.depts，其次旧 appId 映射部门，最后用户所属部门。 */
function scopeDeptsOf(state: V3State, item: UserRecord): string[] {
  if (item.scope === 'all') return [];
  const scope = item.scope;
  if (Array.isArray(scope.depts) && scope.depts.length > 0) return [...new Set(scope.depts)];
  const mapped = (scope.appIds || []).map((id) => deptForAppId(id, state.apps)).filter((d) => d && d !== '未分配部门');
  if (mapped.length > 0) return [...new Set(mapped)];
  return item.dept ? [item.dept] : [];
}

function describeScope(state: V3State, item: UserRecord): string {
  if (item.scope === 'all') return '全部对象（全部部门）';
  const depts = scopeDeptsOf(state, item);
  return depts.length > 0 ? `部门：${depts.join('、')}` : '未指定部门范围';
}

function availableDepts(state: V3State): string[] {
  const set = new Set<string>();
  for (const u of state.users) if (u.dept && u.dept !== '平台运营') set.add(u.dept);
  for (const g of state.grants) set.add(deptOfGrant(g, state.apps));
  for (const g of state.guarantees) set.add(deptOfGuarantee(g, state.apps));
  for (const d of state.demands) set.add(deptOfDemand(d, state.apps));
  for (const day of Object.values(state.usageDays)) {
    for (const row of day.rows) set.add(deptOfUsageRow(row, state.apps));
  }
  set.delete('未分配部门');
  return [...set].filter(Boolean);
}

export function UsersPage(props: PageProps) {
  const { state, scenario, identityEpoch } = useV3Store();
  return <UsersView key={scenario + ':' + identityEpoch + ':' + (props.query.get('id') || '')} {...props} users={state.users} />;
}

function UsersView({ users, query, notify }: PageProps & { users: UserRecord[] }) {
  const { state, identity, identityInfo } = useV3Store();
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState<Identity>('operator');
  const [selected, setSelected] = useState(query.get('id') || '');
  const user = users.find((item) => item.id === selected);
  const term = search.trim().toLowerCase();
  const visibleUsers = users.filter((item) =>
    (!status || item.status === status) && (!role || item.roles.includes(role)) &&
    [item.id, item.name, item.dept, item.email, describeScope(state, item)].some((value) => value.toLowerCase().includes(term)));

  return <div className="v3-page" data-testid="page-P19">
    <PageHeader title="用户与权限" subtitle="管理用户资料、角色和账号状态。" actions={
      <button className="v3-btn primary" data-testid="btn-add-user" onClick={() => setSelected('new')}>新增用户</button>} />
    <section className="v3-card"><div className="v3-card-b">
      <FilterBar>
        <Search label="搜索用户、部门或邮箱" value={search} onChange={setSearch} />
        <Select label="筛选角色" value={role} onChange={setRole} options={roleOptions} empty="全部角色" />
        <Select label="筛选账号状态" value={status} onChange={setStatus} options={[['active', '启用'], ['disabled', '停用']]} empty="全部状态" />
      </FilterBar>
      {visibleUsers.length ? <Table headers={['用户', '部门', '角色', '可访问范围', '状态']}>
        {visibleUsers.map((item) => <tr key={item.id} data-testid="user-row">
          <td><button className="v3-btn sm" onClick={() => setSelected(item.id)}>{item.name}</button><div className="v3-help">{item.id}</div></td>
          <td>{item.dept || '—'}</td>
          <td><div className="v3-btn-row">{item.roles.map((key) => <Tag key={key}>{roles[key] || key}</Tag>)}{!item.roles.length && '—'}</div></td>
          <td>{describeScope(state, item)}</td>
          <td><Tag tone={item.status === 'active' ? 'ok' : 'ghost'} dot>{item.status === 'active' ? '启用' : '停用'}</Tag></td>
        </tr>)}
      </Table> : <EmptyState icon="users" title={users.length ? '没有符合筛选条件的用户' : '暂无用户'} desc="可调整筛选条件或新增用户。" />}
    </div></section>
    <section className="v3-card" data-testid="role-menu-preview">
      <div className="v3-card-h"><span className="v3-card-title">演示身份菜单预览</span><Tag tone="info">当前身份 · {identityInfo.name}</Tag></div>
      <div className="v3-card-b">
        <FilterBar><Select label="选择预览身份" value={preview} onChange={(value) => setPreview(value === 'appowner' ? 'appowner' : 'operator')}
          options={[['operator', '综合操作员'], ['appowner', '部门负责人（客服部）']]} /></FilterBar>
        <AlertBar>{scopeHint(preview, state)}</AlertBar>
        <p className="v3-muted">当前使用{IDENTITY_META[identity].name}身份。部门负责人按本部门与已授权服务过滤对象，仅可见被允许的页面，成本字段及相关入口隐藏。</p>
        <KeyValue cols={1} items={visibleNav(preview).map((group) => ({
          label: group.promoted ? group.label + '（一级直达）' : group.label,
          value: group.direct ? '直接打开页面' : group.items.map((item) => item.label).join('、'),
        }))} />
      </div>
    </section>
    {(user || selected === 'new') && <UserEditor key={selected} user={user} scope={user ? describeScope(state, user) : undefined} onClose={() => setSelected('')} notify={notify} />}
  </div>;
}

type UserConfirmation = { kind: 'toggle' } | { kind: 'revoke'; role: string };

function UserEditor({ user, scope, onClose, notify }: {
  user?: UserRecord; scope?: string; onClose: () => void; notify: PageProps['notify'];
}) {
  const { state, actions } = useV3Store();
  const [name, setName] = useState(user?.name || '');
  const [dept, setDept] = useState(user?.dept || '');
  const [email, setEmail] = useState(user?.email || '');
  const [initialRole, setInitialRole] = useState('app_owner');
  const [selectedDepts, setSelectedDepts] = useState<string[]>([]);
  const [grant, setGrant] = useState('');
  const deptChoices = useMemo(() => availableDepts(state), [state]);
  const [confirm, setConfirm] = useState<UserConfirmation | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lastAdmin = user?.status === 'active' && user.roles.includes('admin') &&
    state.users.filter((item) => item.status === 'active' && item.roles.includes('admin')).length === 1;

  function report(result: ActionResult, message: string) {
    setError(result.ok ? '' : result.error || '操作失败');
    setNotice(result.ok ? message : '');
    return result.ok;
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const profile = { name, dept, email: email.trim() };
    if (user) {
      report(actions.updateUser({ userId: user.id, ...profile }), '用户资料已保存。');
    } else if (report(actions.createUser({
      ...profile,
      roles: [initialRole],
      scope: (initialRole === 'app_owner' ? { appIds: [], depts: selectedDepts } : 'all') as 'all' | { appIds: string[] },
    }), '用户已新增。')) {
      notify('用户已新增。', 'ok');
      onClose();
    }
  }

  function confirmChange() {
    if (!user || !confirm) return;
    if (confirm.kind === 'revoke') {
      report(actions.revokeRole({ userId: user.id, role: confirm.role }), '角色已撤销。');
    } else {
      const enabled = user.status === 'disabled';
      report(actions.toggleUserStatus({ userId: user.id, enabled }), enabled ? '账号已启用。' : '账号已停用。');
    }
    setConfirm(null);
  }

  const enabled = user?.status === 'active';
  return <>
    <Drawer open title={user ? user.name : '新增用户'} subtitle={user?.id} onClose={() => confirm ? setConfirm(null) : onClose()}>
      {error && <div role="alert"><AlertBar tone="err">{error}</AlertBar></div>}
      {notice && <div role="status"><AlertBar tone="ok">{notice}</AlertBar></div>}
      <form onSubmit={save}>
        <div className="v3-form-grid">
          <Field label="用户名"><input className="v3-input" value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label="部门"><input className="v3-input" value={dept} onChange={(event) => setDept(event.target.value)} /></Field>
          <Field label="邮箱" full><input className="v3-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
          {!user && <Field label="初始角色">
            <Select label="初始角色" value={initialRole} onChange={setInitialRole} options={roleOptions} />
          </Field>}
        </div>
        {!user && initialRole === 'app_owner' && <fieldset>
          <legend>可访问部门</legend>
          {deptChoices.length ? deptChoices.map((dept) => <label key={dept} className="v3-checkbox-row">
            <input type="checkbox" checked={selectedDepts.includes(dept)} onChange={(event) =>
              setSelectedDepts(event.target.checked ? [...selectedDepts, dept] : selectedDepts.filter((d) => d !== dept))} />{dept}
          </label>) : <span className="v3-muted">暂无部门可分配。</span>}
          <div className="v3-small v3-muted" style={{ marginTop: 6 }}>部门负责人默认仅可见所选部门与已授权服务，成本字段及相关入口隐藏。</div>
        </fieldset>}
        <div className="v3-form-actions"><LoadingButton type="submit">{user ? '保存资料' : '创建用户'}</LoadingButton></div>
      </form>
      {user && <>
        <KeyValue items={[
          { label: '可访问范围', value: scope }, { label: '账号状态', value: enabled ? '启用' : '停用' },
          { label: '创建时间', value: dateTime(user.createdAt) },
        ]} />
        <h3>已授予角色</h3>
        <div className="v3-btn-row">{user.roles.map((role) =>
          <button key={role} className="v3-btn sm" data-testid="btn-revoke-role" onClick={() => setConfirm({ kind: 'revoke', role })}>
            撤销{roles[role] || role}
          </button>)}{!user.roles.length && <span className="v3-muted">暂无角色</span>}</div>
        <div className="v3-form-actions">
          <Select label="待授予角色" value={grant} onChange={setGrant} empty="选择待授予角色" options={roleOptions.filter(([role]) => !user.roles.includes(role))} />
          <button className="v3-btn" data-testid="btn-grant-role" disabled={!grant} onClick={() => {
            if (report(actions.grantRole({ userId: user.id, role: grant }), '角色已授予。')) setGrant('');
          }}>授予角色</button>
          <button className="v3-btn" data-testid="btn-toggle-user" onClick={() => setConfirm({ kind: 'toggle' })}>{enabled ? '停用账号' : '启用账号'}</button>
        </div>
        {lastAdmin && <AlertBar tone="warn">此账号是最后一位有效管理员。停用账号或撤销其管理员角色会被拒绝。</AlertBar>}
      </>}
    </Drawer>
    <ConfirmDialog open={!!confirm} title={confirm?.kind === 'revoke' ? '撤销角色' : enabled ? '停用账号' : '启用账号'}
      tone={confirm?.kind === 'revoke' || enabled ? 'danger' : 'brand'}
      impact={confirm?.kind === 'revoke' ? '撤销后，该用户失去此角色对应的权限。' : enabled ? '停用后，该账号无法使用其权限，重新启用可恢复。' : '启用后，账号恢复其已分配的角色权限。'}
      onCancel={() => setConfirm(null)} onConfirm={confirmChange}>
      {user?.name}{confirm?.kind === 'revoke' && ' · ' + (roles[confirm.role] || confirm.role)}
    </ConfirmDialog>
  </>;
}
