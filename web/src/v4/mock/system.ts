/**
 * 系统域 Mock（基线 stub，由「监控分析与系统」Track 替换扩展）。
 * 当前最小实现：工厂设置编辑（仅管理员）、用户角色/状态管理（仅管理员，保留至少一名可用管理员）、
 * 按角色过滤的操作日志读取（管理员全厂 / 操作员本人 / 查看者无）。
 */
import type { AuditLog, User, V4State } from './types';
import type { Role } from '../permissions';
import { auditScopeOf, can, ROLE_LABEL } from '../permissions';
import { currentActor } from './core';
import { getRole, tx } from './store';

export const systemSelectors = {
  users: (s: V4State) => s.users,
  auditLogs: (s: V4State) => s.auditLogs,
  settings: (s: V4State) => s.settings,
  /** 按当前角色可见的操作日志：管理员全厂；操作员仅本人；查看者无。 */
  auditLogsForRole: (s: V4State, role: Role): AuditLog[] => {
    const scope = auditScopeOf(role);
    if (scope === 'none') return [];
    const sorted = [...s.auditLogs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    if (scope === 'all') return sorted;
    const actor = currentActor(s, role);
    return sorted.filter((l) => l.actorId === actor.id);
  },
  visibleUsers: (s: V4State, role: Role): User[] => (role === 'admin' ? s.users : []),
  roleLabelOf: (role: Role): string => ROLE_LABEL[role],
};

export const systemActions = {
  /** 编辑工厂设置（仅管理员）。 */
  updateFactorySettings(patch: { name?: string; owner?: string; timezone?: string; gatewaySummary?: string; monitoringRetention?: string }): V4State['settings'] {
    return tx(
      (draft) => {
        const before = `${draft.settings.factoryName} / ${draft.settings.owner} / ${draft.settings.timezone}`;
        if (patch.name !== undefined) {
          const name = patch.name.trim();
          if (!name) throw new Error('工厂名称不能为空');
          draft.settings.factoryName = name;
          if (draft.factory) draft.factory.name = name;
        }
        if (patch.owner !== undefined) {
          draft.settings.owner = patch.owner.trim();
          if (draft.factory) draft.factory.owner = patch.owner.trim();
        }
        if (patch.timezone !== undefined) {
          if (!patch.timezone) throw new Error('时区不能为空');
          draft.settings.timezone = patch.timezone;
          if (draft.factory) draft.factory.timezone = patch.timezone;
        }
        if (patch.gatewaySummary !== undefined) draft.settings.gatewaySummary = patch.gatewaySummary;
        if (patch.monitoringRetention !== undefined) draft.settings.monitoringRetention = patch.monitoringRetention;
        draft.settings.updatedAt = draft.clock;
        return draft.settings;
      },
      {
        action: '编辑工厂设置',
        objectType: 'settings',
        objectId: draftIdSafe(),
        objectName: '工厂设置',
        before: '旧设置（记录于状态）',
        after: '已更新工厂基础资料',
        permission: 'system:edit',
      },
    );
  },

  /** 启用/停用用户（仅管理员）；必须保留至少一名可用管理员。 */
  setUserStatus(userId: string, status: User['status']): User {
    return tx(
      (draft) => {
        const u = draft.users.find((x) => x.id === userId || x.account === userId);
        if (!u) throw new Error(`用户不存在：${userId}`);
        if (status === '停用') {
          const activeAdmins = draft.users.filter((x) => x.role === 'admin' && x.status === '正常' && x.id !== u.id);
          if (u.role === 'admin' && activeAdmins.length === 0) throw new Error('必须保留至少一名可用管理员');
        }
        u.status = status;
        return u;
      },
      {
        action: status === '停用' ? '停用用户' : '启用用户',
        objectType: 'user',
        objectId: userId,
        objectName: userId,
        permission: 'user:manage',
      },
    );
  },

  /** 调整用户角色（仅管理员）；必须保留至少一名可用管理员。 */
  setUserRole(userId: string, role: Role): User {
    return tx(
      (draft) => {
        const u = draft.users.find((x) => x.id === userId || x.account === userId);
        if (!u) throw new Error(`用户不存在：${userId}`);
        if (u.role === 'admin' && role !== 'admin') {
          const activeAdmins = draft.users.filter((x) => x.role === 'admin' && x.status === '正常' && x.id !== u.id);
          if (activeAdmins.length === 0) throw new Error('必须保留至少一名可用管理员');
        }
        if (!can(getRole(), 'user:manage')) throw new Error('仅管理员可管理用户角色');
        u.role = role;
        return u;
      },
      {
        action: '调整用户角色',
        objectType: 'user',
        objectId: userId,
        objectName: userId,
        after: `角色变更为 ${ROLE_LABEL[role]}`,
        permission: 'user:manage',
      },
    );
  },
};

function draftIdSafe(): string {
  return 'factory';
}

export const systemStubsNote = 'system.ts 为基线最小实现，后续由监控分析与系统 Track 扩展。';