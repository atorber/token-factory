import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store, parseMs, type Center, type Factory, type V3State } from '../../mock';
import { Icon } from '../../components/Icon';
import {
  AlertBar, ConfirmDialog, EmptyState, FilterBar, KeyValue, Modal, PageHeader, Tabs, Tag,
} from '../../shell/ui';
import { fmtRmbInt } from '../../format';
import {
  ErrorLines, ModelPreviewPanel, useActionLock, fmtTime, leaseInfo, reclaimBlockers, shortDate,
  nodeOwnership,
} from './shared';

interface NodeDraftRow {
  key: string;
  name: string;
  ip: string;
  vendor: string;
  model: string;
  cards: string;
  hourlyRate: string;
  leaseStart: string;
  leaseEnd: string;
}

type DialogError = string;

let rowSeq = 0;
function nextRowKey(): string {
  rowSeq += 1;
  return `row-${rowSeq}`;
}

function blankRow(): NodeDraftRow {
  return {
    key: nextRowKey(),
    name: '',
    ip: '',
    vendor: '',
    model: '',
    cards: '',
    hourlyRate: '',
    leaseStart: '2026-12-01',
    leaseEnd: '2027-12-31',
  };
}

function sampleRows(): NodeDraftRow[] {
  const mk = (name: string, ip: string, vendor: string, model: string, cards: number, rate: number): NodeDraftRow => ({
    key: nextRowKey(),
    name,
    ip,
    vendor,
    model,
    cards: String(cards),
    hourlyRate: String(rate),
    leaseStart: '2026-12-01',
    leaseEnd: '2027-12-31',
  });
  return [
    mk('NV-01', '10.0.1.101', 'NVIDIA', 'H800', 8, 80),
    mk('NV-02', '10.0.1.102', 'NVIDIA', 'H800', 8, 80),
    mk('AS-01', '10.0.2.101', 'Ascend', '910B', 8, 50),
  ];
}

function centerStatusLabel(state: V3State, center: Center): { label: string; tone: 'info' | 'ok' | 'brand' | 'ghost' | 'warn' } {
  const nodes = state.nodes.filter((n) => n.centerId === center.id);
  const assigned = nodes.filter((n) => n.factoryId);
  if (!center.factoryId || !state.factory) return { label: '初始建设中', tone: 'info' };
  if (nodes.length === 0) return { label: '已建厂 · 待登记节点', tone: 'ok' };
  if (assigned.length === 0) return { label: '已建厂 · 节点未分配', tone: 'warn' };
  if (assigned.length === nodes.length) return { label: '运营中 · 节点已全部分配', tone: 'brand' };
  return { label: `已分配 ${assigned.length}/${nodes.length} 台`, tone: 'ok' };
}

