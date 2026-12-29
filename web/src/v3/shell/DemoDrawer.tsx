import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import { Drawer, Tag } from './ui';
import { useV3Store } from '../mock/store';
import { formatShDate, formatShTime, formatShDateTime, parseMs, toShDay } from '../mock/time';
import { fmtRate } from '../format';
import { borrowerDeptOf } from '../mock/depts';

type FaultKey = 'l02Fault' | 'weightUnreachable' | 'warmupFail' | 'endpointFail' | 'guaranteeRecover';

const SCENARIO_LABEL: Record<'ops' | 'fresh', string> = { ops: '日常运营', fresh: '从零建厂' };

export function DemoDrawer({
  open, onClose, navigate, notify,
}: {
  open: boolean;
  onClose: () => void;
  navigate: (path: string) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const store = useV3Store();
  const { state, scenario, actions, selectors } = store;
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => { if (!open) setConfirmReset(false); }, [open]);

  const clockMs = parseMs(state.clock);
  const today = toShDay(clockMs);
  const target900 = parseMs(`${today}T09:00:00+08:00`);
  const target1800 = parseMs(`${today}T18:00:00+08:00`);
  const s01Cap = useMemo(() => selectors.computeServiceCapacity(state, 'S01'), [state]);
  const borrowDept = useMemo(() => selectors.computeBorrowCap(state, '客服部', 'S01'), [state]);
  const steps = useMemo(() => selectors.guideSteps(state, scenario), [state, scenario]);
  const doneCount = steps.filter((s) => s.done).length;
  const liveBorrows = state.borrows.filter((b) => b.status === 'reclaiming');

  const run = (res: { ok: boolean; error?: string; data?: unknown }, okMsg?: string) => {
    if (!res.ok) notify(res.error || '操作失败', 'err');
    else if (okMsg) notify(okMsg, 'ok');
    return res;
  };

  const switchScenario = (next: 'ops' | 'fresh') => {
    if (scenario === next) {
      notify(`当前已是「${SCENARIO_LABEL[next]}」场景`, '');
      return;
    }
    const res = store.switchScenario(next);
    if (res.ok) notify(`已切换到「${SCENARIO_LABEL[next]}」；两套场景进度独立保存，原场景进度已保留`, 'ok');
  };

  const advance = (minutes: number) => {
    const res = actions.advanceClock({ minutes });
    if (res.ok) notify(`模拟时间已推进 +${minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`}`, 'ok');
    else notify(res.error || '推进失败', 'err');
  };

  const jump = (target: '09:00' | '18:00') => {
    const res = actions.jumpClock({ target });
    if (!res.ok) notify(res.error || '跳转失败', 'err');
    else notify(`模拟时间已跳到 ${target}`, 'ok');
  };

  const toggleFault = (key: FaultKey) => {
    const next = !state.faults[key];
    const res = actions.setFault({ fault: key, on: next });
    if (!res.ok) notify(res.error || '开关操作失败', 'err');
    else notify(faultToggleMsg(key, next), next ? 'warn' : 'ok');
  };

  const faultToggleMsg = (key: FaultKey, on: boolean): string => {
    if (key === 'weightUnreachable') return on ? '已开启权重地址不可用：校验与新部署加载将失败' : '已关闭权重地址不可用开关，可重新校验或重试部署';
    if (key === 'warmupFail') return on ? '已开启预热失败：下一次部署/扩容将在预热步骤失败' : '已关闭预热失败开关，可清理占用后重试';
    if (key === 'endpointFail') return on ? '已开启端点失效：L01 端点被排除，S01 仅按 L02 路由' : '已关闭端点失效开关，L01 端点恢复健康';
    if (key === 'guaranteeRecover') return on ? '已开启保障流量回升：停止新增借用，借用进入“回收中”' : '已关闭保障流量回升：借用恢复原状态';
    return on ? '已注入 L02 故障' : '已恢复 L02（复检恢复）';
  };

  const l02On = state.faults.l02Fault;
  const faultRows: Array<{
    key: FaultKey; title: string; on: boolean; testId: string; impact: string; recovery: string;
  }> = [
    {
      key: 'l02Fault', title: 'L02 节点故障', on: l02On, testId: 'toggle-l02',
      impact: l02On
        ? `L02 故障不可调度（S01 可用现为 ${fmtRate(s01Cap.availableInput)} / ${fmtRate(s01Cap.availableOutput)}），故障占用继续计费；已保障流量可能出现缺口并自动告警。`
        : '未注入：L02 按 910B / R02 混合正常供给（80,000 / 16,000）。',
      recovery: '恢复入口：点击「恢复 L02（复检恢复）」，告警复检通过后可关闭；推进时钟验证释放。',
    },
    {
      key: 'weightUnreachable', title: '权重地址不可用', on: state.faults.weightUnreachable, testId: 'toggle-weight-unreachable',
      impact: state.faults.weightUnreachable
        ? '当前影响：模型版本校验将失败；新部署/扩容在“加载权重”步骤失败。已运行产线不受影响。'
        : '未开启：权重地址校验与加载正常。',
      recovery: '恢复入口：再次点击同一开关关闭，随后可重新校验或重试部署。',
    },
    {
      key: 'warmupFail', title: '预热失败', on: state.faults.warmupFail, testId: 'toggle-warmup-fail',
      impact: state.faults.warmupFail
        ? '当前影响：下一次新部署/扩容将在“预热”步骤失败，失败后保留原供给、占用继续计费直至“清理失败占用”。'
        : '未开启：部署与扩容可正常完成预热。',
      recovery: '恢复入口：再次点击关闭开关，在生产线上清理失败占用后重试。',
    },
    {
      key: 'endpointFail', title: '端点失效', on: state.faults.endpointFail, testId: 'toggle-endpoint-fail',
      impact: state.faults.endpointFail
        ? `当前影响：L01 端点失效被网关排除，S01 仅剩 L02 可调度（可用 ${fmtRate(selectors.computeLineCapacity(state, 'L02').availableInput)} / ${fmtRate(selectors.computeLineCapacity(state, 'L02').availableOutput)}），路由按健康候选重新归一。`
        : '未开启：L01 / L02 / L03 端点健康。',
      recovery: '恢复入口：再次点击关闭开关，端点恢复健康检查并重新进入候选。',
    },
    {
      key: 'guaranteeRecover', title: '保障流量回升（借用回收）', on: state.faults.guaranteeRecover, testId: 'toggle-guarantee-recover',
      impact: state.faults.guaranteeRecover
        ? `当前影响：客服部实时用量回升至 ${fmtRate((state.realtimeUsage['客服部'] || state.realtimeUsage.A01)?.input ?? 0)} / ${fmtRate((state.realtimeUsage['客服部'] || state.realtimeUsage.A01)?.output ?? 0)}，可借上限降为 ${fmtRate(borrowDept.maxBorrowInput)} / ${fmtRate(borrowDept.maxBorrowOutput)}；已停止新增借用并收紧共享新请求；${liveBorrows.length ? `借用 ${liveBorrows.map((b) => `${borrowerDeptOf(b, state.apps)} 借 ${fmtRate(b.input)}/${fmtRate(b.output)}（回收中）`).join('、')}` : state.borrows.some((b) => b.status === 'returned') ? '借用已归还' : '借用回收中'}。`
        : `未开启：客服部当前用量 ${fmtRate((state.realtimeUsage['客服部'] || state.realtimeUsage.A01)?.input ?? 0)} / ${fmtRate((state.realtimeUsage['客服部'] || state.realtimeUsage.A01)?.output ?? 0)}，可借上限 ${fmtRate(borrowDept.maxBorrowInput)} / ${fmtRate(borrowDept.maxBorrowOutput)}；办公室借用 10,000 / 2,000 生效中。`,
      recovery: '恢复入口：再次点击关闭开关恢复原借用状态；开启状态下推进模拟时间 15 分钟，在途请求完成后借用归还、告警可复检关闭。',
    },
  ];

  const guideToggle = () => {
    if (!state.guide.open || state.guide.dismissed) actions.setGuide({ open: true, dismissed: false });
    else actions.setGuide({ open: false });
  };
  const guideDismiss = () => actions.setGuide({ open: false, dismissed: true });

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={520}
      testId="demo-drawer"
      title={<span><Icon name="settings" size={18} /> 演示控制</span>}
      subtitle={<span>当前场景：<strong>{SCENARIO_LABEL[scenario]}</strong> · 模拟时钟（Asia/Shanghai）<strong data-testid="demo-clock">{formatShDate(state.clock)} {formatShTime(state.clock)}</strong></span>}
    >
      <section className="v3-demo-section" data-testid="demo-scenario">
        <div className="v3-demo-h">场景切换</div>
        <div className="v3-seg">
          <button className={`v3-seg-btn ${scenario === 'ops' ? 'active' : ''}`} data-testid="scenario-ops" onClick={() => switchScenario('ops')}>
            日常运营（ops）
          </button>
          <button className={`v3-seg-btn ${scenario === 'fresh' ? 'active' : ''}`} data-testid="scenario-fresh" onClick={() => switchScenario('fresh')}>
            从零建厂（fresh）
          </button>
        </div>
        <div className="v3-demo-note">
          两套场景状态<strong>独立自动保存</strong>，刷新保留当前进度；切换前无需手动保存，原场景进度会保留、可随时切回；重置仅清除当前场景的演示变更，其他场景不受影响。
        </div>
      </section>

      <section className="v3-demo-section" data-testid="demo-reset-section">
        <div className="v3-demo-h">恢复初始数据 / 重置</div>
        <div className="v3-demo-note">仅重置当前场景「{SCENARIO_LABEL[scenario]}」到初始 seed；不会清除其他场景。</div>
        {!confirmReset ? (
          <button className="v3-btn ghost" data-testid="demo-reset" onClick={() => setConfirmReset(true)}>
            <Icon name="refresh" size={15} /> 重置当前场景…
          </button>
        ) : (
          <div className="v3-confirm-panel" data-testid="demo-reset-panel">
            <div className="v3-confirm-head">确认重置当前场景「{SCENARIO_LABEL[scenario]}」？</div>
            <ul className="v3-confirm-list">
              <li>将清除本场景内新增/修改的对象：中心、节点、集群、资源组、模型、推理镜像、配方、基线、产线、服务、部门授权、保障、需求</li>
              <li>将清除本场景内的请求记录、告警、任务、操作日志与演示故障开关</li>
              <li>模拟时钟回到 {today} 08:00，数据回到该场景初始 seed（昨日汇总与成本恢复初始值）</li>
              <li>另一场景的进度与数据<strong>不受影响</strong></li>
            </ul>
            <div className="v3-confirm-actions">
              <button className="v3-btn ghost" onClick={() => setConfirmReset(false)}>取消</button>
              <button
                className="v3-btn danger"
                data-testid="demo-reset-confirm"
                onClick={() => {
                  const res = store.resetScenario();
                  setConfirmReset(false);
                  notify(res.ok ? `已重置「${SCENARIO_LABEL[scenario]}」场景初始数据与模拟时钟` : (res.error || '重置失败'), res.ok ? 'ok' : 'err');
                }}
              >
                确认重置当前场景
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="v3-demo-section" data-testid="demo-clock-section">
        <div className="v3-demo-h">推进模拟时间</div>
        <div className="v3-demo-note">
          模拟时钟独立于真实时间，只随下列操作推进、不可倒退；当前 <strong data-testid="demo-clock-inline">{formatShDate(state.clock)} {formatShTime(state.clock)}</strong>。
        </div>
        <div className="v3-btn-row">
          <button className="v3-btn ghost" data-testid="demo-advance-15m" onClick={() => advance(15)}>+15 分钟</button>
          <button className="v3-btn ghost" data-testid="demo-advance-1h" onClick={() => advance(60)}>+1 小时</button>
          <button className="v3-btn ghost" data-testid="demo-jump-0900" disabled={target900 <= clockMs} onClick={() => jump('09:00')}>跳到 09:00</button>
          <button className="v3-btn ghost" data-testid="demo-jump-1800" disabled={target1800 <= clockMs} onClick={() => jump('18:00')}>跳到 18:00</button>
        </div>
        <div className="v3-demo-note">推进后自动按占用段重算今日租金、到期保障释放、借用回收完成与告警更新；昨日固定不变。</div>
      </section>

      <section className="v3-demo-section" data-testid="demo-faults-section">
        <div className="v3-demo-h">故障 / 演示开关 <small>（状态属于当前场景）</small></div>
        <div className="v3-fault-list">
          {faultRows.map((row) => (
            <div key={row.key} className={`v3-fault-row ${row.on ? 'on' : ''}`} data-testid={`fault-row-${row.key}`}>
              <div className="v3-fault-head">
                <span className="v3-fault-title">{row.title}</span>
                <Tag tone={row.on ? 'warn' : 'ghost'} dot>{row.on ? '已开启' : '未开启'}</Tag>
              </div>
              <div className="v3-fault-impact">{row.impact}</div>
              <div className="v3-fault-recovery">{row.recovery}</div>
              <div className="v3-btn-row">
                {row.key === 'l02Fault' ? (
                  <>
                    <button
                      className="v3-btn ghost sm"
                      data-testid="fault-l02-on"
                      disabled={l02On}
                      onClick={() => {
                        const res = actions.setFault({ fault: 'l02Fault', on: true });
                        if (!res.ok) notify(res.error || '注入失败', 'err');
                        else notify('已注入 L02 故障：S01 可用下降，告警同步 P01/P20', 'warn');
                      }}
                    >
                      {l02On ? '故障中' : '注入 L02 故障'}
                    </button>
                    <button
                      className="v3-btn primary sm"
                      data-testid="fault-l02-off"
                      disabled={!l02On}
                      onClick={() => {
                        const res = actions.recoverL02();
                        if (!res.ok) notify(res.error || '恢复失败', 'err');
                        else notify('已恢复 L02（复检恢复）；告警复检通过后可关闭', 'ok');
                      }}
                    >
                      恢复 L02（复检恢复）
                    </button>
                  </>
                ) : (
                  <button
                    className={`v3-btn sm ${row.on ? 'primary' : 'ghost'}`}
                    data-testid={row.testId}
                    onClick={() => toggleFault(row.key)}
                  >
                    {row.on ? '关闭 / 恢复' : '开启'}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="v3-demo-section" data-testid="demo-guide-section">
        <div className="v3-guide-head">
          <div className="v3-demo-h">
            演示指引 <small>（按 05-demo 脚本 · 完成 {doneCount}/{steps.length}）</small>
          </div>
          <div className="v3-btn-row">
            <button className="v3-btn ghost sm" data-testid="guide-toggle" onClick={guideToggle} aria-expanded={state.guide.open && !state.guide.dismissed}>
              <Icon name={state.guide.open && !state.guide.dismissed ? 'chevronDown' : 'chevronRight'} size={14} />
              {state.guide.open && !state.guide.dismissed ? '折叠指引' : '展开指引'}
            </button>
            {state.guide.open && !state.guide.dismissed && (
              <button className="v3-icon-btn" data-testid="guide-dismiss" onClick={guideDismiss} title="关闭指引（可随时恢复）" aria-label="关闭指引">
                <Icon name="x" size={16} />
              </button>
            )}
          </div>
        </div>
        {state.guide.dismissed && (
          <div className="v3-demo-note">
            演示指引已关闭，不阻塞菜单与页面操作。
            <button className="v3-link" data-testid="guide-restore" onClick={() => actions.setGuide({ open: true, dismissed: false })}>恢复指引</button>
          </div>
        )}
        {state.guide.open && !state.guide.dismissed && (
          <>
            <div className="v3-demo-note">
              脚本：{scenario === 'fresh' ? `演示一 · 从零建厂（${steps.length} 步）` : `演示二 · 从需求缺口到在线生产（${steps.length} 步）`}。步骤完成状态随业务状态自动勾选，点击步骤可定位到相关页面；指引不阻塞菜单操作。
            </div>
            <div className="v3-guide-list">
              {steps.map((s, idx) => (
                <button
                  key={s.key}
                  className={`v3-guide-step ${s.done ? 'done' : ''}`}
                  data-testid={`guide-step-${s.key}`}
                  onClick={() => { navigate(s.path); onClose(); }}
                >
                  <span className={`v3-guide-check ${s.done ? 'done' : ''}`}>
                    {s.done ? <Icon name="check" size={13} /> : <span>{idx + 1}</span>}
                  </span>
                  <span className="v3-guide-text">
                    <strong>{s.title}</strong>
                    <small>{s.detail}</small>
                  </span>
                  <span className="v3-guide-go"><Icon name="chevronRight" size={15} /></span>
                </button>
              ))}
            </div>
          </>
        )}
      </section>
    </Drawer>
  );
}