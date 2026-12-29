import type { Center, Cluster, ComputeNode, Factory, Group, Pool, V4State } from './types';
import { currentActor, hourlyPriceAt, nodePriceChanges, plantCapacityAt } from './core';
import { getRole, tx } from './store';
import { toBeijingIso } from './time';

export const computeSelectors = {
  ...extraSelectors(),
  centers: (s: V4State) => s.centers,
  factory: (s: V4State) => s.factory,
  pools: (s: V4State) => s.pools,
  nodes: (s: V4State) => s.nodes,
  cards: (s: V4State) => s.cards,
  agents: (s: V4State) => s.agents,
  clusters: (s: V4State) => s.clusters,
  groups: (s: V4State) => s.groups,
  idleNodes: (s: V4State) => s.nodes.filter((n) => n.usage === '空闲'),
  nodeById: (s: V4State, id: string) => s.nodes.find((n) => n.id === id || n.code === id) || null,
  /** 工厂资源概况（不逐层累加，按节点/卡唯一计数）。 */
  resourceSummary: (s: V4State) => ({
    nodes: s.nodes.length,
    cards: s.nodes.reduce((sum, n) => sum + n.cards, 0),
    deployedCards: s.nodes.filter((n) => n.usage === '已占用').reduce((sum, n) => sum + n.cards, 0),
    idleCards: s.nodes.filter((n) => n.usage === '空闲').reduce((sum, n) => sum + n.cards, 0),
    effectiveCapacity: plantCapacityAt(s, s.clock).effective,
  }),
};

