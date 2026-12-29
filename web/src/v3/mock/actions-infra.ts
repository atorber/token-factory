import type {
  ActionResult, AlertRecord, BaselineRecord, Center, Cluster, Factory, ImageVersion, ModelCategory, ModelRecord, NodeRecord,
  RecipeRecord, RecipeTemplate, ResourceGroup, TaskRecord, V3State, GuideState,
} from './types';
import { ActionContext, fail, failWithAudit, nextId, ok, pushAudit } from './actions-utils';
import {
  computeLedger, validateRecipeImage, MODEL_CATEGORY_VALUES, isRecipeEligibleModel, recipeScopeError,
} from './selectors';
import { lenderDeptOf, deptOfGuarantee } from './depts';
import { clearImageDerived, deriveFromImage, imageMatchesChip, syncImagesAlias } from './image-utils';
import { normalizeChipModel, normalizeVendor } from './depts';
import { reconcileState } from './reconcile';
import { addMinutesIso, formatShDateTime, parseMs, toShDay, toShIso } from './time';

function requireFactory(state: V3State): Factory | null {
  return state.factory;
}

/* ==================== 算力中心 / 工厂 / 节点 ==================== */

export function registerCenter(state: V3State, payload: { name: string; code?: string; region?: string; room?: string; operator?: string }, ctx: ActionContext): ActionResult<Center> {
  const name = (payload?.name || '').trim();
  if (!name) return fail('请填写中心名称', 'VALIDATION', { actionLabel: '登记算力中心', objectType: 'center', objectName: name || '（未命名）' });
  const code = (payload.code || '').trim() || nextId(state, 'center', 'DC', 2);
  if (state.centers.some((c) => c.code === code || c.id === code)) {
    return fail(`中心编码 ${code} 已存在，请更换编码`, 'DUPLICATE', { actionLabel: '登记算力中心', objectType: 'center', objectId: code, objectName: name });
  }
  if (state.centers.some((c) => c.name === name)) {
    return fail(`中心名称「${name}」已存在`, 'DUPLICATE', { actionLabel: '登记算力中心', objectType: 'center', objectName: name });
  }
  const center: Center = {
    id: code, name, code, region: (payload.region || '').trim() || '待补充',
    room: (payload.room || '').trim() || '待补充', operator: (payload.operator || '').trim() || '演示运营方',
    createdAt: state.clock, factoryId: null,
  };
  state.centers.push(center);
  pushAudit(state, ctx, { action: 'center.register', actionLabel: '登记算力中心', objectType: 'center', objectId: center.id, objectName: center.name, after: center });
  return ok(center);
}

export function updateCenter(state: V3State, payload: { centerId: string; patch: Partial<Center> }, ctx: ActionContext): ActionResult<Center> {
  const c = state.centers.find((x) => x.id === payload.centerId);
  if (!c) return fail(`未找到算力中心 ${payload.centerId}`, 'NOT_FOUND', { actionLabel: '修改算力中心', objectType: 'center', objectId: payload.centerId });
  const before = { ...c };
  if (payload.patch.name !== undefined) {
    const n = payload.patch.name.trim();
    if (!n) return fail('中心名称不能为空', 'VALIDATION', { actionLabel: '修改算力中心', objectType: 'center', objectId: c.id, objectName: c.name });
    c.name = n;
  }
  if (payload.patch.region !== undefined) c.region = payload.patch.region;
  if (payload.patch.room !== undefined) c.room = payload.patch.room;
  if (payload.patch.operator !== undefined) c.operator = payload.patch.operator;
  pushAudit(state, ctx, { action: 'center.update', actionLabel: '修改算力中心', objectType: 'center', objectId: c.id, objectName: c.name, before, after: c });
  return ok(c);
}

export function createFactory(state: V3State, payload: { name: string; code?: string; centerId: string; owner?: string; timezone?: string; gatewayUrl?: string }, ctx: ActionContext): ActionResult<Factory> {
  if (state.factory) {
    return fail(`已有工厂「${state.factory.name}」，单厂模式请进入工厂设置管理`, 'FACTORY_EXISTS', { actionLabel: '新建工厂', objectType: 'factory', objectId: state.factory.id, objectName: state.factory.name });
  }
  const name = (payload?.name || '').trim();
  if (!name) return fail('请填写工厂名称', 'VALIDATION', { actionLabel: '新建工厂', objectType: 'factory', objectName: name || '（未命名）' });
  const center = state.centers.find((c) => c.id === payload.centerId || c.code === payload.centerId);
  if (!center) return fail(`请选择已登记的算力中心（未找到 ${payload.centerId || '—'}）`, 'VALIDATION', { actionLabel: '新建工厂', objectType: 'factory', objectName: name });
  if (state.centers.some((c) => c.factoryId)) return fail('该中心已有所属工厂', 'CONFLICT', { actionLabel: '新建工厂', objectType: 'factory', objectName: name });
  const code = (payload.code || '').trim() || nextId(state, 'factory', 'F', 2);
  if (state.centers.some((c) => c.factoryId === code)) return fail(`工厂编码 ${code} 重复`, 'DUPLICATE', { actionLabel: '新建工厂', objectType: 'factory', objectId: code, objectName: name });
  const timezone = (payload.timezone || 'Asia/Shanghai').trim();
  if (timezone !== 'Asia/Shanghai') {
    return fail('V3.0 MVP 仅支持 Asia/Shanghai 统计时区', 'VALIDATION', { actionLabel: '新建工厂', objectType: 'factory', objectId: code, objectName: name });
  }
  const factory: Factory = {
    id: code, name, code, centerId: center.id, owner: (payload.owner || '').trim() || '待指定',
    timezone, gatewayUrl: (payload.gatewayUrl || '').trim() || 'mock://gateway/' + code.toLowerCase(),
    status: 'building', createdAt: state.clock, updatedAt: state.clock, ownershipLocked: false, timezoneLocked: false,
  };
  state.factory = factory;
  center.factoryId = factory.id;
  if (!state.settings.gatewayUrl || state.settings.gatewayUrl === 'mock://gateway') state.settings.gatewayUrl = factory.gatewayUrl;
  pushAudit(state, ctx, { action: 'factory.create', actionLabel: '新建工厂', objectType: 'factory', objectId: factory.id, objectName: factory.name, after: factory });
  return ok(factory);
}

