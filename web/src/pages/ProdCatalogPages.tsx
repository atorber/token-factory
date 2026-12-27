import React, { useEffect, useState, useCallback } from 'react';
import { apiFetch, streamPost, fmt, pct, yuan } from '../api';
import { AlertBar, Card, Drawer, Field, HBarList, KpiCard, Modal, ProgressBar, StatusTag } from '../components/ui';
import { DonutChart, LineChart, MultiLineChart, Sparkline } from '../components/Charts';
import type { PageProps } from './ComputeModelPages';

/* ==================== S03 在线 Token 生产 ==================== */
export function ProdRealtimePage({ notify, liveTick }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [status, setStatus] = useState('all');
  const [kw, setKw] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [tryOpen, setTryOpen] = useState(false);
  const [pipeOpen, setPipeOpen] = useState(false);
  const [tryProd, setTryProd] = useState('tf-general');
  const [tryPrompt, setTryPrompt] = useState('请用三点概括企业建设 Token 工厂的核心价值。');
  const [tryStream, setTryStream] = useState(true);
  const [tryOut, setTryOut] = useState('');
  const [tryMeta, setTryMeta] = useState<any>(null);
  const [trying, setTrying] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([
        apiFetch(`/api/v1/production/requests?status=${status}&q=${encodeURIComponent(kw)}`),
        apiFetch('/api/v1/catalog/products'),
      ]);
      setData(r);
      setProducts(p.products || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [status, kw, notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const runTry = async () => {
    setTrying(true);
    setTryOut('');
    setTryMeta(null);
    try {
      await streamPost(
        '/api/v1/production/try',
        { productCode: tryProd, prompt: tryPrompt, stream: tryStream },
        txt => setTryOut(txt),
        meta => setTryMeta(meta)
      );
      notify('请求已完成并写入幂等计量流水与账本', 'ok');
      load();
    } catch (e: any) {
      setTryOut('错误: ' + e.message);
      notify(e.message, 'err');
    } finally {
      setTrying(false);
    }
  };

  const adjustUsage = async (reqId: string) => {
    try {
      await apiFetch(`/api/v1/production/requests/${reqId}/adjust`, {
        method: 'POST',
        body: JSON.stringify({ reason: '运营人工复核冲正' }),
      });
      notify(`请求 ${reqId} 已完成冲正并退回账务`, 'ok');
      setDetail(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const reqs = data?.requests || [];
  const stats = data?.stats || { total: 0, success: 0, timeout: 0, failed: 0, inputTokens: 0, outputTokens: 0, avgTtft: 0 };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">在线 Token 生产</div>
          <div className="ph-d">S03 核心 · 实时接收 OpenAI-compatible 推理请求，全链路记录 Request ID、路由决策与幂等 Usage</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={() => setPipeOpen(true)}>🔍 生产链路</button>
          <button className="btn pri" onClick={() => { setTryOut(''); setTryMeta(null); setTryOpen(true); }}>▶ 在线调用</button>
        </div>
      </div>

      <AlertBar type="info">
        <b>实时计量引擎：</b>点击右上角 <b>「在线调用」</b> 或使用 <span className="mono">curl / OpenAI SDK</span> 调用 <span className="mono">/v1/chat/completions</span>，新请求会通过后端 SSE 实时推入本列表，并自动执行额度/余额扣减。
      </AlertBar>

      <div className="kpi-grid mb16">
        <KpiCard label="在线请求" value={stats.total} unit="条" extra={`成功 ${stats.success} · 超时 ${stats.timeout} · 失败 ${stats.failed}`} />
        <KpiCard label="成功率" value={stats.total ? pct(stats.success / stats.total) : '-'} spark={<Sparkline data={[96, 97, 98, 97, 99, 98]} color="#12a150" />} />
        <KpiCard label="Input / Output" value={`${fmt(stats.inputTokens)} / ${fmt(stats.outputTokens)}`} unit="Tok" />
        <KpiCard label="平均 TTFT" value={stats.avgTtft} unit="秒" spark={<Sparkline data={[0.31, 0.29, 0.27, 0.26, stats.avgTtft]} color="#12a150" />} />
      </div>

      <div className="grid-sb mb16">
        <Card title="实时吞吐趋势" desc="Tokens/s · 实时窗口">
          <LineChart data={[6200, 6500, 6800, 7100, 7300, 7600, 7400, 7900, 8100, 8204 + reqs.length * 12]} labels={['-40m', '-30m', '-20m', '-10m', '现在']} height={190} />
        </Card>
        <Card title="请求状态分布">
          <div className="flex-c gap12">
            <DonutChart data={[{ v: stats.success, c: '#12a150' }, { v: stats.timeout, c: '#e8912a' }, { v: stats.failed, c: '#e04a4a' }]} center={stats.total} sub="请求" />
            <div className="f1">
              <div className="list-row" style={{ padding: '7px 0' }}><StatusTag status="success" /><div className="f1" /><b>{stats.success}</b></div>
              <div className="list-row" style={{ padding: '7px 0' }}><StatusTag status="timeout" /><div className="f1" /><b>{stats.timeout}</b></div>
              <div className="list-row" style={{ padding: '7px 0' }}><StatusTag status="failed" /><div className="f1" /><b>{stats.failed}</b></div>
            </div>
          </div>
        </Card>
      </div>

      <Card desc="由 Go Gateway 真实记录并经 SSE 实时同步" noPad>
        <div className="toolbar">
          <div className="seg">
            {[['all', '全部'], ['success', '成功'], ['timeout', '超时'], ['failed', '失败']].map(([k, lb]) => (
              <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{lb}</button>
            ))}
          </div>
          <input className="inp w" placeholder="搜索请求 ID / 租户 / 模型" value={kw} onChange={e => setKw(e.target.value)} />
          <div className="sp" /><span className="sub">共 {reqs.length} 条</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>请求 ID</th><th>时间</th><th>租户 / 项目</th><th>商品</th><th>模型</th><th>Endpoint</th><th className="num">Input</th><th className="num">Output</th><th className="num">TTFT</th><th className="num">耗时</th><th className="num">费用</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {reqs.map((r: any) => (
                <tr key={r.id}>
                  <td className="mono">{r.id}</td><td className="mono sub">{r.time}</td>
                  <td><div className="cell-main">{r.tenant}</div><div className="cell-sub">{r.project}</div></td>
                  <td><span className="tag ghost">{r.product}</span></td>
                  <td>{r.model}</td><td className="mono sub">{r.ep}</td>
                  <td className="num">{fmt(r.in)}</td><td className="num">{fmt(r.out)}</td>
                  <td className="num">{r.ttft ? `${r.ttft}s` : '-'}</td>
                  <td className="num">{r.latency}s</td>
                  <td className="num">{yuan(r.billedAmount)}</td>
                  <td><StatusTag status={r.status} /></td>
                  <td className="act"><button className="link" onClick={() => setDetail(r)}>链路</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title={`请求全链路 · ${detail?.id || ''}`} sub={detail?.tenant} onClose={() => setDetail(null)}
        footer={<><button className="btn" onClick={() => setDetail(null)}>关闭</button><button className="btn danger" onClick={() => detail && adjustUsage(detail.id)}>执行用量冲正</button></>}>
        {detail && (
          <>
            <div className="kv-grid mb16">
              <div><div className="k">Input</div><div className="v">{fmt(detail.in)}</div></div>
              <div><div className="k">Output</div><div className="v">{fmt(detail.out)}</div></div>
              <div><div className="k">Cached</div><div className="v">{fmt(detail.cached)}</div></div>
              <div><div className="k">计费金额</div><div className="v">{yuan(detail.billedAmount)}</div></div>
            </div>
            <Card title="三级路由与计量链路" className="mb16">
              <div className="tl">
                <div className="tl-i ok"><div className="tt">API Gateway 接入</div><div className="td">Request ID {detail.id} · IP {detail.clientIp}</div></div>
                <div className="tl-i ok"><div className="tt">商品级 & 实例级路由</div><div className="td">商品「{detail.product}」→ {detail.ep}（{detail.routeReason}）</div></div>
                <div className={`tl-i ${detail.status === 'success' ? 'ok' : 'err'}`}><div className="tt">推理执行 ({detail.upstreamMode})</div><div className="td">TTFT {detail.ttft}s · 总耗时 {detail.latency}s {detail.errorMessage}</div></div>
                <div className="tl-i ok"><div className="tt">幂等计量与账务入账</div><div className="td">幂等键 {detail.id} · 价格版本 {detail.priceVersionId}</div></div>
              </div>
            </Card>
          </>
        )}
      </Drawer>

      <Modal open={tryOpen} title="在线调用 · 真实 Go Gateway 推理" size="lg" onClose={() => setTryOpen(false)}
        footer={<><button className="btn" onClick={() => setTryOpen(false)}>关闭</button><button className="btn pri" disabled={trying} onClick={runTry}>{trying ? '生成中…' : '发送请求'}</button></>}>
        <div className="form-grid">
          <Field label="Token 商品" req>
            <select className="sel w-full" value={tryProd} onChange={e => setTryProd(e.target.value)}>
              {products.filter(p => p.status === 'on').map(p => <option key={p.id} value={p.code}>{p.name} ({p.code})</option>)}
            </select>
          </Field>
          <Field label="请求内容" req><textarea className="inp" rows={3} value={tryPrompt} onChange={e => setTryPrompt(e.target.value)} /></Field>
          <Field label="流式模式"><label className="flex-c gap6"><input type="checkbox" checked={tryStream} onChange={e => setTryStream(e.target.checked)} /> SSE 流式响应</label></Field>
        </div>
        <div className="hr" />
        <div className="code" style={{ minHeight: 120 }}>{tryOut || '# 点击发送后将走完真实鉴权 → 路由 → 推理 → 计量 → 扣费链路'}</div>
        {tryMeta && (
          <div className="kv-grid mt12">
            <div><div className="k">Request ID</div><div className="v mono" style={{ fontSize: 12 }}>{tryMeta.requestId}</div></div>
            <div><div className="k">命中 Endpoint</div><div className="v mono" style={{ fontSize: 12 }}>{tryMeta.endpoint}</div></div>
            <div><div className="k">Prompt Tokens</div><div className="v">{fmt(tryMeta.usage?.prompt_tokens)}</div></div>
            <div><div className="k">Completion Tokens</div><div className="v">{fmt(tryMeta.usage?.completion_tokens)}</div></div>
          </div>
        )}
      </Modal>

      <Modal open={pipeOpen} title="在线 Token 生产流水线" size="lg" onClose={() => setPipeOpen(false)} footer={<button className="btn pri" onClick={() => setPipeOpen(false)}>知道了</button>}>
        <div className="code">{`用户请求 (/v1/chat/completions)
   ↓ API Gateway        SHA-256 Key 鉴权 · IP 白名单 · RPM/TPM 滑动窗口限流
   ↓ 商品级路由         已购商品 → 允许模型集合（绝不越权替换模型）
   ↓ 实例级路由         延迟/成本/吞吐/专属池策略 + 熔断状态过滤
   ↓ 上游推理           内置 Mock 模拟 或 真实 OpenAI-compatible SSE 代理
   ↓ 幂等计量与计费     Request ID 幂等键 · 三口径分离 · 先到期套餐优先扣减 · 不可变账本`}</div>
      </Modal>
    </>
  );
}

/* ==================== S03 批量 Token 生产 ==================== */
export function ProdBatchPage({ notify, liveTick }: PageProps) {
  const [batches, setBatches] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [status, setStatus] = useState('all');
  const [detail, setDetail] = useState<any>(null);
  const [openCreate, setOpenCreate] = useState(false);
  const [form, setForm] = useState({ name: '12月舆情批量分析', productId: 'sku-batch', model: 'Qwen3-14B', priority: '中', concurrency: 32, totalItems: 40, jsonlContent: '{"custom_id":"req-1","text":"评估新能源汽车四季度销量增长趋势"}\n{"custom_id":"req-2","text":"汇总企业金融风控合规要点"}' });

  const load = useCallback(async () => {
    try {
      const [b, p] = await Promise.all([apiFetch(`/api/v1/production/batches?status=${status}`), apiFetch('/api/v1/catalog/products')]);
      setBatches(b.batches || []);
      setProducts(p.products || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [status, notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const submitBatch = async () => {
    try {
      await apiFetch('/api/v1/production/batches', { method: 'POST', body: JSON.stringify({ ...form, resumable: true, retryCount: 2 }) });
      notify('批量任务已提交，后台 Worker 正在异步执行', 'ok');
      setOpenCreate(false);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const cancelBatch = async (id: string) => {
    try { await apiFetch(`/api/v1/production/batches/${id}/cancel`, { method: 'POST' }); notify('任务已取消', 'warn'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };
  const retryBatch = async (id: string) => {
    try { await apiFetch(`/api/v1/production/batches/${id}/retry`, { method: 'POST' }); notify('已加入重试队列', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const total = batches.reduce((a, b) => a + b.total, 0);
  const done = batches.reduce((a, b) => a + b.done, 0);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">批量 Token 生产</div>
          <div className="ph-d">异步 JSONL 批处理引擎 · 支持任务拆分、队列优先级、断点续跑、失败重试与结果文件下载</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={() => setOpenCreate(true)}>＋ 新建批量任务</button></div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="批量任务" value={batches.length} unit="个" />
        <KpiCard label="总记录数" value={fmt(total)} />
        <KpiCard label="已完成" value={fmt(done)} extra={`完成率 ${total ? pct(done / total) : '-'}`} />
        <KpiCard label="单位成本" value="¥0.41" unit="/百万Token" extra={<span className="up">比在线低 71%</span>} />
      </div>

      <Card desc="后台 Worker 定时推进队列中的批量任务并生成结果 JSONL" noPad>
        <div className="toolbar">
          <div className="seg">
            {[['all', '全部'], ['running', '运行中'], ['queued', '排队中'], ['done', '已完成'], ['failed', '失败']].map(([k, lb]) => (
              <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{lb}</button>
            ))}
          </div>
          <div className="sp" /><span className="sub">共 {batches.length} 个任务</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>任务 ID</th><th>任务名称</th><th>租户</th><th>商品 / 模型</th><th style={{ width: 170 }}>进度</th><th className="num">总量</th><th className="num">失败</th><th>优先级</th><th className="num">成本</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {batches.map(b => (
                <tr key={b.id}>
                  <td className="mono">{b.id}</td>
                  <td><div className="cell-main">{b.name}</div><div className="cell-sub">{b.created}</div></td>
                  <td>{b.tenant}</td>
                  <td><div>{b.product}</div><div className="cell-sub">{b.model}</div></td>
                  <td><ProgressBar value={b.total ? b.done / b.total : 0} cls={b.status === 'failed' ? 'err' : b.status === 'done' ? 'ok' : ''} /></td>
                  <td className="num">{fmt(b.total)}</td>
                  <td className="num">{fmt(b.failed)}</td>
                  <td><span className={`tag ${b.priority === '高' ? 'err' : b.priority === '中' ? 'warn' : 'ghost'}`}>{b.priority}</span></td>
                  <td className="num">{yuan(b.actualCost)}</td>
                  <td><StatusTag status={b.status} /></td>
                  <td className="act">
                    <button className="link" onClick={() => setDetail(b)}>详情</button>
                    {b.status === 'running' && <button className="link danger" onClick={() => cancelBatch(b.id)}>取消</button>}
                    {b.status === 'failed' && <button className="link" onClick={() => retryBatch(b.id)}>重试</button>}
                    {b.status === 'done' && (
                      <a className="link" style={{ marginLeft: 10 }} href={`/api/v1/production/batches/${b.id}/download?token=${encodeURIComponent(localStorage.getItem('tf_jwt_token') || '')}`}>下载结果</a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title={detail?.name || ''} sub={detail?.id} onClose={() => setDetail(null)}>
        {detail && (
          <Card title="任务详情">
            <div className="dl">
              <dt>商品 / 模型</dt><dd>{detail.product} · {detail.model}</dd>
              <dt>输入文件</dt><dd className="mono">{detail.inputFile}</dd>
              <dt>输出文件</dt><dd className="mono">{detail.outputFile || '生成中'}</dd>
              <dt>并发 / 重试</dt><dd>{detail.concurrency} 并发 · 自动重试 {detail.retryCount} 次</dd>
              <dt>预估 / 实际成本</dt><dd>{yuan(detail.estimatedCost)} / {yuan(detail.actualCost)}</dd>
              <dt>预计完成</dt><dd>{detail.eta}</dd>
            </div>
          </Card>
        )}
      </Drawer>

      <Modal open={openCreate} title="新建批量推理任务" size="lg" onClose={() => setOpenCreate(false)}
        footer={<><button className="btn" onClick={() => setOpenCreate(false)}>取消</button><button className="btn pri" onClick={submitBatch}>提交任务</button></>}>
        <div className="form-grid">
          <Field label="任务名称" req><input className="inp w-full" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Token 商品" req>
            <select className="sel w-full" value={form.productId} onChange={e => setForm({ ...form, productId: e.target.value })}>
              {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="记录条数"><input className="inp w-full" type="number" min={1} value={form.totalItems} onChange={e => setForm({ ...form, totalItems: Number(e.target.value) })} /></Field>
          <Field label="优先级"><select className="sel w-full" value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })}><option>高</option><option>中</option><option>低</option></select></Field>
          <Field label="JSONL 样例内容" hint="每行一条 JSON，任务完成后可下载对应输出 JSONL">
            <textarea className="inp mono" rows={4} value={form.jsonlContent} onChange={e => setForm({ ...form, jsonlContent: e.target.value })} />
          </Field>
        </div>
      </Modal>
    </>
  );
}

/* ==================== S03 智能调度 ==================== */
export function ProdRoutePage({ notify }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [products, setProducts] = useState<any[]>([]);
  const [tab, setTab] = useState<'rule' | 'strategy' | 'decision' | 'circuit'>('rule');
  const [editRule, setEditRule] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([apiFetch('/api/v1/production/routes'), apiFetch('/api/v1/catalog/products')]);
      setData(r);
      setProducts(p.products || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const toggleRule = async (id: string) => {
    try { await apiFetch(`/api/v1/production/routes/${id}/toggle`, { method: 'POST' }); notify('路由规则状态已更新', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const saveRule = async () => {
    try {
      const url = editRule.id ? `/api/v1/production/routes/${editRule.id}` : '/api/v1/production/routes';
      await apiFetch(url, { method: editRule.id ? 'PUT' : 'POST', body: JSON.stringify(editRule) });
      notify('路由规则已保存并实时生效于网关', 'ok');
      setEditRule(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const resetCircuit = async (id: string) => {
    try { await apiFetch(`/api/v1/endpoints/${id}/reset-circuit`, { method: 'POST' }); notify('熔断已重置', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  if (!data) return <div className="empty">加载调度策略…</div>;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">智能调度</div>
          <div className="ph-d">三级调度机制：商品级路由（硬授权边界）→ 实例级路由（延迟/成本/吞吐/亲和）→ 算力级调度</div>
        </div>
        <div className="ph-a">
          <button className="btn pri" onClick={() => setEditRule({ name: '', productId: 'sku-general', scope: '通用 Token', strategy: '延迟优先', allowed: 'Qwen3-72B / Qwen3-32B', fallback: '同商品内切换', priority: 20, state: 'on' })}>＋ 新建路由规则</button>
        </div>
      </div>

      <AlertBar type="warn"><b>硬约束：</b>调度引擎只能在用户已购商品授权的模型与 Endpoint 集合内路由，绝不允许为了降低成本而静默切换未授权模型。</AlertBar>

      <div className="tabs">
        <button className={tab === 'rule' ? 'on' : ''} onClick={() => setTab('rule')}>路由规则</button>
        <button className={tab === 'strategy' ? 'on' : ''} onClick={() => setTab('strategy')}>调度策略</button>
        <button className={tab === 'decision' ? 'on' : ''} onClick={() => setTab('decision')}>实时决策日志</button>
        <button className={tab === 'circuit' ? 'on' : ''} onClick={() => setTab('circuit')}>熔断与恢复</button>
      </div>

      {tab === 'rule' && (
        <Card noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>规则</th><th>适用商品</th><th>调度策略</th><th>允许模型</th><th>故障转移</th><th className="num">命中率</th><th>状态</th><th className="act">操作</th></tr></thead>
              <tbody>
                {(data.routes || []).map((r: any) => (
                  <tr key={r.id}>
                    <td><div className="cell-main">{r.name}</div><div className="cell-sub mono">{r.id}</div></td>
                    <td>{r.scope}</td>
                    <td><span className="tag brand">{r.strategy}</span></td>
                    <td>{r.allowed}</td><td className="sub">{r.fallback}</td>
                    <td className="num">{r.hit}</td>
                    <td><StatusTag status={r.state === 'on' ? 'success' : 'off'} /></td>
                    <td className="act">
                      <button className="link" onClick={() => setEditRule({ ...r })}>编辑</button>
                      <button className="link" onClick={() => toggleRule(r.id)}>{r.state === 'on' ? '停用' : '启用'}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'strategy' && (
        <div className="grid2">
          {[
            ['成本优先', '在商品授权范围内选择单位 Token 成本最低的健康 Endpoint', '#12a150'],
            ['延迟优先', '优先路由至 TTFT 最低、负载最轻的健康实例', '#2f6bff'],
            ['吞吐优先', '优先分配单机 TPS 吞吐上限最高的实例', '#7a5af8'],
            ['指定资源池', '严格亲和专属资源池，禁止跨池降级', '#e8912a'],
          ].map(([t, d, c]) => (
            <Card key={t} title={t}><div className="sub" style={{ borderLeft: `3px solid ${c}`, paddingLeft: 10 }}>{d}</div></Card>
          ))}
        </div>
      )}

      {tab === 'decision' && (
        <Card title="实时路由决策日志" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>时间</th><th>请求 ID</th><th>商品</th><th>命中模型</th><th>Endpoint</th><th>策略与决策依据</th><th>状态</th></tr></thead>
              <tbody>
                {(data.decisions || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="mono sub">{r.time}</td><td className="mono">{r.id}</td>
                    <td>{r.product}</td><td>{r.model}</td><td className="mono">{r.ep}</td>
                    <td className="sub">{r.routeReason}</td><td><StatusTag status={r.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'circuit' && (
        <Card title="Endpoint 熔断与恢复" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>Endpoint</th><th>熔断条件</th><th>状态</th><th className="num">连续失败</th><th className="num">24h 熔断次数</th><th className="act">操作</th></tr></thead>
              <tbody>
                {(data.endpoints || []).map((e: any) => (
                  <tr key={e.id}>
                    <td className="mono">{e.name}</td><td className="sub">连续 3 次失败自动熔断</td>
                    <td><StatusTag status={e.circuitOpen ? 'err' : e.status} /></td>
                    <td className="num">{e.healthFailCount}</td><td className="num">{e.circuitTrips24h}</td>
                    <td className="act">{(e.circuitOpen || e.status === 'degraded') ? <button className="link" onClick={() => resetCircuit(e.id)}>重置熔断</button> : <span className="sub">-</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={!!editRule} title={editRule?.id ? '编辑路由规则' : '新建路由规则'} onClose={() => setEditRule(null)}
        footer={<><button className="btn" onClick={() => setEditRule(null)}>取消</button><button className="btn pri" onClick={saveRule}>保存规则</button></>}>
        {editRule && (
          <div className="form-grid">
            <Field label="规则名称" req><input className="inp w-full" value={editRule.name} onChange={e => setEditRule({ ...editRule, name: e.target.value })} /></Field>
            <Field label="适用商品" req>
              <select className="sel w-full" value={editRule.productId} onChange={e => {
                const p = products.find(x => x.id === e.target.value);
                setEditRule({ ...editRule, productId: e.target.value, scope: p?.name || editRule.scope });
              }}>
                {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="调度策略" req>
              <select className="sel w-full" value={editRule.strategy} onChange={e => setEditRule({ ...editRule, strategy: e.target.value })}>
                <option>延迟优先</option><option>成本优先</option><option>吞吐优先</option><option>指定资源池</option>
              </select>
            </Field>
            <Field label="允许模型"><input className="inp w-full" value={editRule.allowed} onChange={e => setEditRule({ ...editRule, allowed: e.target.value })} /></Field>
            <Field label="故障转移"><input className="inp w-full" value={editRule.fallback} onChange={e => setEditRule({ ...editRule, fallback: e.target.value })} /></Field>
            <Field label="优先级"><input className="inp w-full" type="number" value={editRule.priority || 10} onChange={e => setEditRule({ ...editRule, priority: Number(e.target.value) })} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ==================== S03 产能管理 ==================== */
export function ProdCapacityPage({ notify, liveTick }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [tenants, setTenants] = useState<any[]>([]);
  const [reserveEp, setReserveEp] = useState<any>(null);
  const [resvForm, setResvForm] = useState({ tenantId: 't-gx', reserved: 200, validUntil: '2027-06-01', autoRelease: true });

  const load = useCallback(async () => {
    try {
      const [c, t] = await Promise.all([apiFetch('/api/v1/production/capacity'), apiFetch('/api/v1/ops/tenants')]);
      setData(c);
      setTenants(t.tenants || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const submitReserve = async () => {
    if (!reserveEp) return;
    try {
      await apiFetch('/api/v1/production/capacity/reserve', { method: 'POST', body: JSON.stringify({ ...resvForm, endpointId: reserveEp.ep }) });
      notify('专属产能预留已生效', 'ok');
      setReserveEp(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const runStress = async (ep: string) => {
    try {
      await apiFetch('/api/v1/production/capacity/stress-test', { method: 'POST', body: JSON.stringify({ endpointId: ep, concurrency: 64, updateBase: true }) });
      notify('压测完成，产能基线已刷新', 'ok');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const cap: any[] = data?.capacity || [];
  const tot = cap.reduce((a, c) => a + c.total, 0);
  const used = cap.reduce((a, c) => a + c.used, 0);
  const resv = cap.reduce((a, c) => a + c.reserved, 0);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">产能管理</div>
          <div className="ph-d">产能代表平台有效推理服务供给能力，与客户额度严格分离；可售产能 = 总产能 − 已占用 − 已预留</div>
        </div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="总产能" value={fmt(tot)} unit="Tokens/s" />
        <KpiCard label="已占用" value={fmt(used)} unit="Tokens/s" extra={tot ? `占用率 ${pct(used / tot)}` : ''} />
        <KpiCard label="专属预留" value={fmt(resv)} unit="Tokens/s" />
        <KpiCard label="剩余可售" value={fmt(Math.max(0, tot - used - resv))} unit="Tokens/s" />
      </div>

      <div className="grid2 mb16">
        <Card title="实时产能分布" desc="按 Endpoint">
          <HBarList items={cap.map(c => ({ k: `${c.model} (${c.ep})`, v: c.used, label: `${fmt(c.used)} / ${fmt(c.total)}`, cls: c.util > 0.9 ? 'err' : c.util > 0.75 ? 'warn' : 'ok' }))} />
        </Card>
        <Card title="产能供给与产出趋势">
          <MultiLineChart
            series={[
              { name: '总产能', color: '#b4bac4', data: [36000, 36000, 38000, 40000, 42000, 44000] },
              { name: '实际产出', color: '#2f6bff', data: [21000, 19500, 24000, 27500, 29000, 30400] },
            ]}
            labels={['00:00', '04:00', '08:00', '12:00', '16:00', '现在']}
            height={190}
          />
        </Card>
      </div>

      <Card desc="支持专属客户产能预留与基线压测" noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Endpoint</th><th>模型</th><th>资源池</th><th className="num">总产能</th><th className="num">已占用</th><th className="num">已预留</th><th className="num">可售</th><th style={{ width: 140 }}>利用率</th><th>模式</th><th className="act">操作</th></tr></thead>
            <tbody>
              {cap.map(c => (
                <tr key={c.ep}>
                  <td className="mono">{c.ep}</td><td>{c.model}</td><td>{c.pool}</td>
                  <td className="num">{fmt(c.total)}</td><td className="num">{fmt(c.used)}</td><td className="num">{fmt(c.reserved)}</td>
                  <td className="num"><b style={{ color: c.avail < 500 ? 'var(--err)' : 'var(--ok)' }}>{fmt(c.avail)}</b></td>
                  <td><ProgressBar value={c.util} /></td>
                  <td><span className="tag ghost">{c.online}</span></td>
                  <td className="act">
                    <button className="link" onClick={() => setReserveEp(c)}>预留</button>
                    <button className="link" onClick={() => runStress(c.ep)}>压测</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal open={!!reserveEp} title={`产能预留 · ${reserveEp?.ep || ''}`} size="sm" onClose={() => setReserveEp(null)}
        footer={<><button className="btn" onClick={() => setReserveEp(null)}>取消</button><button className="btn pri" onClick={submitReserve}>确认预留</button></>}>
        <div className="form-grid">
          <Field label="当前可售"><div className="stat-big">{fmt(reserveEp?.avail)} <span className="sub">Tokens/s</span></div></Field>
          <Field label="预留客户" req>
            <select className="sel w-full" value={resvForm.tenantId} onChange={e => setResvForm({ ...resvForm, tenantId: e.target.value })}>
              {tenants.filter(t => t.status === 'active').map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="预留量" req><input className="inp w-full" type="number" value={resvForm.reserved} onChange={e => setResvForm({ ...resvForm, reserved: Number(e.target.value) })} /></Field>
          <Field label="到期日期"><input className="inp w-full" value={resvForm.validUntil} onChange={e => setResvForm({ ...resvForm, validUntil: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ==================== S04 Token 商品管理 ==================== */
export function GoodsListPage({ go, notify }: PageProps) {
  const [products, setProducts] = useState<any[]>([]);
  const [endpoints, setEndpoints] = useState<any[]>([]);
  const [kw, setKw] = useState('');
  const [cat, setCat] = useState('all');
  const [editProd, setEditProd] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const [p, e] = await Promise.all([apiFetch('/api/v1/catalog/products'), apiFetch('/api/v1/endpoints')]);
      setProducts(p.products || []);
      setEndpoints(e.endpoints || []);
    } catch (err: any) { notify(err.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const saveProduct = async () => {
    try {
      const url = editProd.id ? `/api/v1/catalog/products/${editProd.id}` : '/api/v1/catalog/products';
      await apiFetch(url, { method: editProd.id ? 'PUT' : 'POST', body: JSON.stringify(editProd) });
      notify('Token 商品已保存并更新版本', 'ok');
      setEditProd(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const toggleStatus = async (p: any) => {
    const next = p.status === 'on' ? 'off' : 'on';
    try {
      await apiFetch(`/api/v1/catalog/products/${p.id}/status`, { method: 'POST', body: JSON.stringify({ status: next }) });
      notify(`商品「${p.name}」已${next === 'on' ? '上架' : '下架'}`, next === 'on' ? 'ok' : 'warn');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const list = products.filter(p => (cat === 'all' || p.cat === cat) && (!kw || p.name.includes(kw) || p.code.includes(kw)));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">Token 商品管理</div>
          <div className="ph-d">S04 商品化基础 · Token 商品 = 模型能力 + 服务规格 + 交付方式 + 计费规则 + 服务保障</div>
        </div>
        <div className="ph-a">
          <button className="btn pri" onClick={() => setEditProd({ name: '', code: 'tf-custom', cat: '通用', type: '在线推理', model: 'Qwen3-72B', ver: 'v3.0', eps: ['ep-qw3-72-hz'], ctx: '128K', maxOut: '8K', sla: '99.9%', pool: '生产资源池', inPrice: 1.5, outPrice: 4.5, cachedPrice: 0.35, cap: 2000, specs: ['通用', '流式'], desc: '', status: 'on' })}>＋ 创建商品</button>
        </div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="在售商品" value={products.filter(p => p.status === 'on').length} unit="个" />
        <KpiCard label="累计销售额" value={yuan(products.reduce((a, p) => a + (p.salesAmount || 0), 0))} />
        <KpiCard label="平均毛利率" value="46.8" unit="%" />
      </div>

      <Card noPad>
        <div className="toolbar">
          <input className="inp w" placeholder="搜索商品名称 / 编码" value={kw} onChange={e => setKw(e.target.value)} />
          <div className="seg">
            {['all', '通用', '高性能', '高质量', '批量', 'Embedding', '专属'].map(c => (
              <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c === 'all' ? '全部' : c}</button>
            ))}
          </div>
          <div className="sp" /><span className="sub">共 {list.length} 个商品</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>商品</th><th>分类 / 类型</th><th>绑定模型</th><th>Endpoint</th><th>SLA</th><th className="num">输入价</th><th className="num">输出价</th><th className="num">销售额</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {list.map(p => (
                <tr key={p.id}>
                  <td><div className="cell-main">{p.name}</div><div className="cell-sub mono">{p.code} · {p.productVersion}</div></td>
                  <td><span className="tag brand">{p.cat}</span> <span className="sub">{p.type}</span></td>
                  <td>{p.model}</td>
                  <td className="mono sub">{(p.eps || []).join(', ')}</td>
                  <td>{p.sla}</td>
                  <td className="num">¥{Number(p.inPrice).toFixed(2)}</td>
                  <td className="num">¥{Number(p.outPrice).toFixed(2)}</td>
                  <td className="num">{yuan(p.salesAmount)}</td>
                  <td><StatusTag status={p.status} /></td>
                  <td className="act">
                    <button className="link" onClick={() => setDetail(p)}>详情</button>
                    <button className="link" onClick={() => setEditProd({ ...p })}>编辑</button>
                    <button className="link" onClick={() => go('goods-price')}>定价</button>
                    <button className={`link ${p.status === 'on' ? 'danger' : ''}`} onClick={() => toggleStatus(p)}>{p.status === 'on' ? '下架' : '上架'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title={detail?.name || ''} sub={detail?.code} onClose={() => setDetail(null)}>
        {detail && (
          <Card title="商品规格与绑定">
            <div className="dl">
              <dt>商品编码</dt><dd className="mono">{detail.code}</dd>
              <dt>绑定模型</dt><dd>{detail.model} ({detail.ver})</dd>
              <dt>绑定 Endpoint</dt><dd className="mono">{(detail.eps || []).join(', ')}</dd>
              <dt>输入/输出/缓存</dt><dd>¥{detail.inPrice} / ¥{detail.outPrice} / ¥{detail.cachedPrice} 每百万 Token</dd>
              <dt>价格版本</dt><dd className="mono">{detail.priceVersion}</dd>
              <dt>说明</dt><dd>{detail.desc}</dd>
            </div>
          </Card>
        )}
      </Drawer>

      <Modal open={!!editProd} title={editProd?.id ? '编辑 Token 商品' : '创建 Token 商品'} size="lg" onClose={() => setEditProd(null)}
        footer={<><button className="btn" onClick={() => setEditProd(null)}>取消</button><button className="btn pri" onClick={saveProduct}>保存商品</button></>}>
        {editProd && (
          <div className="form-grid">
            <Field label="商品名称" req><input className="inp w-full" value={editProd.name} onChange={e => setEditProd({ ...editProd, name: e.target.value })} /></Field>
            <Field label="商品编码" req hint="对外 API model 参数"><input className="inp w-full mono" value={editProd.code} onChange={e => setEditProd({ ...editProd, code: e.target.value })} /></Field>
            <Field label="分类"><select className="sel w-full" value={editProd.cat} onChange={e => setEditProd({ ...editProd, cat: e.target.value })}>{['通用', '高性能', '高质量', '批量', 'Embedding', '专属'].map(c => <option key={c}>{c}</option>)}</select></Field>
            <Field label="绑定 Endpoint">
              <div className="chk-row">
                {endpoints.map(ep => {
                  const checked = (editProd.eps || []).includes(ep.id);
                  return (
                    <label key={ep.id}>
                      <input type="checkbox" checked={checked} onChange={() => {
                        const eps = checked ? editProd.eps.filter((x: string) => x !== ep.id) : [...(editProd.eps || []), ep.id];
                        setEditProd({ ...editProd, eps });
                      }} /> {ep.name}
                    </label>
                  );
                })}
              </div>
            </Field>
            <Field label="Input 单价"><input className="inp w-full" type="number" step="0.01" value={editProd.inPrice} onChange={e => setEditProd({ ...editProd, inPrice: Number(e.target.value) })} /></Field>
            <Field label="Output 单价"><input className="inp w-full" type="number" step="0.01" value={editProd.outPrice} onChange={e => setEditProd({ ...editProd, outPrice: Number(e.target.value) })} /></Field>
            <Field label="商品说明"><textarea className="inp" rows={2} value={editProd.desc} onChange={e => setEditProd({ ...editProd, desc: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ==================== S04 定价管理 ==================== */
export function GoodsPricePage({ notify }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'current' | 'tier' | 'contract' | 'history' | 'margin'>('current');
  const [adjTarget, setAdjTarget] = useState<any>(null);
  const [adjForm, setAdjForm] = useState({ inPrice: 1.2, outPrice: 3.6, cachedPrice: 0.3, reason: '季度调价', immediateApply: true });

  const load = useCallback(async () => {
    try { setData(await apiFetch('/api/v1/catalog/pricing')); } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const submitAdj = async () => {
    if (!adjTarget) return;
    try {
      await apiFetch('/api/v1/catalog/pricing/adjust', { method: 'POST', body: JSON.stringify({ ...adjForm, productId: adjTarget.id }) });
      notify('新价格版本已生成', 'ok');
      setAdjTarget(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const approveVer = async (id: string) => {
    try { await apiFetch(`/api/v1/catalog/pricing/versions/${id}/approve`, { method: 'POST' }); notify('价格版本已审批并立即生效', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  if (!data) return <div className="empty">加载定价数据…</div>;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">定价管理</div>
          <div className="ph-d">价格版本化管理：支持标准价、阶梯价、客户合同价与成本毛利测算，历史账单可完整回溯价格快照</div>
        </div>
      </div>

      <div className="tabs">
        <button className={tab === 'current' ? 'on' : ''} onClick={() => setTab('current')}>当前价格</button>
        <button className={tab === 'tier' ? 'on' : ''} onClick={() => setTab('tier')}>阶梯价格</button>
        <button className={tab === 'contract' ? 'on' : ''} onClick={() => setTab('contract')}>客户合同价</button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>价格版本历史</button>
        <button className={tab === 'margin' ? 'on' : ''} onClick={() => setTab('margin')}>毛利分析</button>
      </div>

      {tab === 'current' && (
        <Card desc="元 / 百万 Token" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>商品</th><th className="num">Input</th><th className="num">Output</th><th className="num">Cached</th><th>当前版本</th><th className="act">操作</th></tr></thead>
              <tbody>
                {(data.products || []).map((p: any) => (
                  <tr key={p.id}>
                    <td><div className="cell-main">{p.name}</div><div className="cell-sub mono">{p.code}</div></td>
                    <td className="num">¥{Number(p.inPrice).toFixed(2)}</td>
                    <td className="num">¥{Number(p.outPrice).toFixed(2)}</td>
                    <td className="num">¥{Number(p.cachedPrice).toFixed(2)}</td>
                    <td className="mono">{p.priceVersion}</td>
                    <td className="act">
                      <button className="link" onClick={() => { setAdjTarget(p); setAdjForm({ inPrice: p.inPrice, outPrice: p.outPrice, cachedPrice: p.cachedPrice, reason: '季度调价', immediateApply: true }); }}>调价</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'tier' && (
        <Card noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>商品</th><th>档位</th><th>月用量区间</th><th className="num">Input</th><th className="num">Output</th><th>折扣</th></tr></thead>
              <tbody>
                {(data.tierPrices || []).map((t: any) => (
                  <tr key={t.id}><td className="cell-main">{t.productName}</td><td><span className="tag brand">{t.tier}</span></td><td>{t.rangeLabel}</td><td className="num">¥{t.inPrice}</td><td className="num">¥{t.outPrice}</td><td>{t.discount}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'contract' && (
        <Card noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>客户</th><th>商品</th><th className="num">合同 Input</th><th className="num">标准价</th><th>折扣</th><th>合同号</th><th>有效期</th></tr></thead>
              <tbody>
                {(data.contracts || []).map((c: any) => (
                  <tr key={c.id}><td className="cell-main">{c.tenantName}</td><td>{c.productName}</td><td className="num">¥{c.contractIn}</td><td className="num sub">¥{c.standardIn}</td><td><span className="tag ok">{c.discount}</span></td><td className="mono">{c.contractNo}</td><td>{c.validRange}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'history' && (
        <Card noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>版本</th><th>商品</th><th className="num">Input</th><th className="num">Output</th><th>生效时间</th><th>变更人</th><th>状态</th><th>原因</th><th className="act">操作</th></tr></thead>
              <tbody>
                {(data.priceVersions || []).map((v: any) => (
                  <tr key={v.id}>
                    <td className="mono">{v.version}</td><td>{v.productName}</td>
                    <td className="num">¥{Number(v.inPrice).toFixed(2)}</td><td className="num">¥{Number(v.outPrice).toFixed(2)}</td>
                    <td>{v.effectiveFrom}</td><td>{v.changedBy}</td><td><StatusTag status={v.status} /></td><td className="sub">{v.reason}</td>
                    <td className="act">{v.status === 'review' ? <button className="link" onClick={() => approveVer(v.id)}>审批生效</button> : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'margin' && (
        <Card title="毛利分析">
          <HBarList items={[
            { k: '旗舰推理 Token', v: 52.4, label: '52.4%', cls: 'ok' },
            { k: '高性能 Token', v: 48.2, label: '48.2%' },
            { k: '通用 Token', v: 46.1, label: '46.1%' },
            { k: '向量 Token', v: 41.0, label: '41.0%' },
            { k: '批量 Token', v: 31.2, label: '31.2%', cls: 'warn' },
          ]} />
        </Card>
      )}

      <Modal open={!!adjTarget} title={`调整价格 · ${adjTarget?.name || ''}`} onClose={() => setAdjTarget(null)}
        footer={<><button className="btn" onClick={() => setAdjTarget(null)}>取消</button><button className="btn pri" onClick={submitAdj}>生成新版本</button></>}>
        <div className="form-grid">
          <Field label="Input 单价" req><input className="inp w-full" type="number" step="0.01" value={adjForm.inPrice} onChange={e => setAdjForm({ ...adjForm, inPrice: Number(e.target.value) })} /></Field>
          <Field label="Output 单价" req><input className="inp w-full" type="number" step="0.01" value={adjForm.outPrice} onChange={e => setAdjForm({ ...adjForm, outPrice: Number(e.target.value) })} /></Field>
          <Field label="Cached 单价"><input className="inp w-full" type="number" step="0.01" value={adjForm.cachedPrice} onChange={e => setAdjForm({ ...adjForm, cachedPrice: Number(e.target.value) })} /></Field>
          <Field label="变更原因"><input className="inp w-full" value={adjForm.reason} onChange={e => setAdjForm({ ...adjForm, reason: e.target.value })} /></Field>
          <Field label="生效策略"><label className="flex-c gap6"><input type="checkbox" checked={adjForm.immediateApply} onChange={e => setAdjForm({ ...adjForm, immediateApply: e.target.checked })} /> 立即生效（取消勾选则进入待审批）</label></Field>
        </div>
      </Modal>
    </>
  );
}

/* ==================== S04 套餐管理 ==================== */
export function GoodsPackagePage({ go, notify }: PageProps) {
  const [packages, setPackages] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [editPkg, setEditPkg] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const [pk, pr] = await Promise.all([apiFetch('/api/v1/catalog/packages'), apiFetch('/api/v1/catalog/products')]);
      setPackages(pk.packages || []);
      setProducts(pr.products || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const savePkg = async () => {
    try {
      const url = editPkg.id ? `/api/v1/catalog/packages/${editPkg.id}` : '/api/v1/catalog/packages';
      await apiFetch(url, { method: editPkg.id ? 'PUT' : 'POST', body: JSON.stringify(editPkg) });
      notify('套餐已保存', 'ok');
      setEditPkg(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const togglePkg = async (p: any) => {
    const next = p.status === 'on' ? 'off' : 'on';
    try { await apiFetch(`/api/v1/catalog/packages/${p.id}/status`, { method: 'POST', body: JSON.stringify({ status: next }) }); notify(`套餐已${next === 'on' ? '上架' : '停售'}`, 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">套餐管理</div>
          <div className="ph-d">预购 Token 额度包，与账户现金余额分账管理；调用时按「先到期先扣减」自动抵扣</div>
        </div>
        <div className="ph-a">
          <button className="btn pri" onClick={() => setEditPkg({ name: '', productId: 'sku-general', tokenAmount: 100000000, amount: '1 亿 Token', price: 2000, validDays: 90, valid: '90 天', quota: '输入/输出通用', stock: 999, status: 'on' })}>＋ 创建套餐</button>
        </div>
      </div>

      <Card noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>套餐</th><th>关联商品</th><th>额度</th><th className="num">价格</th><th>有效期</th><th>适用范围</th><th className="num">已售</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {packages.map(p => (
                <tr key={p.id}>
                  <td><div className="cell-main">{p.name}</div><div className="cell-sub mono">{p.id}</div></td>
                  <td>{p.product}</td><td><b>{p.amount}</b></td><td className="num">{yuan(p.price)}</td>
                  <td>{p.valid}</td><td className="sub">{p.quota}</td><td className="num">{p.sold}</td>
                  <td><StatusTag status={p.status} /></td>
                  <td className="act">
                    <button className="link" onClick={() => setEditPkg({ ...p })}>编辑</button>
                    <button className="link" onClick={() => go('ent-market')}>市场查看</button>
                    <button className={`link ${p.status === 'on' ? 'danger' : ''}`} onClick={() => togglePkg(p)}>{p.status === 'on' ? '停售' : '上架'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal open={!!editPkg} title={editPkg?.id ? '编辑套餐' : '创建套餐'} onClose={() => setEditPkg(null)}
        footer={<><button className="btn" onClick={() => setEditPkg(null)}>取消</button><button className="btn pri" onClick={savePkg}>保存</button></>}>
        {editPkg && (
          <div className="form-grid">
            <Field label="套餐名称" req><input className="inp w-full" value={editPkg.name} onChange={e => setEditPkg({ ...editPkg, name: e.target.value })} /></Field>
            <Field label="关联商品" req>
              <select className="sel w-full" value={editPkg.productId} onChange={e => setEditPkg({ ...editPkg, productId: e.target.value })}>
                {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Token 数量"><input className="inp w-full" type="number" value={editPkg.tokenAmount} onChange={e => setEditPkg({ ...editPkg, tokenAmount: Number(e.target.value), amount: `${(Number(e.target.value) / 1e6).toFixed(0)} 万 Token` })} /></Field>
            <Field label="价格（元）"><input className="inp w-full" type="number" value={editPkg.price} onChange={e => setEditPkg({ ...editPkg, price: Number(e.target.value) })} /></Field>
            <Field label="有效期（天）"><input className="inp w-full" type="number" value={editPkg.validDays} onChange={e => setEditPkg({ ...editPkg, validDays: Number(e.target.value), valid: `${e.target.value} 天` })} /></Field>
          </div>
        )}
      </Modal>
    </>
  );
}
