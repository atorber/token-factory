import React, { useCallback, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, KpiCard } from '../components/ui';
import { m1Get, errText } from './client';
import { M1Head, M1Tag, EmptyBox, ErrorBox } from './common';
import type { CapacitySnapshot } from './types';

const BOTTLENECK: Record<string, { tone: 'info' | 'brand' | 'warn' | 'err'; label: string }> = {
  p: { tone: 'info', label: 'P 瓶颈' },
  d: { tone: 'warn', label: 'D 瓶颈' },
  kv: { tone: 'brand', label: 'KV 传输瓶颈' },
  mixed: { tone: 'err', label: '联合瓶颈 (min P/D/KV)' },
};

// 仅用于【模拟数据】预览的可交互示例，明确标注，不落库、不对外。
const SIM_SNAPSHOT: CapacitySnapshot = {
  id: 'sim-snapshot', factoryId: 'factory-default', revision: 1,
  createdAt: '', updatedAt: '', actorId: '',
  lineId: 'demo-line', scenario: 'simulation', start: '', end: '',
  topology: 'split', inputTps: 6400, outputTps: 4600,
  bottleneck: 'mixed', jointPoints: [
    { inputTps: 3200, outputTps: 2200, kvThroughputTps: 2600 },
    { inputTps: 6400, outputTps: 4600, kvThroughputTps: 5200 },
  ],
  sellableInputTps: 5100, sellableOutputTps: 3800,
};

function normalizeSnapshot(raw: any): CapacitySnapshot {
  const num = (v: any) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const jointPoints = Array.isArray(raw?.jointPoints)
    ? raw.jointPoints.filter((p: any) => p && typeof p === 'object').map((p: any) => ({
      inputTps: num(p.inputTps),
      outputTps: num(p.outputTps),
      kvThroughputTps: p.kvThroughputTps === null || p.kvThroughputTps === undefined || p.kvThroughputTps === '' ? undefined : num(p.kvThroughputTps),
    }))
    : [];
  return {
    ...(raw || {}),
    id: raw?.id || '',
    lineId: raw?.lineId || '',
    scenario: raw?.scenario || '',
    topology: raw?.topology || '',
    bottleneck: raw?.bottleneck || '',
    start: raw?.start || '',
    end: raw?.end || '',
    inputTps: num(raw?.inputTps),
    outputTps: num(raw?.outputTps),
    sellableInputTps: num(raw?.sellableInputTps ?? raw?.inputTps),
    sellableOutputTps: num(raw?.sellableOutputTps ?? raw?.outputTps),
    jointPoints,
  } as CapacitySnapshot;
}

