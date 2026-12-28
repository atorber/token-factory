import React, { useEffect, useState, useCallback } from 'react';
import { apiFetch, fmt, fmtTokens, pct, yuan } from '../api';
import { AlertBar, Card, Drawer, Field, HBarList, KpiCard, Modal, ProgressBar, StatusTag, copyToClipboard } from '../components/ui';
import { BarChart, DonutChart, LineChart, Sparkline } from '../components/Charts';
import type { PageProps } from './ComputeModelPages';

/* ==================== 商品市场 ==================== */
export function EntMarketPage({ go, notify }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [kw, setKw] = useState('');
  const [cat, setCat] = useState('all');
  const [compareOpen, setCompareOpen] = useState(false);
  const [buyTarget, setBuyTarget] = useState<any>(null);
  const [buyMode, setBuyMode] = useState<'payg' | 'package'>('package');
  const [selectedPkgId, setSelectedPkgId] = useState('');
  const [project, setProject] = useState('智能投研');

  const load = useCallback(async () => {
    try { setData(await apiFetch('/api/v1/enterprise/market')); } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const openBuy = (p: any) => {
    setBuyTarget(p);
    const pkgs = (data?.packages || []).filter((x: any) => x.productId === p.id && x.status === 'on');
    if (pkgs.length > 0) {
      setBuyMode('package');
      setSelectedPkgId(pkgs[0].id);
    } else {
      setBuyMode('payg');
      setSelectedPkgId('');
    }
  };

  const submitOrder = async () => {
    if (!buyTarget) return;
    try {
      await apiFetch('/api/v1/enterprise/orders', {
        method: 'POST',
        body: JSON.stringify({
          productId: buyTarget.id,
          packageId: buyMode === 'package' ? selectedPkgId : '',
          orderType: buyMode === 'package' ? '套餐' : '按量',
          project,
          contractNo: 'HT-2026-GX-001',
        }),
      });
      notify('采购订单已提交，前往「我的订单」完成支付即可开通', 'ok');
      setBuyTarget(null);
      go('ent-order');
    } catch (e: any) { notify(e.message, 'err'); }
  };

  if (!data) return <div className="empty">加载商品市场…</div>;
  const tenant = data.tenant || {};
  const products: any[] = Array.isArray(data.products) ? data.products : [];
  const packages: any[] = Array.isArray(data.packages) ? data.packages : [];
  const quotaGrants: any[] = Array.isArray(data.quotaGrants) ? data.quotaGrants : [];
  const list = products.filter((p: any) => (cat === 'all' || p.cat === cat) && (!kw || (p.name || '').includes(kw) || (p.desc || '').includes(kw)));
  const availPkgs = buyTarget ? packages.filter((x: any) => x.productId === buyTarget.id && x.status === 'on') : [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">Token 商品市场</div>
          <div className="ph-d">浏览、对比与采购标准化 Token 商品；采购开通后即可通过 API Key 调用对应授权模型</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={() => setCompareOpen(true)}>⚖️ 商品对比</button>
          <button className="btn" onClick={() => go('ent-order')}>📄 我的订单</button>
        </div>
      </div>

      <AlertBar type="info">
        <b>当前企业：</b>{tenant?.name}（{tenant?.level} · {tenant?.cert}）· 账户可用余额 <b>{yuan(tenant?.cashAvailable)}</b> · 生效中额度包 <b>{quotaGrants.filter((q: any) => q.status === 'active').length}</b> 个
      </AlertBar>

      <div className="toolbar card mb16" style={{ borderRadius: 'var(--r)' }}>
        <input className="inp w" placeholder="搜索商品名称 / 能力" value={kw} onChange={e => setKw(e.target.value)} />
        <div className="seg">
          {['all', '通用', '高性能', '高质量', '批量', 'Embedding', '专属'].map(c => (
            <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c === 'all' ? '全部' : c}</button>
          ))}
        </div>
        <div className="sp" /><span className="sub">共 {list.length} 个在售商品</span>
      </div>

      <div className="grid3 mb16">
        {list.map((p: any) => (
          <div key={p.id} className="pcard" onClick={() => openBuy(p)}>
            <div className="pt">
              <span>{p.name}</span>
              {p.cat === '专属' && <span className="tag brand">专属</span>}
              {p.hot > 0 && p.hot <= 2 && <span className="tag warn">热门</span>}
            </div>
            <div className="pd">{p.desc}</div>
            <div className="pspec">{(p.specs || []).map((s: string) => <span key={s} className="tag ghost">{s}</span>)}</div>
            <div className="sub">
              <div>模型：<b style={{ color: 'var(--t1)' }}>{p.model}</b> · 标识 <span className="mono">{p.code}</span></div>
              <div>上下文 {p.ctx} · SLA {p.sla} · {p.pool}</div>
            </div>
            <div className="pp">
              <span className="p1">¥{Number(p.inPrice).toFixed(2)}</span><span className="p2">/ 百万输入 Token</span>
              <span className="go">立即采购 →</span>
            </div>
          </div>
        ))}
      </div>

      <Card title="已购 Token 额度包" desc="与账户现金余额分账管理，先到期先扣减" noPad>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>商品</th><th>来源</th><th>状态</th><th>到期时间</th><th style={{ width: 170 }}>已用比例</th><th className="num">剩余额度</th><th className="act">操作</th></tr></thead>
            <tbody>
              {quotaGrants.map((g: any) => (
                <tr key={g.id}>
                  <td className="cell-main">{g.productName}</td>
                  <td><span className="tag ghost">{g.sourceType}</span> <span className="mono sub">{g.sourceRef}</span></td>
                  <td><StatusTag status={g.status} /></td>
                  <td>{g.expiresAt}</td>
                  <td><ProgressBar value={g.totalTokens ? g.usedTokens / g.totalTokens : 0} /></td>
                  <td className="num"><b>{fmtTokens(g.remainingTokens)} Token</b></td>
                  <td className="act">
                    <button className="link" onClick={() => go('ent-usage')}>用量</button>
                    <button className="link" onClick={() => go('ent-key')}>API Key</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal open={compareOpen} title="Token 商品规格与价格对比" size="xl" onClose={() => setCompareOpen(false)} footer={<button className="btn pri" onClick={() => setCompareOpen(false)}>关闭</button>}>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>对比项</th>{products.slice(0, 4).map((p: any) => <th key={p.id}>{p.name}</th>)}</tr></thead>
            <tbody>
              <tr><td className="sub">API Model 标识</td>{products.slice(0, 4).map((p: any) => <td key={p.id} className="mono">{p.code}</td>)}</tr>
              <tr><td className="sub">绑定模型</td>{products.slice(0, 4).map((p: any) => <td key={p.id}>{p.model}</td>)}</tr>
              <tr><td className="sub">Input 单价</td>{products.slice(0, 4).map((p: any) => <td key={p.id} className="num"><b>¥{p.inPrice}</b></td>)}</tr>
              <tr><td className="sub">Output 单价</td>{products.slice(0, 4).map((p: any) => <td key={p.id} className="num"><b>¥{p.outPrice}</b></td>)}</tr>
              <tr><td className="sub">SLA</td>{products.slice(0, 4).map((p: any) => <td key={p.id}>{p.sla}</td>)}</tr>
              <tr><td className="sub">资源池</td>{products.slice(0, 4).map((p: any) => <td key={p.id}>{p.pool}</td>)}</tr>
            </tbody>
          </table>
        </div>
      </Modal>

      <Modal open={!!buyTarget} title={`采购商品 · ${buyTarget?.name || ''}`} size="lg" onClose={() => setBuyTarget(null)}
        footer={<><button className="btn" onClick={() => setBuyTarget(null)}>取消</button><button className="btn pri" onClick={submitOrder}>提交采购订单</button></>}>
        {buyTarget && (
          <div className="form-grid">
            <Field label="商品规格"><div className="sub">{buyTarget.model} · Input ¥{buyTarget.inPrice} / Output ¥{buyTarget.outPrice} 每百万 Token · SLA {buyTarget.sla}</div></Field>
            <Field label="计费方式" req>
              <div className="radio-row">
                <label><input type="radio" checked={buyMode === 'payg'} onChange={() => setBuyMode('payg')} /> 按量计费（扣减账户余额）</label>
                {availPkgs.length > 0 && <label><input type="radio" checked={buyMode === 'package'} onChange={() => setBuyMode('package')} /> 预购 Token 套餐包</label>}
              </div>
            </Field>
            {buyMode === 'package' && availPkgs.length > 0 && (
              <Field label="选择套餐" req>
                <select className="sel w-full" value={selectedPkgId} onChange={e => setSelectedPkgId(e.target.value)}>
                  {availPkgs.map((pk: any) => <option key={pk.id} value={pk.id}>{pk.name} · {pk.amount} · {yuan(pk.price)} ({pk.valid})</option>)}
                </select>
              </Field>
            )}
            <Field label="归属项目" req>
              <select className="sel w-full" value={project} onChange={e => setProject(e.target.value)}>
                <option>智能投研</option><option>知识库问答</option><option>智能客服</option>
              </select>
            </Field>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ==================== 我的订单 ==================== */
export function EntOrderPage({ go, notify }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [status, setStatus] = useState('all');
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    try { setData(await apiFetch(`/api/v1/enterprise/orders?status=${status}`)); } catch (e: any) { notify(e.message, 'err'); }
  }, [status, notify]);

  useEffect(() => { load(); }, [load]);

  const payOrder = async (id: string) => {
    try { await apiFetch(`/api/v1/enterprise/orders/${id}/pay`, { method: 'POST' }); notify('支付成功，服务与 Token 额度已自动开通', 'ok'); setDetail(null); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };
  const cancelOrder = async (id: string) => {
    try { await apiFetch(`/api/v1/enterprise/orders/${id}/cancel`, { method: 'POST' }); notify('订单已取消', 'warn'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };
  const renewOrder = async (id: string) => {
    try { await apiFetch(`/api/v1/enterprise/orders/${id}/renew`, { method: 'POST' }); notify('续费已生效，有效期延长一年', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const orders: any[] = Array.isArray(data?.orders) ? data.orders : [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">我的订单</div>
          <div className="ph-d">订单支付后自动扣减账户余额、开通商品调用权限、发放 Token 套餐额度并写入不可变账本</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={() => go('ent-market')}>🛒 去商品市场采购</button></div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="全部订单" value={orders.length} unit="笔" />
        <KpiCard label="生效中订阅" value={orders.filter((o: any) => o.status === 'active').length} unit="个" />
        <KpiCard label="待支付" value={orders.filter((o: any) => o.status === 'pending').length} unit="笔" />
        <KpiCard label="可用余额" value={yuan(data?.cashAvailable)} />
      </div>

      <Card noPad>
        <div className="toolbar">
          <div className="seg">
            {[['all', '全部'], ['active', '生效中'], ['pending', '待处理'], ['expired', '已过期']].map(([k, lb]) => (
              <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{lb}</button>
            ))}
          </div>
          <div className="sp" /><span className="sub">共 {orders.length} 笔</span>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>订单号</th><th>商品</th><th>类型</th><th>额度</th><th className="num">金额</th><th>支付方式</th><th>下单日期</th><th>到期时间</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {orders.map((o: any) => (
                <tr key={o.id}>
                  <td className="mono">{o.id}</td>
                  <td className="cell-main">{o.product}</td>
                  <td><span className="tag brand">{o.type}</span></td>
                  <td>{o.amount}</td><td className="num">{o.price}</td><td>{o.pay}</td>
                  <td>{o.created}</td><td>{o.expire}</td><td><StatusTag status={o.status} /></td>
                  <td className="act">
                    <button className="link" onClick={() => setDetail(o)}>详情</button>
                    {o.status === 'pending' && (
                      <>
                        <button className="link" onClick={() => payOrder(o.id)}>支付开通</button>
                        <button className="link danger" onClick={() => cancelOrder(o.id)}>取消</button>
                      </>
                    )}
                    {o.status === 'active' && <button className="link" onClick={() => renewOrder(o.id)}>续费</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer open={!!detail} title={`订单详情 · ${detail?.id || ''}`} onClose={() => setDetail(null)}
        footer={<><button className="btn" onClick={() => setDetail(null)}>关闭</button>{detail?.status === 'pending' && <button className="btn pri" onClick={() => payOrder(detail.id)}>立即支付并开通</button>}</>}>
        {detail && (
          <Card title="订单信息">
            <div className="dl">
              <dt>订单号</dt><dd className="mono">{detail.id}</dd>
              <dt>商品</dt><dd>{detail.product}</dd>
              <dt>价格版本快照</dt><dd className="mono">{detail.priceVersion}</dd>
              <dt>额度</dt><dd>{detail.amount}</dd>
              <dt>金额</dt><dd><b>{detail.price}</b></dd>
              <dt>状态</dt><dd><StatusTag status={detail.status} /></dd>
            </div>
          </Card>
        )}
      </Drawer>
    </>
  );
}

/* ==================== API Key 管理 ==================== */
export function EntKeyPage({ notify }: PageProps) {
  const [keys, setKeys] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [demoKeys, setDemoKeys] = useState<any>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string>('');
  const [docOpen, setDocOpen] = useState(false);
  const [form, setForm] = useState({ name: '', project: '智能投研', allowedProductIds: ['sku-excl', 'sku-general'], rpm: 600, tpm: 2000000, quotaTokens: 0, ip: '不限', validPeriod: '1y' });

  const load = useCallback(async () => {
    try {
      const [k, p, me] = await Promise.all([
        apiFetch('/api/v1/enterprise/keys'),
        apiFetch('/api/v1/catalog/products', { allowForbidden: true }),
        apiFetch('/api/v1/auth/me'),
      ]);
      setKeys(Array.isArray(k?.keys) ? k.keys : []);
      setProducts(Array.isArray(p?.products) ? p.products : []);
      setDemoKeys(me?.demoApiKeys || {});
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load]);

  const submitCreate = async () => {
    try {
      const res = await apiFetch('/api/v1/enterprise/keys', { method: 'POST', body: JSON.stringify(form) });
      setCreateOpen(false);
      setRevealedKey(res.plainText);
      notify('API Key 创建成功，后端仅存储 SHA-256 哈希', 'ok');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const toggleKey = async (id: string) => {
    try { await apiFetch(`/api/v1/enterprise/keys/${id}/toggle`, { method: 'POST' }); notify('密钥状态已切换', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const resetKey = async (id: string) => {
    try {
      const res = await apiFetch(`/api/v1/enterprise/keys/${id}/reset`, { method: 'POST' });
      setRevealedKey(res.plainText);
      notify('密钥已重置，原密钥立即失效', 'warn');
      load();
    } catch (e: any) { notify(e.message, 'err'); }
  };

  const baseUrl = `${window.location.origin}/v1`;
  const sampleKey = demoKeys.guosen || '<YOUR_API_KEY>';

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">API Key 管理</div>
          <div className="ph-d">完整密钥仅创建/重置时展示一次，平台仅保存不可逆摘要，不保存明文密钥；支持商品级授权、IP 白名单与 RPM/TPM 限流</div>
        </div>
        <div className="ph-a">
          <button className="btn" onClick={() => setDocOpen(true)}>📖 API 接入文档</button>
          <button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 创建 API Key</button>
        </div>
      </div>

      {demoKeys.guosen && <AlertBar type="warn">
        <b>本机可直接实测：</b>预置演示密钥 <span className="mono">{sampleKey}</span>（国信证券）已激活，直接用 OpenAI SDK 或下方 curl 命令即可调用真实 Go 推理网关。
      </AlertBar>}

      <Card noPad className="mb16">
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>名称</th><th>脱敏密钥</th><th>项目</th><th>授权商品</th><th className="num">RPM</th><th className="num">TPM</th><th className="num">已用 Token</th><th>IP 白名单</th><th>有效期</th><th>状态</th><th className="act">操作</th></tr></thead>
            <tbody>
              {keys.map(k => (
                <tr key={k.id}>
                  <td className="cell-main">{k.name}</td>
                  <td><span className="mono">{k.key}</span></td>
                  <td>{k.project}</td>
                  <td><span className="tag ghost">{k.product}</span></td>
                  <td className="num">{fmt(k.rpm)}</td>
                  <td className="num">{fmt(k.tpm)}</td>
                  <td className="num">{fmtTokens(k.usedTokens)}</td>
                  <td className="mono sub">{k.ip}</td>
                  <td className="sub">{k.expire}</td>
                  <td><StatusTag status={k.status === 'on' ? 'success' : 'off'} /></td>
                  <td className="act">
                    <button className="link" onClick={() => resetKey(k.id)}>重置</button>
                    <button className={`link ${k.status === 'on' ? 'danger' : ''}`} onClick={() => toggleKey(k.id)}>{k.status === 'on' ? '禁用' : '启用'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid2">
        <Card title="快速接入 · curl 实测命令" actions={<button className="btn sm" onClick={() => copyToClipboard(`curl ${baseUrl}/chat/completions \\\n  -H "Authorization: Bearer ${sampleKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"tf-general","messages":[{"role":"user","content":"你好，介绍一下Token工厂"}],"stream":false}'`, notify)}>复制 curl</button>}>
          <div className="code">{`curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer ${sampleKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "tf-general",
    "messages": [{"role": "user", "content": "你好，介绍一下Token工厂"}],
    "stream": false
  }'`}</div>
        </Card>
        <Card title="OpenAI Python SDK 接入示例">
          <div className="code">{`from openai import OpenAI

client = OpenAI(
    base_url="${baseUrl}",
    api_key="${sampleKey}"
)

resp = client.chat.completions.create(
    model="tf-general",
    messages=[{"role": "user", "content": "分析这份季度财报风险"}],
    stream=True
)
for chunk in resp:
    print(chunk.choices[0].delta.content or "", end="")`}</div>
        </Card>
      </div>

      <Modal open={createOpen} title="创建 API Key" size="lg" onClose={() => setCreateOpen(false)}
        footer={<><button className="btn" onClick={() => setCreateOpen(false)}>取消</button><button className="btn pri" onClick={submitCreate}>生成密钥</button></>}>
        <div className="form-grid">
          <Field label="密钥名称" req><input className="inp w-full" placeholder="如 生产环境服务密钥" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="所属项目" req>
            <select className="sel w-full" value={form.project} onChange={e => setForm({ ...form, project: e.target.value })}>
              <option>智能投研</option><option>知识库问答</option><option>智能客服</option>
            </select>
          </Field>
          <Field label="可调用商品" req>
            <div className="chk-row">
              {products.filter(p => p.status === 'on').map(p => {
                const checked = form.allowedProductIds.includes(p.id);
                return (
                  <label key={p.id}>
                    <input type="checkbox" checked={checked} onChange={() => {
                      const next = checked ? form.allowedProductIds.filter(x => x !== p.id) : [...form.allowedProductIds, p.id];
                      setForm({ ...form, allowedProductIds: next });
                    }} /> {p.name}
                  </label>
                );
              })}
            </div>
          </Field>
          <Field label="RPM 限制"><input className="inp w-full" type="number" value={form.rpm} onChange={e => setForm({ ...form, rpm: Number(e.target.value) })} /></Field>
          <Field label="TPM 限制"><input className="inp w-full" type="number" value={form.tpm} onChange={e => setForm({ ...form, tpm: Number(e.target.value) })} /></Field>
          <Field label="IP 白名单" hint="支持 CIDR 逗号分隔，填「不限」表示放行"><input className="inp w-full mono" value={form.ip} onChange={e => setForm({ ...form, ip: e.target.value })} /></Field>
          <Field label="有效期">
            <select className="sel w-full" value={form.validPeriod} onChange={e => setForm({ ...form, validPeriod: e.target.value })}>
              <option value="1y">1 年</option><option value="1m">1 个月</option><option value="forever">永久</option>
            </select>
          </Field>
        </div>
      </Modal>

      <Modal open={!!revealedKey} title="请立即保存您的完整 API Key" size="sm" onClose={() => setRevealedKey('')}
        footer={<button className="btn pri" onClick={() => setRevealedKey('')}>我已妥善保存</button>}>
        <AlertBar type="ok">关闭弹窗后将无法再次查看明文密钥，平台仅保存不可逆摘要。</AlertBar>
        <div className="flex-c gap8">
          <input className="inp f1 mono" readOnly value={revealedKey} />
          <button className="btn pri" onClick={() => copyToClipboard(revealedKey, notify)}>复制</button>
        </div>
      </Modal>

      <Modal open={docOpen} title="OpenAI-Compatible API 文档" size="lg" onClose={() => setDocOpen(false)} footer={<button className="btn pri" onClick={() => setDocOpen(false)}>关闭</button>}>
        <div className="dl mb16">
          <dt>Base URL</dt><dd className="mono">{baseUrl}</dd>
          <dt>认证头</dt><dd className="mono">Authorization: Bearer sk-tf-xxx</dd>
        </div>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Endpoint</th><th>说明</th></tr></thead>
            <tbody>
              <tr><td className="mono">GET /v1/models</td><td>列出当前 Key 有权访问的 Token 商品模型标识</td></tr>
              <tr><td className="mono">POST /v1/chat/completions</td><td>对话推理，支持 stream: true (SSE) 与非流式</td></tr>
              <tr><td className="mono">POST /v1/embeddings</td><td>向量生成服务</td></tr>
              <tr><td className="mono">POST /v1/batches</td><td>提交异步批量推理任务</td></tr>
              <tr><td className="mono">GET /v1/usage</td><td>查询租户实时用量汇总</td></tr>
            </tbody>
          </table>
        </div>
      </Modal>
    </>
  );
}

/* ==================== 用量分析 ==================== */
export function EntUsagePage({ go, notify, liveTick }: PageProps) {
  const [dim, setDim] = useState('model');
  const [data, setData] = useState<any>(null);

  const load = useCallback(async () => {
    try { setData(await apiFetch(`/api/v1/enterprise/usage?dim=${dim}`)); } catch (e: any) { notify(e.message, 'err'); }
  }, [dim, notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  if (!data) return <div className="empty">加载用量分析…</div>;
  const summary = data.summary || {};
  const breakdown: any[] = Array.isArray(data.breakdown) ? data.breakdown : [];
  const quotaGrants: any[] = Array.isArray(data.quotaGrants) ? data.quotaGrants : [];
  const tenant = data.tenant || {};
  const budgetPct = tenant?.monthlyBudget ? (Number(summary.monthAmount) || 0) / tenant.monthlyBudget : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">用量分析</div>
          <div className="ph-d">按模型、商品、项目、API Key、部门多维拆解真实 Token 消耗与预算水位</div>
        </div>
        <div className="ph-a"><button className="btn" onClick={() => go('ent-bill')}>🧾 查看账单与对账</button></div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="本月总消耗" value={fmtTokens(summary.totalTokens)} unit="Token" spark={<Sparkline data={[1.2, 1.35, 1.5, 1.62, 1.75, 1.82]} />} />
        <KpiCard label="本月累计费用" value={yuan(summary.monthAmount)} />
        <KpiCard label="Input / Output" value={`${fmtTokens(summary.inputTokens)} / ${fmtTokens(summary.outputTokens)}`} />
        <KpiCard label="调用成功率" value={summary.successRate} unit="%" />
      </div>

      <div className="grid2 mb16">
        <Card title="每日 Token 消耗趋势" desc="百万 Token"><LineChart data={[42, 48, 53, 58, 62, 68, 74, 81, 86, 92]} labels={['D1', 'D3', 'D5', 'D7', 'D9', '今日']} height={190} /></Card>
        <Card title="每日费用趋势" desc="元"><BarChart data={[2140, 2480, 2890, 3120, 3520, 3840, 4150, 4490, 4930, 5460]} labels={['D1', 'D3', 'D5', 'D7', 'D9', '今日']} color="#12a150" height={190} /></Card>
      </div>

      <div className="grid-sb">
        <Card title="实时用量构成" desc="按所选维度聚合实时 UsageEvent">
          <div className="tabs">
            {[['model', '模型'], ['product', '商品'], ['project', '项目'], ['key', 'API Key'], ['dept', '部门']].map(([k, lb]) => (
              <button key={k} className={dim === k ? 'on' : ''} onClick={() => setDim(k)}>{lb}</button>
            ))}
          </div>
          {breakdown.length > 0 ? (
            <>
              <HBarList items={breakdown.map((b: any) => ({ k: b.name, v: b.tokens, label: `${fmt(b.tokens)} Tok · ${b.share}%` }))} />
              <div className="hr" />
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>维度项</th><th className="num">Token 消耗</th><th className="num">占比</th><th className="num">实时计费</th><th className="num">请求数</th></tr></thead>
                  <tbody>
                    {breakdown.map((b: any) => (
                      <tr key={b.name}><td className="cell-main">{b.name}</td><td className="num">{fmt(b.tokens)}</td><td className="num">{b.share}%</td><td className="num">{yuan(b.amount)}</td><td className="num">{b.reqs}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : <div className="empty">暂无实时消耗记录，发起一次在线调用即可看到实时聚合数据</div>}
        </Card>

        <div>
          <Card title="输入输出分布" className="mb16">
            <div className="flex-c gap12">
              <DonutChart data={[{ v: summary.inputTokens || 1, c: '#2f6bff' }, { v: summary.outputTokens || 1, c: '#12a150' }, { v: summary.cachedTokens || 0, c: '#7a5af8' }]} center={fmtTokens(summary.totalTokens)} sub="Token" />
              <div className="f1">
                <div className="list-row" style={{ padding: '6px 0' }}><span className="tag brand">Input</span><div className="f1" /><b>{fmtTokens(summary.inputTokens)}</b></div>
                <div className="list-row" style={{ padding: '6px 0' }}><span className="tag ok">Output</span><div className="f1" /><b>{fmtTokens(summary.outputTokens)}</b></div>
                <div className="list-row" style={{ padding: '6px 0' }}><span className="tag info">Cached</span><div className="f1" /><b>{fmtTokens(summary.cachedTokens)}</b></div>
              </div>
            </div>
          </Card>
          <Card title="额度与月度预算">
            {quotaGrants.map((q: any) => (
              <div key={q.id} className="mb12">
                <div className="sub mb8">{q.productName}（剩 {fmtTokens(q.remainingTokens)}）</div>
                <ProgressBar value={q.totalTokens ? q.usedTokens / q.totalTokens : 0} />
              </div>
            ))}
            <div className="sub mb8">本月预算 {yuan(tenant?.monthlyBudget)}</div>
            <ProgressBar value={budgetPct} cls={budgetPct > 0.8 ? 'warn' : 'ok'} />
          </Card>
        </div>
      </div>
    </>
  );
}

/* ==================== 账单与充值 ==================== */
export function EntBillPage({ notify, liveTick }: PageProps) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'bill' | 'detail' | 'recon' | 'invoice' | 'flow'>('bill');
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [rcForm, setRcForm] = useState({ amount: 50000, payMethod: '对公转账', remark: '2027 Q1 算力预算' });
  const [invOpen, setInvOpen] = useState(false);
  const [invForm, setInvForm] = useState({ billId: '', invoiceType: '增值税专用发票', title: '国信证券股份有限公司', taxNo: '91440300192235XXXX', email: 'finance@guosen.com.cn' });

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/v1/enterprise/billing');
      setData(res);
      if (res.bills?.[0] && !invForm.billId) {
        setInvForm(f => ({ ...f, billId: res.bills[0].id }));
      }
    } catch (e: any) { notify(e.message, 'err'); }
  }, [notify]);

  useEffect(() => { load(); }, [load, liveTick]);

  const payBill = async (id: string) => {
    try { await apiFetch(`/api/v1/enterprise/bills/${id}/pay`, { method: 'POST' }); notify('账单已支付并写入不可变账本', 'ok'); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const submitRecharge = async () => {
    try { await apiFetch('/api/v1/enterprise/recharge', { method: 'POST', body: JSON.stringify(rcForm) }); notify(`充值 ${yuan(rcForm.amount)} 已入账`, 'ok'); setRechargeOpen(false); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  const submitInvoice = async () => {
    try { await apiFetch('/api/v1/enterprise/invoices', { method: 'POST', body: JSON.stringify(invForm) }); notify('发票申请已提交', 'ok'); setInvOpen(false); load(); }
    catch (e: any) { notify(e.message, 'err'); }
  };

  if (!data) return <div className="empty">加载账单与账本…</div>;
  const tenant = data.tenant || {};
  const remainingQuotaToken = data.remainingQuotaToken;
  const bills: any[] = Array.isArray(data.bills) ? data.bills : [];
  const usageDetails: any[] = Array.isArray(data.usageDetails) ? data.usageDetails : [];
  const reconciliation = data.reconciliation || null;
  const invoices: any[] = Array.isArray(data.invoices) ? data.invoices : [];
  const ledger: any[] = Array.isArray(data.ledger) ? data.ledger : [];

  return (
    <>
      <div className="page-head">
        <div>
          <div className="ph-t">账单与充值</div>
          <div className="ph-d">账单、费用明细、三方对账（请求日志 / Usage / 账单）与不可变账务流水；现金余额与 Token 额度独立分账</div>
        </div>
        <div className="ph-a"><button className="btn pri" onClick={() => setRechargeOpen(true)}>＋ 账户充值</button></div>
      </div>

      <div className="kpi-grid mb16">
        <KpiCard label="账户可用余额" value={yuan(tenant?.cashAvailable)} />
        <KpiCard label="冻结金额" value={yuan(tenant?.cashFrozen)} />
        <KpiCard label="剩余 Token 额度" value={fmtTokens(remainingQuotaToken)} unit="Token" extra="独立于现金余额" />
        <KpiCard label="三方对账状态" value={reconciliation?.consistent ? '完全一致' : '存在差异'} extra={`差异 ${reconciliation?.diffCount ?? 0} 条`} />
      </div>

      <div className="tabs">
        <button className={tab === 'bill' ? 'on' : ''} onClick={() => setTab('bill')}>账单列表</button>
        <button className={tab === 'detail' ? 'on' : ''} onClick={() => setTab('detail')}>费用明细<span className="cnt">{usageDetails.length}</span></button>
        <button className={tab === 'recon' ? 'on' : ''} onClick={() => setTab('recon')}>三方对账中心</button>
        <button className={tab === 'invoice' ? 'on' : ''} onClick={() => setTab('invoice')}>发票管理</button>
        <button className={tab === 'flow' ? 'on' : ''} onClick={() => setTab('flow')}>不可变账户流水<span className="cnt">{ledger.length}</span></button>
      </div>

      {tab === 'bill' && (
        <Card noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>账单号</th><th>账期</th><th>类型</th><th className="num">Input</th><th className="num">Output</th><th className="num">Cached</th><th className="num">应付金额</th><th>出账日</th><th>状态</th><th className="act">操作</th></tr></thead>
              <tbody>
                {bills.map((b: any) => (
                  <tr key={b.id}>
                    <td className="mono">{b.id}</td><td>{b.period}</td><td>{b.type}</td>
                    <td className="num">{fmtTokens(b.inputTokens)}</td><td className="num">{fmtTokens(b.outputTokens)}</td><td className="num">{fmtTokens(b.cachedTokens)}</td>
                    <td className="num"><b>{yuan(b.amount)}</b></td><td>{b.date}</td><td><StatusTag status={b.status} /></td>
                    <td className="act">
                      {b.status === 'unpaid' && <button className="link" onClick={() => payBill(b.id)}>立即支付</button>}
                      <button className="link" onClick={() => setTab('recon')}>对账</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'detail' && (
        <Card title="请求级计量计费明细" desc="三口径分离：模型实际用量 / 客户计费用量 / 平台成本用量" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>请求 ID</th><th>时间</th><th>商品 / 模型</th><th className="num">模型用量</th><th className="num">计费用量</th><th className="num">价格版本</th><th className="num">客户费用</th><th className="num">内部成本</th></tr></thead>
              <tbody>
                {usageDetails.map((u: any) => (
                  <tr key={u.id}>
                    <td className="mono">{u.requestId}{u.isAdjustment && <span className="tag warn" style={{ marginLeft: 6 }}>冲正</span>}</td>
                    <td className="mono sub">{u.createdAt}</td>
                    <td>{u.productName} · <span className="sub">{u.modelName}</span></td>
                    <td className="num">{fmt(u.modelUsage)}</td>
                    <td className="num">{fmt(u.billableUsage)}</td>
                    <td className="num mono sub">{u.priceVersionId}</td>
                    <td className="num"><b>{yuan(u.billableAmount)}</b></td>
                    <td className="num sub">{yuan(u.costAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'recon' && reconciliation && (
        <Card title="三方实时对账中心" desc="自动比对推理网关请求日志、用量记录与计费明细">
          <AlertBar type={reconciliation.consistent ? 'ok' : 'err'}>
            <b>实时对账结论：{reconciliation.consistent ? '三方完全一致' : '发现差异'}</b> · 请求日志 {reconciliation.requestCount} 条 · 用量记录 {reconciliation.usageCount} 条 · 差异 {reconciliation.diffCount} 条
          </AlertBar>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>核对项</th><th className="num">请求日志</th><th className="num">用量流水</th><th className="num">账单计费</th><th className="num">差异</th><th>结论</th></tr></thead>
              <tbody>
                {(reconciliation.rows || []).map((row: any) => (
                  <tr key={row.item}>
                    <td className="cell-main">{row.item}</td>
                    <td className="num">{fmt(row.reqLog)}</td>
                    <td className="num">{fmt(row.usageLog)}</td>
                    <td className="num">{typeof row.billLog === 'number' ? fmt(row.billLog) : row.billLog}</td>
                    <td className="num">{row.diff}</td>
                    <td><StatusTag status={row.ok ? 'success' : 'err'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'invoice' && (
        <Card title="发票管理" actions={<button className="btn pri sm" onClick={() => setInvOpen(true)}>＋ 申请发票</button>} noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>申请单号</th><th>关联账单</th><th className="num">金额</th><th>发票类型</th><th>抬头</th><th>申请时间</th><th>状态</th></tr></thead>
              <tbody>
                {invoices.map((inv: any) => (
                  <tr key={inv.id}>
                    <td className="mono">{inv.id}</td><td className="mono">{inv.billId}</td>
                    <td className="num">{yuan(inv.amount)}</td><td>{inv.invoiceType}</td><td>{inv.title}</td>
                    <td>{inv.appliedAt}</td><td><StatusTag status={inv.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'flow' && (
        <Card title="不可变账户账本流水" desc="所有现金余额与 Token 额度变动均生成防篡改哈希摘要" noPad>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th>时间</th><th>类型</th><th>说明</th><th className="num">现金变动</th><th className="num">Token 额度变动</th><th className="num">现金余额</th><th>关联单据</th><th>防篡改摘要</th></tr></thead>
              <tbody>
                {ledger.map((l: any) => (
                  <tr key={l.id}>
                    <td className="mono sub">{l.time}</td>
                    <td><span className="tag brand">{l.type}</span></td>
                    <td>{l.description}</td>
                    <td className="num" style={{ color: l.cashDelta > 0 ? 'var(--ok)' : l.cashDelta < 0 ? 'var(--err)' : undefined }}>{l.cashDelta ? (l.cashDelta > 0 ? '+' : '') + yuan(l.cashDelta) : '-'}</td>
                    <td className="num">{l.quotaDelta ? (l.quotaDelta > 0 ? '+' : '') + fmtTokens(l.quotaDelta) : '-'}</td>
                    <td className="num">{yuan(l.cashBalance)}</td>
                    <td className="mono sub">{l.referenceId}</td>
                    <td className="mono sub">{l.immutableRef}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={rechargeOpen} title="企业账户充值" size="sm" onClose={() => setRechargeOpen(false)}
        footer={<><button className="btn" onClick={() => setRechargeOpen(false)}>取消</button><button className="btn pri" onClick={submitRecharge}>确认入账</button></>}>
        <div className="form-grid">
          <Field label="充值金额（元）" req><input className="inp w-full" type="number" value={rcForm.amount} onChange={e => setRcForm({ ...rcForm, amount: Number(e.target.value) })} /></Field>
          <Field label="支付方式"><select className="sel w-full" value={rcForm.payMethod} onChange={e => setRcForm({ ...rcForm, payMethod: e.target.value })}><option>对公转账</option><option>线上支付</option></select></Field>
          <Field label="备注"><input className="inp w-full" value={rcForm.remark} onChange={e => setRcForm({ ...rcForm, remark: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={invOpen} title="申请增值税发票" size="sm" onClose={() => setInvOpen(false)}
        footer={<><button className="btn" onClick={() => setInvOpen(false)}>取消</button><button className="btn pri" onClick={submitInvoice}>提交申请</button></>}>
        <div className="form-grid">
          <Field label="关联账单" req>
            <select className="sel w-full" value={invForm.billId} onChange={e => setInvForm({ ...invForm, billId: e.target.value })}>
              {bills.map((b: any) => <option key={b.id} value={b.id}>{b.id} · {yuan(b.amount)}</option>)}
            </select>
          </Field>
          <Field label="发票抬头" req><input className="inp w-full" value={invForm.title} onChange={e => setInvForm({ ...invForm, title: e.target.value })} /></Field>
          <Field label="税号"><input className="inp w-full mono" value={invForm.taxNo} onChange={e => setInvForm({ ...invForm, taxNo: e.target.value })} /></Field>
          <Field label="接收邮箱"><input className="inp w-full" value={invForm.email} onChange={e => setInvForm({ ...invForm, email: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}
