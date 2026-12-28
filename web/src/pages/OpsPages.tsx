import React, { useEffect, useState, useCallback } from 'react';
import { apiFetch, fmt, yuan } from '../api';
import { FLOW } from '../nav';
import { AlertBar, Card, Drawer, Field, HBarList, KpiCard, Modal, StatusTag } from '../components/ui';
import { LineChart, MultiLineChart, Sparkline } from '../components/Charts';
import type { PageProps } from './ComputeModelPages';

/* ==================== 运营总览 ==================== */
export function OpsOverviewPage({ go, notify, liveTick }: PageProps) {
  const [data, setData] = useState<any>(null);

  const load = useCallback(async () => {
    try { setData(await apiFetch('/api/v1/ops/overview')); } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  if (!data) return <div className="empty">加载经营驾驶舱…</div>;
  const { kpi, chainSummary } = data;
  // Double-insurance with the backend (`productsRanking`/`alerts`/`auditLogs` are
  // now `[]` on empty stores): normalize a stale `null` so `.map` never throws.
  const productsRanking = Array.isArray(data.productsRanking) ? data.productsRanking : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const auditLogs = Array.isArray(data.auditLogs) ? data.auditLogs : [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">运营总览</div>
          <div className="ph-d">Token 工厂经营驾驶舱 · 实时汇总算力、模型、产能、商品销售、企业客户与安全审计</div>
        </div>
        <div className="ph-a">
          
          <button className="btn" onClick={() => go('ops-alert')}>🔔 未处理告警 ({kpi.openAlerts})</button>
        </div>
      </div>

      {kpi.openAlerts > 0 && (
        <AlertBar type="warn">
          当前有 <b>{kpi.openAlerts}</b> 条未处理告警。{' '}
          <button className="link" onClick={() => go('ops-alert')}>前往告警中心处置 →</button>
        </AlertBar>
      )}

      <div className="kpi-grid mb16">
        <KpiCard label="Token 总产量" value={kpi.totalTokensBillion} unit="亿" extra={<span className="up">▲ 12.4%</span>} spark={<Sparkline data={[28, 31, 34, 36, 38, 40, 42.8]} />} />
        <KpiCard label="累计商品营收" value={yuan(kpi.totalRevenue)} extra={<span className="up">实时计费累加</span>} spark={<Sparkline data={[3.2, 3.6, 4.1, 4.4, 4.8, 5.47]} color="#12a150" />} />
        <KpiCard label="实时产能利用率" value={kpi.gpuUtil} unit="%" spark={<Sparkline data={[62, 64, 66, 68, 70, kpi.gpuUtil]} color="#e8912a" />} />
        <KpiCard label="综合单位成本" value={`¥${kpi.unitCost}`} unit="/百万Tok" extra={<span className="up">▼ 6.1%</span>} />
        <KpiCard label="综合毛利率" value={kpi.grossMargin} unit="%" />
        <KpiCard label="活跃企业客户" value={kpi.activeTenants} unit="家" />
      </div>

      <div className="grid2 mb16">
        <Card title="Token 产量趋势" desc="亿 Token · 近 30 天">
          <LineChart data={[1.12, 1.24, 1.36, 1.48, 1.62, 1.78, 1.94, 2.08, 2.21, 2.34]} labels={['D1', 'D7', 'D14', 'D21', 'D28', '今日']} height={200} />
        </Card>
        <Card title="平台收入与成本" desc="万元 · 近 6 个月">
          <MultiLineChart
            series={[
              { name: '收入', color: '#12a150', data: [186, 224, 268, 312, 356, 402] },
              { name: '成本', color: '#e04a4a', data: [112, 131, 152, 174, 196, 214] },
            ]}
            labels={['7月', '8月', '9月', '10月', '11月', '12月']}
            height={200}
          />
        </Card>
      </div>

      <div className="grid-sb mb16">
        <div>
          <Card title="六大业务驾驶舱" desc="点击直达对应子系统" className="mb16">
            <div className="grid3">
              {[
                ['生产驾驶舱', '⚡', '在线推理、吞吐与实时产能', 'prod-realtime', '#2f6bff'],
                ['商品驾驶舱', '🏷️', 'SKU 规格、定价版本与毛利', 'goods-list', '#12a150'],
                ['客户驾驶舱', '🏢', '租户认证、额度与消费', 'ops-tenant', '#7a5af8'],
                ['财务驾驶舱', '💰', '定价、阶梯与成本测算', 'goods-price', '#e8912a'],
                ['模型驾驶舱', '🧠', '模型、部署、真实上游 Endpoint', 'model-endpoint', '#e04a4a'],
                ['算力驾驶舱', '🖥️', '集群、节点与资源池适配器', 'res-cluster', '#86909c'],
              ].map(([t, ic, d, rt, c]) => (
                <div key={t} className="card" style={{ cursor: 'pointer' }} onClick={() => go(rt)}>
                  <div className="card-b">
                    <div className="flex-c gap8 mb8">
                      <span style={{ width: 28, height: 28, borderRadius: 7, background: `${c}1a`, color: c, display: 'grid', placeItems: 'center' }}>{ic}</span>
                      <span className="cell-main">{t}</span>
                    </div>
                    <div className="sub">{d}</div>
                  </div>
                </div>
              ))}
            </div>
          </Card>

          <Card title="商品销售排行" noPad>
            <div className="tbl-wrap">
              <table className="tbl">
                <thead><tr><th>排名</th><th>商品</th><th>编码</th><th className="num">累计销售额</th><th className="num">可售产能</th><th>状态</th></tr></thead>
                <tbody>
                  {productsRanking.map((p: any, i: number) => (
                    <tr key={p.id}>
                      <td><span className={`tag ${i < 3 ? 'brand' : 'ghost'}`}>{i + 1}</span></td>
                      <td className="cell-main">{p.name}</td>
                      <td className="mono sub">{p.code}</td>
                      <td className="num"><b>{yuan(p.salesAmount)}</b></td>
                      <td className="num">{fmt(p.cap)} Tok/s</td>
                      <td><StatusTag status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>

        <div>
          <Card title="最新告警" desc={`未处理 ${kpi.openAlerts} 条`} className="mb16">
            {alerts.map((a: any) => (
              <div key={a.id} className="list-row">
                <div className="li-t"><div className="t">{a.title}</div><div className="d">{a.detail}</div></div>
                <div className="li-r">{a.time}<br /><StatusTag status={a.status} /></div>
              </div>
            ))}
            <button className="btn w-full mt12" onClick={() => go('ops-alert')}>查看全部告警</button>
          </Card>
          <Card title="最新审计日志">
            {auditLogs.map((l: any) => (
              <div key={l.id} className="list-row">
                <div className="li-t"><div className="t">{l.action}</div><div className="d">{l.user} · {l.target}</div></div>
                <div className="li-r mono">{l.time}</div>
              </div>
            ))}
            <button className="btn w-full mt12" onClick={() => go('ops-audit')}>查看全部日志</button>
          </Card>
        </div>
      </div>

      <Card title="算力 → 模型 → Token 生产全链路概览">
        <div className="grid3">
          <HBarList items={[{ k: 'GPU 总量', v: chainSummary.gpuTotal, label: `${chainSummary.gpuTotal} 卡` }, { k: '已分配', v: chainSummary.gpuUsed, label: `${chainSummary.gpuUsed} 卡` }, { k: '可调度', v: chainSummary.gpuAvail, label: `${chainSummary.gpuAvail} 卡`, cls: 'ok' }]} />
          <HBarList items={[{ k: '模型总数', v: chainSummary.modelCount, label: `${chainSummary.modelCount} 个` }, { k: '部署实例', v: chainSummary.deploymentCount, label: `${chainSummary.deploymentCount} 个` }, { k: '健康 Endpoint', v: chainSummary.healthyEpCount, label: `${chainSummary.healthyEpCount} 个`, cls: 'ok' }]} />
          <HBarList items={[{ k: '总产能', v: chainSummary.totalCap, label: fmt(chainSummary.totalCap) }, { k: '已占用', v: chainSummary.usedCap, label: fmt(chainSummary.usedCap) }, { k: '剩余可售', v: chainSummary.availCap, label: fmt(chainSummary.availCap), cls: 'ok' }]} />
        </div>
      </Card>
    </>
  );
}

/* ==================== 流程演示（演示帮助） ==================== */
export function OpsFlowPage({ go, flowDone, onResetFlow }: PageProps & { flowDone: Set<string>; onResetFlow: () => void }) {
  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">流程演示</div>
          <div className="ph-d">覆盖资源接入到账单结算的 10 个核心环节，点击任意步骤即可进入对应功能实操</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={onResetFlow}>↺ 重置进度</button>
          <button className="btn pri" onClick={() => go('res-cluster', { flowStep: true })}>▶ 开始实操</button>
        </div>
      </div>

      <AlertBar type="info">
        <b>端到端实操路径：</b>算力同步 → 模型注册与部署 → Endpoint 上游配置（可配真实 OpenAI-compatible 端点）→ 商品上架 → 企业下单支付 → 创建 API Key → 真实 API 流式调用 → 用量聚合 → 三方对账与不可变账本。
      </AlertBar>

      <Card title="10 步核心业务流程" className="mb16">
        <div className="grid5">
          {FLOW.map((f, i) => {
            const done = flowDone.has(f.id);
            return (
              <div key={f.id} className="card" style={{ cursor: 'pointer', borderColor: done ? 'var(--ok)' : undefined, background: done ? '#f6fdf9' : undefined }} onClick={() => go(f.id, { flowStep: true })}>
                <div className="card-b">
                  <div className="flex-c gap8 mb8">
                    <span style={{ width: 24, height: 24, borderRadius: '50%', background: done ? 'var(--ok)' : 'var(--brand)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 600 }}>{done ? '✓' : i + 1}</span>
                    <span className="cell-main">{f.short}</span>
                  </div>
                  <div className="sub">{f.name}</div>
                  <div className="sub mt8" style={{ color: 'var(--t2)' }}>{f.desc}</div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="平台核心能力说明">
        <div className="grid2">
          {[
            ['1. 模型与商品分离', '模型、部署、服务与 Token 商品解耦'],
            ['2. 生产、供应、交易分离', '推理网关、商品目录与计量结算独立运行'],
            ['3. 计量、计费、账本分离', '用量事件幂等记录，账务流水防篡改'],
            ['4. 产能与额度分离', '服务产能与企业额度独立管理'],
            ['5. 自营与第三方统一建模', '供应来源贯穿商品与账务，支持生态扩展'],
            ['6. 交易与生产解耦', '推理网关仅依赖服务授权、Key 策略与实时余额/额度'],
            ['7. 核心对象版本化', '模型版本、商品版本与价格版本独立快照留痕'],
          ].map(([t, d]) => (
            <div key={t} className="list-row"><div className="li-t"><div className="t">{t}</div><div className="d">{d}</div></div></div>
          ))}
        </div>
      </Card>
    </>
  );
}

/* ==================== 企业客户管理 ==================== */
export function OpsTenantPage({ notify }: PageProps) {
  const [tenants, setTenants] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [kw, setKw] = useState('');
  const [st, setSt] = useState('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [grantTarget, setGrantTarget] = useState<any>(null);
  const [form, setForm] = useState({ name: '', type: '证券', level: 'KA 客户', contact: '', phone: '', pool: '生产资源池', isolationMode: '共享服务' });
  const [gForm, setGForm] = useState({ grantType: 'trial', productId: 'sku-general', tokenAmount: 10000000, cashAmount: 10000, validDays: 30, reason: '新客户试用额度' });

  const load = useCallback(async () => {
    try {
      const [t, p] = await Promise.all([apiFetch('/api/v1/ops/tenants'), apiFetch('/api/v1/catalog/products')]);
      setTenants(t.tenants || []);
      setProducts(p.products || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const submitCreate = async () => {
    try { await apiFetch('/api/v1/ops/tenants', { method: 'POST', body: JSON.stringify(form) }); notify('企业已创建，等待资质审核', 'ok'); setCreateOpen(false); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const approve = async (id: string) => {
    try { await apiFetch(`/api/v1/ops/tenants/${id}/approve`, { method: 'POST' }); notify('企业资质审核已通过', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const reject = async (id: string) => {
    try { await apiFetch(`/api/v1/ops/tenants/${id}/reject`, { method: 'POST' }); notify('已驳回企业申请', 'warn'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const submitGrant = async () => {
    if (!grantTarget) return;
    try {
      await apiFetch(`/api/v1/ops/tenants/${grantTarget.id}/grant-quota`, { method: 'POST', body: JSON.stringify(gForm) });
      notify('额度/资金已发放并写入账本与审计日志', 'ok');
      setGrantTarget(null);
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const list = tenants.filter(t => (st === 'all' || t.status === st) && (!kw || t.name.includes(kw)));

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">企业客户管理</div>
          <div className="ph-d">企业租户准入审核、隔离级别与资源池分配、Token 额度/现金余额发放</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 新增企业</button></div>
      </div>

      <Card noPad>
        <div className="toolbar">
          <input className="inp w" placeholder="搜索企业名称" value={kw} onChange={e => setKw(e.target.value)} />
          <div className="seg">
            {[['all', '全部'], ['active', '正常'], ['pending', '待审核']].map(([k, lb]) => (
              <button key={k} className={st === k ? 'on' : ''} onClick={() => setSt(k)}>{lb}</button>
            ))}
          </div>
          <div className="sp" /><span className="sub">共 {list.length} 家</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>企业名称</th><th>行业</th><th>等级</th><th>联系人</th><th>资源池</th><th className="num">账户余额</th><th className="num">累计消费</th><th className="num">API Key</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {list.map(t => (
                <tr key={t.id}>
                  <td><div className="cell-main">{t.name}</div><div className="cell-sub mono">{t.id} · {t.since}</div></td>
                  <td>{t.type}</td>
                  <td><span className="tag brand">{t.level}</span></td>
                  <td><div>{t.contact}</div><div className="cell-sub">{t.phone}</div></td>
                  <td>{t.pool}</td>
                  <td className="num">{yuan(t.cashAvailable)}</td>
                  <td className="num">{yuan(t.totalSpent)}</td>
                  <td className="num">{t.keys}</td>
                  <td><StatusTag status={t.status} /></td>
                  <td className="act">
                    {t.status === 'pending' && (
                      <>
                        <button className="link" onClick={() => approve(t.id)}>通过</button>
                        <button className="link danger" onClick={() => reject(t.id)}>驳回</button>
                      </>
                    )}
                    {t.status === 'active' && <button className="link" onClick={() => setGrantTarget(t)}>发放额度</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal open={createOpen} title="新增企业客户" onClose={() => setCreateOpen(false)}
        footer={<><button className="btn" onClick={() => setCreateOpen(false)}>取消</button><button className="btn pri" onClick={submitCreate}>创建企业</button></>}>
        <div className="form-grid">
          <Field label="企业名称" req><input className="inp w-full" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="行业"><select className="sel w-full" value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}><option>证券</option><option>银行</option><option>能源</option><option>政务</option><option>制造</option></select></Field>
          <Field label="客户等级"><select className="sel w-full" value={form.level} onChange={e => setForm({ ...form, level: e.target.value })}><option>战略客户</option><option>KA 客户</option><option>标准客户</option></select></Field>
          <Field label="联系人"><input className="inp w-full" value={form.contact} onChange={e => setForm({ ...form, contact: e.target.value })} /></Field>
          <Field label="电话"><input className="inp w-full" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={!!grantTarget} title={`发放额度 · ${grantTarget?.name || ''}`} size="sm" onClose={() => setGrantTarget(null)}
        footer={<><button className="btn" onClick={() => setGrantTarget(null)}>取消</button><button className="btn pri" onClick={submitGrant}>确认发放</button></>}>
        <div className="form-grid">
          <Field label="发放类型">
            <select className="sel w-full" value={gForm.grantType} onChange={e => setGForm({ ...gForm, grantType: e.target.value })}>
              <option value="trial">试用 Token 额度</option><option value="gift">赠送 Token 额度</option><option value="cash">账户现金余额</option>
            </select>
          </Field>
          {gForm.grantType === 'cash' ? (
            <Field label="金额（元）"><input className="inp w-full" type="number" value={gForm.cashAmount} onChange={e => setGForm({ ...gForm, cashAmount: Number(e.target.value) })} /></Field>
          ) : (
            <>
              <Field label="关联商品">
                <select className="sel w-full" value={gForm.productId} onChange={e => setGForm({ ...gForm, productId: e.target.value })}>
                  {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <Field label="Token 数量"><input className="inp w-full" type="number" value={gForm.tokenAmount} onChange={e => setGForm({ ...gForm, tokenAmount: Number(e.target.value) })} /></Field>
            </>
          )}
          <Field label="原因"><input className="inp w-full" value={gForm.reason} onChange={e => setGForm({ ...gForm, reason: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ==================== 告警中心 ==================== */
export function OpsAlertPage({ go, notify, liveTick }: PageProps) {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [st, setSt] = useState('open');

  const load = useCallback(async () => {
    try { const r = await apiFetch(`/api/v1/ops/alerts?status=${st}`); setAlerts(r.alerts || []); }
    catch (e: any) { notify(e.message, 'err'); }
  }, [st, notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const ack = async (id: string) => {
    try { await apiFetch(`/api/v1/ops/alerts/${id}/ack`, { method: 'POST' }); notify('告警已确认', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };
  const ackAll = async () => {
    try { await apiFetch('/api/v1/ops/alerts/ack-all', { method: 'POST' }); notify('已确认全部告警', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">告警中心</div>
          <div className="ph-d">统一汇聚算力异常、产能过载、余额不足与任务失败告警</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={ackAll}>✓ 全部确认</button></div>
      </div>

      <Card noPad>
        <div className="toolbar">
          <div className="seg">
            {[['open', '未处理'], ['ack', '已确认'], ['all', '全部']].map(([k, lb]) => (
              <button key={k} className={st === k ? 'on' : ''} onClick={() => setSt(k)}>{lb}</button>
            ))}
          </div>
          <div className="sp" /><span className="sub">共 {alerts.length} 条</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>级别</th><th>标题</th><th>详情</th><th>来源系统</th><th>时间</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {alerts.map(a => (
                <tr key={a.id}>
                  <td><span className={`tag ${a.level}`}>{a.level === 'err' ? '严重' : a.level === 'warn' ? '警告' : '提示'}</span></td>
                  <td className="cell-main">{a.title}</td><td className="sub">{a.detail}</td>
                  <td><span className="tag ghost">{a.target}</span></td><td className="mono sub">{a.time}</td>
                  <td><StatusTag status={a.status} /></td>
                  <td className="act">
                    {a.status === 'open' && <button className="link" onClick={() => ack(a.id)}>确认</button>}
                    <button className="link" onClick={() => go(a.target === '算力接入' ? 'res-node' : a.target === '企业客户' ? 'ops-tenant' : 'prod-capacity')}>去处置</button>
                  </td>
                </tr>
              ))}
              {alerts.length === 0 && <tr><td colSpan={7} className="empty">✅ 暂无待处理告警</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

/* ==================== 审计日志 ==================== */
export function OpsAuditPage({ notify, liveTick }: PageProps) {
  const [logs, setLogs] = useState<any[]>([]);
  const [kw, setKw] = useState('');
  const [cat, setCat] = useState('全部操作类型');
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/v1/ops/audit?q=${encodeURIComponent(kw)}&category=${encodeURIComponent(cat)}`);
      setLogs(r.logs || []);
    } catch (e: any) { notify(e.message, 'err'); }
  }, [kw, cat, notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">审计日志</div>
          <div className="ph-d">关键管理操作、密钥变更、调价审批与计量冲正全量留痕，不可篡改</div>
        </div>
      </div>

      <Card noPad>
        <div className="toolbar">
          <input className="inp w" placeholder="搜索操作人 / 动作 / 对象" value={kw} onChange={e => setKw(e.target.value)} />
          <select className="sel" value={cat} onChange={e => setCat(e.target.value)}>
            <option>全部操作类型</option><option>用户操作</option><option>管理员操作</option><option>计量冲正</option><option>权限变更</option>
          </select>
          <div className="sp" /><span className="sub">共 {logs.length} 条</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>时间</th><th>操作人</th><th>分类</th><th>动作</th><th>对象</th><th>IP</th><th>结果</th><th className="act">操作</th></tr></thead>
            <tbody>
              {logs.map(l => (
                <tr key={l.id}>
                  <td className="mono sub">{l.time}</td>
                  <td className="cell-main">{l.user}</td>
                  <td><span className="tag ghost">{l.category}</span></td>
                  <td><span className="tag brand">{l.action}</span></td>
                  <td>{l.target}</td><td className="mono sub">{l.ip}</td>
                  <td><StatusTag status={l.result === '成功' ? 'success' : 'pending'} /></td>
                  <td className="act"><button className="link" onClick={() => setDetail(l)}>详情</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title="审计记录详情" sub={detail?.traceId} onClose={() => setDetail(null)}>
        {detail && (
          <>
            <Card title="元数据" className="mb16">
              <div className="dl">
                <dt>时间</dt><dd className="mono">{detail.createdAt}</dd>
                <dt>操作人</dt><dd>{detail.user}</dd>
                <dt>动作</dt><dd>{detail.action}</dd>
                <dt>对象</dt><dd>{detail.target}</dd>
                <dt>Trace ID</dt><dd className="mono">{detail.traceId}</dd>
              </div>
            </Card>
            <Card title="变更快照" noPad>
              <div className="code" style={{ borderRadius: 0 }}>{JSON.stringify({ before: detail.before, after: detail.after, ip: detail.ip, result: detail.result }, null, 2)}</div>
            </Card>
          </>
        )}
      </Drawer>
    </>
  );
}
