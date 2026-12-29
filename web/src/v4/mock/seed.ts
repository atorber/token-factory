/**
 * V4.0 两套独立场景 Seed（契约冻结版）。
 * - ops：日常运营（06 §3 基线数值 + 各页面展示样本）
 * - fresh：从零建厂（空厂，仅身份/机型目录/表单样例/投建指引）
 * 数值口径见 docs/v4.0/04-capacity.md、05-metrics.md、06-acceptance.md。
 */
import type {
  Alert,
  AlertRule,
  AuditLog,
  Card,
  Catalog,
  ComputeNode,
  DailyHistoryStat,
  Demand,
  Factory,
  FaultRecord,
  Model,
  ModelVersion,
  MonitorSample,
  ProductionLine,
  QaBaseline,
  QaRecord,
  RecipeVersion,
  RequestRecord,
  Scenario,
  Settings,
  UsageRecord,
  User,
  V4State,
  WeightVersion,
  ImageVersion,
} from './types';
import { STATE_VERSION } from './types';
import { beijingParts, dateStrToDayStartMs, atBeijingTime, DAY_MS } from './time';

export const OPS_CLOCK = '2026-12-29T08:00:00+08:00';
export const OPS_DATE = '2026-12-29';
export const FRESH_CLOCK = '2026-12-29T08:00:00+08:00';

const LEASE_START = '2026-12-01T00:00:00+08:00';
const LEASE_END = '2027-06-30T00:00:00+08:00';

export const ROLE_LABELS: Record<'admin' | 'operator' | 'viewer', string> = {
  admin: '管理员',
  operator: '操作员',
  viewer: '查看者',
};

export function buildCatalog(): Catalog {
  return {
    machineModels: [
      {
        model: 'H800',
        vendor: 'NVIDIA',
        cardsPerNode: 8,
        memoryGbPerCard: 80,
        suggestedHourlyPrice: 80,
        supportedImages: ['IMG-H800-VLLM'],
        notes: '8×H800 80GB，NVLink，vLLM 0.7.2 / CUDA 12.4',
      },
      {
        model: '昇腾910B',
        vendor: 'Ascend',
        cardsPerNode: 8,
        memoryGbPerCard: 64,
        suggestedHourlyPrice: 50,
        supportedImages: ['IMG-ASC-MINDIE'],
        notes: '8×昇腾 910B 64GB，MindIE 2.0.RC1 / CANN 8.0',
      },
    ],
    formSamples: {
      model: { name: '示例文本模型', category: '文本生成', vendor: '示例厂商', paramScale: '7B', architecture: 'Transformer' },
      modelVersion: { version: 'v1.0.0', maxContext: 32768, maxOutput: 8192, capabilities: '对话, 长上下文' },
      weight: { precision: 'BF16', format: 'safetensors', quantization: '无' },
      image: {
        repo: 'registry.factory.local/inference/example',
        tag: '0.7.2-cuda12.4',
        framework: 'vLLM',
        frameworkVersion: '0.7.2',
        runtime: 'CUDA 12.4',
      },
      recipe: { name: '示例混合配方', topology: '混合', nodesPerInstance: 1, cardsPerNode: 8, maxContext: 32768, maxConcurrency: 64 },
      line: { name: '示例生产线', targetInstances: 1, selection: '自动选机' },
      customer: { name: '示例客户', type: '外部客户', source: '人工登记' },
      demand: { rpm: 600, inputPerReq: 5000, outputPerReq: 1000, startTime: '09:00', endTime: '18:00' },
    },
    freshSteps: [
      { step: 1, title: '登记算力中心与工厂', pageId: 'compute-centers', path: '/compute/centers', desc: '登记杭州中心 DC01 与一厂 F01，登记两台 H800 并分配给工厂（唯一总池 2 台 16 卡）。' },
      { step: 2, title: '接管、建集群、划资源组', pageId: 'compute-pool', path: '/compute/pool', desc: '在 P03 模拟接管，P04 建 K01，P05 划组 G01，2 台空闲可部署。' },
      { step: 3, title: '登记模型、权重与镜像', pageId: 'models-repository', path: '/models/repository', desc: 'P06 新增文本生成模型、版本与 BF16 权重；P07 登记 H800 镜像（vLLM 0.7.2 / CUDA 12.4）。' },
      { step: 4, title: '创建混合配方并冻结送评', pageId: 'models-recipes', path: '/models/recipes', desc: 'P08 选机型和镜像建混合配方 R01（单实例 1 台 8 卡），无标准基线时无法投产。' },
      { step: 5, title: '录入 QA 并发布标准基线', pageId: 'models-qa', path: '/models/qa', desc: 'P09 录入效果、稳定性及联合性能结果，发布标准基线（50,000 / 10,000，命中率 60%）与配方。' },
      { step: 6, title: '建生产线并验收', pageId: 'production-lines', path: '/production/lines', desc: 'P11 建 L01，目标 1，自动选机、部署、预热、验收（已占用 1 台，1 台空闲）。' },
      { step: 7, title: '建产品线并发布轮询策略', pageId: 'production-products', path: '/production/products', desc: 'P10 建 PL01 关联 L01，P16 发布轮询策略并启用产品线（有效产能 50,000 / 10,000）。' },
      { step: 8, title: '建客户并发起首次模拟调用', pageId: 'scheduling-gateway', path: '/scheduling/gateway', desc: 'P12 建客户 C01，P15 选客户和产品线发起模拟请求，返回追踪号。' },
      { step: 9, title: '核对请求与客户分析', pageId: 'analytics-production', path: '/analytics/production', desc: 'P24、P28 核对输入 1,000、命中 600、输出 200：处理量 1,200，未命中输入 400（重看不增加处理量）。' },
    ],
    modelCategories: ['文本生成', '图像生成', '视频生成', '语音合成', '语音识别', '向量嵌入', '重排序', '其他'],
    roleLabels: ROLE_LABELS,
  };
}

export function buildBuiltinAlertRules(atIso = OPS_CLOCK): AlertRule[] {
  const mk = (id: string, name: string, scope: string, objectType: string, metric: string, condition: string, level: AlertRule['level'], extra: Partial<AlertRule> = {}): AlertRule => ({
    id,
    name,
    scope,
    objectType,
    metric,
    condition,
    level,
    enabled: true,
    builtin: true,
    createdAt: atIso,
    updatedAt: atIso,
    ...extra,
  });
  return [
    mk('R-OUT-UTIL', '输出产能利用率过高', '产品线', 'productLine', '输出产能利用率', '连续 5 分钟 > 90%', '警告', {
      unit: '%',
      window: '5 分钟',
      durationSec: 300,
      recoverCondition: '连续 3 分钟 < 80%',
    }),
    mk('R-NODE-OFFLINE', '节点失联', '节点', 'node', '心跳', '心跳过期 > 2 分钟', '紧急', {
      unit: '秒',
      window: '2 分钟',
      durationSec: 120,
      recoverCondition: '心跳恢复且健康复检通过',
    }),
    mk('R-CARD-FAULT', '单卡故障', '加速卡', 'card', '健康状态', '健康状态为故障', '严重', {
      durationSec: 0,
      recoverCondition: '换卡或复检通过',
    }),
    mk('R-TEMP', '单卡温度过高', '加速卡', 'card', '温度', '连续 5 分钟 > 85℃', '警告', {
      unit: '℃',
      window: '5 分钟',
      durationSec: 300,
      recoverCondition: '连续 3 分钟 < 75℃',
    }),
    mk('R-MEM', '显存利用率过高', '加速卡', 'card', '显存利用率', '连续 5 分钟 > 95%', '警告', {
      unit: '%',
      window: '5 分钟',
      durationSec: 300,
      recoverCondition: '连续 3 分钟 < 85%',
    }),
    mk('R-SCHED-FAIL', '集群调度失败', '集群', 'node', '调度结果', '调度失败', '严重', {
      durationSec: 0,
      recoverCondition: '重新调度成功',
    }),
    mk('R-INST-ABN', '实例异常', '生产线', 'productionLine', '实例状态', '实例异常', '严重', {
      durationSec: 0,
      recoverCondition: '实例恢复运行并复验通过',
    }),
    mk('R-GUARANTEE-GAP', '保障缺口', '产品线', 'productLine', '保障缺口', '> 0', '紧急', {
      window: '即时',
      durationSec: 0,
      recoverCondition: '有效产能恢复且保障缺口归零',
    }),
    mk('R-CACHE-DEV', '缓存命中偏差', '产品线', 'productLine', '缓存命中率', '偏离基线 > 10 个百分点', '提示', {
      unit: '%',
      window: '15 分钟',
      durationSec: 900,
      recoverCondition: '回到基线 ±10 个百分点内',
    }),
    mk('R-IDLE', '长期闲置', '节点', 'node', '连续空闲时长', '> 24 小时', '提示', {
      unit: '小时',
      window: '1 小时',
      durationSec: 3600,
      recoverCondition: '节点被占用或释放',
    }),
    mk('R-LATENCY', '时延偏高', '产品线', 'productLine', 'TPOT P95', '连续 5 分钟 > 80ms', '警告', {
      unit: 'ms',
      window: '5 分钟',
      durationSec: 300,
      recoverCondition: '连续 3 分钟 ≤ 60ms',
    }),
    mk('R-SUCCESS', '成功率偏低', '产品线', 'productLine', '请求成功率', '连续 5 分钟 < 99%', '警告', {
      unit: '%',
      window: '5 分钟',
      durationSec: 300,
      recoverCondition: '连续 3 分钟 ≥ 99.5%',
    }),
    mk('R-GW-NO-TARGET', '网关无可用目标', '网关', 'gateway', '可选目标数', '可接流健康目标为 0', '紧急', {
      window: '即时',
      durationSec: 0,
      recoverCondition: '至少一个健康目标恢复',
    }),
  ];
}

