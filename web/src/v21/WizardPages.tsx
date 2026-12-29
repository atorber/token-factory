// V21-25 首次投建向导（六步）：中心与工厂 → 节点交付 → 接管与环境 →
// 集群与分组 → 模型与产线 → 服务上线。页面只编排步骤与保存对象引用/进度，
// 所有业务对象均通过真实隔离模拟 API 创建；不保存凭据、不自动创建正式合同、
// 返回上一步不撤销已创建资源；跨角色移交通过带 draftId/factoryId/step 的待办链接完成。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { apiFetch, apiV2, ApiError, genIdempotencyKey, getToken } from '../api';
import { AlertBar, Card } from '../components/ui';
import { friendlyError } from './client';

/* ==================== 步骤与元数据 ==================== */
type StepId = 'center_factory' | 'node_delivery' | 'takeover_env' | 'cluster_groups' | 'model_line' | 'service_online';

const STEP_ORDER: StepId[] = ['center_factory', 'node_delivery', 'takeover_env', 'cluster_groups', 'model_line', 'service_online'];

interface StepMeta {
  n: number;
  title: string;
  owner: string;
  goal: string;
  nextAction: string;
}

const STEP_META: Record<StepId, StepMeta> = {
  center_factory: {
    n: 1, title: '中心与工厂', owner: '中心管理员',
    goal: '归属、算力池和首位管理员可查', nextAction: '创建中心并验证连接，再新建工厂、唯一池与首份授权',
  },
  node_delivery: {
    n: 2, title: '节点交付', owner: '计划员 / 节点运维',
    goal: '至少一台完整验收，可继续等待余量', nextAction: '登记交付批次、分批验收节点，系统隔离重复序列号/重复卡/差异机',
  },
  takeover_env: {
    n: 3, title: '接管与环境', owner: '节点运维',
    goal: '所选投建节点均通过注册和自检，失败节点可移出本次选择', nextAction: '按接管模板完成连接核对、Agent 注册与自检',
  },
  cluster_groups: {
    n: 4, title: '集群与分组', owner: '节点运维',
    goal: '调度探测通过，资源组有匹配空卡', nextAction: '创建集群、加入控制面与工作节点，建资源组并分配空卡',
  },
  model_line: {
    n: 5, title: '模型与产线', owner: '模型工程师 / 质量 / 节点运维',
    goal: '预热和联合验收通过，基线有效', nextAction: '创建配方与认证基线，建产线、预热投产并完成联合验收',
  },
  service_online: {
    n: 6, title: '服务上线', owner: '节点运维 / 商务',
    goal: '探测与试调用成功，确认发布，展示首笔追踪号与台账', nextAction: '发布服务接入与路由版本，开通有效权益合同并完成首笔测试调用',
  },
};

const PLAN_START = '2027-01-01T00:00:00Z';
const PLAN_END = '2027-02-01T00:00:00Z';
const CURRENT_FACTORY = 'factory-default';

/* ==================== 引用 / 草稿结构 ==================== */
interface Refs {
  centerId: string;
  factoryId: string;
  deliveryId: string;
  nodeIds: string[];
  deviceIds: string[];
  clusterId: string;
  groupId: string;
  recipeId: string;
  baselineId: string;
  lineId: string;
  lineRevisionId: string;
  placementId: string;
  bindingId: string;
  contractId: string;
  productId: string;
  traceId: string;
}

const EMPTY_REFS: Refs = {
  centerId: '', factoryId: '', deliveryId: '', nodeIds: [], deviceIds: [],
  clusterId: '', groupId: '', recipeId: '', baselineId: '', lineId: '', lineRevisionId: '',
  placementId: '', bindingId: '', contractId: '', productId: '', traceId: '',
};

interface DraftView {
  id: string; factoryId: string; step: StepId; centerId?: string; deliveryId?: string;
  nodeIds?: string[]; deviceIds?: string[]; clusterId?: string; groupId?: string;
  recipeId?: string; baselineId?: string; lineId?: string; lineRevisionId?: string;
  placementId?: string; bindingId?: string; contractId?: string; productId?: string;
  traceId?: string; completedSteps?: string[]; progress?: Record<string, string>;
  verifiedRevisions?: Record<string, number>; revision?: number;
}

interface LastTask { label: string; status: 'ok' | 'err' | 'warn'; at: string; detail?: string }

const idem = () => genIdempotencyKey();
const isStep = (v: string | null | undefined): v is StepId => !!v && (STEP_ORDER as string[]).includes(v);
const fmtTime = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false });
};
const fmtNum = (n: any) => {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('zh-CN') : '—';
};
const fmtDecimal = (v: any, fallback = '—') => {
  if (v === undefined || v === null || v === '') return fallback;
  return String(v);
};

function wizError(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'SCOPE_DENIED': return '当前账号无权执行该操作，请按待办链接移交对应负责人';
      case 'FORBIDDEN': return '当前账号无权执行该操作，请按待办链接移交对应负责人';
      case 'REVISION_CONFLICT': return '对象已被更新，请重新核对对象版本与权限后再提交';
      case 'IDEMPOTENCY_CONFLICT': return '重复提交的参数不一致，请刷新后重试';
      case 'DUPLICATE': return e.message || '对象已存在，请勿重复创建';
      case 'INVALID_ARGUMENT': return e.message || '参数不符合要求';
      case 'CAPACITY_CONFLICT': return '产能冲突，请检查服务窗口与保障规格';
      case 'NOT_ELIGIBLE': return e.message || '供给资格暂不可用';
      case 'SUPPLY_VERSION_STALE': return '供给版本已变化，请重新预览后再提交';
      case 'SELLABLE_ZERO': return '当前供给无可售产能';
      default: return friendlyError(e) || e.message || '操作失败';
    }
  }
  return e instanceof Error ? e.message : String(e || '操作失败');
}