export const computeActions = {
  ...extraActions(),
  /** 登记算力中心。 */
  registerCenter(payload: { code?: string; name: string; region?: string; note?: string }): Center {
    return tx(
      (draft) => {
        const name = (payload?.name || '').trim();
        if (!name) throw new Error('中心名称必填');
        const code = (payload.code?.trim() || `DC${String(draft.centers.length + 1).padStart(2, '0')}`).toUpperCase();
        if (draft.centers.some((c) => c.code === code || c.name === name)) throw new Error(`算力中心重复：${code} / ${name}`);
        const center: Center = { id: code, code, name, region: payload.region, status: '运行中', createdAt: draft.clock, note: payload.note };
        draft.centers.push(center);
        return center;
      },
      { action: '登记算力中心', objectType: 'center', objectId: payload?.code || '', objectName: payload?.name, after: '中心登记成功' },
    );
  },

  /** 创建工厂（自动建立唯一总池）。 */
  createFactory(payload: { code?: string; name: string; centerId?: string; owner?: string; timezone?: string }): Factory {
    return tx(
      (draft) => {
        const name = (payload?.name || '').trim();
        if (!name) throw new Error('工厂名称必填');
        if (draft.factory) throw new Error('首期仅启用一个工厂，已存在工厂');
        const center = draft.centers.find((c) => c.id === payload.centerId || c.code === payload.centerId) || (!payload.centerId ? draft.centers[0] : undefined);
        if (!center) throw new Error('请先登记算力中心');
        const code = (payload.code?.trim() || 'F01').toUpperCase();
        const factory: Factory = {
          id: code,
          code,
          name,
          centerId: center.id,
          owner: payload.owner || currentActor(draft, getRole()).name,
          timezone: payload.timezone || 'Asia/Shanghai',
          status: '运行中',
          createdAt: draft.clock,
        };
        draft.factory = factory;
        draft.settings = {
          ...draft.settings,
          factoryName: name,
          factoryCode: code,
          centerId: center.id,
          owner: factory.owner,
          timezone: factory.timezone,
          updatedAt: draft.clock,
        };
        const pool: Pool = { id: `POOL-${code}`, factoryId: code, name: `${name} · 唯一总池`, kind: 'general', nodeIds: [], createdAt: draft.clock };
        draft.pools.push(pool);
        return factory;
      },
      { action: '创建工厂', objectType: 'factory', objectId: payload?.code || '', objectName: payload?.name, after: '创建工厂与唯一总池' },
    );
  },

  /** 登记已交付节点（未分配，生成独立加速卡资产）。 */
  registerNode(payload: { code?: string; name?: string; nodeModel: string; vendor?: string; cards?: number; hourlyPrice?: number; centerId?: string; leaseStart?: string; leaseEnd?: string; address?: string; assetId?: string; cpu?: string; memoryGb?: number; diskGb?: number; network?: string; interconnect?: string; driver?: string }): ComputeNode {
    return tx(
      (draft) => {
        const nodeModel = payload?.nodeModel?.trim();
        if (!nodeModel) throw new Error('机型必填');
        const cat = draft.catalog.machineModels.find((m) => m.model === nodeModel);
        const cardsCount = payload.cards ?? cat?.cardsPerNode ?? 8;
        const seq = draft.nodes.length + 1;
        const code = (payload.code?.trim() || `N${String(seq).padStart(2, '0')}`).toUpperCase();
        if (draft.nodes.some((n) => n.code === code)) throw new Error(`节点编码重复：${code}`);
        const center = draft.centers.find((c) => c.id === (payload.centerId || draft.centers[0]?.id));
        if (!center) throw new Error('请选择有效交付中心');
        const leaseStart = payload.leaseStart || draft.clock;
        const leaseEnd = payload.leaseEnd || '2027-06-30T00:00:00+08:00';
        const hourlyPrice = payload.hourlyPrice ?? cat?.suggestedHourlyPrice ?? 50;
        if (!Number.isInteger(cardsCount) || cardsCount < 1 || cardsCount > 128) throw new Error('卡数必须为 1–128 的整数');
        if ([payload.memoryGb, payload.diskGb].some((size) => size !== undefined && (!Number.isFinite(size) || size <= 0))) throw new Error('内存和磁盘须为正数');
        if (!Number.isFinite(hourlyPrice) || hourlyPrice < 0) throw new Error('租价无效');
        if (!Number.isFinite(Date.parse(leaseStart)) || !Number.isFinite(Date.parse(leaseEnd)) || Date.parse(leaseEnd) <= Date.parse(leaseStart)) throw new Error('租期结束必须晚于开始');
        const address = payload.address?.trim().toLowerCase();
        const assetId = payload.assetId?.trim().toUpperCase() || code;
        const deliveries = extension(draft, true).deliveries;
        if (draft.nodes.some((n) => (deliveries[n.id]?.assetId || n.code) === assetId ||
            (address && deliveries[n.id]?.address === address))) throw new Error('资产 ID 或管理地址重复');
        deliveries[code] = { address, assetId };
        const nodeId = code;
        const cardIds = Array.from({ length: cardsCount }, (_, i) => `CARD-${code}-${i + 1}`);
        const node: ComputeNode = {
          id: nodeId,
          code,
          name: payload.name || code,
          centerId: center.id,
          nodeModel,
          vendor: payload.vendor || cat?.vendor || 'NVIDIA',
          cards: cardsCount,
          cardIds,
          memoryGb: payload.memoryGb,
          cpu: payload.cpu, diskGb: payload.diskGb, network: payload.network, interconnect: payload.interconnect, driver: payload.driver,
          hourlyPrice, leaseStart, leaseEnd,
          takeoverStatus: '待接管',
          health: '未知',
          org: '未分配',
          usage: '空闲',
          status: '待分配',
          clusterId: null,
          groupId: null,
          lineId: null,
          agentId: null,
          createdAt: draft.clock,
        };
        draft.nodes.push(node);
        history(draft, node, '登记交付');
        cardIds.forEach((cid, idx) => {
          draft.cards.push({
            id: cid,
            assetId: `GPU-${code}-${String(idx + 1).padStart(2, '0')}`,
            nodeId,
            slot: idx + 1,
            model: nodeModel,
            memoryGb: cat?.memoryGbPerCard || 64,
            health: '未知',
            status: '空闲',
          });
        });
        return node;
      },
      { action: '登记算力节点', objectType: 'node', objectId: payload?.code || '', objectName: payload?.nodeModel, after: '节点待分配' },
    );
  },

  /** 将节点分配给当前工厂总池（整机入池）。 */
  assignNodeToFactory(nodeId: string): ComputeNode {
    return tx(
      (draft) => {
        if (!draft.factory) throw new Error('请先创建工厂');
        const node = draft.nodes.find((n) => n.id === nodeId || n.code === nodeId);
        if (!node) throw new Error(`节点不存在：${nodeId}`);
        if (node.factoryId && node.factoryId !== draft.factory.id) throw new Error('节点已属于其他工厂');
        if (node.poolId) throw new Error('节点已入池');
        if (node.centerId !== draft.factory.centerId) throw new Error('节点与工厂须属于同一中心');
        const pool = draft.pools.find((p) => p.factoryId === draft.factory?.id);
        if (!pool) throw new Error('工厂总池不存在');
        node.factoryId = draft.factory.id;
        node.poolId = pool.id;
        node.org = '已入池';
        node.status = '待接管';
        node.takeoverStatus = '待接管';
        history(draft, node, '分配工厂');
        if (!pool.nodeIds.includes(node.id)) pool.nodeIds.push(node.id);
        return node;
      },
      { action: '节点分配工厂', objectType: 'node', objectId: nodeId, objectName: nodeId, after: '节点已入池待接管' },
    );
  },

  takeOverNode(nodeId: string, observed: Observation = {}): ComputeNode {
    return runCompute('模拟接管', nodeId, (s) => {
      const n = requireNode(s, nodeId);
      if (n.takeoverStatus === '已接管') throw new Error('节点已接管，请使用复检');
      return checkNode(s, n, observed);
    });
  },

  /** 创建同构集群。 */
  createCluster(payload: { code?: string; name?: string; nodeModel: string; nodeIds: string[] }): Cluster {
    return tx(
      (draft) => {
        const code = (payload.code?.trim() || `K${String(draft.clusters.length + 1).padStart(2, '0')}`).toUpperCase();
        if (draft.clusters.some((c) => c.code === code)) throw new Error(`集群编码重复：${code}`);
        if (!draft.factory) throw new Error('请先创建工厂');
        if (!payload.nodeModel || !payload.nodeIds.length) throw new Error('请选择机型和成员');
        if (new Set(payload.nodeIds).size !== payload.nodeIds.length) throw new Error('成员重复');
        const nodes: ComputeNode[] = [];
        for (const nid of payload.nodeIds) {
          const n = draft.nodes.find((x) => x.id === nid || x.code === nid);
          if (!n) throw new Error(`节点不存在：${nid}`);
          if (n.nodeModel !== payload.nodeModel) throw new Error(`异构节点不可入群：${n.code} 为 ${n.nodeModel}`);
          if (n.clusterId) throw new Error(`节点 ${n.code} 已加入集群 ${n.clusterId}`);
          requireReleased(draft, n);
          if (n.factoryId !== draft.factory.id || n.takeoverStatus !== '已接管' || nodeHealth(draft, n) !== '健康') throw new Error(`节点 ${n.code} 未接管或健康异常`);
          nodes.push(n);
        }
        const cluster: Cluster = {
          id: code,
          code,
          name: payload.name || `${payload.nodeModel}-集群-${code}`,
          factoryId: draft.factory?.id || '',
          nodeModel: payload.nodeModel,
          nodeIds: nodes.map((n) => n.id),
          health: '健康',
          status: '运行中',
          tasks: [{ id: `${code}-T1`, name: '初始化集群', status: '成功', at: draft.clock }],
          createdAt: draft.clock,
        };
        draft.clusters.push(cluster);
        nodes.forEach((n) => {
          n.clusterId = cluster.id;
          n.org = '已入群';
          history(draft, n, '加入集群');
        });
        return cluster;
      },
      { action: '创建集群', objectType: 'cluster', objectId: payload?.code || '', after: '集群初始化成功' },
    );
  },

  /** 整机划组。 */
  createGroup(payload: { code?: string; name?: string; clusterId: string; nodeIds: string[]; purpose?: string; allowedRoles?: Group['allowedRoles']; isolation?: boolean; schedulingConditions?: string }): Group {
    return tx(
      (draft) => {
        const cluster = draft.clusters.find((c) => c.id === payload.clusterId || c.code === payload.clusterId);
        if (!cluster) throw new Error(`集群不存在：${payload.clusterId}`);
        const code = (payload.code?.trim() || `G${String(draft.groups.length + 1).padStart(2, '0')}`).toUpperCase();
        if (draft.groups.some((g) => g.code === code)) throw new Error(`资源组编码重复：${code}`);
        if (cluster.status !== '运行中') throw new Error('集群尚未初始化');
        if (new Set(payload.nodeIds).size !== payload.nodeIds.length) throw new Error('成员重复');
        const roles = payload.allowedRoles ?? ['混合', 'P', 'D'];
        validateRoles(roles);
        const nodeIds: string[] = [];
        for (const nid of payload.nodeIds) {
          const n = draft.nodes.find((x) => x.id === nid || x.code === nid);
          if (!n) throw new Error(`节点不存在：${nid}`);
          if (n.clusterId !== cluster.id) throw new Error(`节点 ${n.code} 不属于该集群`);
          if (n.groupId) throw new Error(`节点 ${n.code} 已属于资源组 ${n.groupId}`);
          requireReleased(draft, n);
          nodeIds.push(n.id);
        }
        const group: Group = {
          id: code,
          code,
          name: payload.name || `${cluster.nodeModel}-资源组-${code}`,
          factoryId: cluster.factoryId,
          clusterId: cluster.id,
          purpose: payload.purpose || '推理生产',
          nodeIds,
          allowedRoles: roles,
          isolation: payload.isolation ?? false,
          schedulingConditions: payload.schedulingConditions,
          linkedLineIds: [],
          createdAt: draft.clock,
        };
        draft.groups.push(group);
        nodeIds.forEach((nid) => {
          const n = draft.nodes.find((x) => x.id === nid);
          if (n) {
            n.groupId = group.id;
            n.org = '已分组';
            history(draft, n, '划入资源组');
          }
        });
        return group;
      },
      { action: '创建资源组', objectType: 'group', objectId: payload?.code || '', after: '整机划组成功' },
    );
  },
};