export function updateFactorySettings(state: V3State, payload: { name?: string; code?: string; owner?: string; centerId?: string; timezone?: string; gatewayUrl?: string; factoryNote?: string }, ctx: ActionContext): ActionResult<Factory> {
  const f = state.factory;
  if (!f) return fail('尚未建厂，无法修改工厂设置', 'NOT_FOUND', { actionLabel: '修改工厂设置', objectType: 'factory' });
  const before = { ...f };
  if (payload.centerId !== undefined && payload.centerId !== f.centerId) {
    if (f.ownershipLocked || state.lines.length > 0) return fail('工厂已投产，归属中心受保护，不可修改', 'LOCKED', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    const c = state.centers.find((x) => x.id === payload.centerId);
    if (!c) return fail(`成本中心 ${payload.centerId} 不存在`, 'VALIDATION', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    if (c.factoryId && c.factoryId !== f.id) return fail('目标中心已归属其他工厂', 'CONFLICT', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    const old = state.centers.find((x) => x.id === f.centerId);
    if (old) old.factoryId = null;
    c.factoryId = f.id;
    f.centerId = c.id;
  }
  if (payload.timezone !== undefined && payload.timezone !== f.timezone) {
    if (f.timezoneLocked) return fail('工厂已投产，统计时区受保护，不可修改', 'LOCKED', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    if (payload.timezone !== 'Asia/Shanghai') return fail('V3.0 MVP 仅支持 Asia/Shanghai 统计时区', 'VALIDATION', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    f.timezone = payload.timezone;
    state.settings.timezone = payload.timezone;
  }
  if (payload.code !== undefined) {
    const nextCode = payload.code.trim();
    if (!nextCode) return fail('工厂编码不能为空', 'VALIDATION', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    if (nextCode !== f.code) {
      if (f.ownershipLocked || f.timezoneLocked || state.lines.length > 0) {
        return fail('工厂已投产，工厂编码受保护，不可修改', 'LOCKED', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
      }
      f.code = nextCode;
    }
  }
  if (payload.name !== undefined) {
    const n = payload.name.trim();
    if (!n) return fail('工厂名称不能为空', 'VALIDATION', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id });
    f.name = n;
  }
  if (payload.owner !== undefined) f.owner = payload.owner.trim() || f.owner;
  if (payload.gatewayUrl !== undefined) {
    const gw = payload.gatewayUrl.trim();
    if (!gw) return fail('统一网关地址不能为空', 'VALIDATION', { actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name });
    f.gatewayUrl = gw;
    state.settings.gatewayUrl = gw;
  }
  if (payload.factoryNote !== undefined) state.settings.factoryNote = payload.factoryNote;
  f.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'factory.update', actionLabel: '修改工厂设置', objectType: 'factory', objectId: f.id, objectName: f.name, before, after: f });
  return ok(f);
}

interface NodeInput {
  name?: string; id?: string; ip: string; vendor?: string; model?: string;
  cards?: number; hourlyRate?: number; leaseStart: string; leaseEnd: string;
}

function normalizeNodeInput(raw: NodeInput, state: V3State, index: number, errors: Array<{ index: number; error: string }>): NodeRecord | null {
  const name = (raw.name || raw.id || '').trim();
  if (!name) { errors.push({ index, error: '节点标识不能为空' }); return null; }
  if (state.nodes.some((n) => n.name === name || n.id === name)) { errors.push({ index, error: `节点重号：${name} 已登记` }); return null; }
  const ip = (raw.ip || '').trim();
  if (!ip) { errors.push({ index, error: `节点 ${name} 缺少管理 IP` }); return null; }
  if (state.nodes.some((n) => n.ip === ip)) { errors.push({ index, error: `节点 ${name} 管理 IP ${ip} 重复` }); return null; }
  const vendor = (raw.vendor || '').trim();
  const model = (raw.model || '').trim();
  const spec = state.deviceCatalog.find((d) => d.model === model && (!vendor || d.vendor === vendor)) || state.deviceCatalog.find((d) => d.model === model);
  if (!spec) { errors.push({ index, error: `节点 ${name} 机型 ${vendor || ''} ${model || '（未填）'} 不在机型字典中` }); return null; }
  const cards = raw.cards !== undefined && raw.cards !== null && raw.cards !== ('' as unknown as number) ? Number(raw.cards) : spec.cards;
  if (!Number.isFinite(cards) || cards <= 0) { errors.push({ index, error: `节点 ${name} 卡数无效` }); return null; }
  const hourlyRate = raw.hourlyRate !== undefined && raw.hourlyRate !== null && raw.hourlyRate !== ('' as unknown as number) ? Number(raw.hourlyRate) : spec.hourlyRate;
  if (!Number.isFinite(hourlyRate) || hourlyRate <= 0) { errors.push({ index, error: `节点 ${name} 整机小时租金无效` }); return null; }
  if (!raw.leaseStart || !raw.leaseEnd) { errors.push({ index, error: `节点 ${name} 缺少租期` }); return null; }
  const ls = parseMs(`${raw.leaseStart}T00:00:00+08:00`);
  const le = parseMs(`${raw.leaseEnd}T23:59:59+08:00`);
  if (!Number.isFinite(ls) || !Number.isFinite(le)) { errors.push({ index, error: `节点 ${name} 租期格式无效（应为 YYYY-MM-DD）` }); return null; }
  if (le <= ls) { errors.push({ index, error: `节点 ${name} 租期结束须晚于开始` }); return null; }
  return {
    id: name, name, centerId: state.centers[0]?.id || 'DC01', ip, vendor: spec.vendor, model: spec.model,
    chipLabel: spec.chipLabel, cards, hourlyRate,
    leaseStart: toShIso(ls), leaseEnd: toShIso(le),
    factoryId: null, assignedAt: null, clusterId: null, groupId: null,
    health: 'healthy', fault: false, isolated: false, faultNote: null, maintenance: false,
    createdAt: state.clock, history: [{ at: state.clock, action: '登记节点', detail: `登记到中心，型号 ${spec.chipLabel}，${cards} 卡，租期 ${raw.leaseStart} ~ ${raw.leaseEnd}` }],
  };
}

export function registerNodes(state: V3State, payload: { centerId?: string; nodes?: NodeInput[] } & Partial<NodeInput>, ctx: ActionContext): ActionResult<{ created: string[] }> {
  const centerId = payload.centerId || state.centers[0]?.id;
  if (!centerId) return fail('请先登记算力中心再登记节点', 'NO_CENTER', { actionLabel: '登记节点', objectType: 'node' });
  const center = state.centers.find((c) => c.id === centerId || c.code === centerId);
  if (!center) return fail(`未找到算力中心 ${centerId}`, 'NOT_FOUND', { actionLabel: '登记节点', objectType: 'node' });
  const list: NodeInput[] = payload.nodes && payload.nodes.length ? payload.nodes : [payload as NodeInput];
  if (!list.length) return fail('请至少填写一台节点', 'VALIDATION', { actionLabel: '登记节点', objectType: 'node' });
  const errors: Array<{ index: number; error: string }> = [];
  const staged: NodeRecord[] = [];
  const seenNames = new Set<string>();
  const seenIps = new Set<string>();
  list.forEach((raw, index) => {
    // 检测同批次重号
    const nm = (raw.name || raw.id || '').trim();
    if (nm && seenNames.has(nm)) { errors.push({ index, error: `节点重号：${nm} 在本批次中重复` }); return; }
    if (nm) seenNames.add(nm);
    let node: NodeRecord | null = null;
    try {
      node = normalizeNodeInput(raw, state, index, errors);
    } catch {
      errors.push({ index, error: '节点信息格式错误' });
    }
    if (!node) return;
    if (seenIps.has(node.ip)) { errors.push({ index, error: `节点 ${node.name} 管理 IP ${node.ip} 在本批次中重复` }); return; }
    seenIps.add(node.ip);
    node.centerId = center.id;
    node.createdAt = state.clock;
    node.id = (raw.id || raw.name || '').trim();
    node.name = node.id;
    staged.push(node);
  });
  if (errors.length > 0) {
    return { ...failWithAudit(`节点登记校验失败：${errors.map((e) => `第 ${e.index + 1} 行 ${e.error}`).join('；')}`, 'VALIDATION', { actionLabel: '登记节点', objectType: 'center', objectId: center.id, objectName: center.name }), data: { created: [] } };
  }
  for (const n of staged) state.nodes.push(n);
  if (center.factoryId && state.factory) {
    // 中心已建厂时，登记节点默认在中心未分配
  }
  pushAudit(state, ctx, { action: 'node.register', actionLabel: '登记节点', objectType: 'center', objectId: center.id, objectName: center.name, after: { count: staged.length, nodes: staged.map((n) => n.name) } });
  return ok({ created: staged.map((n) => n.id) });
}

export function allocateNodes(state: V3State, payload: { nodeIds: string[]; factoryId?: string }, ctx: ActionContext): ActionResult<{ allocated: string[] }> {
  const f = state.factory;
  if (!f) return fail('请先新建工厂后再分配节点', 'NO_FACTORY', { actionLabel: '分配节点给工厂', objectType: 'node', objectId: payload?.nodeIds?.join(',') || '' });
  const ids = payload?.nodeIds || [];
  if (!ids.length) return fail('请选择要分配的节点', 'VALIDATION', { actionLabel: '分配节点给工厂', objectType: 'node' });
  const errors: string[] = [];
  const now = parseMs(state.clock);
  for (const id of ids) {
    const node = state.nodes.find((n) => n.id === id || n.name === id);
    if (!node) { errors.push(`节点 ${id} 不存在`); continue; }
    if (node.factoryId) { errors.push(`节点 ${node.name} 已分配给工厂 ${node.factoryId}`); continue; }
    if (parseMs(node.leaseStart) > now || parseMs(node.leaseEnd) < now) { errors.push(`节点 ${node.name} 租约不覆盖当前模拟时间，拒绝分配`); continue; }
    if (node.isolated || node.health !== 'healthy' || node.fault) { errors.push(`节点 ${node.name} 健康异常/已隔离，拒绝分配`); continue; }
    if (state.centers.some((c) => c.name === node.name)) { /* noop */ }
  }
  if (errors.length) return { ...failWithAudit(errors.join('；'), 'VALIDATION', { actionLabel: '分配节点给工厂', objectType: 'factory', objectId: f.id, objectName: f.name }), data: { allocated: [] } };
  const allocated: string[] = [];
  for (const id of ids) {
    const node = state.nodes.find((n) => n.id === id || n.name === id)!;
    node.factoryId = f.id;
    node.assignedAt = state.clock;
    node.history.push({ at: state.clock, action: '分配给工厂', detail: `分配至 ${f.name}（${f.id}），进入工厂池“可用未入群”`, actor: ctx.actor });
    allocated.push(node.id);
  }
  f.status = 'operating';
  pushAudit(state, ctx, { action: 'node.allocate', actionLabel: '分配节点给工厂', objectType: 'factory', objectId: f.id, objectName: f.name, after: { allocated } });
  return ok({ allocated });
}

export function reclaimNodes(state: V3State, payload: { nodeIds: string[] }, ctx: ActionContext): ActionResult<{ reclaimed: string[] }> {
  const ids = payload?.nodeIds || [];
  if (!ids.length) return fail('请选择要回收的节点', 'VALIDATION', { actionLabel: '回收节点', objectType: 'node' });
  const errors: string[] = [];
  for (const id of ids) {
    const node = state.nodes.find((n) => n.id === id);
    if (!node) { errors.push(`节点 ${id} 不存在`); continue; }
    if (!node.factoryId) { errors.push(`节点 ${id} 未分配给工厂`); continue; }
    if (state.occupancy.some((o) => o.nodeId === node.id && o.end === null)) {
      const occ = state.occupancy.find((o) => o.nodeId === node.id && o.end === null);
      errors.push(`节点 ${node.name} 仍被产线 ${occ?.lineId || '—'} 占用，请先下线释放`);
      continue;
    }
    if (node.clusterId) { errors.push(`节点 ${node.name} 仍在集群 ${node.clusterId}，请先退出集群`); continue; }
    if (node.groupId) { errors.push(`节点 ${node.name} 仍在资源组 ${node.groupId}`); continue; }
  }
  if (errors.length) return { ...failWithAudit(errors.join('；'), 'CONFLICT', { actionLabel: '回收节点', objectType: 'node', objectId: ids.join(',') }), data: { reclaimed: [] } };
  for (const id of ids) {
    const node = state.nodes.find((n) => n.id === id)!;
    const oldFactory = node.factoryId;
    node.factoryId = null;
    node.assignedAt = null;
    node.history.push({ at: state.clock, action: '回收节点', detail: `从工厂 ${oldFactory} 回收至中心`, actor: ctx.actor });
  }
  pushAudit(state, ctx, { action: 'node.reclaim', actionLabel: '回收节点', objectType: 'node', objectId: ids.join(','), objectName: ids.join('、'), after: { reclaimed: ids } });
  return ok({ reclaimed: ids });
}

export function isolateNode(state: V3State, payload: { nodeId: string; isolated?: boolean; note?: string }, ctx: ActionContext): ActionResult<NodeRecord> {
  const node = state.nodes.find((n) => n.id === payload.nodeId);
  if (!node) return fail(`节点 ${payload.nodeId} 不存在`, 'NOT_FOUND', { actionLabel: '隔离/复检节点', objectType: 'node', objectId: payload.nodeId });
  const before = { isolated: node.isolated, health: node.health, faultNote: node.faultNote };
  const target = payload.isolated !== undefined ? payload.isolated : !node.isolated;
  if (target && state.occupancy.some((o) => o.nodeId === node.id && o.end === null)) {
    return fail(`节点 ${node.name} 仍被产线占用，请先停止并释放后再隔离`, 'OCCUPIED', { actionLabel: '隔离节点', objectType: 'node', objectId: node.id, objectName: node.name });
  }
  node.isolated = target;
  if (target) {
    node.health = 'fault';
    node.faultNote = payload.note || '人工隔离（不可调度）';
    node.history.push({ at: state.clock, action: '隔离节点', detail: node.faultNote, actor: ctx.actor });
  } else {
    node.health = 'healthy';
    node.fault = false;
    node.faultNote = null;
    node.history.push({ at: state.clock, action: '复检恢复', detail: '复检通过，节点恢复可调度', actor: ctx.actor });
  }
  pushAudit(state, ctx, { action: target ? 'node.isolate' : 'node.recheck', actionLabel: target ? '隔离节点' : '节点复检恢复', objectType: 'node', objectId: node.id, objectName: node.name, before, after: { isolated: node.isolated, health: node.health, faultNote: node.faultNote } });
  return ok(node);
}

/* ==================== 集群 / 资源组 ==================== */

function makeTask(state: V3State, task: Omit<TaskRecord, 'id'>): TaskRecord {
  const t: TaskRecord = { id: nextId(state, 'task', 'TASK-', 3), ...task };
  state.tasks.push(t);
  return t;
}

function runClusterInit(state: V3State, cluster: Cluster, ctx: ActionContext): TaskRecord {
  const steps: TaskRecord['steps'] = [
    { name: '环境准备', status: 'success', note: cluster.envTemplate },
    { name: '加入节点', status: 'success', note: `${state.nodes.filter((n) => n.clusterId === cluster.id).length} 台节点` },
    { name: '健康检查', status: 'success', note: '全部节点健康' },
  ];
  const task = makeTask(state, { type: 'cluster_init', title: `初始化集群 ${cluster.id}`, targetType: 'cluster', targetId: cluster.id, status: 'success', steps, startedAt: state.clock, finishedAt: state.clock });
  cluster.status = 'ready';
  cluster.initSteps = steps.map((s) => ({ name: s.name, status: s.status, note: s.note }));
  cluster.initializedAt = state.clock;
  cluster.initError = null;
  void ctx;
  return task;
}

export function createCluster(state: V3State, payload: { name?: string; nodeIds: string[]; envTemplate?: string; autoInit?: boolean; vendor?: string; model?: string }, ctx: ActionContext): ActionResult<Cluster> {
  const f = requireFactory(state);
  if (!f) return fail('请先建厂后再创建计算集群', 'NO_FACTORY', { actionLabel: '创建计算集群', objectType: 'cluster' });
  const ids = payload?.nodeIds || [];
  if (!ids.length) return fail('请选择至少一台同厂同型号节点加入集群', 'VALIDATION', { actionLabel: '创建计算集群', objectType: 'cluster' });
  const nodes: NodeRecord[] = [];
  for (const id of ids) {
    const n = state.nodes.find((x) => x.id === id || x.name === id);
    if (!n) return fail(`节点 ${id} 不存在`, 'NOT_FOUND', { actionLabel: '创建计算集群', objectType: 'cluster' });
    if (n.factoryId !== f.id) return fail(`节点 ${n.name} 尚未分配给当前工厂，不能加入集群`, 'VALIDATION', { actionLabel: '创建计算集群', objectType: 'cluster' });
    if (n.clusterId) return fail(`节点 ${n.name} 已在集群 ${n.clusterId} 中，请先从原集群退出`, 'CONFLICT', { actionLabel: '创建计算集群', objectType: 'cluster' });
    if (state.occupancy.some((o) => o.nodeId === n.id && o.end === null)) return fail(`节点 ${n.name} 已被产线占用，不能加入集群`, 'CONFLICT', { actionLabel: '创建计算集群', objectType: 'cluster' });
    if (n.isolated || n.health !== 'healthy' || n.fault) return fail(`节点 ${n.name} 健康异常/已隔离，不能加入集群`, 'VALIDATION', { actionLabel: '创建计算集群', objectType: 'cluster' });
    if (!nodes.some((x) => x.id === n.id)) nodes.push(n);
  }
  const vendors = [...new Set(nodes.map((n) => n.vendor))];
  const models = [...new Set(nodes.map((n) => n.model))];
  if (vendors.length > 1 || models.length > 1) {
    return fail(`集群仅允许同厂商同型号节点：所选节点包含 ${nodes.map((n) => n.chipLabel).join('、')}`, 'HETEROGENEOUS', { actionLabel: '创建计算集群', objectType: 'cluster', objectId: payload.name, objectName: payload.name || '新集群' });
  }
  if (payload.vendor && payload.vendor !== vendors[0]) return fail('所选节点厂商与集群规格不一致', 'HETEROGENEOUS', { actionLabel: '创建计算集群', objectType: 'cluster' });
  if (payload.model && payload.model !== models[0]) return fail('所选节点型号与集群规格不一致', 'HETEROGENEOUS', { actionLabel: '创建计算集群', objectType: 'cluster' });
  const sampleNode = nodes[0];
  let baseId = sampleNode.model === 'H800' ? 'K-NV' : sampleNode.model === '910B' ? 'K-AS' : `K-${sampleNode.model}`;
  if (state.clusters.some((c) => c.id === baseId && c.status !== 'destroyed')) {
    const n = nextId(state, 'cluster', 'K-', 2);
    baseId = `${baseId}-${n.slice(2)}`;
  }
  const envTemplate = payload.envTemplate || (sampleNode.vendor === 'NVIDIA' ? 'CUDA 12.4 · vLLM 0.6 模拟环境' : 'CANN 8.0 · MindIE 1.0 模拟环境');
  const cluster: Cluster = {
    id: baseId, name: (payload.name || '').trim() || `${sampleNode.chipLabel} 推理集群`, vendor: sampleNode.vendor,
    model: sampleNode.model, chipLabel: sampleNode.chipLabel, factoryId: f.id, status: 'planned', envTemplate,
    createdAt: state.clock, initializedAt: null, initSteps: [
      { name: '环境准备', status: 'pending' }, { name: '加入节点', status: 'pending' }, { name: '健康检查', status: 'pending' },
    ], initError: null,
  };
  state.clusters.push(cluster);
  for (const n of nodes) {
    n.clusterId = cluster.id;
    n.groupId = null;
    n.history.push({ at: state.clock, action: '加入集群', detail: `加入集群 ${cluster.id}（${cluster.name}）`, actor: ctx.actor });
  }
  let task: TaskRecord | null = null;
  if (payload.autoInit !== false) {
    task = runClusterInit(state, cluster, ctx);
  }
  pushAudit(state, ctx, { action: 'cluster.create', actionLabel: '创建计算集群', objectType: 'cluster', objectId: cluster.id, objectName: cluster.name, taskId: task?.id, after: { id: cluster.id, status: cluster.status, nodes: nodes.map((n) => n.id) } });
  return { ...ok(cluster), data: cluster };
}

export function initCluster(state: V3State, payload: { clusterId: string }, ctx: ActionContext): ActionResult<{ cluster: Cluster; task: TaskRecord }> {
  const c = state.clusters.find((x) => x.id === payload.clusterId);
  if (!c) return fail(`未找到集群 ${payload.clusterId}`, 'NOT_FOUND', { actionLabel: '初始化集群', objectType: 'cluster', objectId: payload.clusterId });
  if (c.status === 'ready') {
    const t = state.tasks.filter((x) => x.targetType === 'cluster' && x.targetId === c.id).slice(-1)[0];
    return ok({ cluster: c, task: t || makeTask(state, { type: 'cluster_init', title: `初始化集群 ${c.id}（已完成）`, targetType: 'cluster', targetId: c.id, status: 'success', steps: [], startedAt: state.clock, finishedAt: state.clock }) });
  }
  if (c.status === 'destroyed') return fail('集群已注销，无法初始化', 'INVALID_STATE', { actionLabel: '初始化集群', objectType: 'cluster', objectId: c.id, objectName: c.name });
  const task = runClusterInit(state, c, ctx);
  pushAudit(state, ctx, { action: 'cluster.init', actionLabel: '初始化集群', objectType: 'cluster', objectId: c.id, objectName: c.name, taskId: task.id });
  return ok({ cluster: c, task });
}

export function retryClusterInit(state: V3State, payload: { clusterId: string }, ctx: ActionContext): ActionResult<{ cluster: Cluster; task: TaskRecord }> {
  const c = state.clusters.find((x) => x.id === payload.clusterId);
  if (!c) return fail(`未找到集群 ${payload.clusterId}`, 'NOT_FOUND', { actionLabel: '重试集群初始化', objectType: 'cluster', objectId: payload.clusterId });
  if (c.status === 'ready') return ok({ cluster: c, task: makeTask(state, { type: 'cluster_init', title: `集群 ${c.id} 已就绪（重试幂等）`, targetType: 'cluster', targetId: c.id, status: 'success', steps: [], startedAt: state.clock, finishedAt: state.clock }) });
  const task = runClusterInit(state, c, ctx);
  pushAudit(state, ctx, { action: 'cluster.retry', actionLabel: '重试集群初始化', objectType: 'cluster', objectId: c.id, objectName: c.name, taskId: task.id });
  return ok({ cluster: c, task });
}

export function addClusterMembers(state: V3State, payload: { clusterId: string; nodeIds: string[] }, ctx: ActionContext): ActionResult<{ added: string[] }> {
  const c = state.clusters.find((x) => x.id === payload.clusterId);
  if (!c) return fail(`未找到集群 ${payload.clusterId}`, 'NOT_FOUND', { actionLabel: '添加集群成员', objectType: 'cluster', objectId: payload.clusterId });
  if (c.status === 'destroyed') return fail('集群已注销', 'INVALID_STATE', { actionLabel: '添加集群成员', objectType: 'cluster', objectId: c.id, objectName: c.name });
  const ids = payload.nodeIds || [];
  if (!ids.length) return fail('请选择要加入集群的节点', 'VALIDATION', { actionLabel: '添加集群成员', objectType: 'cluster', objectId: c.id, objectName: c.name });
  const errors: string[] = [];
  for (const id of ids) {
    const n = state.nodes.find((x) => x.id === id || x.name === id);
    if (!n) { errors.push(`节点 ${id} 不存在`); continue; }
    if (n.factoryId !== c.factoryId) { errors.push(`节点 ${n.name} 不属于集群所在工厂`); continue; }
    if (n.vendor !== c.vendor || n.model !== c.model) { errors.push(`节点 ${n.name} 型号 ${n.chipLabel} 与集群 ${c.model} 不一致，禁止加入`); continue; }
    if (n.clusterId && n.clusterId !== c.id) { errors.push(`节点 ${n.name} 已在其他集群 ${n.clusterId}`); continue; }
    if (n.clusterId === c.id) { errors.push(`节点 ${n.name} 已在当前集群`); continue; }
    if (state.occupancy.some((o) => o.nodeId === n.id && o.end === null)) { errors.push(`节点 ${n.name} 已被产线占用`); continue; }
    if (n.isolated || n.health !== 'healthy' || n.fault) { errors.push(`节点 ${n.name} 健康异常/已隔离`); continue; }
  }
  if (errors.length) return fail(errors.join('；'), 'VALIDATION', { actionLabel: '添加集群成员', objectType: 'cluster', objectId: c.id, objectName: c.name });
  for (const id of ids) {
    const n = state.nodes.find((x) => x.id === id || x.name === id)!;
    n.clusterId = c.id; n.groupId = null;
    n.history.push({ at: state.clock, action: '加入集群', detail: `加入集群 ${c.id}`, actor: ctx.actor });
  }
  pushAudit(state, ctx, { action: 'cluster.member.add', actionLabel: '添加集群成员', objectType: 'cluster', objectId: c.id, objectName: c.name, after: { added: ids } });
  return ok({ added: ids });
}

export function removeClusterMember(state: V3State, payload: { clusterId: string; nodeId: string }, ctx: ActionContext): ActionResult {
  const c = state.clusters.find((x) => x.id === payload.clusterId);
  if (!c) return fail(`未找到集群 ${payload.clusterId}`, 'NOT_FOUND', { actionLabel: '移除集群成员', objectType: 'cluster', objectId: payload.clusterId });
  const n = state.nodes.find((x) => x.id === payload.nodeId);
  if (!n) return fail(`未找到节点 ${payload.nodeId}`, 'NOT_FOUND', { actionLabel: '移除集群成员', objectType: 'node', objectId: payload.nodeId });
  if (n.clusterId !== c.id) return fail(`节点 ${n.name} 不在集群 ${c.id} 中`, 'VALIDATION', { actionLabel: '移除集群成员', objectType: 'node', objectId: n.id, objectName: n.name });
  if (n.groupId) {
    const lineIds = state.lines.filter((l) => l.assignments.some((a) => a.nodeId === n.id)).map((l) => l.id);
    return fail(`节点 ${n.name} 仍属于资源组 ${n.groupId}${lineIds.length ? ` 并被产线 ${lineIds.join('、')} 占用` : ''}，请先移出资源组并释放占用`, 'CONFLICT', { actionLabel: '移除集群成员', objectType: 'node', objectId: n.id, objectName: n.name });
  }
  if (state.occupancy.some((o) => o.nodeId === n.id && o.end === null)) {
    return fail(`节点 ${n.name} 仍被产线占用，请先释放`, 'CONFLICT', { actionLabel: '移除集群成员', objectType: 'node', objectId: n.id, objectName: n.name });
  }
  n.clusterId = null;
  n.history.push({ at: state.clock, action: '退出集群', detail: `退出集群 ${c.id}，仍在工厂池“可用未入群”`, actor: ctx.actor });
  pushAudit(state, ctx, { action: 'cluster.member.remove', actionLabel: '移除集群成员', objectType: 'node', objectId: n.id, objectName: n.name, before: { clusterId: c.id }, after: { clusterId: null } });
  return ok({ nodeId: n.id });
}

export function destroyCluster(state: V3State, payload: { clusterId: string }, ctx: ActionContext): ActionResult {
  const c = state.clusters.find((x) => x.id === payload.clusterId);
  if (!c) return fail(`未找到集群 ${payload.clusterId}`, 'NOT_FOUND', { actionLabel: '销毁集群', objectType: 'cluster', objectId: payload.clusterId });
  const members = state.nodes.filter((n) => n.clusterId === c.id);
  const groups = state.groups.filter((g) => g.clusterId === c.id);
  const lines = state.lines.filter((l) => l.clusterId === c.id && l.status !== 'offline');
  if (members.length || groups.length || lines.length) {
    return fail(`集群不可销毁：仍有 ${members.length} 台节点、${groups.length} 个资源组${lines.length ? `、产线 ${lines.map((l) => l.id).join('、')}` : ''}`, 'CONFLICT', { actionLabel: '销毁集群', objectType: 'cluster', objectId: c.id, objectName: c.name });
  }
  c.status = 'destroyed';
  pushAudit(state, ctx, { action: 'cluster.destroy', actionLabel: '销毁集群', objectType: 'cluster', objectId: c.id, objectName: c.name });
  return ok(c);
}

function nextGroupLetter(state: V3State): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let i = 0; i < 26; i++) {
    const id = `G-${letters[i]}`;
    if (!state.groups.some((g) => g.id === id)) return id;
  }
  return nextId(state, 'group', 'G-', 2);
}

export function createGroup(state: V3State, payload: { clusterId: string; name?: string; nodeIds?: string[] }, ctx: ActionContext): ActionResult<ResourceGroup> {
  const c = state.clusters.find((x) => x.id === payload.clusterId);
  if (!c) return fail(`未找到集群 ${payload.clusterId}`, 'NOT_FOUND', { actionLabel: '新建资源组', objectType: 'group' });
  if (c.status !== 'ready') return fail(`集群 ${c.id} 尚未就绪，无法创建资源组`, 'INVALID_STATE', { actionLabel: '新建资源组', objectType: 'group', objectId: c.id, objectName: c.name });
  const id = (payload.name || '').trim() || nextGroupLetter(state);
  if (state.groups.some((g) => g.id === id)) return fail(`资源组 ${id} 已存在`, 'DUPLICATE', { actionLabel: '新建资源组', objectType: 'group', objectId: id, objectName: id });
  const ids = payload.nodeIds || [];
  const errors: string[] = [];
  const nodes: NodeRecord[] = [];
  for (const nid of ids) {
    const n = state.nodes.find((x) => x.id === nid || x.name === nid);
    if (!n) { errors.push(`节点 ${nid} 不存在`); continue; }
    if (n.clusterId !== c.id) { errors.push(`节点 ${n.name} 不在集群 ${c.id} 中`); continue; }
    if (n.groupId) { errors.push(`节点 ${n.name} 已在资源组 ${n.groupId}，同一节点不能同时入两个组`); continue; }
    if (state.occupancy.some((o) => o.nodeId === n.id && o.end === null)) { errors.push(`节点 ${n.name} 已被产线占用`); continue; }
    if (nodes.some((x) => x.id === n.id)) { errors.push(`节点 ${n.name} 重复选择`); continue; }
    nodes.push(n);
  }
  if (errors.length) return fail(errors.join('；'), 'VALIDATION', { actionLabel: '新建资源组', objectType: 'group', objectId: id, objectName: id });
  const group: ResourceGroup = { id, name: id, clusterId: c.id, createdAt: state.clock };
  state.groups.push(group);
  for (const n of nodes) {
    n.groupId = group.id;
    n.history.push({ at: state.clock, action: '加入资源组', detail: `加入 ${group.id}（${c.id}）`, actor: ctx.actor });
  }
  pushAudit(state, ctx, { action: 'group.create', actionLabel: '新建资源组', objectType: 'group', objectId: group.id, objectName: group.name, after: { clusterId: c.id, nodes: nodes.map((n) => n.id) } });
  return ok(group);
}

export function renameGroup(state: V3State, payload: { groupId: string; name: string }, ctx: ActionContext): ActionResult<ResourceGroup> {
  const g = state.groups.find((x) => x.id === payload.groupId);
  if (!g) return fail(`未找到资源组 ${payload.groupId}`, 'NOT_FOUND', { actionLabel: '改名资源组', objectType: 'group', objectId: payload.groupId });
  const name = (payload.name || '').trim();
  if (!name) return fail('资源组名称不能为空', 'VALIDATION', { actionLabel: '改名资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  if (state.groups.some((x) => x.id === name && x.id !== g.id)) return fail(`资源组名称 ${name} 已存在`, 'DUPLICATE', { actionLabel: '改名资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  const before = { id: g.id, name: g.name };
  g.name = name;
  g.id = name;
  for (const n of state.nodes) if (n.groupId === before.id) n.groupId = name;
  for (const l of state.lines) for (const a of l.assignments) if (a.groupId === before.id) a.groupId = name;
  pushAudit(state, ctx, { action: 'group.rename', actionLabel: '改名资源组', objectType: 'group', objectId: g.id, objectName: g.name, before, after: { id: g.id, name: g.name } });
  return ok(g);
}

export function moveNodesToGroup(state: V3State, payload: { nodeIds: string[]; groupId: string }, ctx: ActionContext): ActionResult<{ moved: string[] }> {
  const g = state.groups.find((x) => x.id === payload.groupId);
  if (!g) return fail(`未找到资源组 ${payload.groupId}`, 'NOT_FOUND', { actionLabel: '移入资源组', objectType: 'group', objectId: payload.groupId });
  const c = state.clusters.find((x) => x.id === g.clusterId);
  const ids = payload.nodeIds || [];
  if (!ids.length) return fail('请选择要移入资源组的节点', 'VALIDATION', { actionLabel: '移入资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  const errors: string[] = [];
  for (const id of ids) {
    const n = state.nodes.find((x) => x.id === id || x.name === id);
    if (!n) { errors.push(`节点 ${id} 不存在`); continue; }
    if (n.clusterId !== g.clusterId) { errors.push(`节点 ${n.name} 属于集群 ${n.clusterId || '—'}，不能移入 ${g.clusterId} 的资源组`); continue; }
    if (n.groupId === g.id) { errors.push(`节点 ${n.name} 已在资源组 ${g.id}`); continue; }
    if (state.occupancy.some((o) => o.nodeId === n.id && o.end === null)) {
      const lineIds = state.lines.filter((l) => l.assignments.some((a) => a.nodeId === n.id)).map((l) => l.id);
      errors.push(`节点 ${n.name} 被产线 ${lineIds.join('、') || '—'} 占用，不能跨组调动`);
      continue;
    }
    if (n.isolated || n.health !== 'healthy' || n.fault) { errors.push(`节点 ${n.name} 健康异常/已隔离`); continue; }
    if (c && c.status !== 'ready') { errors.push(`集群 ${c.id} 未就绪`); continue; }
  }
  if (errors.length) return fail(errors.join('；'), 'CONFLICT', { actionLabel: '移入资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  const moved: string[] = [];
  for (const id of ids) {
    const n = state.nodes.find((x) => x.id === id || x.name === id)!;
    const from = n.groupId;
    n.groupId = g.id;
    n.history.push({ at: state.clock, action: '移入资源组', detail: `${from ? `从 ${from} ` : ''}移入 ${g.id}`, actor: ctx.actor });
    moved.push(n.id);
  }
  pushAudit(state, ctx, { action: 'group.move', actionLabel: '移入资源组', objectType: 'group', objectId: g.id, objectName: g.name, after: { moved } });
  return ok({ moved });
}

export function removeNodeFromGroup(state: V3State, payload: { nodeId: string }, ctx: ActionContext): ActionResult {
  const n = state.nodes.find((x) => x.id === payload.nodeId);
  if (!n) return fail(`未找到节点 ${payload.nodeId}`, 'NOT_FOUND', { actionLabel: '移出资源组', objectType: 'node', objectId: payload.nodeId });
  if (!n.groupId) return fail(`节点 ${n.name} 不在任何资源组`, 'VALIDATION', { actionLabel: '移出资源组', objectType: 'node', objectId: n.id, objectName: n.name });
  if (state.occupancy.some((o) => o.nodeId === n.id && o.end === null)) {
    const lineIds = state.lines.filter((l) => l.assignments.some((a) => a.nodeId === n.id)).map((l) => l.id);
    return fail(`节点 ${n.name} 被产线 ${lineIds.join('、') || '—'} 占用，请先释放后再移出资源组`, 'OCCUPIED', { actionLabel: '移出资源组', objectType: 'node', objectId: n.id, objectName: n.name });
  }
  const from = n.groupId;
  n.groupId = null;
  n.history.push({ at: state.clock, action: '移出资源组', detail: `从 ${from} 移出，仍在集群 ${n.clusterId}`, actor: ctx.actor });
  pushAudit(state, ctx, { action: 'group.node.remove', actionLabel: '移出资源组', objectType: 'node', objectId: n.id, objectName: n.name, before: { groupId: from }, after: { groupId: null } });
  return ok({ nodeId: n.id });
}

export function deleteGroup(state: V3State, payload: { groupId: string }, ctx: ActionContext): ActionResult {
  const g = state.groups.find((x) => x.id === payload.groupId);
  if (!g) return fail(`未找到资源组 ${payload.groupId}`, 'NOT_FOUND', { actionLabel: '删除资源组', objectType: 'group', objectId: payload.groupId });
  const members = state.nodes.filter((n) => n.groupId === g.id);
  const lines = state.lines.filter((l) => l.assignments.some((a) => a.groupId === g.id) && l.status !== 'offline');
  if (members.length) return fail(`资源组 ${g.id} 仍有成员节点（${members.map((n) => n.name).join('、')}），请先移出`, 'CONFLICT', { actionLabel: '删除资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  if (lines.length) return fail(`资源组 ${g.id} 关联产线 ${lines.map((l) => l.id).join('、')}，请先下线产线`, 'CONFLICT', { actionLabel: '删除资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  state.groups = state.groups.filter((x) => x.id !== g.id);
  pushAudit(state, ctx, { action: 'group.delete', actionLabel: '删除资源组', objectType: 'group', objectId: g.id, objectName: g.name });
  return ok({ groupId: g.id });
}

/* ==================== 模型 / 配方 / 基线 ==================== */

export function createModel(state: V3State, payload: { name: string; category?: ModelCategory | string; provider?: string; params?: string; maxContext?: number; description?: string }, ctx: ActionContext): ActionResult<ModelRecord> {
  const name = (payload?.name || '').trim();
  if (!name) return fail('请填写模型名称', 'VALIDATION', { actionLabel: '新增模型', objectType: 'model' });
  const existing = state.models.find((m) => m.name === name);
  if (existing) return fail(`模型「${name}」已存在（${existing.id}）`, 'DUPLICATE', { actionLabel: '新增模型', objectType: 'model', objectId: existing.id, objectName: name });
  const rawCategory = payload.category === undefined || payload.category === null ? '' : String(payload.category).trim();
  if (!rawCategory) return fail('请选择模型类别（必填）', 'VALIDATION', { actionLabel: '新增模型', objectType: 'model', objectName: name });
  if (!(MODEL_CATEGORY_VALUES as string[]).includes(rawCategory)) {
    return fail(`模型类别不合法：${rawCategory}（可选：${MODEL_CATEGORY_VALUES.join(' / ')}）`, 'VALIDATION', { actionLabel: '新增模型', objectType: 'model', objectName: name });
  }
  const category = rawCategory as ModelCategory;
  let maxContext = 0;
  if (category === 'text_generation') {
    const hasContext = payload.maxContext !== undefined && payload.maxContext !== null && String(payload.maxContext).trim() !== '';
    maxContext = hasContext ? Number(payload.maxContext) : 32768;
    if (!Number.isInteger(maxContext) || maxContext <= 0) {
      return fail('最大上下文须为正整数（Token）', 'VALIDATION', { actionLabel: '新增模型', objectType: 'model', objectName: name });
    }
  }
  const id = nextId(state, 'model', 'M', 2);
  const model: ModelRecord = {
    id, name, category, provider: (payload.provider || '').trim() || '自定义', params: (payload.params || '').trim() || '—',
    maxContext, description: payload.description || '', createdAt: state.clock, versions: [],
  };
  state.models.push(model);
  pushAudit(state, ctx, { action: 'model.create', actionLabel: '新增模型', objectType: 'model', objectId: model.id, objectName: model.name, after: { name, category, provider: model.provider, maxContext: category === 'text_generation' ? maxContext : 0 } });
  return ok(model);
}

export function addModelVersion(state: V3State, payload: { modelId: string; version: string; weightUri: string; format?: string; sizeGb?: number; precision?: string }, ctx: ActionContext): ActionResult {
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail(`未找到模型 ${payload.modelId}`, 'NOT_FOUND', { actionLabel: '录入模型版本', objectType: 'model', objectId: payload.modelId });
  const version = (payload.version || '').trim();
  if (!version) return fail('请填写版本号', 'VALIDATION', { actionLabel: '录入模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  if (m.versions.some((v) => v.id === version || v.version === version)) return fail(`版本 ${version} 已存在`, 'DUPLICATE', { actionLabel: '录入模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  const uri = (payload.weightUri || '').trim();
  if (!uri) return fail('请填写权重地址', 'VALIDATION', { actionLabel: '录入模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  const sizeGb = payload.sizeGb !== undefined ? Number(payload.sizeGb) : 0;
  if (!Number.isFinite(sizeGb) || sizeGb < 0) return fail('权重大小须为非负数', 'VALIDATION', { actionLabel: '录入模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  const v = {
    id: version, version, weightUri: uri, format: (payload.format || 'safetensors').trim(), sizeGb,
    precision: (payload.precision || 'BF16').trim(), status: 'pending' as const, validatedAt: null,
    validateNote: '待校验', createdAt: state.clock,
  };
  m.versions.push(v);
  pushAudit(state, ctx, { action: 'model.version.add', actionLabel: '录入模型版本', objectType: 'model', objectId: m.id, objectName: m.name, after: { version, weightUri: uri, format: v.format, precision: v.precision, status: 'pending' } });
  return ok(v);
}

export function editModelVersion(state: V3State, payload: { modelId: string; versionId: string; weightUri?: string; format?: string; sizeGb?: number; precision?: string }, ctx: ActionContext): ActionResult {
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail(`未找到模型 ${payload.modelId}`, 'NOT_FOUND', { actionLabel: '修改模型版本', objectType: 'model', objectId: payload.modelId });
  const v = m.versions.find((x) => x.id === payload.versionId);
  if (!v) return fail(`未找到版本 ${payload.versionId}`, 'NOT_FOUND', { actionLabel: '修改模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  if (v.status === 'valid' && state.recipes.some((r) => r.modelId === m.id && r.versionId === v.id && r.status === 'published')) {
    return fail('版本已被已发布配方引用，修改地址需新增版本', 'IN_USE', { actionLabel: '修改模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  }
  const before = { weightUri: v.weightUri, format: v.format, precision: v.precision };
  if (payload.weightUri !== undefined) v.weightUri = payload.weightUri.trim();
  if (payload.format !== undefined) v.format = payload.format.trim();
  if (payload.precision !== undefined) v.precision = payload.precision.trim();
  if (payload.sizeGb !== undefined) v.sizeGb = Number(payload.sizeGb);
  v.status = 'pending';
  v.validateNote = '已修改，待重新校验';
  pushAudit(state, ctx, { action: 'model.version.edit', actionLabel: '修改模型版本', objectType: 'model', objectId: m.id, objectName: m.name, before, after: { weightUri: v.weightUri, format: v.format, precision: v.precision } });
  return ok(v);
}

export function validateModelVersion(state: V3State, payload: { modelId: string; versionId: string }, ctx: ActionContext): ActionResult<{ status: 'valid' | 'invalid'; message: string; version: V3State['models'][number]['versions'][number] }> {
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail(`未找到模型 ${payload.modelId}`, 'NOT_FOUND', { actionLabel: '校验模型版本', objectType: 'model', objectId: payload.modelId });
  const v = m.versions.find((x) => x.id === payload.versionId);
  if (!v) return fail(`未找到版本 ${payload.versionId}`, 'NOT_FOUND', { actionLabel: '校验模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  const before = { status: v.status, validateNote: v.validateNote };
  let valid = true;
  let message = '模拟校验通过：权重地址可读，格式与精度合法';
  if (state.faults.weightUnreachable) {
    valid = false;
    message = '模拟校验失败：权重地址不可达（已开启“权重地址不可用”演示开关）';
  } else if (!/^mock:\/\/weights\/[A-Za-z0-9._/-]+$/.test(v.weightUri)) {
    valid = false;
    message = '模拟校验失败：权重地址无法读取（示例：mock://weights/M01/V1），请修改地址后重新校验';
  } else if (v.status === 'disabled') {
    valid = false;
    message = '版本已停用，请先启用';
  }
  v.status = valid ? 'valid' : 'invalid';
  v.validatedAt = valid ? state.clock : null;
  v.validateNote = message;
  pushAudit(state, ctx, { action: 'model.version.validate', actionLabel: '校验模型版本', objectType: 'model', objectId: m.id, objectName: `${m.name} ${v.version}`, result: valid ? 'ok' : 'fail', before, after: { status: v.status, validateNote: v.validateNote }, reason: valid ? null : message });
  return ok({ status: valid ? 'valid' : 'invalid', message, version: v });
}

export function toggleModelVersion(state: V3State, payload: { modelId: string; versionId: string; enabled: boolean }, ctx: ActionContext): ActionResult {
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail(`未找到模型 ${payload.modelId}`, 'NOT_FOUND', { actionLabel: '启停模型版本', objectType: 'model', objectId: payload.modelId });
  const v = m.versions.find((x) => x.id === payload.versionId);
  if (!v) return fail(`未找到版本 ${payload.versionId}`, 'NOT_FOUND', { actionLabel: '启停模型版本', objectType: 'model', objectId: m.id, objectName: m.name });
  const before = v.status;
  if (!payload.enabled) {
    const usedByLines = state.lines.filter((l) => l.modelId === m.id && l.versionId === v.id && l.status === 'running').map((l) => l.id);
    if (usedByLines.length) return fail(`版本被运行中产线 ${usedByLines.join('、')} 引用，禁止停用`, 'IN_USE', { actionLabel: '停用模型版本', objectType: 'model', objectId: m.id, objectName: `${m.name} ${v.version}` });
    v.status = 'disabled';
  } else {
    if (v.status === 'disabled') v.status = v.validatedAt ? 'valid' : 'pending';
    else return ok({ version: v, unchanged: true });
  }
  pushAudit(state, ctx, { action: payload.enabled ? 'model.version.enable' : 'model.version.disable', actionLabel: payload.enabled ? '启用模型版本' : '停用模型版本', objectType: 'model', objectId: m.id, objectName: `${m.name} ${v.version}`, before, after: v.status });
  return ok({ version: v });
}

function rejectNonTextModel(m: ModelRecord | null | undefined, actionLabel: string, objectType: string, objectId?: string, objectName?: string): ActionResult<any> | null {
  if (!m || isRecipeEligibleModel(m)) return null;
  return fail(recipeScopeError(m), 'MODEL_SCOPE', { actionLabel, objectType, objectId, objectName: objectName ?? m.name });
}

/* ---------- 配方（从已启用且匹配的推理镜像派生推理框架/运行环境） ---------- */

function defaultInference(maxContext = 32768) {
  return { precision: 'BF16', maxConcurrency: 256, maxContext, kvCache: 'paged', gpuMemUtil: 0.9 };
}

function recipeImageErrorCode(state: V3State, recipe: Partial<RecipeRecord | RecipeTemplate>): string {
  if (!recipe.imageVersionId) return 'NO_IMAGE';
  const img = state.imageVersions.find((x) => x.id === recipe.imageVersionId);
  if (!img) return 'IMAGE_NOT_FOUND';
  if (img.status === 'disabled') return 'IMAGE_DISABLED';
  if (img.status !== 'enabled') return 'IMAGE_NOT_ENABLED';
  return 'IMAGE_MISMATCH';
}

function imageStatusReason(img: ImageVersion): string {
  if (img.status === 'disabled') return `镜像版本已停用，请启用或改选镜像（${img.id} ${img.name}；基于此版本新建版本后重新校验启用）`;
  if (img.status === 'draft') return `镜像版本未启用（${img.id} ${img.name}，草稿未校验），请先校验并启用`;
  if (img.status === 'invalid') return `镜像版本未启用（${img.id} ${img.name}，模拟校验失败），请修改后重新校验启用`;
  return `镜像版本未启用（${img.id} ${img.name}，已校验未启用），请先启用`;
}

function chipLabelForState(state: V3State, vendor: string, chipModel: string): string {
  const spec = state.deviceCatalog.find((d) => normalizeVendor(d.vendor) === normalizeVendor(vendor) && normalizeChipModel(d.model) === normalizeChipModel(chipModel));
  return spec?.chipLabel || `${vendor} ${chipModel}`;
}

function autoImageForChip(state: V3State, vendor: string, chipModel: string, engine?: string): ImageVersion | null {
  const list = (state.imageVersions || []).filter((img) => img
    && img.status === 'enabled'
    && imageMatchesChip(img, { vendor, chipModel })
    && (!engine || img.engine.trim().toLowerCase() === engine.trim().toLowerCase()));
  return list[0] || null;
}

function selectEnabledImage(state: V3State, imageVersionId: string | null | undefined, chip: { vendor: string; chipModel: string }): { image?: ImageVersion | null; error?: string; code?: string } {
  if (imageVersionId) {
    const img = state.imageVersions.find((x) => x.id === imageVersionId);
    if (!img) return { error: `未找到推理镜像版本 ${imageVersionId}，请重新选择或登记`, code: 'IMAGE_NOT_FOUND' };
    if (img.status !== 'enabled') return { error: imageStatusReason(img), code: img.status === 'disabled' ? 'IMAGE_DISABLED' : 'IMAGE_NOT_ENABLED' };
    if (!imageMatchesChip(img, chip)) {
      return { error: `镜像与机型/引擎不匹配：所选镜像 ${img.vendor} ${img.chipModel} 与配方 ${chip.vendor} ${chip.chipModel} 不一致`, code: 'IMAGE_MISMATCH' };
    }
    return { image: img };
  }
  return { image: null };
}

function applyDerivedToRecipe<T extends Partial<RecipeRecord | RecipeTemplate>>(target: T, image: ImageVersion): T {
  const d = deriveFromImage(image);
  return { ...target, imageVersionId: image.id, engine: d.engine, engineVersion: d.engineVersion, runtime: d.runtime, runtimeVersion: d.runtimeVersion, imageRef: `${image.repoUrl}:${image.tag}` };
}

export function createRecipeFromTemplate(state: V3State, payload: { templateId: string; modelId: string; versionId: string; name?: string; imageVersionId?: string | null }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const tpl = state.recipeTemplates.find((t) => t.id === payload.templateId);
  if (!tpl) return fail(`未找到预置模板 ${payload.templateId}`, 'NOT_FOUND', { actionLabel: '复制配方模板', objectType: 'recipe', objectId: payload.templateId });
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail('请选择要绑定新配方的模型', 'VALIDATION', { actionLabel: '复制配方模板', objectType: 'recipe', objectId: payload.templateId });
  const scopeTpl = rejectNonTextModel(m, '复制配方模板', 'recipe', payload.templateId);
  if (scopeTpl) return scopeTpl;
  const v = m.versions.find((x) => x.id === payload.versionId);
  if (!v) return fail('请选择模型版本', 'VALIDATION', { actionLabel: '复制配方模板', objectType: 'recipe', objectId: payload.templateId });
  const requestedId = payload.imageVersionId !== undefined ? payload.imageVersionId : tpl.imageVersionId;
  let img: ImageVersion | null = null;
  if (requestedId) {
    const sel = selectEnabledImage(state, requestedId, { vendor: tpl.vendor, chipModel: tpl.chipModel });
    if (sel.error || !sel.image) return fail(sel.error || '推理镜像不可用', sel.code || 'IMAGE_INVALID', { actionLabel: '复制配方模板', objectType: 'recipe', objectId: payload.templateId });
    img = sel.image;
  } else {
    img = autoImageForChip(state, tpl.vendor, tpl.chipModel, tpl.engine);
    if (!img) return fail('无匹配推理镜像：请先在推理镜像页登记并启用匹配机型/推理框架的镜像版本', 'NO_IMAGE', { actionLabel: '复制配方模板', objectType: 'recipe', objectId: payload.templateId });
  }
  const id = nextId(state, 'recipe', 'R', 2);
  const baseRecipe: RecipeRecord = {
    id, name: (payload.name || '').trim() || `${m.name} ${tpl.chipLabel} 混合 v1（复制）`, modelId: m.id, versionId: v.id,
    source: 'custom', templateId: tpl.id, vendor: tpl.vendor, chipModel: tpl.chipModel, chipLabel: tpl.chipLabel,
    engine: tpl.engine, engineVersion: tpl.engineVersion, imageRef: tpl.imageRef, topology: tpl.topology,
    roleSpec: JSON.parse(JSON.stringify(tpl.roleSpec)), inference: { ...tpl.inference, maxContext: Math.min(tpl.inference.maxContext, m.maxContext) },
    status: 'pending_eval', baselineId: null, version: 1, description: `复制自预置模板 ${tpl.id}；参数需独立录入并发布 QA 基线后方可投产。`,
    createdAt: state.clock, updatedAt: state.clock,
  };
  const recipe = applyDerivedToRecipe(baseRecipe, img);
  state.recipes.push(recipe);
  pushAudit(state, ctx, { action: 'recipe.from_template', actionLabel: '复制预置配方模板', objectType: 'recipe', objectId: recipe.id, objectName: recipe.name, after: { templateId: tpl.id, modelId: m.id, versionId: v.id, imageVersionId: recipe.imageVersionId, engine: recipe.engine, engineVersion: recipe.engineVersion, runtime: recipe.runtime, runtimeVersion: recipe.runtimeVersion, status: recipe.status } });
  return ok(recipe);
}

export function createRecipe(state: V3State, payload: {
  name: string; modelId: string; versionId: string; vendor?: string; chipModel?: string; engine?: string;
  engineVersion?: string; imageVersionId?: string | null; runtime?: string; runtimeVersion?: string;
  imageRef?: string; topology?: 'mixed' | 'pd'; roleSpec?: RecipeRecord['roleSpec'];
  inference?: Partial<RecipeRecord['inference']>; description?: string;
}, ctx: ActionContext): ActionResult<RecipeRecord> {
  const name = (payload?.name || '').trim();
  if (!name) return fail('请填写配方名称', 'VALIDATION', { actionLabel: '新建配方', objectType: 'recipe' });
  const m = state.models.find((x) => x.id === payload.modelId);
  if (!m) return fail('请选择模型', 'VALIDATION', { actionLabel: '新建配方', objectType: 'recipe', objectName: name });
  const scopeCreate = rejectNonTextModel(m, '新建配方', 'recipe', undefined, name);
  if (scopeCreate) return scopeCreate;
  const v = m.versions.find((x) => x.id === payload.versionId);
  if (!v) return fail('请选择模型版本', 'VALIDATION', { actionLabel: '新建配方', objectType: 'recipe', objectName: name });
  const rawVendor = payload.vendor ? payload.vendor.trim() : '';
  const rawChip = payload.chipModel ? payload.chipModel.trim() : '';
  let spec = state.deviceCatalog[0];
  if (rawVendor || rawChip) {
    const found = state.deviceCatalog.find((d) => (!rawVendor || normalizeVendor(d.vendor) === normalizeVendor(rawVendor)) && (!rawChip || normalizeChipModel(d.model) === normalizeChipModel(rawChip)));
    if (!found) return fail(`机型 ${rawVendor || '—'} ${rawChip || '—'} 不在机型字典中`, 'VALIDATION', { actionLabel: '新建配方', objectType: 'recipe', objectName: name });
    spec = found;
  }
  const chip = { vendor: spec.vendor, chipModel: spec.model };
  let img: ImageVersion | null = null;
  if (payload.imageVersionId) {
    const sel = selectEnabledImage(state, payload.imageVersionId, chip);
    if (sel.error || !sel.image) return fail(sel.error || '推理镜像不可用', sel.code || 'IMAGE_INVALID', { actionLabel: '新建配方', objectType: 'recipe', objectName: name });
    img = sel.image;
  } else if (payload.imageVersionId !== null) {
    img = autoImageForChip(state, chip.vendor, chip.chipModel, payload.engine);
  }
  // 以 imageVersionId 为准派生推理框架/运行环境（忽略客户端传入的 engine/engineVersion/runtime/runtimeVersion 不一致值）。
  const engine = img ? img.engine : (payload.engine || spec.engines[0]);
  if (!spec.engines.includes(engine)) {
    return fail(`引擎/推理框架 ${engine} 与机型 ${spec.chipLabel} 不兼容（可选：${spec.engines.join('/')}）`, 'VALIDATION', { actionLabel: '新建配方', objectType: 'recipe', objectName: name });
  }
  const topology = payload.topology || 'mixed';
  const roleSpec = payload.roleSpec || (topology === 'mixed'
    ? { mixed: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 } }
    : { pd: { prefill: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 }, decode: { nodesPerUnit: 1, cardsPerNode: 8, tp: 8, pp: 1, dp: 1, replicas: 1 }, kvSupportedUnits: 1 } });
  const inf = { ...defaultInference(m.maxContext), ...(payload.inference || {}) };
  if (inf.maxContext > m.maxContext) return fail(`上下文 ${inf.maxContext} 超出模型上限 ${m.maxContext}`, 'VALIDATION', { actionLabel: '新建配方', objectType: 'recipe', objectName: name });
  const id = nextId(state, 'recipe', 'R', 2);
  const baseRecipe: RecipeRecord = {
    id, name, modelId: m.id, versionId: v.id, source: 'custom', vendor: spec.vendor, chipModel: spec.model,
    chipLabel: spec.chipLabel, engine, engineVersion: img ? img.engineVersion : (payload.engineVersion || '1.0.0'),
    imageRef: payload.imageRef || `mock://images/${engine.toLowerCase()}-demo`,
    runtime: img ? img.runtime : (payload.runtime || ''), runtimeVersion: img ? img.runtimeVersion : (payload.runtimeVersion || ''),
    topology, roleSpec, inference: inf, status: 'draft', baselineId: null, version: 1,
    description: payload.description || '', createdAt: state.clock, updatedAt: state.clock,
  };
  const recipe = img ? applyDerivedToRecipe(baseRecipe, img) : { ...baseRecipe, imageVersionId: null };
  state.recipes.push(recipe);
  pushAudit(state, ctx, { action: 'recipe.create', actionLabel: '新建配方', objectType: 'recipe', objectId: recipe.id, objectName: recipe.name, after: { modelId: m.id, versionId: v.id, topology, imageVersionId: recipe.imageVersionId, engine: recipe.engine, engineVersion: recipe.engineVersion, runtime: recipe.runtime, runtimeVersion: recipe.runtimeVersion, status: 'draft' } });
  return ok(recipe);
}

export function copyRecipe(state: V3State, payload: { recipeId: string; modelId?: string; versionId?: string; name?: string; imageVersionId?: string | null }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const src = state.recipes.find((r) => r.id === payload.recipeId);
  if (!src) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '复制配方', objectType: 'recipe', objectId: payload.recipeId });
  const modelId = payload.modelId || src.modelId;
  const versionId = payload.versionId || src.versionId;
  const m = state.models.find((x) => x.id === modelId);
  if (!m) return fail('模型不存在', 'VALIDATION', { actionLabel: '复制配方', objectType: 'recipe', objectId: src.id, objectName: src.name });
  const scopeCopy = rejectNonTextModel(m, '复制配方', 'recipe', src.id, src.name);
  if (scopeCopy) return scopeCopy;
  if (!m.versions.some((v) => v.id === versionId)) return fail('模型版本不存在', 'VALIDATION', { actionLabel: '复制配方', objectType: 'recipe', objectId: src.id, objectName: src.name });
  const id = nextId(state, 'recipe', 'R', 2);
  let copy: RecipeRecord = {
    ...JSON.parse(JSON.stringify(src)), id, name: (payload.name || '').trim() || `${src.name}（副本）`,
    modelId, versionId, source: 'custom', templateId: src.templateId, status: 'draft', baselineId: null, version: 1,
    description: `复制自 ${src.id} ${src.name}；复制参数后需独立录入并发布 QA 基线。`, createdAt: state.clock, updatedAt: state.clock,
  };
  if (payload.imageVersionId !== undefined) {
    if (payload.imageVersionId) {
      const sel = selectEnabledImage(state, payload.imageVersionId, { vendor: src.vendor, chipModel: src.chipModel });
      if (sel.error || !sel.image) return fail(sel.error || '推理镜像不可用', sel.code || 'IMAGE_INVALID', { actionLabel: '复制配方', objectType: 'recipe', objectId: src.id, objectName: src.name });
      copy = applyDerivedToRecipe(copy, sel.image);
    } else {
      copy = clearImageDerived(copy) as RecipeRecord;
      copy.imageVersionId = null;
    }
  } else if (src.imageVersionId) {
    const img = state.imageVersions.find((x) => x.id === src.imageVersionId);
    if (img) copy = applyDerivedToRecipe(copy, img);
  }
  state.recipes.push(copy);
  pushAudit(state, ctx, { action: 'recipe.copy', actionLabel: '复制配方', objectType: 'recipe', objectId: copy.id, objectName: copy.name, after: { from: src.id, modelId, versionId, imageVersionId: copy.imageVersionId, status: 'draft' } });
  return ok(copy);
}

/** 草稿配方编辑：仅 draft 可编辑；已提交评测/发布/被产线引用或已有基线的配方锁定镜像引用与字段，需改版。 */
export function updateRecipe(state: V3State, payload: { recipeId: string; patch: Partial<RecipeRecord> }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const r = state.recipes.find((x) => x.id === payload.recipeId);
  if (!r) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '编辑配方', objectType: 'recipe', objectId: payload.recipeId });
  if (r.status !== 'draft') {
    return fail('仅草稿配方可原地编辑；已提交评测/已发布/已停用配方请使用“改版”生成新版本', 'INVALID_STATE', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
  }
  const patch = { ...(payload.patch || {}) };
  const referencedByLine = state.lines.some((l) => l.recipeId === r.id && l.status !== 'offline');
  const hasBaseline = state.baselines.some((b) => b.recipeId === r.id && b.recipeVersion === r.version && b.status !== 'disabled');
  if (patch.imageVersionId !== undefined && patch.imageVersionId !== r.imageVersionId && (referencedByLine || hasBaseline)) {
    return fail('配方已被产线引用/已有基线或已提交评测，推理镜像引用已锁定；请使用“改版”生成新配方版本', 'LOCKED', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
  }
  const before = JSON.parse(JSON.stringify(r)) as RecipeRecord;
  const targetVendorRaw = patch.vendor !== undefined ? patch.vendor : r.vendor;
  const targetChipRaw = patch.chipModel !== undefined ? patch.chipModel : r.chipModel;
  let spec = state.deviceCatalog.find((d) => normalizeVendor(d.vendor) === normalizeVendor(targetVendorRaw) && normalizeChipModel(d.model) === normalizeChipModel(targetChipRaw));
  if (patch.vendor !== undefined || patch.chipModel !== undefined) {
    if (!spec) return fail(`机型 ${targetVendorRaw} ${targetChipRaw} 不在机型字典中`, 'VALIDATION', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
    r.vendor = spec.vendor; r.chipModel = spec.model; r.chipLabel = spec.chipLabel;
  } else {
    spec = state.deviceCatalog.find((d) => normalizeVendor(d.vendor) === normalizeVendor(r.vendor) && normalizeChipModel(d.model) === normalizeChipModel(r.chipModel)) || state.deviceCatalog[0];
  }
  const chip = { vendor: spec.vendor, chipModel: spec.model };
  let nextImageId: string | null | undefined = r.imageVersionId ?? null;
  if (patch.imageVersionId !== undefined) nextImageId = patch.imageVersionId;
  else if ((patch.vendor !== undefined || patch.chipModel !== undefined) && r.imageVersionId) {
    const cur = state.imageVersions.find((x) => x.id === r.imageVersionId);
    // 切换机型：清空不兼容镜像选择并清空派生字段。
    if (cur && !imageMatchesChip(cur, chip)) nextImageId = null;
  }
  if (nextImageId) {
    const sel = selectEnabledImage(state, nextImageId, chip);
    if (sel.error || !sel.image) return fail(sel.error || '推理镜像不可用', sel.code || 'IMAGE_INVALID', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
    const applied = applyDerivedToRecipe(r, sel.image);
    Object.assign(r, applied);
    if (!spec.engines.includes(r.engine)) {
      Object.assign(r, before);
      return fail(`引擎/推理框架 ${r.engine} 与机型 ${spec.chipLabel} 不兼容（可选：${spec.engines.join('/')}）`, 'VALIDATION', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
    }
  } else {
    // 清除镜像选择或切换机型后无兼容镜像：清空派生字段（engine/engineVersion/runtime/runtimeVersion）。
    const cleared = clearImageDerived(r) as RecipeRecord;
    r.imageVersionId = null;
    r.engine = cleared.engine; r.engineVersion = cleared.engineVersion; r.runtime = cleared.runtime; r.runtimeVersion = cleared.runtimeVersion; r.imageRef = cleared.imageRef;
  }
  // 其他可编辑字段（忽略客户端对派生字段的直接改写）
  if (patch.name !== undefined) {
    if (!patch.name.trim()) return fail('配方名称不能为空', 'VALIDATION', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
    r.name = patch.name.trim();
  }
  if (patch.modelId !== undefined || patch.versionId !== undefined) {
    const mid = patch.modelId ?? r.modelId;
    const vid = patch.versionId ?? r.versionId;
    const m = state.models.find((x) => x.id === mid);
    if (!m || !m.versions.some((v) => v.id === vid)) return fail('模型或版本不存在', 'VALIDATION', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
    const scopeEdit = rejectNonTextModel(m, '编辑配方', 'recipe', r.id, r.name);
    if (scopeEdit) return scopeEdit;
    r.modelId = mid; r.versionId = vid;
  }
  if (patch.topology !== undefined) r.topology = patch.topology;
  if (patch.roleSpec !== undefined) r.roleSpec = JSON.parse(JSON.stringify(patch.roleSpec));
  if (patch.inference !== undefined) {
    const m = state.models.find((x) => x.id === r.modelId);
    const inf = { ...r.inference, ...patch.inference };
    if (m && inf.maxContext > m.maxContext) return fail(`上下文 ${inf.maxContext} 超出模型上限 ${m.maxContext}`, 'VALIDATION', { actionLabel: '编辑配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
    r.inference = inf;
  }
  if (patch.description !== undefined) r.description = patch.description;
  r.updatedAt = state.clock;
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'recipe.update', actionLabel: '编辑配方草稿', objectType: 'recipe', objectId: r.id, objectName: r.name, before: { name: before.name, vendor: before.vendor, chipModel: before.chipModel, imageVersionId: before.imageVersionId ?? null, engine: before.engine, engineVersion: before.engineVersion, runtime: before.runtime || '', runtimeVersion: before.runtimeVersion || '' }, after: { name: r.name, vendor: r.vendor, chipModel: r.chipModel, imageVersionId: r.imageVersionId ?? null, engine: r.engine, engineVersion: r.engineVersion, runtime: r.runtime || '', runtimeVersion: r.runtimeVersion || '' } });
  return ok(r);
}

export function submitRecipeEval(state: V3State, payload: { recipeId: string }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const r = state.recipes.find((x) => x.id === payload.recipeId);
  if (!r) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '提交配方评测', objectType: 'recipe', objectId: payload.recipeId });
  if (r.status === 'published') return fail('配方已发布，修改请使用“改版”生成新版本', 'INVALID_STATE', { actionLabel: '提交配方评测', objectType: 'recipe', objectId: r.id, objectName: r.name });
  if (r.status === 'disabled') return fail('配方已停用，请先复制为新配方', 'INVALID_STATE', { actionLabel: '提交配方评测', objectType: 'recipe', objectId: r.id, objectName: r.name });
  const scopeEval = rejectNonTextModel(state.models.find((x) => x.id === r.modelId), '提交配方评测', 'recipe', r.id, r.name);
  if (scopeEval) return scopeEval;
  const imgCheck = validateRecipeImage(state, r);
  if (!imgCheck.ok) {
    return fail(imgCheck.reason, recipeImageErrorCode(state, r), { actionLabel: '提交配方评测', objectType: 'recipe', objectId: r.id, objectName: r.name });
  }
  const m = state.models.find((x) => x.id === r.modelId);
  const v = m?.versions.find((x) => x.id === r.versionId);
  if (!v || v.status !== 'valid') return fail('模型版本未通过校验，不能提交评测', 'VALIDATION', { actionLabel: '提交配方评测', objectType: 'recipe', objectId: r.id, objectName: r.name });
  const spec = state.deviceCatalog.find((d) => normalizeVendor(d.vendor) === normalizeVendor(r.vendor) && normalizeChipModel(d.model) === normalizeChipModel(r.chipModel));
  if (!spec || !spec.engines.includes(r.engine)) return fail(`配方环境不兼容：${r.chipLabel} 不支持 ${r.engine}`, 'VALIDATION', { actionLabel: '提交配方评测', objectType: 'recipe', objectId: r.id, objectName: r.name });
  const before = r.status;
  r.status = 'pending_eval';
  r.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'recipe.submit_eval', actionLabel: '提交配方评测', objectType: 'recipe', objectId: r.id, objectName: r.name, before: { status: before }, after: { status: r.status, imageVersionId: r.imageVersionId } });
  return ok(r);
}

export function approveRecipe(state: V3State, payload: { recipeId: string }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const r = state.recipes.find((x) => x.id === payload.recipeId);
  if (!r) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '模拟评测通过', objectType: 'recipe', objectId: payload.recipeId });
  if (r.status !== 'pending_eval') return fail('仅待评测配方可执行评测通过', 'INVALID_STATE', { actionLabel: '模拟评测通过', objectType: 'recipe', objectId: r.id, objectName: r.name });
  r.status = 'approved';
  r.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'recipe.approve', actionLabel: '模拟评测通过', objectType: 'recipe', objectId: r.id, objectName: r.name, after: { status: r.status } });
  return ok(r);
}

export function publishRecipe(state: V3State, payload: { recipeId: string }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const r = state.recipes.find((x) => x.id === payload.recipeId);
  if (!r) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '发布配方', objectType: 'recipe', objectId: payload.recipeId });
  const scopePublish = rejectNonTextModel(state.models.find((x) => x.id === r.modelId), '发布配方', 'recipe', r.id, r.name);
  if (scopePublish) return scopePublish;
  const imgCheck = validateRecipeImage(state, r);
  if (!imgCheck.ok) {
    return fail(imgCheck.reason, recipeImageErrorCode(state, r), { actionLabel: '发布配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
  }
  if (r.status === 'published') return ok(r);
  const effective = state.baselines.find((b) => b.recipeId === r.id && b.recipeVersion === r.version && b.status === 'published');
  if (!effective) return fail('无有效基线，禁止发布配方。请先在 P08 录入并发布该配方版本的 QA 基线', 'NO_BASELINE', { actionLabel: '发布配方', objectType: 'recipe', objectId: r.id, objectName: r.name });
  const before = r.status;
  r.status = 'published';
  r.baselineId = effective.id;
  r.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'recipe.publish', actionLabel: '发布配方', objectType: 'recipe', objectId: r.id, objectName: r.name, before: { status: before }, after: { status: r.status, baselineId: effective.id, imageVersionId: r.imageVersionId } });
  return ok(r);
}

export function disableRecipe(state: V3State, payload: { recipeId: string }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const r = state.recipes.find((x) => x.id === payload.recipeId);
  if (!r) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '停用配方', objectType: 'recipe', objectId: payload.recipeId });
  if (r.status === 'disabled') return ok(r);
  const lines = state.lines.filter((l) => l.recipeId === r.id && l.status === 'running').map((l) => l.id);
  const before = r.status;
  r.status = 'disabled';
  r.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'recipe.disable', actionLabel: '停用配方', objectType: 'recipe', objectId: r.id, objectName: r.name, before: { status: before }, after: { status: 'disabled', affectedLines: lines } });
  return ok(r);
}

export function reviseRecipe(state: V3State, payload: { recipeId: string; patch?: Partial<RecipeRecord> }, ctx: ActionContext): ActionResult<RecipeRecord> {
  const src = state.recipes.find((x) => x.id === payload.recipeId);
  if (!src) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '配方改版', objectType: 'recipe', objectId: payload.recipeId });
  const patch = { ...(payload.patch || {}) };
  const targetModel = state.models.find((x) => x.id === (patch.modelId ?? src.modelId));
  const scopeRevise = rejectNonTextModel(targetModel, '配方改版', 'recipe', src.id, src.name);
  if (scopeRevise) return scopeRevise;
  const targetVendorRaw = patch.vendor !== undefined ? patch.vendor : src.vendor;
  const targetChipRaw = patch.chipModel !== undefined ? patch.chipModel : src.chipModel;
  const spec = state.deviceCatalog.find((d) => normalizeVendor(d.vendor) === normalizeVendor(targetVendorRaw) && normalizeChipModel(d.model) === normalizeChipModel(targetChipRaw));
  if (!spec) return fail(`机型 ${targetVendorRaw} ${targetChipRaw} 不在机型字典中`, 'VALIDATION', { actionLabel: '配方改版', objectType: 'recipe', objectId: src.id, objectName: src.name });
  const chip = { vendor: spec.vendor, chipModel: spec.model };
  let imageId: string | null | undefined;
  if (patch.imageVersionId !== undefined) imageId = patch.imageVersionId;
  else if (src.imageVersionId) {
    const cur = state.imageVersions.find((x) => x.id === src.imageVersionId);
    imageId = cur && imageMatchesChip(cur, chip) ? cur.id : null;
  } else imageId = null;
  let image: ImageVersion | null = null;
  if (imageId) {
    image = state.imageVersions.find((x) => x.id === imageId) || null;
    if (!image) return fail(`未找到推理镜像版本 ${imageId}，请重新选择或登记`, 'IMAGE_NOT_FOUND', { actionLabel: '配方改版', objectType: 'recipe', objectId: src.id, objectName: src.name });
    if (!imageMatchesChip(image, chip)) {
      return fail(`镜像与机型/引擎不匹配：所选镜像 ${image.vendor} ${image.chipModel} 与配方 ${chip.vendor} ${chip.chipModel} 不一致`, 'IMAGE_MISMATCH', { actionLabel: '配方改版', objectType: 'recipe', objectId: src.id, objectName: src.name });
    }
    if (patch.imageVersionId !== undefined && image.status !== 'enabled') {
      return fail(imageStatusReason(image), image.status === 'disabled' ? 'IMAGE_DISABLED' : 'IMAGE_NOT_ENABLED', { actionLabel: '配方改版', objectType: 'recipe', objectId: src.id, objectName: src.name });
    }
  }
  const id = nextId(state, 'recipe', 'R', 2);
  let next: RecipeRecord = {
    ...JSON.parse(JSON.stringify(src)), ...patch, id, version: src.version + 1, status: 'draft', baselineId: null,
    name: (patch.name || `${src.name} v${src.version + 1}`), createdAt: state.clock, updatedAt: state.clock,
    description: patch.description || `由 ${src.id} v${src.version} 改版生成，需重新录入并发布 QA 基线。`,
  };
  next.vendor = spec.vendor; next.chipModel = spec.model; next.chipLabel = spec.chipLabel;
  next.roleSpec = JSON.parse(JSON.stringify(patch.roleSpec || src.roleSpec));
  next.inference = { ...src.inference, ...(patch.inference || {}) };
  if (image) {
    next = applyDerivedToRecipe(next, image);
  } else {
    const cleared = clearImageDerived(next) as RecipeRecord;
    next.imageVersionId = null;
    next.engine = cleared.engine; next.engineVersion = cleared.engineVersion; next.runtime = cleared.runtime; next.runtimeVersion = cleared.runtimeVersion; next.imageRef = cleared.imageRef;
  }
  state.recipes.push(next);
  syncImagesAlias(state);
  pushAudit(state, ctx, { action: 'recipe.revise', actionLabel: '配方改版', objectType: 'recipe', objectId: next.id, objectName: next.name, after: { from: src.id, version: next.version, status: next.status, imageVersionId: next.imageVersionId, engine: next.engine, engineVersion: next.engineVersion, runtime: next.runtime, runtimeVersion: next.runtimeVersion } });
  return ok(next);
}

/* ---------- 基线 ---------- */

export function saveBaselineDraft(state: V3State, payload: {
  recipeId: string; inputThroughput: number; hitRatePct: number; outputThroughput: number;
  testScale?: Partial<BaselineRecord['testScale']>; reportRef?: string; testedBy?: string; testedAt?: string;
  qualityResult?: 'pass' | 'pending' | 'fail'; loadConditions?: Partial<BaselineRecord['loadConditions']>;
  code?: string; id?: string;
}, ctx: ActionContext): ActionResult<BaselineRecord> {
  const r = state.recipes.find((x) => x.id === payload.recipeId);
  if (!r) return fail(`未找到配方 ${payload.recipeId}`, 'NOT_FOUND', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline' });
  const scopeBaseSave = rejectNonTextModel(state.models.find((x) => x.id === r.modelId), '保存 QA 基线草稿', 'baseline', r.id, r.name);
  if (scopeBaseSave) return scopeBaseSave;
  const input = Number(payload.inputThroughput);
  const output = Number(payload.outputThroughput);
  const hit = Number(payload.hitRatePct);
  if (!Number.isFinite(input) || input <= 0) return fail('输入吞吐必须为正数（Token/s）', 'VALIDATION', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: r.id, objectName: r.name });
  if (!Number.isFinite(output) || output <= 0) return fail('输出吞吐必须为正数（Token/s）', 'VALIDATION', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: r.id, objectName: r.name });
  if (!Number.isFinite(hit) || hit < 0 || hit > 100) return fail('命中率必须在 0–100% 之间', 'VALIDATION', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: r.id, objectName: r.name });
  let code = (payload.code || payload.id || '').trim();
  if (!code) code = nextId(state, 'baseline', 'QA-', 2);
  if (state.baselines.some((b) => b.id === code)) return fail(`基线编号 ${code} 已存在`, 'DUPLICATE', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: code });
  const scale = payload.testScale || {};
  let testScale: BaselineRecord['testScale'];
  if (r.topology === 'mixed') {
    const nodes = Number(scale.nodes ?? 1);
    const cards = Number(scale.cards ?? nodes * (r.roleSpec.mixed?.cardsPerNode || 8));
    const per = r.roleSpec.mixed?.nodesPerUnit || 1;
    if (!Number.isFinite(nodes) || nodes < per) return fail(`测试规模须与配方一致：混合配方 1 个标准单元至少需要 ${per} 台节点`, 'VALIDATION', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: r.id, objectName: r.name });
    testScale = { label: scale.label || `${nodes} 台 ${cards} 卡`, nodes, cards };
  } else {
    const pNodes = Number(scale.pNodes ?? (scale.nodes ? Math.max(1, Math.floor(scale.nodes / 2)) : 1));
    const dNodes = Number(scale.dNodes ?? (scale.nodes ? Math.max(1, scale.nodes - pNodes) : 1));
    const perP = r.roleSpec.pd?.prefill.nodesPerUnit || 1;
    const perD = r.roleSpec.pd?.decode.nodesPerUnit || 1;
    if (pNodes < perP || dNodes < perD) return fail(`测试规模须与配方一致：分离配方至少 ${perP} 台 P + ${perD} 台 D`, 'VALIDATION', { actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: r.id, objectName: r.name });
    testScale = {
      label: scale.label || `${pNodes}P+${dNodes}D 共 ${pNodes + dNodes} 台 ${(pNodes + dNodes) * 8} 卡`,
      nodes: pNodes + dNodes, cards: (pNodes + dNodes) * 8, pNodes, dNodes,
    };
  }
  const loadConditions = {
    inputLen: 1024, outputLen: 256, concurrency: 64, cacheCondition: '模拟场景：输入 1024 / 输出 256，缓存命中率按基线',
    ...(payload.loadConditions || {}),
  };
  const b: BaselineRecord = {
    id: code, code, recipeId: r.id, recipeVersion: r.version, modelId: r.modelId, versionId: r.versionId,
    topology: r.topology, testScale, inputThroughput: input, hitRatePct: hit, outputThroughput: output,
    loadConditions, qualityResult: payload.qualityResult || 'pending',
    reportRef: (payload.reportRef || '').trim() || `mock://reports/${code}.pdf`, status: 'draft',
    testedBy: (payload.testedBy || '').trim() || ctx.actor, testedAt: payload.testedAt || state.clock,
    publishedBy: null, publishedAt: null, createdAt: state.clock, updatedAt: state.clock,
  };
  state.baselines.push(b);
  pushAudit(state, ctx, { action: 'baseline.save_draft', actionLabel: '保存 QA 基线草稿', objectType: 'baseline', objectId: b.id, objectName: `${b.code} · ${r.name}`, after: { recipeId: r.id, input, hitRatePct: hit, output, testScale: b.testScale, status: 'draft' } });
  return ok(b);
}

export function publishBaseline(state: V3State, payload: { baselineId: string }, ctx: ActionContext): ActionResult<{ baseline: BaselineRecord; replaced: BaselineRecord | null }> {
  const b = state.baselines.find((x) => x.id === payload.baselineId);
  if (!b) return fail(`未找到基线 ${payload.baselineId}`, 'NOT_FOUND', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: payload.baselineId });
  if (b.status === 'published') return ok({ baseline: b, replaced: null });
  if (b.status === 'disabled' || b.status === 'replaced') return fail('该基线已归档/停用，请新建基线', 'INVALID_STATE', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  const r = state.recipes.find((x) => x.id === b.recipeId);
  if (!r) return fail('基线关联的配方不存在', 'NOT_FOUND', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  if (b.recipeVersion !== r.version) return fail(`基线版本（v${b.recipeVersion}）与当前配方版本（v${r.version}）不一致，请录入新基线`, 'VERSION', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  const scopeBasePub = rejectNonTextModel(state.models.find((x) => x.id === r.modelId), '发布 QA 基线', 'baseline', b.id, b.code);
  if (scopeBasePub) return scopeBasePub;
  if (b.qualityResult === 'fail') return fail('质量结论未通过，不能发布为有效基线；可归档后回到配方修改', 'QUALITY', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  const imgCheck = validateRecipeImage(state, r);
  if (!imgCheck.ok) return fail(imgCheck.reason, recipeImageErrorCode(state, r), { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  if (b.inputThroughput <= 0 || b.outputThroughput <= 0) return fail('在线生成的双维吞吐必须为正', 'VALIDATION', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  if (b.hitRatePct < 0 || b.hitRatePct > 100) return fail('命中率必须在 0–100% 之间', 'VALIDATION', { actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code });
  const existing = state.baselines.find((x) => x.id !== b.id && x.recipeId === b.recipeId && x.recipeVersion === b.recipeVersion && x.status === 'published');
  let replaced: BaselineRecord | null = null;
  if (existing) {
    existing.status = 'replaced';
    existing.updatedAt = state.clock;
    replaced = existing;
  }
  b.status = 'published';
  b.publishedBy = ctx.actor;
  b.publishedAt = state.clock;
  b.updatedAt = state.clock;
  if (b.qualityResult === 'pending') b.qualityResult = 'pass';
  r.baselineId = b.id;
  if (r.status !== 'disabled') r.status = 'published';
  r.updatedAt = state.clock;
  const affectedLines = state.lines.filter((l) => l.recipeId === r.id).map((l) => l.id);
  pushAudit(state, ctx, { action: 'baseline.publish', actionLabel: '发布 QA 基线', objectType: 'baseline', objectId: b.id, objectName: `${b.code} · ${r.name}`, before: replaced ? { replacedBaseline: replaced.id } : undefined, after: { status: 'published', recipeId: r.id, recipeVersion: r.version, replaced: replaced?.id || null, affectedLines } });
  return ok({ baseline: b, replaced });
}

export function replaceBaseline(state: V3State, payload: { baselineId: string }, ctx: ActionContext): ActionResult<{ baseline: BaselineRecord; replaced: BaselineRecord | null }> {
  return publishBaseline(state, payload, ctx);
}

export function disableBaseline(state: V3State, payload: { baselineId: string }, ctx: ActionContext): ActionResult<BaselineRecord> {
  const b = state.baselines.find((x) => x.id === payload.baselineId);
  if (!b) return fail(`未找到基线 ${payload.baselineId}`, 'NOT_FOUND', { actionLabel: '停用 QA 基线', objectType: 'baseline', objectId: payload.baselineId });
  if (b.status === 'disabled') return ok(b);
  const before = b.status;
  b.status = 'disabled';
  b.updatedAt = state.clock;
  const r = state.recipes.find((x) => x.id === b.recipeId);
  if (r && r.baselineId === b.id) {
    r.baselineId = null;
    if (r.status === 'published') r.status = 'approved';
    r.updatedAt = state.clock;
  }
  pushAudit(state, ctx, { action: 'baseline.disable', actionLabel: '停用 QA 基线', objectType: 'baseline', objectId: b.id, objectName: b.code, before: { status: before }, after: { status: 'disabled' } });
  return ok(b);
}

/* ==================== 用户 / 告警 / 设置 / 时钟 / 故障开关 / 导览 ==================== */

const ROLES = ['admin', 'compute_admin', 'model_engineer', 'qa', 'planner', 'ops', 'app_owner', 'sys_admin'];

function activeAdmins(state: V3State) {
  return state.users.filter((u) => u.status === 'active' && u.roles.includes('admin'));
}

export function createUser(state: V3State, payload: { name: string; dept?: string; email?: string; roles?: string[]; scope?: 'all' | { appIds: string[] }; status?: 'active' | 'disabled' }, ctx: ActionContext): ActionResult {
  const name = (payload?.name || '').trim();
  if (!name) return fail('请填写用户名', 'VALIDATION', { actionLabel: '新增用户', objectType: 'user' });
  const email = (payload.email || '').trim() || `${name.toLowerCase().replace(/\s+/g, '.')}@demo.mock`;
  if (state.users.some((u) => u.email === email)) return fail(`邮箱 ${email} 已被使用`, 'DUPLICATE', { actionLabel: '新增用户', objectType: 'user', objectName: name });
  const roles = (payload.roles && payload.roles.length ? payload.roles : ['app_owner']).filter((r) => ROLES.includes(r));
  if (!roles.length) return fail(`角色无效（可选：${ROLES.join('/')}）`, 'VALIDATION', { actionLabel: '新增用户', objectType: 'user', objectName: name });
  const id = nextId(state, 'user', 'u-', 2);
  const u = {
    id, name, dept: (payload.dept || '').trim() || '未分配部门', email, roles,
    scope: payload.scope || (roles.includes('app_owner') ? { appIds: [] } : 'all') as V3State['users'][number]['scope'],
    status: payload.status || 'active' as const, createdAt: state.clock, updatedAt: state.clock,
  };
  state.users.push(u);
  pushAudit(state, ctx, { action: 'user.create', actionLabel: '新增用户', objectType: 'user', objectId: u.id, objectName: u.name, after: { dept: u.dept, roles: u.roles, status: u.status } });
  return ok(u);
}

export function updateUser(state: V3State, payload: { userId: string; name?: string; dept?: string; email?: string }, ctx: ActionContext): ActionResult {
  const u = state.users.find((x) => x.id === payload.userId);
  if (!u) return fail(`未找到用户 ${payload.userId}`, 'NOT_FOUND', { actionLabel: '修改用户', objectType: 'user', objectId: payload.userId });
  const before = { name: u.name, dept: u.dept, email: u.email };
  if (payload.name !== undefined) {
    if (!payload.name.trim()) return fail('用户名不能为空', 'VALIDATION', { actionLabel: '修改用户', objectType: 'user', objectId: u.id, objectName: u.name });
    u.name = payload.name.trim();
  }
  if (payload.dept !== undefined) u.dept = payload.dept.trim();
  if (payload.email !== undefined) {
    if (state.users.some((x) => x.id !== u.id && x.email === payload.email)) return fail('邮箱已被其他用户使用', 'DUPLICATE', { actionLabel: '修改用户', objectType: 'user', objectId: u.id, objectName: u.name });
    u.email = payload.email.trim();
  }
  u.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'user.update', actionLabel: '修改用户', objectType: 'user', objectId: u.id, objectName: u.name, before, after: { name: u.name, dept: u.dept, email: u.email } });
  return ok(u);
}

export function grantRole(state: V3State, payload: { userId: string; role: string }, ctx: ActionContext): ActionResult {
  const u = state.users.find((x) => x.id === payload.userId);
  if (!u) return fail(`未找到用户 ${payload.userId}`, 'NOT_FOUND', { actionLabel: '授予角色', objectType: 'user', objectId: payload.userId });
  if (!ROLES.includes(payload.role)) return fail(`角色 ${payload.role} 不存在`, 'VALIDATION', { actionLabel: '授予角色', objectType: 'user', objectId: u.id, objectName: u.name });
  if (u.roles.includes(payload.role)) return ok({ user: u, unchanged: true });
  const before = [...u.roles];
  u.roles.push(payload.role);
  u.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'user.role.grant', actionLabel: '授予角色', objectType: 'user', objectId: u.id, objectName: u.name, before: { roles: before }, after: { roles: u.roles } });
  return ok(u);
}

export function revokeRole(state: V3State, payload: { userId: string; role: string }, ctx: ActionContext): ActionResult {
  const u = state.users.find((x) => x.id === payload.userId);
  if (!u) return fail(`未找到用户 ${payload.userId}`, 'NOT_FOUND', { actionLabel: '撤销角色', objectType: 'user', objectId: payload.userId });
  if (!u.roles.includes(payload.role)) return fail(`用户 ${u.name} 未拥有角色 ${payload.role}`, 'VALIDATION', { actionLabel: '撤销角色', objectType: 'user', objectId: u.id, objectName: u.name });
  if (payload.role === 'admin' && u.status === 'active' && activeAdmins(state).length <= 1) {
    return fail('必须保留至少一位有效管理员，不能撤销最后一位管理员', 'LAST_ADMIN', { actionLabel: '撤销角色', objectType: 'user', objectId: u.id, objectName: u.name });
  }
  const before = [...u.roles];
  u.roles = u.roles.filter((r) => r !== payload.role);
  u.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'user.role.revoke', actionLabel: '撤销角色', objectType: 'user', objectId: u.id, objectName: u.name, before: { roles: before }, after: { roles: u.roles } });
  return ok(u);
}

export function toggleUserStatus(state: V3State, payload: { userId: string; enabled: boolean }, ctx: ActionContext): ActionResult {
  const u = state.users.find((x) => x.id === payload.userId);
  if (!u) return fail(`未找到用户 ${payload.userId}`, 'NOT_FOUND', { actionLabel: '启停用户', objectType: 'user', objectId: payload.userId });
  if (!payload.enabled && u.status === 'active' && u.roles.includes('admin') && activeAdmins(state).length <= 1) {
    return fail('必须保留至少一位有效管理员，不能停用最后一位管理员', 'LAST_ADMIN', { actionLabel: '停用用户', objectType: 'user', objectId: u.id, objectName: u.name });
  }
  const before = u.status;
  u.status = payload.enabled ? 'active' : 'disabled';
  u.updatedAt = state.clock;
  pushAudit(state, ctx, { action: payload.enabled ? 'user.enable' : 'user.disable', actionLabel: payload.enabled ? '启用用户' : '停用用户', objectType: 'user', objectId: u.id, objectName: u.name, before: { status: before }, after: { status: u.status } });
  return ok(u);
}

/* ---------- 告警动作 ---------- */

export function ackAlert(state: V3State, payload: { alertId: string }, ctx: ActionContext): ActionResult<AlertRecord> {
  const a = state.alerts.find((x) => x.id === payload.alertId);
  if (!a) return fail(`未找到告警 ${payload.alertId}`, 'NOT_FOUND', { actionLabel: '确认告警', objectType: 'alert', objectId: payload.alertId });
  if (a.status === 'closed') return fail('告警已关闭', 'INVALID_STATE', { actionLabel: '确认告警', objectType: 'alert', objectId: a.id, objectName: a.title });
  if (a.status === 'ack') return ok(a);
  a.status = 'ack';
  a.ackedAt = state.clock;
  a.ackedBy = ctx.actor;
  a.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'alert.ack', actionLabel: '确认告警', objectType: 'alert', objectId: a.id, objectName: a.title, after: { status: 'ack', riskKept: !a.recoveredAt } });
  return ok(a);
}

