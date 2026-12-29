import { useEffect, useRef, useState } from 'react';
import type { Role } from '../permissions';
import { ROLE_LABEL } from '../permissions';
import type { Scenario, V4State } from '../mock/types';
import { advanceClock, getState, injectFault, recoverFault, resetScenario, setRole, switchScenario } from '../mock/store';
import { currentActor } from '../mock/core';
import { fmtClock, formatInt } from '../format';
import { navigate } from '../router';
import { Btn, ConfirmDialog, Modal, StatusBadge } from '../components/ui';
import { NavIcon } from './icons';

export interface TopbarProps {
  state: V4State;
  role: Role;
  scenario: Scenario;
  onOpenSearch: () => void;
  onToggleSidebar: () => void;
}

const SCENARIO_LABEL: Record<Scenario, string> = { fresh: '从零建厂', ops: '日常运营' };

function compactClock(iso: string): string {
  // 2026-12-29T08:00:00+08:00 → 12/29 08:00
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return fmtClock(iso);
  return `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}`;
}

export function Topbar({ state, role, scenario, onOpenSearch, onToggleSidebar }: TopbarProps) {
  const [resetOpen, setResetOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const alertsRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!alertsOpen) return;
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (alertsRef.current?.contains(el) || el.closest('[data-testid="alert-bell"]')) return;
      setAlertsOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAlertsOpen(false);
    };
    window.addEventListener('mousedown', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [alertsOpen]);

  const flash = (tone: 'ok' | 'err', text: string) => {
    setNotice({ tone, text });
    window.setTimeout(() => setNotice((cur) => (cur && cur.text === text ? null : cur)), 3200);
  };

  const handleScenario = (next: Scenario) => {
    if (next === scenario) return;
    const dirty = Boolean((window as unknown as { __v4Dirty?: boolean }).__v4Dirty);
    if (dirty && !window.confirm('当前页面有未保存的表单内容，切换场景将保留各自已保存数据。确定切换？')) return;
    if (dirty) (window as unknown as { __v4Dirty?: boolean }).__v4Dirty = false;
    try {
      switchScenario(next);
      setAlertsOpen(false);
      flash('ok', `已切换到「${SCENARIO_LABEL[next]}」场景`);
    } catch (e) {
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  const handleAdvance = () => {
    try {
      advanceClock(60 * 60 * 1000);
      flash('ok', `模拟时间已推进到 ${fmtClock(getState().clock)}`);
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
      flash('ok', `已重置「${SCENARIO_LABEL[scenario]}」场景`);
    } catch (e) {
      setResetOpen(false);
      flash('err', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <header className="v4-topbar">
      <div className="v4-topbar-left">
        <button type="button" className="v4-menu-btn" onClick={onToggleSidebar} aria-label="打开导航" data-testid="open-sidebar">
          <NavIcon name="menu" size={18} />
        </button>
        <div className="v4-topbar-factory">
          <span className="v4-factory-icon">
            <NavIcon name="factory" size={16} />
          </span>
          <strong className="v4-factory-name" data-testid="factory-name">
            {state.factory?.name || '尚未创建工厂'}
          </strong>
          <span className="v4-env-pill" data-testid="env-badge">
            模拟环境
          </span>
        </div>
      </div>

      <div className="v4-topbar-right">
        <div className="v4-demo-controls" aria-label="演示控制">
          <div className="v4-clock" data-testid="sim-clock" title={`模拟时间：${fmtClock(state.clock)}（北京时间 UTC+8）`}>
            <NavIcon name="clock" size={13} />
            <span className="v4-clock-value">{compactClock(state.clock)}</span>
          </div>

          <Btn size="sm" data-testid="advance-clock" onClick={handleAdvance} title="模拟时钟前进 1 小时">
            +1 时
          </Btn>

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

          <label className="v4-role-select" title="切换当前演示角色">
            <select
              data-testid="role-select"
              aria-label="当前角色"
              value={role}
              onChange={(e) => {
                const next = e.target.value as Role;
                setRole(next);
                flash('ok', `已切换为${ROLE_LABEL[next]}`);
              }}
            >
              <option value="admin">管理员</option>
              <option value="operator">操作员</option>
              <option value="viewer">查看者</option>
            </select>
          </label>

          <Btn size="sm" variant="danger" data-testid="inject-fault" onClick={handleInject} title="注入故障（日常运营默认 L02 整线故障）">
            故障注入
          </Btn>

          {activeFaults.length > 0 ? (
            <Btn size="sm" data-testid="recover-fault" onClick={handleRecover} title="恢复活动故障并自动恢复告警">
              恢复
            </Btn>
          ) : null}

          <Btn size="sm" variant="ghost" data-testid="demo-reset" onClick={() => setResetOpen(true)} title="重置当前场景（需二次确认）">
            重置
          </Btn>
        </div>

        <button type="button" className="v4-search-pill" data-testid="global-search" onClick={onOpenSearch} title="搜索菜单与对象（⌘K / Ctrl+K）">
          <NavIcon name="search" size={15} />
          <span>搜索功能</span>
          <kbd>⌘ K</kbd>
        </button>

        <button
          type="button"
          className={`v4-icon-btn v4-alert-btn ${activeAlerts.length > 0 ? 'has-alerts' : ''}`.trim()}
          data-testid="alert-bell"
          aria-label={`告警通知，当前 ${activeAlerts.length} 条活动告警`}
          onClick={() => setAlertsOpen((v) => !v)}
        >
          <NavIcon name="bell" size={18} />
          {activeAlerts.length > 0 ? <span className="v4-alert-count">{formatInt(activeAlerts.length)}</span> : null}
        </button>

        <button type="button" className="v4-profile-btn" data-testid="profile-button" onClick={() => setProfileOpen(true)} title="个人信息">
          <span className="v4-avatar" aria-hidden="true">
            {actor.name.slice(0, 1)}
          </span>
          <span className="v4-profile-name">{ROLE_LABEL[role]}</span>
          <span className="v4-profile-caret" aria-hidden="true">
            <NavIcon name="down" size={14} />
          </span>
        </button>
      </div>

      {notice ? (
        <div className={`v4-demo-notice v4-demo-notice-${notice.tone}`} role="status" data-testid="demo-notice">
          {notice.text}
        </div>
      ) : null}

      {alertsOpen ? (
        <div ref={alertsRef} className="v4-alerts-pop" data-testid="alert-panel">
          <div className="v4-alerts-pop-head">
            <strong>告警通知</strong>
            <button
              type="button"
              className="v4-link-btn"
              onClick={() => {
                setAlertsOpen(false);
                navigate('/monitoring/alerts');
              }}
            >
              查看全部 <NavIcon name="right" size={13} />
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
                      navigate(`/monitoring/alerts?alert=${encodeURIComponent(a.id)}${a.productLineId ? `&productLine=${encodeURIComponent(a.productLineId)}` : ''}`);
                    }}
                  >
                    <span className="v4-alert-row-main">
                      <span className="v4-alert-row-title">{a.title}</span>
                      <span className="v4-alert-row-sub">
                        {a.level} · {compactClock(a.startedAt)}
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

      <ConfirmDialog
        open={resetOpen}
        title="重置当前场景"
        description={
          <>
            将重置当前场景「<strong>{SCENARIO_LABEL[scenario]}</strong>」的全部模拟数据与模拟时间。
            <br />
            <span className="v4-muted">仅影响当前场景，另一场景与旧版数据不受影响。</span>
          </>
        }
        confirmLabel="确认重置"
        cancelLabel="取消"
        danger
        testId="demo-reset-modal"
        confirmTestId="demo-reset-confirm"
        cancelTestId="demo-reset-cancel"
        onConfirm={handleResetConfirm}
        onCancel={() => setResetOpen(false)}
      />

      <Modal open={profileOpen} title="个人信息" onClose={() => setProfileOpen(false)} testId="profile-modal" width={420}>
        <dl className="v4-profile-dl">
          <dt>姓名</dt>
          <dd>{actor.name}</dd>
          <dt>角色</dt>
          <dd>{ROLE_LABEL[role]}</dd>
          <dt>账号</dt>
          <dd>{user?.account || actor.account}</dd>
          <dt>组织</dt>
          <dd>{user?.org || '—'}</dd>
          <dt>所属工厂</dt>
          <dd>{state.factory ? state.factory.name : '尚未创建工厂'}</dd>
          <dt>当前场景</dt>
          <dd>{SCENARIO_LABEL[scenario]}</dd>
        </dl>
      </Modal>
    </header>
  );
}
