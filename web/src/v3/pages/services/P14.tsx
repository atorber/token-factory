import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import { deptOfRequest, parseMs, useV3Store } from '../../mock';
import type { RequestRecord } from '../../mock';
import {
  canAccessPath, canTrialService, deptScopeIds, filterRequestsForIdentity, scopeHint,
} from '../../permissions';
import {
  AlertBar, Drawer, EmptyState, FilterBar, KeyValue, PageHeader, Pagination, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt, fmtMs, fmtPercent, fmtTokens } from '../../format';
import {
  POLICY_LABELS, copyText, fmtDateTime, requestStatusMeta,
} from './shared';

const STATUS_FILTERS = [
  { value: 'all', label: '全部结果' },
  { value: 'success', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'rejected', label: '已拒绝' },
  { value: 'running', label: '执行中' },
  { value: 'sample', label: '汇总样本' },
];

function parseDayStart(day: string): number | null {
  if (!day) return null;
  const ms = Date.parse(`${day}T00:00:00+08:00`);
  return Number.isFinite(ms) ? ms : null;
}

function parseDayEnd(day: string): number | null {
  if (!day) return null;
  const ms = Date.parse(`${day}T23:59:59.999+08:00`);
  return Number.isFinite(ms) ? ms : null;
}

function isSampleReq(r: RequestRecord): boolean {
  return !!r.isSample || !!r.inAggregate;
}

function resultToneFromRequest(r: RequestRecord): 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost' {
  const meta = requestStatusMeta(r);
  return meta.tone;
}

