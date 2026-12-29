import { useState, type FormEvent } from 'react';
import { Btn, EmptyState, Field, Modal, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { getRole, useV4Store } from '../../mock/store';
import { canUseSystem, systemActions, systemSelectors } from '../../mock/system';
import type { User, V4State } from '../../mock/types';
import { isRole, ROLE_LABEL, ROLE_LIST } from '../../permissions';
import { Details, FormError } from './details';

const rolePermissions = [
  ['总览、监控、分析、成本及业务详情', '查看', '查看', '查看'],
  ['节点接管、建群、分组、模型与评测登记、发布', '管理', '操作', '只读'],
  ['产品线准入、产线启停与扩缩、客户需求及保障', '管理', '操作', '只读'],
  ['调度配置、模拟调用、告警处理及规则', '管理', '操作', '只读'],
  ['工厂设置', '编辑', '只读', '只读'],
  ['用户角色、永久删除未引用草稿', '管理', '无', '无'],
  ['操作日志', '全厂', '仅本人', '无'],
];

type UserDialog = { kind: 'add' } | { kind: 'role' | 'status'; id: string };

function UserEditor({ dialog, user, close, saved }: {
  dialog: UserDialog; user?: User; close: () => void; saved: (message: string) => void;
}) {
  const [error, setError] = useState('');
  const add = dialog.kind === 'add';
  const changeRole = dialog.kind === 'role';
  const stop = user?.status === '正常';
  const title = add ? '新增用户' : changeRole ? '调整用户角色' : stop ? '停用用户' : '启用用户';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const role = data.get('role');
    try {
      if (dialog.kind === 'status' && user) {
        systemActions.setUserStatus(user.id, stop ? '停用' : '正常', stop ? String(data.get('reason')) : undefined);
      } else if (isRole(role)) {
        if (add) systemActions.addUser({
          name: String(data.get('name')), account: String(data.get('account')), org: String(data.get('org')), role,
        });
        else if (user) systemActions.setUserRole(user.id, role);
      }
      saved(`${title}成功。`);
    } catch (error) {
      setError((error as Error).message);
    }
  }

  return (
    <Modal open title={title} onClose={close} testId="user-editor" footer={
      <><Btn onClick={close}>取消</Btn><Btn type="submit" form="v4-user-form"
        variant={dialog.kind === 'status' && stop ? 'danger' : 'primary'}>{dialog.kind === 'status' ? title : '保存'}</Btn></>
    }>
      <form id="v4-user-form" onSubmit={submit}>
        {add && ([['name', '用户姓名'], ['account', '账号'], ['org', '组织']] as const).map(([name, label]) =>
          <Field key={name} label={label} htmlFor={`user-${name}`} required>
            <input className="v4-input" id={`user-${name}`} name={name} maxLength={64} required />
          </Field>)}
        {user && <Details fields={[[ '用户', `${user.name} · ${user.account}` ], ['当前角色', ROLE_LABEL[user.role]]]} />}
        {(add || changeRole) &&
          <Field label="固定角色" htmlFor="user-role" required>
            <select className="v4-select" id="user-role" name="role" defaultValue={user?.role ?? 'viewer'}>
              {ROLE_LIST.map((role) => <option key={role} value={role}>{ROLE_LABEL[role]}</option>)}
            </select>
          </Field>}
        {dialog.kind === 'status' && <p>{stop ? '停用后，该账号将无法访问受限系统数据。' : '启用后，该账号恢复当前角色的系统权限。'}</p>}
        {dialog.kind === 'status' && stop &&
          <Field label="停用原因" htmlFor="user-status-reason" required>
            <input className="v4-input" id="user-status-reason" name="reason" maxLength={160} required />
          </Field>}
        <FormError message={error} />
      </form>
    </Modal>
  );
}

function UserManagement({ state }: { state: V4State }) {
  const users = systemSelectors.visibleUsers(state, getRole());
  const [dialog, setDialog] = useState<UserDialog>();
  const [message, setMessage] = useState('');
  const editingUser = dialog && 'id' in dialog ? users.find((item) => item.id === dialog.id) : undefined;
  const open = (next: UserDialog) => { setMessage(''); setDialog(next); };
  return <>
    <Panel title="工厂用户" actions={<Btn variant="primary" data-testid="add-user" onClick={() => open({ kind: 'add' })}>新增用户</Btn>}>
      {message && <p role="status">{message}</p>}
      {users.length ? <div className="v4-system-table" tabIndex={0} role="region" aria-label="工厂用户列表">
        <table className="v4-table">
          <thead><tr>{['用户', '所属工厂', '组织', '角色', '状态', '操作'].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{users.map((user) =>
            <tr key={user.id} data-user-id={user.id}>
              <td><strong>{user.name}</strong><br /><span className="v4-muted">{user.account}</span></td>
              <td>{state.factory?.name ?? '待建厂'}</td>
              <td>{user.org}</td><td>{ROLE_LABEL[user.role]}</td>
              <td><StatusBadge status={user.status} /></td>
              <td><Btn size="sm" variant="ghost" onClick={() => open({ kind: 'role', id: user.id })}>调整角色</Btn>
                <Btn size="sm" variant="ghost" onClick={() => open({ kind: 'status', id: user.id })}>
                  {user.status === '正常' ? '停用' : '启用'}
                </Btn></td>
            </tr>)}</tbody>
        </table>
      </div> : <EmptyState title="当前工厂暂无用户" action={<Btn onClick={() => open({ kind: 'add' })}>新增用户</Btn>} />}
    </Panel>
    <Panel title="固定角色权限">
      <div className="v4-system-table" tabIndex={0} role="region" aria-label="固定角色权限对照">
        <table className="v4-table">
          <thead><tr><th scope="col">功能</th>{ROLE_LIST.map((role) => <th scope="col" key={role}>{ROLE_LABEL[role]}</th>)}</tr></thead>
          <tbody>{rolePermissions.map(([label, ...roles]) =>
            <tr key={label}><th scope="row">{label}</th>{roles.map((value, index) => <td key={ROLE_LIST[index]}>{value}</td>)}</tr>
          )}</tbody>
        </table>
      </div>
    </Panel>
    {dialog && (dialog.kind === 'add' || editingUser) &&
      <UserEditor dialog={dialog} user={editingUser} close={() => setDialog(undefined)}
        saved={(status) => { setDialog(undefined); setMessage(status); }} />}
  </>;
}

export default function P30Page() {
  const state = useV4Store();
  const role = getRole();
  return (
    <div className="v4-page" data-testid="page-P30">
      <PageHeader title="用户与权限" />
      {canUseSystem(state, role, 'user:manage')
        ? <UserManagement state={state} key={state.scenario} />
        : <Panel><EmptyState title="无权限访问" description="需要当前工厂的可用管理员身份。" /></Panel>}
    </div>
  );
}