export function CapacityPage({ notify }: PageProps) {
  const [lineId, setLineId] = useState('');
  const [snap, setSnap] = useState<CapacitySnapshot | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [sim, setSim] = useState(false);

  const load = useCallback(async (id: string) => {
    if (!id.trim()) { notify('请输入产线 ID', 'warn'); return; }
    setSim(false);
    setLoading(true);
    setErr('');
    try {
      // 后端 GET /api/v2/capacity/lines/{id} 返回 {items:[snapshots],nextCursor}（兼容单对象/数组信封）。
      const res = await m1Get<any>(`/api/v2/capacity/lines/${id.trim()}`, { allowForbidden: true });
      const list: any[] = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : (res && (res.id || res.lineId) ? [res] : []);
      const valid = list.filter((x: any) => x && typeof x === 'object');
      const latest = valid.length
        ? [...valid].sort((a: any, b: any) => String(a?.start || '').localeCompare(String(b?.start || '')))[valid.length - 1]
        : null;
      setSnap(latest ? normalizeSnapshot(latest) : null);
    } catch (e) { setErr(errText(e)); setSnap(null); }
    finally { setLoading(false); }
  }, [notify]);

  const cur = sim ? normalizeSnapshot(SIM_SNAPSHOT) : snap;
  const points = Array.isArray(cur?.jointPoints) ? cur.jointPoints : [];

  return (
    <>
      <M1Head title="容量管理" desc="产线容量快照：输入/输出 Token/s、联合瓶颈、可售净额与场景切换" />
      <Card title="读取容量快照" desc="按产线 ID 读取联合瓶颈与可售净额，支持模拟场景预览" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 280 }} placeholder="产线 ID" value={lineId} onChange={e => setLineId(e.target.value)} />
          <button className="btn pri" disabled={loading} onClick={() => load(lineId)}>读取快照</button>
          <span className="sp" style={{ flex: 1 }} />
          <label className="chk-row" style={{ margin: 0 }}>
            <input type="checkbox" checked={sim} onChange={e => setSim(e.target.checked)} /> 显示模拟场景
          </label>
        </div>
      </Card>

      {sim && <div className="alert warn"><span className="ai">⚠️</span><div><M1Tag kind="mock" /> 以下为<b>模拟数据</b>，仅用于预览页面布局与交互，不代表真实底座；不会发起计费或占用产能。</div></div>}

      <ErrorBox err={err || null} />
      {!err && !cur && !loading && (
        <EmptyBox icon="📈" title="暂无容量快照" desc="输入产线 ID 读取；未产出快照时显示缺测" />
      )}

      {cur && (
        <>
          <div className="kpi-grid mb16">
            <KpiCard label="输入吞吐" value={cur.inputTps.toLocaleString()} unit="Token/s" />
            <KpiCard label="输出吞吐" value={cur.outputTps.toLocaleString()} unit="Token/s" />
            <KpiCard label="可售净额·输入" value={cur.sellableInputTps.toLocaleString()} unit="Token/s"
              extra={<span>基础供给净额 = 可承诺 − 相交锁定量</span>} />
            <KpiCard label="可售净额·输出" value={cur.sellableOutputTps.toLocaleString()} unit="Token/s" />
          </div>

          <Card title="联合瓶颈" desc="分离线 = min(P、D、KV 传输)；D 不健康或 KV 饱和时不得按 P 峰值新增保障" className="mb16">
            <div className="flex-c gap12">
              {(() => { const b = BOTTLENECK[cur.bottleneck] || { tone: 'ghost' as const, label: cur.bottleneck }; return <span className={`tag ${b.tone}`}>{b.label}</span>; })()}
              <span className="sub">拓扑：{cur.topology === 'split' ? 'PD 分离' : cur.topology === 'mixed' ? 'PD 混合' : (cur.topology || '-')} · 场景：<span className="mono">{cur.scenario}</span></span>
              {sim && <M1Tag kind="mock" />}
            </div>
            <div className="dl mt12">
              <dt>时间窗</dt><dd className="sub">{cur.start ? new Date(cur.start).toLocaleString('zh-CN') : '-'} ~ {cur.end ? new Date(cur.end).toLocaleString('zh-CN') : '-'}</dd>
              <dt>产线</dt><dd className="mono">{cur.lineId}</dd>
            </div>
          </Card>

          <Card title="联合可行点" desc="同时达标的输入/输出点；分离线含 KV 传输带宽；禁止把两条互不连通的混合线分别当 P 和 D" noPad>
            {points.length === 0 ? (
              <EmptyBox icon="∅" title="无样本" desc="零输入或未产生联合可行点" />
            ) : (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th className="num">输入 Token/s</th><th className="num">输出 Token/s</th><th className="num">KV 传输带宽</th><th>备注</th></tr></thead>
                  <tbody>
                    {points.map((p, i) => (
                      <tr key={i}>
                        <td className="num">{(Number(p.inputTps) || 0).toLocaleString('zh-CN')}</td>
                        <td className="num">{(Number(p.outputTps) || 0).toLocaleString('zh-CN')}</td>
                        <td className="num">{p.kvThroughputTps === undefined || p.kvThroughputTps === null ? '-' : Number(p.kvThroughputTps).toLocaleString('zh-CN')}</td>
                        <td className="sub">{p.kvThroughputTps === undefined || p.kvThroughputTps === null ? <M1Tag kind="missing" /> : 'KV 带宽'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}