function RequestDetailDrawer({
  requestId, onClose, navigate, notify,
}: {
  requestId: string; onClose: () => void;
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
}) {
  const { state, identity } = useV3Store();
  const [copied, setCopied] = useState(false);
  const visibleAll = filterRequestsForIdentity(state, identity, state.requests);
  const r = visibleAll.find((x) => x.id === requestId) || null;
  useEffect(() => { setCopied(false); }, [requestId]);
  if (!r) return null;

  const meta = requestStatusMeta(r);
  const dept = deptOfRequest(r, state.apps);
  const svc = state.services.find((s) => s.id === r.serviceId);
  const line = r.lineId ? state.lines.find((l) => l.id === r.lineId) : null;
  const sameKey = (x: RequestRecord) => x.serviceId === r.serviceId && x.requestNo === r.requestNo && (x.appId || '') === (r.appId || '');
  const dupCount = visibleAll.filter(sameKey).length;
  const duplicated = !!r.deduplicated || dupCount > 1;
  const canViewService = canTrialService(state, identity, r.serviceId);
  const canViewLine = canAccessPath(state, identity, '/production-line/lines');
  const hitRate = r.inputTokens > 0 ? r.hitTokens / r.inputTokens : null;
  const isRejected = r.status === 'rejected';
  const isSample = isSampleReq(r);
  const usageText = (n: number, known: boolean) => {
    if (isRejected) return '无用量';
    if (!known) return '待核对';
    return isSample ? `${fmtTokens(n)}（${fmtInt(n)}）` : fmtInt(n);
  };
  const dedupKeyText = r.appId
    ? `历史兼容调用 + ${r.requestNo}（按部门 ${dept} 归属）`
    : `服务 ${r.serviceId} + ${r.requestNo}`;

  const doCopyTrace = async () => {
    const ok = await copyText(r.traceId);
    if (ok) {
      setCopied(true);
      notify(`追踪号 ${r.traceId} 已复制`, 'ok');
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      notify('复制失败，请手动选择追踪号复制', 'warn');
    }
  };

  return (
    <Drawer
      open
      title={<span>请求详情 <Tag tone={meta.tone} dot>{meta.label}</Tag></span>}
      subtitle={<span>请求号 <code className="v3-code">{r.requestNo}</code> · 请求 ID {r.id} · 部门 {dept}</span>}
      onClose={onClose}
      width={760}
      testId="request-detail-drawer"
      footer={(
        <>
          <button className="v3-btn ghost" onClick={onClose}>关闭</button>
          {canViewService ? (
            <button className="v3-btn ghost" data-testid="btn-open-service" onClick={() => navigate(`/services/bindings?id=${encodeURIComponent(r.serviceId)}`)}>
              查看模型服务 {r.serviceId}
            </button>
          ) : (
            <span className="v3-muted v3-small svc-footer-note">该服务未授权，不提供跳转</span>
          )}
          {r.lineId && canViewLine && (
            <button className="v3-btn ghost" data-testid="btn-open-line" onClick={() => navigate(`/production-line/lines?id=${encodeURIComponent(r.lineId!)}`)}>
              查看产线 {r.lineId}
            </button>
          )}
          <button
            className="v3-btn ghost"
            data-testid="btn-open-usage"
            onClick={() => navigate(`/analytics/usage?service=${encodeURIComponent(r.serviceId)}&dept=${encodeURIComponent(dept)}`)}
          >
            查看用量
          </button>
          <button className="v3-btn primary" data-testid="btn-copy-trace" onClick={doCopyTrace}>
            <Icon name="copy" size={14} /> {copied ? '已复制追踪号' : '复制追踪号'}
          </button>
        </>
      )}
    >
      {isSample && (
        <div className="v3-mb-12">
          <AlertBar tone="info">{r.sampleMeta || '昨日汇总样本：已计入昨日汇总，不重复计量。'}</AlertBar>
        </div>
      )}
      {isRejected && (
        <div className="v3-mb-12" data-testid="request-rejected-note">
          <AlertBar tone="err">
            入口拒绝事件：<strong>{r.rejectCode || 'REJECTED'}</strong> · {r.rejectReason || '请求被拒绝'}。无用量，不计入成功率分母。
          </AlertBar>
        </div>
      )}
      {!isRejected && r.status === 'failed' && (
        <div className="v3-mb-12">
          <AlertBar tone="warn">
            执行失败{r.streamingInterrupted ? '（流式中断）' : ''}：{r.error || '请求执行失败'}；保留实际已产生用量。
          </AlertBar>
        </div>
      )}
      {!isRejected && (r.status === 'running' || r.status === 'accepted') && (
        <div className="v3-mb-12">
          <AlertBar tone="info">请求执行中：尚未结束，成功/失败计数待完成后确认。</AlertBar>
        </div>
      )}

      <div className="svc-detail-section">
        <div className="svc-section-title">基本信息</div>
        <KeyValue
          cols={2}
          items={[
            { label: '请求 ID / 请求号', value: <span><span className="v3-mono">{r.id}</span> · <span className="v3-mono">{r.requestNo}</span></span> },
            { label: '追踪号', value: <span className="v3-mono">{r.traceId}</span> },
            { label: '状态', value: <Tag tone={meta.tone} dot>{meta.label}</Tag> },
            { label: '时间', value: fmtDateTime(r.timestamp) },
            { label: '部门', value: <strong>{dept}</strong> },
            {
              label: '模型服务',
              value: canViewService
                ? <button className="v3-link" onClick={() => navigate(`/services/bindings?id=${encodeURIComponent(r.serviceId)}`)}>{svc ? `${svc.id} ${svc.callId}` : r.serviceId}</button>
                : `${r.serviceId}（当前未授权）`,
            },
            {
              label: '策略版本',
              value: r.policyVersion
                ? `v${r.policyVersion} · ${POLICY_LABELS[(r.policyType || 'capacity') as keyof typeof POLICY_LABELS] || r.policyType}`
                : '—（未进入路由）',
            },
            { label: '记录类型', value: isSample ? '昨日汇总样本（已计入汇总）' : '逐条请求记录' },
            {
              label: '同请求号去重',
              value: duplicated
                ? <span><Tag tone="warn">同请求号重复（仅计量一次）</Tag><div className="v3-small v3-muted v3-mt-4">去重键 {dedupKeyText}</div></span>
                : <span><Tag tone="ghost">唯一请求号</Tag><div className="v3-small v3-muted v3-mt-4">去重键 {dedupKeyText}，未发现重复</div></span>,
            },
          ]}
        />
      </div>

      <div className="svc-detail-section">
        <div className="svc-section-title">鉴权与路由依据</div>
        <KeyValue
          cols={2}
          items={[
            { label: '鉴权 / 校验结果', value: r.authInfo || '—' },
            { label: '限流 / 调度校验', value: r.throttleInfo || '—' },
            { label: '策略类型', value: r.policyType ? `${POLICY_LABELS[r.policyType] || r.policyType}${r.policyVersion ? ` · v${r.policyVersion}` : ''}` : '—' },
            { label: '流式请求', value: r.streaming ? (r.streamingInterrupted ? '流式（中断）' : '是') : '否' },
          ]}
        />
      </div>

      <div className="svc-detail-section">
        <div className="svc-section-title">路由与执行</div>
        <KeyValue
          cols={2}
          items={[
            { label: '部门', value: <strong>{dept}</strong> },
            {
              label: '实际产线',
              value: r.lineId
                ? (canViewLine
                  ? <button className="v3-link" onClick={() => navigate(`/production-line/lines?id=${encodeURIComponent(r.lineId!)}`)}>{r.lineId}{line ? ` · ${line.name}` : ''} <Icon name="arrow-right" size={13} /></button>
                  : `${r.lineId}${line ? ` · ${line.name}` : ''}`)
                : '—（未路由）',
            },
            { label: '端点', value: r.endpointUrl ? <span className="v3-mono">{r.endpointUrl}</span> : (r.endpointId || '—') },
            { label: '路由依据', value: r.routeBasis || '—' },
            { label: '耗时', value: isRejected ? '—（未执行）' : fmtMs(r.durationMs) },
            { label: '首 Token 时延', value: r.firstTokenLatencyMs === null || r.firstTokenLatencyMs === undefined ? '—' : fmtMs(r.firstTokenLatencyMs) },
          ]}
        />
      </div>

      <div className="svc-detail-section">
        <div className="svc-section-title">错误原因</div>
        {isRejected || r.error || r.rejectCode ? (
          <KeyValue
            cols={2}
            items={[
              ...(r.rejectCode ? [{ label: '拒绝码', value: <Tag tone="warn">{r.rejectCode}</Tag> }] : []),
              { label: '原因', value: r.rejectReason || r.error || '—' },
            ]}
          />
        ) : (
          <div className="v3-muted v3-small">无错误（请求正常完成{isSample ? '；汇总样本含汇总失败数，见说明' : ''}）。</div>
        )}
      </div>

      <div className="svc-detail-section">
        <div className="svc-section-title">用量</div>
        {isRejected ? (
          <div className="svc-result-fail">
            <AlertBar tone="warn">拒绝事件无用量（usageKnown = false），不计入成功率分母；仅在请求记录中保留拒绝原因。</AlertBar>
          </div>
        ) : !r.usageKnown ? (
          <AlertBar tone="warn">用量未知：显示“待核对”，不纳入命中率/产量统计。</AlertBar>
        ) : (
          <>
            <KeyValue
              cols={3}
              items={[
                { label: '输入 Token', value: <span className="v3-num">{usageText(r.inputTokens, r.usageKnown)}</span> },
                { label: '命中 Token（含在输入内）', value: <span className="v3-num">{usageText(r.hitTokens, r.usageKnown)}</span> },
                { label: '输出 Token', value: <span className="v3-num">{usageText(r.outputTokens, r.usageKnown)}</span> },
                { label: '产量（输入+输出）', value: <span className="v3-num"><strong>{usageText(r.inputTokens + r.outputTokens, r.usageKnown)}</strong></span> },
                {
                  label: '命中率',
                  value: r.inputTokens > 0 ? fmtPercent(hitRate, 1) : <span className="v3-muted">—（零输入无样本）</span>,
                },
                { label: '用量状态', value: r.usageKnown ? '已知' : '待核对' },
              ]}
            />
            {isSample && (
              <div className="v3-help v3-mt-8">汇总样本数值为昨日该部门×服务的汇总底稿，已计入昨日汇总；不重复计量。新增直连体验请求逐条可查。</div>
            )}
          </>
        )}
      </div>

      <div className="svc-detail-section">
        <div className="svc-section-title">隐私与脱敏</div>
        <AlertBar tone="info">
          原始提示词与接入凭据已隐藏，不在此展示请求正文或凭据值；仅保留脱敏元数据（部门、路由依据、端点、用量与追踪号）。
        </AlertBar>
      </div>
    </Drawer>
  );
}

