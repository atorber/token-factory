import type { AuditLog, Factory, User, V4State } from './types';
import { auditScopeOf, can, isRole, ROLE_LABEL, type Action, type Role } from '../permissions';
import { currentActor } from './core';
import { getRole, getState, tx, TxPermissionError, type TxMeta } from './store';

export const BEIJING_TIMEZONE = 'Asia/Shanghai';

type FactoryPatch = Partial<Pick<Factory, 'name' | 'code' | 'centerId' | 'owner' | 'timezone'>> &
  Partial<Pick<V4State['settings'], 'gatewaySummary' | 'monitoringRetention'>>;
type NewUser = Pick<User, 'name' | 'account' | 'org' | 'role'>;
type AuditFilters = Partial<{ role: Role; objectType: string; action: string; result: string }>;

function inFactory(state: V4State, user: User): boolean {
  return user.factoryId === (state.factory?.id ?? null) ||
    (state.scenario === 'fresh' && user.factoryId === null);
}

function activeUser(state: V4State, role: Role): User | undefined {
  const actor = currentActor(state, role);
  return state.users.find((u) => u.id === actor.id && u.role === role && u.status === '正常' && inFactory(state, u)) ??
    state.users.find((u) => u.role === role && u.status === '正常' && inFactory(state, u));
}

export function canUseSystem(state: V4State, role: Role, action: Action): boolean {
  return can(role, action) && Boolean(activeUser(state, role));
}

export function factoryCenterLock(state: V4State): string | undefined {
  if (state.productionLines.some((line) => !['待部署', '部署中', '预热中'].includes(line.status)) ||
      state.instances.some((instance) => instance.status === '运行中')) {
    return '工厂已投产，直接更换中心会影响现有生产线与资源归属。';
  }
  if (state.nodes.some((node) => node.factoryId === state.factory?.id)) {
    return '工厂已分配节点，请先在算力中心移出节点。';
  }
}

const sensitiveAuditText = /[\r\n{}<>]|[A-Za-z_]\w{2,}\s*=|(?:password|passwd|secret|credential|authorization|api[ _-]?key|access[ _-]?token|request[ _-]?(?:body|payload)|bearer\s|private[ _-]?key|口令|密码|密钥|凭据|请求正文|环境变量)|(?:sk|ghp|github_pat)[_-][\w-]{6,}|\bAKIA[A-Z0-9]{12,}|:\/\/[^\s/]*@/i;

function auditText(value?: string): string | undefined {
  if (!value) return undefined;
  return sensitiveAuditText.test(value) || value.length > 300 ? '（已脱敏）' : value;
}

function publicAudit(log: AuditLog): AuditLog {
  const failure = log.result.startsWith('失败');
  const error = failure ? auditText(log.result.replace(/^失败[：:]?\s*/, '')) : undefined;
  return {
    id: log.id,
    at: log.at,
    actorId: auditText(log.actorId) ?? '—',
    actorName: auditText(log.actorName) ?? '—',
    role: log.role,
    action: auditText(log.action) ?? '—',
    objectType: auditText(log.objectType) ?? '—',
    objectId: auditText(log.objectId) ?? '—',
    objectName: auditText(log.objectName),
    taskId: auditText(log.taskId),
    reason: auditText(log.reason),
    before: auditText(log.before),
    after: failure ? undefined : auditText(log.after),
    result: failure ? (error ? `失败：${error}` : '失败') : auditText(log.result) ?? '—',
  };
}

function auditLogsForRole(state: V4State, role: Role, filters: AuditFilters = {}): AuditLog[] {
  const scope = auditScopeOf(role);
  const actor = activeUser(state, role);
  if (!actor || scope === 'none') return [];
  return [...state.auditLogs].reverse()
    .filter((log) => scope === 'all' || log.actorId === actor.id)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map(publicAudit)
    .filter((log) =>
      (!filters.role || log.role === filters.role) &&
      (!filters.objectType || log.objectType === filters.objectType) &&
      (!filters.action || log.action === filters.action) &&
      (!filters.result || auditResult(log) === filters.result));
}

export function auditResult(log: AuditLog): string {
  return log.result.startsWith('失败') ? '失败' : log.result;
}

function visibleUsers(state: V4State, role: Role): User[] {
  return canUseSystem(state, role, 'user:manage') ? state.users.filter((u) => inFactory(state, u)) : [];
}

export const systemSelectors = {
  users: (s: V4State) => visibleUsers(s, getRole()),
  auditLogs: (s: V4State) => auditLogsForRole(s, getRole()),
  settings: (s: V4State) => s.settings,
  auditLogsForRole,
  visibleUsers,
  roleLabelOf: (role: Role): string => ROLE_LABEL[role],
};

function systemTx<T>(permission: 'system:edit' | 'user:manage', meta: TxMeta, change: (draft: V4State) => T): T {
  // 在事务内拒绝权限，以便共享 store 同样记录这类失败。
  meta.permission = 'demo:control';
  return tx((draft) => {
    const role = getRole();
    if (!can(role, permission)) throw new TxPermissionError('无权限：仅管理员可执行此操作');
    const actor = activeUser(draft, role);
    if (!actor) throw new TxPermissionError('当前演示身份已停用或撤权');
    meta.actorName = auditText(actor.name);
    return change(draft);
  }, meta);
}

