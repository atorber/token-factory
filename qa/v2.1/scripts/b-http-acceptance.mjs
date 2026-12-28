#!/usr/bin/env node
// V2.1 B-track 集成验收 —— 真实隔离 server HTTP 调用（D3：HTTP 调用 + 模拟器断言）。
//
// 覆盖 V21-01 / V21-02(B) / V21-03 / V21-04(B) / V21-20(B) 与权限（默认拒绝、
// 跨厂隔离、撤销即失效、字段裁剪）/ 无孤儿 / 幂等 / 重复隔离 / 投建草稿（build-drafts）。
//
// 只运行在隔离服务器上（qa/v2.1/scripts/isolated-server.sh 启动：DATA_FILE/OBJECT_DIR
// 指向 /tmp 副本，不写仓库 data/；不接真实机器/SSH/kubeconfig/凭据）。
//
// 用法（由 run-b-acceptance.sh 引导）：
//   TF_BASE=http://localhost:18080 V21_JWT_SECRET=... V21_ADMIN_PASS=... node qa/v2.1/scripts/b-http-acceptance.mjs
// 环境：
//   TF_BASE            隔离服务器地址（默认 http://localhost:18080）
//   V21_JWT_SECRET     与 isolated-server.sh 一致的 JWT 密钥（仅用于给测试主体签发令牌）
//   V21_ADMIN_PASS     bootstrap 管理员密码（用于真实 /api/v1/auth/login）
//   V21_EVIDENCE       证据输出路径（默认 qa/v2.1/evidence/acceptance/b-http-acceptance.json）
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const BASE = (process.env.TF_BASE || 'http://localhost:18080').replace(/\/+$/, '');
const JWT_SECRET = process.env.V21_JWT_SECRET || 'qa-v21-isolated-jwt-secret-0123456789abcdef';
const ADMIN_PASS = process.env.V21_ADMIN_PASS || 'bootstrap-pass-123456';
const EVIDENCE = resolve(process.env.V21_EVIDENCE || join(ROOT, 'qa/v2.1/evidence/acceptance/b-http-acceptance.json'));

const R = [];
const failures = [];
const skips = [];
const evidence = { centers: {}, factories: {}, deliveries: {}, nodes: {}, substitutes: {}, leases: {}, drafts: {}, grants: {} };