export function recheckAlert(state: V3State, payload: { alertId: string }, ctx: ActionContext): ActionResult<{ recovered: boolean; message: string; alert: AlertRecord }> {
  const a = state.alerts.find((x) => x.id === payload.alertId);
  if (!a) return fail(`未找到告警 ${payload.alertId}`, 'NOT_FOUND', { actionLabel: '告警复检', objectType: 'alert', objectId: payload.alertId });
  if (a.status === 'closed') return fail('告警已关闭', 'INVALID_STATE', { actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title });
  if (a.type === 'gap') {
    const svcId = a.impact?.serviceId || a.resourceId;
    const ledger = computeLedgerForAlert(state, svcId);
    if (ledger.gInput > 0 || ledger.gOutput > 0) {
      pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, result: 'fail', reason: `仍存在保障缺口 ${ledger.gInput}/${ledger.gOutput}` });
      return ok({ recovered: false, message: `复检未通过：仍存在保障缺口 ${ledger.gInput.toLocaleString('en-US')} / ${ledger.gOutput.toLocaleString('en-US')}`, alert: a });
    }
    a.recoveredAt = a.recoveredAt || state.clock;
    a.updatedAt = state.clock;
    pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, after: { recoveredAt: a.recoveredAt } });
    return ok({ recovered: true, message: '复检通过：保障缺口已消除，可关闭告警', alert: a });
  }
  if (a.type === 'node_fault' || a.code === 'L02-FAULT' || a.dedupeKey === 'L02-FAULT') {
    if (state.faults.l02Fault) {
      pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, result: 'fail', reason: 'L02 故障仍存在' });
      return ok({ recovered: false, message: '复检未通过：L02 故障仍在（请先执行“恢复 L02”），告警保持风险提示', alert: a });
    }
    a.recoveredAt = a.recoveredAt || state.clock;
    a.updatedAt = state.clock;
    pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, after: { recoveredAt: a.recoveredAt } });
    return ok({ recovered: true, message: '复检通过：L02 已恢复，告警可关闭', alert: a });
  }
  if (a.type === 'endpoint') {
    if (state.faults.endpointFail) {
      pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, result: 'fail', reason: '端点失效开关仍未恢复' });
      return ok({ recovered: false, message: '复检未通过：L01 端点仍失效', alert: a });
    }
    a.recoveredAt = a.recoveredAt || state.clock;
    a.updatedAt = state.clock;
    pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, after: { recoveredAt: a.recoveredAt } });
    return ok({ recovered: true, message: '复检通过：端点已恢复，告警可关闭', alert: a });
  }
  if (a.type === 'borrow_reclaim') {
    const pending = state.borrows.some((b) => b.status === 'reclaiming');
    if (pending) return ok({ recovered: false, message: '复检未通过：仍有借用“回收中”，推进模拟时间 15 分钟后在途请求完成归还', alert: a });
    a.recoveredAt = a.recoveredAt || state.clock;
    a.updatedAt = state.clock;
    pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, after: { recoveredAt: a.recoveredAt } });
    return ok({ recovered: true, message: '复检通过：借用已归还，告警可关闭', alert: a });
  }
  a.recoveredAt = a.recoveredAt || state.clock;
  a.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'alert.recheck', actionLabel: '告警复检', objectType: 'alert', objectId: a.id, objectName: a.title, after: { recoveredAt: a.recoveredAt } });
  return ok({ recovered: true, message: '复检通过，可关闭告警', alert: a });
}