export function RequestsPage({ navigate, notify, query }: PageProps) {
  const { state, identity } = useV3Store();

  const visibleAll = useMemo(() => filterRequestsForIdentity(state, identity, state.requests), [state, identity]);
  const scopeDepts = useMemo(() => deptScopeIds(state, identity), [state, identity]);
  const deptOf = (r: RequestRecord) => deptOfRequest(r, state.apps);

  const queryId = query.get('id') || '';
  const queryRequest = query.get('request') || '';
  const queryService = query.get('service') || query.get('serviceId') || '';
  const queryDept = (query.get('dept') || '').trim();
  const queryLine = query.get('line') || query.get('lineId') || '';
  const queryNo = query.get('requestNo') || '';
  const queryStatusRaw = query.get('status') || 'all';
  const queryFrom = query.get('from') || '';
  const queryTo = query.get('to') || '';

  const deptOptions = useMemo(() => {
    const set = new Set<string>();
    if (scopeDepts) scopeDepts.forEach((d) => set.add(d));
    else {
      for (const r of visibleAll) set.add(deptOf(r));
      for (const d of ['平台演示', '客服部', '产品部', '办公室']) set.add(d);
    }
    return Array.from(set).filter(Boolean);
  }, [visibleAll, scopeDepts, state.apps]);

  const serviceOptions = useMemo(() => {
    if (identity === 'operator') return state.services;
    const ids = Array.from(new Set(visibleAll.map((r) => r.serviceId))).filter((id) => state.services.some((s) => s.id === id));
    return state.services.filter((s) => ids.includes(s.id));
  }, [state, identity, visibleAll]);

  const lineOptions = useMemo(() => {
    if (identity === 'operator') return state.lines;
    const ids = new Set(visibleAll.map((r) => r.lineId).filter(Boolean) as string[]);
    return state.lines.filter((l) => ids.has(l.id));
  }, [state, identity, visibleAll]);

  const initDept = () => {
    if (!queryDept) return '';
    if (scopeDepts && !scopeDepts.includes(queryDept)) return '';
    return deptOptions.includes(queryDept) ? queryDept : '';
  };
  const initService = () => {
    if (!queryService) return '';
    if (identity === 'operator') return state.services.some((s) => s.id === queryService) ? queryService : '';
    return visibleAll.some((r) => r.serviceId === queryService) ? queryService : '';
  };
  const initLine = () => {
    if (!queryLine) return '';
    if (identity === 'operator') return state.lines.some((l) => l.id === queryLine) ? queryLine : '';
    return visibleAll.some((r) => r.lineId === queryLine) ? queryLine : '';
  };
  const initStatus = () => (STATUS_FILTERS.some((s) => s.value === queryStatusRaw) ? queryStatusRaw : 'all');
  const findVisibleRequest = (key: string) => {
    if (!key) return null;
    return visibleAll.find((r) => r.id === key) || visibleAll.find((r) => r.requestNo === key) || null;
  };
  const initDetail = () => {
    const found = findVisibleRequest(queryId) || findVisibleRequest(queryRequest);
    return found ? found.id : null;
  };
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;

  const [search, setSearch] = useState(queryNo);
  const [keyword, setKeyword] = useState('');
  const [deptFilter, setDeptFilter] = useState(initDept);
  const [serviceId, setServiceId] = useState(initService);
  const [lineId, setLineId] = useState(initLine);
  const [statusFilter, setStatusFilter] = useState(initStatus);
  const [fromDate, setFromDate] = useState(dateRe.test(queryFrom) ? queryFrom : '');
  const [toDate, setToDate] = useState(dateRe.test(queryTo) ? queryTo : '');
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(initDetail);
  const notifiedRef = useRef('');
  const queryRef = useRef(false);

  // query 传入的对象不存在 / 超出权限 / 其他部门时给出受限说明
  useEffect(() => {
    if (queryRef.current) return;
    queryRef.current = true;
    const deptText = (scopeDepts && scopeDepts.length) ? scopeDepts.join('、') : '本部门';
    if (identity === 'appowner') {
      if (queryDept && scopeDepts && !scopeDepts.includes(queryDept)) {
        notify(`已按权限过滤：仅可查看${deptText}的请求记录，其他部门请求不可见。`, 'warn');
        return;
      }
      const key = queryId || queryRequest;
      if (key && !findVisibleRequest(key)) {
        const exists = state.requests.some((r) => r.id === key || r.requestNo === key);
        notify(exists
          ? `无权查看请求 ${key}（不属于${deptText}），已返回本部门请求列表。`
          : `未找到请求 ${key}（可能已重置或尚未创建），已返回列表。`, 'warn');
      }
      return;
    }
    const key = queryId || queryRequest;
    if (key && !findVisibleRequest(key) && !state.requests.some((r) => r.id === key || r.requestNo === key)) {
      notify(`未找到请求 ${key}（可能已重置或尚未创建），已返回请求列表。`, 'warn');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, query, scopeDepts, notify]);

  // 权限/重置变化导致打开中的详情消失时关闭说明
  useEffect(() => {
    if (!detailId) return;
    if (visibleAll.some((r) => r.id === detailId)) return;
    const key = `close-request-${detailId}`;
    if (notifiedRef.current !== key) {
      notifiedRef.current = key;
      notify(`请求 ${detailId} 已不存在或不可查看（可能已重置或超出权限范围），已返回列表。`, 'warn');
    }
    setDetailId(null);
  }, [detailId, visibleAll, notify]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const kw = keyword.trim().toLowerCase();
    const fromMs = parseDayStart(fromDate);
    const toMs = parseDayEnd(toDate);
    return visibleAll
      .filter((r) => {
        if (deptFilter && deptOf(r) !== deptFilter) return false;
        if (serviceId && r.serviceId !== serviceId) return false;
        if (lineId && r.lineId !== lineId) return false;
        if (q && ![r.requestNo, r.id, r.traceId].some((x) => (x || '').toLowerCase().includes(q))) return false;
        if (kw) {
          const svc = state.services.find((s) => s.id === r.serviceId);
          const hay = [r.requestNo, r.id, r.traceId, deptOf(r), r.serviceId, svc?.callId || '', svc?.displayName || '', r.lineId || '', r.rejectCode || '', r.rejectReason || '', r.error || '']
            .join(' ').toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        const sample = isSampleReq(r);
        if (statusFilter === 'sample') {
          if (!sample) return false;
        } else if (statusFilter !== 'all') {
          if (sample) return false;
          if (statusFilter === 'success' && r.status !== 'success') return false;
          if (statusFilter === 'failed' && r.status !== 'failed') return false;
          if (statusFilter === 'rejected' && r.status !== 'rejected') return false;
          if (statusFilter === 'running' && !(r.status === 'running' || r.status === 'accepted')) return false;
        }
        if (fromMs !== null || toMs !== null) {
          const ts = parseMs(r.timestamp);
          if (fromMs !== null && ts < fromMs) return false;
          if (toMs !== null && ts > toMs) return false;
        }
        return true;
      })
      .sort((a, b) => parseMs(b.timestamp) - parseMs(a.timestamp) || b.id.localeCompare(a.id));
  }, [visibleAll, search, keyword, deptFilter, serviceId, lineId, statusFilter, fromDate, toDate, state.services, state.apps]);

  useEffect(() => { setPage(1); }, [search, keyword, deptFilter, serviceId, lineId, statusFilter, fromDate, toDate]);

  const stats = useMemo(() => {
    const real = filtered.filter((r) => !isSampleReq(r));
    const sampleCount = filtered.length - real.length;
    let success = 0, failed = 0, rejected = 0, running = 0, unknown = 0;
    let input = 0, hit = 0, output = 0;
    for (const r of real) {
      if (r.status === 'rejected') { rejected += 1; continue; }
      if (r.status === 'running' || r.status === 'accepted') { running += 1; continue; }
      if (r.status === 'success') success += 1; else failed += 1;
      if (r.usageKnown) { input += r.inputTokens; hit += r.hitTokens; output += r.outputTokens; } else unknown += 1;
    }
    const accepted = success + failed;
    return {
      accepted, success, failed, rejected, running, unknown, input, hit, output, total: input + output,
      hitRate: input > 0 ? hit / input : null,
      successRate: accepted > 0 ? success / accepted : null,
      sampleCount,
    };
  }, [filtered]);

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const curPage = Math.min(page, totalPages);
  const rows = filtered.slice((curPage - 1) * pageSize, curPage * pageSize);
  const hasFilter = !!search.trim() || !!keyword.trim() || !!deptFilter || !!serviceId || !!lineId || statusFilter !== 'all' || !!fromDate || !!toDate;
  const clearFilters = () => {
    setSearch(''); setKeyword(''); setDeptFilter(''); setServiceId(''); setLineId(''); setStatusFilter('all'); setFromDate(''); setToDate('');
  };
  const scrollTop = () => {
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { /* noop */ }
  };
  const deptRoleText = (scopeDepts && scopeDepts.length) ? scopeDepts.join('、') : '客服部';

  return (
    <div className="v3-page svc-page" data-testid="page-P14">
      <PageHeader
        title="请求记录"
        subtitle={<span>按请求号、部门、服务、产线、结果与时间窗查询网关请求；详情展示部门、鉴权/路由依据、端点、错误原因、用量与追踪号；原始提示词与接入凭据已隐藏。模拟数据。</span>}
        actions={(
          <>
            {identity === 'appowner' && <Tag tone="info">部门负责人视图 · 仅{deptRoleText}</Tag>}
            {identity === 'operator' && <Tag tone="ghost">含昨日汇总样本</Tag>}
          </>
        )}
      />

      {identity === 'appowner' && (
        <div className="v3-mb-12">
          <AlertBar tone="info">
            当前身份：部门负责人（{deptRoleText} · 林晓）。仅可见本部门的请求记录；即使地址栏传入其他部门也会被过滤，不泄露其他部门数据；可查看本部门请求与用量。{scopeHint(identity, state)}
          </AlertBar>
        </div>
      )}

      <FilterBar
        actions={(
          <>
            {hasFilter && (
              <button className="v3-btn ghost sm" data-testid="btn-clear-request-filters" onClick={clearFilters}>清除筛选</button>
            )}
            <span className="v3-muted v3-small">共 {filtered.length} 条</span>
          </>
        )}
      >
        <input
          className="v3-input"
          data-testid="request-search"
          placeholder="请求号 / 请求 ID / 追踪号"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <input
          className="v3-input"
          data-testid="request-keyword"
          placeholder="关键词（部门/服务/产线/拒绝原因）"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
        <select className="v3-select" data-testid="request-filter-dept" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
          <option value="">全部部门</option>
          {deptOptions.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select className="v3-select" data-testid="request-filter-service" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
          <option value="">全部服务</option>
          {serviceOptions.map((s) => <option key={s.id} value={s.id}>{s.id} · {s.callId}</option>)}
        </select>
        <select className="v3-select" data-testid="request-line-filter" value={lineId} onChange={(e) => setLineId(e.target.value)}>
          <option value="">全部产线</option>
          {lineOptions.map((l) => <option key={l.id} value={l.id}>{l.id} · {l.name}</option>)}
        </select>
        <select className="v3-select" data-testid="request-status-filter" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <span className="svc-date-group">
          <input type="date" className="v3-input" aria-label="开始日期" data-testid="request-from-date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <span className="v3-muted">—</span>
          <input type="date" className="v3-input" aria-label="结束日期" data-testid="request-to-date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        </span>
      </FilterBar>

      <div className="svc-stat-strip v3-mb-12" data-testid="request-stats">
        <div className="svc-stat"><span>受理结束</span><strong className="v3-num">{fmtInt(stats.accepted)}</strong></div>
        <div className="svc-stat"><span>成功</span><strong className="v3-num v3-text-ok">{fmtInt(stats.success)}</strong></div>
        <div className="svc-stat"><span>失败</span><strong className="v3-num v3-text-err">{fmtInt(stats.failed)}</strong></div>
        <div className="svc-stat"><span>已拒绝（不计分母）</span><strong className="v3-num v3-text-warn">{fmtInt(stats.rejected)}</strong></div>
        <div className="svc-stat"><span>执行中</span><strong className="v3-num">{fmtInt(stats.running)}</strong></div>
        <div className="svc-stat"><span>成功率</span><strong className="v3-num">{stats.successRate === null ? '—' : fmtPercent(stats.successRate, 2)}</strong></div>
        <div className="svc-stat"><span>命中率</span><strong className="v3-num">{stats.hitRate === null ? '—' : fmtPercent(stats.hitRate, 1)}</strong></div>
        <div className="svc-stat"><span>输入 / 命中 / 输出</span><strong className="v3-num">{fmtTokens(stats.input)} / {fmtTokens(stats.hit)} / {fmtTokens(stats.output)}</strong></div>
        <div className="svc-stat"><span>总产量</span><strong className="v3-num">{fmtTokens(stats.total)}</strong></div>
        <div className="svc-stat"><span>汇总样本</span><strong className="v3-num">{fmtInt(stats.sampleCount)} <span className="v3-small v3-muted">已计入汇总</span></strong></div>
      </div>
      {(stats.hitRate === null && stats.input === 0) && (
        <div className="v3-small v3-muted v3-mb-8">命中率说明：当前筛选结果输入为 0（零输入无样本），命中率显示“—”，不按 0 处理。</div>
      )}
      {stats.rejected > 0 && (
        <div className="v3-small v3-muted v3-mb-8">拒绝事件无用量、不计入成功率分母（成功率 = 成功 ÷ 已结束受理）。</div>
      )}

      <div className="v3-card">
        <div className="v3-card-b np">
          {visibleAll.length === 0 ? (
            <EmptyState
              icon="list"
              title="暂无请求记录"
              desc={identity === 'appowner'
                ? '本部门尚无请求记录；可在“模型服务 → 在线体验”直接发送一次模拟调用后回到本页查看。'
                : '尚无网关请求记录；在模型服务“在线体验”中发送模拟调用后，请求会立即出现在这里。'}
              action={(
                <button className="v3-btn primary" onClick={() => navigate('/services/bindings')}>
                  前往模型服务
                </button>
              )}
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合筛选条件的请求记录"
              desc="当前请求号、部门、服务、产线、结果或时间窗条件未匹配到记录，可清除条件查看全部。"
              action={<button className="v3-btn" data-testid="btn-empty-clear-filters" onClick={clearFilters}>清除筛选</button>}
            />
          ) : (
            <>
              <div className="svc-table-wrap">
                <table className="v3-table svc-request-table">
                  <thead>
                    <tr>
                      <th>请求号 / 时间</th>
                      <th>部门</th>
                      <th>服务</th>
                      <th>产线</th>
                      <th className="num">输入</th>
                      <th className="num">命中</th>
                      <th className="num">输出</th>
                      <th className="num">耗时</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const meta = requestStatusMeta(r);
                      const sample = isSampleReq(r);
                      const dept = deptOf(r);
                      const svc = state.services.find((x) => x.id === r.serviceId);
                      return (
                        <tr
                          key={r.id}
                          data-testid="request-row"
                          data-request-id={r.id}
                          data-dept={dept}
                          data-service={r.serviceId}
                          className="svc-click-row"
                          onClick={() => setDetailId(r.id)}
                        >
                          <td>
                            <button className="v3-link svc-name-link" onClick={(e) => { e.stopPropagation(); setDetailId(r.id); }}>
                              {r.requestNo}
                            </button>
                            <div className="v3-small v3-muted v3-mono">{r.id} · {r.traceId}</div>
                            <div className="v3-small v3-muted">{fmtDateTime(r.timestamp)}</div>
                          </td>
                          <td><strong>{dept}</strong></td>
                          <td>{r.serviceId}{svc ? ` · ${svc.callId}` : ''}</td>
                          <td>{r.lineId || '—'}</td>
                          <td className="num v3-num" title={sample ? fmtInt(r.inputTokens) : undefined}>{r.status === 'rejected' ? '—' : sample ? fmtTokens(r.inputTokens) : fmtInt(r.inputTokens)}</td>
                          <td className="num v3-num" title={sample ? fmtInt(r.hitTokens) : undefined}>{r.status === 'rejected' ? '—' : sample ? fmtTokens(r.hitTokens) : fmtInt(r.hitTokens)}</td>
                          <td className="num v3-num" title={sample ? fmtInt(r.outputTokens) : undefined}>{r.status === 'rejected' ? '—' : sample ? fmtTokens(r.outputTokens) : fmtInt(r.outputTokens)}</td>
                          <td className="num v3-num">
                            {r.status === 'rejected'
                              ? '—'
                              : r.status === 'running' || r.status === 'accepted'
                                ? '执行中'
                                : sample ? '汇总' : fmtMs(r.durationMs)}
                          </td>
                          <td>
                            <Tag tone={resultToneFromRequest(r)} dot>{meta.label}</Tag>
                            {sample && <div className="v3-small v3-muted">已计入汇总</div>}
                            {r.deduplicated && <div className="v3-small v3-text-warn">同请求号已去重</div>}
                            {r.status === 'rejected' && (
                              <div className="v3-small v3-text-warn" data-testid="request-reject-reason">
                                {r.rejectCode ? `${r.rejectCode}：` : ''}{r.rejectReason || '请求被拒绝'}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="svc-pagination-wrap">
                <Pagination page={curPage} totalPages={totalPages} total={filtered.length} onChange={setPage} />
              </div>
            </>
          )}
        </div>
      </div>

      {detailId && visibleAll.some((r) => r.id === detailId) && (
        <RequestDetailDrawer
          requestId={detailId}
          onClose={() => { setDetailId(null); scrollTop(); }}
          navigate={navigate}
          notify={notify}
        />
      )}
    </div>
  );
}