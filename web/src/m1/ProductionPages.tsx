import React, { useCallback, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Drawer, Field, Modal, StatusTag, KpiCard } from '../components/ui';
import { m1Get, errText } from './client';
import {
  usePagedList, useM1Write, M1Head, M1Tag, EmptyBox, ErrorBox, RiskModal, StatusSteps, writeRouted,
} from './common';
import type { Line, LineDetail, ResourceGroup, GroupSpec } from './types';

type Tab = 'build' | 'lines';

const LINE_STEPS: { key: string; label: string }[] = [
  { key: 'planned', label: '已规划' }, { key: 'allocated', label: '已分配' }, { key: 'deploying', label: '部署中' },
  { key: 'preheating', label: '预热中' }, { key: 'accepting', label: '验收中' }, { key: 'serving', label: '已投产' },
  { key: 'draining', label: '排空中' }, { key: 'offline', label: '已下线' },
];

export function LinePage({ notify }: PageProps) {
  const [tab, setTab] = useState<Tab>('build');

  // 列表
  const [lq, setLq] = useState({ topology: '', status: '' });
  const [alq, setAlq] = useState({ topology: '', status: '' });
  const lines = usePagedList<Line>('/api/v2/lines', alq);

  // 建设向导
  const [build, setBuild] = useState({
    name: '', modelId: '', recipeVersionId: '', topology: 'mixed', baselineId: '', reason: '',
  });
  const [buildGroups, setBuildGroups] = useState<GroupSpec[]>([{ role: 'full', machine: '', cardsPerReplica: 8, replicas: 1, precision: 'bf16' }]);
  const buildWrite = useM1Write();
  const setBuildField = (p: Partial<typeof build>) => setBuild(b => ({ ...b, ...p }));
  const setBGroup = (i: number, p: Partial<GroupSpec>) => setBuildGroups(gs => gs.map((g, j) => j === i ? { ...g, ...p } : g));

  // 详情
  const [detail, setDetail] = useState<LineDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailErr, setDetailErr] = useState('');
  const [risk, setRisk] = useState<{ action: string; impacts: string[]; confirmLabel: string; exec: (reason: string) => Promise<void> } | null>(null);
  const [riskReason, setRiskReason] = useState('');
  const actionWrite = useM1Write();

  // 扩缩容
  const [scaleOpen, setScaleOpen] = useState(false);
  const [scaleGroup, setScaleGroup] = useState('');
  const [scaleTarget, setScaleTarget] = useState('1');
  const [scaleReason, setScaleReason] = useState('');
  const scaleWrite = useM1Write();

  const loadDetail = useCallback(async (id: string) => {
    setDetailErr('');
    try { setDetail(await m1Get<LineDetail>(`/api/v2/lines/${id}`)); }
    catch (e) { setDetailErr(errText(e)); setDetail(null); }
  }, []);

  const openDetail = (l: Line) => { setDetailOpen(true); setDetail(null); void loadDetail(l.id); };

  const doBuild = async () => {
    if (!build.name.trim() || !build.modelId.trim() || !build.recipeVersionId.trim() || !build.reason.trim()) {
      notify('名称、模型、配方与原因必填', 'warn');
      return;
    }
    if (build.topology === 'split') {
      const hasP = buildGroups.some(g => g.role === 'p' && g.machine.trim());
      const hasD = buildGroups.some(g => g.role === 'd' && g.machine.trim());
      if (!hasP || !hasD) { notify('分离线需同时配置 P 与 D 组', 'warn'); return; }
    } else if (buildGroups.length !== 1 || buildGroups[0].role !== 'full') {
      notify('混合线需单个 full 组', 'warn'); return;
    }
    await buildWrite.run(async (key) => {
      const res = await writeRouted<{ taskId?: string; lineId?: string; line?: Line }>('/api/v2/lines', {
        ...build,
        groupSpecs: buildGroups.filter(g => g.machine.trim()),
        reason: build.reason.trim(),
      }, { slot: { get: () => key } }, notify);
      if (res) {
        const id = res.lineId || res.line?.id;
        if (res.taskId) notify(`产线建设任务已入队 ${res.taskId}，可离页追踪`, 'ok');
        if (id) { setTab('lines'); lines.reload(); }
      }
    });
  };

  const lineAction = (action: string, impacts: string[], confirmLabel: string, path: string, buildBody: (reason: string, d: LineDetail) => unknown) => {
    if (!detail) return;
    setRisk({
      action: `${action}（产线 ${detail.line.name}）`,
      impacts, confirmLabel,
      exec: async (reason) => {
        await actionWrite.run(async (key) => {
          const res = await writeRouted<any>(path, buildBody(reason, detail), { slot: { get: () => key } }, notify);
          if (res) { setRisk(null); setRiskReason(''); void loadDetail(detail.line.id); }
        });
      },
    });
    setRiskReason('');
  };

  const doScale = async () => {
    if (!detail || !scaleGroup || !scaleTarget) { notify('请选择资源组与目标副本数', 'warn'); return; }
    if (!scaleReason.trim()) { notify('扩缩容原因必填', 'warn'); return; }
    await scaleWrite.run(async (key) => {
      const res = await writeRouted<any>(`/api/v2/lines/${detail.line.id}/scale`, {
        groupIds: [scaleGroup], targetReplicas: Number(scaleTarget), reason: scaleReason.trim(),
      }, { slot: { get: () => key } }, notify);
      if (res) { setScaleOpen(false); setScaleReason(''); void loadDetail(detail.line.id); }
    });
  };

  const scaleGroupObj = detail?.groups.find(g => g.id === scaleGroup);
  const scaleDeltaCards = scaleGroupObj ? (Number(scaleTarget) - scaleGroupObj.replicas) * scaleGroupObj.cardsPerReplica : 0;

  return (
    <>
      <M1Head title="产线管理" desc="混合/分离建设向导、产线列表与详情、独立扩缩容与高风险运维 · /api/v2/lines" />
      <div className="tabs">
        {([['build', '建设向导'], ['lines', '产线列表']] as [Tab, string][]).map(([k, t]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>
        ))}
      </div>

      {tab === 'build' && (
        <Card title="生产线建设与验收" desc="选择模型/配方/基线 → 混合组或 P/D 双栏填写 → 确认拓扑、网络及基线匹配">
          <div className="grid2">
            <Field label="产线名称" req><input className="inp w-full" value={build.name} onChange={e => setBuildField({ name: e.target.value })} /></Field>
            <Field label="模型 modelId" req><input className="inp w-full mono" value={build.modelId} onChange={e => setBuildField({ modelId: e.target.value })} /></Field>
            <Field label="配方 recipeVersionId" req><input className="inp w-full mono" value={build.recipeVersionId} onChange={e => setBuildField({ recipeVersionId: e.target.value })} /></Field>
            <Field label="基线 baselineId" hint="可选；未通过联合验收前不回填"><input className="inp w-full mono" value={build.baselineId} onChange={e => setBuildField({ baselineId: e.target.value })} /></Field>
            <Field label="部署形态" req>
              <select className="inp w-full" value={build.topology} onChange={e => { setBuildField({ topology: e.target.value }); setBuildGroups(e.target.value === 'split' ? [{ role: 'p', machine: '', cardsPerReplica: 8, replicas: 1, precision: 'bf16' }, { role: 'd', machine: '', cardsPerReplica: 8, replicas: 1, precision: 'bf16' }] : [{ role: 'full', machine: '', cardsPerReplica: 8, replicas: 1, precision: 'bf16' }]); }}>
                <option value="mixed">混合（full 单组）</option>
                <option value="split">分离（P/D 双栏，可加 KV）</option>
              </select>
            </Field>
          </div>

          <div className="sub mt12 mb8">组规格（分离线至少 P/D 各一组；单副本卡数 × 副本）</div>
          {buildGroups.map((g, i) => (
            <div key={i} className="flex gap8 wrap mb8">
              <select className="inp" style={{ width: 90 }} value={g.role} onChange={e => setBGroup(i, { role: e.target.value })}>
                {['full', 'p', 'd', 'kv'].map(r => <option key={r} value={r}>{r}</option>)}
              </select>
              <input className="inp f1" placeholder="机型" value={g.machine} onChange={e => setBGroup(i, { machine: e.target.value })} />
              <input className="inp" style={{ width: 100 }} type="number" placeholder="卡/副本" value={g.cardsPerReplica} onChange={e => setBGroup(i, { cardsPerReplica: Number(e.target.value) })} />
              <input className="inp" style={{ width: 90 }} type="number" placeholder="副本" value={g.replicas} onChange={e => setBGroup(i, { replicas: Number(e.target.value) })} />
              <select className="inp" style={{ width: 110 }} value={g.precision} onChange={e => setBGroup(i, { precision: e.target.value })}>
                {['bf16', 'fp16', 'fp8', 'int8', 'int4'].map(p => <option key={p} value={p}>{p}</option>)}
              </select>
              {buildGroups.length > 1 && <button className="btn sm danger" onClick={() => setBuildGroups(gs => gs.filter((_, j) => j !== i))}>✕</button>}
            </div>
          ))}
          <button className="btn sm" onClick={() => setBuildGroups(gs => [...gs, { role: 'kv', machine: '', cardsPerReplica: 8, replicas: 1, precision: 'bf16' }])}>＋ 加 KV/其他组</button>

          <div className="alert warn mt12">
            <span className="ai">⚠️</span><div>提交前请确认：拓扑与所选配方一致；分离线的 P/D 需来自连通的双组（禁止把两条互不连通的混合线当 P 和 D）；基线匹配由服务端校验。</div>
          </div>
          <Field label="原因 reason" req><textarea className="inp w-full" rows={2} value={build.reason} onChange={e => setBuildField({ reason: e.target.value })} /></Field>
          <div className="flex mt12"><span className="sp" style={{ flex: 1 }} /><button className="btn pri" disabled={buildWrite.busy} onClick={doBuild}>发起建设（异步任务号可离页追踪）</button></div>
        </Card>
      )}

      {tab === 'lines' && (
        <>
          <Card title="产线筛选" className="mb16">
            <div className="flex gap8 wrap">
              <select className="inp" value={lq.topology} onChange={e => setLq(q => ({ ...q, topology: e.target.value }))}>
                <option value="">全部拓扑</option><option value="mixed">混合</option><option value="split">分离</option>
              </select>
              <select className="inp" value={lq.status} onChange={e => setLq(q => ({ ...q, status: e.target.value }))}>
                <option value="">全部状态</option>{LINE_STEPS.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
              <button className="btn pri" onClick={() => setAlq(lq)}>查询</button>
              <button className="btn" onClick={() => { setLq({ topology: '', status: '' }); setAlq({ topology: '', status: '' }); }}>清空</button>
            </div>
          </Card>
          <ErrorBox err={lines.err} retry onRetry={lines.reload} />
          <Card title={`产线${lines.items ? `（${lines.items.length}）` : ''}`} noPad>
            {lines.items && lines.items.length === 0 && (
              <EmptyBox icon="🏭" title="暂无产线" desc="首动作：在「建设向导」发起产线建设" action={<button className="btn pri" onClick={() => setTab('build')}>去建设</button>} />
            )}
            {lines.items && lines.items.length > 0 && (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>名称</th><th>模型</th><th>配方</th><th>拓扑</th><th>基线</th><th>状态</th><th className="num">修订</th><th></th></tr></thead>
                  <tbody>
                    {lines.items.map(l => (
                      <tr key={l.id}>
                        <td className="cell-main">{l.name}</td>
                        <td className="mono">{l.modelId.slice(0, 12)}</td>
                        <td className="mono">{l.recipeVersionId.slice(0, 12)}</td>
                        <td>{l.topology === 'split' ? <M1Tag kind="brand" text="分离" /> : <M1Tag kind="info" text="混合" />}</td>
                        <td className="sub">{l.baselineId ? <span className="mono">{l.baselineId.slice(0, 12)}</span> : <M1Tag kind="missing" text="应修订/未验收" />}</td>
                        <td><StatusTag status={l.status} /></td>
                        <td className="num">{l.revision}</td>
                        <td><button className="btn sm" onClick={() => openDetail(l)}>详情</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      {/* 产线详情 */}
      <Drawer open={detailOpen} title="产线详情" sub={detail?.line.name} onClose={() => setDetailOpen(false)}>
        <ErrorBox err={detailErr} />
        {detail && (
          <>
            <div className="mb12"><StatusSteps steps={LINE_STEPS} current={detail.line.status} /></div>
            <div className="kpi-grid mb16">
              <KpiCard label="当前修订" value={detail.revision.status} unit={detail.revision.id.slice(0, 8)} />
              <KpiCard label="资源组" value={detail.groups.length} unit="组" />
              <KpiCard label="实例" value={detail.instances.length} unit="个" />
              <KpiCard label="基线" value={detail.line.baselineId ? '已回填' : '未验收'} />
            </div>
            {(detail.line.status === 'deploying' || detail.revision.status === 'deploying' || detail.revision.status === 'preheating') && (
              <div className="alert warn"><span className="ai">⚠️</span><div>部署/预热失败会回收本次新增分配；下方实例若健康异常即属可回收资源。</div></div>
            )}
            <Card title="资源组" className="mb16" noPad>
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>角色</th><th>机型</th><th className="num">卡/副本</th><th className="num">副本</th><th>修订</th></tr></thead>
                <tbody>{detail.groups.map(g => (
                  <tr key={g.id}><td>{g.role === 'full' ? '混合' : g.role.toUpperCase()}</td><td className="mono">{g.machine}</td><td className="num">{g.cardsPerReplica}</td><td className="num">{g.replicas}</td><td className="mono">{g.lineRevisionId.slice(0, 10)}</td></tr>
                ))}</tbody>
              </table></div>
            </Card>
            <Card title="实例与 Endpoint" className="mb16" noPad>
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>外部 ID</th><th>状态</th><th>健康</th></tr></thead>
                <tbody>{detail.instances.map(ins => (
                  <tr key={ins.id}><td className="mono">{ins.externalId}</td><td><StatusTag status={ins.status} /></td><td><StatusTag status={ins.health} /></td></tr>
                ))}{detail.instances.length === 0 && <tr><td colSpan={3} className="sub">无实例</td></tr>}</tbody>
              </table></div>
              {detail.endpoint && <div style={{ padding: 12, borderTop: '1px solid var(--line2)' }}><span className="sub">Endpoint：</span><span className="mono">{detail.endpoint.url}</span><span className="sub">（{detail.endpoint.protocol} · {detail.endpoint.status}）</span></div>}
            </Card>
            <div className="sub mb8">运维动作（均为高风险，需确认影响并注明原因）</div>
            <div className="flex gap8 wrap">
              <button className="btn" onClick={() => setScaleOpen(true)}>独立扩缩容</button>
              <button className="btn" onClick={() => lineAction('预热', ['推进当前修订至预热', '预热失败回收本次增量'], '确认预热', `/api/v2/lines/${detail.line.id}/preheat`, (_r, d) => ({ revisionId: d.revision.id }))}>预热</button>
              <button className="btn pri" onClick={() => lineAction('验收并投产', ['联合验收通过后回填基线并更新供给', '认证产能计入可售'], '确认验收投产', `/api/v2/lines/${detail.line.id}/commission`, (_r, d) => ({ revisionId: d.revision.id, acceptanceId: d.acceptance?.id || '' }))}>验收投产</button>
              <button className="btn" onClick={() => lineAction('回滚', ['当前修订回滚', '回滚后生效上一稳定修订'], '确认回滚', `/api/v2/lines/${detail.line.id}/rollback`, (reason, d) => ({ revisionId: d.revision.id, reason }))}>回滚</button>
              <button className="btn warn" onClick={() => lineAction('排空', ['停止新接流，等待存量请求完成', '排空后进入 offline'], '确认排空', `/api/v2/lines/${detail.line.id}/drain`, (reason) => ({ reason }))}>排空</button>
              <button className="btn danger" onClick={() => lineAction('资源释放', ['释放物理资源，回执核对待回收卡', '释放后不再可恢复'], '确认释放', `/api/v2/lines/${detail.line.id}/release`, (reason) => ({ reason }))}>释放</button>
            </div>
          </>
        )}
      </Drawer>

      {/* 扩缩容 */}
      <Modal open={scaleOpen} title="独立扩缩容" onClose={() => setScaleOpen(false)}
        footer={<><button className="btn" onClick={() => setScaleOpen(false)}>取消</button><button className="btn pri" disabled={scaleWrite.busy} onClick={doScale}>确认扩缩容</button></>}>
        <Field label="资源组" req>
          <select className="inp w-full" value={scaleGroup} onChange={e => setScaleGroup(e.target.value)}>
            <option value="">选择资源组</option>
            {(detail?.groups || []).map(g => <option key={g.id} value={g.id}>{g.role === 'full' ? '混合' : g.role.toUpperCase()} · {g.machine} · {g.replicas} 副本</option>)}
          </select>
        </Field>
        <Field label="目标副本数" req hint={`${scaleGroupObj ? `当前 ${scaleGroupObj.replicas} 副本` : ''}`}>
          <input className="inp w-full" type="number" min={0} value={scaleTarget} onChange={e => setScaleTarget(e.target.value)} />
        </Field>
        <div className="alert info"><span className="ai">ℹ️</span><div>
          预计卡数变化 <b>{scaleDeltaCards >= 0 ? '+' : ''}{scaleDeltaCards}</b> 张；预计吞吐 = 单副本同条件基线 × 就绪副本数 × 实测扩展效率（基线覆盖整组时不重复乘副本）。
        </div></div>
        {scaleGroupObj?.role === 'd' && (detail?.groups || []).some(g => g.role === 'p') && (
          <div className="alert ok"><span className="ai">✅</span><div>仅 D 扩容，P 组保持不变。</div></div>
        )}
        <div className="alert warn"><span className="ai">⚠️</span><div>扩缩容可能影响已锁定保障合同，受影响的锁定量将在生效时高亮提示；缩容不足将以缺口呈现。</div></div>
        <Field label="原因 reason" req><textarea className="inp w-full" rows={2} value={scaleReason} onChange={e => setScaleReason(e.target.value)} /></Field>
      </Modal>

      <RiskModal
        open={!!risk}
        risk={risk ? { action: risk.action, impacts: risk.impacts, confirmLabel: risk.confirmLabel } : null}
        reason={riskReason}
        busy={actionWrite.busy}
        onReason={setRiskReason}
        onClose={() => { setRisk(null); setRiskReason(''); }}
        onConfirm={(reason) => { if (risk) void risk.exec(reason); }}
      />
    </>
  );
}