function computeLedgerForAlert(state: V3State, serviceId: string): { gInput: number; gOutput: number } {
  const now = parseMs(state.clock);
  const ledger = computeLedger(state, { serviceId, fromMs: now, toMs: now + 60 * 1000 });
  const cur = ledger.current || ledger.windows[0];
  return { gInput: cur?.gInput ?? 0, gOutput: cur?.gOutput ?? 0 };
}

export function closeAlert(state: V3State, payload: { alertId: string }, ctx: ActionContext): ActionResult<AlertRecord> {
  const a = state.alerts.find((x) => x.id === payload.alertId);
  if (!a) return fail(`未找到告警 ${payload.alertId}`, 'NOT_FOUND', { actionLabel: '关闭告警', objectType: 'alert', objectId: payload.alertId });
  if (a.status === 'closed') return ok(a);
  const needsRecovery = ['node_fault', 'endpoint', 'gap', 'borrow_reclaim', 'task'].includes(a.type);
  if (needsRecovery && !a.recoveredAt) {
    return fail('异常尚未恢复，暂不能关闭；确认操作只保留风险提示，请在复检恢复后关闭', 'NOT_RECOVERED', { actionLabel: '关闭告警', objectType: 'alert', objectId: a.id, objectName: a.title });
  }
  a.status = 'closed';
  a.closedAt = state.clock;
  a.updatedAt = state.clock;
  pushAudit(state, ctx, { action: 'alert.close', actionLabel: '关闭告警', objectType: 'alert', objectId: a.id, objectName: a.title, after: { status: 'closed', recoveredAt: a.recoveredAt } });
  return ok(a);
}