export default function P02Page({ navigate, notify, query }: PageProps) {
  const { state, actions } = useV3Store();
  const nodes = state.nodes;
  const centers = state.centers;

  const initialCenterId = useMemo(() => {
    const qid = query.get('id');
    if (qid && centers.some((c) => c.id === qid)) return qid;
    return centers[0]?.id || '';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [selectedCenterId, setSelectedCenterId] = useState<string>(initialCenterId);
  const [tab, setTab] = useState<string>(query.get('tab') || 'nodes');
  const [centerQuery, setCenterQuery] = useState('');

  // 节点筛选
  const [search, setSearch] = useState('');
  const [vendorFilter, setVendorFilter] = useState('all');
  const [modelFilter, setModelFilter] = useState('all');
  const [allocFilter, setAllocFilter] = useState('all');
  const [healthFilter, setHealthFilter] = useState('all');
  const [highlightId, setHighlightId] = useState('');

  // 选择与动作
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [allocOpen, setAllocOpen] = useState(false);
  const [reclaimOpen, setReclaimOpen] = useState(false);
  const [dialogError, setDialogError] = useState<DialogError>('');
  const [lastSuccess, setLastSuccess] = useState('');
  const { locked, run } = useActionLock();

  // 弹窗
  const [centerModalOpen, setCenterModalOpen] = useState(false);
  const [factoryModalOpen, setFactoryModalOpen] = useState(false);
  const [nodeModalOpen, setNodeModalOpen] = useState(false);

  // 中心表单
  const [cName, setCName] = useState('');
  const [cCode, setCCode] = useState('');
  const [cRegion, setCRegion] = useState('');
  const [cRoom, setCRoom] = useState('');
  const [cOperator, setCOperator] = useState('');
  const [cError, setCError] = useState('');

  // 工厂表单
  const [fName, setFName] = useState('');
  const [fCode, setFCode] = useState('');
  const [fCenterId, setFCenterId] = useState('');
  const [fOwner, setFOwner] = useState('');
  const [fGateway, setFGateway] = useState('');
  const [fError, setFError] = useState('');

  // 节点批登记表单
  const [rows, setRows] = useState<NodeDraftRow[]>([blankRow()]);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [duplicateNames, setDuplicateNames] = useState<Record<string, string>>({});
  const [nodeModalError, setNodeModalError] = useState('');

  // 查询同步（同一页面 query 变化时）
  useEffect(() => {
    const qid = query.get('id');
    if (qid && centers.some((c) => c.id === qid) && qid !== selectedCenterId) setSelectedCenterId(qid);
    const qtab = query.get('tab');
    if (qtab && qtab !== tab) setTab(qtab);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString()]);

  // 自动选择中心
  useEffect(() => {
    if (centers.length === 0) {
      if (selectedCenterId) setSelectedCenterId('');
      return;
    }
    if (!centers.some((c) => c.id === selectedCenterId)) setSelectedCenterId(centers[0].id);
  }, [centers, selectedCenterId]);

  // 选择集清理（节点被移除/重置时）
  const selectedCenter = centers.find((c) => c.id === selectedCenterId) || null;
  const centerNodes = useMemo(
    () => (selectedCenter ? nodes.filter((n) => n.centerId === selectedCenter.id) : []),
    [nodes, selectedCenter],
  );

  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => nodes.some((n) => n.id === id)));
  }, [nodes]);

  // 通过时间清理高亮
  useEffect(() => {
    if (!highlightId) return;
    const t = window.setTimeout(() => setHighlightId(''), 4000);
    return () => window.clearTimeout(t);
  }, [highlightId]);

  const filteredCenters = useMemo(() => {
    const q = centerQuery.trim().toLowerCase();
    if (!q) return centers;
    return centers.filter((c) =>
      [c.name, c.code, c.region, c.room, c.operator].some((v) => (v || '').toLowerCase().includes(q)));
  }, [centers, centerQuery]);

  const vendors = useMemo(() => [...new Set(state.deviceCatalog.map((d) => d.vendor))], [state.deviceCatalog]);
  const models = useMemo(() => [...new Set(state.deviceCatalog.map((d) => d.model))], [state.deviceCatalog]);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return centerNodes.filter((n) => {
      if (q && !n.name.toLowerCase().includes(q) && !n.ip.toLowerCase().includes(q)) return false;
      if (vendorFilter !== 'all' && n.vendor !== vendorFilter) return false;
      if (modelFilter !== 'all' && n.model !== modelFilter) return false;
      if (allocFilter === 'unassigned' && n.factoryId) return false;
      if (allocFilter === 'assigned' && !n.factoryId) return false;
      if (healthFilter === 'healthy' && (n.health !== 'healthy' || n.fault || n.isolated)) return false;
      if (healthFilter === 'fault' && n.health !== 'fault' && !n.fault) return false;
      if (healthFilter === 'isolated' && !n.isolated) return false;
      return true;
    });
  }, [centerNodes, search, vendorFilter, modelFilter, allocFilter, healthFilter]);

  const selectedNodes = useMemo(() => nodes.filter((n) => selectedIds.includes(n.id)), [nodes, selectedIds]);
  const selectedAllocated = selectedNodes.filter((n) => !!n.factoryId);
  const selectedUnallocated = selectedNodes.filter((n) => !n.factoryId);
  const selectedCards = selectedNodes.reduce((a, n) => a + n.cards, 0);

  const centerStats = useMemo(() => {
    const list = centerNodes;
    const assigned = list.filter((n) => n.factoryId);
    return {
      total: list.length,
      cards: list.reduce((a, n) => a + n.cards, 0),
      assigned: assigned.length,
      assignedCards: assigned.reduce((a, n) => a + n.cards, 0),
      unassigned: list.length - assigned.length,
      unassignedCards: list.reduce((a, n) => a + (n.factoryId ? 0 : n.cards), 0),
    };
  }, [centerNodes]);

  const allocationStatusText = (() => {
    if (centerStats.total === 0) return { text: '暂无节点', tone: 'ghost' as const };
    if (centerStats.assigned === 0) return { text: '全部未分配', tone: 'warn' as const };
    if (centerStats.assigned === centerStats.total) return { text: `全部已分配（${centerStats.assigned} 台）`, tone: 'ok' as const };
    return { text: `已分配 ${centerStats.assigned} 台 / 未分配 ${centerStats.unassigned} 台`, tone: 'info' as const };
  })();

  const historyEntries = useMemo(() => {
    const list = centerNodes.flatMap((n) => n.history.map((h) => ({ ...h, nodeName: n.name, nodeId: n.id })));
    return list.sort((a, b) => parseMs(b.at) - parseMs(a.at));
  }, [centerNodes]);

  /* ---------- 登记中心 ---------- */

  const openCenterModal = () => {
    setCName(''); setCCode(''); setCRegion(''); setCRoom(''); setCOperator(''); setCError('');
    setCenterModalOpen(true);
  };

  const fillCenterSample = () => {
    const ex = state.formExamples.center as Record<string, string>;
    setCName(String(ex.name || '杭州算力中心'));
    setCCode(String(ex.code || 'DC01'));
    setCRegion(String(ex.region || '华东 · 杭州'));
    setCRoom(String(ex.room || '滨江机房 A'));
    setCOperator(String(ex.operator || '杭州算力运营有限公司'));
    setCError('');
  };

  const submitCenter = () => {
    setCError('');
    const name = cName.trim();
    if (!name) { setCError('请填写中心名称'); return; }
    const code = cCode.trim();
    if (code && (centers.some((c) => c.code === code || c.id === code))) {
      setCError(`中心编码 ${code} 已存在，请更换编码`);
      return;
    }
    if (centers.some((c) => c.name === name)) {
      setCError(`中心名称「${name}」已存在`);
      return;
    }
    const res = actions.registerCenter({ name, code: code || undefined, region: cRegion, room: cRoom, operator: cOperator });
    if (!res.ok) {
      setCError(res.error || '登记中心失败');
      notify(res.error || '登记中心失败', 'err');
      return;
    }
    const center = res.data as Center;
    setCenterModalOpen(false);
    setSelectedCenterId(center.id);
    setTab('info');
    setLastSuccess(`已登记算力中心 ${center.code}（${center.name}）。下一步：新建工厂并登记节点。`);
    notify(`已登记算力中心 ${center.code}`, 'ok');
  };

  /* ---------- 建厂 ---------- */

  const openFactoryModal = () => {
    if (state.factory) {
      notify(`单厂模式已有工厂「${state.factory.name}」（${state.factory.id}），已进入工厂设置管理`, 'warn');
      navigate('/system/factory');
      return;
    }
    if (centers.length === 0) {
      setLastSuccess('请先登记算力中心，再新建工厂');
      openCenterModal();
      return;
    }
    const candidate = centers.find((c) => c.id === selectedCenterId && !c.factoryId)
      || centers.find((c) => !c.factoryId)
      || centers[0];
    const ex = state.formExamples.factory as Record<string, string>;
    setFName(String(ex.name || '杭州一厂'));
    setFCode(String(ex.code || 'F01'));
    setFCenterId(candidate?.id || '');
    setFOwner(String(ex.owner || '张明'));
    setFGateway(String(ex.gatewayUrl || 'mock://gateway/hangzhou-f01'));
    setFError('');
    setFactoryModalOpen(true);
  };

  const fillFactorySample = () => {
    const ex = state.formExamples.factory as Record<string, string>;
    setFName(String(ex.name || '杭州一厂'));
    setFCode(String(ex.code || 'F01'));
    if (!fCenterId || !centers.some((c) => c.id === fCenterId)) {
      const candidate = centers.find((c) => !c.factoryId) || centers[0];
      setFCenterId(candidate?.id || '');
    }
    setFOwner(String(ex.owner || '张明'));
    setFGateway(String(ex.gatewayUrl || 'mock://gateway/hangzhou-f01'));
  };

  const submitFactory = () => {
    setFError('');
    if (state.factory) {
      setFError(`已有工厂「${state.factory.name}」，单厂模式请进入工厂设置管理`);
      return;
    }
    const name = fName.trim();
    if (!name) { setFError('请填写工厂名称'); return; }
    if (!fCenterId) { setFError('请选择所属算力中心'); return; }
    const res = actions.createFactory({
      name,
      code: fCode.trim() || undefined,
      centerId: fCenterId,
      owner: fOwner.trim() || undefined,
      timezone: 'Asia/Shanghai',
      gatewayUrl: fGateway.trim() || undefined,
    });
    if (!res.ok) {
      setFError(res.error || '新建工厂失败');
      notify(res.error || '新建工厂失败', 'err');
      return;
    }
    const factory = res.data as Factory;
    setFactoryModalOpen(false);
    setSelectedCenterId(factory.centerId);
    setTab('factory');
    setLastSuccess(`已新建工厂 ${factory.code}（${factory.name}），生成唯一空池（节点数 0）。下一步：登记节点并分配给工厂。`);
    notify(`已新建工厂 ${factory.code}（${factory.name}）`, 'ok');
  };

  /* ---------- 登记节点 ---------- */

  const openNodeModal = () => {
    if (!selectedCenter) {
      notify('请先登记并选择算力中心，再登记节点', 'err');
      openCenterModal();
      return;
    }
    setRows([blankRow()]);
    setRowErrors({});
    setDuplicateNames({});
    setNodeModalError('');
    setNodeModalOpen(true);
  };

  const applySampleRows = () => {
    setRows(sampleRows());
    setRowErrors({});
    setDuplicateNames({});
    setNodeModalError('');
  };

  const updateRow = (key: string, patch: Partial<NodeDraftRow>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setRowErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const onModelChange = (key: string, value: string) => {
    if (!value) {
      updateRow(key, { vendor: '', model: '' });
      return;
    }
    const [vendor, model] = value.split('|');
    const spec = state.deviceCatalog.find((d) => d.vendor === vendor && d.model === model);
    updateRow(key, {
      vendor,
      model,
      cards: spec ? String(spec.cards) : '',
      hourlyRate: spec ? String(spec.hourlyRate) : '',
    });
  };

  const validateRows = (list: NodeDraftRow[]): { errors: Record<string, string>; duplicates: Record<string, string> } => {
    const errors: Record<string, string> = {};
    const duplicates: Record<string, string> = {};
    const seenNames = new Map<string, string>();
    const seenIps = new Map<string, string>();
    for (const r of list) {
      const name = r.name.trim();
      const ip = r.ip.trim();
      const msgs: string[] = [];
      if (!name) {
        msgs.push('缺少设备标识');
      } else {
        const orig = state.nodes.find((n) => n.name === name || n.id === name);
        if (orig) {
          msgs.push(`节点重号：${name} 已登记（原记录：IP ${orig.ip} · 中心 ${orig.centerId} · ${orig.factoryId ? `已分配 ${orig.factoryId}` : '未分配'}${orig.clusterId ? ` · 集群 ${orig.clusterId}` : ''}${orig.groupId ? ` · 组 ${orig.groupId}` : ''}）`);
          duplicates[r.key] = orig.id;
        } else if (seenNames.has(name)) {
          msgs.push(`节点重号：${name} 在本批次中重复（第 ${seenNames.get(name)} 行已填写）`);
        } else {
          seenNames.set(name, String(list.indexOf(r) + 1));
        }
      }
      if (!ip) {
        msgs.push(`节点 ${name || '（未命名）'} 缺少管理 IP`);
      } else {
        const dupIp = nodes.find((n) => n.ip === ip);
        if (dupIp) msgs.push(`管理 IP ${ip} 重复：已被节点 ${dupIp.name} 使用`);
        else if (seenIps.has(ip)) msgs.push(`管理 IP ${ip} 在本批次中重复（第 ${seenIps.get(ip)} 行已填写）`);
        else seenIps.set(ip, String(list.indexOf(r) + 1));
      }
      if (!r.model || !r.vendor) {
        msgs.push(`节点 ${name || '（未命名）'} 机型未选择或非法（须为机型字典中的厂商/型号）`);
      } else if (!state.deviceCatalog.some((d) => d.model === r.model && d.vendor === r.vendor)) {
        msgs.push(`节点 ${name || '（未命名）'} 机型 ${r.vendor} ${r.model} 不在机型字典中`);
      }
      const cards = Number(r.cards);
      if (!r.cards || !Number.isFinite(cards) || cards <= 0) msgs.push(`节点 ${name || '（未命名）'} 卡数无效`);
      const rate = Number(r.hourlyRate);
      if (!r.hourlyRate || !Number.isFinite(rate) || rate <= 0) msgs.push(`节点 ${name || '（未命名）'} 整机小时租金无效`);
      if (!r.leaseStart || !r.leaseEnd) {
        msgs.push(`节点 ${name || '（未命名）'} 缺少租期`);
      } else {
        const ls = parseMs(`${r.leaseStart}T00:00:00+08:00`);
        const le = parseMs(`${r.leaseEnd}T23:59:59+08:00`);
        if (!Number.isFinite(ls) || !Number.isFinite(le)) msgs.push(`节点 ${name || '（未命名）'} 租期格式非法（应为 YYYY-MM-DD）`);
        else if (le <= ls) msgs.push(`节点 ${name || '（未命名）'} 租期非法：结束日期须晚于开始日期`);
      }
      if (msgs.length) errors[r.key] = msgs.join('；');
    }
    return { errors, duplicates };
  };

  const locateExistingNode = (name: string) => {
    setNodeModalOpen(false);
    setTab('nodes');
    setSearch(name);
    setVendorFilter('all');
    setModelFilter('all');
    setAllocFilter('all');
    setHealthFilter('all');
    setHighlightId(name);
    notify(`已定位原记录 ${name}`, 'warn');
  };

  const submitNodes = () => {
    setNodeModalError('');
    if (!selectedCenter) { setNodeModalError('未选择算力中心'); return; }
    if (rows.length === 0) { setNodeModalError('请至少填写一台节点'); return; }
    const { errors, duplicates } = validateRows(rows);
    setRowErrors(errors);
    setDuplicateNames(duplicates);
    if (Object.keys(errors).length > 0) {
      setNodeModalError(`有 ${Object.keys(errors).length} 行校验失败，请按行内提示修正；整批不会部分写入。`);
      return;
    }
    const payload = rows.map((r) => ({
      name: r.name.trim(),
      ip: r.ip.trim(),
      vendor: r.vendor,
      model: r.model,
      cards: Number(r.cards),
      hourlyRate: Number(r.hourlyRate),
      leaseStart: r.leaseStart,
      leaseEnd: r.leaseEnd,
    }));
    const res = actions.registerNodes({ centerId: selectedCenter.id, nodes: payload });
    if (!res.ok) {
      const msg = res.error || '登记节点失败';
      setNodeModalError(msg);
      // 尝试按“第 N 行”回填行内错误
      const mapped: Record<string, string> = {};
      const partRe = /第 (\d+) 行\s*([^；;]+)/g;
      let m: RegExpExecArray | null = partRe.exec(msg);
      while (m) {
        const idx = Number(m[1]) - 1;
        if (rows[idx]) mapped[rows[idx].key] = m[2];
        m = partRe.exec(msg);
      }
      if (Object.keys(mapped).length) setRowErrors(mapped);
      notify(msg, 'err');
      return;
    }
    const created = (res.data as { created?: string[] })?.created || [];
    setNodeModalOpen(false);
    setLastSuccess(`已登记 ${created.length} 台节点到 ${selectedCenter.name}（${created.join('、')}）。下一步：勾选节点并分配给工厂。`);
    notify(`已登记 ${created.length} 台节点`, 'ok');
    setSearch('');
    setVendorFilter('all');
    setModelFilter('all');
    setAllocFilter('all');
    setHealthFilter('all');
    setTab('nodes');
  };

  /* ---------- 分配 / 回收 ---------- */

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllFiltered = () => {
    const ids = filteredNodes.map((n) => n.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedIds.includes(id));
    if (allSelected) setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
    else setSelectedIds((prev) => [...new Set([...prev, ...ids])]);
  };

  const openAllocate = () => {
    setDialogError('');
    if (!selectedNodes.length) return;
    setAllocOpen(true);
  };

  const openReclaim = () => {
    setDialogError('');
    if (!selectedNodes.length) return;
    setReclaimOpen(true);
  };

  const doAllocate = () => {
    run(() => {
      setDialogError('');
      const ids = selectedNodes.map((n) => n.id);
      const res = actions.allocateNodes({ nodeIds: ids, factoryId: state.factory?.id });
      if (!res.ok) {
        const msg = res.error || '分配节点失败';
        setDialogError(msg);
        notify(msg, 'err');
        return;
      }
      setAllocOpen(false);
      setSelectedIds([]);
      setLastSuccess(`已分配 ${ids.length} 台节点（${ids.join('、')}）至 ${state.factory?.name || '工厂'}；中心显示已分配，P03 算力池显示“可用未入群”。`);
      notify(`已分配 ${ids.length} 台节点至 ${state.factory?.name || '工厂'}（${ids.join('、')}）`, 'ok');
    });
  };

  const doReclaim = () => {
    run(() => {
      setDialogError('');
      const ids = selectedNodes.map((n) => n.id);
      const res = actions.reclaimNodes({ nodeIds: ids });
      if (!res.ok) {
        const msg = res.error || '回收节点失败';
        setDialogError(msg);
        notify(msg, 'err');
        return;
      }
      setReclaimOpen(false);
      setSelectedIds([]);
      setLastSuccess(`已回收 ${ids.length} 台节点（${ids.join('、')}）至中心未分配，已从 P03 工厂池退出。`);
      notify(`已回收 ${ids.length} 台节点至中心`, 'ok');
    });
  };

  /* ---------- 渲染辅助 ---------- */

  const renderInfoTab = (center: Center) => {
    const factory = state.factory && state.factory.centerId === center.id ? state.factory : null;
    return (
      <div>
        <div className="v3-grid-3 v3-mb-16">
          <div className="v3c-metric-card">
            <div className="v3-metric-label">节点数量</div>
            <div className="v3-metric-value">{centerStats.total} <small>台</small></div>
            <div className="v3-metric-sub">未分配 {centerStats.unassigned} 台 · 已分配 {centerStats.assigned} 台</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">加速卡总数</div>
            <div className="v3-metric-value">{centerStats.cards} <small>张</small></div>
            <div className="v3-metric-sub">已分配 {centerStats.assignedCards} 卡 · 未分配 {centerStats.unassignedCards} 卡</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">分配状态</div>
            <div className="v3-metric-value v3c-metric-text"><Tag tone={allocationStatusText.tone}>{allocationStatusText.text}</Tag></div>
            <div className="v3-metric-sub">{factory ? `所属工厂 ${factory.id} ${factory.name}` : '尚未建厂'}</div>
          </div>
        </div>

        {!factory && (
          <AlertBar tone="warn">
            <div className="v3-flex-between">
              <span>该中心尚未建厂：单厂模式下需先新建工厂，之后节点才能分配给工厂。</span>
              <button className="v3-btn primary sm" onClick={openFactoryModal}>新建工厂</button>
            </div>
          </AlertBar>
        )}
        {factory && centerStats.total === 0 && (
          <AlertBar tone="info">
            <div className="v3-flex-between">
              <span>工厂 {factory.code} 已建，生成唯一空池（节点数 0）。下一步：登记单台或批量节点。</span>
              <button className="v3-btn sm" onClick={openNodeModal}>登记节点</button>
            </div>
          </AlertBar>
        )}
        {factory && centerStats.total > 0 && centerStats.assigned === 0 && (
          <AlertBar tone="info">
            <div className="v3-flex-between">
              <span>已有 {centerStats.total} 台节点尚未分配。切换到“全部节点”勾选并分配给工厂。</span>
              <button className="v3-btn sm" onClick={() => setTab('nodes')}>前往全部节点</button>
            </div>
          </AlertBar>
        )}
        {factory && centerStats.assigned > 0 && (
          <AlertBar tone="ok">
            <div className="v3-flex-between">
              <span>中心已分配 {centerStats.assigned} 台 / {centerStats.assignedCards} 卡，工厂池 P03 按节点 ID 对账显示 {centerStats.assigned} 台；回收后节点从池退出并回到未分配。</span>
              <button className="v3-btn sm" onClick={() => navigate('/compute/pool')}>查看算力池 P03</button>
            </div>
          </AlertBar>
        )}

        <KeyValue
          cols={3}
          items={[
            { label: '中心名称', value: center.name },
            { label: '中心编码', value: <span className="v3-code">{center.code}</span> },
            { label: '地域', value: center.region || '待补充' },
            { label: '机房', value: center.room || '待补充' },
            { label: '运营方', value: center.operator || '—' },
            { label: '登记时间', value: fmtTime(center.createdAt) },
            { label: '所属工厂', value: factory ? `${factory.id} · ${factory.name}` : '未建厂' },
            { label: '工厂负责人', value: factory?.owner || '—' },
            { label: '统计时区 / 网关', value: factory ? `${factory.timezone} · ${factory.gatewayUrl}` : '—' },
          ]}
        />
      </div>
    );
  };

  const renderFactoryTab = (center: Center) => {
    const factory = state.factory && state.factory.centerId === center.id ? state.factory : null;
    if (!factory) {
      return (
        <EmptyState
          icon="factory"
          title="该中心尚未新建工厂"
          desc={<span>单厂模式：一个中心只能归属一个工厂。填写工厂名称、编码、负责人、统计时区（Asia/Shanghai）与网关地址后建厂；建厂后生成唯一空池（节点数 0）。</span>}
          action={<button className="v3-btn primary" onClick={openFactoryModal}>新建工厂</button>}
        />
      );
    }
    return (
      <div>
        <AlertBar tone="ok">
          <div className="v3-flex-between">
            <span>工厂 {factory.code} 已建立，工厂池当前 {centerStats.total} 台节点 / {centerStats.total ? centerStats.assigned : 0} 台已分配。</span>
            <div className="v3-btn-row">
              <button className="v3-btn sm" onClick={() => navigate('/system/factory')}>进入工厂设置 P18</button>
              <button className="v3-btn sm" onClick={() => navigate('/compute/pool')}>查看算力池 P03</button>
            </div>
          </div>
        </AlertBar>
        <KeyValue
          cols={3}
          items={[
            { label: '工厂名称', value: factory.name },
            { label: '工厂编码', value: <span className="v3-code">{factory.code}</span> },
            { label: '所属中心', value: `${center.code} · ${center.name}` },
            { label: '负责人', value: factory.owner || '—' },
            { label: '统计时区', value: factory.timezone },
            { label: '状态', value: factory.status === 'operating' ? '运营中' : '建设中' },
            { label: '统一网关地址', value: <span className="v3-mono">{factory.gatewayUrl}</span> },
            { label: '建厂时间', value: fmtTime(factory.createdAt) },
            { label: '最近更新', value: fmtTime(factory.updatedAt || factory.createdAt) },
          ]}
        />
        <div className="v3-help v3-mt-12">单厂模式：当前已有工厂 {state.factory?.code}，再次点击“建厂”将进入工厂设置管理（P18）。</div>
      </div>
    );
  };

  const renderNodesTab = () => {
    if (!selectedCenter) return null;
    return (
      <div>
        <div className="v3-grid-3 v3-mb-16">
          <div className="v3c-metric-card">
            <div className="v3-metric-label">节点数量</div>
            <div className="v3-metric-value">{centerStats.total} <small>台</small></div>
            <div className="v3-metric-sub">共 {centerStats.cards} 张加速卡</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">加速卡总数</div>
            <div className="v3-metric-value">{centerStats.cards} <small>张</small></div>
            <div className="v3-metric-sub">已分配 {centerStats.assignedCards} 卡</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">分配状态</div>
            <div className="v3-metric-value v3c-metric-text"><Tag tone={allocationStatusText.tone}>{allocationStatusText.text}</Tag></div>
            <div className="v3-metric-sub">{state.factory ? `目标工厂：${state.factory.code} ${state.factory.name}` : '尚未建厂，建厂后才能分配'}</div>
          </div>
        </div>

        {lastSuccess && (
          <AlertBar tone="ok">
            <div className="v3-flex-between">
              <span>{lastSuccess}</span>
              <div className="v3-btn-row">
                <button className="v3-btn sm" onClick={() => navigate('/compute/pool')}>查看算力池 P03</button>
                <button className="v3-btn ghost sm" onClick={() => setLastSuccess('')}>知道了</button>
              </div>
            </div>
          </AlertBar>
        )}

        <FilterBar
          actions={(
            <button
              className="v3-btn ghost sm"
              onClick={() => { setSearch(''); setVendorFilter('all'); setModelFilter('all'); setAllocFilter('all'); setHealthFilter('all'); }}
              disabled={!search && vendorFilter === 'all' && modelFilter === 'all' && allocFilter === 'all' && healthFilter === 'all'}
            >
              清除筛选
            </button>
          )}
        >
          <input
            className="v3-input"
            style={{ minWidth: 190 }}
            placeholder="搜索节点名称 / 管理 IP"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="搜索节点名称或管理 IP"
          />
          <select className="v3-select" value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)} aria-label="厂商筛选">
            <option value="all">厂商：全部</option>
            {vendors.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <select className="v3-select" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)} aria-label="型号筛选">
            <option value="all">型号：全部</option>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className="v3-select" value={allocFilter} onChange={(e) => setAllocFilter(e.target.value)} aria-label="分配状态筛选">
            <option value="all">分配状态：全部</option>
            <option value="unassigned">未分配</option>
            <option value="assigned">已分配</option>
          </select>
          <select className="v3-select" value={healthFilter} onChange={(e) => setHealthFilter(e.target.value)} aria-label="健康状态筛选">
            <option value="all">健康：全部</option>
            <option value="healthy">健康</option>
            <option value="fault">故障</option>
            <option value="isolated">已隔离</option>
          </select>
        </FilterBar>

        {centerNodes.length === 0 ? (
          <div className="v3-card">
            <div className="v3-card-b">
              <EmptyState
                icon="server"
                title="该中心尚无节点"
                desc={<span>点击右上角“登记节点”可单台或批量登记，支持一键填入样例：NV-01 / NV-02（H800 8 卡 80 元）与 AS-01（910B 8 卡 50 元）。</span>}
                action={<button className="v3-btn primary" onClick={openNodeModal}>登记节点</button>}
              />
            </div>
          </div>
        ) : (
          <>
            <div className="v3-table-wrap">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th style={{ width: 40 }}>
                      <input
                        type="checkbox"
                        aria-label="全选筛选结果"
                        checked={filteredNodes.length > 0 && filteredNodes.every((n) => selectedIds.includes(n.id))}
                        onChange={toggleSelectAllFiltered}
                      />
                    </th>
                    <th>节点名称</th>
                    <th>管理 IP</th>
                    <th>芯片型号</th>
                    <th className="num">加速卡数量</th>
                    <th>租期</th>
                    <th>节点健康</th>
                    <th>分配状态 / 归属</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredNodes.map((n) => {
                    const lease = leaseInfo(state, n);
                    const blockers = reclaimBlockers(state, n);
                    const own = nodeOwnership(state, n);
                    return (
                      <tr
                        key={n.id}
                        data-testid={`center-node-row-${n.id}`}
                        className={highlightId === n.id ? 'v3c-highlight' : ''}
                      >
                        <td>
                          <input
                            type="checkbox"
                            data-testid={`node-check-${n.id}`}
                            aria-label={`选择节点 ${n.name}`}
                            checked={selectedIds.includes(n.id)}
                            onChange={() => toggleSelect(n.id)}
                          />
                        </td>
                        <td>
                          <strong>{n.name}</strong>
                          {highlightId === n.id && <Tag tone="warn">原记录</Tag>}
                        </td>
                        <td className="mono">{n.ip}</td>
                        <td>
                          <div>{n.model}</div>
                          <div className="v3-help">{n.vendor} · {n.chipLabel}</div>
                        </td>
                        <td className="num">{n.cards} 张</td>
                        <td>
                          <div className="v3-small">{shortDate(n.leaseStart)} ~ {shortDate(n.leaseEnd)}</div>
                          {lease.expired ? <Tag tone="err">租约不覆盖</Tag>
                            : lease.near ? <Tag tone="warn">剩余 {lease.daysLeft} 天</Tag>
                              : <Tag tone="ghost">剩余 {lease.daysLeft} 天</Tag>}
                        </td>
                        <td>
                          {n.isolated ? <Tag tone="err">已隔离</Tag>
                            : n.fault || n.health === 'fault' ? <Tag tone="err">故障</Tag>
                            : <Tag tone="ok">健康</Tag>}
                          {n.faultNote && <div className="v3-help">{n.faultNote}</div>}
                        </td>
                        <td>
                          {n.factoryId ? (
                            <>
                              <Tag tone="ok">已分配 · {n.factoryId}</Tag>
                              <div className="v3-help v3-mt-4">
                                {own.clusterId ? `集群 ${own.clusterId}` : '未入群'}
                                {own.groupId ? ` · 组 ${own.groupId}` : ''}
                                {own.lineId ? ` · 产线 ${own.lineId}${own.role ? `（${own.role}）` : ''}` : ''}
                              </div>
                              {blockers.length > 0 && (
                                <div className="v3-error-text v3-mt-4" data-testid={`reclaim-blocker-${n.id}`}>
                                  回收受阻：{blockers.join('；')}
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              <Tag tone="ghost">未分配</Tag>
                              <div className="v3-help v3-mt-4">可在勾选后分配给工厂</div>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredNodes.length === 0 && (
                    <tr>
                      <td colSpan={8}>
                        <EmptyState
                          icon="search"
                          title="没有符合筛选条件的节点"
                          desc="调整搜索关键词、厂商/型号或分配状态，或清除筛选查看全部节点。"
                          action={<button className="v3-btn sm" onClick={() => { setSearch(''); setVendorFilter('all'); setModelFilter('all'); setAllocFilter('all'); setHealthFilter('all'); }}>清除条件</button>}
                        />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="v3c-select-bar v3-mt-12">
              <div>
                <strong data-testid="selected-summary">
                  {selectedNodes.length > 0 ? `已选 ${selectedNodes.length} 台 / ${selectedCards} 卡` : '未选择节点'}
                </strong>
                <div className="v3-help">
                  {selectedNodes.length > 0
                    ? `未分配 ${selectedUnallocated.length} 台 · 已分配 ${selectedAllocated.length} 台；分配前按机型统计台数、卡数、租金。`
                    : '勾选节点后可批量分配或回收；分配前按机型统计台数、卡数、租金；支持一次分配两类机型。'}
                </div>
              </div>
              <div className="v3-btn-row">
                {selectedNodes.length > 0 && (
                  <button className="v3-btn ghost sm" onClick={() => setSelectedIds([])}>取消选择</button>
                )}
                <button
                  className="v3-btn ghost"
                  data-testid="btn-reclaim-nodes"
                  disabled={selectedNodes.length === 0 || locked}
                  onClick={openReclaim}
                >
                  回收节点
                </button>
                <button
                  className="v3-btn primary"
                  data-testid="btn-allocate-nodes"
                  disabled={selectedNodes.length === 0 || locked}
                  onClick={openAllocate}
                >
                  分配给工厂
                </button>
              </div>
            </div>

            {selectedNodes.length > 0 && (
              <div className="v3-mt-12">
                <ModelPreviewPanel nodes={selectedNodes} factoryName={state.factory ? `${state.factory.code} ${state.factory.name}` : null} />
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const renderHistoryTab = () => {
    if (historyEntries.length === 0) {
      return (
        <EmptyState
          icon="clipboard"
          title="暂无分配历史"
          desc="登记节点、分配给工厂、回收、加入集群/资源组等变更都会保留在此处，可追溯节点归属变化。"
        />
      );
    }
    return (
      <div className="v3-table-wrap">
        <table className="v3-table">
          <thead>
            <tr>
              <th>时间</th>
              <th>节点</th>
              <th>动作</th>
              <th>变更说明</th>
              <th>操作人</th>
            </tr>
          </thead>
          <tbody>
            {historyEntries.map((h, i) => (
              <tr key={`${h.nodeId}-${h.at}-${i}`}>
                <td className="v3-num">{fmtTime(h.at)}</td>
                <td><strong>{h.nodeName}</strong></td>
                <td>
                  <Tag tone={h.action.includes('回收') ? 'warn' : h.action.includes('分配') ? 'ok' : 'ghost'}>{h.action}</Tag>
                </td>
                <td>{h.detail}</td>
                <td>{h.actor || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  };

  const renderDetail = (center: Center) => {
    const status = centerStatusLabel(state, center);
    const tabs = [
      { key: 'info', label: '中心信息' },
      { key: 'factory', label: '工厂' },
      { key: 'nodes', label: '全部节点', count: centerNodes.length },
      { key: 'history', label: '分配历史', count: historyEntries.length },
    ];
    return (
      <div className="v3-card">
        <div className="v3-card-h">
          <div>
            <div className="v3c-detail-title">
              <span className="v3-card-title">{center.name}</span>
              <Tag tone={status.tone}>{status.label}</Tag>
              <span className="v3-code">{center.code}</span>
            </div>
            <div className="v3-card-desc v3-mt-4">{center.region} · {center.room} · {center.operator}{state.factory ? ` · 工厂 ${state.factory.code} ${state.factory.name}` : ''}</div>
          </div>
          <div className="v3-card-actions">
            <button className="v3-btn ghost sm" onClick={() => navigate('/compute/pool')}>算力池 P03</button>
          </div>
        </div>
        <div className="v3c-tabs-wrap">
          <Tabs tabs={tabs} value={tab} onChange={setTab} testIdPrefix="center-tab" />
        </div>
        <div className="v3-card-b">
          {tab === 'info' && renderInfoTab(center)}
          {tab === 'factory' && renderFactoryTab(center)}
          {tab === 'nodes' && renderNodesTab()}
          {tab === 'history' && renderHistoryTab()}
        </div>
      </div>
    );
  };

  /* ---------- 主渲染 ---------- */

  const primaryButtonLabel = state.factory ? '建厂 / 工厂设置' : '建厂';

  return (
    <div className="v3-page" data-testid="page-P02">
      <PageHeader
        title="算力中心"
        subtitle={<span>登记算力中心、建厂、登记节点并分配给工厂；中心已分配数与 P03 工厂池按节点 ID 对账 · 模拟数据</span>}
        actions={(
          <>
            <button className="v3-btn ghost" data-testid="btn-register-center" onClick={openCenterModal}>
              <Icon name="plus" size={15} />登记中心
            </button>
            <button className="v3-btn ghost" data-testid="btn-create-factory" onClick={openFactoryModal}>
              <Icon name="factory" size={15} />{primaryButtonLabel}
            </button>
            <button
              className="v3-btn primary"
              data-testid="btn-register-nodes"
              onClick={openNodeModal}
              disabled={!selectedCenter}
              title={!selectedCenter ? '请先登记算力中心' : '登记单台或批量节点'}
            >
              <Icon name="server" size={15} />登记节点
            </button>
          </>
        )}
      />

      {centers.length === 0 ? (
        <div className="v3-card">
          <div className="v3-card-b">
            <EmptyState
              icon="server"
              title="尚未登记算力中心"
              desc={<span>从零建厂第一步：先登记算力中心（名称、编码、地域、机房），可一键填入样例 <strong>DC01 杭州算力中心</strong>；再新建工厂 F01、登记节点并分配。</span>}
              action={<button className="v3-btn primary" onClick={() => { openCenterModal(); fillCenterSample(); }}>登记算力中心（样例 DC01）</button>}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="v3-card">
            <div className="v3-card-h">
              <div className="v3-card-title">算力中心列表</div>
              <div className="v3-card-desc">共 {centers.length} 个中心 · {nodes.length} 台节点</div>
              <div className="v3-card-actions">
                <input
                  className="v3-input"
                  style={{ width: 220 }}
                  placeholder="搜索中心名称 / 编码 / 地域"
                  value={centerQuery}
                  onChange={(e) => setCenterQuery(e.target.value)}
                  aria-label="搜索算力中心"
                />
              </div>
            </div>
            <div className="v3-card-b">
              {filteredCenters.length === 0 ? (
                <div className="v3c-mini-empty">没有匹配的算力中心，请调整搜索关键词。</div>
              ) : (
                <div className="v3c-center-list">
                  {filteredCenters.map((c) => {
                    const list = nodes.filter((n) => n.centerId === c.id);
                    const assigned = list.filter((n) => n.factoryId);
                    const cards = list.reduce((a, n) => a + n.cards, 0);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        className={`v3c-center-row ${selectedCenterId === c.id ? 'active' : ''}`}
                        data-testid="center-row"
                        onClick={() => { setSelectedCenterId(c.id); if (tab === 'history') setTab('nodes'); }}
                      >
                        <div className="v3c-center-row-main">
                          <div className="v3-flex">
                            <strong>{c.name}</strong>
                            <span className="v3-code">{c.code}</span>
                            {selectedCenterId === c.id && <Tag tone="brand">当前查看</Tag>}
                          </div>
                          <div className="v3-help v3-mt-4">{c.region} · {c.room} · {c.operator}</div>
                        </div>
                        <div className="v3c-center-row-stats">
                          <span>节点 <strong>{list.length}</strong> 台</span>
                          <span>加速卡 <strong>{cards}</strong> 张</span>
                          <span>已分配 <strong>{assigned.length}</strong> / 未分配 <strong>{list.length - assigned.length}</strong></span>
                          <span>{c.factoryId ? `工厂 ${c.factoryId}` : '未建厂'}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {selectedCenter ? renderDetail(selectedCenter) : (
            <div className="v3-card">
              <div className="v3-card-b">
                <EmptyState icon="server" title="请选择一个算力中心" desc="在上方列表点击中心查看中心信息、工厂、全部节点与分配历史。" />
              </div>
            </div>
          )}
        </>
      )}

      {/* 登记中心弹窗 */}
      <Modal
        open={centerModalOpen}
        onClose={() => setCenterModalOpen(false)}
        title="登记算力中心"
        width={560}
        testId="modal-register-center"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setCenterModalOpen(false)} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="confirm-register-center" onClick={() => run(submitCenter)} disabled={locked}>
              {locked ? '提交中…' : '登记中心'}
            </button>
          </>
        )}
      >
        <div className="v3-flex-between v3-mb-12">
          <div className="v3-help">带 <span className="req" style={{ color: 'var(--v3-red)' }}>*</span> 为必填；编码留空将自动生成 DC0x。</div>
          <button className="v3-btn ghost sm" type="button" onClick={fillCenterSample} data-testid="btn-fill-center-sample">
            <Icon name="copy" size={14} />一键填入样例（DC01 杭州算力中心）
          </button>
        </div>
        <div className="v3-form-grid">
          <div className="v3-field">
            <label className="v3-label" htmlFor="center-name">中心名称<span className="req">*</span></label>
            <input id="center-name" className="v3-input" value={cName} onChange={(e) => setCName(e.target.value)} placeholder="如 杭州算力中心" />
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="center-code">中心编码</label>
            <input id="center-code" className="v3-input" value={cCode} onChange={(e) => setCCode(e.target.value)} placeholder="如 DC01（留空自动生成）" />
            <span className="v3-help">编码全局唯一，重复将被拒绝。</span>
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="center-region">地域</label>
            <input id="center-region" className="v3-input" value={cRegion} onChange={(e) => setCRegion(e.target.value)} placeholder="如 华东 · 杭州" />
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="center-room">机房</label>
            <input id="center-room" className="v3-input" value={cRoom} onChange={(e) => setCRoom(e.target.value)} placeholder="如 滨江机房 A" />
          </div>
          <div className="v3-field full">
            <label className="v3-label" htmlFor="center-operator">运营方</label>
            <input id="center-operator" className="v3-input" value={cOperator} onChange={(e) => setCOperator(e.target.value)} placeholder="如 杭州算力运营有限公司" />
          </div>
        </div>
        {cError && (
          <div className="v3-alert err" data-testid="center-form-error">
            <Icon name="alert-triangle" size={16} /><div>{cError}</div>
          </div>
        )}
      </Modal>

      {/* 建厂弹窗 */}
      <Modal
        open={factoryModalOpen}
        onClose={() => setFactoryModalOpen(false)}
        title="新建工厂（单厂模式）"
        width={600}
        testId="modal-create-factory"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setFactoryModalOpen(false)} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="confirm-create-factory" onClick={() => run(submitFactory)} disabled={locked}>
              {locked ? '提交中…' : '创建工厂'}
            </button>
          </>
        )}
      >
        <div className="v3-flex-between v3-mb-12">
          <div className="v3-help">V3.0 MVP 为单工厂模式；建厂后生成唯一工厂池（节点数 0），并锁定归属中心。</div>
          <button className="v3-btn ghost sm" type="button" onClick={fillFactorySample}>
            <Icon name="copy" size={14} />一键填入样例（F01 杭州一厂）
          </button>
        </div>
        <div className="v3-form-grid">
          <div className="v3-field">
            <label className="v3-label" htmlFor="factory-name">工厂名称<span className="req">*</span></label>
            <input id="factory-name" className="v3-input" value={fName} onChange={(e) => setFName(e.target.value)} placeholder="如 杭州一厂" />
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="factory-code">工厂编码</label>
            <input id="factory-code" className="v3-input" value={fCode} onChange={(e) => setFCode(e.target.value)} placeholder="如 F01（留空自动生成）" />
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="factory-center">所属算力中心<span className="req">*</span></label>
            <select id="factory-center" className="v3-select" value={fCenterId} onChange={(e) => setFCenterId(e.target.value)}>
              <option value="">请选择算力中心</option>
              {centers.map((c) => (
                <option key={c.id} value={c.id}>{c.code} · {c.name}{c.factoryId ? '（已有工厂）' : ''}</option>
              ))}
            </select>
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="factory-owner">负责人</label>
            <input id="factory-owner" className="v3-input" value={fOwner} onChange={(e) => setFOwner(e.target.value)} placeholder="如 张明" />
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="factory-tz">统计时区</label>
            <select id="factory-tz" className="v3-select" value="Asia/Shanghai" disabled>
              <option value="Asia/Shanghai">Asia/Shanghai（仅支持）</option>
            </select>
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="factory-gateway">统一网关地址</label>
            <input id="factory-gateway" className="v3-input" value={fGateway} onChange={(e) => setFGateway(e.target.value)} placeholder="mock://gateway/hangzhou-f01" />
          </div>
        </div>
        {fError && (
          <div className="v3-alert err" data-testid="factory-form-error">
            <Icon name="alert-triangle" size={16} />
            <div>
              {fError}
              {state.factory && (
                <div className="v3-mt-4">
                  <button className="v3-link" onClick={() => { setFactoryModalOpen(false); navigate('/system/factory'); }}>前往工厂设置 P18</button>
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* 登记节点弹窗 */}
      <Modal
        open={nodeModalOpen}
        onClose={() => setNodeModalOpen(false)}
        title={`登记节点${selectedCenter ? ` · ${selectedCenter.code} ${selectedCenter.name}` : ''}`}
        width={980}
        testId="modal-register-nodes"
        footer={(
          <>
            <div className="v3-spacer" />
            <button className="v3-btn ghost" onClick={() => setNodeModalOpen(false)} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="confirm-register-nodes" onClick={() => run(submitNodes)} disabled={locked}>
              {locked ? '提交中…' : `登记 ${rows.length} 台节点`}
            </button>
          </>
        )}
      >
        <div className="v3-flex-between v3-mb-12">
          <div className="v3-help">单台或批量登记：整批原子校验，任一行失败则不会部分写入；重复设备标识会提示原记录并可一键定位。</div>
          <div className="v3-btn-row">
            <button className="v3-btn ghost sm" type="button" data-testid="btn-fill-node-sample" onClick={applySampleRows}>
              <Icon name="copy" size={14} />一键填入样例（3 台：NV-01/NV-02 H800 · AS-01 910B）
            </button>
            <button className="v3-btn ghost sm" type="button" onClick={() => { setRows((prev) => [...prev, blankRow()]); setNodeModalError(''); }}>
              <Icon name="plus" size={14} />添加一行
            </button>
          </div>
        </div>
        <div className="v3c-node-form-list">
          {rows.map((r, idx) => {
            const err = rowErrors[r.key];
            const dupId = duplicateNames[r.key];
            return (
              <div key={r.key} className={`v3c-node-form-row ${err ? 'has-error' : ''}`} data-testid={`node-row-${idx}`}>
                <div className="v3c-node-row-head">
                  <strong>第 {idx + 1} 行</strong>
                  {rows.length > 1 && (
                    <button
                      className="v3-link"
                      type="button"
                      onClick={() => { setRows((prev) => prev.filter((x) => x.key !== r.key)); setRowErrors({}); }}
                    >
                      删除此行
                    </button>
                  )}
                </div>
                <div className="v3c-node-grid">
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-name-${r.key}`}>设备标识<span className="req">*</span></label>
                    <input
                      id={`node-name-${r.key}`}
                      className="v3-input"
                      value={r.name}
                      onChange={(e) => updateRow(r.key, { name: e.target.value })}
                      placeholder="如 NV-01"
                      data-testid={`node-name-${idx}`}
                    />
                  </div>
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-ip-${r.key}`}>管理 IP<span className="req">*</span></label>
                    <input
                      id={`node-ip-${r.key}`}
                      className="v3-input"
                      value={r.ip}
                      onChange={(e) => updateRow(r.key, { ip: e.target.value })}
                      placeholder="如 10.0.1.101"
                      data-testid={`node-ip-${idx}`}
                    />
                  </div>
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-model-${r.key}`}>机型 / 厂商<span className="req">*</span></label>
                    <select
                      id={`node-model-${r.key}`}
                      className="v3-select"
                      value={r.vendor && r.model ? `${r.vendor}|${r.model}` : ''}
                      onChange={(e) => onModelChange(r.key, e.target.value)}
                      data-testid={`node-model-${idx}`}
                    >
                      <option value="">请选择机型</option>
                      {state.deviceCatalog.map((d) => (
                        <option key={`${d.vendor}-${d.model}`} value={`${d.vendor}|${d.model}`}>
                          {d.chipLabel}（{d.vendor} {d.model} · {d.cards} 卡 · ¥{d.hourlyRate}/小时）
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-cards-${r.key}`}>卡数<span className="req">*</span></label>
                    <input
                      id={`node-cards-${r.key}`}
                      className="v3-input"
                      type="number"
                      min={1}
                      value={r.cards}
                      onChange={(e) => updateRow(r.key, { cards: e.target.value })}
                      placeholder="8"
                      data-testid={`node-cards-${idx}`}
                    />
                  </div>
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-rate-${r.key}`}>整机小时租金（元）<span className="req">*</span></label>
                    <input
                      id={`node-rate-${r.key}`}
                      className="v3-input"
                      type="number"
                      min={1}
                      value={r.hourlyRate}
                      onChange={(e) => updateRow(r.key, { hourlyRate: e.target.value })}
                      placeholder="80"
                      data-testid={`node-rate-${idx}`}
                    />
                  </div>
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-ls-${r.key}`}>租期开始<span className="req">*</span></label>
                    <input
                      id={`node-ls-${r.key}`}
                      className="v3-input"
                      type="date"
                      value={r.leaseStart}
                      onChange={(e) => updateRow(r.key, { leaseStart: e.target.value })}
                      data-testid={`node-lease-start-${idx}`}
                    />
                  </div>
                  <div className="v3-field">
                    <label className="v3-label" htmlFor={`node-le-${r.key}`}>租期结束<span className="req">*</span></label>
                    <input
                      id={`node-le-${r.key}`}
                      className="v3-input"
                      type="date"
                      value={r.leaseEnd}
                      onChange={(e) => updateRow(r.key, { leaseEnd: e.target.value })}
                      data-testid={`node-lease-end-${idx}`}
                    />
                  </div>
                </div>
                {err && (
                  <div className="v3-error-text v3c-row-error" data-testid={`node-row-error-${idx}`}>
                    <Icon name="alert-triangle" size={14} />
                    <span>{err}</span>
                    {dupId && (
                      <button className="v3-link" type="button" onClick={() => locateExistingNode(dupId)} data-testid={`btn-locate-existing-${idx}`}>
                        定位原记录 {dupId}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {nodeModalError && (
          <div className="v3-alert err" data-testid="node-form-error">
            <Icon name="alert-triangle" size={16} />
            <div>{nodeModalError}</div>
          </div>
        )}
        <div className="v3-help v3-mt-8">
          模拟口径：租期须覆盖当前模拟时间（{fmtTime(state.clock)}）才可分配；机型字典：{state.deviceCatalog.map((d) => `${d.chipLabel}（${d.cards} 卡 / ¥${d.hourlyRate}）`).join('、')}。
        </div>
      </Modal>

      {/* 分配确认 */}
      <ConfirmDialog
        open={allocOpen}
        title="确认将节点分配给工厂"
        confirmLabel="确认分配"
        confirmTestId="confirm-allocate"
        testId="dialog-allocate"
        tone="brand"
        busy={locked}
        onCancel={() => { if (!locked) { setAllocOpen(false); setDialogError(''); } }}
        onConfirm={doAllocate}
        impact={(
          <div>
            <div>分配后：中心显示“已分配”，工厂池 P03 显示“可用未入群”；节点归属与租期成本自分配时刻起计入工厂。</div>
            <div>拒绝条件：已分配（归属冲突）、租约不覆盖当前模拟时间、故障或已隔离节点将被拒绝。</div>
          </div>
        )}
      >
        {!state.factory && (
          <AlertBar tone="warn">
            <div className="v3-flex-between">
              <span>尚未建厂，需先建厂后才能分配节点。</span>
              <button className="v3-btn sm" onClick={() => { setAllocOpen(false); openFactoryModal(); }}>去建厂</button>
            </div>
          </AlertBar>
        )}
        <div className="v3c-confirm-summary">
          <div><span className="v3-muted">目标工厂</span> <strong>{state.factory ? `${state.factory.code} ${state.factory.name}` : '尚未建厂'}</strong></div>
          <div><span className="v3-muted">已选节点</span> <strong>{selectedNodes.length} 台 / {selectedCards} 卡</strong></div>
        </div>
        <div className="v3-mt-12">
          <ModelPreviewPanel nodes={selectedNodes} factoryName={state.factory ? `${state.factory.code} ${state.factory.name}` : null} />
        </div>
        {selectedNodes.length > 0 && (
          <div className="v3-table-wrap v3-mt-12">
            <table className="v3-table" style={{ minWidth: 420 }}>
              <thead>
                <tr><th>节点</th><th>机型</th><th className="num">卡数</th><th className="num">整机租金</th><th>分配状态</th></tr>
              </thead>
              <tbody>
                {selectedNodes.map((n) => (
                  <tr key={n.id}>
                    <td><strong>{n.name}</strong> <span className="v3-help mono">{n.ip}</span></td>
                    <td>{n.chipLabel}</td>
                    <td className="num">{n.cards}</td>
                    <td className="num">{fmtRmbInt(n.hourlyRate)}/小时</td>
                    <td>{n.factoryId ? <Tag tone="warn">已分配 {n.factoryId}</Tag> : <Tag tone="ghost">未分配</Tag>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {dialogError && (
          <div className="v3-alert err v3-mt-12" data-testid="allocate-error">
            <Icon name="alert-triangle" size={16} />
            <div><ErrorLines message={dialogError} /></div>
          </div>
        )}
      </ConfirmDialog>

      {/* 回收确认 */}
      <ConfirmDialog
        open={reclaimOpen}
        title="确认回收节点"
        confirmLabel="确认回收"
        confirmTestId="confirm-reclaim"
        testId="dialog-reclaim"
        tone="danger"
        busy={locked}
        onCancel={() => { if (!locked) { setReclaimOpen(false); setDialogError(''); } }}
        onConfirm={doReclaim}
        impact={(
          <div>
            <div>回收后：节点从 P03 工厂池退出，中心恢复“未分配”，后续不再计入工厂租金。</div>
            <div>若节点仍被产线占用、仍在集群或资源组中，回收将被拒绝并逐行提示原因，需先释放/退出/移出。</div>
          </div>
        )}
      >
        <div className="v3c-confirm-summary">
          <div><span className="v3-muted">已选节点</span> <strong>{selectedNodes.length} 台 / {selectedCards} 卡</strong></div>
          <div><span className="v3-muted">其中已分配</span> <strong>{selectedAllocated.length} 台</strong></div>
          <div><span className="v3-muted">其中未分配</span> <strong>{selectedUnallocated.length} 台</strong></div>
        </div>
        <div className="v3-table-wrap v3-mt-12">
          <table className="v3-table" style={{ minWidth: 640 }}>
            <thead>
              <tr><th>节点</th><th>机型</th><th>归属</th><th>回收校验</th></tr>
            </thead>
            <tbody>
              {selectedNodes.map((n) => {
                const blockers = reclaimBlockers(state, n);
                return (
                  <tr key={n.id}>
                    <td style={{ whiteSpace: 'nowrap' }}><strong>{n.name}</strong></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{n.chipLabel} · {n.cards} 卡</td>
                    <td>
                      {n.factoryId
                        ? `${n.factoryId}${n.clusterId ? ` / ${n.clusterId}` : ''}${n.groupId ? ` / ${n.groupId}` : ''}`
                        : '未分配'}
                    </td>
                    <td>
                      {!n.factoryId ? <Tag tone="warn">未分配给工厂</Tag>
                        : blockers.length > 0 ? <span className="v3-error-text">{blockers.join('；')}</span>
                        : <Tag tone="ok">可回收</Tag>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {dialogError && (
          <div className="v3-alert err v3-mt-12" data-testid="reclaim-error">
            <Icon name="alert-triangle" size={16} />
            <div><ErrorLines message={dialogError} /></div>
          </div>
        )}
      </ConfirmDialog>

      <div className="v3-help v3-mt-12">
        <Icon name="info" size={13} /> 当前成本口径：整机小时租金为模拟租价；单卡成本 = 整机租金 ÷ 卡数，详见 P03 列示。未分配节点成本列中心未分配，不进入工厂租金。
      </div>
    </div>
  );
}