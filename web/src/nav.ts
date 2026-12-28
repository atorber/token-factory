export interface NavItem {
  id: string;
  ic: string;
  tx: string;
  badge?: string;
}

export interface NavGroup {
  group: string;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    group: '运营概览',
    items: [
      { id: 'ops-overview', ic: '📊', tx: '运营总览' },
      { id: 'ops-flow', ic: '🧭', tx: '闭环流程演示', badge: '引导' },
    ],
  },
  {
    group: '算力接入',
    items: [
      { id: 'res-cluster', ic: '🖥️', tx: '集群与资源池' },
      { id: 'res-node', ic: '🔲', tx: '节点监控' },
    ],
  },
  {
    group: '模型工厂',
    items: [
      { id: 'model-list', ic: '🧠', tx: '模型仓库' },
      { id: 'model-deploy', ic: '🚀', tx: '模型部署' },
      { id: 'model-endpoint', ic: '🔌', tx: '推理服务 Endpoint' },
      { id: 'model-eval', ic: '📐', tx: '模型评测' },
    ],
  },
  {
    group: 'Token 生产工厂',
    items: [
      { id: 'prod-realtime', ic: '⚡', tx: '在线 Token 生产', badge: '实时' },
      { id: 'prod-batch', ic: '📦', tx: '批量 Token 生产' },
      { id: 'prod-route', ic: '🔀', tx: '智能调度' },
      { id: 'prod-capacity', ic: '📈', tx: '产能管理' },
    ],
  },
  {
    group: '商品与供应',
    items: [
      { id: 'goods-list', ic: '🏷️', tx: 'Token 商品管理' },
      { id: 'goods-price', ic: '💰', tx: '定价管理' },
      { id: 'goods-package', ic: '🎁', tx: '套餐管理' },
    ],
  },
  {
    group: '企业 Token 服务',
    items: [
      { id: 'ent-market', ic: '🛒', tx: '商品市场' },
      { id: 'ent-order', ic: '📄', tx: '我的订单' },
      { id: 'ent-key', ic: '🔑', tx: 'API Key 管理' },
      { id: 'ent-usage', ic: '📉', tx: '用量分析' },
      { id: 'ent-bill', ic: '🧾', tx: '账单与充值' },
    ],
  },
  {
    group: '平台运营',
    items: [
      { id: 'ops-tenant', ic: '🏢', tx: '企业客户管理' },
      { id: 'ops-alert', ic: '🔔', tx: '告警中心' },
      { id: 'ops-audit', ic: '📋', tx: '审计日志' },
    ],
  },
  {
    group: '生产批次 M1',
    items: [
      { id: 'm1-supply', ic: '🏗️', tx: '供应与试租', badge: 'M1' },
      { id: 'm1-quality', ic: '🧪', tx: '配方与 QA', badge: 'M1' },
      { id: 'm1-line', ic: '🏭', tx: '产线管理', badge: 'M1' },
      { id: 'm1-capacity', ic: '📈', tx: '容量管理', badge: 'M1' },
    ],
  },
  {
    group: '经营批次 M2',
    items: [
      { id: 'm2-customer', ic: '👥', tx: '客户', badge: 'M2' },
      { id: 'm2-opportunity', ic: '🎯', tx: '商机', badge: 'M2' },
      { id: 'm2-requirement', ic: '📐', tx: '需求', badge: 'M2' },
      { id: 'm2-quote', ic: '🧾', tx: '报价', badge: 'M2' },
      { id: 'm2-price', ic: '💰', tx: '价格基础', badge: 'M2' },
      { id: 'm2-contract', ic: '📜', tx: '合同与开通', badge: 'M2' },
      { id: 'm2-project', ic: '📦', tx: '项目与权益', badge: 'M2' },
      { id: 'm2-plan', ic: '📅', tx: '生产计划', badge: 'M2' },
      { id: 'm2-lowhit', ic: '📉', tx: '低命中压力', badge: 'M2' },
      { id: 'm2-capacity', ic: '📊', tx: '产能台账', badge: 'M2' },
      { id: 'm2-reservation', ic: '🔒', tx: '产能锁定', badge: 'M2' },
    ],
  },
  {
    group: '交付批次 M3 · 生产调度',
    items: [
      { id: 'm3-trace', ic: '🔎', tx: '请求追踪', badge: 'M3' },
      { id: 'm3-batch', ic: '📦', tx: '批量任务', badge: 'M3' },
      { id: 'm3-policy', ic: '🎛️', tx: '策略版本', badge: 'M3' },
      { id: 'm3-replay', ic: '🔁', tx: '路由回放', badge: 'M3' },
    ],
  },
  {
    group: '交付批次 M3 · 定价与结算',
    items: [
      { id: 'm3-price-publish', ic: '💰', tx: '价格发布', badge: 'M3' },
      { id: 'm3-discount', ic: '🏷️', tx: '折扣授权', badge: 'M3' },
      { id: 'm3-package', ic: '🎁', tx: '套餐管理', badge: 'M3' },
      { id: 'm3-usage', ic: '📉', tx: '用量查询', badge: 'M3' },
      { id: 'm3-charge', ic: '🧾', tx: '费用行', badge: 'M3' },
      { id: 'm3-account', ic: '🏦', tx: '账户', badge: 'M3' },
      { id: 'm3-reconcile', ic: '⚖️', tx: '对账差异', badge: 'M3' },
      { id: 'm3-export', ic: '📤', tx: '导出', badge: 'M3' },
    ],
  },
  {
    group: '交付批次 M3 · 企业',
    items: [
      { id: 'm3-ent-account', ic: '🏢', tx: '企业账户/用量', badge: 'M3' },
    ],
  },
  {
    group: '核算批次 M4 · 结算与保底',
    items: [
      { id: 'm4-bill', ic: '🧾', tx: '账单与保底月结', badge: 'M4' },
      { id: 'm4-reconcile', ic: '⚖️', tx: '底座/渠道对账', badge: 'M4' },
    ],
  },
  {
    group: '核算批次 M4 · 成本与利润',
    items: [
      { id: 'm4-cost', ic: '🧮', tx: '成本导入与分摊', badge: 'M4' },
      { id: 'm4-profit', ic: '📊', tx: '利润与多维下钻', badge: 'M4' },
    ],
  },
  {
    group: '核算批次 M4 · 企业控制台',
    items: [
      { id: 'm4-ent-bill', ic: '🏢', tx: '企业月结账单视图', badge: 'M4' },
    ],
  },
  {
    group: '系统管理',
    items: [
      { id: 'identity-factory', ic: '🏭', tx: '工厂' },
      { id: 'identity-departments', ic: '🏢', tx: '部门' },
      { id: 'identity-members', ic: '🧑‍💼', tx: '人员' },
      { id: 'identity-roles', ic: '🛡️', tx: '角色与授权' },
      { id: 'identity-audit', ic: '📋', tx: '审计日志' },
    ],
  },
];