function buildHistoryDaily(): DailyHistoryStat[] {
  const out: DailyHistoryStat[] = [];
  const yesterdayStart = dateStrToDayStartMs(OPS_DATE) - DAY_MS;
  let seed = 20261229;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 29; i >= 0; i -= 1) {
    const ms = yesterdayStart - i * DAY_MS;
    const date = beijingParts(ms).dateStr;
    const isYesterday = i === 0;
    const processed = isYesterday ? 100_000_000 : Math.round((90 + rand() * 16) * 1_000_000);
    const input = Math.round(processed * 0.6);
    const output = processed - input;
    const hit = Math.round(input * 0.6);
    const requests = isYesterday ? 6_200 : Math.round(processed / 16_000);
    const failed = isYesterday ? 34 : Math.max(0, Math.round(requests * (0.003 + rand() * 0.004)));
    const success = requests - failed;
    out.push({
      date,
      requests,
      success,
      failed,
      input,
      hit,
      output,
      processed,
      productionCost: 6240,
      totalCost: 7440,
      cardHours: 960,
      prodCardHours: 768,
      idleCardHours: 192,
    });
  }
  return out;
}

function buildCards(nodeCode: string, nodeId: string, model: string, memoryGb: number, occupied: boolean): Card[] {
  const out: Card[] = [];
  for (let i = 1; i <= 8; i += 1) {
    out.push({
      id: `CARD-${nodeCode}-${i}`,
      assetId: `GPU-${nodeCode}-${String(i).padStart(2, '0')}`,
      nodeId,
      slot: i,
      model,
      memoryGb,
      health: '健康',
      status: occupied ? '生产中' : '空闲',
    });
  }
  return out;
}

function mkNode(partial: Partial<ComputeNode> & Pick<ComputeNode, 'id' | 'code' | 'nodeModel' | 'vendor' | 'hourlyPrice'>): ComputeNode {
  const cards = 8;
  const cardIds = Array.from({ length: cards }, (_, idx) => `CARD-${partial.code}-${idx + 1}`);
  return {
    name: partial.code,
    centerId: 'DC01',
    factoryId: 'F01',
    poolId: 'POOL-F01',
    cards,
    cardIds,
    cpu: partial.vendor === 'NVIDIA' ? '2× Intel Xeon Platinum 8480+' : '2× 鲲鹏 920',
    memoryGb: partial.vendor === 'NVIDIA' ? 1024 : 768,
    diskGb: 3840,
    network: '400Gb RoCE',
    interconnect: partial.vendor === 'NVIDIA' ? 'NVLink 400GB/s' : 'HCCS 392GB/s',
    driver: partial.vendor === 'NVIDIA' ? '550.54.15' : 'CANN 8.0',
    leaseStart: LEASE_START,
    leaseEnd: LEASE_END,
    takeoverStatus: '已接管',
    health: '健康',
    org: '已分组',
    usage: '已占用',
    status: '已占用',
    clusterId: null,
    groupId: null,
    lineId: null,
    agentId: `AG-${partial.code}`,
    createdAt: LEASE_START,
    ...partial,
  } as ComputeNode;
}

function mkRequest(
  seq: number,
  createdAt: string,
  lineId: 'L01' | 'L02',
  input: number,
  hit: number,
  output: number,
  status: RequestRecord['status'] = '成功',
  extra: Partial<RequestRecord> = {},
): RequestRecord {
  const requestId = `REQ-20261228-${String(seq).padStart(3, '0')}`;
  const ttft = lineId === 'L01' ? 280 + (seq % 5) * 12 : 340 + (seq % 5) * 14;
  const tpot = lineId === 'L01' ? 40 + (seq % 4) * 2 : 46 + (seq % 4) * 2;
  return {
    id: `RQ-${String(seq).padStart(3, '0')}`,
    requestId,
    traceId: `TR-20261228-${String(seq).padStart(4, '0')}`,
    customerId: 'C01',
    productLineId: 'PL01',
    policyVersion: 1,
    policyResult: lineId,
    strategy: 'round_robin',
    status,
    createdAt,
    attempts: [
      {
        id: `ATT-${String(seq).padStart(3, '0')}-1`,
        requestId,
        lineId,
        instanceId: lineId === 'L01' ? (seq % 2 === 0 ? 'I-L01-1' : 'I-L01-2') : (seq % 2 === 0 ? 'I-L02-1' : 'I-L02-2'),
        deploymentVersion: 'v1',
        status: status === '成功' ? '成功' : status,
        input,
        hit,
        output,
        missInput: input - hit,
        ttftMs: ttft,
        tpotMs: tpot,
        latencyMs: ttft + output * tpot,
        error: status === '成功' ? undefined : '上游实例超时，重试后成功',
      },
    ],
    input,
    hit,
    missInput: input - hit,
    output,
    processed: input + output,
    ttftMs: ttft,
    tpotMs: tpot,
    latencyMs: ttft + output * tpot,
    ...extra,
  };
}