/* ---------- 演示时钟 / 故障开关 / 导览 ---------- */

export function advanceClock(state: V3State, payload: { minutes: number }, ctx: ActionContext): ActionResult<{ clock: string }> {
  const minutes = Number(payload?.minutes);
  if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isInteger(minutes)) return fail('推进时长须为正整数分钟', 'VALIDATION', { actionLabel: '推进模拟时间', objectType: 'clock' });
  if (minutes > 24 * 60 * 30) return fail('单次推进不得超过 30 天', 'VALIDATION', { actionLabel: '推进模拟时间', objectType: 'clock' });
  const before = state.clock;
  state.clock = addMinutesIso(state.clock, minutes);
  reconcileState(state);
  pushAudit(state, ctx, { action: 'clock.advance', actionLabel: `推进模拟时间 +${minutes} 分钟`, objectType: 'clock', objectId: 'clock', objectName: '模拟时钟', before: { clock: before }, after: { clock: state.clock } });
  return ok({ clock: state.clock });
}

export function jumpClock(state: V3State, payload: { target: '09:00' | '18:00' }, ctx: ActionContext): ActionResult<{ clock: string }> {
  const target = payload?.target;
  if (target !== '09:00' && target !== '18:00') return fail('仅支持跳到 09:00 或 18:00', 'VALIDATION', { actionLabel: '跳转模拟时间', objectType: 'clock' });
  const now = parseMs(state.clock);
  const today = toShDay(now);
  const targetMs = parseMs(`${today}T${target}:00+08:00`);
  if (targetMs <= now) {
    return fail(`当前模拟时间 ${formatShDateTime(state.clock)} 已不早于 ${today} ${target}，不能倒退`, 'BACKWARD', { actionLabel: `跳到 ${target}`, objectType: 'clock' });
  }
  const mins = Math.round((targetMs - now) / 60000);
  const before = state.clock;
  state.clock = toShIso(targetMs);
  reconcileState(state);
  pushAudit(state, ctx, { action: 'clock.jump', actionLabel: `跳到 ${target}`, objectType: 'clock', objectId: 'clock', objectName: '模拟时钟', before: { clock: before }, after: { clock: state.clock, minutes: mins } });
  return ok({ clock: state.clock });
}