export const FLOW = [
  { id: 'res-cluster', short: '算力接入', name: 'S01 算力资源接入', desc: '发现资源底座集群与资源池' },
  { id: 'model-list', short: '模型注册', name: 'S02 模型工厂', desc: '注册模型与 Tokenizer' },
  { id: 'model-deploy', short: '模型部署', name: 'S02 模型部署', desc: '申请算力并启动推理' },
  { id: 'model-endpoint', short: '服务发布', name: 'S02 Endpoint', desc: '发布/配置真实上游推理服务' },
  { id: 'goods-list', short: '商品上架', name: 'S04 商品供应', desc: '定义 SKU 与价格版本' },
  { id: 'ent-market', short: '企业采购', name: 'S06 商品市场', desc: '选购并下单开通' },
  { id: 'ent-key', short: 'API Key', name: 'S06 密钥管理', desc: '创建哈希安全调用凭证' },
  { id: 'prod-realtime', short: '调用生产', name: 'S03 在线生产', desc: '网关推理并幂等计量 Token' },
  { id: 'ent-usage', short: '用量计量', name: 'S06 用量分析', desc: '多维用量统计与预算' },
  { id: 'ent-bill', short: '账单结算', name: 'S06 账单', desc: '三方对账、账单与不可变账本' },
];