export function buildOpsSeed(): V4State {
  const clock = OPS_CLOCK;

  const center = {
    id: 'DC01',
    code: 'DC01',
    name: '杭州算力中心',
    region: '杭州',
    status: '运行中',
    createdAt: '2026-11-15T10:00:00+08:00',
    note: '首期启用的单中心',
  };

  const factory: Factory = {
    id: 'F01',
    code: 'F01',
    name: '杭州一厂',
    centerId: 'DC01',
    owner: '张厂长',
    timezone: 'Asia/Shanghai',
    status: '运行中',
    createdAt: '2026-11-20T09:00:00+08:00',
    note: '首期默认启用的单工厂',
  };

  const nodes: ComputeNode[] = [
    mkNode({
      id: 'NV01',
      code: 'NV01',
      nodeModel: 'H800',
      vendor: 'NVIDIA',
      hourlyPrice: 80,
      clusterId: 'K01',
      groupId: 'G01',
      org: '已分组',
      lineId: 'L01',
      usage: '已占用',
      status: '已占用',
    }),
    mkNode({
      id: 'NV02',
      code: 'NV02',
      nodeModel: 'H800',
      vendor: 'NVIDIA',
      hourlyPrice: 80,
      clusterId: 'K01',
      groupId: 'G01',
      org: '已分组',
      lineId: 'L01',
      usage: '已占用',
      status: '已占用',
    }),
    mkNode({
      id: 'AS01',
      code: 'AS01',
      nodeModel: '昇腾910B',
      vendor: 'Ascend',
      hourlyPrice: 50,
      clusterId: 'K02',
      groupId: 'G02',
      org: '已分组',
      lineId: 'L02',
      usage: '已占用',
      status: '已占用',
    }),
    mkNode({
      id: 'AS02',
      code: 'AS02',
      nodeModel: '昇腾910B',
      vendor: 'Ascend',
      hourlyPrice: 50,
      clusterId: 'K02',
      groupId: 'G02',
      org: '已分组',
      lineId: 'L02',
      usage: '已占用',
      status: '已占用',
    }),
    mkNode({
      id: 'AS03',
      code: 'AS03',
      nodeModel: '昇腾910B',
      vendor: 'Ascend',
      hourlyPrice: 50,
      clusterId: 'K02',
      groupId: 'G02',
      org: '已分组',
      lineId: null,
      usage: '空闲',
      status: '空闲',
    }),
  ];

  const cards: Card[] = [
    ...buildCards('NV01', 'NV01', 'H800', 80, true),
    ...buildCards('NV02', 'NV02', 'H800', 80, true),
    ...buildCards('AS01', 'AS01', '昇腾910B', 64, true),
    ...buildCards('AS02', 'AS02', '昇腾910B', 64, true),
    ...buildCards('AS03', 'AS03', '昇腾910B', 64, false),
  ];

  const agents = nodes.map((n) => ({
    id: `AG-${n.code}`,
    nodeId: n.id,
    version: '1.4.0',
    status: '已接管' as const,
    health: '健康' as const,
    heartbeatAt: clock,
    envCheck: '通过' as const,
    tasks: [{ id: `AG-${n.code}-T1`, name: '环境检查', status: '成功', at: '2026-12-01T00:10:00+08:00' }],
  }));

  const clusters = [
    {
      id: 'K01',
      code: 'K01',
      name: 'H800-集群-01',
      factoryId: 'F01',
      nodeModel: 'H800',
      nodeIds: ['NV01', 'NV02'],
      health: '健康' as const,
      status: '运行中',
      tasks: [{ id: 'K01-T1', name: '初始化集群', status: '成功', at: '2026-12-01T01:00:00+08:00' }],
      createdAt: '2026-12-01T01:00:00+08:00',
    },
    {
      id: 'K02',
      code: 'K02',
      name: '昇腾-集群-01',
      factoryId: 'F01',
      nodeModel: '昇腾910B',
      nodeIds: ['AS01', 'AS02', 'AS03'],
      health: '健康' as const,
      status: '运行中',
      tasks: [{ id: 'K02-T1', name: '初始化集群', status: '成功', at: '2026-12-01T01:20:00+08:00' }],
      createdAt: '2026-12-01T01:20:00+08:00',
    },
  ];

  const groups = [
    {
      id: 'G01',
      code: 'G01',
      name: 'H800-推理生产组',
      factoryId: 'F01',
      clusterId: 'K01',
      purpose: '推理生产',
      nodeIds: ['NV01', 'NV02'],
      allowedRoles: ['混合', 'P', 'D'] as Array<'混合' | 'P' | 'D'>,
      isolation: false,
      schedulingConditions: '同机型整机独占，每节点最多一组',
      linkedLineIds: ['L01'],
      createdAt: '2026-12-01T02:00:00+08:00',
    },
    {
      id: 'G02',
      code: 'G02',
      name: '昇腾-推理生产组',
      factoryId: 'F01',
      clusterId: 'K02',
      purpose: '推理生产',
      nodeIds: ['AS01', 'AS02', 'AS03'],
      allowedRoles: ['混合'] as Array<'混合' | 'P' | 'D'>,
      isolation: false,
      schedulingConditions: '同机型整机独占，每节点最多一组',
      linkedLineIds: ['L02'],
      createdAt: '2026-12-01T02:10:00+08:00',
    },
  ];

  const occupancies = [
    { id: 'OCC-01', nodeId: 'NV01', lineId: 'L01', startedAt: LEASE_START, endedAt: null, reason: 'L01 初始部署' },
    { id: 'OCC-02', nodeId: 'NV02', lineId: 'L01', startedAt: LEASE_START, endedAt: null, reason: 'L01 初始部署' },
    { id: 'OCC-03', nodeId: 'AS01', lineId: 'L02', startedAt: LEASE_START, endedAt: null, reason: 'L02 初始部署' },
    { id: 'OCC-04', nodeId: 'AS02', lineId: 'L02', startedAt: LEASE_START, endedAt: null, reason: 'L02 初始部署' },
  ];

  const models: Model[] = [
    {
      id: 'M01',
      name: 'Qwen3-32B-Instruct',
      vendor: '阿里云',
      category: '文本生成',
      paramScale: '32B',
      architecture: 'Dense Transformer',
      license: 'Apache-2.0',
      description: '通用对话与推理模型，支持长上下文与流式输出。',
      createdAt: '2026-11-18T10:00:00+08:00',
      status: '已发布',
    },
    {
      id: 'M02',
      name: 'DeepSeek-R1-Distill-14B',
      vendor: '深度求索',
      category: '文本生成',
      paramScale: '14B',
      architecture: 'Dense Transformer',
      license: 'MIT',
      description: '轻量推理蒸馏模型，用于第二产品线候选。',
      createdAt: '2026-11-22T10:00:00+08:00',
      status: '已发布',
    },
    {
      id: 'M03',
      name: 'FLUX.1-dev',
      vendor: 'Black Forest Labs',
      category: '图像生成',
      paramScale: '12B',
      architecture: 'Diffusion Transformer',
      license: '非商用许可',
      description: '图像生成模型；首期仅登记与校验，暂不开放配方与在线投产。',
      createdAt: '2026-12-05T10:00:00+08:00',
      status: '已登记',
    },
  ];

  const modelVersions: ModelVersion[] = [
    {
      id: 'MV01',
      modelId: 'M01',
      version: 'v1.2.0',
      releaseDate: '2026-11-20',
      capabilities: ['对话', '推理', '长上下文', '流式输出'],
      maxContext: 32768,
      maxOutput: 8192,
      notes: '生产基线版本',
      status: '已发布',
    },
    {
      id: 'MV02',
      modelId: 'M02',
      version: 'v2.0.0',
      releaseDate: '2026-11-25',
      capabilities: ['对话', '推理'],
      maxContext: 65536,
      maxOutput: 8192,
      notes: '二次线候选版本',
      status: '已发布',
    },
    {
      id: 'MV03',
      modelId: 'M03',
      version: 'v1.0',
      releaseDate: '2026-12-05',
      capabilities: ['图像生成'],
      notes: '非文本类别，仅登记',
      status: '已发布',
    },
  ];

  const weights: WeightVersion[] = [
    { id: 'W01', modelVersionId: 'MV01', code: 'W-QWEN32-BF16', precision: 'BF16', quantization: '无', format: 'safetensors', sizeGb: 64, storageRef: 's3://tf-weights/qwen3-32b/v1.2.0/bf16', checksum: 'sha256:9f2a…c41e', status: '已校验' },
    { id: 'W02', modelVersionId: 'MV01', code: 'W-QWEN32-FP8', precision: 'FP8', quantization: 'FP8 E4M3', format: 'safetensors', sizeGb: 32, storageRef: 's3://tf-weights/qwen3-32b/v1.2.0/fp8', checksum: 'sha256:4b7c…a903', status: '已校验' },
    { id: 'W03', modelVersionId: 'MV02', code: 'W-R1D14-BF16', precision: 'BF16', quantization: '无', format: 'safetensors', sizeGb: 28, storageRef: 's3://tf-weights/r1-distill-14b/v2.0.0/bf16', checksum: 'sha256:6d10…7be2', status: '已校验' },
    { id: 'W04', modelVersionId: 'MV03', code: 'W-FLUX12-BF16', precision: 'BF16', quantization: '无', format: 'safetensors', sizeGb: 24, storageRef: 's3://tf-weights/flux1-dev/v1.0/bf16', checksum: 'sha256:1c33…55af', status: '已校验' },
  ];

  const images: ImageVersion[] = [
    {
      id: 'IMG-H800-VLLM',
      repo: 'registry.factory.local/inference/vllm-h800',
      tag: '0.7.2-cuda12.4',
      digest: 'sha256:8e1b2c3d4f5a60718293a4b5c6d7e8f90123456789abcdef',
      models: ['H800'],
      framework: 'vLLM',
      frameworkVersion: '0.7.2',
      runtime: 'CUDA 12.4',
      driverReq: '≥ 550.54',
      checksum: 'sha256:8e1b…cdef',
      status: '已启用',
      createdAt: '2026-11-28T10:00:00+08:00',
      note: 'L01 生产镜像',
    },
    {
      id: 'IMG-ASC-MINDIE',
      repo: 'registry.factory.local/inference/mindie-ascend',
      tag: '2.0.RC1-cann8.0',
      digest: 'sha256:2f9a0b1c2d3e4f5061728394a5b6c7d8e9f0123456789abc',
      models: ['昇腾910B'],
      framework: 'MindIE',
      frameworkVersion: '2.0.RC1',
      runtime: 'CANN 8.0',
      driverReq: 'CANN ≥ 8.0',
      checksum: 'sha256:2f9a…9abc',
      status: '已启用',
      createdAt: '2026-11-28T10:30:00+08:00',
      note: 'L02 生产镜像',
    },
    {
      id: 'IMG-H800-VLLM-DEV',
      repo: 'registry.factory.local/inference/vllm-h800',
      tag: '0.8.0-dev',
      digest: 'sha256:7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f',
      models: ['H800'],
      framework: 'vLLM',
      frameworkVersion: '0.8.0-dev',
      runtime: 'CUDA 12.4',
      driverReq: '≥ 550.54',
      status: '草稿',
      createdAt: '2026-12-10T10:00:00+08:00',
      note: '待评测草稿镜像',
    },
  ];

  const recipes: RecipeVersion[] = [
    {
      id: 'R01',
      code: 'R01',
      name: 'H800 混合配方',
      version: 'v1',
      modelVersionId: 'MV01',
      weightId: 'W01',
      imageId: 'IMG-H800-VLLM',
      nodeModel: 'H800',
      instanceSpec: { role: '混合', topology: '混合', nodesPerInstance: 1, cardsPerNode: 8, memoryGb: 640 },
      parallel: { tp: 8, pp: 1, dp: 1, ep: 1 },
      inference: {
        maxContext: 32768,
        maxConcurrency: 64,
        batchSize: 32,
        gpuMemUtil: 0.9,
        kvCache: 'auto',
        prefixCache: true,
        chunkedPrefill: true,
        speculativeDecoding: false,
      },
      advanced: { env: { VLLM_USE_V1: '1' }, startupArgs: ['--max-model-len 32768', '--enable-prefix-caching'] },
      status: '已发布',
      createdAt: '2026-12-01T10:00:00+08:00',
      updatedAt: '2026-12-05T12:00:00+08:00',
    },
    {
      id: 'R02',
      code: 'R02',
      name: '昇腾910B 混合配方',
      version: 'v1',
      modelVersionId: 'MV01',
      weightId: 'W01',
      imageId: 'IMG-ASC-MINDIE',
      nodeModel: '昇腾910B',
      instanceSpec: { role: '混合', topology: '混合', nodesPerInstance: 1, cardsPerNode: 8, memoryGb: 512 },
      parallel: { tp: 8, pp: 1, dp: 1, ep: 1 },
      inference: {
        maxContext: 32768,
        maxConcurrency: 48,
        batchSize: 24,
        gpuMemUtil: 0.88,
        kvCache: 'auto',
        prefixCache: true,
        chunkedPrefill: true,
        speculativeDecoding: false,
      },
      advanced: { env: { MINDIE_LOG_LEVEL: 'warn' } },
      status: '已发布',
      createdAt: '2026-12-02T10:00:00+08:00',
      updatedAt: '2026-12-06T12:00:00+08:00',
    },
    {
      id: 'R03',
      code: 'R03',
      name: 'H800 FP8 试验配方',
      version: 'v0.1',
      modelVersionId: 'MV01',
      weightId: 'W02',
      imageId: 'IMG-H800-VLLM',
      nodeModel: 'H800',
      instanceSpec: { role: '混合', topology: '混合', nodesPerInstance: 1, cardsPerNode: 8, memoryGb: 320 },
      parallel: { tp: 8, pp: 1, dp: 1, ep: 1 },
      inference: {
        maxContext: 32768,
        maxConcurrency: 96,
        batchSize: 48,
        gpuMemUtil: 0.9,
        kvCache: 'auto',
        prefixCache: true,
        chunkedPrefill: true,
        speculativeDecoding: true,
      },
      status: '草稿',
      createdAt: '2026-12-12T10:00:00+08:00',
      updatedAt: '2026-12-12T10:00:00+08:00',
      note: '试验配方，尚未送评',
    },
  ];

  const qaRecords: QaRecord[] = [
    {
      id: 'QA-01',
      recipeVersionId: 'R01',
      environment: '标准测试环境（H800 8 卡）',
      reviewer: 'QA-张工',
      testedAt: '2026-12-03T14:00:00+08:00',
      scale: '1 节点 8 卡',
      scene: '标准文本场景',
      load: '输入 5,000 / 输出 1,000 Token/请求，命中率 60%，并发 32',
      throughput: { in: 50000, out: 10000 },
      hitRate: 60,
      quality: '效果评测通过（一致性 99.1%）',
      stability: '24 小时稳定性通过，无中断',
      conclusion: '通过',
      reportRef: 'qa/reports/QA-01.pdf',
      notes: '标准基线：单节点 50,000 / 10,000 Token/s。',
    },
    {
      id: 'QA-02',
      recipeVersionId: 'R02',
      environment: '标准测试环境（昇腾 910B 8 卡）',
      reviewer: 'QA-李工',
      testedAt: '2026-12-04T14:00:00+08:00',
      scale: '1 节点 8 卡',
      scene: '标准文本场景',
      load: '输入 5,000 / 输出 1,000 Token/请求，命中率 60%，并发 24',
      throughput: { in: 40000, out: 8000 },
      hitRate: 60,
      quality: '效果评测通过（一致性 98.8%）',
      stability: '24 小时稳定性通过',
      conclusion: '通过',
      reportRef: 'qa/reports/QA-02.pdf',
      notes: 'Ascend 标准基线：单节点 40,000 / 8,000 Token/s。',
    },
    {
      id: 'QA-03',
      recipeVersionId: 'R01',
      environment: '标准测试环境（H800 8 卡）',
      reviewer: 'QA-张工',
      testedAt: '2026-12-08T14:00:00+08:00',
      scale: '1 节点 8 卡',
      scene: '长上下文场景',
      load: '输入长度 16,000，输出长度 512，命中率 55%',
      throughput: { in: 32000, out: 8000 },
      hitRate: 55,
      quality: '效果评测通过',
      stability: '12 小时稳定性通过',
      conclusion: '通过',
      reportRef: 'qa/reports/QA-03.pdf',
    },
  ];

  const qaBaselines: QaBaseline[] = [
    {
      id: 'QB-01',
      recipeVersionId: 'R01',
      kind: 'standard',
      name: 'QA-01 标准基线',
      points: [
        {
          id: 'QB-01-P1',
          scaleNodes: 1,
          cards: 8,
          throughput: { in: 50000, out: 10000 },
          hitRate: 60,
          method: '实测',
          inputLength: 5000,
          outputLength: 1000,
          concurrency: 32,
          effectiveFrom: '2026-12-05T00:00:00+08:00',
          effectiveTo: null,
          evidenceRef: 'QA-01',
        },
      ],
      status: '生效',
      publishedAt: '2026-12-05T12:00:00+08:00',
      effectiveFrom: '2026-12-05T00:00:00+08:00',
    },
    {
      id: 'QB-02',
      recipeVersionId: 'R02',
      kind: 'standard',
      name: 'QA-02 标准基线',
      points: [
        {
          id: 'QB-02-P1',
          scaleNodes: 1,
          cards: 8,
          throughput: { in: 40000, out: 8000 },
          hitRate: 60,
          method: '实测',
          inputLength: 5000,
          outputLength: 1000,
          concurrency: 24,
          effectiveFrom: '2026-12-06T00:00:00+08:00',
          effectiveTo: null,
          evidenceRef: 'QA-02',
        },
      ],
      status: '生效',
      publishedAt: '2026-12-06T12:00:00+08:00',
      effectiveFrom: '2026-12-06T00:00:00+08:00',
    },
    {
      id: 'QB-03',
      recipeVersionId: 'R01',
      kind: 'scene',
      name: '长上下文场景基线',
      points: [
        {
          id: 'QB-03-P1',
          scaleNodes: 1,
          cards: 8,
          throughput: { in: 32000, out: 8000 },
          hitRate: 55,
          method: '实测',
          inputLength: 16000,
          outputLength: 512,
          concurrency: 16,
          effectiveFrom: '2026-12-08T00:00:00+08:00',
          effectiveTo: null,
          evidenceRef: 'QA-03',
        },
      ],
      status: '生效',
      publishedAt: '2026-12-08T12:00:00+08:00',
      effectiveFrom: '2026-12-08T00:00:00+08:00',
    },
  ];

  const sceneBaselines = [
    {
      id: 'SB-01',
      recipeVersionId: 'R01',
      name: '长上下文场景基线',
      scene: '长上下文',
      load: '输入 16,000 / 输出 512，命中率 55%',
      points: qaBaselines[2].points,
      effectiveFrom: '2026-12-08T00:00:00+08:00',
      status: '生效' as const,
      createdAt: '2026-12-08T12:00:00+08:00',
    },
  ];

  const productionLines: ProductionLine[] = [
    {
      id: 'L01',
      code: 'L01',
      name: 'H800 文本生产线',
      factoryId: 'F01',
      clusterId: 'K01',
      groupIds: ['G01'],
      recipeVersionId: 'R01',
      nodeModel: 'H800',
      unitCapacity: { in: 50000, out: 10000 },
      scale: 2,
      targetScale: 2,
      pendingScale: 0,
      targetInstances: 2,
      deployedInstances: 2,
      runningInstances: 2,
      healthyInstances: 2,
      pendingInstances: 0,
      nodeIds: ['NV01', 'NV02'],
      status: '生产中',
      health: '健康',
      hourlyCost: 160,
      productLineId: 'PL01',
      createdAt: '2026-12-05T15:00:00+08:00',
      updatedAt: '2026-12-05T15:00:00+08:00',
    },
    {
      id: 'L02',
      code: 'L02',
      name: '昇腾910B 文本生产线',
      factoryId: 'F01',
      clusterId: 'K02',
      groupIds: ['G02'],
      recipeVersionId: 'R02',
      nodeModel: '昇腾910B',
      unitCapacity: { in: 40000, out: 8000 },
      scale: 2,
      targetScale: 2,
      pendingScale: 0,
      targetInstances: 2,
      deployedInstances: 2,
      runningInstances: 2,
      healthyInstances: 2,
      pendingInstances: 0,
      nodeIds: ['AS01', 'AS02'],
      status: '生产中',
      health: '健康',
      hourlyCost: 100,
      productLineId: 'PL01',
      createdAt: '2026-12-06T15:00:00+08:00',
      updatedAt: '2026-12-06T15:00:00+08:00',
    },
  ];

  const productLines = [
    {
      id: 'PL01',
      code: 'PL01',
      name: '通用文本生成产品线',
      modelVersionId: 'MV01',
      precision: 'BF16',
      maxContext: 32768,
      maxOutput: 8192,
      capabilities: ['对话', '推理', '长上下文', '流式输出'],
      qualityThreshold: '效果评测通过；TTFT P95 ≤ 800ms；TPOT P95 ≤ 80ms',
      status: '已启用' as const,
      health: '健康' as const,
      standardCapacity: { in: 180000, out: 36000 },
      validCapacity: { in: 180000, out: 36000 },
      createdAt: '2026-12-07T10:00:00+08:00',
      updatedAt: '2026-12-07T10:00:00+08:00',
      notes: '同模型版本、BF16 质量标准，聚合 H800 与昇腾两条同构生产线。',
    },
  ];

  const lineBindings = [
    { id: 'LB-01', productionLineId: 'L01', productLineId: 'PL01', effectiveFrom: '2026-12-07T10:00:00+08:00', effectiveTo: null, basis: 'QA-01 标准基线 · BF16 准入通过', status: 'active' as const },
    { id: 'LB-02', productionLineId: 'L02', productLineId: 'PL01', effectiveFrom: '2026-12-07T10:00:00+08:00', effectiveTo: null, basis: 'QA-02 标准基线 · BF16 准入通过', status: 'active' as const },
  ];

  const instances = [
    { id: 'I-L01-1', lineId: 'L01', deploymentVersion: 'v1', role: '混合' as const, nodeId: 'NV01', cardIds: cards.filter((c) => c.nodeId === 'NV01').map((c) => c.id), status: '运行中' as const, readyAt: '2026-12-05T16:00:00+08:00', endpoint: 'http://10.20.1.11:8000' },
    { id: 'I-L01-2', lineId: 'L01', deploymentVersion: 'v1', role: '混合' as const, nodeId: 'NV02', cardIds: cards.filter((c) => c.nodeId === 'NV02').map((c) => c.id), status: '运行中' as const, readyAt: '2026-12-05T16:00:00+08:00', endpoint: 'http://10.20.1.12:8000' },
    { id: 'I-L02-1', lineId: 'L02', deploymentVersion: 'v1', role: '混合' as const, nodeId: 'AS01', cardIds: cards.filter((c) => c.nodeId === 'AS01').map((c) => c.id), status: '运行中' as const, readyAt: '2026-12-06T16:00:00+08:00', endpoint: 'http://10.20.2.11:8000' },
    { id: 'I-L02-2', lineId: 'L02', deploymentVersion: 'v1', role: '混合' as const, nodeId: 'AS02', cardIds: cards.filter((c) => c.nodeId === 'AS02').map((c) => c.id), status: '运行中' as const, readyAt: '2026-12-06T16:00:00+08:00', endpoint: 'http://10.20.2.12:8000' },
  ];

  const customers = [
    {
      id: 'C01',
      code: 'C01',
      name: '星河云科技',
      type: '外部客户' as const,
      source: '人工登记',
      externalId: 'mvs-c-1001',
      status: '正常' as const,
      note: '全天保障客户，保障 80,000 / 16,000 Token/s。',
      createdAt: '2026-12-08T10:00:00+08:00',
    },
    {
      id: 'C02',
      code: 'C02',
      name: '青禾智能',
      type: '外部客户' as const,
      source: '人工登记',
      externalId: 'mvs-c-1002',
      status: '正常' as const,
      note: '新接入客户，申请当日 09:00–18:00 保障（1,440 RPM × 5,000 / 1,000）。',
      createdAt: '2026-12-15T10:00:00+08:00',
    },
    {
      id: 'C03',
      code: 'C03',
      name: '集团内部数据平台',
      type: '内部客户' as const,
      source: '人工登记',
      externalId: 'mvs-c-0003',
      status: '正常' as const,
      note: '共享需求参考客户，不锁定预留。',
      createdAt: '2026-12-10T10:00:00+08:00',
    },
  ];

  const demands: Demand[] = [
    {
      id: 'D-C01',
      customerId: 'C01',
      productLineId: 'PL01',
      mode: 'guaranteed',
      date: OPS_DATE,
      startTime: '00:00',
      endTime: '24:00',
      startIso: atBeijingTime(OPS_DATE, '00:00'),
      endIso: atBeijingTime(OPS_DATE, '24:00'),
      rawSpec: { type: 'token_per_s', input: 80000, output: 16000 },
      conversion: { method: 'token_per_s', formula: '输入 / 输出吞吐使用原值', ruleVersion: 'v4-01' },
      qualityReq: '效果评测通过；BF16；上下文 32K',
      requested: { in: 80000, out: 16000 },
      evaluated: { in: 80000, out: 16000 },
      status: '已确认',
      evaluation: { evaluatedAt: '2026-12-08T10:10:00+08:00', gap: { in: 0, out: 0 }, note: '全天保障已确认' },
      createdAt: '2026-12-08T10:00:00+08:00',
      updatedAt: '2026-12-08T10:30:00+08:00',
    },
    {
      id: 'D-C02',
      customerId: 'C02',
      productLineId: 'PL01',
      mode: 'guaranteed',
      date: OPS_DATE,
      startTime: '09:00',
      endTime: '18:00',
      startIso: atBeijingTime(OPS_DATE, '09:00'),
      endIso: atBeijingTime(OPS_DATE, '18:00'),
      rawSpec: { type: 'rpm', rpm: 1440, inputPerReq: 5000, outputPerReq: 1000, hitRate: 60 },
      conversion: { method: 'rpm', formula: 'RPM ÷ 60 × (I, O)', ruleVersion: 'v4-01', note: '1,440 RPM × (5,000, 1,000) = 120,000 / 24,000' },
      qualityReq: '效果评测通过；BF16；上下文 32K',
      requested: { in: 120000, out: 24000 },
      evaluated: { in: 120000, out: 24000 },
      status: '待满足',
      evaluation: {
        evaluatedAt: OPS_CLOCK,
        gap: { in: 20000, out: 4000 },
        earliestConflict: atBeijingTime(OPS_DATE, '09:00'),
        note: '08:00 剩余 100,000 / 20,000，新增需求缺口 20,000 / 4,000；尚无已保障缺口',
      },
      createdAt: OPS_CLOCK,
      updatedAt: OPS_CLOCK,
      note: '新客户保障申请，待扩产复评确认。',
    },
    {
      id: 'D-C03',
      customerId: 'C03',
      productLineId: 'PL01',
      mode: 'shared',
      date: OPS_DATE,
      startTime: '09:00',
      endTime: '18:00',
      startIso: atBeijingTime(OPS_DATE, '09:00'),
      endIso: atBeijingTime(OPS_DATE, '18:00'),
      rawSpec: { type: 'tpm', tpm: 12000000, inputRatio: 5, outputRatio: 1 },
      conversion: { method: 'tpm', formula: 'TPM ÷ 60 × 比例', ruleVersion: 'v4-01', note: '12,000,000 TPM 按 5:1 分拆' },
      requested: { in: 166667, out: 33333 },
      evaluated: { in: 166667, out: 33333 },
      status: '草稿',
      evaluation: { evaluatedAt: OPS_CLOCK, note: '共享需求只参与流量分析，不锁定预留' },
      createdAt: OPS_CLOCK,
      updatedAt: OPS_CLOCK,
    },
  ];

  const reservations = [
    {
      id: 'RES-01',
      demandId: 'D-C01',
      customerId: 'C01',
      productLineId: 'PL01',
      guaranteed: { in: 80000, out: 16000 },
      startIso: atBeijingTime(OPS_DATE, '00:00'),
      endIso: atBeijingTime(OPS_DATE, '24:00'),
      status: '生效' as const,
      supplyBasis: 'L01 + L02 有效产能 180,000 / 36,000',
      createdAt: '2026-12-08T10:30:00+08:00',
      confirmedBy: '李操作',
      note: '已预留，网关未启用客户优先调度',
    },
  ];

  const gateway = {
    id: 'GW01',
    name: '推理网关',
    status: '运行中' as const,
    productLineIds: ['PL01'],
    healthyTargets: 2,
    totalTargets: 2,
    traffic: { qps: 18.5, rpm: 1110, tpm: 185000 },
    errors: { rate: 0.4, count: 3 },
    endpoint: 'https://gw.factory.local/v1',
    note: '首期基础网关：不执行客户级抢占、优先调度或严格吞吐兜底。',
  };

  const policies = [
    {
      id: 'POL-01',
      productLineId: 'PL01',
      strategy: 'round_robin' as const,
      targets: [{ lineId: 'L01' }, { lineId: 'L02' }],
      version: 1,
      status: '生效' as const,
      updatedAt: '2026-12-07T11:00:00+08:00',
      updatedBy: '李操作',
      note: '基础轮询：仅对健康且可接流的产线轮转。',
    },
  ];

  const yBase = dateStrToDayStartMs(OPS_DATE) - DAY_MS;
  const reqTimes = [
    '2026-12-28T09:12:00+08:00',
    '2026-12-28T09:40:00+08:00',
    '2026-12-28T10:05:00+08:00',
    '2026-12-28T10:48:00+08:00',
    '2026-12-28T11:30:00+08:00',
    '2026-12-28T13:20:00+08:00',
    '2026-12-28T14:02:00+08:00',
    '2026-12-28T15:15:00+08:00',
    '2026-12-28T16:08:00+08:00',
    '2026-12-28T16:52:00+08:00',
    '2026-12-28T17:35:00+08:00',
    '2026-12-28T18:10:00+08:00',
  ];
  const requests: RequestRecord[] = reqTimes.map((at, i) => {
    const lineId: 'L01' | 'L02' = i % 2 === 0 ? 'L01' : 'L02';
    const input = 1200 + (i % 5) * 400;
    const hit = Math.round(input * 0.6);
    const output = 300 + (i % 4) * 120;
    return mkRequest(i + 1, at, lineId, input, hit, output, '成功');
  });
  // 追加一条含两次尝试的请求样本（首次超时，重试成功；处理量按尝试归集，不重复计量）。
  const retryReq = mkRequest(13, '2026-12-28T18:30:00+08:00', 'L02', 2000, 1200, 500, '成功');
  retryReq.attempts = [
    {
      id: 'ATT-013-1',
      requestId: retryReq.requestId,
      lineId: 'L02',
      instanceId: 'I-L02-1',
      deploymentVersion: 'v1',
      status: '超时',
      input: 900,
      hit: 540,
      output: 120,
      missInput: 360,
      ttftMs: 900,
      tpotMs: null,
      latencyMs: 30000,
      error: '实例响应超时',
    },
    {
      id: 'ATT-013-2',
      requestId: retryReq.requestId,
      lineId: 'L02',
      instanceId: 'I-L02-2',
      deploymentVersion: 'v1',
      status: '成功',
      input: 1100,
      hit: 660,
      output: 380,
      missInput: 440,
      ttftMs: 342,
      tpotMs: 48,
      latencyMs: 342 + 380 * 48,
    },
  ];
  retryReq.note = '首次尝试超时，第二次尝试成功；失败尝试处理量单列，不重复计入成功处理量。';
  requests.push(retryReq);
  void yBase;

  const alertRules = buildBuiltinAlertRules();

  const alerts: Alert[] = [
    {
      id: 'AL-20261228-01',
      ruleId: 'R-OUT-UTIL',
      level: '警告',
      status: '已关闭',
      title: '输出产能利用率持续高于 90%',
      objectType: 'productLine',
      objectId: 'PL01',
      objectName: '通用文本生成产品线',
      productLineId: 'PL01',
      startedAt: '2026-12-28T14:10:00+08:00',
      recoveredAt: '2026-12-28T14:25:00+08:00',
      closedAt: '2026-12-28T14:40:00+08:00',
      count: 1,
      assignee: '李操作',
      impactCustomers: ['C01'],
      impact: '产品线输出负载晚高峰偏高，未影响保障。',
      timeline: [
        { at: '2026-12-28T14:10:00+08:00', action: '触发', note: '连续 5 分钟输出产能利用率 > 90%' },
        { at: '2026-12-28T14:12:00+08:00', actor: '李操作', action: '领取', note: '确认晚高峰流量上升' },
        { at: '2026-12-28T14:25:00+08:00', action: '恢复', note: '连续 3 分钟 < 80%' },
        { at: '2026-12-28T14:40:00+08:00', actor: '李操作', action: '关闭', note: '流量回落，观察无异常' },
      ],
      resolution: '晚高峰流量上升，已观察恢复。',
    },
    {
      id: 'AL-20261228-02',
      ruleId: 'R-TEMP',
      level: '警告',
      status: '已关闭',
      title: '单卡温度过高（AS01 槽位 3）',
      objectType: 'card',
      objectId: 'CARD-AS01-3',
      objectName: 'AS01 · 槽位 3',
      productLineId: 'PL01',
      startedAt: '2026-12-28T10:05:00+08:00',
      recoveredAt: '2026-12-28T10:20:00+08:00',
      closedAt: '2026-12-28T10:35:00+08:00',
      count: 1,
      assignee: '李操作',
      impactCustomers: ['C01'],
      impact: '单卡温度达 87℃，已限频并恢复。',
      timeline: [
        { at: '2026-12-28T10:05:00+08:00', action: '触发', note: '连续 5 分钟 > 85℃' },
        { at: '2026-12-28T10:20:00+08:00', action: '恢复', note: '连续 3 分钟 < 75℃' },
        { at: '2026-12-28T10:35:00+08:00', actor: '李操作', action: '关闭', note: '机房风道调整后恢复正常' },
      ],
      resolution: '机房风道调整，温度回落。',
    },
    {
      id: 'AL-20261228-03',
      ruleId: 'R-GW-NO-TARGET',
      level: '紧急',
      status: '已关闭',
      title: '网关无可用目标',
      objectType: 'gateway',
      objectId: 'GW01',
      objectName: '推理网关',
      productLineId: 'PL01',
      startedAt: '2026-12-28T03:10:00+08:00',
      recoveredAt: '2026-12-28T03:16:00+08:00',
      closedAt: '2026-12-28T03:30:00+08:00',
      count: 1,
      assignee: '张厂长',
      impactCustomers: ['C01'],
      impact: '短暂健康检查抖动导致无可用目标。',
      timeline: [
        { at: '2026-12-28T03:10:00+08:00', action: '触发', note: '健康目标数降为 0' },
        { at: '2026-12-28T03:16:00+08:00', action: '恢复', note: '健康检查恢复，目标重新加入' },
        { at: '2026-12-28T03:30:00+08:00', actor: '张厂长', action: '关闭', note: '确认非实例故障' },
      ],
      resolution: '健康检查抖动，已恢复。',
    },
  ];

  const users: User[] = [
    { id: 'U01', name: '张厂长', account: 'zhang.chang', role: 'admin', factoryId: 'F01', org: '工厂管理', status: '正常' },
    { id: 'U02', name: '李操作', account: 'li.caozuo', role: 'operator', factoryId: 'F01', org: '生产值班', status: '正常' },
    { id: 'U03', name: '王查看', account: 'wang.chakan', role: 'viewer', factoryId: 'F01', org: '运营分析', status: '正常' },
  ];

  const auditLogs: AuditLog[] = [
    {
      id: 'AUD-0001',
      at: '2026-12-05T12:00:00+08:00',
      actorId: 'U01',
      actorName: '张厂长',
      role: 'admin',
      action: '发布QA标准基线 QA-01',
      objectType: 'qaBaseline',
      objectId: 'QB-01',
      objectName: 'QA-01 标准基线',
      reason: '配方 R01 评测通过',
      before: 'QB-01 未发布',
      after: 'QB-01 生效，单节点 50,000 / 10,000 Token/s',
      result: '成功',
    },
    {
      id: 'AUD-0002',
      at: '2026-12-07T10:00:00+08:00',
      actorId: 'U02',
      actorName: '李操作',
      role: 'operator',
      action: '创建产品线 PL01',
      objectType: 'productLine',
      objectId: 'PL01',
      objectName: '通用文本生成产品线',
      reason: '聚合 L01、L02',
      after: 'PL01 已启用，有效产能 180,000 / 36,000',
      result: '成功',
    },
    {
      id: 'AUD-0003',
      at: '2026-12-07T11:00:00+08:00',
      actorId: 'U02',
      actorName: '李操作',
      role: 'operator',
      action: '发布调度策略',
      objectType: 'policy',
      objectId: 'POL-01',
      objectName: 'PL01 轮询策略 v1',
      reason: '上线前配置',
      before: '无生效策略',
      after: '轮询 L01、L02 v1',
      result: '成功',
    },
    {
      id: 'AUD-0004',
      at: '2026-12-15T10:00:00+08:00',
      actorId: 'U01',
      actorName: '张厂长',
      role: 'admin',
      action: '创建客户 C02',
      objectType: 'customer',
      objectId: 'C02',
      objectName: '青禾智能',
      reason: '新客户接入',
      after: '客户 C02 正常',
      result: '成功',
    },
    {
      id: 'AUD-0005',
      at: '2026-12-28T10:35:00+08:00',
      actorId: 'U02',
      actorName: '李操作',
      role: 'operator',
      action: '关闭告警',
      objectType: 'alert',
      objectId: 'AL-20261228-02',
      objectName: '单卡温度过高（AS01 槽位 3）',
      reason: '机房风道调整，温度回落',
      before: '已恢复',
      after: '已关闭',
      result: '成功',
    },
    {
      id: 'AUD-0006',
      at: '2026-12-28T16:20:00+08:00',
      actorId: 'U03',
      actorName: '王查看',
      role: 'viewer',
      action: '编辑工厂设置',
      objectType: 'settings',
      objectId: 'F01',
      objectName: '杭州一厂',
      reason: '尝试修改时区',
      result: '失败：查看者无写权限',
    },
  ];

  // 今日已实现历史小时桶（00:00–08:00）：每小时总量依次为 72/68/85/95/105/115/130/130 百万 Token，合计 8 亿。
  // 每桶输入 60%、输出 40%，命中 = 输入 60%；按 L01 55% / L02 45% 拆分，请求数按 08:00 桶同口径（每亿 Token 6,000 请求）。
  const historyHourTotals = [72_000_000, 68_000_000, 85_000_000, 95_000_000, 105_000_000, 115_000_000, 130_000_000, 130_000_000];
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const historyUsage: UsageRecord[] = [];
  historyHourTotals.forEach((processedTotal, hour) => {
    const bucketStart = `${OPS_DATE}T${pad2(hour)}:00:00+08:00`;
    const bucketEnd = `${OPS_DATE}T${pad2(hour + 1)}:00:00+08:00`;
    const input = Math.round(processedTotal * 0.6);
    const output = processedTotal - input;
    const hit = Math.round(input * 0.6);
    const requests = Math.round((processedTotal / 100_000_000) * 6000);
    const inputL01 = Math.round(input * 0.55);
    const inputL02 = input - inputL01;
    const hitL01 = Math.round(inputL01 * 0.6);
    const hitL02 = hit - hitL01;
    const outputL01 = Math.round(output * 0.55);
    const outputL02 = output - outputL01;
    const reqL01 = Math.round(requests * 0.55);
    const reqL02 = requests - reqL01;
    const mkLine = (
      lineId: 'L01' | 'L02',
      shareInput: number,
      shareHit: number,
      shareOutput: number,
      shareReq: number,
    ): UsageRecord => {
      const failed = Math.max(1, Math.round(shareReq * 0.005));
      const success = shareReq - failed;
      return {
        id: `USE-${OPS_DATE.replace(/-/g, '')}-${pad2(hour)}-${lineId}`,
        bucketStart,
        bucketEnd,
        productLineId: 'PL01',
        lineId,
        customerId: 'C01',
        requests: shareReq,
        accepted: shareReq,
        success,
        failed,
        timeout: Math.round(failed * 0.6),
        input: shareInput,
        hit: shareHit,
        output: shareOutput,
        ttftAvgMs: lineId === 'L01' ? 304 + (hour % 5) * 3 : 360 + (hour % 5) * 3,
        tpotAvgMs: lineId === 'L01' ? 40 + (hour % 4) : 45 + (hour % 4),
        note: `模拟历史小时桶：${pad2(hour)}:00–${pad2(hour + 1)}:00（${lineId} 份额）`,
      };
    };
    historyUsage.push(
      mkLine('L01', inputL01, hitL01, outputL01, reqL01),
      mkLine('L02', inputL02, hitL02, outputL02, reqL02),
    );
  });

  const usage: UsageRecord[] = [
    ...historyUsage,
    {
      id: 'USE-20261229-08-L01',
      bucketStart: '2026-12-29T08:00:00+08:00',
      bucketEnd: '2026-12-29T09:00:00+08:00',
      productLineId: 'PL01',
      lineId: 'L01',
      customerId: 'C01',
      requests: 3300,
      accepted: 3300,
      success: 3287,
      failed: 13,
      timeout: 8,
      input: 33_000_000,
      hit: 19_800_000,
      output: 22_000_000,
      ttftAvgMs: 312,
      tpotAvgMs: 41,
      note: '08:00–09:00 小时桶（L01 份额）',
    },
    {
      id: 'USE-20261229-08-L02',
      bucketStart: '2026-12-29T08:00:00+08:00',
      bucketEnd: '2026-12-29T09:00:00+08:00',
      productLineId: 'PL01',
      lineId: 'L02',
      customerId: 'C01',
      requests: 2700,
      accepted: 2700,
      success: 2683,
      failed: 17,
      timeout: 10,
      input: 27_000_000,
      hit: 16_200_000,
      output: 18_000_000,
      ttftAvgMs: 368,
      tpotAvgMs: 46,
      note: '08:00–09:00 小时桶（L02 份额）',
    },
  ];

  // 监控样本：每张卡在 07:55 与 07:59 各一条，支撑 5 分钟窗口
  const monitorSamples: MonitorSample[] = [];
  const sampleTimes = ['2026-12-29T07:55:00+08:00', '2026-12-29T07:59:00+08:00'];
  cards.forEach((c, ci) => {
    sampleTimes.forEach((at, ti) => {
      const occupied = c.status === '生产中';
      const base = ci * 7 + ti * 3;
      monitorSamples.push({
        id: `MON-${c.id}-${ti}`,
        at,
        nodeId: c.nodeId,
        cardId: c.id,
        kind: 'card',
        computeUtil: occupied ? Math.min(0.98, 0.7 + ((base % 17) / 100) + (c.nodeId.startsWith('NV') ? 0.05 : 0)) : 0.02,
        memUtil: occupied ? 0.78 + ((base % 11) / 100) : 0.01,
        tempC: occupied ? 62 + (base % 9) : 35,
        powerW: occupied ? 520 + (base % 80) : 85,
        health: '健康',
        source: 'agent',
      });
    });
  });

  const settings: Settings = {
    factoryName: factory.name,
    factoryCode: factory.code,
    centerId: factory.centerId,
    timezone: factory.timezone,
    owner: factory.owner,
    gatewaySummary: 'GW01 · 推理网关运行中 · 轮询策略 · 1 条产品线',
    monitoringRetention: '7 天',
    allowExternalShare: false,
    updatedAt: '2026-12-20T10:00:00+08:00',
  };

  return {
    version: STATE_VERSION,
    scenario: 'ops',
    clock,
    seq: 0,
    factory,
    centers: [center],
    pools: [
      {
        id: 'POOL-F01',
        factoryId: 'F01',
        name: '杭州一厂 · 唯一总池',
        kind: 'general',
        nodeIds: ['NV01', 'NV02', 'AS01', 'AS02', 'AS03'],
        createdAt: '2026-11-20T09:05:00+08:00',
      },
    ],
    nodes,
    cards,
    occupancies,
    agents,
    clusters,
    groups,
    models,
    modelVersions,
    weights,
    images,
    recipes,
    qaRecords,
    qaBaselines,
    sceneBaselines,
    productLines,
    lineBindings,
    productionLines,
    instances,
    customers,
    demands,
    reservations,
    gateways: [gateway],
    policies,
    requests,
    alerts,
    alertRules,
    auditLogs,
    users,
    settings,
    usage,
    costs: [],
    monitorSamples,
    history: { daily: buildHistoryDaily() },
    catalog: buildCatalog(),
    faults: [],
    flags: {},
    meta: {},
    ext: {},
  };
}