function requiredText(input: string, label: string, max = 64): string {
  const value = input.trim();
  if (!value) throw new Error(`${label}不能为空`);
  if (value.length > max || auditText(value) !== value) throw new Error(`${label}格式不正确`);
  return value;
}

function factorySummary(factory: Factory): string {
  return `${factory.code} · ${factory.name} · ${factory.centerId} · ${factory.timezone} · ${factory.owner}`;
}

function userSummary(user: User): string {
  return `${ROLE_LABEL[user.role]} · ${user.status} · ${user.org}`;
}

function editUser(userId: string, action: string, patch: Partial<Pick<User, 'role' | 'status'>>, reason?: string): User {
  const meta: TxMeta = { action, objectType: 'user', objectId: auditText(userId) };
  return systemTx('user:manage', meta, (draft) => {
    const user = draft.users.find((u) => inFactory(draft, u) && (u.id === userId || u.account === userId));
    if (!user) throw new Error('当前工厂中没有匹配的用户');
    meta.objectId = auditText(user.id);
    meta.objectName = auditText(user.name);
    if (patch.role !== undefined && !isRole(patch.role)) throw new Error('请选择有效角色');
    if (patch.status !== undefined && !['正常', '停用'].includes(patch.status)) throw new Error('请选择有效状态');
    if (reason !== undefined) meta.reason = requiredText(reason, '停用原因', 160);
    const next = { ...user, ...patch };
    meta.before = auditText(userSummary(user));
    const removesAdmin = user.role === 'admin' && user.status === '正常' &&
      (next.role !== 'admin' || next.status !== '正常');
    if (removesAdmin && !draft.users.some((u) =>
      u.id !== user.id && inFactory(draft, u) && u.role === 'admin' && u.status === '正常')) {
      throw new Error('必须保留至少一名可用管理员');
    }
    Object.assign(user, next);
    meta.after = auditText(userSummary(user));
    return user;
  });
}

export const systemActions = {
  updateFactorySettings(patch: FactoryPatch): V4State['settings'] {
    const current = getState().factory;
    const meta: TxMeta = {
      action: '编辑工厂设置', objectType: 'settings', objectId: current?.id,
      objectName: auditText(current?.name) ?? '工厂设置',
    };
    return systemTx('system:edit', meta, (draft) => {
      const factory = draft.factory;
      if (!factory) throw new Error('请先在算力中心创建工厂');
      meta.before = auditText(factorySummary(factory));
      const name = patch.name === undefined ? factory.name : requiredText(patch.name, '工厂名称');
      const owner = patch.owner === undefined ? factory.owner : requiredText(patch.owner, '负责人');
      const code = patch.code === undefined ? factory.code : patch.code.trim().toUpperCase();
      if (patch.code !== undefined && !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code)) {
        throw new Error('工厂编码须为 1–32 位字母、数字、下划线或连字符，且以字母或数字开头');
      }
      const timezone = patch.timezone ?? factory.timezone;
      if (patch.timezone !== undefined && timezone !== BEIJING_TIMEZONE) throw new Error('请选择北京时间（UTC+08:00）');
      const centerKey = patch.centerId?.trim();
      const center = draft.centers.find((c) => c.id === centerKey || c.code === centerKey);
      if (patch.centerId !== undefined && !center) throw new Error('请选择有效算力中心');
      const centerId = center?.id ?? factory.centerId;
      if (centerId !== factory.centerId) {
        const reason = factoryCenterLock(draft);
        if (reason) throw new Error(reason);
      }
      // 首期只有一个工厂。其稳定 ID 不随资料编码改动。
      Object.assign(factory, { name, code, centerId, owner, timezone });
      draft.settings = {
        ...draft.settings, factoryName: name, factoryCode: code, centerId, owner, timezone,
        gatewaySummary: patch.gatewaySummary === undefined ? draft.settings.gatewaySummary : requiredText(patch.gatewaySummary, '网关摘要', 180),
        monitoringRetention: patch.monitoringRetention === undefined ? draft.settings.monitoringRetention : requiredText(patch.monitoringRetention, '监控保留期'),
        updatedAt: draft.clock,
      };
      meta.after = auditText(factorySummary(factory));
      return draft.settings;
    });
  },

  addUser(payload: NewUser): User {
    const meta: TxMeta = { action: '新增用户', objectType: 'user' };
    return systemTx('user:manage', meta, (draft) => {
      const account = payload.account.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(account) || auditText(account) !== account) {
        throw new Error('账号须以字母或数字开头，仅包含字母、数字、点、下划线或连字符');
      }
      if (draft.users.some((u) => u.account.toLowerCase() === account)) throw new Error('账号已存在');
      if (!isRole(payload.role)) throw new Error('请选择有效角色');
      const user: User = {
        id: `USER-${draft.seq + 1}`, account,
        name: requiredText(payload.name, '用户姓名'), org: requiredText(payload.org, '组织'),
        role: payload.role, factoryId: draft.factory?.id ?? null, status: '正常',
      };
      draft.users.push(user);
      meta.objectId = user.id;
      meta.objectName = auditText(user.name);
      meta.after = auditText(userSummary(user));
      return user;
    });
  },

  setUserStatus(userId: string, status: User['status'], reason?: string): User {
    return editUser(userId, status === '停用' ? '停用用户' : '启用用户', { status }, reason);
  },

  setUserRole(userId: string, role: Role): User {
    return editUser(userId, '调整用户角色', { role });
  },
};
