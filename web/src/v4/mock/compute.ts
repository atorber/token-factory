/**
 * 算力域 Mock（基线 stub，由「算力与模型」Track 替换扩展）。
 * 当前最小实现：中心/工厂/节点登记、分配入池、模拟接管，支撑 fresh 步骤 1–2 与列表读取。
 */
import type { Agent, Center, Cluster, ComputeNode, Factory, Group, Pool, V4State } from './types';
import { currentActor, ZERO_VEC } from './core';
import { getRole, tx } from './store';

export const computeSelectors = {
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
    effectiveCapacity: ZERO_VEC,
  }),
};

export const computeActions = {
  /** 登记算力中心。 */
  registerCenter(payload: { code?: string; name: string; region?: string; note?: string }): Center {
    return tx(
      (draft) => {
        const name = (payload?.name || '').trim();
        if (!name) throw new Error('中心名称必填');
        const code = (payload.code || `DC${String(draft.centers.length + 1).padStart(2, '0')}`).toUpperCase();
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
        const center = draft.centers.find((c) => c.id === payload.centerId || c.code === payload.centerId) || draft.centers[0];
        if (!center) throw new Error('请先登记算力中心');
        const code = (payload.code || `F${String(draft.centers.length).padStart(2, '0')}`).toUpperCase();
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
  registerNode(payload: { code?: string; name?: string; nodeModel: string; vendor?: string; cards?: number; hourlyPrice?: number; centerId?: string; leaseStart?: string; leaseEnd?: string }): ComputeNode {
    return tx(
      (draft) => {
        const nodeModel = payload?.nodeModel;
        if (!nodeModel) throw new Error('机型必填');
        const cat = draft.catalog.machineModels.find((m) => m.model === nodeModel);
        const cardsCount = payload.cards ?? cat?.cardsPerNode ?? 8;
        const seq = draft.nodes.length + 1;
        const code = (payload.code || `N${String(seq).padStart(2, '0')}`).toUpperCase();
        if (draft.nodes.some((n) => n.code === code)) throw new Error(`节点编码重复：${code}`);
        const nodeId = code;
        const cardIds = Array.from({ length: cardsCount }, (_, i) => `CARD-${code}-${i + 1}`);
        const node: ComputeNode = {
          id: nodeId,
          code,
          name: payload.name || code,
          centerId: payload.centerId || draft.centers[0]?.id,
          nodeModel,
          vendor: payload.vendor || cat?.vendor || 'NVIDIA',
          cards: cardsCount,
          cardIds,
          memoryGb: cardsCount * (cat?.memoryGbPerCard || 64),
          hourlyPrice: payload.hourlyPrice ?? cat?.suggestedHourlyPrice ?? 50,
          leaseStart: payload.leaseStart || draft.clock,
          leaseEnd: payload.leaseEnd || '2027-06-30T00:00:00+08:00',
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
        if (node.poolId) return node;
        const pool = draft.pools.find((p) => p.factoryId === draft.factory?.id);
        if (!pool) throw new Error('工厂总池不存在');
        node.factoryId = draft.factory.id;
        node.poolId = pool.id;
        node.org = '已入池';
        node.status = '待接管';
        if (!pool.nodeIds.includes(node.id)) pool.nodeIds.push(node.id);
        return node;
      },
      { action: '节点分配工厂', objectType: 'node', objectId: nodeId, objectName: nodeId, after: '节点已入池待接管' },
    );
  },

  /** 模拟接管：安装 → 注册 → 资产发现 → 环境检查 → 健康复检。 */
  takeOverNode(nodeId: string): ComputeNode {
    return tx(
      (draft) => {
        const node = draft.nodes.find((n) => n.id === nodeId || n.code === nodeId);
        if (!node) throw new Error(`节点不存在：${nodeId}`);
        if (!node.factoryId) throw new Error('节点尚未分配工厂');
        if (node.takeoverStatus === '已接管') return node;
        node.takeoverStatus = '已接管';
        node.health = '健康';
        node.status = '空闲';
        node.usage = '空闲';
        const agentId = `AG-${node.code}`;
        node.agentId = agentId;
        const agent: Agent = {
          id: agentId,
          nodeId: node.id,
          version: '1.4.0',
          status: '已接管',
          health: '健康',
          heartbeatAt: draft.clock,
          envCheck: '通过',
          tasks: [
            { id: `${agentId}-T1`, name: '模拟接管', status: '成功', at: draft.clock },
            { id: `${agentId}-T2`, name: '资产发现与健康复检', status: '成功', at: draft.clock },
          ],
        };
        draft.agents.push(agent);
        draft.cards.forEach((c) => {
          if (c.nodeId === node.id) {
            c.health = '健康';
            c.status = '空闲';
          }
        });
        return node;
      },
      { action: '模拟接管', objectType: 'node', objectId: nodeId, objectName: nodeId, after: '接管成功并健康复检通过' },
    );
  },

  /** 创建同构集群。 */
  createCluster(payload: { code?: string; name?: string; nodeModel: string; nodeIds: string[] }): Cluster {
    return tx(
      (draft) => {
        const code = (payload.code || `K${String(draft.clusters.length + 1).padStart(2, '0')}`).toUpperCase();
        if (draft.clusters.some((c) => c.code === code)) throw new Error(`集群编码重复：${code}`);
        const nodes: ComputeNode[] = [];
        for (const nid of payload.nodeIds) {
          const n = draft.nodes.find((x) => x.id === nid || x.code === nid);
          if (!n) throw new Error(`节点不存在：${nid}`);
          if (n.nodeModel !== payload.nodeModel) throw new Error(`异构节点不可入群：${n.code} 为 ${n.nodeModel}`);
          if (n.clusterId) throw new Error(`节点 ${n.code} 已加入集群 ${n.clusterId}`);
          if (n.takeoverStatus !== '已接管' || n.health !== '健康') throw new Error(`节点 ${n.code} 未接管或健康异常`);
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
        });
        return cluster;
      },
      { action: '创建集群', objectType: 'cluster', objectId: payload?.code || '', after: '集群初始化成功' },
    );
  },

  /** 整机划组。 */
  createGroup(payload: { code?: string; name?: string; clusterId: string; nodeIds: string[]; purpose?: string }): Group {
    return tx(
      (draft) => {
        const cluster = draft.clusters.find((c) => c.id === payload.clusterId || c.code === payload.clusterId);
        if (!cluster) throw new Error(`集群不存在：${payload.clusterId}`);
        const code = (payload.code || `G${String(draft.groups.length + 1).padStart(2, '0')}`).toUpperCase();
        if (draft.groups.some((g) => g.code === code)) throw new Error(`资源组编码重复：${code}`);
        const nodeIds: string[] = [];
        for (const nid of payload.nodeIds) {
          const n = draft.nodes.find((x) => x.id === nid || x.code === nid);
          if (!n) throw new Error(`节点不存在：${nid}`);
          if (n.clusterId !== cluster.id) throw new Error(`节点 ${n.code} 不属于该集群`);
          if (n.groupId) throw new Error(`节点 ${n.code} 已属于资源组 ${n.groupId}`);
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
          allowedRoles: ['混合', 'P', 'D'],
          isolation: false,
          linkedLineIds: [],
          createdAt: draft.clock,
        };
        draft.groups.push(group);
        nodeIds.forEach((nid) => {
          const n = draft.nodes.find((x) => x.id === nid);
          if (n) {
            n.groupId = group.id;
            n.org = '已分组';
          }
        });
        return group;
      },
      { action: '创建资源组', objectType: 'group', objectId: payload?.code || '', after: '整机划组成功' },
    );
  },
};

export const computeStubsNote = 'compute.ts 为基线最小实现，后续由算力与模型 Track 扩展。';