export function buildFreshSeed(): V4State {
  const users: User[] = [
    { id: 'U01', name: '张厂长', account: 'zhang.chang', role: 'admin', factoryId: null, org: '工厂管理', status: '正常' },
    { id: 'U02', name: '李操作', account: 'li.caozuo', role: 'operator', factoryId: null, org: '生产值班', status: '正常' },
    { id: 'U03', name: '王查看', account: 'wang.chakan', role: 'viewer', factoryId: null, org: '运营分析', status: '正常' },
  ];
  return {
    version: STATE_VERSION,
    scenario: 'fresh',
    clock: FRESH_CLOCK,
    seq: 0,
    factory: null,
    centers: [],
    pools: [],
    nodes: [],
    cards: [],
    occupancies: [],
    agents: [],
    clusters: [],
    groups: [],
    models: [],
    modelVersions: [],
    weights: [],
    images: [],
    recipes: [],
    qaRecords: [],
    qaBaselines: [],
    sceneBaselines: [],
    productLines: [],
    lineBindings: [],
    productionLines: [],
    instances: [],
    customers: [],
    demands: [],
    reservations: [],
    gateways: [],
    policies: [],
    requests: [],
    alerts: [],
    alertRules: [],
    auditLogs: [],
    users,
    settings: {
      factoryName: '',
      factoryCode: '',
      centerId: '',
      timezone: 'Asia/Shanghai',
      owner: '',
      gatewaySummary: '尚未创建网关',
    },
    usage: [],
    costs: [],
    monitorSamples: [],
    history: { daily: [] },
    catalog: buildCatalog(),
    faults: [],
    flags: {},
    meta: {},
    ext: {},
  };
}