export const computeStubsNote = '算力资产、接管与资源组织 Mock';

interface Delivery {
  address?: string;
  assetId?: string;
}
interface Handoff {
  nodeId: string;
  at: string;
  factoryId?: string;
  clusterId?: string | null;
  groupId?: string | null;
  event: string;
  previousFactoryId?: string;
}
interface ComputeExtension {
  deliveries: Record<string, Delivery>;
  history: Handoff[];
  priceChanges?: Record<string, Array<{ from: string; price: number; before: number; reason?: string; changedAt: string }>>;
}
function extension(state: V4State, persist = false): ComputeExtension {
  const value = (state.ext.compute as ComputeExtension | undefined) ?? { deliveries: {}, history: [] };
  if (persist) state.ext.compute = value;
  return value;
}
function history(state: V4State, n: ComputeNode, event: string, previousFactoryId?: string) {
  extension(state, true).history.push({
    nodeId: n.id, at: state.clock, factoryId: n.factoryId, clusterId: n.clusterId, groupId: n.groupId, event, previousFactoryId,
  });
}
function requireNode(state: V4State, id: string) {
  const n = state.nodes.find((item) => item.id === id || item.code === id);
  if (!n) throw new Error('节点不存在：' + id);
  return n;
}
function impact(state: V4State, n: ComputeNode) {
  const instances = state.instances.filter((i) => i.nodeId === n.id && i.status !== '已停止');
  const occupancy = state.occupancies.filter((o) => o.nodeId === n.id &&
    Date.parse(o.startedAt) <= Date.parse(state.clock) &&
    (!o.endedAt || Date.parse(o.endedAt) > Date.parse(state.clock)));
  const lines = state.productionLines.filter((l) => l.id === n.lineId ||
    instances.some((i) => i.lineId === l.id) || occupancy.some((o) => o.lineId === l.id) ||
    (!['已停产', '已归档', '待部署'].includes(l.status) && l.nodeIds.includes(n.id)));
  const customers = state.customers.filter((c) => state.reservations.some((r) =>
    r.customerId === c.id && lines.some((l) => l.productLineId === r.productLineId)));
  return { instances, lines, customers };
}
function requireReleased(state: V4State, n: ComputeNode) {
  const { lines, instances } = impact(state, n);
  if (lines.length || instances.length || !['空闲', '维护'].includes(n.usage)) {
    throw new Error(n.code + ' 尚未排空并释放，生产线：' + (lines.map((l) => l.code).join('、') || n.usage));
  }
}
function nodeHealth(state: V4State, n: ComputeNode) {
  const agent = state.agents.find((a) => a.id === n.agentId);
  const fault = state.faults.some((f) => f.status === 'active' && (
    (f.targetType === 'line' && impact(state, n).lines.some((l) => l.id === f.targetId)) ||
    (f.targetType === 'node' && f.targetId === n.id)
  ));
  if (fault) return '故障';
  if (agent && Date.parse(state.clock) - Date.parse(agent.heartbeatAt) > 15 * 60 * 1000) return '未知';
  if (state.cards.some((c) => n.cardIds.includes(c.id) && c.health === '故障')) return '降级';
  return n.health;
}
function eligibility(state: V4State, n: ComputeNode, recipeId?: string, role?: Group['allowedRoles'][number]) {
  const recipe = state.recipes.find((r) => r.id === recipeId);
  const spec = recipe?.instanceSpec;
  const targetRole = role ?? spec?.role;
  const roleSpec = targetRole === 'P' ? spec?.pSpec : targetRole === 'D' ? spec?.dSpec : undefined;
  const roleCards = Number(roleSpec?.match(/^\d+ 台 × (\d+) 卡$/)?.[1]);
  const requiredCards = roleCards || spec?.cardsPerNode || n.cards;
  const memoryPerCard = (spec?.memoryGb ?? 0) / requiredCards;
  const actual = state.cards.filter((c) => n.cardIds.includes(c.id) && c.health === '健康' && c.memoryGb >= memoryPerCard);
  const health = nodeHealth(state, n);
  const reasons: string[] = [];
  if (!n.factoryId || !n.poolId) reasons.push('尚未入池');
  if (n.takeoverStatus !== '已接管') reasons.push('尚未接管');
  if (!n.clusterId || !n.groupId) reasons.push('尚未入群划组');
  else if (state.clusters.find((c) => c.id === n.clusterId)?.status !== '运行中') reasons.push('集群尚未初始化');
  if (health === '未知' || health === '故障') reasons.push('健康' + health + '，需要复检');
  if (n.usage !== '空闲' || impact(state, n).lines.length) reasons.push('节点' + n.usage + '，请核对占用');
  const at = Date.parse(state.clock);
  if ((n.leaseStart && at < Date.parse(n.leaseStart)) || (n.leaseEnd && at >= Date.parse(n.leaseEnd))) reasons.push('租期外');
  if (recipe && recipe.nodeModel !== n.nodeModel) reasons.push('机型不匹配');
  if (actual.length < requiredCards) reasons.push('健康卡数或显存不足');
  const group = state.groups.find((g) => g.id === n.groupId);
  if (targetRole && group && !group.allowedRoles.includes(targetRole)) reasons.push('资源组角色限制');
  return reasons;
}
function updateOrg(n: ComputeNode) {
  n.org = n.groupId ? '已分组' : n.clusterId ? '已入群' : n.poolId ? '已入池' : '未分配';
}
function changeGroup(state: V4State, n: ComputeNode, group: Group | null) {
  requireReleased(state, n);
  if (group && n.clusterId !== group.clusterId) throw new Error('仅支持同集群整机调组');
  const previous = state.groups.find((g) => g.id === n.groupId);
  if (previous) previous.nodeIds = previous.nodeIds.filter((id) => id !== n.id);
  n.groupId = group?.id ?? null;
  if (group && !group.nodeIds.includes(n.id)) group.nodeIds.push(n.id);
  updateOrg(n);
  history(state, n, group ? '划入资源组' : '移出资源组');
}
function changeCluster(state: V4State, n: ComputeNode, cluster: Cluster | null) {
  requireReleased(state, n);
  if (cluster) {
    if (n.clusterId) throw new Error('节点已加入集群 ' + n.clusterId);
    if (n.nodeModel !== cluster.nodeModel) throw new Error('异构节点不可入群：' + n.nodeModel);
    if (n.factoryId !== cluster.factoryId || n.takeoverStatus !== '已接管' || nodeHealth(state, n) !== '健康') {
      throw new Error('节点必须同厂、已接管且健康');
    }
    cluster.nodeIds.push(n.id);
  } else {
    if (n.groupId) changeGroup(state, n, null);
    const old = state.clusters.find((c) => c.id === n.clusterId);
    if (old) old.nodeIds = old.nodeIds.filter((id) => id !== n.id);
  }
  n.clusterId = cluster?.id ?? null;
  updateOrg(n);
  history(state, n, cluster ? '加入集群' : '退出集群');
}
function runCompute<T>(action: string, id: string, fn: (s: V4State) => T): T {
  return tx(fn, { action, objectType: 'compute', objectId: id, dedupeKey: action + ':' + id });
}
const takeoverSteps = ['安装', '注册', '资产发现', '驱动与运行环境检查', '健康复检'];
interface Observation { cards?: number; model?: string; interconnect?: string; environmentOk?: boolean }
function checkNode(s: V4State, n: ComputeNode, observed: Observation, recheck = false) {
  if (!n.factoryId) throw new Error('节点尚未分配工厂');
  const agentId = 'AG-' + n.code;
  let agent = s.agents.find((a) => a.nodeId === n.id);
  if (!agent) {
    agent = { id: agentId, nodeId: n.id, version: '1.4.0', status: '接管中', health: '未知', heartbeatAt: s.clock, envCheck: '待检查', tasks: [] };
    s.agents.push(agent);
  }
  n.agentId = agent.id;
  const tasks = agent.tasks ?? (agent.tasks = []);
  const last = tasks[tasks.length - 1];
  const failedStep = last?.status === '失败' ? takeoverSteps.findIndex((step) => last.name.startsWith(step)) : -1;
  const start = recheck ? 2 : Math.max(0, failedStep);
  const mismatch = (observed.cards ?? n.cards) !== n.cards || (observed.model ?? n.nodeModel) !== n.nodeModel ||
    (observed.interconnect !== undefined && observed.interconnect !== n.interconnect);
  const hasFault = s.faults.some((f) => f.status === 'active' && (
    f.targetId === n.id || n.cardIds.includes(f.targetId) || impact(s, n).lines.some((l) => l.id === f.targetId)
  ));
  const failures = ['', '', mismatch ? '交付与实测不一致（卡数、机型或互联）' : '',
    observed.environmentOk === false ? '运行环境检查未通过' : '', hasFault ? '仍有活动故障' : ''];
  let envPassed = agent.envCheck === '通过';
  for (let i = start; i < takeoverSteps.length; i++) {
    const failure = failures[i];
    tasks.push({ id: agent.id + '-T' + (tasks.length + 1), name: takeoverSteps[i] + (failure ? ' · ' + failure : ''), status: failure ? '失败' : '成功', at: s.clock });
    if (failure) {
      n.takeoverStatus = agent.status = i === 4 && recheck ? '已接管' : '失败';
      n.health = agent.health = hasFault ? '降级' : '未知';
      agent.envCheck = i < 3 ? '待检查' : i === 3 ? '失败' : envPassed ? '通过' : '待检查';
      return n;
    }
    if (i === 3) {
      envPassed = true;
      agent.envCheck = '通过';
    }
  }
  n.takeoverStatus = agent.status = '已接管';
  n.health = agent.health = '健康';
  n.status = n.usage;
  agent.heartbeatAt = s.clock;
  agent.envCheck = '通过';
  s.cards.filter((c) => n.cardIds.includes(c.id)).forEach((c) => {
    c.health = '健康';
    c.status = n.usage === '已占用' ? '生产中' : n.usage === '维护' ? '维护' : '空闲';
  });
  return n;
}

