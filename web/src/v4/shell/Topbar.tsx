import { useState } from 'react';
import type { Role } from '../permissions';
import { ROLE_LABEL } from '../permissions';
import type { Scenario, V4State } from '../mock/types';
import { advanceClock, getState, injectFault, recoverFault, resetScenario, setRole, switchScenario } from '../mock/store';
import { currentActor } from '../mock/core';
import { fmtClock, formatInt } from '../format';
import { navigate } from '../router';
import { Badge, Btn, Modal, StatusBadge } from '../components/ui';

export interface TopbarProps {
  state: V4State;
  role: Role;
  scenario: Scenario;
  onOpenSearch: () => void;
  onToggleSidebar: () => void;
}

const SCENARIO_LABEL: Record<Scenario, string> = { fresh: '从零建厂', ops: '日常运营' };

export function Topbar({ state, role, scenario, onOpenSearch, onToggleSidebar }: TopbarProps) {
  const [resetOpen, setResetOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const actor = currentActor(state, role);
  const user = state.users.find((u) => u.id === actor.id);
  const activeAlerts = state.alerts.filter((a) => a.status === '待确认' || a.status === '处理中');
  const activeFaults = state.faults.filter((f) => f.status === 'active');
  const recentAlerts = [...state.alerts]
    .sort((a, b) => {
      const rank = (s: string) => (s === '待确认' || s === '处理中' ? 0 : s === '已恢复' ? 1 : 2);
      return rank(a.status) - rank(b.status) || Date.parse(b.startedAt) - Date.parse(a.startedAt);
    })
    .slice(0, 6);

  const flash = (tone: 'ok' | 'err', text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((cur) => (cur && cur.text === text ? null : cur)), 3200);
  };

  const handleScenario = (next: Scenario) => {
    if (next === scenario) return;
    const dirty = Boolean((window as unknown as { __v4Dirty?: boolean }).__v4Dirty);
    if (dirty && !window.confirm('当前页面有未保存的表单内容，切换场景将保留其已保存数据。确定切换？')) return;
    if (dirty) (window as unknown as { __v4Dirty?: boolean }).__v4Dirty = false;
    try {
      switchScenario(next);
      setAlertsOpen(false);
      flash('ok', `已切换到「${SCENARIO_LABEL[next]}」场景（两场景数据独立保存）`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleAdvance = () => {
    try {
      advanceClock(60 * 60 * 1000);
      flash('ok', `模拟时钟已推进到 ${fmtClock(getState().clock)}`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleInject = () => {
    try {
      const f = injectFault();
      flash('ok', `已注入故障：${f.targetId}（${f.reason}）`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleRecover = () => {
    try {
      const list = recoverFault();
      flash('ok', list.length > 0 ? `已恢复 ${list.length} 条故障，相关告警自动恢复` : '当前没有活动故障');
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleResetConfirm = () => {
    try {
      resetScenario();
      setResetOpen(false);
      flash('ok', `已重置当前场景「${SCENARIO_LABEL[scenario]}」，另一场景不受影响`);
    } catch (e) {
      setResetOpen(false);
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <header className="v4-topbar">
      <div className="v4-topbar-left">
        <button type="button" className="v4-menu-btn" onClick={onToggleSidebar} aria-label="打开导航" data-testid="open-sidebar">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>
        <div className="v4-topbar-factory">
          <span className="v4-factory-name" data-testid="factory-name">
            {state.factory?.name || '尚未创建工厂'}
          </span>
          {state.factory?.code ? <span className="v4-factory-code">{state.factory.code}</span> : null}
          <span data-testid="env-badge">
            <Badge tone="blue" dot>
              模拟环境
            </Badge>
          </span>
        </div>
      </div>

      <div className="v4-topbar-right">
        <div className="v4-clock" data-testid="sim-clock" title="模拟时间（北京时间 UTC+8）">
          <span className="v4-clock-label">模拟时间</span>
          <span className="v4-clock-value">{fmtClock(state.clock)}</span>
        </div>

        <div className="v4-scenario-switch" role="group" aria-label="场景切换">
          <button
            type="button"
            data-testid="scenario-fresh"
            className={`v4-seg-btn ${scenario === 'fresh' ? 'is-active' : ''}`.trim()}
            aria-pressed={scenario === 'fresh'}
            onClick={() => handleScenario('fresh')}
          >
            从零建厂
          </button>
          <button
            type="button"
            data-testid="scenario-ops"
            className={`v4-seg-btn ${scenario === 'ops' ? 'is-active' : ''}`.trim()}
            aria-pressed={scenario === 'ops'}
            onClick={() => handleScenario('ops')}
          >
            日常运营
          </button>
        </div>

        <label className="v4-role-select">
          <span className="v4-role-label">角色</span>
          <select
            data-testid="role-select"
            value={role}
            onChange={(e) => {
              const next = e.target.value as Role;
              setRole(next);
              flash('ok', `已切换角色为${ROLE_LABEL[next]}`);
            }}
          >
            <option value="admin">管理员</option>
            <option value="operator">操作员</option>
            <option value="viewer">查看者</option>
          </select>
        </label>

        <Btn size="sm" data-testid="advance-clock" onClick={handleAdvance} title="模拟时钟前进 1 小时">
          +1 小时
        </Btn>
        <Btn size="sm" variant="danger" data-testid="inject-fault" onClick={handleInject} title="注入默认故障（日常运营场景为 L02 整线故障）">
          故障注入
        </Btn>
        {activeFaults.length > 0 ? (
          <Btn size="sm" data-testid="recover-fault" onClick={handleRecover} title="恢复活动故障并自动恢复告警">
            恢复故障
          </Btn>
        ) : null}
        <Btn size="sm" variant="ghost" data-testid="demo-reset" onClick={() => setResetOpen(true)} title="重置当前场景（需二次确认）">
          重置
        </Btn>

        <button
          type="button"
          className="v4-icon-btn v4-alert-btn"
          data-testid="alert-bell"
          aria-label={`告警通知，当前 ${activeAlerts.length} 条活动告警`}
          onClick={() => setAlertsOpen((v) => !v)}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 8a6 6 0 10-12 0c0 7-3 8-3 8h18s-3-1-3-8" />
            <path d="M10.3 21a2 2 0 003.4 0" />
          </svg>
          {activeAlerts.length > 0 ? <span className="v4-alert-count">{formatInt(activeAlerts.length)}</span> : null}
        </button>

        <button type="button" className="v4-icon-btn" data-testid="global-search" onClick={onOpenSearch} title="搜索菜单与对象（⌘K / Ctrl+K）">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <span className="v4-search-hint">搜索</span>
          <kbd>⌘K</kbd>
        </button>

        <button type="button" className="v4-icon-btn" data-testid="profile-button" onClick={() => setProfileOpen(true)} title="个人信息">
          <span className="v4-avatar" aria-hidden="true">
            {actor.name.slice(0, 1)}
          </span>
          <span className="v4-profile-name">{actor.name}</span>
        </button>
      </div>

      {notice ? (
        <div className={`v4-demo-notice v4-demo-notice-${notice.tone}`} role="status" data-testid="demo-notice">
          {notice.text}
        </div>
      ) : null}

      {alertsOpen ? (
        <div className="v4-alerts-pop" data-testid="alert-panel">
          <div className="v4-alerts-pop-head">
            <strong>告警通知</strong>
            <button type="button" className="v4-link-btn" onClick={() => navigate('/monitoring/alerts')}>
              查看全部
            </button>
          </div>
          {recentAlerts.length === 0 ? (
            <div className="v4-alerts-empty">暂无告警</div>
          ) : (
            <ul className="v4-alerts-list">
              {recentAlerts.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    className="v4-alert-row"
                    onClick={() => {
                      setAlertsOpen(false);
                      navigate(`/monitoring/alerts?focus=${encodeURIComponent(a.id)}`);
                    }}
                  >
                    <span className="v4-alert-row-main">
                      <span className="v4-alert-row-title">{a.title}</span>
                      <span className="v4-alert-row-sub">
                        {a.level} · {fmtClock(a.startedAt)}
                      </span>
                    </span>
                    <StatusBadge status={a.status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <Modal
        open={resetOpen}
        title="重置当前场景"
        onClose={() => setResetOpen(false)}
        testId="demo-reset-modal"
        footer={
          <>
            <Btn data-testid="demo-reset-cancel" onClick={() => setResetOpen(false)}>
              取消
            </Btn>
            <Btn variant="danger" data-testid="demo-reset-confirm" onClick={handleResetConfirm}>
              确认重置
            </Btn>
          </>
        }
      >
        <p>
          将重置当前场景「<strong>{SCENARIO_LABEL[scenario]}</strong>」的全部模拟数据与模拟时间。
        </p>
        <p className="v4-muted">重置只影响当前场景；另一场景与旧版 V3 数据不受影响。</p>
      </Modal>

      <Modal open={profileOpen} title="个人信息" onClose={() => setProfileOpen(false)} testId="profile-modal">
        <dl className="v4-profile-dl">
          <dt>姓名</dt>
          <dd>{actor.name}</dd>
          <dt>角色</dt>
          <dd>
            {ROLE_LABEL[role]} <span className="v4-muted">（顶栏角色切换控制当前演示身份）</span>
          </dd>
          <dt>账号</dt>
          <dd>{user?.account || actor.account}</dd>
          <dt>组织</dt>
          <dd>{user?.org || '—'}</dd>
          <dt>所属工厂</dt>
          <dd>{state.factory ? `${state.factory.code} ${state.factory.name}` : '尚未创建工厂'}</dd>
          <dt>当前场景</dt>
          <dd>{SCENARIO_LABEL[scenario]}</dd>
        </dl>
      </Modal>
    </header>
  );
}