function ensureAlert(state: V3State, seed: Partial<AlertRecord> & { code: string; title: string; desc: string; type: AlertRecord['type']; level: AlertRecord['level']; resourceType: string; resourceId: string }): AlertRecord {
  const existing = state.alerts.find((a) => a.dedupeKey === seed.code || a.code === seed.code);
  if (existing) {
    existing.title = seed.title;
    existing.desc = seed.desc;
    existing.impact = seed.impact || existing.impact;
    existing.recoveredAt = null;
    if (existing.status === 'closed') existing.status = 'open';
    existing.updatedAt = state.clock;
    return existing;
  }
  const a: AlertRecord = {
    id: nextId(state, 'alert', 'AL-', 3), code: seed.code, dedupeKey: seed.code, level: seed.level, type: seed.type,
    title: seed.title, desc: seed.desc, resourceType: seed.resourceType, resourceId: seed.resourceId,
    status: 'open', createdAt: state.clock, recoveredAt: null, closedAt: null, updatedAt: state.clock,
    taskId: seed.taskId ?? null, impact: seed.impact,
  };
  state.alerts.push(a);
  return a;
}

export function setFault(state: V3State, payload: { fault: keyof V3State['faults']; on: boolean }, ctx: ActionContext): ActionResult {
  const key = payload?.fault;
  const valid = ['l02Fault', 'weightUnreachable', 'warmupFail', 'endpointFail', 'guaranteeRecover'];
  if (!valid.includes(key)) return fail(`未知演示开关 ${String(key)}`, 'VALIDATION', { actionLabel: '演示开关', objectType: 'fault' });
  const on = !!payload.on;
  if (state.faults[key] === on) return ok({ unchanged: true, fault: key, on });
  state.faults[key] = on;

  if (key === 'l02Fault') {
    if (on) {
      const task = makeTask(state, {
        type: 'fault_repair', title: 'L02 故障排查与复检', targetType: 'line', targetId: 'L02', status: 'running',
        steps: [{ name: '故障定位', status: 'success' }, { name: '节点隔离', status: 'success' }, { name: '复检恢复', status: 'pending' }],
        startedAt: state.clock,
      });
      const a = ensureAlert(state, {
        code: 'L02-FAULT', level: 'critical', type: 'node_fault', title: 'L02 节点故障（模拟注入）',
        desc: 'L02 产线故障不可调度，故障占用继续计费；已保障流量可能产生缺口。处理步骤：确认告警 → 恢复 L02（复检）→ 关闭告警。',
        resourceType: 'line', resourceId: 'L02',
        impact: { serviceId: 'S01', appIds: ['A01', 'A02', 'A03'], gapInput: 0, gapOutput: 0, note: '故障占用继续计费，可在调试控制抽屉恢复 L02；受影响部门：客服部、产品部、办公室。' },
      });
      a.taskId = task.id;
      pushAudit(state, ctx, { action: 'fault.l02.inject', actionLabel: '注入 L02 故障', objectType: 'line', objectId: 'L02', objectName: 'L02', taskId: task.id });
    } else {
      const a = state.alerts.find((x) => x.code === 'L02-FAULT' || x.dedupeKey === 'L02-FAULT');
      const tasks = state.tasks.filter((t) => t.type === 'fault_repair' && t.targetId === 'L02');
      for (const t of tasks) {
        if (t.status !== 'success') {
          t.status = 'success'; t.finishedAt = state.clock; t.error = null;
          t.steps = t.steps.map((s) => ({ ...s, status: 'success' }));
        }
      }
      if (a) {
        a.recoveredAt = state.clock;
        a.desc = '复检通过：L02 已恢复，故障占用结束；告警可关闭。';
        a.updatedAt = state.clock;
      }
      pushAudit(state, ctx, { action: 'fault.l02.recover', actionLabel: '恢复 L02（复检）', objectType: 'line', objectId: 'L02', objectName: 'L02', after: { recoveredAt: state.clock } });
    }
  } else if (key === 'endpointFail') {
    if (on) {
      ensureAlert(state, {
        code: 'L01-ENDPOINT', level: 'warning', type: 'endpoint', title: 'L01 端点失效（模拟注入）',
        desc: 'L01 端点健康检查失败，网关按策略跳过 L01；S01 仅剩 L02 可调度。恢复入口：演示控制 → 端点失效开关。',
        resourceType: 'line', resourceId: 'L01', impact: { serviceId: 'S01', appIds: ['A01', 'A02', 'A03'], note: '受影响部门：客服部、产品部、办公室。' },
      });
      pushAudit(state, ctx, { action: 'fault.endpoint.on', actionLabel: '开启端点失效开关', objectType: 'line', objectId: 'L01', objectName: 'L01' });
    } else {
      const a = state.alerts.find((x) => x.code === 'L01-ENDPOINT');
      if (a) { a.recoveredAt = state.clock; a.desc = '端点失效开关已恢复，L01 端点健康检查通过，告警可关闭。'; a.updatedAt = state.clock; }
      pushAudit(state, ctx, { action: 'fault.endpoint.off', actionLabel: '关闭端点失效开关', objectType: 'line', objectId: 'L01', objectName: 'L01' });
    }
  } else if (key === 'warmupFail') {
    if (on) {
      ensureAlert(state, {
        code: 'WARMUP-FAIL', level: 'warning', type: 'system', title: '预热失败开关已开启',
        desc: '后续新部署或扩容将在“预热”步骤失败；失败后保留原供给，需执行“清理失败占用”后关闭开关重试。恢复入口：演示控制 → 预热失败开关。',
        resourceType: 'config', resourceId: 'warmupFail', impact: { note: '下一次部署/扩容任务将在预热步骤失败。' },
      });
      pushAudit(state, ctx, { action: 'fault.warmup.on', actionLabel: '开启预热失败开关', objectType: 'config', objectId: 'warmupFail', objectName: '预热失败开关' });
    } else {
      const a = state.alerts.find((x) => x.code === 'WARMUP-FAIL');
      if (a) { a.recoveredAt = state.clock; a.desc = '预热失败开关已关闭，可重新部署/扩容或重试任务；告警可关闭。'; a.updatedAt = state.clock; }
      pushAudit(state, ctx, { action: 'fault.warmup.off', actionLabel: '关闭预热失败开关', objectType: 'config', objectId: 'warmupFail', objectName: '预热失败开关' });
    }
  } else if (key === 'weightUnreachable') {
    if (on) {
      ensureAlert(state, {
        code: 'WEIGHT-UNREACHABLE', level: 'warning', type: 'system', title: '权重地址不可用（模拟开关）',
        desc: '模型版本校验将失败，新部署将在“加载权重”步骤失败；已运行产线不受影响。恢复入口：演示控制 → 权重地址不可用开关。',
        resourceType: 'config', resourceId: 'weightUnreachable', impact: { note: '校验失败与新部署加载失败。' },
      });
      pushAudit(state, ctx, { action: 'fault.weight.on', actionLabel: '开启权重地址不可用开关', objectType: 'config', objectId: 'weightUnreachable', objectName: '权重地址不可用' });
    } else {
      const a = state.alerts.find((x) => x.code === 'WEIGHT-UNREACHABLE');
      if (a) { a.recoveredAt = state.clock; a.desc = '权重地址恢复可读，可重新校验或重试部署；告警可关闭。'; a.updatedAt = state.clock; }
      pushAudit(state, ctx, { action: 'fault.weight.off', actionLabel: '关闭权重地址不可用开关', objectType: 'config', objectId: 'weightUnreachable', objectName: '权重地址不可用' });
    }
  } else if (key === 'guaranteeRecover') {
    if (on) {
      state.realtimeUsage['客服部'] = { input: 42000, output: 8400, updatedAt: state.clock };
      state.realtimeUsage['A01'] = { input: 42000, output: 8400, updatedAt: state.clock };
      for (const b of state.borrows) {
        if ((lenderDeptOf(b, state.apps) === '客服部' || b.lenderAppId === 'A01') && b.status === 'active') {
          b.status = 'reclaiming';
          b.reclaimStartedAt = state.clock;
          b.returnedInput = 0;
          b.returnedOutput = 0;
        }
      }
      ensureAlert(state, {
        code: 'BORROW-RECLAIM', level: 'warning', type: 'borrow_reclaim', title: '客服部保障流量回升，借用回收中',
        desc: '客服部需求回升：停止新增借用、收紧共享新请求；办公室借用显示“回收中”，在途流式请求完成后归还；无法即时满足的部分已提示告警。',
        resourceType: 'service', resourceId: 'S01', impact: { serviceId: 'S01', appIds: ['A01', 'A03'], gapInput: 0, gapOutput: 0, note: '受影响部门：客服部、办公室。' },
      });
      pushAudit(state, ctx, { action: 'fault.borrow.recover_on', actionLabel: '开启保障流量回升（借用回收）', objectType: 'guarantee', objectId: 'G-01', objectName: '客服部 · S01 保障', after: { realtimeUsageDept: state.realtimeUsage['客服部'], borrows: state.borrows.filter((b) => b.reclaimStartedAt === state.clock).map((b) => ({ id: b.id, status: b.status })) } });
    } else {
      state.realtimeUsage['客服部'] = { input: 20000, output: 4000, updatedAt: state.clock };
      state.realtimeUsage['A01'] = { input: 20000, output: 4000, updatedAt: state.clock };
      for (const b of state.borrows) {
        if ((lenderDeptOf(b, state.apps) === '客服部' || b.lenderAppId === 'A01') && b.status === 'reclaiming') {
          b.status = 'active';
          b.reclaimStartedAt = null;
        }
      }
      const a = state.alerts.find((x) => x.code === 'BORROW-RECLAIM');
      if (a) { a.recoveredAt = state.clock; a.desc = '保障流量回落，借用回收已撤销，恢复原借用状态；告警可关闭。'; a.updatedAt = state.clock; }
      pushAudit(state, ctx, { action: 'fault.borrow.recover_off', actionLabel: '关闭保障流量回升开关', objectType: 'guarantee', objectId: 'G-01', objectName: '客服部 · S01 保障', after: { realtimeUsageDept: state.realtimeUsage['客服部'] } });
    }
  }
  return ok({ fault: key, on });
}

export function setGuide(state: V3State, payload: Partial<GuideState>, ctx: ActionContext): ActionResult<GuideState> {
  const before = { ...state.guide };
  if (payload.open !== undefined) state.guide.open = payload.open;
  if (payload.dismissed !== undefined) state.guide.dismissed = payload.dismissed;
  if (payload.manualClosedScript !== undefined) state.guide.manualClosedScript = payload.manualClosedScript;
  if (payload.completed) state.guide.completed = { ...state.guide.completed, ...payload.completed };
  pushAudit(state, ctx, { action: 'guide.update', actionLabel: '演示指引设置', objectType: 'guide', objectId: 'guide', objectName: '演示指引', before, after: state.guide });
  return ok(state.guide);
}

export function guideVisit(state: V3State, path: string): void {
  const base = path.split('?')[0].replace(/\/+$/, '') || '/';
  const map: Record<string, string[]> = {
    '/overview': ['ops-overview'],
    '/capacity/ledger': ['ops-ledger'],
  };
  const keys = map[base] || [];
  for (const k of keys) if (!state.guide.completed[k]) state.guide.completed[k] = true;
}