function extraActions() {
  return {
    recheckNode: (id: string, observed: Observation = {}) => runCompute('复检节点', id, (s) => {
      const n = requireNode(s, id);
      if (!n.agentId) throw new Error('请先发起接管');
      return checkNode(s, n, observed, n.takeoverStatus === '已接管');
    }),
    markHeartbeatUnknown: (id: string) => runCompute('核对失联节点', id, (s) => {
      const n = requireNode(s, id);
      const agent = s.agents.find((a) => a.id === n.agentId);
      if (!agent || nodeHealth(s, n) !== '未知') throw new Error('节点未失联');
      n.health = agent.health = '未知';
    }),
    changeFactoryCenter: (id: string) => runCompute('更换工厂中心', id, (s) => {
      if (!s.factory || !s.centers.some((c) => c.id === id)) throw new Error('工厂或中心不存在');
      if (s.productionLines.length || s.nodes.some((n) => n.factoryId === s.factory?.id)) {
        throw new Error('已投产或仍有入池节点，禁止直接更换中心');
      }
      s.factory.centerId = s.settings.centerId = id;
      s.settings.updatedAt = s.clock;
    }),
    removeNodeFromFactory: (id: string) => runCompute('移出工厂', id, (s) => {
      const n = requireNode(s, id);
      if (!n.factoryId) throw new Error('节点尚未分配工厂');
      if (n.clusterId) changeCluster(s, n, null);
      requireReleased(s, n);
      const pool = s.pools.find((p) => p.id === n.poolId);
      if (pool) pool.nodeIds = pool.nodeIds.filter((item) => item !== n.id);
      const previousFactory = n.factoryId;
      delete n.factoryId;
      delete n.poolId;
      n.takeoverStatus = '已注销';
      const agent = s.agents.find((a) => a.id === n.agentId);
      if (agent) agent.status = '已注销';
      n.health = '未知';
      n.status = '待分配';
      updateOrg(n);
      history(s, n, '移出 ' + previousFactory + '，租赁继续', previousFactory);
    }),
    /** 租价变更：历史时段不改写；生效时刻不得早于当前模拟时钟。 */
    changeNodePrice: (id: string, price: number, effectiveFrom: string, reason: string) => runCompute('修改租价', id, (s) => {
      const n = requireNode(s, id);
      if (!Number.isFinite(price) || price <= 0) throw new Error('租价必须为正数（零租金需另行提供依据）');
      if (!reason?.trim()) throw new Error('修改租价必须填写变更原因');
      const from = Date.parse(effectiveFrom);
      if (!Number.isFinite(from)) throw new Error('生效时间格式错误');
      if (from < Date.parse(s.clock)) throw new Error('租价变更不能回溯，历史时段保持原价');
      if (n.leaseStart && from < Date.parse(n.leaseStart)) throw new Error('生效时间早于租期开始');
      if (n.leaseEnd && from >= Date.parse(n.leaseEnd)) throw new Error('生效时间晚于租期结束');
      const ext = extension(s, true);
      const list = ext.priceChanges?.[n.id] || [];
      const before = hourlyPriceAt(s, n, toBeijingIso(from));
      if (before === price) throw new Error('新租价与生效时刻原价相同');
      ext.priceChanges = { ...(ext.priceChanges || {}), [n.id]: [...list, { from: toBeijingIso(from), price, before: list[0]?.before ?? n.hourlyPrice, reason, changedAt: s.clock }] };
      if (from <= Date.parse(s.clock)) n.hourlyPrice = price;
      history(s, n, `租价 ¥${before} → ¥${price}/时（${toBeijingIso(from).slice(5, 16).replace('T', ' ')} 起）`);
    }),
    setMaintenance: (id: string, enabled: boolean) => runCompute(enabled ? '开始维护' : '结束维护', id, (s) => {
      const n = requireNode(s, id);
      if (!n.poolId || n.takeoverStatus !== '已接管') throw new Error('节点尚未入池接管');
      requireReleased(s, n);
      if (enabled && n.usage === '维护') throw new Error('节点已在维护');
      if (!enabled && n.usage !== '维护') throw new Error('节点未在维护');
      n.usage = n.status = enabled ? '维护' : '空闲';
      if (enabled) n.maintenanceFrom = s.clock;
      else n.maintenanceTo = s.clock;
      history(s, n, n.status);
      if (!enabled) checkNode(s, n, {}, true);
    }),
    addClusterMember: (clusterId: string, id: string) => runCompute('增加集群成员', clusterId, (s) => {
      const cluster = s.clusters.find((c) => c.id === clusterId);
      if (!cluster) throw new Error('集群不存在');
      changeCluster(s, requireNode(s, id), cluster);
    }),
    removeClusterMember: (clusterId: string, id: string) => runCompute('移除集群成员', clusterId, (s) => {
      const n = requireNode(s, id);
      if (n.clusterId !== clusterId) throw new Error('节点不属于此集群');
      changeCluster(s, n, null);
    }),
    initializeCluster: (id: string) => runCompute('初始化集群', id, (s) => {
      const c = s.clusters.find((item) => item.id === id);
      if (!c) throw new Error('集群不存在');
      const ready = c.nodeIds.length > 0 && c.nodeIds.every((nid) => {
        const n = requireNode(s, nid);
        return n.takeoverStatus === '已接管' && nodeHealth(s, n) === '健康';
      });
      const tasks = c.tasks ?? (c.tasks = []);
      tasks.push({ id: id + '-T' + (tasks.length + 1), name: ready ? '初始化及设备发现' : '初始化失败：无成员或成员未通过健康复检', status: ready ? '成功' : '失败', at: s.clock });
      c.status = ready ? '运行中' : '初始化失败';
      c.health = ready ? '健康' : '未知';
    }),
    removeCluster: (id: string) => runCompute('移除集群', id, (s) => {
      const c = s.clusters.find((item) => item.id === id);
      if (!c) throw new Error('集群不存在');
      if (s.productionLines.some((l) => l.clusterId === id) || s.groups.some((g) => g.clusterId === id)) {
        throw new Error('集群仍有关联产线或资源组');
      }
      [...c.nodeIds].forEach((nid) => changeCluster(s, requireNode(s, nid), null));
      s.clusters = s.clusters.filter((item) => item.id !== id);
    }),
    moveNodeToGroup: (id: string, groupId: string | null) => runCompute('整机调组', id, (s) => {
      const group = s.groups.find((g) => g.id === groupId);
      if (groupId && !group) throw new Error('资源组不存在');
      changeGroup(s, requireNode(s, id), group ?? null);
    }),
    updateGroupPolicy: (id: string, policy: Pick<Group, 'allowedRoles' | 'isolation' | 'schedulingConditions' | 'purpose'>) =>
      runCompute('修改资源策略', id, (s) => {
        const g = s.groups.find((item) => item.id === id);
        if (!g) throw new Error('资源组不存在');
        validateRoles(policy.allowedRoles);
        if (s.instances.some((i) => g.nodeIds.includes(i.nodeId) && i.status !== '已停止' && !policy.allowedRoles.includes(i.role))) {
          throw new Error('策略与在运实例角色冲突，请先排空');
        }
        Object.assign(g, policy);
      }),
    simulateCardFault: (id: string) => runCompute('模拟单卡故障', id, (s) => {
      const card = s.cards.find((c) => c.id === id);
      if (!card) throw new Error('卡资产不存在');
      const n = requireNode(s, card.nodeId);
      if (!n.cardIds.includes(id) || card.health === '故障') throw new Error('卡已退役或已故障');
      card.health = card.status = '故障';
      card.faultSince = s.clock;
      n.health = '降级';
      s.faults.push({ id: 'FLT-CARD-' + (s.faults.length + 1), targetType: 'card', targetId: id, status: 'active', startedAt: s.clock, reason: '模拟单卡故障' });
    }),
    replaceCard: (id: string, assetId: string) => runCompute('更换故障卡', id, (s) => {
      const old = s.cards.find((c) => c.id === id);
      if (!old || old.health !== '故障') throw new Error('故障卡不存在');
      const n = requireNode(s, old.nodeId);
      requireReleased(s, n);
      const asset = assetId.trim();
      if (!n.cardIds.includes(id) || !asset || s.cards.some((c) => c.assetId === asset)) throw new Error('旧卡已退役或新资产编号重复');
      const newId = id + '-R';
      s.cards.push({ id: newId, assetId: asset, nodeId: n.id, slot: old.slot, model: old.model, memoryGb: old.memoryGb, replacedFrom: id, health: '未知', status: '待核对' });
      old.note = '已退役，替换卡 ' + newId;
      n.cardIds = n.cardIds.map((item) => item === id ? newId : item);
      n.health = '未知';
      s.faults.filter((f) => f.targetType === 'card' && f.targetId === id && f.status === 'active').forEach((f) => {
        f.status = 'recovered';
        f.recoveredAt = s.clock;
      });
      history(s, n, '更换故障卡 ' + id + ' → ' + newId + '，待复检');
    }),
  };
}
function validateRoles(roles: Group['allowedRoles']) {
  if (!roles.length || roles.some((r) => !['混合', 'P', 'D'].includes(r))) throw new Error('至少选择一个有效实例角色');
}
function extraSelectors() {
  return {
    nodeHealth, eligibility, nodeImpact: impact,
    nodeDelivery: (s: V4State, id: string) => extension(s).deliveries[id],
    nodeHistory: (s: V4State, id: string) => extension(s).history.filter((item) => item.nodeId === id),
    nodeLeaseSegments: leaseSegments,
    nodeFaults: (s: V4State, n: ComputeNode) => s.faults.filter((f) =>
      f.targetId === n.id || s.cards.some((c) => c.nodeId === n.id && c.id === f.targetId) ||
      (f.targetType === 'line' && s.productionLines.some((l) => l.id === f.targetId && l.nodeIds.includes(n.id)))),
    filteredNodes: (s: V4State, filters: { model?: string; status?: string; health?: string; takeover?: string }) =>
      s.nodes.filter((n) => n.poolId && (!filters.model || n.nodeModel === filters.model) &&
        (!filters.status || n.usage === (filters.status === 'idle' ? '空闲' : filters.status)) &&
        (!filters.health || nodeHealth(s, n) === filters.health) &&
        (!filters.takeover || n.takeoverStatus === filters.takeover)),
    filteredGroups: (s: V4State, cluster: string, purpose: string) =>
      s.groups.filter((g) => (!cluster || g.clusterId === cluster) && (!purpose || g.purpose === purpose)),
  };
}