/* ==================== 页面 ==================== */
export function BuildWizardPage({ go, notify }: PageProps) {
  const [booted, setBooted] = useState(false);
  const [operator, setOperator] = useState<{ name: string; role: string }>({ name: '', role: '' });
  const [step, setStepState] = useState<StepId>('center_factory');
  const stepRef = useRef<StepId>('center_factory');
  const [draftId, setDraftIdState] = useState('');
  const draftRef = useRef('');
  const [refs, setRefsState] = useState<Refs>(EMPTY_REFS);
  const refsRef = useRef<Refs>(EMPTY_REFS);
  const [completedSteps, setCompletedState] = useState<StepId[]>([]);
  const completedRef = useRef<StepId[]>([]);
  const [progress, setProgressState] = useState<Record<string, string>>({});
  const progressRef = useRef<Record<string, string>>({});
  const [verifiedRevisions, setVerifiedState] = useState<Record<string, number>>({});
  const verifiedRef = useRef<Record<string, number>>({});
  const [busy, setBusy] = useState('');
  const [blocker, setBlocker] = useState('');
  const [lastTask, setLastTask] = useState<LastTask | null>(null);
  const [staleRevisions, setStaleRevisions] = useState<string[]>([]);
  const [serviceResult, setServiceResult] = useState<any>(null);
  const [contractResult, setContractResult] = useState<any>(null);
  const [callResult, setCallResult] = useState<any>(null);

  /* ---- 同步 ref 的小工具 ---- */
  const setStep = useCallback((s: StepId) => { stepRef.current = s; setStepState(s); }, []);
  const setDraftId = useCallback((v: string) => {
    draftRef.current = v; setDraftIdState(v);
    if (v) localStorage.setItem('tf_wizard_draft', v); else localStorage.removeItem('tf_wizard_draft');
  }, []);
  const updRefs = useCallback((patch: Partial<Refs>): Refs => {
    const next = { ...refsRef.current, ...patch };
    refsRef.current = next; setRefsState(next);
    if (next.factoryId) localStorage.setItem('tf_wizard_factory', next.factoryId);
    if (next.centerId) localStorage.setItem('tf_wizard_center', next.centerId);
    return next;
  }, []);
  const updCompleted = useCallback((patch: StepId[]): StepId[] => {
    const next = Array.from(new Set(patch));
    completedRef.current = next; setCompletedState(next); return next;
  }, []);
  const updProgress = useCallback((patch: Record<string, string>): Record<string, string> => {
    const next = { ...progressRef.current, ...patch };
    progressRef.current = next; setProgressState(next); return next;
  }, []);
  const updVerified = useCallback((patch: Record<string, number>): Record<string, number> => {
    const next = { ...verifiedRef.current, ...patch };
    verifiedRef.current = next; setVerifiedState(next); return next;
  }, []);

  const markCompleted = useCallback((id: StepId) => {
    if (!completedRef.current.includes(id)) updCompleted([...completedRef.current, id]);
  }, [updCompleted]);

  /* ---- 表单 ---- */
  const [centerForm, setCenterForm] = useState({
    code: 'hz-w01', region: 'hangzhou', zone: 'hz-a', timezone: 'Asia/Shanghai',
    providerRef: 'mock://provider-a', networkProfileRef: 'net-a',
  });
  const [factoryForm, setFactoryForm] = useState({ name: '第一条推理工厂', ownerId: '', timezone: 'Asia/Shanghai' });
  const [deliveryForm, setDeliveryForm] = useState({
    externalId: 'DLV-W-001', providerId: 'mock-provider', machine: 'H800-8',
    nodeCount: '2', cardsPerNode: '8', serialPrefix: 'SNW', billFrom: '2026-01-01T00:00:00Z', billTo: '2027-12-31T00:00:00Z',
  });
  const [takeoverForm, setTakeoverForm] = useState({
    template: '标准 GPU 接管模板', credentialRef: 'cred-ref://mock-ssh', hostFingerprint: '',
    agentVersion: 'agent-v1', driverVersion: '550.54', runtimeVersion: 'cuda-12.4',
  });
  const [clusterForm, setClusterForm] = useState({
    name: 'w-prod-cluster', k8sVersion: '1.30', podCidr: '10.42.0.0/16', serviceCidr: '10.43.0.0/16',
    controlNodeId: '', workerNodeIds: '', groupName: '推理资源组', purpose: 'inference', isolation: 'shared',
    quota: '8', from: PLAN_START, to: PLAN_END,
  });
  const [lineForm, setLineForm] = useState({
    modelId: 'tf-general', engineDigest: 'vllm-0.7.3', imageRef: 'mock://vllm:0.7.3', tokenizerRef: 'qwen3',
    topology: 'mixed', precision: 'fp16', parallelism: 'tp8', cacheConfig: 'kv-l2', contextConfig: '128k',
    machine: 'H800-8', cardsPerReplica: '8', replicas: '1', lineName: '首条推理产线',
    scenario: 'wizard-baseline', windowStart: PLAN_START, windowEnd: PLAN_END,
  });
  const [serviceForm, setServiceForm] = useState({
    serviceId: 'svc-infer', skuCode: 'tf-general', productName: '通用推理服务', kind: 'smart',
    endpointId: 'ep-infer', weight: '10', policyVersion: 'v1', rpm: '600', tpm: '2000000',
    testProject: '投建首发验证项目', prompt: '请简要说明本次首笔调用的结果',
    customerName: '投建首发客户', priceInput: '200000', priceHit: '40000', priceOutput: '400000',
    inputTps: '10000', outputTps: '2000', validFrom: PLAN_START, validTo: PLAN_END,
  });

  /* ---- 草稿载荷 ---- */
  const buildDraftPayload = useCallback((stepValue: StepId) => {
    const r = refsRef.current;
    const payload: Record<string, any> = {
      factoryId: r.factoryId,
      step: stepValue,
      centerId: r.centerId || undefined,
      deliveryId: r.deliveryId || undefined,
      nodeIds: r.nodeIds.length ? r.nodeIds : undefined,
      deviceIds: r.deviceIds.length ? r.deviceIds : undefined,
      clusterId: r.clusterId || undefined,
      groupId: r.groupId || undefined,
      recipeId: r.recipeId || undefined,
      baselineId: r.baselineId || undefined,
      lineId: r.lineId || undefined,
      lineRevisionId: r.lineRevisionId || undefined,
      placementId: r.placementId || undefined,
      bindingId: r.bindingId || undefined,
      contractId: r.contractId || undefined,
      productId: r.productId || undefined,
      traceId: r.traceId || undefined,
      completedSteps: completedRef.current,
      progress: Object.keys(progressRef.current).length ? progressRef.current : undefined,
      verifiedRevisions: Object.keys(verifiedRef.current).length ? verifiedRef.current : undefined,
      reason: '投建向导进度保存',
    };
    return payload;
  }, []);

  const persistDraft = useCallback(async (stepValue: StepId = stepRef.current, allowCreate = false): Promise<DraftView | null> => {
    const r = refsRef.current;
    if (!r.factoryId) return null;
    if (!draftRef.current && !allowCreate) return null;
    const payload = buildDraftPayload(stepValue);
    let res: any;
    if (draftRef.current) {
      res = await apiV2<any>(`/api/v2/build-drafts/${encodeURIComponent(draftRef.current)}?factoryId=${encodeURIComponent(r.factoryId)}`, {
        method: 'PATCH', body: JSON.stringify(payload), idempotencyKey: idem(), allowForbidden: true,
      });
    } else {
      res = await apiV2<any>('/api/v2/build-drafts', {
        method: 'POST', body: JSON.stringify(payload), idempotencyKey: idem(), allowForbidden: true,
      });
    }
    if (res?.id) setDraftId(res.id);
    return (res?.draft || res) as DraftView;
  }, [buildDraftPayload, setDraftId]);

  /* ---- 恢复草稿 ---- */
  const applyDraft = useCallback((d: DraftView) => {
    updRefs({
      centerId: d.centerId || '', factoryId: d.factoryId || refsRef.current.factoryId,
      deliveryId: d.deliveryId || '', nodeIds: Array.isArray(d.nodeIds) ? d.nodeIds : [],
      deviceIds: Array.isArray(d.deviceIds) ? d.deviceIds : [],
      clusterId: d.clusterId || '', groupId: d.groupId || '',
      recipeId: d.recipeId || '', baselineId: d.baselineId || '',
      lineId: d.lineId || '', lineRevisionId: d.lineRevisionId || '',
      placementId: d.placementId || '', bindingId: d.bindingId || '',
      contractId: d.contractId || '', productId: d.productId || '', traceId: d.traceId || '',
    });
    if (d.id) setDraftId(d.id);
    const prog = d.progress || {};
    updProgress(prog);
    updVerified(d.verifiedRevisions || {});
    updCompleted((d.completedSteps || []).filter(isStep));
    if (isStep(d.step)) setStep(d.step);
    if (d.factoryId) localStorage.setItem('tf_wizard_factory', d.factoryId);
    if (d.id) localStorage.setItem('tf_wizard_draft', d.id);
    if (prog.endpointId) setServiceForm(f => ({ ...f, endpointId: prog.endpointId }));
    if (prog.machine) setLineForm(f => ({ ...f, machine: prog.machine }));
    if (prog.skuCode) setServiceForm(f => ({ ...f, skuCode: prog.skuCode, productName: prog.productName || f.productName }));
    if (prog.driverVersion) setTakeoverForm(f => ({ ...f, driverVersion: prog.driverVersion, runtimeVersion: prog.runtimeVersion || f.runtimeVersion }));
    const draftedNodes = Array.isArray(d.nodeIds) ? d.nodeIds : [];
    if (draftedNodes.length) {
      setClusterForm(f => ({
        ...f,
        controlNodeId: prog.controlNodeId || (draftedNodes.includes(f.controlNodeId) ? f.controlNodeId : draftedNodes[0]),
        workerNodeIds: prog.workerNodeIds || (f.workerNodeIds || draftedNodes.slice(1).join(',')),
      }));
    }
    if (prog.lastTaskLabel) {
      setLastTask({
        label: prog.lastTaskLabel,
        status: (prog.lastTaskStatus as LastTask['status']) || 'ok',
        at: prog.lastTaskAt || '',
        detail: prog.lastTaskDetail || undefined,
      });
    }
  }, [setDraftId, setStep, updCompleted, updProgress, updRefs, updVerified]);

  const hydrateTrace = useCallback(async (traceId: string) => {
    try {
      const [trace, usage, charges] = await Promise.all([
        apiV2<any>(`/api/v2/requests/${encodeURIComponent(traceId)}/trace`, { allowForbidden: true }),
        apiV2<any>(`/api/v2/usage?requestId=${encodeURIComponent(traceId)}`, { allowForbidden: true }).catch(() => null),
        apiV2<any>(`/api/v2/charges?requestId=${encodeURIComponent(traceId)}`, { allowForbidden: true }).catch(() => null),
      ]);
      setCallResult({ requestId: traceId, trace, usage, charges });
    } catch { /* 恢复时只读回退，结果面板保持空 */ }
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const me = await apiFetch<any>('/api/v2/me', { allowForbidden: true });
        if (active && me?.subject) {
          setOperator(o => ({ ...o, name: me.subject }));
        }
      } catch {}
      try {
        const who = await apiFetch<any>('/api/v1/auth/me', { allowForbidden: true });
        const u = who?.user;
        if (active && u) setOperator({ name: u.name || u.usr || u.sub || '', role: u.role || '' });
      } catch {}
      const params = new URLSearchParams(window.location.search);
      const qDraft = (params.get('draftId') || localStorage.getItem('tf_wizard_draft') || '').trim();
      const qFactory = (params.get('factoryId') || localStorage.getItem('tf_wizard_factory') || '').trim();
      const qCenter = (params.get('centerId') || localStorage.getItem('tf_wizard_center') || '').trim();
      const qStep = params.get('step');
      if (isStep(qStep)) setStep(qStep);
      if (qCenter) updRefs({ centerId: qCenter });
      if (qDraft && qFactory) {
        setDraftId(qDraft);
        updRefs({ factoryId: qFactory });
        try {
          const res = await apiV2<any>(`/api/v2/build-drafts/${encodeURIComponent(qDraft)}?factoryId=${encodeURIComponent(qFactory)}`, { allowForbidden: true });
          if (!active) return;
          const d: DraftView = res?.draft || res;
          if (d) {
            applyDraft(d);
            if (Array.isArray(res?.staleRevisions) && res.staleRevisions.length) {
              setStaleRevisions(res.staleRevisions);
              setBlocker('恢复草稿时发现引用对象已更新，请重新核对对象版本与权限后再继续。');
            }
            if (d.traceId) void hydrateTrace(d.traceId);
          }
        } catch (e) {
          if (!active) return;
          if (e instanceof ApiError && e.status === 403) {
            setBlocker('当前账号无权恢复该草稿；请使用对应负责人的待办链接，或检查对象版本与权限配置。');
          } else if (e instanceof ApiError && e.status === 404) {
            setDraftId(''); localStorage.removeItem('tf_wizard_draft');
            setBlocker('草稿不存在或与当前工厂不匹配，请重新开始或从正确链接恢复。');
          } else {
            setBlocker(wizError(e));
          }
        }
      } else if (qFactory) {
        updRefs({ factoryId: qFactory });
      }
      if (active) setBooted(true);
    })();
    return () => { active = false; };
  }, [applyDraft, hydrateTrace, setDraftId, setStep, updRefs]);

  useEffect(() => { stepRef.current = step; }, [step]);

  /* ---- 通用动作封装 ---- */
  const run = useCallback(async (tag: string, fn: () => Promise<void>) => {
    setBusy(tag); setBlocker('');
    try {
      await fn();
    } catch (e) {
      const msg = wizError(e);
      setBlocker(msg);
      setLastTask({ label: `${STEP_META[stepRef.current].title}操作失败`, status: 'err', at: new Date().toISOString(), detail: msg });
      notify(msg, 'err');
    } finally {
      setBusy('');
    }
  }, [notify]);

  const recordTask = useCallback((label: string, detail?: string) => {
    const at = new Date().toISOString();
    const task: LastTask = { label, status: 'ok', at, detail };
    setLastTask(task);
    updProgress({
      lastTaskLabel: label, lastTaskStatus: 'ok', lastTaskAt: at,
      ...(detail ? { lastTaskDetail: detail } : {}),
    });
  }, [updProgress]);

  const saveProgress = useCallback(async (nextStep: StepId, extra?: { completed?: StepId[]; progress?: Record<string, string>; refs?: Partial<Refs> }) => {
    if (extra?.refs) updRefs(extra.refs);
    if (extra?.completed) updCompleted(extra.completed);
    if (extra?.progress) updProgress(extra.progress);
    await persistDraft(nextStep, true);
    setStep(nextStep);
    notify('投建进度已保存，可按工厂与草稿恢复', 'ok');
  }, [notify, persistDraft, setStep, updCompleted, updProgress, updRefs]);

  const revalidate = useCallback(async () => {
    setBlocker('');
    const fresh: Record<string, number> = {};
    const r = refsRef.current;
    try {
      if (r.centerId) {
        const c = await apiV2<any>(`/api/v2/compute-centers/${encodeURIComponent(r.centerId)}`, { allowForbidden: true });
        if (typeof c?.revision === 'number') fresh[r.centerId] = c.revision;
      }
      if (r.centerId && r.factoryId) {
        const fs = await apiV2<any>(`/api/v2/compute-centers/${encodeURIComponent(r.centerId)}/factories`, { allowForbidden: true });
        const f = (fs?.items || []).find((x: any) => x.id === r.factoryId);
        if (f && typeof f.revision === 'number') fresh[r.factoryId] = f.revision;
      }
      for (const nid of r.nodeIds) {
        try {
          const nd = await apiV2<any>(`/api/v2/nodes/${encodeURIComponent(nid)}`, { allowForbidden: true });
          const rev = nd?.node?.revision;
          if (typeof rev === 'number') fresh[nid] = rev;
        } catch {}
      }
      updVerified(fresh);
      setStaleRevisions([]);
      if (draftRef.current && r.factoryId) {
        await persistDraft(stepRef.current, false);
      }
      setBlocker('');
      recordTask('已重新核对对象版本与权限');
      notify('对象版本与权限已重新核对', 'ok');
    } catch (e) {
      setBlocker(wizError(e));
      notify(wizError(e), 'err');
    }
  }, [notify, persistDraft, recordTask, updVerified]);

  /* ==================== 第 1 步 ==================== */
  const submitStep1 = useCallback(async () => {
    if (!centerForm.code.trim()) throw new Error('请填写中心编码');
    if (!factoryForm.name.trim()) throw new Error('请填写工厂名称');
    const ownerId = factoryForm.ownerId.trim() || operator.name || 'usr-admin';

    let center: any = null;
    try {
      center = await apiV2<any>('/api/v2/compute-centers', {
        method: 'POST', idempotencyKey: idem(),
        body: JSON.stringify({
          code: centerForm.code.trim(), region: centerForm.region.trim(), zone: centerForm.zone.trim(),
          timezone: centerForm.timezone.trim(), providerRef: centerForm.providerRef.trim(),
          networkProfileRef: centerForm.networkProfileRef.trim(), reason: '投建向导：登记算力中心',
        }),
        allowForbidden: true,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const list = await apiV2<any>('/api/v2/compute-centers', { allowForbidden: true });
        center = (list?.items || []).find((c: any) => c.code === centerForm.code.trim());
        if (!center) throw e;
      } else throw e;
    }
    const validated = await apiV2<any>(`/api/v2/compute-centers/${encodeURIComponent(center.id)}/validate`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ verified: true, reason: '测试连接通过' }), allowForbidden: true,
    });

    let factory: any = null;
    let pool: any = null;
    try {
      const res = await apiV2<any>('/api/v2/compute-factories', {
        method: 'POST', idempotencyKey: idem(),
        body: JSON.stringify({
          name: factoryForm.name.trim(), centerId: center.id, ownerId,
          timezone: factoryForm.timezone.trim(), reason: '投建向导：新建工厂',
        }),
        allowForbidden: true,
      });
      factory = res?.factory; pool = res?.pool;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const list = await apiV2<any>(`/api/v2/compute-centers/${encodeURIComponent(center.id)}/factories`, { allowForbidden: true });
        factory = (list?.items || []).find((f: any) => f.name === factoryForm.name.trim());
        if (!factory) throw e;
      } else throw e;
    }
    if (!factory?.id) throw new Error('工厂创建结果缺少引用');
    updRefs({ centerId: center.id, factoryId: factory.id });
    updVerified({
      [center.id]: validated.revision || 2,
      [factory.id]: factory.revision || 1,
    });
    updProgress({
      centerCode: center.code, factoryName: factory.name, poolId: pool?.poolId || '',
      factoryOwner: ownerId, centerRevision: String(validated.revision || 2),
      centerId: center.id, factoryId: factory.id,
    });
    recordTask('中心与工厂已创建', `中心 ${center.code} · 工厂 ${factory.name}${pool?.poolId ? ' · 唯一池 ' + pool.poolId : ''}`);
    notify('中心、工厂与唯一算力池/首份授权已创建；保存草稿后进入下一步', 'ok');
  }, [centerForm, factoryForm, notify, operator.name, recordTask, updProgress, updRefs, updVerified]);

  const saveStep1AndNext = useCallback(async () => {
    await run('step1-save', async () => {
      if (!refsRef.current.centerId || !refsRef.current.factoryId) throw new Error('请先创建中心与工厂');
      const next = updCompleted([...completedRef.current, 'center_factory']);
      await saveProgress('node_delivery', { completed: next, progress: progressRef.current });
    });
  }, [run, saveProgress, updCompleted]);

  /* ==================== 第 2 步 ==================== */
  const nodeCount = Math.max(1, Math.min(8, Number(deliveryForm.nodeCount) || 1));
  const cardsPerNode = Math.max(1, Math.min(64, Number(deliveryForm.cardsPerNode) || 1));
  const totalCards = nodeCount * cardsPerNode;
  const buildNodeSpecs = useCallback(() => {
    const count = Math.max(1, Math.min(8, Number(deliveryForm.nodeCount) || 1));
    const per = Math.max(1, Math.min(64, Number(deliveryForm.cardsPerNode) || 1));
    const prefix = deliveryForm.serialPrefix.trim() || 'SNW';
    return Array.from({ length: count }, (_, i) => {
      const seq = i + 1;
      return {
        externalNodeId: `ext-${prefix.toLowerCase()}-${seq}`,
        serialRef: `${prefix}-${seq}`,
        machine: deliveryForm.machine.trim() || 'H800-8',
        rack: `A-0${seq}`,
        managementAddr: `10.0.0.${10 + seq}`,
        cardCount: per,
        deviceUuids: Array.from({ length: per }, (_, j) => `${prefix}-${seq}-GPU-${j + 1}`),
        model: deliveryForm.machine.trim() || 'H800-8',
        os: 'base-os-1',
      };
    });
  }, [deliveryForm]);

  const submitStep2 = useCallback(async () => {
    const r = refsRef.current;
    if (!r.factoryId || !r.centerId) throw new Error('请先完成中心与工厂');
    if (!deliveryForm.externalId.trim()) throw new Error('请填写交付批次号');
    const nodes = buildNodeSpecs();
    const delivery = await apiV2<any>('/api/v2/deliveries', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        factoryId: r.factoryId, externalId: deliveryForm.externalId.trim(),
        providerId: deliveryForm.providerId.trim() || 'mock-provider', centerId: r.centerId,
        machine: deliveryForm.machine.trim() || 'H800-8', totalCards: nodes.length * nodes[0].cardCount,
        billFrom: deliveryForm.billFrom.trim(), billTo: deliveryForm.billTo.trim(),
        nodes, reason: '投建向导：登记交付批次',
      }),
      allowForbidden: true,
    });
    const accepted = await apiV2<any>(`/api/v2/deliveries/${encodeURIComponent(delivery.id)}/accept-nodes`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ nodes, reason: '投建向导：分批验收节点' }), allowForbidden: true,
    });
    if (accepted?.blocked || (accepted?.exceptions || []).length > 0) {
      const kinds = (accepted.exceptions || []).map((x: any) => x.kind || x.detail).join('、');
      throw new Error(`验收差异已隔离并阻断：${kinds || '存在异常清单'}`);
    }
    const acceptedNodes: string[] = accepted?.acceptedNodes || [];
    if (acceptedNodes.length === 0) throw new Error('至少需要一台完整验收的节点');
    const deviceIDs: string[] = [];
    const verifiedPatch: Record<string, number> = {};
    for (const nid of acceptedNodes) {
      const devs = await apiV2<any>(`/api/v2/nodes/${encodeURIComponent(nid)}/devices`, { allowForbidden: true });
      for (const d of devs?.items || []) deviceIDs.push(d.id);
      try {
        const nd = await apiV2<any>(`/api/v2/nodes/${encodeURIComponent(nid)}`, { allowForbidden: true });
        if (typeof nd?.node?.revision === 'number') verifiedPatch[nid] = nd.node.revision;
      } catch {}
    }
    if (deviceIDs.length === 0) throw new Error('验收节点未生成设备清单，无法继续接管');
    updRefs({ deliveryId: delivery.id, nodeIds: acceptedNodes, deviceIds: deviceIDs });
    updVerified(verifiedPatch);
    setClusterForm(f => ({
      ...f,
      controlNodeId: f.controlNodeId && acceptedNodes.includes(f.controlNodeId) ? f.controlNodeId : acceptedNodes[0],
      workerNodeIds: f.workerNodeIds || acceptedNodes.slice(1).join(','),
    }));
    recordTask('节点交付与验收完成', `批次 ${delivery.externalId} · 验收 ${acceptedNodes.length} 台 / ${accepted.acceptedCards ?? deviceIDs.length} 卡`);
    const next = updCompleted([...completedRef.current, 'node_delivery']);
    await saveProgress('takeover_env', {
      completed: next,
      progress: {
        deliveryExternalId: delivery.externalId, deliveryId: delivery.id, machine: deliveryForm.machine.trim() || 'H800-8',
        nodeCount: String(acceptedNodes.length), acceptedCards: String(accepted.acceptedCards ?? 0),
        nodeIdsJoined: acceptedNodes.join(','), nodeExternalIds: nodes.map(n => n.externalNodeId).join(','),
        cardFailures: '0',
      },
      refs: { deliveryId: delivery.id, nodeIds: acceptedNodes, deviceIds: deviceIDs },
    });
  }, [buildNodeSpecs, deliveryForm, recordTask, saveProgress, updCompleted, updRefs, updVerified]);

  /* ==================== 第 3 步 ==================== */
  const submitStep3 = useCallback(async () => {
    const r = refsRef.current;
    if (!r.nodeIds.length) throw new Error('请先完成节点交付与验收');
    if (!takeoverForm.credentialRef.trim()) throw new Error('请填写凭据引用别名（不保存真实凭据）');
    const onboarded: any[] = [];
    for (const nodeId of r.nodeIds) {
      const fp = takeoverForm.hostFingerprint.trim()
        ? takeoverForm.hostFingerprint.trim().replace(/<nodeId>/g, nodeId)
        : `fp-${nodeId}`;
      const res = await apiV2<any>('/api/v2/build-wizard/node-onboard', {
        method: 'POST', idempotencyKey: idem(),
        body: JSON.stringify({
          nodeId,
          credentialRef: takeoverForm.credentialRef.trim(),
          hostFingerprint: fp,
          agentVersion: takeoverForm.agentVersion.trim() || 'agent-v1',
          driverVersion: takeoverForm.driverVersion.trim(),
          runtimeVersion: takeoverForm.runtimeVersion.trim(),
        }),
        allowForbidden: true,
      });
      if (res?.state !== 'managed' || res?.selfCheck !== 'passed') {
        throw new Error(`节点 ${nodeId} 注册或自检未通过`);
      }
      onboarded.push(res);
    }
    recordTask('节点接管、Agent 注册与自检完成', `${onboarded.length} 台：${onboarded.map(x => x.agentId).join('、')}`);
    const next = updCompleted([...completedRef.current, 'takeover_env']);
    await saveProgress('cluster_groups', {
      completed: next,
      progress: {
        takeoverTemplate: takeoverForm.template, agentVersion: takeoverForm.agentVersion.trim(),
        driverVersion: takeoverForm.driverVersion.trim(), runtimeVersion: takeoverForm.runtimeVersion.trim(),
        onboardedAgents: onboarded.map(x => `${x.nodeId}=${x.agentId}`).join(','),
        selfCheck: 'passed',
      },
    });
  }, [recordTask, saveProgress, takeoverForm, updCompleted]);

  /* ==================== 第 4 步 ==================== */
  const submitStep4 = useCallback(async () => {
    const r = refsRef.current;
    if (r.nodeIds.length < 2) throw new Error('集群至少需要 1 个控制节点与 1 个工作节点；请返回节点交付步骤补充验收');
    const control = clusterForm.controlNodeId || r.nodeIds[0];
    const workers = (clusterForm.workerNodeIds || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!control) throw new Error('请选择控制节点');
    if (workers.length === 0) throw new Error('请填写工作节点（接受逗号分隔的节点引用）');
    if (workers.includes(control)) throw new Error('控制节点不能同时作为工作节点');
    const cluster = await apiV2<any>('/api/v2/compute-clusters', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        name: clusterForm.name.trim(), k8sVersion: clusterForm.k8sVersion.trim(),
        podCidr: clusterForm.podCidr.trim(), serviceCidr: clusterForm.serviceCidr.trim(),
        controlNodeIds: [control], workerNodeIds: workers,
      }),
      allowForbidden: true,
    });
    if (cluster?.status !== 'ready' || (cluster?.skippedNodes || []).length > 0) {
      const faults = [...(cluster?.faults || []), ...((cluster?.skippedNodes || []).map((x: string) => `未加入:${x}`))];
      throw new Error(`集群未就绪：${faults.join('、') || '调度探测未通过'}`);
    }
    const group = await apiV2<any>('/api/v2/cluster-groups', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        clusterId: cluster.id, name: clusterForm.groupName.trim(), purpose: clusterForm.purpose,
        isolation: clusterForm.isolation, selector: workers.map(w => `node:${w}`), quota: Number(clusterForm.quota) || 0,
      }),
      allowForbidden: true,
    });
    const devBefore = await apiV2<any>(`/api/v2/cluster-groups/${encodeURIComponent(group.id)}/devices`, { allowForbidden: true });
    const candidates: string[] = devBefore?.candidates || [];
    if (candidates.length === 0) throw new Error('资源组没有匹配空卡：请检查工作节点设备插件与健康状态');
    const assigned = await apiV2<any>(`/api/v2/cluster-groups/${encodeURIComponent(group.id)}/assign`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ deviceIds: candidates, from: clusterForm.from.trim(), to: clusterForm.to.trim() }),
      allowForbidden: true,
    });
    const okItems = (assigned?.items || []).filter((x: any) => x.ok);
    if (okItems.length === 0) {
      const reasons = (assigned?.items || []).map((x: any) => `${x.deviceId}:${x.reason}`).join('；');
      throw new Error(`资源组未能分配可用空卡：${reasons || '无可用候选卡'}`);
    }
    const devAfter = await apiV2<any>(`/api/v2/cluster-groups/${encodeURIComponent(group.id)}/devices`, { allowForbidden: true });
    const members: string[] = devAfter?.members || okItems.map((x: any) => x.deviceId);
    updRefs({ clusterId: cluster.id, groupId: group.id });
    recordTask('集群、资源组与空卡分配完成', `集群 ${cluster.name}（${cluster.status}）· 资源组 ${group.name} · 空卡 ${members.length}`);
    const next = updCompleted([...completedRef.current, 'cluster_groups']);
    await saveProgress('model_line', {
      completed: next,
      progress: {
        clusterName: cluster.name, clusterStatus: cluster.status || 'ready', clusterRevision: String(cluster.revision || 1),
        controlNodeId: control, workerNodeIds: workers.join(','),
        groupName: group.name, groupPurpose: clusterForm.purpose, groupIsolation: clusterForm.isolation,
        groupDevices: members.join(','), groupCandidates: candidates.join(','),
        clusterPodCidr: clusterForm.podCidr.trim(), clusterServiceCidr: clusterForm.serviceCidr.trim(),
        scheduledProbe: 'passed', assignedCards: String(members.length),
      },
      refs: { clusterId: cluster.id, groupId: group.id },
    });
  }, [clusterForm, recordTask, saveProgress, updCompleted, updRefs]);

  /* ==================== 第 5 步 ==================== */
  const submitStep5 = useCallback(async () => {
    const r = refsRef.current;
    if (!r.clusterId || !r.groupId) throw new Error('请先完成集群与资源组');
    if (!lineForm.modelId.trim() || !lineForm.engineDigest.trim() || !lineForm.imageRef.trim() || !lineForm.tokenizerRef.trim()) {
      throw new Error('模型、引擎、镜像与分词器引用必填');
    }
    const machine = lineForm.machine.trim() || deliveryForm.machine.trim() || 'H800-8';
    const cardsPerReplica = Number(lineForm.cardsPerReplica) || 8;
    const replicas = Number(lineForm.replicas) || 1;
    const recipe = await apiV2<any>('/api/v2/recipes', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        modelDigest: lineForm.modelId.trim(), engineDigest: lineForm.engineDigest.trim(),
        imageRef: lineForm.imageRef.trim(), tokenizerRef: lineForm.tokenizerRef.trim(),
        topology: lineForm.topology, precision: lineForm.precision.trim(),
        parallelism: lineForm.parallelism.trim(), cacheConfig: lineForm.cacheConfig.trim(),
        contextConfig: lineForm.contextConfig.trim(),
        groupSpecs: [{ role: 'full', machine, cardsPerReplica, replicas, precision: lineForm.precision.trim() }],
        reason: '投建向导：创建配方版本',
      }),
      allowForbidden: true,
    });
    const runRes = await apiV2<any>(`/api/v2/recipes/${encodeURIComponent(recipe.id)}/baseline-runs`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        scenario: lineForm.scenario, modelVersion: `${lineForm.modelId.trim()}-v1`, tokenizerVersion: `${lineForm.tokenizerRef.trim()}-v1`,
        engineDigest: lineForm.engineDigest.trim(), machine, cardCount: cardsPerReplica * replicas,
        precision: lineForm.precision.trim(), parallel: lineForm.parallelism.trim(),
        cacheConfig: lineForm.cacheConfig.trim(), contextDist: lineForm.contextConfig.trim(), ioRatio: '5:1',
        concurrency: 64, warmup: '60s', observedWindow: '300s', repetitions: 3, errorRate: '0.01',
        qualityResult: 'pass', latencyP50: '200ms', latencyP95: '500ms', latencyP99: '800ms',
        targetHitRatio: '0.7', measuredHitRatio: '0.7', reason: '投建向导：基线对比运行',
      }),
      allowForbidden: true,
    });
    const runDetail = await apiV2<any>(`/api/v2/baseline-runs/${encodeURIComponent(runRes.baselineRunId || runRes.taskId)}`, { allowForbidden: true });
    if (runDetail?.status !== 'passed' || !(runDetail?.feasiblePoints || []).length) {
      throw new Error(`基线对比运行未通过：${runDetail?.qualityResult || '无可行点'}`);
    }
    const blList = await apiV2<any>(`/api/v2/baselines?recipeVersionId=${encodeURIComponent(recipe.id)}&limit=20`, { allowForbidden: true });
    const baseline = (blList?.items || []).find((b: any) => b.recipeVersionId === recipe.id) || blList?.items?.[0];
    if (!baseline?.id) throw new Error('未找到基线记录');
    const feasiblePoints = (runDetail.feasiblePoints || []).map((p: any) => ({
      inputTps: Number(p.inputTps) || 0, hitTps: Number(p.hitTps) || 0, outputTps: Number(p.outputTps) || 0,
      windowStart: p.windowStart || lineForm.windowStart, windowEnd: p.windowEnd || lineForm.windowEnd,
    }));
    const peak = feasiblePoints.reduce((a: any, b: any) => (b.outputTps > a.outputTps ? b : a), feasiblePoints[0]);
    const jointPoints = [{ inputTps: peak.inputTps, outputTps: peak.outputTps, kvThroughputTps: Math.max(peak.inputTps, peak.outputTps) }];
    const published = await apiV2<any>(`/api/v2/baselines/${encodeURIComponent(baseline.id)}/publish`, {
      method: 'POST', idempotencyKey: idem(), ifMatch: baseline.revision || 1,
      body: JSON.stringify({
        evidence: {
          machine, engineDigest: lineForm.engineDigest.trim(), modelDigest: lineForm.modelId.trim(),
          topology: lineForm.topology, feasiblePoints, jointPoints,
        },
        thresholds: {}, reason: '投建向导：认证基线',
      }),
      allowForbidden: true,
    });
    if (published?.status !== 'certified') throw new Error('基线认证未通过');
    const lineRes = await apiV2<any>('/api/v2/lines', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        name: lineForm.lineName.trim() || '首条推理产线', modelId: lineForm.modelId.trim(),
        recipeVersionId: recipe.id, topology: lineForm.topology,
        groups: [{ role: 'full', machine, cardsPerReplica, replicas, precision: lineForm.precision.trim() }],
        reason: '投建向导：创建并投产产线',
      }),
      allowForbidden: true,
    });
    const lineId = lineRes.lineId;
    const detail = await apiV2<any>(`/api/v2/lines/${encodeURIComponent(lineId)}`, { allowForbidden: true });
    const revId = detail?.currentRevision?.id;
    if (!revId) throw new Error('产线当前修订缺失');
    const preheat = await apiV2<any>(`/api/v2/lines/${encodeURIComponent(lineId)}/preheat`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ revisionId: revId, reason: '投建向导：预热' }), allowForbidden: true,
    });
    if (preheat?.status !== 'accepting' || !preheat?.acceptanceId) {
      throw new Error(`产线预热未通过：${preheat?.status || '未知状态'}`);
    }
    const commission = await apiV2<any>(`/api/v2/lines/${encodeURIComponent(lineId)}/commission`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ revisionId: revId, acceptanceId: preheat.acceptanceId }), allowForbidden: true,
    });
    if (commission?.status !== 'serving') throw new Error(`产线投产未完成：${commission?.status || '未知状态'}`);
    await apiV2<any>('/api/v2/build-wizard/capacity-window', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        lineId, windowStart: lineForm.windowStart, windowEnd: lineForm.windowEnd,
        reason: '投建向导：登记已认证产能有效窗口',
      }),
      allowForbidden: true,
    });
    let placementDevices: string[] = (progressRef.current.groupDevices || '').split(',').filter(Boolean);
    if (placementDevices.length === 0 && r.groupId) {
      try {
        const gd = await apiV2<any>(`/api/v2/cluster-groups/${encodeURIComponent(r.groupId)}/devices`, { allowForbidden: true });
        placementDevices = gd?.members || [];
      } catch { /* 无权限读取时使用已保存的分配结果；没有分配结果则在下方阻断 */ }
    }
    if (placementDevices.length === 0) throw new Error('资源组尚无已分配空卡，无法完成联合验收');
    const placement = await apiV2<any>('/api/v2/line-placements', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        lineRevisionId: revId, clusterId: r.clusterId, placementVersion: 1,
        deviceIds: placementDevices, reason: '投建向导：产线选址与联合验收',
      }),
      allowForbidden: true,
    });
    const acceptedPlacement = await apiV2<any>(`/api/v2/line-placements/${encodeURIComponent(placement.id)}/accept`, {
      method: 'POST', idempotencyKey: idem(), ifMatch: placement.revision || 1,
      body: JSON.stringify({ acceptanceRef: `wizard-accept-${Date.now()}`, reason: '联合验收通过' }), allowForbidden: true,
    });
    if (!acceptedPlacement?.acceptanceRef) throw new Error('联合验收未记录');
    const endpointId = detail?.endpoint?.id || progressRef.current.endpointId || `ep-${lineId}`;
    updRefs({
      recipeId: recipe.id, baselineId: baseline.id, lineId, lineRevisionId: revId,
      placementId: placement.id,
    });
    setServiceForm(f => ({ ...f, endpointId }));
    recordTask('配方、基线、产线与联合验收完成', `产线 ${lineRes.status || 'serving'} · 基线已认证 · 联合验收 ${acceptedPlacement.acceptanceRef}`);
    const next = updCompleted([...completedRef.current, 'model_line']);
    await saveProgress('service_online', {
      completed: next,
      progress: {
        modelId: lineForm.modelId.trim(), topology: lineForm.topology, machine,
        recipeVersion: recipe.id, baselineStatus: 'certified', lineStatus: 'serving',
        lineRevisionId: revId, endpointId, planWindowStart: lineForm.windowStart, planWindowEnd: lineForm.windowEnd,
        lineAcceptance: acceptedPlacement.acceptanceRef, capacityWindowEnd: lineForm.windowEnd,
      },
      refs: {
        recipeId: recipe.id, baselineId: baseline.id, lineId, lineRevisionId: revId,
        placementId: placement.id,
      },
    });
  }, [deliveryForm.machine, lineForm, recordTask, saveProgress, updCompleted, updRefs]);

  /* ==================== 第 6 步 ==================== */
  const publishService = useCallback(async () => {
    const r = refsRef.current;
    if (!r.lineRevisionId || !r.lineId) throw new Error('请先完成模型与产线步骤');
    if (!serviceForm.serviceId.trim() || !serviceForm.skuCode.trim() || !serviceForm.endpointId.trim()) {
      throw new Error('服务标识、商品编码与候选端点必填');
    }
    const binding = await apiV2<any>('/api/v2/service-bindings', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        serviceId: serviceForm.serviceId.trim(), lineRevisionId: r.lineRevisionId,
        endpointId: serviceForm.endpointId.trim(), policyVersion: serviceForm.policyVersion.trim() || 'v1',
        weight: Number(serviceForm.weight) || 10, reason: '投建向导：服务接入绑定',
      }),
      allowForbidden: true,
    });
    const probed = await apiV2<any>(`/api/v2/service-bindings/${encodeURIComponent(binding.id)}/probe`, {
      method: 'POST', idempotencyKey: idem(), ifMatch: binding.revision || 1,
      body: JSON.stringify({ healthy: true, reason: '投建向导：健康探测通过' }), allowForbidden: true,
    });
    const publishedB = await apiV2<any>(`/api/v2/service-bindings/${encodeURIComponent(binding.id)}/publish?reason=${encodeURIComponent('投建向导：确认发布')}`, {
      method: 'POST', idempotencyKey: idem(), ifMatch: probed.revision || 2, body: JSON.stringify({}), allowForbidden: true,
    });
    if (publishedB?.status !== 'available') throw new Error('服务绑定未发布');
    const route = await apiV2<any>('/api/v2/build-wizard/service-route', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        serviceId: serviceForm.serviceId.trim(), skuCode: serviceForm.skuCode.trim(),
        modelId: serviceForm.skuCode.trim(), name: serviceForm.productName.trim() || '投建服务商品',
        kind: serviceForm.kind, lineId: r.lineId, lineRevisionId: r.lineRevisionId,
        reason: '投建向导：上传商品与候选端点',
      }),
      allowForbidden: true,
    });
    const policy = await apiV2<any>('/api/v2/policies/publish', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        version: serviceForm.policyVersion.trim() || 'v1',
        scoreWeights: { cost: '0.25', latency: '0.25', queue: '0.25', cache: '0.25' },
        scoreBounds: { cost: '0,1', latency: '0,1', queue: '0,1', cache: '0,1' },
        staticFallback: {}, reason: '投建向导：发布路由版本',
      }),
      allowForbidden: true,
    });
    updRefs({ bindingId: binding.id, productId: route.productId || '' });
    recordTask('服务发布与路由版本完成', `端点 ${publishedB.endpointId || serviceForm.endpointId} · 路由版本 ${policy?.version || serviceForm.policyVersion}`);
    updProgress({
      serviceId: serviceForm.serviceId.trim(), skuCode: serviceForm.skuCode.trim(),
      productName: serviceForm.productName.trim(), kind: serviceForm.kind,
      endpointId: serviceForm.endpointId.trim(), weight: String(serviceForm.weight), rpm: serviceForm.rpm,
      tpm: serviceForm.tpm, testProject: serviceForm.testProject.trim(),
      policyVersion: policy?.version || serviceForm.policyVersion.trim(),
      servicePublished: 'yes', endpointStatus: publishedB.status,
      selector: 'smart', products: route.productId || '',
    });
    await saveProgress('service_online', { progress: progressRef.current });
    setServiceResult({
      binding: publishedB, route, policy,
      endpointId: serviceForm.endpointId.trim(), serviceId: serviceForm.serviceId.trim(),
      skuCode: serviceForm.skuCode.trim(), weight: Number(serviceForm.weight) || 10,
      rpm: Number(serviceForm.rpm) || 0, tpm: Number(serviceForm.tpm) || 0,
      testProject: serviceForm.testProject.trim(),
    });
  }, [recordTask, saveProgress, serviceForm, updProgress, updRefs]);

  const openContract = useCallback(async () => {
    const r = refsRef.current;
    if (!r.lineId) throw new Error('请先完成模型与产线步骤');
    if (progressRef.current.servicePublished !== 'yes') throw new Error('请先完成服务发布与路由版本');
    if (!serviceForm.customerName.trim()) throw new Error('客户名称必填');
    if (!(Number(serviceForm.inputTps) > 0) || !(Number(serviceForm.outputTps) > 0)) throw new Error('保障规格须为正数');
    const customer = await apiV2<any>('/api/v2/customers', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ name: serviceForm.customerName.trim(), channel: '外部企业', reason: '投建向导：首笔权益客户' }),
      allowForbidden: true,
    });
    let price: any = null;
    try {
      price = await apiV2<any>('/api/v2/prices', {
        method: 'POST', idempotencyKey: idem(),
        body: JSON.stringify({
          skuCode: serviceForm.skuCode.trim(), version: 'v1',
          rules: [{
            kind: 'standard', inputRate: serviceForm.priceInput.trim(),
            hitRate: serviceForm.priceHit.trim(), outputRate: serviceForm.priceOutput.trim(),
          }],
          reason: '投建向导：服务计价规则',
        }),
        allowForbidden: true,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        const list = await apiV2<any>(`/api/v2/prices?skuCode=${encodeURIComponent(serviceForm.skuCode.trim())}&limit=20`, { allowForbidden: true });
        price = (list?.items || []).find((p: any) => p.skuCode === serviceForm.skuCode.trim());
      }
      if (!price) throw e;
    }
    const contract = await apiV2<any>('/api/v2/contracts', {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({ customerId: customer.id, reason: '投建向导：创建正式合同' }), allowForbidden: true,
    });
    await apiV2<any>(`/api/v2/contracts/${encodeURIComponent(contract.id)}/versions`, {
      method: 'POST', idempotencyKey: idem(),
      body: JSON.stringify({
        serviceItems: [{
          skuCode: serviceForm.skuCode.trim(), guarantee: true,
          source: { kind: 'independent', inputTps: Number(serviceForm.inputTps), outputTps: Number(serviceForm.outputTps) },
          spec: { sla: '99.9%' }, validFrom: serviceForm.validFrom.trim(), validTo: serviceForm.validTo.trim(),
        }],
        priceBaseIds: [price.id], changeReason: '首笔权益版本',
        floorGroup: { name: '保底', period: 'monthly', floorAmount: '100000' },
      }),
      allowForbidden: true,
    });
    let ct = await apiV2<any>(`/api/v2/contracts/${encodeURIComponent(contract.id)}`, { allowForbidden: true });
    await apiV2<any>(`/api/v2/contracts/${encodeURIComponent(contract.id)}/sign`, {
      method: 'POST', idempotencyKey: idem(), ifMatch: ct.revision,
      body: JSON.stringify({ reason: '投建向导：合同签署' }), allowForbidden: true,
    });
    ct = await apiV2<any>(`/api/v2/contracts/${encodeURIComponent(contract.id)}`, { allowForbidden: true });
    const ledgerBefore = await apiV2<any>(`/api/v2/capacity/ledgers?lineId=${encodeURIComponent(r.lineId)}&limit=20`, { allowForbidden: true }).catch(() => null);
    const activated = await apiV2<any>(`/api/v2/contracts/${encodeURIComponent(contract.id)}/activate`, {
      method: 'POST', idempotencyKey: idem(), ifMatch: ct.revision,
      body: JSON.stringify({ reason: '投建向导：开通有效权益', lineId: r.lineId }), allowForbidden: true,
    });
    const ledgerAfter = await apiV2<any>(`/api/v2/capacity/ledgers?lineId=${encodeURIComponent(r.lineId)}&limit=20`, { allowForbidden: true }).catch(() => null);
    const beforeRow = (ledgerBefore?.items || [])[0] || null;
    const afterRow = (ledgerAfter?.items || [])[0] || null;
    updRefs({ contractId: contract.id });
    recordTask('有效权益合同已开通', `合同已生效 · 权益 ${activated?.entitlements?.length || 0} 项 · 成本锁定 ${afterRow?.reservedInputTps ?? 0}/${afterRow?.reservedOutputTps ?? 0}`);
    updProgress({
      contractId: contract.id, contractStatus: 'active', entitlements: String(activated?.entitlements?.length || 0),
      reservations: (activated?.reservationIds || []).join(','), contractVersion: activated?.version || 'v1',
      ledgerBeforeIn: String(beforeRow?.reservedInputTps ?? 0), ledgerBeforeOut: String(beforeRow?.reservedOutputTps ?? 0),
      ledgerAfterIn: String(afterRow?.reservedInputTps ?? 0), ledgerAfterOut: String(afterRow?.reservedOutputTps ?? 0),
      ledgerSellableIn: String(afterRow?.sellableInputTps ?? 0), ledgerSellableOut: String(afterRow?.sellableOutputTps ?? 0),
      contractActive: 'yes',
    });
    await saveProgress('service_online', { progress: progressRef.current });
    setContractResult({
      contractId: contract.id, customerId: customer.id, priceId: price.id,
      entitlements: activated?.entitlements || [], reservationIds: activated?.reservationIds || [],
      version: activated?.version || 'v1', supplyVersion: activated?.supplyVersion || '',
      eligible: !!activated?.eligible, ledgerBefore: beforeRow, ledgerAfter: afterRow,
    });
  }, [recordTask, saveProgress, serviceForm, updProgress, updRefs]);

  const runFirstCall = useCallback(async () => {
    const r = refsRef.current;
    if (!r.lineId) throw new Error('请先完成模型与产线步骤');
    if (progressRef.current.servicePublished !== 'yes') throw new Error('请先完成服务发布与路由版本');
    const token = getToken();
    const res = await fetch('/api/v1/production/try', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ productCode: serviceForm.skuCode.trim(), prompt: serviceForm.prompt.trim() || '首笔测试调用', stream: false }),
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 200) }; }
    if (!res.ok) {
      const reason = data?.error?.message || data?.message || `HTTP ${res.status}`;
      const failTask = { label: '首笔测试调用失败', status: 'err' as const, at: new Date().toISOString(), detail: `${reason}；已验收产线与已发布服务保留，未自动创建正式合同` };
      setLastTask(failTask);
      updProgress({ lastTaskLabel: failTask.label, lastTaskStatus: 'err', lastTaskAt: failTask.at, lastTaskDetail: failTask.detail, firstCallStatus: 'failed' });
      if (draftRef.current) {
        try { await persistDraft('service_online', false); } catch {}
      }
      throw new Error(`首笔测试调用失败：${reason}；已验收产线与已发布服务保留，未自动创建正式合同`);
    }
    const reqId = res.headers.get('X-Request-Id') || (typeof data?.id === 'string' ? data.id.replace(/^chatcmpl-/, '') : '');
    if (!reqId) throw new Error('测试调用成功但未返回追踪号');
    const [trace, usage, charges] = await Promise.all([
      apiV2<any>(`/api/v2/requests/${encodeURIComponent(reqId)}/trace`, { allowForbidden: true }),
      apiV2<any>(`/api/v2/usage?requestId=${encodeURIComponent(reqId)}`, { allowForbidden: true }).catch(() => null),
      apiV2<any>(`/api/v2/charges?requestId=${encodeURIComponent(reqId)}`, { allowForbidden: true }).catch(() => null),
    ]);
    const chargeRow = (charges?.items || [])[0] || null;
    const usageRow = (usage?.items || [])[0] || trace?.usages?.[0] || null;
    const attemptRow = (trace?.attempts || [])[0] || null;
    updRefs({ traceId: reqId });
    const next = updCompleted([...completedRef.current, 'service_online']);
    recordTask('首笔测试调用成功', `追踪号 ${reqId} · 路由 ${trace?.decision?.chosenGroup || '—'} · 用量 ${usageRow?.inputTokens ?? 0}/${usageRow?.outputTokens ?? 0}`);
    updProgress({
      firstRequestId: reqId, firstCallStatus: 'success',
      firstCallCost: chargeRow?.amount || attemptRow?.cost || '0',
      firstCallIn: String(usageRow?.inputTokens ?? 0), firstCallOut: String(usageRow?.outputTokens ?? 0),
      firstCallEndpoint: trace?.decision?.chosenGroup || '', firstCallPolicy: trace?.decision?.policyVersion || '',
      traceId: reqId,
    });
    await saveProgress('service_online', { completed: next, progress: progressRef.current, refs: { traceId: reqId } });
    setCallResult({
      requestId: reqId, status: res.status, endpoint: res.headers.get('X-Token-Factory-Endpoint') || '',
      upstream: res.headers.get('X-Token-Factory-Upstream') || '', response: data, trace, usage, charges,
    });
  }, [persistDraft, recordTask, saveProgress, serviceForm, updCompleted, updProgress, updRefs]);

  /* ==================== 导航 / 移交 ==================== */
  const goStepBack = useCallback(async () => {
    const idx = STEP_ORDER.indexOf(stepRef.current);
    if (idx <= 0) return;
    const prev = STEP_ORDER[idx - 1];
    setStep(prev);
    if (draftRef.current && refsRef.current.factoryId) {
      try { await persistDraft(prev, false); } catch {}
    }
    notify('已返回上一步；已创建的资源不会自动撤销', 'ok');
  }, [notify, persistDraft, setStep]);

  const clickStep = useCallback(async (target: StepId) => {
    setStep(target);
    if (draftRef.current && refsRef.current.factoryId) {
      try { await persistDraft(target, false); } catch {}
    }
  }, [persistDraft, setStep]);

  const handoffTarget = useMemo<StepId>(() => {
    const currentIdx = STEP_ORDER.indexOf(step);
    for (let i = currentIdx; i < STEP_ORDER.length; i++) {
      if (!completedSteps.includes(STEP_ORDER[i])) return STEP_ORDER[i];
    }
    return STEP_ORDER[STEP_ORDER.length - 1];
  }, [completedSteps, step]);

  const handoffHref = useMemo(() => {
    const q = new URLSearchParams();
    if (refs.factoryId) q.set('factoryId', refs.factoryId);
    if (draftId) q.set('draftId', draftId);
    if (refs.centerId) q.set('centerId', refs.centerId);
    q.set('step', handoffTarget);
    return `/compute/build?${q.toString()}`;
  }, [draftId, handoffTarget, refs.centerId, refs.factoryId]);

  const copyHandoff = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(handoffHref);
      notify('待办链接已复制', 'ok');
    } catch {
      notify('请手动复制待办链接', 'warn');
    }
  }, [handoffHref, notify]);

  const saveDraftOnly = useCallback(async (tag: string) => {
    await run(tag, async () => {
      if (!refsRef.current.factoryId) throw new Error('完成“中心与工厂”后即可保存草稿并恢复');
      const d = await persistDraft(stepRef.current, true);
      if (d?.id) notify('草稿已保存，可按工厂与草稿恢复', 'ok');
    });
  }, [notify, persistDraft, run]);

  /* ---- 阻塞原因与最近任务 ---- */
  const blockerText = useMemo(() => {
    if (staleRevisions.length > 0) return `引用对象版本已变化（${staleRevisions.length} 项），请重新核对对象版本与权限后再提交`;
    if (blocker) return blocker;
    if (!booted) return '正在读取草稿与权限…';
    const r = refs;
    if (step === 'node_delivery' && (!r.factoryId || !r.centerId)) return '缺少已创建的工厂引用：请先完成第 1 步中心与工厂';
    if (step === 'takeover_env' && r.nodeIds.length === 0) return '缺少已验收节点：请先完成第 2 步节点交付';
    if (step === 'cluster_groups' && r.nodeIds.length < 2) return '集群需要 1 个控制节点与至少 1 个工作节点：请返回第 2 步补充节点验收';
    if (step === 'model_line' && (!r.clusterId || !r.groupId)) return '缺少集群/资源组引用：请先完成第 4 步集群与分组';
    if (step === 'service_online' && !r.lineId) return '缺少已验收产线引用：请先完成第 5 步模型与产线';
    return '';
  }, [blocker, booted, refs, staleRevisions.length, step]);

  const stepMeta = STEP_META[step];
  const isDone = (id: StepId) => completedSteps.includes(id);

  // 已创建对象摘要（仅对象引用别名；不展示任何凭据）
  const referenceRows: [string, string][] = useMemo(() => {
    const rows: [string, string][] = [];
    const push = (label: string, id?: string) => { if (id) rows.push([label, id]); };
    push('中心引用', refs.centerId);
    push('工厂引用', refs.factoryId);
    push('交付批次引用', refs.deliveryId);
    if (refs.nodeIds.length) push('验收节点引用', refs.nodeIds.join('、'));
    if (refs.deviceIds.length) push('设备引用数', `${refs.deviceIds.length} 张卡`);
    push('集群引用', refs.clusterId);
    push('资源组引用', refs.groupId);
    push('配方版本引用', refs.recipeId);
    push('基线引用', refs.baselineId);
    push('产线引用', refs.lineId);
    push('产线版本引用', refs.lineRevisionId);
    push('联合验收引用', refs.placementId);
    push('服务绑定引用', refs.bindingId);
    push('商品引用', refs.productId);
    push('合同引用', refs.contractId);
    push('首笔追踪号', refs.traceId);
    return rows;
  }, [refs]);

  /* ==================== 渲染 ==================== */
  return (
    <div className="wiz-page">
      <div className="page-head">
        <div>
          <div className="page-title">投建向导</div>
          <div className="page-desc">从空中心到首笔调用：六个步骤依次完成中心与工厂、节点交付、接管与环境、集群与分组、模型与产线、服务上线。草稿只保存对象引用与进度，不保存凭据；返回上一步不自动撤销已创建资源。</div>
        </div>
        <div className="flex-c gap8" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={() => go('compute-centers')}>返回算力中心</button>
        </div>
      </div>

      <div className="steps wiz-steps" aria-label="投建步骤">
        {STEP_ORDER.map((id, i) => (
          <React.Fragment key={id}>
            {i > 0 && <span className={`step-line ${isDone(STEP_ORDER[i - 1]) ? 'done' : ''}`} />}
            <button
              type="button"
              className={`step wiz-step-btn ${step === id ? 'on' : ''} ${isDone(id) ? 'done' : ''}`}
              data-wizard-step={id}
              onClick={() => void clickStep(id)}
              aria-current={step === id ? 'step' : undefined}
              title={`第 ${STEP_META[id].n} 步 · ${STEP_META[id].title}`}
            >
              <span className="sn">{STEP_META[id].n}</span>{STEP_META[id].title}
            </button>
          </React.Fragment>
        ))}
      </div>

      {staleRevisions.length > 0 && (
        <AlertBar type="warn">
          <div className="flex-c gap8" style={{ flexWrap: 'wrap' }}>
            <span>恢复发现 {staleRevisions.length} 项引用对象版本已更新，请重新核对版本与权限后再提交。</span>
            <button type="button" className="link" onClick={() => void revalidate()}>重新核对对象版本与权限</button>
          </div>
        </AlertBar>
      )}

      <div className="grid2 wiz-grid mb16">
        <Card
          title={`第 ${stepMeta.n} 步 · ${stepMeta.title}`}
          desc={`负责人：${stepMeta.owner}`}
          actions={<span className="tag info"><i className="dot" />{isDone(step) ? '本步已完成' : '进行中'}</span>}
        >
          <AlertBar type="info">完成条件：{stepMeta.goal}。{stepMeta.nextAction}。</AlertBar>

          {step === 'center_factory' && (
            <div className="wiz-form mt12" aria-label="第 1 步表单">
              <div className="form-grid">
                <div className="lb req">中心编码</div>
                <input className="inp w-full" aria-label="中心编码" value={centerForm.code} onChange={e => setCenterForm({ ...centerForm, code: e.target.value })} placeholder="如 hz-w01" />
                <div className="lb">地域</div>
                <input className="inp w-full" aria-label="地域" value={centerForm.region} onChange={e => setCenterForm({ ...centerForm, region: e.target.value })} />
                <div className="lb">故障域</div>
                <input className="inp w-full" aria-label="故障域" value={centerForm.zone} onChange={e => setCenterForm({ ...centerForm, zone: e.target.value })} />
                <div className="lb">时区</div>
                <input className="inp w-full" aria-label="时区" value={centerForm.timezone} onChange={e => setCenterForm({ ...centerForm, timezone: e.target.value })} />
                <div className="lb">底座连接引用</div>
                <input className="inp w-full" aria-label="底座连接引用" value={centerForm.providerRef} onChange={e => setCenterForm({ ...centerForm, providerRef: e.target.value })} placeholder="连接别名（不保存凭据）" />
                <div className="lb">网络模板引用</div>
                <input className="inp w-full" aria-label="网络模板引用" value={centerForm.networkProfileRef} onChange={e => setCenterForm({ ...centerForm, networkProfileRef: e.target.value })} />
                <div className="lb req">工厂名称</div>
                <input className="inp w-full" aria-label="工厂名称" value={factoryForm.name} onChange={e => setFactoryForm({ ...factoryForm, name: e.target.value })} />
                <div className="lb">首位负责人</div>
                <input className="inp w-full" aria-label="首位负责人" value={factoryForm.ownerId} onChange={e => setFactoryForm({ ...factoryForm, ownerId: e.target.value })} placeholder="默认当前中心管理员" />
                <div className="lb">工厂时区</div>
                <input className="inp w-full" aria-label="工厂时区" value={factoryForm.timezone} onChange={e => setFactoryForm({ ...factoryForm, timezone: e.target.value })} />
              </div>
              <AlertBar type="info">一次事务完成中心验证、工厂、唯一算力池与首份管理员授权；重复提交保持幂等。</AlertBar>
              {refs.centerId && refs.factoryId && (
                <AlertBar type="ok">已创建中心 {progress.centerCode || refs.centerId} 与工厂 {progress.factoryName || refs.factoryId}（唯一池 {progress.poolId || '已生成'}、首份管理员授权已登记）。确认相关角色已获该工厂权限后，保存草稿并进入下一步。</AlertBar>
              )}
              <div className="flex-c gap8 mt12" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" disabled={busy !== ''} onClick={() => void run('step1', submitStep1)}>
                  {busy === 'step1' ? '创建中…' : '创建中心与工厂'}
                </button>
                <button type="button" className="btn pri" disabled={busy !== '' || !(refs.centerId && refs.factoryId)} onClick={() => void saveStep1AndNext()}>
                  {busy === 'step1-save' ? '保存中…' : '保存草稿并进入下一步'}
                </button>
                <button type="button" className="btn" disabled={busy !== '' || !draftId} onClick={() => void saveDraftOnly('save1')}>保存草稿</button>
              </div>
            </div>
          )}

          {step === 'node_delivery' && (
            <div className="wiz-form mt12" aria-label="第 2 步表单">
              <div className="form-grid">
                <div className="lb req">交付批次号</div>
                <input className="inp w-full" aria-label="交付批次号" value={deliveryForm.externalId} onChange={e => setDeliveryForm({ ...deliveryForm, externalId: e.target.value })} />
                <div className="lb">底座来源</div>
                <input className="inp w-full" aria-label="底座来源" value={deliveryForm.providerId} onChange={e => setDeliveryForm({ ...deliveryForm, providerId: e.target.value })} />
                <div className="lb req">机型</div>
                <input className="inp w-full" aria-label="交付机型" value={deliveryForm.machine} onChange={e => setDeliveryForm({ ...deliveryForm, machine: e.target.value })} />
                <div className="lb req">节点数</div>
                <input className="inp w-full" aria-label="节点数" type="number" min={1} max={8} value={deliveryForm.nodeCount} onChange={e => setDeliveryForm({ ...deliveryForm, nodeCount: e.target.value })} />
                <div className="lb req">单节点卡数</div>
                <input className="inp w-full" aria-label="单节点卡数" type="number" min={1} max={64} value={deliveryForm.cardsPerNode} onChange={e => setDeliveryForm({ ...deliveryForm, cardsPerNode: e.target.value })} />
                <div className="lb">序列号前缀</div>
                <input className="inp w-full" aria-label="序列号前缀" value={deliveryForm.serialPrefix} onChange={e => setDeliveryForm({ ...deliveryForm, serialPrefix: e.target.value })} />
                <div className="lb">租期开始</div>
                <input className="inp w-full" aria-label="租期开始" value={deliveryForm.billFrom} onChange={e => setDeliveryForm({ ...deliveryForm, billFrom: e.target.value })} />
                <div className="lb">租期结束</div>
                <input className="inp w-full" aria-label="租期结束" value={deliveryForm.billTo} onChange={e => setDeliveryForm({ ...deliveryForm, billTo: e.target.value })} />
                <div className="lb">本批清单</div>
                <div className="sub wiz-list-preview">共 {nodeCount} 台节点、{totalCards} 张卡；系统自动生成节点序列号与每卡 UUID，重复序列号/重复卡/差异机将被隔离并阻断。</div>
              </div>
              <AlertBar type="info">支持整机部分验收与继续等待余量；至少一台完整验收后可继续。</AlertBar>
              <div className="flex-c gap8 mt12" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" disabled={busy !== ''} onClick={() => void run('step2', submitStep2)}>
                  {busy === 'step2' ? '验收中…' : '提交交付并验收节点'}
                </button>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void saveDraftOnly('save2')}>保存草稿</button>
              </div>
            </div>
          )}

          {step === 'takeover_env' && (
            <div className="wiz-form mt12" aria-label="第 3 步表单">
              <div className="sub mb8">本次投建节点：{refs.nodeIds.length ? refs.nodeIds.join('、') : '尚未验收节点'}</div>
              <div className="form-grid">
                <div className="lb">接管模板</div>
                <select className="inp w-full" aria-label="接管模板" value={takeoverForm.template} onChange={e => setTakeoverForm({ ...takeoverForm, template: e.target.value })}>
                  <option value="标准 GPU 接管模板">标准 GPU 接管模板</option>
                  <option value="专用隔离模板">专用隔离模板</option>
                </select>
                <div className="lb req">凭据引用</div>
                <input className="inp w-full" aria-label="凭据引用" value={takeoverForm.credentialRef} onChange={e => setTakeoverForm({ ...takeoverForm, credentialRef: e.target.value })} placeholder="凭据别名引用（不保存真实凭据）" />
                <div className="lb">主机身份依据</div>
                <input className="inp w-full" aria-label="主机身份依据" value={takeoverForm.hostFingerprint} onChange={e => setTakeoverForm({ ...takeoverForm, hostFingerprint: e.target.value })} placeholder="默认按节点自动校验虚拟指纹；可填 fp-<nodeId>" />
                <div className="lb">Agent 版本</div>
                <input className="inp w-full" aria-label="Agent 版本" value={takeoverForm.agentVersion} onChange={e => setTakeoverForm({ ...takeoverForm, agentVersion: e.target.value })} />
                <div className="lb">驱动版本</div>
                <input className="inp w-full" aria-label="驱动版本" value={takeoverForm.driverVersion} onChange={e => setTakeoverForm({ ...takeoverForm, driverVersion: e.target.value })} />
                <div className="lb">运行时版本</div>
                <input className="inp w-full" aria-label="运行时版本" value={takeoverForm.runtimeVersion} onChange={e => setTakeoverForm({ ...takeoverForm, runtimeVersion: e.target.value })} />
              </div>
              <AlertBar type="info">逐项核对主机身份、安装 Agent、注册与自检；失败节点可移出本次选择。凭据仅使用引用别名，不落库、不回传。</AlertBar>
              <div className="flex-c gap8 mt12" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" disabled={busy !== ''} onClick={() => void run('step3', submitStep3)}>
                  {busy === 'step3' ? '接管中…' : '完成接管、Agent 注册与自检'}
                </button>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void saveDraftOnly('save3')}>保存草稿</button>
              </div>
            </div>
          )}

          {step === 'cluster_groups' && (
            <div className="wiz-form mt12" aria-label="第 4 步表单">
              <div className="form-grid">
                <div className="lb req">集群名称</div>
                <input className="inp w-full" aria-label="集群名称" value={clusterForm.name} onChange={e => setClusterForm({ ...clusterForm, name: e.target.value })} />
                <div className="lb">Kubernetes 版本</div>
                <input className="inp w-full" aria-label="Kubernetes 版本" value={clusterForm.k8sVersion} onChange={e => setClusterForm({ ...clusterForm, k8sVersion: e.target.value })} />
                <div className="lb">Pod 网段</div>
                <input className="inp w-full" aria-label="Pod 网段" value={clusterForm.podCidr} onChange={e => setClusterForm({ ...clusterForm, podCidr: e.target.value })} />
                <div className="lb">Service 网段</div>
                <input className="inp w-full" aria-label="Service 网段" value={clusterForm.serviceCidr} onChange={e => setClusterForm({ ...clusterForm, serviceCidr: e.target.value })} />
                <div className="lb req">控制节点</div>
                <select className="inp w-full" aria-label="控制节点" value={clusterForm.controlNodeId} onChange={e => setClusterForm({ ...clusterForm, controlNodeId: e.target.value })}>
                  <option value="">选择控制节点</option>
                  {refs.nodeIds.map(nid => <option key={nid} value={nid}>{nid}</option>)}
                </select>
                <div className="lb req">工作节点</div>
                <input className="inp w-full" aria-label="工作节点" value={clusterForm.workerNodeIds} onChange={e => setClusterForm({ ...clusterForm, workerNodeIds: e.target.value })} placeholder="逗号分隔的工作节点引用" />
                <div className="lb req">资源组名称</div>
                <input className="inp w-full" aria-label="资源组名称" value={clusterForm.groupName} onChange={e => setClusterForm({ ...clusterForm, groupName: e.target.value })} />
                <div className="lb">用途</div>
                <select className="inp w-full" aria-label="资源组用途" value={clusterForm.purpose} onChange={e => setClusterForm({ ...clusterForm, purpose: e.target.value })}>
                  <option value="inference">推理</option>
                  <option value="trial_rent">试租</option>
                  <option value="control_plane">控制面</option>
                  <option value="storage">存储</option>
                </select>
                <div className="lb">隔离方式</div>
                <select className="inp w-full" aria-label="隔离方式" value={clusterForm.isolation} onChange={e => setClusterForm({ ...clusterForm, isolation: e.target.value })}>
                  <option value="shared">共享</option>
                  <option value="tenant">专属</option>
                  <option value="exclusive">专属部署</option>
                </select>
                <div className="lb">配额（卡）</div>
                <input className="inp w-full" aria-label="配额卡数" type="number" value={clusterForm.quota} onChange={e => setClusterForm({ ...clusterForm, quota: e.target.value })} />
                <div className="lb">分配窗口起</div>
                <input className="inp w-full" aria-label="分配窗口起" value={clusterForm.from} onChange={e => setClusterForm({ ...clusterForm, from: e.target.value })} />
                <div className="lb">分配窗口止</div>
                <input className="inp w-full" aria-label="分配窗口止" value={clusterForm.to} onChange={e => setClusterForm({ ...clusterForm, to: e.target.value })} />
              </div>
              <AlertBar type="info">集群须通过全部调度探测且无跳过节点；资源组从集群可用空卡中分配，冲突卡会定位到设备。</AlertBar>
              <div className="flex-c gap8 mt12" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" disabled={busy !== ''} onClick={() => void run('step4', submitStep4)}>
                  {busy === 'step4' ? '创建中…' : '创建集群、资源组并分配空卡'}
                </button>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void saveDraftOnly('save4')}>保存草稿</button>
              </div>
            </div>
          )}

          {step === 'model_line' && (
            <div className="wiz-form mt12" aria-label="第 5 步表单">
              <div className="form-grid">
                <div className="lb req">模型标识</div>
                <input className="inp w-full" aria-label="模型标识" value={lineForm.modelId} onChange={e => setLineForm({ ...lineForm, modelId: e.target.value })} />
                <div className="lb req">引擎摘要</div>
                <input className="inp w-full" aria-label="引擎摘要" value={lineForm.engineDigest} onChange={e => setLineForm({ ...lineForm, engineDigest: e.target.value })} />
                <div className="lb req">权重镜像引用</div>
                <input className="inp w-full" aria-label="权重镜像引用" value={lineForm.imageRef} onChange={e => setLineForm({ ...lineForm, imageRef: e.target.value })} />
                <div className="lb req">分词器引用</div>
                <input className="inp w-full" aria-label="分词器引用" value={lineForm.tokenizerRef} onChange={e => setLineForm({ ...lineForm, tokenizerRef: e.target.value })} />
                <div className="lb">拓扑</div>
                <select className="inp w-full" aria-label="产线拓扑" value={lineForm.topology} onChange={e => setLineForm({ ...lineForm, topology: e.target.value })}>
                  <option value="mixed">混合线（单全量组）</option>
                  <option value="split">分离线</option>
                </select>
                <div className="lb">精度</div>
                <input className="inp w-full" aria-label="精度" value={lineForm.precision} onChange={e => setLineForm({ ...lineForm, precision: e.target.value })} />
                <div className="lb">机型</div>
                <input className="inp w-full" aria-label="产线机型" value={lineForm.machine} onChange={e => setLineForm({ ...lineForm, machine: e.target.value })} />
                <div className="lb">角色组卡数</div>
                <input className="inp w-full" aria-label="每副本卡数" type="number" value={lineForm.cardsPerReplica} onChange={e => setLineForm({ ...lineForm, cardsPerReplica: e.target.value })} />
                <div className="lb">副本数</div>
                <input className="inp w-full" aria-label="副本数" type="number" value={lineForm.replicas} onChange={e => setLineForm({ ...lineForm, replicas: e.target.value })} />
                <div className="lb">产线名称</div>
                <input className="inp w-full" aria-label="产线名称" value={lineForm.lineName} onChange={e => setLineForm({ ...lineForm, lineName: e.target.value })} />
                <div className="lb">验证时间窗起</div>
                <input className="inp w-full" aria-label="验证时间窗起" value={lineForm.windowStart} onChange={e => setLineForm({ ...lineForm, windowStart: e.target.value })} />
                <div className="lb">验证时间窗止</div>
                <input className="inp w-full" aria-label="验证时间窗止" value={lineForm.windowEnd} onChange={e => setLineForm({ ...lineForm, windowEnd: e.target.value })} />
              </div>
              <AlertBar type="info">配方与基线由模型工程师与质量确认；产线预热通过后检查资源组空卡并完成联合验收。</AlertBar>
              <div className="flex-c gap8 mt12" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" disabled={busy !== ''} onClick={() => void run('step5', submitStep5)}>
                  {busy === 'step5' ? '投产中…' : '创建产线并完成联合验收'}
                </button>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void saveDraftOnly('save5')}>保存草稿</button>
              </div>
            </div>
          )}

          {step === 'service_online' && (
            <div className="wiz-form mt12" aria-label="第 6 步表单">
              <div className="form-grid">
                <div className="lb req">服务标识</div>
                <input className="inp w-full" aria-label="服务标识" value={serviceForm.serviceId} onChange={e => setServiceForm({ ...serviceForm, serviceId: e.target.value })} />
                <div className="lb req">商品编码</div>
                <input className="inp w-full" aria-label="商品编码" value={serviceForm.skuCode} onChange={e => setServiceForm({ ...serviceForm, skuCode: e.target.value })} />
                <div className="lb">商品名称</div>
                <input className="inp w-full" aria-label="商品名称" value={serviceForm.productName} onChange={e => setServiceForm({ ...serviceForm, productName: e.target.value })} />
                <div className="lb">商品类型</div>
                <select className="inp w-full" aria-label="商品类型" value={serviceForm.kind} onChange={e => setServiceForm({ ...serviceForm, kind: e.target.value })}>
                  <option value="smart">智能路由</option>
                  <option value="designated">指定模型</option>
                </select>
                <div className="lb req">候选端点</div>
                <input className="inp w-full" aria-label="候选端点" value={serviceForm.endpointId} onChange={e => setServiceForm({ ...serviceForm, endpointId: e.target.value })} />
                <div className="lb">灰度权重</div>
                <input className="inp w-full" aria-label="灰度权重" type="number" value={serviceForm.weight} onChange={e => setServiceForm({ ...serviceForm, weight: e.target.value })} />
                <div className="lb">路由版本</div>
                <input className="inp w-full" aria-label="路由版本" value={serviceForm.policyVersion} onChange={e => setServiceForm({ ...serviceForm, policyVersion: e.target.value })} />
                <div className="lb">限流 RPM</div>
                <input className="inp w-full" aria-label="限流 RPM" type="number" value={serviceForm.rpm} onChange={e => setServiceForm({ ...serviceForm, rpm: e.target.value })} />
                <div className="lb">限流 TPM</div>
                <input className="inp w-full" aria-label="限流 TPM" type="number" value={serviceForm.tpm} onChange={e => setServiceForm({ ...serviceForm, tpm: e.target.value })} />
                <div className="lb">测试项目</div>
                <input className="inp w-full" aria-label="测试项目" value={serviceForm.testProject} onChange={e => setServiceForm({ ...serviceForm, testProject: e.target.value })} />
                <div className="lb">测试提示词</div>
                <input className="inp w-full" aria-label="测试提示词" value={serviceForm.prompt} onChange={e => setServiceForm({ ...serviceForm, prompt: e.target.value })} />
                <div className="lb req">客户名称</div>
                <input className="inp w-full" aria-label="客户名称" value={serviceForm.customerName} onChange={e => setServiceForm({ ...serviceForm, customerName: e.target.value })} />
                <div className="lb">保障输入 TPS</div>
                <input className="inp w-full" aria-label="保障输入 TPS" type="number" value={serviceForm.inputTps} onChange={e => setServiceForm({ ...serviceForm, inputTps: e.target.value })} />
                <div className="lb">保障输出 TPS</div>
                <input className="inp w-full" aria-label="保障输出 TPS" type="number" value={serviceForm.outputTps} onChange={e => setServiceForm({ ...serviceForm, outputTps: e.target.value })} />
                <div className="lb">服务窗口起</div>
                <input className="inp w-full" aria-label="服务窗口起" value={serviceForm.validFrom} onChange={e => setServiceForm({ ...serviceForm, validFrom: e.target.value })} />
                <div className="lb">服务窗口止</div>
                <input className="inp w-full" aria-label="服务窗口止" value={serviceForm.validTo} onChange={e => setServiceForm({ ...serviceForm, validTo: e.target.value })} />
                <div className="lb">输入单价</div>
                <input className="inp w-full" aria-label="输入单价" value={serviceForm.priceInput} onChange={e => setServiceForm({ ...serviceForm, priceInput: e.target.value })} />
                <div className="lb">命中单价</div>
                <input className="inp w-full" aria-label="命中单价" value={serviceForm.priceHit} onChange={e => setServiceForm({ ...serviceForm, priceHit: e.target.value })} />
                <div className="lb">输出单价</div>
                <input className="inp w-full" aria-label="输出单价" value={serviceForm.priceOutput} onChange={e => setServiceForm({ ...serviceForm, priceOutput: e.target.value })} />
              </div>
              <AlertBar type="info">发布服务接入与路由版本后，试调用前必须先由商务明确开通有效权益合同；任何一步失败都保留已验收产线，不自动创建正式合同。</AlertBar>
              <div className="flex-c gap8 mt12" style={{ flexWrap: 'wrap' }}>
                <button type="button" className="btn pri" disabled={busy !== ''} onClick={() => void run('svc-publish', publishService)}>
                  {busy === 'svc-publish' ? '发布中…' : '保存并发布服务接入'}
                </button>
                <button type="button" className="btn" disabled={busy !== '' || progress.servicePublished !== 'yes'} onClick={() => void run('contract', openContract)}>
                  {busy === 'contract' ? '开通中…' : '创建并开通权益合同'}
                </button>
                <button type="button" className="btn pri" disabled={busy !== '' || progress.servicePublished !== 'yes'} onClick={() => void run('first-call', runFirstCall)}>
                  {busy === 'first-call' ? '调用中…' : '发起首笔测试调用'}
                </button>
                <button type="button" className="btn" disabled={busy !== ''} onClick={() => void saveDraftOnly('save6')}>保存草稿</button>
              </div>
            </div>
          )}

          <div className="flex-c gap8 mt16" style={{ flexWrap: 'wrap' }}>
            <button type="button" className="btn" disabled={busy !== '' || step === 'center_factory'} onClick={() => void goStepBack()}>上一步</button>
            <button type="button" className="btn" disabled={busy !== ''} onClick={() => void revalidate()}>重新核对对象版本与权限</button>
          </div>
        </Card>

        <div className="wiz-side">
          <Card title="本步状态与移交">
            <div className="wiz-kv">
              <div className="k">负责人</div><div className="v">{stepMeta.owner}</div>
              <div className="k">当前操作人</div><div className="v">{operator.name ? `${operator.name}${operator.role ? `（${operator.role}）` : ''}` : '—'}</div>
              <div className="k">完成条件</div><div className="v">{stepMeta.goal}</div>
              <div className="k">下一动作</div><div className="v">{stepMeta.nextAction}</div>
              <div className="k">草稿</div><div className="v">{draftId ? `已保存 · ${draftId}` : (refs.factoryId ? '可保存' : '完成第 1 步后可保存')}</div>
            </div>
            {blockerText && (
              <div className="mt12">
                <AlertBar type="warn"><span data-wizard-blocker="1">{blockerText}</span></AlertBar>
              </div>
            )}
            <div className="mt12">
              <div className="sub mb8">最近任务</div>
              {lastTask ? (
                <div className={`wiz-task ${lastTask.status}`}>
                  <span className={`tag ${lastTask.status === 'ok' ? 'ok' : lastTask.status === 'err' ? 'err' : 'warn'}`}><i className="dot" />{lastTask.status === 'ok' ? '完成' : lastTask.status === 'err' ? '失败' : '待确认'}</span>
                  <span className="wiz-task-label">{lastTask.label}</span>
                  <span className="sub wiz-task-time">{fmtTime(lastTask.at)}</span>
                  {lastTask.detail && <div className="sub wiz-task-detail">{lastTask.detail}</div>}
                </div>
              ) : <div className="sub">本步尚无操作任务</div>}
            </div>
          </Card>

          <Card title="跨角色移交与草稿恢复" className="mt12">
            <div className="sub mb8">待办链接携带工厂、草稿与目标步骤；接手人按自身权限打开即可恢复并继续，不产生审批任务。</div>
            <div className="flex-c gap8" style={{ flexWrap: 'wrap' }}>
              <a className="link wiz-handoff" data-wizard-handoff="1" href={handoffHref}>打开移交待办链接（{STEP_META[handoffTarget].title} · {STEP_META[handoffTarget].owner}）</a>
              <button type="button" className="link" onClick={() => void copyHandoff()}>复制链接</button>
            </div>
            <div className="sub mt8 wiz-id">链接路径：{handoffHref}</div>
            <div className="sub mt8">退出后按工厂与草稿编号恢复，系统重新校验对象版本与权限；返回上一步不会撤销已创建资源。</div>
          </Card>

          <Card title="已创建对象引用" className="mt12">
            {referenceRows.length === 0 ? <div className="sub">尚无已创建对象引用</div> : (
              <div className="wiz-refs">
                {referenceRows.map(([label, id]) => (
                  <React.Fragment key={label}><div className="k">{label}</div><div className="v mono wiz-id">{id}</div></React.Fragment>
                ))}
              </div>
            )}
            <div className="sub mt8">草稿不保存凭据；凭据仅使用引用别名；不展示研发阶段编号。</div>
          </Card>
        </div>
      </div>

      {/* ==================== 服务上线结果 ==================== */}
      {step === 'service_online' && serviceResult && (
        <Card title="服务接入与路由版本" className="mb16">
          <div className="wiz-kv">
            <div className="k">服务绑定</div><div className="v mono wiz-id">{serviceResult.binding?.id || '—'} · {serviceResult.binding?.status || '—'}</div>
            <div className="k">候选端点</div><div className="v mono wiz-id">{serviceResult.endpointId || '—'}</div>
            <div className="k">商品与供给</div><div className="v mono wiz-id">{serviceResult.skuCode || '—'} · {serviceResult.route?.lineId || '—'}</div>
            <div className="k">路由版本</div><div className="v">{serviceResult.policy?.version || serviceForm.policyVersion} · 权重 {serviceResult.weight}</div>
            <div className="k">限流与测试项目</div><div className="v">{serviceResult.rpm} RPM / {serviceResult.tpm} TPM · {serviceResult.testProject || '—'}</div>
          </div>
        </Card>
      )}

      {step === 'service_online' && contractResult && (
        <Card title="权益合同与产能台账变化" className="mb16">
          <div className="grid2">
            <div className="wiz-kv">
              <div className="k">合同</div><div className="v mono wiz-id">{contractResult.contractId} · 版本 {contractResult.version} · 有效</div>
              <div className="k">权益</div><div className="v">{contractResult.entitlements?.length || 0} 项权益已生效{contractResult.eligible ? '（供给资格通过）' : '（资格待复核）'}</div>
              <div className="k">保障锁定额度</div><div className="v">{(contractResult.reservationIds || []).length} 条锁定 · {contractResult.supplyVersion || '—'}</div>
            </div>
            <div className="wiz-kv">
              <div className="k">锁定前</div><div className="v">{fmtNum(contractResult.ledgerBefore?.reservedInputTps ?? 0)} 输入 / {fmtNum(contractResult.ledgerBefore?.reservedOutputTps ?? 0)} 输出</div>
              <div className="k">锁定后</div><div className="v">{fmtNum(contractResult.ledgerAfter?.reservedInputTps ?? 0)} 输入 / {fmtNum(contractResult.ledgerAfter?.reservedOutputTps ?? 0)} 输出</div>
              <div className="k">剩余可售</div><div className="v">{fmtNum(contractResult.ledgerAfter?.sellableInputTps ?? 0)} 输入 / {fmtNum(contractResult.ledgerAfter?.sellableOutputTps ?? 0)} 输出</div>
              <div className="k">窗口</div><div className="v">{contractResult.ledgerAfter?.windowStart || serviceForm.validFrom} ~ {contractResult.ledgerAfter?.windowEnd || serviceForm.validTo}</div>
            </div>
          </div>
        </Card>
      )}

      {step === 'service_online' && callResult && (
        <Card title="首笔测试调用结果" className="mb16">
          <div className="wiz-kv">
            <div className="k">首笔追踪号</div><div className="v mono wiz-id" data-wizard-trace={callResult.requestId}>{callResult.requestId}</div>
            <div className="k">路由选择</div><div className="v mono wiz-id">{callResult.trace?.decision?.chosenGroup || callResult.endpoint || '—'} · 策略 {callResult.trace?.decision?.policyVersion || '—'}</div>
            <div className="k">尝试与结果</div><div className="v">{(callResult.trace?.attempts || []).map((a: any) => `第${a.attemptNo}次 ${a.outcome || '—'}`).join('；') || '—'}</div>
            <div className="k">用量</div><div className="v">
              {(() => {
                const u = callResult.usage?.items?.[0] || callResult.trace?.usages?.[0] || {};
                return `输入 ${fmtNum(u.inputTokens ?? 0)} · 缓存命中 ${fmtNum(u.hitTokens ?? u.cachedTokens ?? 0)} · 输出 ${fmtNum(u.outputTokens ?? 0)}`;
              })()}
            </div>
            <div className="k">费用 / 成本</div><div className="v">
              {(() => {
                const c = callResult.charges?.items?.[0];
                const a = callResult.trace?.attempts?.[0];
                if (!c && !a) return '—';
                return `${c?.amount ?? a?.cost ?? '—'} ${c?.currency || ''}（${c?.status || a?.outcome || '—'}）`;
              })()}
            </div>
          </div>
          <div className="sub mt8">已验收产线与已开通权益保持有效；最后一步不自动创建正式合同。</div>
        </Card>
      )}

      <div className="sub" style={{ marginTop: 8 }}>模式：模拟环境（内置模拟底座，未接触真实机器或凭据；界面不展示研发阶段编号）</div>
    </div>
  );
}