function ok(id, name, pass, detail = '') {
  R.push({ id, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${id} ${name}${detail ? ' | ' + detail : ''}`);
  if (!pass) failures.push({ id, name, detail });
}

let idemSeq = 0;
const nid = (p) => `qa-b-${p}-${Date.now().toString(36)}-${++idemSeq}`;

async function call(method, path, token, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (opts.idem) headers['Idempotency-Key'] = opts.idem;
  if (opts.ifMatch !== undefined) headers['If-Match'] = '"' + opts.ifMatch + '"';
  const res = await fetch(BASE + path, {
    method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text, requestId: res.headers.get('X-Request-Id') || '' };
}

const b64u = (s) => Buffer.from(s).toString('base64url');
function mint(sub, role) {
  const h = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64u(JSON.stringify({ sub, usr: sub, name: sub, role, avatar: '', iat: now, exp: now + 3600 }));
  const sig = createHmac('sha256', JWT_SECRET).update(h + '.' + p).digest('base64url');
  return h + '.' + p + '.' + sig;
}

// Seed a subject's membership + role grants through the real admin identity API
// (default deny: no grants => 403). Returns the minted subject token + grants.
async function ensureSubject(adminTok, subject, role, actions, { scope = { factoryId: 'factory-default' }, fields } = {}) {
  const m = await call('POST', '/api/v2/members', adminTok,
    { subject, department: 'dept-default', enabled: true, reason: 'QA B 集成验收' },
    { idem: nid('mem-' + subject) });
  const created = [];
  for (const action of actions) {
    const body = { subject, department: 'dept-default', role, action, scope, effect: 'allow', reason: 'QA B 集成验收' };
    if (fields !== undefined) body.fields = fields;
    const g = await call('POST', '/api/v2/role-grants', adminTok, body, { idem: nid('grant-' + subject + '-' + action) });
    if (g.status === 201) created.push(g.json);
    else if (g.status !== 409) throw new Error(`grant ${subject}/${action}: ${g.status} ${g.text.slice(0, 200)}`);
  }
  return { token: mint(subject, role), grants: created, memberStatus: m.status };
}

function nodeSpec(nodeID, serial, machine, uuidPrefix, cards, extra = {}) {
  return {
    externalNodeId: nodeID, serialRef: serial, machine, cardCount: cards,
    deviceUuids: Array.from({ length: cards }, (_, i) => `${uuidPrefix}-${i + 1}`), ...extra,
  };
}

const main = async () => {
  // ---------- 0) admin 真实登录 ----------
  const login = await call('POST', '/api/v1/auth/login', null, { username: 'admin', password: ADMIN_PASS });
  ok('B-00.1', '管理员 /api/v1/auth/login 真实登录', login.status === 200 && !!login.json?.token,
    `status=${login.status} requestId=${login.requestId}`);
  if (login.status !== 200 || !login.json?.token) {
    throw new Error('admin login failed: ' + login.status + ' ' + login.text.slice(0, 200));
  }
  const adminTok = login.json.token;
  evidence.login = { status: login.status, role: login.json.user?.role, requestId: login.requestId };

  // ==================== V21-01 中心/工厂（幂等/无孤儿） ====================
  const centerBody = {
    code: 'hz-01', region: 'hangzhou', zone: 'hz-a', timezone: 'Asia/Shanghai',
    failureDomains: ['az-a'], providerRef: 'mock://p', networkProfileRef: 'net-a', reason: 'QA 登记中心',
  };
  const c1r = await call('POST', '/api/v2/compute-centers', adminTok, centerBody, { idem: nid('center-1') });
  const c1 = c1r.json || {};
  ok('B-01.1', '注册中心 → 201 草稿/未验证', c1r.status === 201 && c1.status === 'draft' && c1.connectionVerified === false,
    `status=${c1r.status} centerStatus=${c1.status} verified=${c1.connectionVerified} id=${c1.id}`);
  evidence.centers.c1 = { id: c1.id, status: c1.status, connectionVerified: c1.connectionVerified };

  // 重复 code → 409（不产生第二份）
  const dupCenter = await call('POST', '/api/v2/compute-centers', adminTok, centerBody, { idem: nid('center-dup') });
  ok('B-01.2', '重复中心编码 → 409 冲突', dupCenter.status === 409,
    `status=${dupCenter.status} code=${dupCenter.json?.code}`);

  // validate → active
  const val = await call('POST', `/api/v2/compute-centers/${c1.id}/validate`, adminTok,
    { verified: true, reason: '连接已验证' }, { idem: nid('validate-1') });
  ok('B-01.3', '校验中心 → active', val.status === 200 && val.json?.status === 'active',
    `status=${val.status} centerStatus=${val.json?.status}`);

  // 创建工厂：factory + pool 原子创建
  const f1Body = { name: '杭州一厂', centerId: c1.id, ownerId: 'qa-owner', timezone: 'Asia/Shanghai', reason: 'QA 建厂' };
  const f1r = await call('POST', '/api/v2/compute-factories', adminTok, f1Body, { idem: 'qa-b-factory-1' });
  const f1 = f1r.json?.factory || {};
  const p1 = f1r.json?.pool || {};
  ok('B-01.4', '创建工厂 → 201 同事务产出唯一池', f1r.status === 201 && !!f1.id && p1.factoryId === f1.id && !!p1.poolId,
    `status=${f1r.status} factoryId=${f1.id} poolId=${p1.poolId}`);
  evidence.factories.f1 = { id: f1.id, poolId: p1.poolId };

  // 幂等重放（同 key 同体）→ 同工厂、无第二份（无孤儿）
  const f1Replay = await call('POST', '/api/v2/compute-factories', adminTok, f1Body, { idem: 'qa-b-factory-1' });
  ok('B-01.5', '工厂创建幂等重放 → 同 ID 且不新增', f1Replay.status === 201 && f1Replay.json?.factory?.id === f1.id,
    `status=${f1Replay.status} replayId=${f1Replay.json?.factory?.id}`);

  // 同 key 不同体 → 409 IDEMPOTENCY_CONFLICT，且未落孤儿
  const f1Conflict = await call('POST', '/api/v2/compute-factories', adminTok,
    { ...f1Body, name: '杭州二厂（冲突）' }, { idem: 'qa-b-factory-1' });
  ok('B-01.6', '同幂等键不同参数 → 409 IDEMPOTENCY_CONFLICT', f1Conflict.status === 409 && /IDEMPOTENCY/i.test(f1Conflict.json?.code || ''),
    `status=${f1Conflict.status} code=${f1Conflict.json?.code}`);

  // 第二个工厂（同中心）与第二个中心（跨中心绑定用）
  const f2r = await call('POST', '/api/v2/compute-factories', adminTok,
    { name: '杭州二厂', centerId: c1.id, ownerId: 'qa-owner2', timezone: 'Asia/Shanghai', reason: 'QA 建厂二' },
    { idem: nid('factory-2') });
  const f2 = f2r.json?.factory || {};
  ok('B-01.7', '第二工厂创建 → 201', f2r.status === 201 && !!f2.id, `status=${f2r.status} factoryId=${f2.id}`);
  evidence.factories.f2 = { id: f2.id };

  const c2r = await call('POST', '/api/v2/compute-centers', adminTok,
    { code: 'hz-02', region: 'hangzhou', zone: 'hz-b', timezone: 'Asia/Shanghai', reason: 'QA 第二中心' },
    { idem: nid('center-2') });
  const c2 = c2r.json || {};
  // 中心列表：只有两份中心（无孤儿）；中心1 工厂列表 = F1/F2（无重复）
  const c1Facs = await call('GET', `/api/v2/compute-centers/${c1.id}/factories`, adminTok, undefined);
  const c1FacIds = (c1Facs.json?.items || []).map(x => x.id).sort();
  ok('B-01.8', '无孤儿：同键冲突/重放后中心1仅 F1/F2', c1Facs.status === 200 && c1FacIds.length === 2 && c1FacIds.includes(f1.id) && c1FacIds.includes(f2.id),
    `status=${c1Facs.status} factories=${c1FacIds.join(',')}`);
  evidence.factories.c1Factories = c1FacIds;

  // 归档仍有活跃工厂的中心 → 409
  const arch = await call('POST', `/api/v2/compute-centers/${c1.id}/archive`, adminTok,
    { reason: 'QA 归档尝试' }, { idem: nid('archive-1') });
  ok('B-01.9', '有活跃工厂时归档中心 → 409 阻断', arch.status === 409,
    `status=${arch.status} code=${arch.json?.code}`);

  // ==================== V21-02(B) 跨中心/跨厂/权限/字段裁剪 ====================
  // 跨中心绑定已归属工厂 → 409（不复制）
  const crossBind = await call('POST', `/api/v2/compute-centers/${c2.id}/bind-factory`, adminTok,
    { factoryId: f1.id, reason: '跨中心绑定' }, { idem: nid('bind-x') });
  ok('B-02.1', '跨中心绑定已归属工厂 → 409', crossBind.status === 409,
    `status=${crossBind.status} code=${crossBind.json?.code}`);

  // 同中心重复绑定已归属工厂 → 200 幂等且不复制（中心1 工厂数保持 2）
  const rebind = await call('POST', `/api/v2/compute-centers/${c1.id}/bind-factory`, adminTok,
    { factoryId: f2.id, reason: '同中心重复绑定' }, { idem: nid('rebind') });
  const c1Facs2 = await call('GET', `/api/v2/compute-centers/${c1.id}/factories`, adminTok, undefined);
  const c1FacIds2 = (c1Facs2.json?.items || []).map(x => x.id).sort();
  ok('B-02.2', '同中心重复绑定幂等且不复制（2 家）',
    rebind.status === 200 && c1FacIds2.length === 2 && c1FacIds2.includes(f1.id) && c1FacIds2.includes(f2.id),
    `rebind=${rebind.status} factories=${c1FacIds2.length}:${c1FacIds2.join(',')}`);
  // D-B-03 修复后：空库下 factory-default 物化为库存实体（唯一池 + 归属）→ 绑定成功 200；
  // 真正不存在的工厂仍 404（无臆造实体）。
  const bindDefault = await call('POST', `/api/v2/compute-centers/${c1.id}/bind-factory`, adminTok,
    { factoryId: 'factory-default', reason: '绑定默认工厂' }, { idem: nid('bind-default') });
  ok('B-02.2b', '绑定默认工厂 factory-default → 200（D-B-03 修复已物化）', bindDefault.status === 200,
    `status=${bindDefault.status} code=${bindDefault.json?.code}`);
  const bindGhost = await call('POST', `/api/v2/compute-centers/${c1.id}/bind-factory`, adminTok,
    { factoryId: 'factory-ghost', reason: '绑定不存在工厂' }, { idem: nid('bind-ghost') });
  ok('B-02.2c', '绑定不存在工厂 → 404（无臆造实体）', bindGhost.status === 404,
    `status=${bindGhost.status} code=${bindGhost.json?.code}`);

  // 主体：planner（demand.write/inventory.read）、ops（node.accept/node.release）、fields、stranger
  const planner = await ensureSubject(adminTok, 'qa-planner', 'planner',
    ['demand.write', 'inventory.read', 'placement.read', 'eligibility.read', 'capacity.read', 'plan.read', 'reservation.read', 'reservation.write', 'offer.read', 'demand.read']);
  const ops = await ensureSubject(adminTok, 'qa-ops', 'ops',
    ['node.accept', 'node.release', 'binding.manage', 'binding.read', 'placement.manage', 'placement.read', 'eligibility.read', 'line.read', 'routing.policy']);
  const fields = await ensureSubject(adminTok, 'qa-fields', 'planner',
    ['inventory.read'], { fields: ['rack'] });
  const stranger = { token: mint('qa-stranger', 'planner') };

  // 跨厂查询无授权 → 403（用 F1 作为无权限工厂）
  const crossNodes = await call('GET', `/api/v2/nodes?factoryId=${f1.id}`, planner.token, undefined);
  ok('B-02.3', '跨厂节点查询无授权 → 403', crossNodes.status === 403, `status=${crossNodes.status}`);
  const crossInv = await call('GET', `/api/v2/inventory?factoryId=${f1.id}`, planner.token, undefined);
  ok('B-02.4', '跨厂库存查询无授权 → 403', crossInv.status === 403, `status=${crossInv.status}`);
  const crossLeases = await call('GET', `/api/v2/node-leases?factoryId=${f1.id}`, planner.token, undefined);
  ok('B-02.5', '跨厂租约查询无授权 → 403', crossLeases.status === 403, `status=${crossLeases.status}`);

  // 本人授权工厂（factory-default）查询 → 200
  const ownNodes = await call('GET', '/api/v2/nodes?factoryId=factory-default', planner.token, undefined);
  ok('B-02.6', '授权工厂节点查询 → 200', ownNodes.status === 200 && Array.isArray(ownNodes.json?.items),
    `status=${ownNodes.status} items=${ownNodes.json?.items?.length ?? 'n/a'}`);
  const ownInv = await call('GET', '/api/v2/inventory?factoryId=factory-default', planner.token, undefined);
  ok('B-02.7', '授权工厂库存查询 → 200', ownInv.status === 200 && typeof ownInv.json?.onLeaseCards === 'number',
    `status=${ownInv.status}`);

  // 发现项（D-B-01 已修复）：页面实际请求 GET /api/v2/nodes 等不带 factoryId，
  // 后端现在缺省 factoryId 解析为 factory-default，与授权匹配 → 200。
  const noParamNodes = await call('GET', '/api/v2/nodes', planner.token, undefined);
  ok('B-FINDING.1', 'GET /api/v2/nodes 无 factoryId 可查询（页面实际调用形态）', noParamNodes.status === 200,
    `status=${noParamNodes.status} code=${noParamNodes.json?.code} — D-B-01 已修复：缺省 factoryId 解析为默认工厂`);
  const noParamLeases = await call('GET', '/api/v2/node-leases', planner.token, undefined);
  ok('B-FINDING.2', 'GET /api/v2/node-leases 无 factoryId 可查询（页面实际调用形态）', noParamLeases.status === 200,
    `status=${noParamLeases.status} code=${noParamLeases.json?.code} — D-B-01 已修复`);
  const noParamInv = await call('GET', '/api/v2/inventory', planner.token, undefined);
  ok('B-FINDING.3', 'GET /api/v2/inventory 无 factoryId 可查询（页面实际调用形态）', noParamInv.status === 200,
    `status=${noParamInv.status} code=${noParamInv.json?.code} — D-B-01 已修复`);

  // 默认拒绝：无任何授权的陌生主体 → 403；无令牌 → 401
  const strangerCenters = await call('GET', '/api/v2/compute-centers', stranger.token, undefined);
  const anonCenters = await call('GET', '/api/v2/compute-centers', '', undefined);
  ok('B-02.8', '默认拒绝：无授权主体 403 / 匿名 401', strangerCenters.status === 403 && anonCenters.status === 401,
    `stranger=${strangerCenters.status} anon=${anonCenters.status}`);
  const strangerNodes = await call('GET', '/api/v2/nodes?factoryId=factory-default', stranger.token, undefined);
  ok('B-02.9', '默认拒绝：无授权读节点 403', strangerNodes.status === 403, `status=${strangerNodes.status}`);

  // ==================== V21-03 分批交付/重复序列号/重复卡/差异机 ====================
  const d1Body = {
    factoryId: 'factory-default', externalId: 'QA-EXT-001', providerId: 'prov-qa',
    centerId: c1.id, machine: 'H800-8', totalCards: 16,
    billFrom: '2027-01-01T00:00:00Z', billTo: '2027-12-31T00:00:00Z', reason: 'QA 交付批次',
  };
  const d1r = await call('POST', '/api/v2/deliveries', planner.token, d1Body, { idem: nid('dlv-1') });
  const d1 = d1r.json || {};
  ok('B-03.1', '登记交付批次（数量先到）→ 201 pending', d1r.status === 201 && d1.pending === true,
    `status=${d1r.status} id=${d1.id} pending=${d1.pending}`);
  evidence.deliveries.d1 = { id: d1.id };

  // 重复外部批次号 → 409（重复隔离）
  const d1Dup = await call('POST', '/api/v2/deliveries', planner.token, d1Body, { idem: nid('dlv-dup') });
  ok('B-03.2', '重复外部批次号 → 409', d1Dup.status === 409, `status=${d1Dup.status} code=${d1Dup.json?.code}`);

  // 整机部分验收：2 台有效 + 重复序列号 + 重复卡 UUID + 差异机
  const valid1 = nodeSpec('n1', 'SN-QA-1', 'H800-8', 'QU1', 8, { rack: 'A-01', managementAddr: '10.0.0.11' });
  const valid2 = nodeSpec('n2', 'SN-QA-2', 'H800-8', 'QU2', 8, { rack: 'A-02', managementAddr: '10.0.0.12' });
  const dupSerial = nodeSpec('n3', 'SN-QA-1', 'H800-8', 'QU3', 8); // 重复序列号
  const dupDevice = nodeSpec('n4', 'SN-QA-4', 'H800-8', 'QU1', 8); // 复用 QU1-1 重复卡
  const divergent = nodeSpec('n5', 'SN-QA-5', 'A100-8', 'QU5', 8); // 机型与批次不符
  const acc = await call('POST', `/api/v2/deliveries/${d1.id}/accept-nodes`, ops.token,
    { nodes: [valid1, valid2, dupSerial, dupDevice, divergent], reason: '整机部分验收' },
    { idem: nid('accept-1') });
  const ar = acc.json || {};
  const kinds = {};
  for (const e of ar.exceptions || []) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
  ok('B-03.3', '整机部分验收：接受 2 台/16 卡', acc.status === 200 && ar.acceptedNodes?.length === 2 && ar.acceptedCards === 16,
    `status=${acc.status} acceptedNodes=${ar.acceptedNodes?.length} acceptedCards=${ar.acceptedCards}`);
  ok('B-03.4', '异常清单：重复序列号/重复卡/差异机', (kinds.duplicate_serial || 0) >= 1 && (kinds.duplicate_device || 0) >= 1 && (kinds.divergent_machine || 0) >= 1,
    `kinds=${JSON.stringify(kinds)}`);
  evidence.deliveries.accept1 = { acceptedNodes: ar.acceptedNodes, acceptedCards: ar.acceptedCards, exceptions: kinds };

  // 无重复卡：节点数与每节点设备唯一
  const nodesAfter = await call('GET', '/api/v2/nodes?factoryId=factory-default', planner.token, undefined);
  const nodeItems = nodesAfter.json?.items || [];
  const seenUuid = new Map();
  for (const n of nodeItems) {
    const nd = await call('GET', `/api/v2/nodes/${n.id}`, planner.token, undefined);
    for (const d of nd.json?.devices || []) {
      seenUuid.set(d.deviceUuid, (seenUuid.get(d.deviceUuid) || 0) + 1);
    }
  }
  const dupUuids = [...seenUuid.entries()].filter(([, c]) => c > 1).map(([u]) => u);
  ok('B-03.5', '重复卡隔离：入库设备 UUID 无重复且仅 2 节点', nodeItems.length === 2 && dupUuids.length === 0,
    `nodes=${nodeItems.length} devices=${seenUuid.size} dupUuids=${dupUuids.length}`);
  evidence.nodes.accepted = nodeItems.map(n => ({ id: n.id, serialRef: n.serialRef, leaseStatus: n.leaseStatus, rack: n.rack, managementAddr: n.managementAddr }));

  // 清单数量与批次总数不符 → CountMismatch + Blocked + 单条异常
  const d2r = await call('POST', '/api/v2/deliveries', planner.token,
    { factoryId: 'factory-default', externalId: 'QA-EXT-002', providerId: 'prov-qa', centerId: c1.id, machine: 'H800-8', totalCards: 16, reason: 'QA 差额批次' },
    { idem: nid('dlv-2') });
  const d2 = d2r.json || {};
  const acc2 = await call('POST', `/api/v2/deliveries/${d2.id}/accept-nodes`, ops.token,
    { nodes: [nodeSpec('m1', 'SN-QA-M1', 'H800-8', 'QM1', 8)], reason: '部分验收（数量不符）' },
    { idem: nid('accept-2') });
  const ar2 = acc2.json || {};
  const hasMismatch = (ar2.exceptions || []).some(e => e.kind === 'count_mismatch');
  ok('B-03.6', '清单/批次数量不符 → 单列 count_mismatch 且阻断', acc2.status === 200 && ar2.countMismatch === true && ar2.blocked === true && hasMismatch,
    `status=${acc2.status} countMismatch=${ar2.countMismatch} blocked=${ar2.blocked} mismatchListed=${hasMismatch}`);
  evidence.deliveries.accept2 = { countMismatch: ar2.countMismatch, blocked: ar2.blocked, exceptions: (ar2.exceptions || []).map(e => e.kind) };

  // 跨批次重复序列号 → 异常隔离
  const accDupSerial = await call('POST', `/api/v2/deliveries/${d2.id}/accept-nodes`, ops.token,
    { nodes: [nodeSpec('m2', 'SN-QA-1', 'H800-8', 'QM2', 8)], reason: '跨批次重复序列号' },
    { idem: nid('accept-dup-serial') });
  const kinds3 = {};
  for (const e of accDupSerial.json?.exceptions || []) kinds3[e.kind] = (kinds3[e.kind] || 0) + 1;
  ok('B-03.7', '跨批次重复序列号再次隔离', (kinds3.duplicate_serial || 0) >= 1,
    `status=${accDupSerial.status} kinds=${JSON.stringify(kinds3)}`);

  // 字段裁剪：仅有 inventory.read(fields=[rack]) 的主体
  const nodeA = nodeItems[0];
  const detailFields = await call('GET', `/api/v2/nodes/${nodeA.id}`, fields.token, undefined);
  const djson = detailFields.json || {};
  ok('B-02.10', '字段裁剪：授权 rack 可见、managementAddr 隐藏',
    detailFields.status === 200 && djson.rack === 'A-01' && djson.managementAddr === undefined,
    `status=${detailFields.status} rack=${djson.rack ?? 'nil'} managementAddr=${djson.managementAddr === undefined ? 'hidden' : 'LEAKED'}`);

  // 撤销授权即失效：撤销 qa-planner 的 inventory.read 后重放同查询 → 403
  const grantsList = await call('GET', '/api/v2/role-grants?limit=100&subject=qa-planner', adminTok, undefined);
  const invGrant = (grantsList.json?.items || []).find(g => g.action === 'inventory.read' && !g.revoked);
  let revokeStatus = 0;
  if (invGrant) {
    const rev = await call('DELETE', `/api/v2/role-grants/${invGrant.id}`, adminTok,
      { reason: 'QA 撤销验证' }, { idem: nid('revoke'), ifMatch: invGrant.revision });
    revokeStatus = rev.status;
  }
  const afterRevokeNodes = await call('GET', '/api/v2/nodes?factoryId=factory-default', planner.token, undefined);
  const afterRevokeInv = await call('GET', '/api/v2/inventory?factoryId=factory-default', planner.token, undefined);
  ok('B-02.11', '撤销授权后重放查询 → 403（立即失效）',
    revokeStatus === 200 && afterRevokeNodes.status === 403 && afterRevokeInv.status === 403,
    `revoke=${revokeStatus} nodes=${afterRevokeNodes.status} inventory=${afterRevokeInv.status}`);

  // 恢复 planner 读权限（供后续检查/证据读取）
  await call('POST', '/api/v2/role-grants', adminTok,
    { subject: 'qa-planner', department: 'dept-default', role: 'planner', action: 'inventory.read', scope: { factoryId: 'factory-default' }, effect: 'allow', reason: 'QA 恢复读权限' },
    { idem: nid('regrant-inv') });

  // 发现项：身份 API 仅允许默认工厂作用域（新建工厂 F1 无法通过真实 API 授权读取）
  // backend/internal/identity/handlers_write.go:490-492
  const newFactoryGrant = await call('POST', '/api/v2/role-grants', adminTok,
    { subject: 'qa-planner', department: 'dept-default', role: 'planner', action: 'inventory.read', scope: { factoryId: f1.id }, effect: 'allow', reason: 'QA 新工厂作用域授权' },
    { idem: nid('grant-newfactory') });
  ok('B-FINDING.4', '新建工厂可经身份 API 授予工厂作用域读权限（scope.factoryId=F1）', newFactoryGrant.status === 201,
    `status=${newFactoryGrant.status} msg=${newFactoryGrant.json?.message || ''} — D-B-01b 已修复：新工厂作用域可授权`);
  evidence.grants.newFactoryScope = { status: newFactoryGrant.status, message: newFactoryGrant.json?.message };

  // ==================== V21-04(B) 计划外替代机型 ====================
  const d3r = await call('POST', '/api/v2/deliveries', planner.token,
    { factoryId: 'factory-default', externalId: 'QA-EXT-SUB', providerId: 'prov-qa', centerId: c1.id, machine: 'H800-8', totalCards: 8, reason: 'QA 替代机型批次' },
    { idem: nid('dlv-sub') });
  const d3 = d3r.json || {};

  const sub1 = await call('POST', '/api/v2/substitutes', planner.token,
    { deliveryId: d3.id, machine: 'B200-8', confirmed: false, reason: '未确认' }, { idem: nid('sub-1') });
  ok('B-04.1', '未确认替代机 → 不替换（not_confirmed）',
    sub1.status === 200 && sub1.json?.replaced === false && sub1.json?.disposition === 'not_confirmed',
    `status=${sub1.status} disposition=${sub1.json?.disposition} replaced=${sub1.json?.replaced}`);

  const sub2 = await call('POST', '/api/v2/substitutes', planner.token,
    { deliveryId: d3.id, machine: 'B200-8', confirmed: true, certified: false, reason: '仅确认未认证' }, { idem: nid('sub-2') });
  ok('B-04.2', '已确认未认证 → 仅试租组（trial_only）',
    sub2.status === 200 && sub2.json?.replaced === false && sub2.json?.trialOnly === true && sub2.json?.disposition === 'trial_only',
    `status=${sub2.status} disposition=${sub2.json?.disposition} trialOnly=${sub2.json?.trialOnly}`);

  const sub3 = await call('POST', '/api/v2/substitutes', planner.token,
    { deliveryId: d3.id, machine: 'B200-8', confirmed: true, certified: true, recomputedDate: '2027-02-01T00:00:00Z', recomputedCost: '1200.00', reason: '认证后重算' },
    { idem: nid('sub-3') });
  ok('B-04.3', '认证后 → 重算交期/成本并替换（certified_recomputed）',
    sub3.status === 200 && sub3.json?.replaced === true && sub3.json?.disposition === 'certified_recomputed' &&
    sub3.json?.recomputedDate === '2027-02-01T00:00:00Z' && sub3.json?.recomputedCost === '1200.00',
    `status=${sub3.status} disposition=${sub3.json?.disposition} date=${sub3.json?.recomputedDate} cost=${sub3.json?.recomputedCost}`);
  evidence.substitutes = { r1: sub1.json, r2: sub2.json, r3: sub3.json };

  // ==================== V21-20(B) 退租回执超时/重复 ====================
  const returnNode = nodeA.id;
  const ret1 = await call('POST', '/api/v2/node-leases/return', ops.token,
    { nodeIds: [returnNode], releaseReceipt: '', reason: '回执超时' }, { idem: nid('ret-1') });
  ok('B-20.1', '退租回执超时 → 待核对（reconcile=1, effective=0）',
    ret1.status === 200 && ret1.json?.reconcile?.length === 1 && ret1.json?.effective?.length === 0,
    `status=${ret1.status} reconcile=${ret1.json?.reconcile?.length} effective=${ret1.json?.effective?.length}`);
  const nodeDisputed = await call('GET', `/api/v2/nodes/${returnNode}`, planner.token, undefined);
  ok('B-20.2', '回执超时后节点租约状态 = disputed（不复用）',
    nodeDisputed.status === 200 && nodeDisputed.json?.node?.leaseStatus === 'disputed',
    `leaseStatus=${nodeDisputed.json?.node?.leaseStatus}`);

  const ret2 = await call('POST', '/api/v2/node-leases/return', ops.token,
    { nodeIds: [returnNode], releaseReceipt: 'RCPT-QA-1', reason: '回执到达' }, { idem: nid('ret-2') });
  ok('B-20.3', '回执到达 → 只生效一次（effective=1）',
    ret2.status === 200 && ret2.json?.effective?.length === 1,
    `status=${ret2.status} effective=${ret2.json?.effective?.length}`);

  const ret3 = await call('POST', '/api/v2/node-leases/return', ops.token,
    { nodeIds: [returnNode], releaseReceipt: 'RCPT-QA-1', reason: '重复回执' }, { idem: nid('ret-3') });
  ok('B-20.4', '重复回执 → 拒绝（duplicates=1, effective=0）',
    ret3.status === 200 && ret3.json?.duplicates?.length === 1 && ret3.json?.effective?.length === 0,
    `status=${ret3.status} duplicates=${ret3.json?.duplicates?.length} effective=${ret3.json?.effective?.length}`);

  const leaseList = await call('GET', '/api/v2/node-leases?factoryId=factory-default', planner.token, undefined);
  const retLease = (leaseList.json?.items || []).find(l => l.nodeId === returnNode && l.status === 'returned' && l.releaseReceipt === 'RCPT-QA-1');
  ok('B-20.5', '已退租租约保留回执可查询（账期可核对）', leaseList.status === 200 && !!retLease,
    `status=${leaseList.status} lease=${retLease ? retLease.id : 'missing'}`);
  evidence.leases = { ret1: ret1.json, ret2: ret2.json, ret3: ret3.json, returnedLease: retLease || null };

  // ==================== build-drafts 投建草稿（前两步） ====================
  const draftBody = { factoryId: 'factory-default', step: 'center_factory', centerId: c1.id, reason: 'QA 草稿第一步' };
  const dr = await call('POST', '/api/v2/build-drafts', adminTok, draftBody, { idem: nid('draft-1') });
  const draft = dr.json || {};
  ok('B-01.10', '创建投建草稿（第一步）→ 201', dr.status === 201 && !!draft.id && draft.step === 'center_factory',
    `status=${dr.status} id=${draft.id} step=${draft.step}`);

  const dget = await call('GET', `/api/v2/build-drafts/${draft.id}?factoryId=factory-default`, adminTok, undefined);
  ok('B-01.11', '恢复草稿 → permissionOk=true，无过期引用',
    dget.status === 200 && dget.json?.permissionOk === true && Array.isArray(dget.json?.staleRevisions) && dget.json.staleRevisions.length === 0,
    `status=${dget.status} permissionOk=${dget.json?.permissionOk} stale=${JSON.stringify(dget.json?.staleRevisions)}`);

  const dpatch = await call('PATCH', `/api/v2/build-drafts/${draft.id}?factoryId=factory-default`, adminTok,
    { factoryId: 'factory-default', step: 'node_delivery', deliveryId: d1.id, nodeIds: nodeItems.map(n => n.id), reason: 'QA 草稿第二步' },
    { idem: nid('draft-patch'), ifMatch: draft.revision });
  ok('B-01.12', '推进草稿到第二步（node_delivery）→ 200 revision=2',
    dpatch.status === 200 && dpatch.json?.step === 'node_delivery' && dpatch.json?.revision === 2,
    `status=${dpatch.status} step=${dpatch.json?.step} revision=${dpatch.json?.revision}`);

  const dcred = await call('POST', '/api/v2/build-drafts', adminTok,
    { factoryId: 'factory-default', step: 'center_factory', centerId: c1.id, kubeconfig: 'secret', reason: '禁止凭据' },
    { idem: nid('draft-cred') });
  ok('B-01.13', '草稿含凭据字段 → 422 拒绝', dcred.status === 422, `status=${dcred.status} code=${dcred.json?.code}`);

  const draftForOps = await call('GET', `/api/v2/build-drafts/${draft.id}?factoryId=factory-default`, ops.token, undefined);
  ok('B-01.14', '无 build.read 权限主体读取草稿 → 403（默认拒绝）', draftForOps.status === 403, `status=${draftForOps.status}`);
  evidence.drafts = { draftId: draft.id, step2: { status: dpatch.status, revision: dpatch.json?.revision }, credentialRejected: dcred.status };

  // ==================== 汇总 ====================
  const pass = R.filter(r => r.pass).length;
  const fail = R.filter(r => !r.pass).length;
  const out = {
    generatedAt: new Date().toISOString(),
    env: { base: BASE, node: process.version, platform: process.platform, isolated: true },
    fixture: '隔离 server 空库 + 经 admin 真实身份 API 建主体/授权（factory-default 作用域）+ 真实中心/工厂/交付/节点 HTTP 夹具',
    label: 'HTTP 调用 + 模拟器断言（D3）',
    summary: { total: R.length, pass, fail, skip: skips.length },
    results: R,
    failures,
    skips,
    evidence,
  };
  mkdirSync(dirname(EVIDENCE), { recursive: true });
  writeFileSync(EVIDENCE, JSON.stringify(out, null, 2));
  console.log(`\n结果: ${pass}/${R.length} 通过, ${fail} 失败, ${skips.length} 跳过; 证据 ${EVIDENCE}`);
  process.exit(fail === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error('B HTTP 验收异常:', e && e.stack || e);
  process.exit(2);
});