export function buildSeed(scenario: Scenario): V4State {
  return scenario === 'fresh' ? buildFreshSeed() : buildOpsSeed();
}

/** 空状态壳：用于归一化/补齐旧状态缺失字段（不重置已有数据）。 */
export function emptyStateShell(scenario: Scenario): V4State {
  const base = scenario === 'fresh' ? buildFreshSeed() : buildOpsSeed();
  return {
    ...base,
    clock: scenario === 'fresh' ? FRESH_CLOCK : OPS_CLOCK,
    centers: [],
    pools: [],
    nodes: [],
    cards: [],
    occupancies: [],
    agents: [],
    clusters: [],
    groups: [],
    models: [],
    modelVersions: [],
    weights: [],
    images: [],
    recipes: [],
    qaRecords: [],
    qaBaselines: [],
    sceneBaselines: [],
    productLines: [],
    lineBindings: [],
    productionLines: [],
    instances: [],
    customers: [],
    demands: [],
    reservations: [],
    gateways: [],
    policies: [],
    requests: [],
    alerts: [],
    alertRules: [],
    auditLogs: [],
    usage: [],
    costs: [],
    monitorSamples: [],
    history: { daily: [] },
    faults: [],
    flags: {},
    meta: {},
    ext: {},
  };
}

export type { FaultRecord };