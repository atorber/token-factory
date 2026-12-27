import React, { useEffect, useState, useCallback } from 'react';
import { apiFetch, streamPost, fmt, pct } from '../api';
import { AlertBar, Card, Drawer, Field, HBarList, KpiCard, Modal, ProgressBar, StatusTag, copyToClipboard } from '../components/ui';
import { LineChart, MultiLineChart, Sparkline } from '../components/Charts';

export interface PageProps {
  go: (route: string, opts?: { flowStep?: boolean }) => void;
  notify: (msg: string, type?: 'ok' | 'err' | 'warn') => void;
  liveTick: number;
}

/* ==================== S01 集群与资源池 ==================== */
export function ResClusterPage({ go, notify, liveTick }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'cluster' | 'pool' | 'adapter'>('cluster');
  const [clusterDetail, setClusterDetail] = useState<any>(null);
  const [editPool, setEditPool] = useState<any>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [adapterForm, setAdapterForm] = useState<any>({});
  const [testResult, setTestResult] = useState<string>('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/v1/compute/overview');
      setData(res);
      setAdapterForm(res.adapter || {});
    } catch (e: any) {
      notify(e.message, 'err');
    }
  }, [notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const doSync = async () => {
    try {
      const r = await apiFetch('/api/v1/compute/sync', { method: 'POST' });
      notify(`同步完成：${r.clusters} 集群 / ${r.gpuTotal} GPU / ${r.npuTotal} NPU`, 'ok');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const saveAndTestAdapter = async () => {
    try {
      await apiFetch('/api/v1/compute/adapter', { method: 'PUT', body: JSON.stringify(adapterForm) });
      const res = await apiFetch('/api/v1/compute/adapter/test', { method: 'POST', body: JSON.stringify(adapterForm) });
      setTestResult(`连接测试通过（延迟 ${res.latencyMs}ms）· ${res.summary}`);
      notify('算力底座配置已保存并测试通过', 'ok');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const savePool = async () => {
    if (!editPool) return;
    try {
      await apiFetch(`/api/v1/compute/pools/${editPool.id}`, { method: 'PUT', body: JSON.stringify(editPool) });
      notify('资源池配置已保存', 'ok');
      setEditPool(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  if (!data) return <div className="empty">加载算力底座数据中…</div>;
  const { kpi, clusters, pools, nodes, adapter, syncTasks } = data;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">集群与资源池</div>
          <div className="ph-d">S01 算力资源接入系统 · 通过 ComputeProvider 适配器对接 Mock 算力底座（可无缝替换为真实底座 API / K8s）</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={doSync}>🔄 同步资源</button>
          <button className="btn pri" onClick={() => { setTestResult(''); setConnectOpen(true); }}>⚙️ 平台连接配置</button>
        </div>
      </div>

      <AlertBar type="info">
        <b>适配器模式：</b>当前运行在 <b>Mock 算力底座</b>（<span className="mono">ComputeProvider</span> 接口），支持真实的算力申请、副本扩缩、节点隔离与指标采集，后续接入真实异构算力底座只需新增 Adapter 实现。
      </AlertBar>

      <div className="kpi-grid mb16">
        <KpiCard label="接入集群" value={kpi.clusterCount} unit="个" extra={<span className="up">{kpi.clusterCount} 个集群在线</span>} spark={<Sparkline data={[3, 3, 4, 4, 4, 4, kpi.clusterCount]} color="#12a150" />} />
        <KpiCard label="GPU 总量" value={kpi.gpuTotal} unit="卡" extra="H20 ×112 · A800 ×48" spark={<Sparkline data={[120, 132, 148, 160, 160, 160, kpi.gpuTotal]} />} />
        <KpiCard label="NPU 总量" value={kpi.npuTotal} unit="卡" extra="昆仑芯 ×48" spark={<Sparkline data={[32, 32, 48, 48, 48, 48, kpi.npuTotal]} color="#7a5af8" />} />
        <KpiCard label="平均利用率" value={kpi.avgUtil} unit="%" extra={<span className="up">实时采集</span>} spark={<Sparkline data={[62, 64, 68, 70, 69, 71, kpi.avgUtil]} color="#e8912a" />} />
        <KpiCard label="可调度算力" value={kpi.availCards} unit="卡" extra={`总节点 ${kpi.totalNodes} 台`} />
      </div>

      <div className="tabs">
        <button className={tab === 'cluster' ? 'on' : ''} onClick={() => setTab('cluster')}>集群列表<span className="cnt">{clusters.length}</span></button>
        <button className={tab === 'pool' ? 'on' : ''} onClick={() => setTab('pool')}>资源池<span className="cnt">{pools.length}</span></button>
        <button className={tab === 'adapter' ? 'on' : ''} onClick={() => setTab('adapter')}>适配器状态</button>
      </div>

      {tab === 'cluster' && (
        <Card desc="集群同步自资源底座适配器" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr><th>集群名称</th><th>地域</th><th>GPU 资源</th><th>NPU 资源</th><th>节点</th><th>资源池</th><th style={{ width: 150 }}>利用率</th><th className="num">功耗</th><th>状态</th><th className="act">操作</th></tr>
              </thead>
              <tbody>
                {clusters.map((c: any) => (
                  <tr key={c.id}>
                    <td><div className="cell-main">{c.name}</div><div className="cell-sub mono">{c.id}</div></td>
                    <td>{c.region}</td>
                    <td>{c.gpuType} ×{c.gpuTotal} <span className="sub">(用{c.gpuUsed})</span></td>
                    <td>{c.npuType} ×{c.npuTotal}</td>
                    <td>{c.nodeCount} 台</td>
                    <td><span className={`tag ${c.pool.includes('专属') ? 'brand' : 'ghost'}`}>{c.pool}</span></td>
                    <td><ProgressBar value={c.used} /></td>
                    <td className="num">{c.power} kW</td>
                    <td><StatusTag status={c.status} /></td>
                    <td className="act">
                      <button className="link" onClick={() => go('res-node')}>节点</button>
                      <button className="link" onClick={() => setClusterDetail(c)}>详情</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'pool' && (
        <Card desc="资源池用于隔离不同等级客户的生产资源" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr><th>资源池</th><th>类型</th><th>所属集群</th><th className="num">总容量</th><th className="num">已用</th><th className="num">可用</th><th>服务对象</th><th>SLA</th><th className="act">操作</th></tr>
              </thead>
              <tbody>
                {pools.map((p: any) => (
                  <tr key={p.id}>
                    <td><div className="cell-main">{p.name}</div><div className="cell-sub mono">{p.id}</div></td>
                    <td><span className={`tag ${p.type === '专属' ? 'brand' : 'ghost'}`}>{p.type}</span></td>
                    <td>{p.cluster}</td>
                    <td className="num">{p.totalCards} 卡</td>
                    <td className="num">{p.usedCards} 卡</td>
                    <td className="num"><b style={{ color: p.availCards < 5 ? 'var(--err)' : 'var(--ok)' }}>{p.availCards} 卡</b></td>
                    <td>{p.tenant}</td>
                    <td>{p.sla}</td>
                    <td className="act"><button className="link" onClick={() => setEditPool({ ...p })}>配置</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'adapter' && (
        <Card title="资源底座适配器" desc="ComputeProvider · 统一封装异构算力平台 API">
          <div className="grid2">
            <div className="dl">
              <dt>当前驱动</dt><dd><span className="tag brand">{adapter.providerType}</span></dd>
              <dt>平台地址</dt><dd className="mono">{adapter.baseUrl}</dd>
              <dt>认证方式</dt><dd>AK/SK 签名（HMAC-SHA256）</dd>
              <dt>适配版本</dt><dd>{adapter.version}</dd>
              <dt>最近同步</dt><dd>{adapter.lastSyncAt} · 成功</dd>
              <dt>连接状态</dt><dd><StatusTag status={adapter.status} /></dd>
            </div>
            <div>
              <div className="sub mb8">已封装接口能力</div>
              <HBarList items={[
                { k: '资源发现（集群/节点/资源池）', v: 100, label: '8 个接口' },
                { k: '模型部署申请与状态同步', v: 100, label: '6 个接口' },
                { k: '资源监控指标采集', v: 85, label: '12 个指标' },
                { k: '资源释放与扩缩容', v: 70, label: '4 个接口' },
              ]} />
            </div>
          </div>
          <div className="hr" />
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>任务</th><th>频率</th><th>上次执行</th><th>耗时</th><th>结果</th><th className="act">操作</th></tr></thead>
              <tbody>
                {syncTasks.map((t: any) => (
                  <tr key={t.id}>
                    <td>{t.name}</td><td>{t.schedule}</td><td className="mono">{t.lastRunAt}</td><td>{t.duration}</td>
                    <td><StatusTag status={t.status} /></td>
                    <td className="act"><button className="link" onClick={doSync}>立即执行</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Drawer open={!!clusterDetail} title={clusterDetail?.name || ''} sub="集群详情" onClose={() => setClusterDetail(null)}
        footer={<><button className="btn" onClick={() => setClusterDetail(null)}>关闭</button><button className="btn pri" onClick={() => { setClusterDetail(null); go('res-node'); }}>查看节点监控</button></>}>
        {clusterDetail && (
          <>
            <div className="kv-grid mb16">
              <div><div className="k">GPU</div><div className="v">{clusterDetail.gpuType} ×{clusterDetail.gpuTotal}</div></div>
              <div><div className="k">NPU</div><div className="v">{clusterDetail.npuType} ×{clusterDetail.npuTotal}</div></div>
              <div><div className="k">节点数</div><div className="v">{clusterDetail.nodeCount}</div></div>
              <div><div className="k">利用率</div><div className="v">{pct(clusterDetail.used)}</div></div>
              <div><div className="k">单卡小时成本</div><div className="v">¥{clusterDetail.gpuHourlyCost}</div></div>
            </div>
            <Card title="节点分布" noPad className="mb16">
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>节点</th><th>芯片</th><th>状态</th><th>GPU 利用率</th><th>温度</th></tr></thead>
                  <tbody>
                    {nodes.filter((n: any) => n.clusterId === clusterDetail.id).map((n: any) => (
                      <tr key={n.id}><td className="mono">{n.name}</td><td>{n.chip}</td><td><StatusTag status={n.status} /></td><td>{pct(n.gpuUtil)}</td><td>{n.temp}℃</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <Card title="集群成本分摊" desc="用于 Token 单位成本核算">
              <HBarList items={[
                { k: '算力折旧', v: 58, label: '58%' },
                { k: '电力', v: 26, label: '26%', cls: 'warn' },
                { k: '网络与存储', v: 9, label: '9%' },
                { k: '运维人力', v: 7, label: '7%' },
              ]} />
            </Card>
          </>
        )}
      </Drawer>

      <Modal open={connectOpen} title="算力底座连接配置" size="lg" onClose={() => setConnectOpen(false)}
        footer={<><button className="btn" onClick={() => setConnectOpen(false)}>取消</button><button className="btn pri" onClick={saveAndTestAdapter}>保存并测试连接</button></>}>
        <div className="form-grid">
          <Field label="驱动模式" req>
            <select className="sel w-full" value={adapterForm.providerType || 'mock'} onChange={e => setAdapterForm({ ...adapterForm, providerType: e.target.value })}>
              <option value="mock">Mock 算力底座（当前单机推荐）</option>
              <option value="kubernetes">Kubernetes GPU Operator（预留）</option>
              <option value="resource_hub">异构资源底座 OpenAPI（预留）</option>
            </select>
          </Field>
          <Field label="平台地址" req><input className="inp w-full mono" value={adapterForm.baseUrl || ''} onChange={e => setAdapterForm({ ...adapterForm, baseUrl: e.target.value })} /></Field>
          <Field label="AccessKey"><input className="inp w-full mono" value={adapterForm.accessKey || ''} onChange={e => setAdapterForm({ ...adapterForm, accessKey: e.target.value })} /></Field>
          <Field label="SecretKey" hint="后端安全保存，不回显明文"><input className="inp w-full mono" type="password" value={adapterForm.secretKey || ''} onChange={e => setAdapterForm({ ...adapterForm, secretKey: e.target.value })} /></Field>
          <Field label="适配版本"><input className="inp w-full" value={adapterForm.version || 'v2.4.1'} onChange={e => setAdapterForm({ ...adapterForm, version: e.target.value })} /></Field>
        </div>
        {testResult && <div className="mt16"><AlertBar type="ok">{testResult}</AlertBar></div>}
      </Modal>

      <Modal open={!!editPool} title={`资源池配置 · ${editPool?.name || ''}`} onClose={() => setEditPool(null)}
        footer={<><button className="btn" onClick={() => setEditPool(null)}>取消</button><button className="btn pri" onClick={savePool}>保存</button></>}>
        {editPool && (
          <div className="form-grid">
            <Field label="名称" req><input className="inp w-full" value={editPool.name} onChange={e => setEditPool({ ...editPool, name: e.target.value })} /></Field>
            <Field label="隔离类型" req>
              <select className="sel w-full" value={editPool.type} onChange={e => setEditPool({ ...editPool, type: e.target.value })}>
                <option value="共享">共享</option><option value="专属">专属</option>
              </select>
            </Field>
            <Field label="服务对象"><input className="inp w-full" value={editPool.tenant} onChange={e => setEditPool({ ...editPool, tenant: e.target.value })} /></Field>
            <Field label="总容量（卡）"><input className="inp w-full" type="number" value={editPool.totalCards} onChange={e => setEditPool({ ...editPool, totalCards: Number(e.target.value) })} /></Field>
            <Field label="SLA"><input className="inp w-full" value={editPool.sla} onChange={e => setEditPool({ ...editPool, sla: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ==================== S01 节点监控 ==================== */
export function ResNodePage({ go, notify, liveTick }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [filter, setFilter] = useState('all');
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    try { setData(await apiFetch('/api/v1/compute/overview')); } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const isolate = async (id: string) => {
    try { await apiFetch(`/api/v1/compute/nodes/${id}/isolate`, { method: 'POST' }); notify('节点已隔离', 'warn'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };
  const recover = async (id: string) => {
    try { await apiFetch(`/api/v1/compute/nodes/${id}/recover`, { method: 'POST' }); notify('节点已恢复上线', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  if (!data) return <div className="empty">加载节点监控…</div>;
  const nodes: any[] = data.nodes || [];
  const filtered = filter === 'all' ? nodes : nodes.filter(n => n.status === filter);
  const errCount = nodes.filter(n => n.status === 'error' || n.status === 'isolated').length;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">节点监控</div>
          <div className="ph-d">实时采集 GPU/NPU 利用率、显存、温度与健康状态，支持一键隔离与恢复</div>
        </div>
      </div>

      {errCount > 0 && <AlertBar type="err">当前存在 <b>{errCount}</b> 台异常/隔离节点，请及时排查或恢复上线。</AlertBar>}

      <div className="kpi-grid mb16">
        <KpiCard label="纳管节点" value={nodes.length} unit="台" extra={`异常/隔离 ${errCount} 台`} />
        <KpiCard label="GPU 平均利用率" value={data.kpi.avgUtil} unit="%" spark={<Sparkline data={[64, 68, 70, 71, 69, 72, data.kpi.avgUtil]} color="#e8912a" />} />
        <KpiCard label="最高温度" value={Math.max(...nodes.map(n => n.temp))} unit="℃" />
        <KpiCard label="异常节点" value={errCount} unit="台" />
      </div>

      <Card desc="由后端 Worker 定时采集并推送" noPad>
        <div className="toolbar">
          <div className="seg">
            {[['all', '全部'], ['busy', '占用'], ['idle', '空闲'], ['error', '异常'], ['isolated', '已隔离']].map(([k, lb]) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{lb}</button>
            ))}
          </div>
          <div className="sp" />
          <span className="sub">共 {filtered.length} 台</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr><th>节点</th><th>集群</th><th>芯片</th><th>显存</th><th>状态</th><th style={{ width: 145 }}>GPU 利用率</th><th style={{ width: 145 }}>显存占用</th><th>温度</th><th>承载部署</th><th className="act">操作</th></tr>
            </thead>
            <tbody>
              {filtered.map(n => (
                <tr key={n.id}>
                  <td className="mono">{n.name}</td><td>{n.cluster}</td><td>{n.chip}</td><td>{n.vram}</td>
                  <td><StatusTag status={n.status} /></td>
                  <td><ProgressBar value={n.gpuUtil} /></td>
                  <td><ProgressBar value={n.vramUtil} /></td>
                  <td style={{ color: n.temp > 80 ? 'var(--err)' : n.temp > 70 ? 'var(--warn)' : undefined }}>{n.temp}℃</td>
                  <td className="mono">{n.deploy}</td>
                  <td className="act">
                    <button className="link" onClick={() => setDetail(n)}>详情</button>
                    {n.status !== 'isolated' && <button className="link danger" onClick={() => isolate(n.id)}>隔离</button>}
                    {(n.status === 'isolated' || n.status === 'error') && <button className="link" onClick={() => recover(n.id)}>恢复</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title={detail?.name || ''} sub={detail?.cluster} onClose={() => setDetail(null)}>
        {detail && (
          <>
            <div className="kv-grid mb16">
              <div><div className="k">芯片</div><div className="v" style={{ fontSize: 14 }}>{detail.chip}</div></div>
              <div><div className="k">GPU 利用率</div><div className="v">{pct(detail.gpuUtil)}</div></div>
              <div><div className="k">显存占用</div><div className="v">{pct(detail.vramUtil)}</div></div>
              <div><div className="k">温度</div><div className="v">{detail.temp}℃</div></div>
            </div>
            <Card title="近 24 小时 GPU 利用率" className="mb16">
              <LineChart data={[42, 48, 55, 62, 68, 72, 75, 79, 82, 76, 71, Math.round(detail.gpuUtil * 100)]} labels={['00时', '04时', '08时', '12时', '16时', '20时', '现在']} height={180} />
            </Card>
            <Card title="承载推理部署">
              <div className="list-row">
                <div className="li-ic" style={{ background: 'var(--brand2)', color: 'var(--brand)' }}>🔌</div>
                <div className="li-t"><div className="t">{detail.deploy}</div><div className="d">归属：{detail.tenant}</div></div>
                <button className="btn sm" onClick={() => { setDetail(null); go('model-endpoint'); }}>查看服务</button>
              </div>
            </Card>
          </>
        )}
      </Drawer>
    </>
  );
}

/* ==================== S02 模型仓库 ==================== */
export function ModelListPage({ go, notify }: PageProps) {
  const [models, setModels] = useState<any[]>([]);
  const [tokenizers, setTokenizers] = useState<any[]>([]);
  const [tab, setTab] = useState<'list' | 'tokenizer' | 'flow'>('list');
  const [kw, setKw] = useState('');
  const [st, setSt] = useState('all');
  const [detail, setDetail] = useState<any>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcText, setCalcText] = useState('分析一下这份季度财报的核心风险，并给出三条应对建议。');
  const [calcRes, setCalcRes] = useState<any>(null);
  const [form, setForm] = useState({ name: '', vendor: '通义千问', source: '开源', repoUri: 'hf://', arch: 'Dense', params: '72B', ctx: '128K', quant: 'BF16', modal: '文本', tokenizer: 'qwen3', license: 'Apache-2.0', tags: '通用, 中文' });

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/v1/models');
      setModels(res.models || []);
      setTokenizers(res.tokenizers || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const runCalc = useCallback(async (text: string) => {
    try {
      const r = await apiFetch('/api/v1/tokenizers/calc', { method: 'POST', body: JSON.stringify({ tokenizerId: 'qwen3', text }) });
      setCalcRes(r);
    } catch {}
  }, []);

  useEffect(() => { if (calcOpen) runCalc(calcText); }, [calcOpen, calcText, runCalc]);

  const submitModel = async () => {
    try {
      await apiFetch('/api/v1/models', {
        method: 'POST',
        body: JSON.stringify({ ...form, tags: form.tags.split(/[,，]/).map(s => s.trim()).filter(Boolean) }),
      });
      notify('模型注册并验证通过', 'ok');
      setCreateOpen(false);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const list = models.filter(m => (st === 'all' || m.status === st) && (!kw || m.name.toLowerCase().includes(kw.toLowerCase()) || m.vendor.includes(kw)));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">模型仓库</div>
          <div className="ph-d">S02 模型工厂 · 统一管理模型资源、版本、授权与 Tokenizer（模型 ≠ Token 商品）</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={() => setCalcOpen(true)}>🔤 Token 计算器</button>
          <button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 注册模型</button>
        </div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="模型总数" value={models.length} unit="个" />
        <KpiCard label="已部署" value={models.filter(m => m.status === 'deployed').length} unit="个" />
        <KpiCard label="Tokenizer" value={tokenizers.length} unit="套" />
        <KpiCard label="平均 TTFT" value="0.31" unit="秒" spark={<Sparkline data={[0.42, 0.38, 0.35, 0.33, 0.32, 0.31]} color="#12a150" />} />
      </div>

      <div className="tabs">
        <button className={tab === 'list' ? 'on' : ''} onClick={() => setTab('list')}>模型列表<span className="cnt">{models.length}</span></button>
        <button className={tab === 'tokenizer' ? 'on' : ''} onClick={() => setTab('tokenizer')}>Tokenizer 管理<span className="cnt">{tokenizers.length}</span></button>
        <button className={tab === 'flow' ? 'on' : ''} onClick={() => setTab('flow')}>模型生命周期</button>
      </div>

      {tab === 'list' && (
        <Card desc="模型与商品解耦：一个模型可部署多个 Endpoint，也可被多个 Token 商品引用" noPad>
          <div className="toolbar">
            <input className="inp w" placeholder="搜索模型名称 / 厂商" value={kw} onChange={e => setKw(e.target.value)} />
            <select className="sel" value={st} onChange={e => setSt(e.target.value)}>
              <option value="all">全部状态</option>
              <option value="deployed">已部署</option>
              <option value="verified">已验证</option>
              <option value="draft">草稿</option>
            </select>
            <div className="sp" /><span className="sub">共 {list.length} 个模型</span>
          </div>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>模型</th><th>厂商 / 来源</th><th>架构 / 参数</th><th>上下文</th><th>精度</th><th>模态</th><th>Tokenizer</th><th className="num">部署数</th><th>状态</th><th className="act">操作</th></tr></thead>
              <tbody>
                {list.map(m => (
                  <tr key={m.id}>
                    <td><div className="cell-main">{m.name}</div><div className="cell-sub">{m.ver} · {m.license}</div></td>
                    <td><div>{m.vendor}</div><div className="cell-sub">{m.source}</div></td>
                    <td><div>{m.arch}</div><div className="cell-sub">{m.params}</div></td>
                    <td>{m.ctx}</td><td>{m.quant}</td>
                    <td><span className={`tag ${m.modal === '向量' ? 'info' : m.modal === '多模态' ? 'warn' : ''}`}>{m.modal}</span></td>
                    <td className="mono">{m.tokenizer}</td>
                    <td className="num">{m.deploys}</td>
                    <td><StatusTag status={m.status} /></td>
                    <td className="act">
                      <button className="link" onClick={() => setDetail(m)}>详情</button>
                      <button className="link" onClick={() => go('model-eval')}>评测</button>
                      <button className="link" onClick={() => go('model-deploy')}>部署</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'tokenizer' && (
        <Card title="Tokenizer 管理中心" desc="不同模型独立管理分词规则，服务端 Usage 为计量唯一准星" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Tokenizer</th><th>关联模型</th><th>版本</th><th className="num">词表大小</th><th>计量口径</th><th className="num">Usage 偏差</th><th>状态</th><th className="act">操作</th></tr></thead>
              <tbody>
                {tokenizers.map(t => (
                  <tr key={t.id}>
                    <td className="mono cell-main">{t.name}</td>
                    <td>{(t.modelNames || []).join(' / ')}</td>
                    <td>{t.ver}</td>
                    <td className="num">{fmt(t.vocabSize)}</td>
                    <td className="mono">{t.meteringRule}</td>
                    <td className="num">{t.usageDeviation}%</td>
                    <td><StatusTag status={t.status} /></td>
                    <td className="act"><button className="link" onClick={() => setCalcOpen(true)}>Token 计算</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'flow' && (
        <Card title="模型生命周期" desc="从注册到下线的标准状态机">
          <div className="steps" style={{ justifyContent: 'center', margin: '20px 0' }}>
            <div className="step done"><span className="sn">1</span>草稿</div><div className="step-line done" />
            <div className="step done"><span className="sn">2</span>已验证</div><div className="step-line done" />
            <div className="step on"><span className="sn">3</span>可部署</div><div className="step-line" />
            <div className="step"><span className="sn">4</span>已部署</div><div className="step-line" />
            <div className="step"><span className="sn">5</span>已下线</div>
          </div>
        </Card>
      )}

      <Drawer open={!!detail} title={detail?.name || ''} sub={`${detail?.ver || ''} · ${detail?.vendor || ''}`} onClose={() => setDetail(null)}
        footer={<><button className="btn" onClick={() => setDetail(null)}>关闭</button><button className="btn pri" onClick={() => { setDetail(null); go('model-deploy'); }}>前往部署</button></>}>
        {detail && (
          <>
            <div className="kv-grid mb16">
              <div><div className="k">架构</div><div className="v">{detail.arch}</div></div>
              <div><div className="k">参数</div><div className="v">{detail.params}</div></div>
              <div><div className="k">上下文</div><div className="v">{detail.ctx}</div></div>
              <div><div className="k">精度</div><div className="v">{detail.quant}</div></div>
            </div>
            <Card title="基础信息">
              <div className="dl">
                <dt>模型 ID</dt><dd className="mono">{detail.id}</dd>
                <dt>仓库地址</dt><dd className="mono">{detail.repoUri}</dd>
                <dt>Tokenizer</dt><dd className="mono">{detail.tokenizer}</dd>
                <dt>授权协议</dt><dd>{detail.license}</dd>
                <dt>标签</dt><dd><div className="pill-row">{(detail.tags || []).map((t: string) => <span key={t} className="tag">{t}</span>)}</div></dd>
              </div>
            </Card>
          </>
        )}
      </Drawer>

      <Modal open={createOpen} title="注册模型" size="lg" onClose={() => setCreateOpen(false)}
        footer={<><button className="btn" onClick={() => setCreateOpen(false)}>取消</button><button className="btn pri" onClick={submitModel}>注册并验证</button></>}>
        <div className="form-grid">
          <Field label="模型名称" req><input className="inp w-full" placeholder="如 Qwen3-110B" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="厂商" req><input className="inp w-full" value={form.vendor} onChange={e => setForm({ ...form, vendor: e.target.value })} /></Field>
          <Field label="仓库地址" req><input className="inp w-full mono" value={form.repoUri} onChange={e => setForm({ ...form, repoUri: e.target.value })} /></Field>
          <Field label="参数规模"><input className="inp w-full" value={form.params} onChange={e => setForm({ ...form, params: e.target.value })} /></Field>
          <Field label="架构"><select className="sel w-full" value={form.arch} onChange={e => setForm({ ...form, arch: e.target.value })}><option>Dense</option><option>MoE</option><option>Encoder</option></select></Field>
          <Field label="上下文"><input className="inp w-full" value={form.ctx} onChange={e => setForm({ ...form, ctx: e.target.value })} /></Field>
          <Field label="精度"><select className="sel w-full" value={form.quant} onChange={e => setForm({ ...form, quant: e.target.value })}><option>BF16</option><option>FP8</option><option>INT8</option><option>FP16</option></select></Field>
          <Field label="Tokenizer"><select className="sel w-full" value={form.tokenizer} onChange={e => setForm({ ...form, tokenizer: e.target.value })}><option>qwen3</option><option>deepseek-v3</option><option>bge</option><option>llama3</option></select></Field>
          <Field label="授权协议"><input className="inp w-full" value={form.license} onChange={e => setForm({ ...form, license: e.target.value })} /></Field>
          <Field label="能力标签"><input className="inp w-full" value={form.tags} onChange={e => setForm({ ...form, tags: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={calcOpen} title="Token 计算器（后端实时预估）" size="lg" onClose={() => setCalcOpen(false)}
        footer={<button className="btn pri" onClick={() => setCalcOpen(false)}>关闭</button>}>
        <div className="form-grid">
          <Field label="输入文本"><textarea className="inp" rows={5} value={calcText} onChange={e => setCalcText(e.target.value)} /></Field>
        </div>
        <div className="hr" />
        <div className="kv-grid">
          <div><div className="k">预估 Input Tokens</div><div className="v">{fmt(calcRes?.inputTokens)}</div></div>
          <div><div className="k">预估 Output Tokens</div><div className="v">{fmt(calcRes?.estimatedOutput)}</div></div>
          <div><div className="k">字符数</div><div className="v">{fmt(calcRes?.charCount)}</div></div>
          <div><div className="k">Token / 字符</div><div className="v">{calcRes?.ratio ?? '-'}</div></div>
        </div>
      </Modal>
    </>
  );
}

/* ==================== S02 模型部署 ==================== */
export function ModelDeployPage({ go, notify, liveTick }: PageProps) {
  const [deploys, setDeploys] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [pools, setPools] = useState<any[]>([]);
  const [detail, setDetail] = useState<any>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [scaleTarget, setScaleTarget] = useState<any>(null);
  const [replicas, setReplicas] = useState(2);
  const [form, setForm] = useState({ modelId: 'm-qw-vl', engine: 'vLLM 0.7.3', quant: 'BF16', tp: 8, pp: 1, gpuModel: 'H20', gpuCount: 4, poolId: 'pool-prod', replicas: 1, owner: '平台自营' });

  const load = useCallback(async () => {
    try {
      const [d, m, c] = await Promise.all([apiFetch('/api/v1/deployments'), apiFetch('/api/v1/models'), apiFetch('/api/v1/compute/overview')]);
      setDeploys(d.deployments || []);
      setModels(m.models || []);
      setPools(c.pools || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const submitDeploy = async () => {
    try {
      await apiFetch('/api/v1/deployments', { method: 'POST', body: JSON.stringify(form) });
      notify('部署任务已提交至 Mock 资源底座，后台 Worker 正在推进启动', 'ok');
      setCreateOpen(false);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const doScale = async () => {
    if (!scaleTarget) return;
    try {
      await apiFetch(`/api/v1/deployments/${scaleTarget.id}/scale`, { method: 'POST', body: JSON.stringify({ replicas }) });
      notify(`副本数已调整为 ${replicas}`, 'ok');
      setScaleTarget(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const doOffline = async (id: string) => {
    try {
      await apiFetch(`/api/v1/deployments/${id}/offline`, { method: 'POST' });
      notify('部署已下线并释放算力卡', 'warn');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">模型部署</div>
          <div className="ph-d">向资源底座申请 GPU 算力并启动推理容器，后台 Worker 自动推进状态从「部署中」→「运行中」</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 新建部署</button></div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="部署实例" value={deploys.length} unit="个" extra={`运行中 ${deploys.filter(d => d.status === 'running').length}`} />
        <KpiCard label="部署中" value={deploys.filter(d => d.status === 'deploying').length} unit="个" />
        <KpiCard label="占用总卡数" value={deploys.filter(d => d.status !== 'stopped').reduce((a, d) => a + (d.gpuCount || 1) * (d.replicas || 1), 0)} unit="卡" />
      </div>

      <Card desc="部署实例关联资源底座集群与资源池" noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>部署 ID</th><th>模型 / 版本</th><th>推理框架</th><th>集群 / 节点</th><th>资源规格</th><th>并行</th><th>精度</th><th className="num">副本</th><th>Endpoint</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {deploys.map(d => (
                <tr key={d.id}>
                  <td className="mono">{d.id}</td>
                  <td><div className="cell-main">{d.model}</div><div className="cell-sub">{d.ver}</div></td>
                  <td>{d.engine}</td>
                  <td><div>{d.cluster}</div><div className="cell-sub mono">{d.node}</div></td>
                  <td>{d.gpu}</td><td className="mono">TP{d.tp}·PP{d.pp}</td><td>{d.quant}</td>
                  <td className="num">{d.replicas}</td>
                  <td className="mono">{d.endpoint}</td>
                  <td><StatusTag status={d.status} /></td>
                  <td className="act">
                    <button className="link" onClick={() => setDetail(d)}>详情/日志</button>
                    {d.status === 'running' && (
                      <>
                        <button className="link" onClick={() => { setScaleTarget(d); setReplicas(d.replicas + 1); }}>扩缩容</button>
                        <button className="link danger" onClick={() => doOffline(d.id)}>下线</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title={`部署详情 · ${detail?.id || ''}`} sub={detail?.model} onClose={() => setDetail(null)}
        footer={<><button className="btn" onClick={() => setDetail(null)}>关闭</button><button className="btn pri" onClick={() => { setDetail(null); go('model-endpoint'); }}>管理 Endpoint</button></>}>
        {detail && (
          <>
            <Card title="配置信息" className="mb16">
              <div className="dl">
                <dt>模型</dt><dd>{detail.model} · {detail.ver}</dd>
                <dt>推理框架</dt><dd>{detail.engine}</dd>
                <dt>集群/节点</dt><dd>{detail.cluster} / <span className="mono">{detail.node}</span></dd>
                <dt>并行/精度</dt><dd className="mono">TP{detail.tp} · PP{detail.pp} · {detail.quant}</dd>
                <dt>副本数</dt><dd>{detail.replicas}</dd>
              </div>
            </Card>
            <Card title="容器启动日志" noPad>
              <div className="code" style={{ borderRadius: 0 }}>{(detail.logs || []).join('\n') || '暂无日志'}</div>
            </Card>
          </>
        )}
      </Drawer>

      <Modal open={createOpen} title="新建模型部署" size="lg" onClose={() => setCreateOpen(false)}
        footer={<><button className="btn" onClick={() => setCreateOpen(false)}>取消</button><button className="btn pri" onClick={submitDeploy}>提交部署申请</button></>}>
        <div className="form-grid">
          <Field label="模型" req>
            <select className="sel w-full" value={form.modelId} onChange={e => setForm({ ...form, modelId: e.target.value })}>
              {models.map(m => <option key={m.id} value={m.id}>{m.name} · {m.ver}</option>)}
            </select>
          </Field>
          <Field label="推理框架" req>
            <select className="sel w-full" value={form.engine} onChange={e => setForm({ ...form, engine: e.target.value })}>
              <option>vLLM 0.7.3</option><option>SGLang 0.4</option><option>TEI 1.4</option>
            </select>
          </Field>
          <Field label="资源池" req>
            <select className="sel w-full" value={form.poolId} onChange={e => setForm({ ...form, poolId: e.target.value })}>
              {pools.map(p => <option key={p.id} value={p.id}>{p.name}（可用 {p.availCards} 卡）</option>)}
            </select>
          </Field>
          <Field label="单副本卡数" req><input className="inp w-full" type="number" min={1} max={16} value={form.gpuCount} onChange={e => setForm({ ...form, gpuCount: Number(e.target.value) })} /></Field>
          <Field label="副本数" req><input className="inp w-full" type="number" min={1} max={8} value={form.replicas} onChange={e => setForm({ ...form, replicas: Number(e.target.value) })} /></Field>
          <Field label="精度"><select className="sel w-full" value={form.quant} onChange={e => setForm({ ...form, quant: e.target.value })}><option>BF16</option><option>FP8</option><option>INT8</option></select></Field>
        </div>
      </Modal>

      <Modal open={!!scaleTarget} title={`扩缩容 · ${scaleTarget?.id || ''}`} size="sm" onClose={() => setScaleTarget(null)}
        footer={<><button className="btn" onClick={() => setScaleTarget(null)}>取消</button><button className="btn pri" onClick={doScale}>确认调整</button></>}>
        <div className="form-grid">
          <Field label="目标副本数" req><input className="inp w-full" type="number" min={1} max={32} value={replicas} onChange={e => setReplicas(Number(e.target.value))} /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ==================== S02 推理服务 Endpoint（核心：支持配置真实 OpenAI-compatible 上游） ==================== */
export function ModelEndpointPage({ go, notify }: PageProps) {
  const [endpoints, setEndpoints] = useState<any[]>([]);
  const [deploys, setDeploys] = useState<any[]>([]);
  const [tab, setTab] = useState<'list' | 'protocol' | 'health'>('list');
  const [upstreamTarget, setUpstreamTarget] = useState<any>(null);
  const [upForm, setUpForm] = useState({ mode: 'mock', baseUrl: '', apiKey: '', upstreamModel: '', timeoutSec: 60 });
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ deploymentId: '', name: '', protocol: 'OpenAI-compatible', maxQps: 60, mode: 'mock', baseUrl: '', apiKey: '', upstreamModel: '' });
  const [testTarget, setTestTarget] = useState<any>(null);
  const [testPrompt, setTestPrompt] = useState('用三句话说明 Token 工厂的核心价值。');
  const [testStream, setTestStream] = useState(true);
  const [testOut, setTestOut] = useState('');
  const [testMeta, setTestMeta] = useState<any>(null);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [e, d] = await Promise.all([apiFetch('/api/v1/endpoints'), apiFetch('/api/v1/deployments')]);
      setEndpoints(e.endpoints || []);
      setDeploys(d.deployments || []);
    } catch (err: any) { notify(err.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const openUpstream = (ep: any) => {
    setUpstreamTarget(ep);
    setUpForm({
      mode: ep.upstream?.mode || 'mock',
      baseUrl: ep.upstream?.baseUrl || '',
      apiKey: ep.upstream?.hasApiKey ? '••••••••' : '',
      upstreamModel: ep.upstream?.upstreamModel || '',
      timeoutSec: ep.upstream?.timeoutSec || 60,
    });
  };

  const saveUpstream = async () => {
    if (!upstreamTarget) return;
    try {
      await apiFetch(`/api/v1/endpoints/${upstreamTarget.id}/upstream`, { method: 'PUT', body: JSON.stringify(upForm) });
      notify(`Endpoint「${upstreamTarget.name}」上游配置已更新为 ${upForm.mode}`, 'ok');
      setUpstreamTarget(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const createEp = async () => {
    try {
      await apiFetch('/api/v1/endpoints', {
        method: 'POST',
        body: JSON.stringify({
          deploymentId: createForm.deploymentId,
          name: createForm.name,
          protocol: createForm.protocol,
          maxQps: createForm.maxQps,
          upstream: {
            mode: createForm.mode,
            baseUrl: createForm.baseUrl,
            apiKey: createForm.apiKey,
            upstreamModel: createForm.upstreamModel,
            timeoutSec: 60,
          },
        }),
      });
      notify('Endpoint 已发布到生产目录', 'ok');
      setCreateOpen(false);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const runHealth = async (ep: any) => {
    try {
      const res = await apiFetch(`/api/v1/endpoints/${ep.id}/healthcheck`, { method: 'POST' });
      notify(res.detail, res.healthy ? 'ok' : 'err');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const resetCircuit = async (ep: any) => {
    try {
      await apiFetch(`/api/v1/endpoints/${ep.id}/reset-circuit`, { method: 'POST' });
      notify(`已重置 ${ep.name} 熔断状态`, 'ok');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const runTest = async () => {
    if (!testTarget) return;
    setTesting(true);
    setTestOut('');
    setTestMeta(null);
    try {
      await streamPost(
        `/api/v1/endpoints/${testTarget.id}/test`,
        { prompt: testPrompt, stream: testStream },
        (txt) => setTestOut(txt),
        (meta) => setTestMeta(meta)
      );
      notify('在线推理测试完成，Usage 已上报计量中心', 'ok');
    } catch (e: any) {
      setTestOut('调用失败: ' + e.message);
      notify(e.message, 'err');
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">推理服务 Endpoint</div>
          <div className="ph-d">每个 Endpoint 支持在「内置 Mock 模拟」与「真实 OpenAI-compatible 上游端点（vLLM / DeepSeek / 通义千问 / OpenAI）」间实时切换</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={() => { if (endpoints[0]) { setTestTarget(endpoints[0]); setTestOut(''); setTestMeta(null); } }}>🧪 在线测试</button>
          <button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 发布 Endpoint</button>
        </div>
      </div>

      <AlertBar type="info">
        <b>可配置上游：</b>点击任意 Endpoint 的 <b>「上游配置」</b> 即可填入真实 OpenAI-compatible <span className="mono">Base URL</span>、<span className="mono">API Key</span> 与 <span className="mono">上游模型名</span>，Gateway 将以原生流式 SSE 透传代理并自动提取 Usage 计费。
      </AlertBar>

      <div className="kpi-grid mb16">
        <KpiCard label="Endpoint 总数" value={endpoints.length} unit="个" extra={`已发布 ${endpoints.filter(e => e.published).length} 个`} />
        <KpiCard label="真实上游模式" value={endpoints.filter(e => e.upstream?.mode === 'openai_compat').length} unit="个" extra="OpenAI-compatible 代理" />
        <KpiCard label="健康实例" value={endpoints.filter(e => e.status === 'healthy').length} unit="个" />
        <KpiCard label="熔断中" value={endpoints.filter(e => e.circuitOpen).length} unit="个" />
      </div>

      <div className="tabs">
        <button className={tab === 'list' ? 'on' : ''} onClick={() => setTab('list')}>Endpoint 列表</button>
        <button className={tab === 'protocol' ? 'on' : ''} onClick={() => setTab('protocol')}>协议与开放接口</button>
        <button className={tab === 'health' ? 'on' : ''} onClick={() => setTab('health')}>健康检查与熔断</button>
      </div>

      {tab === 'list' && (
        <Card desc="Endpoint 是 Token 生产工厂的唯一生产资源" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Endpoint</th><th>模型 / 版本</th><th>上游推理模式</th><th>资源池</th><th className="num">QPS</th><th className="num">TTFT</th><th>关联商品</th><th>状态</th><th className="act">操作</th></tr></thead>
              <tbody>
                {endpoints.map(e => (
                  <tr key={e.id}>
                    <td><div className="cell-main mono">{e.name}</div><div className="cell-sub mono">{e.id}</div></td>
                    <td><div>{e.model}</div><div className="cell-sub">{e.ver}</div></td>
                    <td>
                      {e.upstream?.mode === 'openai_compat' ? (
                        <div>
                          <span className="tag ok">真实 OpenAI 上游</span>
                          <div className="cell-sub mono">{e.upstream.baseUrl} ({e.upstream.upstreamModel || '-'})</div>
                        </div>
                      ) : (
                        <div>
                          <span className="tag brand">内置 Mock 模拟</span>
                          <div className="cell-sub">零密钥开箱即用</div>
                        </div>
                      )}
                    </td>
                    <td>{e.pool}</td>
                    <td className="num">{e.qps}<span className="sub">/{e.maxQps}</span></td>
                    <td className="num">{e.ttft}s</td>
                    <td>{(e.products || []).map((p: string) => <span key={p} className="tag ghost" style={{ marginRight: 4 }}>{p}</span>)}</td>
                    <td><StatusTag status={e.status} /></td>
                    <td className="act">
                      <button className="link" onClick={() => openUpstream(e)}>上游配置</button>
                      <button className="link" onClick={() => { setTestTarget(e); setTestOut(''); setTestMeta(null); }}>测试</button>
                      <button className="link" onClick={() => runHealth(e)}>探测</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'protocol' && (
        <Card title="OpenAI-Compatible 开放网关协议" desc="本机直接访问 /v1/* 即可使用任意 OpenAI SDK 调用">
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>接口</th><th>用途</th><th>鉴权</th><th>状态</th></tr></thead>
              <tbody>
                <tr><td className="mono">GET /v1/models</td><td>查询当前 API Key 授权的 Token 商品模型</td><td>Bearer API Key</td><td><StatusTag status="success" /></td></tr>
                <tr><td className="mono">POST /v1/chat/completions</td><td>对话推理（支持真实 SSE 流式 & 非流式）</td><td>Bearer API Key</td><td><StatusTag status="success" /></td></tr>
                <tr><td className="mono">POST /v1/completions</td><td>文本补全</td><td>Bearer API Key</td><td><StatusTag status="success" /></td></tr>
                <tr><td className="mono">POST /v1/embeddings</td><td>向量生成</td><td>Bearer API Key</td><td><StatusTag status="success" /></td></tr>
                <tr><td className="mono">POST /v1/batches & GET /v1/batches/:id</td><td>异步批量推理任务</td><td>Bearer API Key</td><td><StatusTag status="success" /></td></tr>
                <tr><td className="mono">GET /v1/usage</td><td>查询租户实时 Token 用量与费用</td><td>Bearer API Key</td><td><StatusTag status="success" /></td></tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'health' && (
        <Card title="健康检查与自动熔断" desc="连续 3 次上游失败自动熔断摘除，支持手动探测与重置" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Endpoint</th><th>最近检查</th><th className="num">连续失败</th><th>24h 可用率</th><th>熔断状态</th><th className="act">操作</th></tr></thead>
              <tbody>
                {endpoints.map(e => (
                  <tr key={e.id}>
                    <td className="mono">{e.name}</td>
                    <td className="mono">{e.lastHealthCheck}</td>
                    <td className="num">{e.healthFailCount}</td>
                    <td style={{ width: 170 }}><ProgressBar value={(e.availability24h || 99.9) / 100} /></td>
                    <td>{e.circuitOpen ? <StatusTag status="err" /> : <StatusTag status={e.status} />}</td>
                    <td className="act">
                      <button className="link" onClick={() => runHealth(e)}>立即探测</button>
                      {(e.circuitOpen || e.status === 'degraded') && <button className="link" onClick={() => resetCircuit(e)}>重置熔断</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={!!upstreamTarget} title={`配置上游推理端点 · ${upstreamTarget?.name || ''}`} size="lg" onClose={() => setUpstreamTarget(null)}
        footer={<><button className="btn" onClick={() => setUpstreamTarget(null)}>取消</button><button className="btn pri" onClick={saveUpstream}>保存上游配置</button></>}>
        <div className="form-grid">
          <Field label="推理模式" req>
            <div className="radio-row">
              <label><input type="radio" checked={upForm.mode === 'mock'} onChange={() => setUpForm({ ...upForm, mode: 'mock' })} />内置 Mock 模拟（支持流式 SSE）</label>
              <label><input type="radio" checked={upForm.mode === 'openai_compat'} onChange={() => setUpForm({ ...upForm, mode: 'openai_compat' })} />真实 OpenAI-compatible 上游端点</label>
            </div>
          </Field>
          {upForm.mode === 'openai_compat' && (
            <>
              <Field label="Base URL" req hint="如 http://localhost:8000/v1、https://api.deepseek.com/v1、https://dashscope.aliyuncs.com/compatible-mode/v1">
                <input className="inp w-full mono" placeholder="https://api.openai.com/v1" value={upForm.baseUrl} onChange={e => setUpForm({ ...upForm, baseUrl: e.target.value })} />
              </Field>
              <Field label="上游 API Key" hint="仅保存在后端内存/本地快照，接口不回显明文">
                <input className="inp w-full mono" type="password" placeholder="sk-..." value={upForm.apiKey} onChange={e => setUpForm({ ...upForm, apiKey: e.target.value })} />
              </Field>
              <Field label="上游 Model 名" hint="代理转发时自动改写请求体中的 model 字段">
                <input className="inp w-full mono" placeholder="deepseek-chat / qwen-max / Qwen/Qwen3-72B" value={upForm.upstreamModel} onChange={e => setUpForm({ ...upForm, upstreamModel: e.target.value })} />
              </Field>
              <Field label="超时（秒）"><input className="inp w-full" type="number" value={upForm.timeoutSec} onChange={e => setUpForm({ ...upForm, timeoutSec: Number(e.target.value) })} /></Field>
            </>
          )}
        </div>
      </Modal>

      <Modal open={createOpen} title="发布 Endpoint" size="lg" onClose={() => setCreateOpen(false)}
        footer={<><button className="btn" onClick={() => setCreateOpen(false)}>取消</button><button className="btn pri" onClick={createEp}>发布</button></>}>
        <div className="form-grid">
          <Field label="部署实例">
            <select className="sel w-full" value={createForm.deploymentId} onChange={e => setCreateForm({ ...createForm, deploymentId: e.target.value })}>
              <option value="">不绑定（独立外部上游）</option>
              {deploys.map(d => <option key={d.id} value={d.id}>{d.id} · {d.model} · {d.cluster}</option>)}
            </select>
          </Field>
          <Field label="Endpoint 名称" req><input className="inp w-full mono" placeholder="如 qwen3-vl-gx" value={createForm.name} onChange={e => setCreateForm({ ...createForm, name: e.target.value })} /></Field>
          <Field label="上游模式">
            <select className="sel w-full" value={createForm.mode} onChange={e => setCreateForm({ ...createForm, mode: e.target.value })}>
              <option value="mock">Mock 模拟</option>
              <option value="openai_compat">真实 OpenAI-compatible 上游</option>
            </select>
          </Field>
          {createForm.mode === 'openai_compat' && (
            <>
              <Field label="Base URL" req><input className="inp w-full mono" value={createForm.baseUrl} onChange={e => setCreateForm({ ...createForm, baseUrl: e.target.value })} /></Field>
              <Field label="上游 API Key"><input className="inp w-full mono" type="password" value={createForm.apiKey} onChange={e => setCreateForm({ ...createForm, apiKey: e.target.value })} /></Field>
              <Field label="上游模型名"><input className="inp w-full mono" value={createForm.upstreamModel} onChange={e => setCreateForm({ ...createForm, upstreamModel: e.target.value })} /></Field>
            </>
          )}
          <Field label="最大 QPS"><input className="inp w-full" type="number" value={createForm.maxQps} onChange={e => setCreateForm({ ...createForm, maxQps: Number(e.target.value) })} /></Field>
        </div>
      </Modal>

      <Modal open={!!testTarget} title={`在线服务测试 · ${testTarget?.name || ''}`} size="lg" onClose={() => setTestTarget(null)}
        footer={<><button className="btn" onClick={() => setTestTarget(null)}>关闭</button><button className="btn pri" disabled={testing} onClick={runTest}>{testing ? '推理中…' : '发送真实请求'}</button></>}>
        <div className="form-grid">
          <Field label="Endpoint">
            <select className="sel w-full" value={testTarget?.id || ''} onChange={e => setTestTarget(endpoints.find(x => x.id === e.target.value))}>
              {endpoints.map(e => <option key={e.id} value={e.id}>{e.name}（{e.model} · {e.upstream?.mode}）</option>)}
            </select>
          </Field>
          <Field label="Prompt"><textarea className="inp" rows={3} value={testPrompt} onChange={e => setTestPrompt(e.target.value)} /></Field>
          <Field label="流式 SSE"><label className="flex-c gap6"><input type="checkbox" checked={testStream} onChange={e => setTestStream(e.target.checked)} /> 开启 SSE 流式输出</label></Field>
        </div>
        <div className="hr" />
        <div className="code" style={{ minHeight: 120 }}>{testOut || '# 点击「发送真实请求」通过 Go Gateway 发起调用'}</div>
        {testMeta && (
          <div className="kv-grid mt12">
            <div><div className="k">Request ID</div><div className="v mono" style={{ fontSize: 12 }}>{testMeta.requestId || '-'}</div></div>
            <div><div className="k">上游模式</div><div className="v" style={{ fontSize: 13 }}>{testMeta.upstream || '-'}</div></div>
            <div><div className="k">Prompt Tokens</div><div className="v">{fmt(testMeta.usage?.prompt_tokens)}</div></div>
            <div><div className="k">Completion Tokens</div><div className="v">{fmt(testMeta.usage?.completion_tokens)}</div></div>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ==================== S02 模型评测 ==================== */
export function ModelEvalPage({ notify }: PageProps) {
  const [evals, setEvals] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [tab, setTab] = useState<'perf' | 'quality' | 'compare' | 'gate'>('perf');
  const [detail, setDetail] = useState<any>(null);
  const [openCreate, setOpenCreate] = useState(false);
  const [form, setForm] = useState({ modelId: 'm-qw3-72', type: '性能压测', concurrency: 64, inLen: '2K', outLen: '1K' });

  const load = useCallback(async () => {
    try {
      const [ev, md] = await Promise.all([apiFetch('/api/v1/evals'), apiFetch('/api/v1/models')]);
      setEvals(ev.evals || []);
      setModels(md.models || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const submitEval = async () => {
    try {
      await apiFetch('/api/v1/evals', { method: 'POST', body: JSON.stringify(form) });
      notify('评测任务已执行并生成报告', 'ok');
      setOpenCreate(false);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">模型评测</div>
          <div className="ph-d">性能压测、质量评测与上架准入，为商品定价（单位成本）与有效产能发布提供依据</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={() => setOpenCreate(true)}>＋ 新建评测</button></div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="评测报告" value={evals.length} unit="份" />
        <KpiCard label="最优 TTFT" value="0.12" unit="秒" extra="Qwen3-14B" />
        <KpiCard label="最高吞吐" value="15,168" unit="Tokens/s" />
        <KpiCard label="最低单位成本" value="¥0.41" unit="/百万Token" />
      </div>

      <div className="tabs">
        <button className={tab === 'perf' ? 'on' : ''} onClick={() => setTab('perf')}>性能压测</button>
        <button className={tab === 'quality' ? 'on' : ''} onClick={() => setTab('quality')}>质量评测</button>
        <button className={tab === 'compare' ? 'on' : ''} onClick={() => setTab('compare')}>模型对比</button>
        <button className={tab === 'gate' ? 'on' : ''} onClick={() => setTab('gate')}>上架准入</button>
      </div>

      {tab === 'perf' && (
        <Card desc="压测验证有效吞吐与单位成本" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>评测 ID</th><th>模型</th><th>类型</th><th className="num">并发</th><th>输入/输出</th><th className="num">TTFT</th><th className="num">TPS</th><th className="num">总吞吐</th><th className="num">单位成本</th><th>结论</th><th className="act">操作</th></tr></thead>
              <tbody>
                {evals.map(e => (
                  <tr key={e.id}>
                    <td className="mono">{e.id}</td>
                    <td><div className="cell-main">{e.model}</div><div className="cell-sub">{e.ver}</div></td>
                    <td>{e.type}</td><td className="num">{e.concurrency}</td><td className="mono">{e.inLen}/{e.outLen}</td>
                    <td className="num">{e.ttft}s</td><td className="num">{e.tps}</td><td className="num">{fmt(e.throughput)}</td>
                    <td className="num">¥{Number(e.unitCostPer1M).toFixed(2)}</td>
                    <td><StatusTag status={e.result} /></td>
                    <td className="act"><button className="link" onClick={() => setDetail(e)}>报告</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'quality' && (
        <Card title="质量评测得分" desc="C-Eval / HumanEval / GSM8K / LongBench 综合得分">
          <div className="grid2">
            <HBarList items={[
              { k: 'DeepSeek-V3', v: 87.4, label: '87.4' },
              { k: 'Qwen3-72B', v: 84.1, label: '84.1' },
              { k: 'Qwen3-VL-72B', v: 82.7, label: '82.7' },
              { k: 'Qwen3-32B', v: 79.6, label: '79.6' },
              { k: 'Qwen3-14B', v: 73.2, label: '73.2', cls: 'warn' },
            ]} />
            <HBarList items={[
              { k: '逻辑推理', v: 91, label: '91' },
              { k: '代码生成', v: 89, label: '89' },
              { k: '中文理解', v: 88, label: '88' },
              { k: '长文本摘要', v: 85, label: '85' },
              { k: '指令遵循', v: 86, label: '86' },
            ]} />
          </div>
        </Card>
      )}

      {tab === 'compare' && (
        <Card title="吞吐随并发扩展曲线">
          <MultiLineChart
            series={[
              { name: 'DeepSeek-V3', color: '#2f6bff', data: [2470, 2810, 3120, 3380, 3520] },
              { name: 'Qwen3-72B', color: '#12a150', data: [3334, 3890, 4210, 4480, 4620] },
              { name: 'Qwen3-32B', color: '#e8912a', data: [2378, 2890, 3320, 3640, 3890] },
            ]}
            labels={['16 并发', '32 并发', '64 并发', '96 并发', '128 并发']}
          />
        </Card>
      )}

      {tab === 'gate' && (
        <Card title="上架准入门槛" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>准入项</th><th>门槛要求</th><th>DeepSeek-V3</th><th>Qwen3-72B</th><th>Qwen3-VL-72B</th></tr></thead>
              <tbody>
                <tr><td>TTFT</td><td>≤ 0.8s</td><td>0.42s <StatusTag status="pass" /></td><td>0.28s <StatusTag status="pass" /></td><td>0.61s <StatusTag status="pass" /></td></tr>
                <tr><td>错误率</td><td>≤ 0.5%</td><td>0.12% <StatusTag status="pass" /></td><td>0.08% <StatusTag status="pass" /></td><td>0.42% <StatusTag status="pass" /></td></tr>
                <tr><td>质量分</td><td>≥ 70</td><td>87.4 <StatusTag status="pass" /></td><td>84.1 <StatusTag status="pass" /></td><td>82.7 <StatusTag status="pass" /></td></tr>
                <tr><td>压测产能</td><td>已建立基线</td><td>2,470 <StatusTag status="pass" /></td><td>3,334 <StatusTag status="pass" /></td><td>待补压测 <StatusTag status="review" /></td></tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Drawer open={!!detail} title={`评测报告 · ${detail?.id || ''}`} sub={detail?.model} onClose={() => setDetail(null)}>
        {detail && (
          <>
            <div className="kv-grid mb16">
              <div><div className="k">TTFT</div><div className="v">{detail.ttft}s</div></div>
              <div><div className="k">TPS</div><div className="v">{detail.tps}</div></div>
              <div><div className="k">总吞吐</div><div className="v">{fmt(detail.throughput)}</div></div>
              <div><div className="k">单位成本</div><div className="v">¥{Number(detail.unitCostPer1M).toFixed(2)}</div></div>
            </div>
            <Card title="并发-吞吐曲线">
              <LineChart data={[detail.throughput * 0.3, detail.throughput * 0.55, detail.throughput * 0.78, detail.throughput * 0.92, detail.throughput]} labels={['8并发', '16并发', '32并发', '64并发', '128并发']} height={180} />
            </Card>
          </>
        )}
      </Drawer>

      <Modal open={openCreate} title="新建模型评测任务" onClose={() => setOpenCreate(false)}
        footer={<><button className="btn" onClick={() => setOpenCreate(false)}>取消</button><button className="btn pri" onClick={submitEval}>开始评测</button></>}>
        <div className="form-grid">
          <Field label="模型" req>
            <select className="sel w-full" value={form.modelId} onChange={e => setForm({ ...form, modelId: e.target.value })}>
              {models.map(m => <option key={m.id} value={m.id}>{m.name} · {m.ver}</option>)}
            </select>
          </Field>
          <Field label="评测类型"><select className="sel w-full" value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}><option>性能压测</option><option>质量评测</option><option>上架准入</option></select></Field>
          <Field label="并发数"><input className="inp w-full" type="number" value={form.concurrency} onChange={e => setForm({ ...form, concurrency: Number(e.target.value) })} /></Field>
          <Field label="输入长度"><input className="inp w-full" value={form.inLen} onChange={e => setForm({ ...form, inLen: e.target.value })} /></Field>
          <Field label="输出长度"><input className="inp w-full" value={form.outLen} onChange={e => setForm({ ...form, outLen: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}

// Keep unused helper reference tidy
export const _copyRef = copyToClipboard;