/** 按租期和交接时点拆分截至查询时刻的租金。种子初始归属从首次记录或当前归属推断。 */
function leaseSegments(s: V4State, n: ComputeNode, until = s.clock) {
  if (!n.leaseStart || !n.leaseEnd) return [];
  const start = Date.parse(n.leaseStart);
  const end = Math.min(Date.parse(n.leaseEnd), Date.parse(until));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const events = extension(s).history.filter((h) => h.nodeId === n.id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const handoffs = events.filter((h) => h.event === '分配工厂' || h.event.startsWith('移出 '));
  const startFactory = events[0]?.event === '登记交付' || handoffs[0]?.event === '分配工厂' ? undefined :
    events.find((h) => h.factoryId || h.previousFactoryId)?.factoryId ?? handoffs[0]?.previousFactoryId ?? n.factoryId;
  let factory = startFactory;
  let from = start;
  const rows: { from: string; to: string; hours: number; amount: number; price: number; factoryId?: string }[] = [];
  const priceCuts = nodePriceChanges(s, n.id).map((c) => Date.parse(c.from)).filter((t) => t > start && t < end);
  function add(to: number) {
    if (to <= from) return;
    const cuts = priceCuts.filter((t) => t > from && t < to).sort((a, b) => a - b);
    for (const stop of [...cuts, to]) {
      const hours = (stop - from) / 3_600_000;
      const price = hourlyPriceAt(s, n, toBeijingIso(from));
      rows.push({ from: toBeijingIso(from), to: toBeijingIso(stop), hours, amount: price * hours, price, factoryId: factory });
      from = stop;
    }
  }
  for (const h of handoffs) {
    const at = Date.parse(h.at);
    if (at >= end) break;
    add(at);
    factory = h.factoryId;
  }
  add(end);
  return rows;
}
