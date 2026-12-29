import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store, normalizeVendor } from '../../mock';
import type { ImageVersion, V3State } from '../../mock/types';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, PageHeader, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { DrawerSection, NoteBar, useLockedAction, type Note } from './shared';

interface ImageFormState {
  name: string;
  repoUrl: string;
  tag: string;
  version: string;
  vendor: string;
  chipModel: string;
  engine: string;
  engineVersion: string;
  runtime: string;
  runtimeVersion: string;
}

type FormMode =
  | { kind: 'register' }
  | { kind: 'edit'; imageVersionId: string }
  | { kind: 'newFrom'; sourceImageVersionId: string };

const EMPTY_FORM: ImageFormState = {
  name: '', repoUrl: '', tag: '', version: '', vendor: '', chipModel: '',
  engine: '', engineVersion: '', runtime: 'CUDA', runtimeVersion: '',
};

function imageStatusMeta(status: ImageVersion['status']): { label: string; tone: 'ok' | 'err' | 'warn' | 'info' | 'ghost' } {
  switch (status) {
    case 'draft': return { label: '草稿', tone: 'ghost' };
    case 'valid': return { label: '校验通过', tone: 'info' };
    case 'invalid': return { label: '校验失败', tone: 'err' };
    case 'enabled': return { label: '已启用', tone: 'ok' };
    case 'disabled': return { label: '已停用', tone: 'warn' };
    default: return { label: status, tone: 'ghost' };
  }
}

function ImageStatusTag({ status }: { status: ImageVersion['status'] }) {
  const m = imageStatusMeta(status);
  return <Tag tone={m.tone} dot>{m.label}</Tag>;
}

function fromImage(img: ImageVersion): ImageFormState {
  return {
    name: img.name, repoUrl: img.repoUrl, tag: img.tag, version: img.version,
    vendor: img.vendor, chipModel: img.chipModel,
    engine: img.engine, engineVersion: img.engineVersion,
    runtime: img.runtime, runtimeVersion: img.runtimeVersion,
  };
}

function isDuplicateTriple(state: V3State, f: ImageFormState, excludeId?: string): boolean {
  return state.imageVersions.some((x) => x.id !== excludeId
    && x.repoUrl.trim() === f.repoUrl.trim()
    && x.tag.trim() === f.tag.trim()
    && x.version.trim() === f.version.trim());
}

function sampleValues(state: V3State, excludeId?: string, base?: Partial<ImageFormState>): ImageFormState {
  let minor = 5;
  let patch = 0;
  let candidate: ImageFormState = {
    ...EMPTY_FORM,
    ...base,
    name: 'NVIDIA H800 vLLM 运行时（新版本）',
    repoUrl: 'harbor.mock.local/token-factory/vllm-runtime',
    vendor: 'NVIDIA',
    chipModel: 'H800',
    engine: 'vLLM',
    engineVersion: '0.8.0',
    runtime: 'CUDA',
    runtimeVersion: '12.6',
    version: '',
    tag: '',
  };
  for (let i = 0; i < 60; i += 1) {
    const v = `1.${minor}.${patch}`;
    candidate = { ...candidate, version: v, tag: `v${v}-h800-cu126` };
    if (!isDuplicateTriple(state, candidate, excludeId)) break;
    patch += 1;
    if (patch > 9) { patch = 0; minor += 1; }
  }
  return candidate;
}

function vendorLabel(vendor: string): string {
  const n = normalizeVendor(vendor);
  if (n === 'Ascend') return '华为（Ascend）';
  return vendor || '—';
}

export default function ImagesPage({ navigate, notify, query }: PageProps) {
  const { state, actions, selectors } = useV3Store();
  const { busyKey, run } = useLockedAction();

  /* ---------- 列表筛选 ---------- */
  const [q, setQ] = useState('');
  const [vendorFilter, setVendorFilter] = useState('');
  const [chipFilter, setChipFilter] = useState('');
  const [frameworkFilter, setFrameworkFilter] = useState('');
  const [runtimeFilter, setRuntimeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const returnToRaw = query.get('returnTo') || '';
  const returnTo = returnToRaw.startsWith('/') ? returnToRaw : '';

  /* ---------- 详情 / 表单 ---------- */
  const [selectedImageId, setSelectedImageId] = useState<string | null>(() => query.get('id'));
  const [note, setNote] = useState<Note>(null);
  const [formMode, setFormMode] = useState<FormMode | null>(null);
  const [form, setForm] = useState<ImageFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [confirmDisableId, setConfirmDisableId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    const id = query.get('id');
    setSelectedImageId(id || null);
    if (!id) setNote(null);
  }, [query.toString()]);

  const vendorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of state.deviceCatalog) map.set(normalizeVendor(d.vendor), vendorLabel(d.vendor));
    for (const img of state.imageVersions) map.set(normalizeVendor(img.vendor), vendorLabel(img.vendor));
    return Array.from(map.entries());
  }, [state.deviceCatalog, state.imageVersions]);

  const chipOptions = useMemo(() => {
    const set = new Set<string>();
    for (const d of state.deviceCatalog) set.add(d.model);
    for (const img of state.imageVersions) set.add(img.chipModel);
    return Array.from(set);
  }, [state.deviceCatalog, state.imageVersions]);

  const frameworkOptions = useMemo(() => {
    const set = new Set<string>();
    for (const img of state.imageVersions) {
      if (img.engine || img.engineVersion) set.add(`${img.engine}||${img.engineVersion}`);
    }
    return Array.from(set);
  }, [state.imageVersions]);

  const [engineFilter, engineVersionFilter] = useMemo(() => {
    if (!frameworkFilter) return ['', ''];
    const [e, v] = frameworkFilter.split('||');
    return [e || '', v || ''];
  }, [frameworkFilter]);

  const filteredImages = useMemo(() => {
    return selectors.filterImageVersions(state, {
      q,
      vendor: vendorFilter,
      chipModel: chipFilter,
      engine: engineFilter,
      engineVersion: engineVersionFilter,
      runtime: runtimeFilter,
      status: statusFilter,
    });
  }, [state, q, vendorFilter, chipFilter, engineFilter, engineVersionFilter, runtimeFilter, statusFilter]);

  const clearFilters = () => {
    setQ(''); setVendorFilter(''); setChipFilter(''); setFrameworkFilter(''); setRuntimeFilter(''); setStatusFilter('');
  };
  const hasFilters = !!(q || vendorFilter || chipFilter || frameworkFilter || runtimeFilter || statusFilter);

  const selectedImage = selectedImageId
    ? state.imageVersions.find((x) => x.id === selectedImageId) || null
    : null;

  useEffect(() => {
    if (selectedImageId && !selectedImage && state.imageVersions.length) {
      setNote({ tone: 'warn', msg: `未找到推理镜像版本 ${selectedImageId}（可能已删除或尚未创建），已返回列表。` });
      setSelectedImageId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedImageId, selectedImage]);

  const relatedRecipes = selectedImage ? selectors.imageVersionRelatedRecipes(state, selectedImage.id) : [];
  const usageLines = selectedImage ? selectors.imageVersionUsageLines(state, selectedImage.id) : [];
  const siblingVersions = selectedImage
    ? state.imageVersions.filter((x) => x.id === selectedImage.id || x.repoUrl === selectedImage.repoUrl)
    : [];

  function updateQueryId(id: string | null) {
    const next = new URLSearchParams(query.toString());
    if (id) next.set('id', id); else next.delete('id');
    const qs = next.toString();
    navigate(`/models/images${qs ? `?${qs}` : ''}`, { replace: true });
  }

  function openImage(id: string) {
    setNote(null);
    setSelectedImageId(id);
    updateQueryId(id);
  }

  function closeDetail() {
    setSelectedImageId(null);
    setNote(null);
    updateQueryId(null);
  }

  function switchToImage(id: string) {
    setNote(null);
    setSelectedImageId(id);
    updateQueryId(id);
  }

  function openRegister() {
    setForm({ ...EMPTY_FORM, runtime: 'CUDA' });
    setFormError('');
    setFormMode({ kind: 'register' });
  }

  function openEditDraft(img: ImageVersion) {
    if (img.status !== 'draft' && img.status !== 'invalid') {
      setNote({
        tone: 'warn',
        msg: `${img.id} 当前状态为“${imageStatusMeta(img.status).label}”，不可原地修改；请使用“基于此版本新建版本（draft）”后重新校验启用。`,
      });
      return;
    }
    setForm(fromImage(img));
    setFormError('');
    setFormMode({ kind: 'edit', imageVersionId: img.id });
  }

  function openNewFrom(img: ImageVersion) {
    const base = fromImage(img);
    let tag = `${base.tag}-v2`;
    let version = base.version;
    let n = 2;
    while (state.imageVersions.some((x) => x.repoUrl.trim() === base.repoUrl.trim() && x.tag.trim() === tag.trim() && x.version.trim() === version.trim())) {
      n += 1;
      tag = `${base.tag}-v${n}`;
    }
    setForm({
      ...base,
      name: `${base.name}（新版本）`,
      tag,
      version,
    });
    setFormError('');
    setFormMode({ kind: 'newFrom', sourceImageVersionId: img.id });
  }

  function updateForm<K extends keyof ImageFormState>(key: K, value: ImageFormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function fillSample() {
    if (!formMode) return;
    const exclude = formMode.kind === 'edit' ? formMode.imageVersionId : formMode.kind === 'newFrom' ? undefined : undefined;
    const from = formMode.kind === 'newFrom'
      ? state.imageVersions.find((x) => x.id === formMode.sourceImageVersionId)
      : formMode.kind === 'edit'
        ? state.imageVersions.find((x) => x.id === formMode.imageVersionId)
        : undefined;
    if (formMode.kind === 'newFrom' && from) {
      const base = fromImage(from);
      const patch = sampleValues(state, undefined, base);
      // 新建版本样例：沿用来源仓库/厂商/机型，修改框架与运行环境便于演示“改框架新建版本”。
      setForm({
        ...base,
        name: `${from.name}（新版本）`,
        version: patch.version,
        tag: patch.tag,
        engine: 'vLLM',
        engineVersion: `0.${7 + (state.imageVersions.length % 3)}.0`,
        runtime: 'CUDA',
        runtimeVersion: '12.6',
      });
    } else {
      const sample = sampleValues(state, exclude, formMode.kind === 'edit' ? fromImage(state.imageVersions.find((x) => x.id === formMode.imageVersionId) || state.imageVersions[0]) : undefined);
      setForm(sample);
    }
    setFormError('');
  }

  function patchFromForm(): Partial<ImageVersion> {
    return {
      name: form.name.trim(),
      repoUrl: form.repoUrl.trim(),
      tag: form.tag.trim(),
      version: form.version.trim(),
      vendor: form.vendor.trim(),
      chipModel: form.chipModel.trim(),
      engine: form.engine.trim(),
      engineVersion: form.engineVersion.trim(),
      runtime: form.runtime.trim(),
      runtimeVersion: form.runtimeVersion.trim(),
    };
  }

  async function submitForm() {
    if (!formMode) return;
    const payload = patchFromForm();
    setFormError('');
    if (formMode.kind === 'register') {
      const res = await run('register-image', () => actions.registerImageVersion(payload));
      if (!res) return;
      if (!res.ok) {
        setFormError(res.error || '登记推理镜像版本失败');
        notify(res.error || '登记推理镜像版本失败', 'err');
        return;
      }
      const created = res.data as ImageVersion;
      setFormMode(null);
      setSelectedImageId(created.id);
      updateQueryId(created.id);
      setNote({
        tone: 'ok',
        msg: `已登记推理镜像版本 ${created.id} ${created.name}（草稿，待模拟校验）。${returnTo ? '校验通过并启用后，可点击“返回配方”继续填写配方。' : '请继续执行模拟校验并启用。'}`,
      });
      notify(`已登记推理镜像版本 ${created.id}（草稿）`, 'ok');
      return;
    }
    if (formMode.kind === 'edit') {
      const res = await run('edit-image', () => actions.updateImageVersionDraft({
        imageVersionId: formMode.imageVersionId,
        patch: payload,
      }));
      if (!res) return;
      if (!res.ok) {
        setFormError(res.error || '保存镜像草稿失败');
        notify(res.error || '保存镜像草稿失败', 'err');
        return;
      }
      const saved = res.data as ImageVersion;
      setFormMode(null);
      setNote({ tone: 'ok', msg: `已保存 ${saved.id} 草稿修改（状态回到草稿），请重新执行模拟校验。` });
      notify(`已保存推理镜像草稿 ${saved.id}，待重新校验`, 'ok');
      return;
    }
    // newFrom
    const res = await run('new-image-from', () => actions.createImageVersionFrom({
      sourceImageVersionId: formMode.sourceImageVersionId,
      patch: payload,
    }));
    if (!res) return;
    if (!res.ok) {
      setFormError(res.error || '基于此版本新建失败');
      notify(res.error || '基于此版本新建失败', 'err');
      return;
    }
    const created = res.data as ImageVersion;
    setFormMode(null);
    setSelectedImageId(created.id);
    updateQueryId(created.id);
    setNote({
      tone: 'ok',
      msg: `已基于 ${formMode.sourceImageVersionId} 新建草稿版本 ${created.id}（推理框架 ${created.engine} ${created.engineVersion}）。原版本与历史配方/运行线引用保持不变；新版本需重新模拟校验并启用。`,
    });
    notify(`已基于原版本新建草稿 ${created.id}，需重新校验启用`, 'ok');
  }

  async function validateImage(img: ImageVersion) {
    const res = await run('validate-image', () => actions.validateImageVersion({ imageVersionId: img.id }));
    if (!res) return;
    if (!res.ok) {
      setNote({ tone: 'err', msg: res.error || '模拟校验失败' });
      notify(res.error || '模拟校验失败', 'err');
      return;
    }
    const data = res.data as { status: 'valid' | 'invalid'; message: string };
    if (data.status === 'valid') {
      setNote({ tone: 'ok', msg: `${img.id} ${data.message}。可点击“启用”使新配方/新部署可选。` });
      notify(`镜像 ${img.id} 模拟校验通过`, 'ok');
    } else {
      setNote({ tone: 'err', msg: `${img.id} ${data.message}。失败后可编辑草稿修正并重新校验。` });
      notify(`镜像 ${img.id} 模拟校验失败`, 'err');
    }
  }

  async function enableImage(img: ImageVersion) {
    const res = await run('enable-image', () => actions.enableImageVersion({ imageVersionId: img.id }));
    if (!res) return;
    if (!res.ok) {
      setNote({ tone: 'err', msg: res.error || '启用镜像失败' });
      notify(res.error || '启用镜像失败', 'err');
      return;
    }
    setNote({
      tone: 'ok',
      msg: `已启用推理镜像版本 ${img.id}（推理框架 ${img.engine} ${img.engineVersion} · ${img.runtime} ${img.runtimeVersion}）。匹配机型的新配方可选择此镜像。${returnTo ? '可点击“返回配方”继续。' : ''}`,
    });
    notify(`已启用推理镜像 ${img.id}`, 'ok');
  }

  async function confirmDisableImage() {
    const img = confirmDisableId ? state.imageVersions.find((x) => x.id === confirmDisableId) : null;
    setConfirmDisableId(null);
    if (!img) return;
    const res = await run('disable-image', () => actions.disableImageVersion({ imageVersionId: img.id }));
    if (!res) return;
    if (!res.ok) {
      setNote({ tone: 'err', msg: res.error || '停用镜像失败' });
      notify(res.error || '停用镜像失败', 'err');
      return;
    }
    setNote({
      tone: 'ok',
      msg: `已停用推理镜像版本 ${img.id}。配方与产线引用保持不变：运行中产线继续运行/计费/服务；新部署、扩容、新配方选择将被阻断。如需恢复，请基于此版本新建版本后重新校验启用。`,
    });
    notify(`已停用推理镜像 ${img.id}（不影响运行中产线）`, 'ok');
  }

  async function confirmDeleteImage() {
    const img = confirmDeleteId ? state.imageVersions.find((x) => x.id === confirmDeleteId) : null;
    setConfirmDeleteId(null);
    if (!img) return;
    const res = await run('delete-image', () => actions.deleteImageVersionDraft({ imageVersionId: img.id }));
    if (!res) return;
    if (!res.ok) {
      setNote({ tone: 'err', msg: res.error || '删除镜像草稿失败' });
      notify(res.error || '删除镜像草稿失败', 'err');
      return;
    }
    if (selectedImageId === img.id) {
      setSelectedImageId(null);
      setNote({ tone: 'ok', msg: `已删除未被引用的镜像草稿 ${img.id}。` });
      updateQueryId(null);
    } else {
      setNote({ tone: 'ok', msg: `已删除未被引用的镜像草稿 ${img.id}。` });
    }
    notify(`已删除镜像草稿 ${img.id}`, 'ok');
  }

  const disableTarget = confirmDisableId ? state.imageVersions.find((x) => x.id === confirmDisableId) : null;
  const disableRecipes = disableTarget ? selectors.imageVersionRelatedRecipes(state, disableTarget.id) : [];
  const disableLines = disableTarget ? selectors.imageVersionUsageLines(state, disableTarget.id) : [];
  const deleteTarget = confirmDeleteId ? state.imageVersions.find((x) => x.id === confirmDeleteId) : null;
  const formDivisor = formMode?.kind === 'newFrom' ? state.imageVersions.find((x) => x.id === formMode.sourceImageVersionId) : undefined;

  return (
    <div className="v3-page" data-testid="page-P22">
      <PageHeader
        title="推理镜像"
        subtitle={<span>P22 · 登记、校验与启用推理镜像版本（镜像仓库与推理框架分离）；配方按机型选择已启用镜像并派生推理框架与运行环境。</span>}
        back={returnTo ? { label: '返回配方', onClick: () => navigate(returnTo) } : undefined}
        actions={(
          <button className="v3-btn primary" data-testid="btn-register-image" onClick={openRegister}>
            <Icon name="plus" size={15} />登记镜像版本
          </button>
        )}
      />

      {returnTo && (
        <AlertBar tone="info">
          当前从配方页跳转登记推理镜像：登记 → 模拟校验 → 启用后，点击
          <button className="v3-link" data-testid="btn-return-recipe" onClick={() => navigate(returnTo)} style={{ marginLeft: 4 }}>返回配方</button>
          ，将恢复之前填写的配方草稿并可选择刚启用的镜像。
        </AlertBar>
      )}

      <NoteBar note={selectedImage ? null : note} />

      <div className="v3-card">
        <div className="v3-card-h">
          <div className="v3-card-title">推理镜像版本列表</div>
          <div className="v3-card-desc">共 {state.imageVersions.length} 个镜像版本 · 当前显示 {filteredImages.length} 个</div>
        </div>
        <div className="v3-card-b">
          <FilterBar actions={<button className="v3-btn ghost sm" disabled={!hasFilters} onClick={clearFilters}>清除筛选</button>}>
            <input
              className="v3-input"
              style={{ minWidth: 190 }}
              placeholder="搜索名称 / 仓库地址 / tag / 版本 / 框架"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="搜索推理镜像"
              data-testid="image-search"
            />
            <select
              className="v3-select"
              value={vendorFilter}
              onChange={(e) => setVendorFilter(e.target.value)}
              aria-label="厂商"
              data-testid="image-filter-vendor"
            >
              <option value="">全部厂商</option>
              {vendorOptions.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
            </select>
            <select
              className="v3-select"
              value={chipFilter}
              onChange={(e) => setChipFilter(e.target.value)}
              aria-label="加速卡型号"
              data-testid="image-filter-chip"
            >
              <option value="">全部加速卡型号</option>
              {chipOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <span data-testid="image-engine-filter" style={{ display: 'inline-flex' }}>
              <select
                className="v3-select"
                value={frameworkFilter}
                onChange={(e) => setFrameworkFilter(e.target.value)}
                aria-label="推理框架"
                data-testid="image-filter-engine"
              >
                <option value="">全部推理框架（名称+版本）</option>
                {frameworkOptions.map((key) => {
                  const [e, v] = key.split('||');
                  return <option key={key} value={key}>{e} {v}</option>;
                })}
              </select>
            </span>
            <select
              className="v3-select"
              value={runtimeFilter}
              onChange={(e) => setRuntimeFilter(e.target.value)}
              aria-label="运行环境"
              data-testid="image-filter-runtime"
            >
              <option value="">全部运行环境</option>
              <option value="CUDA">CUDA</option>
              <option value="CANN">CANN</option>
            </select>
            <select
              className="v3-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="状态"
              data-testid="image-filter-status"
            >
              <option value="">全部状态</option>
              <option value="draft">草稿</option>
              <option value="valid">校验通过</option>
              <option value="invalid">校验失败</option>
              <option value="enabled">已启用</option>
              <option value="disabled">已停用</option>
            </select>
          </FilterBar>

          {state.imageVersions.length === 0 ? (
            <EmptyState
              icon="package"
              title="尚未登记推理镜像版本"
              desc="请登记镜像名称、镜像仓库地址与 tag、版本、厂商与具体加速卡型号、推理框架名称与版本、运行环境（CUDA/CANN）与版本。"
              action={<button className="v3-btn primary" onClick={openRegister}>登记镜像版本</button>}
            />
          ) : filteredImages.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合筛选条件的推理镜像"
              desc="可按机型/推理框架筛选，或清除筛选查看全部镜像版本。"
              action={<button className="v3-btn" onClick={clearFilters}>清除筛选</button>}
            />
          ) : (
            <div className="v3-table-wrap">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>镜像仓库地址 / tag</th>
                    <th>镜像版本</th>
                    <th>厂商 / 加速卡型号</th>
                    <th>推理框架（名称 + 版本）</th>
                    <th>运行环境</th>
                    <th>状态</th>
                    <th>关联配方 / 在用产线</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredImages.map((img) => {
                    const rel = selectors.imageVersionRelatedRecipes(state, img.id);
                    const use = selectors.imageVersionUsageLines(state, img.id);
                    const running = use.filter((l) => l.status === 'running' || l.status === 'stopped').length;
                    return (
                      <tr key={img.id} className="m-row-click" data-testid={`image-row-${img.id}`} onClick={() => openImage(img.id)}>
                        <td>
                          <div className="v3-strong">{img.name}</div>
                          <div className="v3-small v3-text-2"><span className="m-mono">{img.id}</span> · {img.source === 'preset' ? '预置' : '自定义'}</div>
                        </td>
                        <td>
                          <div className="m-mono" data-testid={`image-repo-${img.id}`}>{img.repoUrl}</div>
                          <div className="v3-small v3-text-2">tag：<span className="m-mono" data-testid={`image-tag-${img.id}`}>{img.tag}</span></div>
                        </td>
                        <td className="m-mono">{img.version}</td>
                        <td>
                          <div>{vendorLabel(img.vendor)}</div>
                          <div className="v3-small v3-text-2">{img.chipModel}</div>
                        </td>
                        <td>
                          <div className="v3-strong">{img.engine}</div>
                          <div className="v3-small v3-text-2">版本 {img.engineVersion}</div>
                        </td>
                        <td>
                          <div>{img.runtime}</div>
                          <div className="v3-small v3-text-2">{img.runtimeVersion}</div>
                        </td>
                        <td><ImageStatusTag status={img.status} /></td>
                        <td>
                          <div>配方 {rel.length} 个{rel.some((r) => r.runningLineCount > 0) ? `（运行中产线 ${rel.reduce((a, r) => a + r.runningLineCount, 0)} 条）` : ''}</div>
                          <div className="v3-small v3-text-2">产线 {use.length} 条{running ? `（运行/停止 ${running} 条）` : ''}</div>
                        </td>
                        <td>
                          <button className="v3-btn ghost sm" data-testid={`image-view-${img.id}`} onClick={(e) => { e.stopPropagation(); openImage(img.id); }}>查看详情</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* 登记 / 编辑 / 基于此版本新建 */}
      <Drawer
        open={!!formMode}
        title={formMode?.kind === 'register'
          ? '登记推理镜像版本'
          : formMode?.kind === 'edit'
            ? `编辑镜像草稿 · ${formMode.imageVersionId}`
            : `基于此版本新建版本 · ${formDivisor?.id || ''}`}
        subtitle={
          formMode?.kind === 'register'
            ? '全部字段必填；镜像仓库地址、tag 与镜像版本属于镜像字段，推理框架名称与版本独立必填。提交后为草稿，需模拟校验后启用。'
            : formMode?.kind === 'edit'
              ? '仅草稿/校验失败版本可原地编辑；保存后回到草稿，需重新模拟校验。已启用/已发布版本不可原地改推理框架或机型。'
              : '复制原版本字段生成新的草稿版本（需使用不同的 tag/版本通过唯一校验）；原版本、历史配方与运行线引用保持不变，新版本需重新校验并启用。'
        }
        onClose={() => { setFormMode(null); setFormError(''); }}
        width={680}
        testId="image-form"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => { setFormMode(null); setFormError(''); }} disabled={busyKey !== null}>取消</button>
            <LoadingButton
              busy={busyKey === 'register-image' || busyKey === 'edit-image' || busyKey === 'new-image-from'}
              onClick={() => void submitForm()}
              data-testid={formMode?.kind === 'register' ? 'btn-submit-register-image' : formMode?.kind === 'edit' ? 'btn-submit-edit-image' : 'btn-submit-new-image-version'}
            >
              {formMode?.kind === 'register' ? '提交登记（草稿）' : formMode?.kind === 'edit' ? '保存草稿修改' : '新建草稿版本'}
            </LoadingButton>
          </>
        )}
      >
        {formError && <AlertBar tone="err"><span data-testid="image-form-error">{formError}</span></AlertBar>}
        {formMode?.kind === 'newFrom' && formDivisor && (
          <AlertBar tone="info">
            来源版本 <strong>{formDivisor.id}</strong>（{formDivisor.name}，推理框架 {formDivisor.engine} {formDivisor.engineVersion}，{formDivisor.runtime} {formDivisor.runtimeVersion}，状态 {imageStatusMeta(formDivisor.status).label}）。
            可修改推理框架/机型/仓库/tag/版本；提交生成新草稿版本，旧版本与引用保持不变。
          </AlertBar>
        )}
        {formMode?.kind === 'edit' && state.imageVersions.find((x) => x.id === formMode.imageVersionId) && (
          <AlertBar tone="warn">
            编辑草稿仅适用于 draft/invalid；保存后状态置为草稿并需重新校验。若已被配方/产线引用，推理框架/机型/运行环境字段不可原地修改（底座 LOCKED），请改用“基于此版本新建版本”。
          </AlertBar>
        )}
        <div className="m-row-between" style={{ marginBottom: 8 }}>
          <div className="v3-help">带 * 为必填；缺失或重复将给出可读错误。</div>
          <button className="v3-btn ghost sm" data-testid="btn-fill-image-sample" onClick={fillSample}>一键填入样例</button>
        </div>
        <DrawerSection title="镜像字段" desc="镜像仓库地址与 tag 分开填写，与推理框架字段分列展示。">
          <div className="v3-form-grid">
            <div className="v3-field full">
              <label className="v3-label">镜像名称<span className="req">*</span></label>
              <input
                className="v3-input"
                name="imageName"
                data-testid="image-input-name"
                placeholder="如 NVIDIA H800 vLLM 运行时"
                value={form.name}
                onChange={(e) => updateForm('name', e.target.value)}
              />
            </div>
            <div className="v3-field full">
              <label className="v3-label">镜像仓库地址<span className="req">*</span></label>
              <input
                className="v3-input m-mono"
                name="repoUrl"
                data-testid="image-input-repo"
                placeholder="harbor.mock.local/token-factory/vllm-runtime 或 mock://images/..."
                value={form.repoUrl}
                onChange={(e) => updateForm('repoUrl', e.target.value)}
              />
              <div className="v3-help">模拟校验仅接受 harbor.mock.local/... 或 mock://images/... 形式。</div>
            </div>
            <div className="v3-field">
              <label className="v3-label">tag<span className="req">*</span></label>
              <input
                className="v3-input m-mono"
                name="tag"
                data-testid="image-input-tag"
                placeholder="如 v1.4.2-h800-cu124"
                value={form.tag}
                onChange={(e) => updateForm('tag', e.target.value)}
              />
              <div className="v3-help">仅支持字母数字及 . _ -，不超过 64 字符。</div>
            </div>
            <div className="v3-field">
              <label className="v3-label">镜像版本<span className="req">*</span></label>
              <input
                className="v3-input m-mono"
                name="version"
                data-testid="image-input-version"
                placeholder="如 1.4.2"
                value={form.version}
                onChange={(e) => updateForm('version', e.target.value)}
              />
              <div className="v3-help">仓库 + tag + 镜像版本组合唯一。</div>
            </div>
          </div>
        </DrawerSection>

        <DrawerSection title="机型与推理框架" desc="厂商与具体加速卡型号决定配方匹配；推理框架名称与版本独立必填（界面统一称“推理框架”）。">
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">厂商<span className="req">*</span></label>
              <select
                className="v3-select"
                name="vendor"
                data-testid="image-input-vendor"
                value={normalizeVendor(form.vendor)}
                onChange={(e) => {
                  const v = e.target.value;
                  updateForm('vendor', v === 'Ascend' ? '华为' : v);
                }}
              >
                <option value="">请选择厂商</option>
                <option value="NVIDIA">NVIDIA</option>
                <option value="Ascend">华为（Ascend）</option>
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">具体加速卡型号<span className="req">*</span></label>
              <select
                className="v3-select"
                name="chipModel"
                data-testid="image-input-chip"
                value={form.chipModel}
                onChange={(e) => updateForm('chipModel', e.target.value)}
              >
                <option value="">请选择加速卡型号</option>
                {chipOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">推理框架名称<span className="req">*</span></label>
              <input
                className="v3-input"
                name="engine"
                data-testid="image-input-engine"
                placeholder="如 vLLM / MindIE"
                value={form.engine}
                onChange={(e) => updateForm('engine', e.target.value)}
              />
            </div>
            <div className="v3-field">
              <label className="v3-label">推理框架版本<span className="req">*</span></label>
              <input
                className="v3-input"
                name="engineVersion"
                data-testid="image-input-engine-version"
                placeholder="如 0.7.2 / 2.0.RC1"
                value={form.engineVersion}
                onChange={(e) => updateForm('engineVersion', e.target.value)}
              />
            </div>
          </div>
        </DrawerSection>

        <DrawerSection title="运行环境" desc="CUDA 或 CANN 及具体版本，由配方从所选镜像只读派生。">
          <div className="v3-form-grid">
            <div className="v3-field">
              <label className="v3-label">运行环境<span className="req">*</span></label>
              <select
                className="v3-select"
                name="runtime"
                data-testid="image-input-runtime"
                value={form.runtime}
                onChange={(e) => updateForm('runtime', e.target.value)}
              >
                <option value="CUDA">CUDA</option>
                <option value="CANN">CANN</option>
              </select>
            </div>
            <div className="v3-field">
              <label className="v3-label">运行环境版本<span className="req">*</span></label>
              <input
                className="v3-input"
                name="runtimeVersion"
                data-testid="image-input-runtime-version"
                placeholder="如 12.4 / 8.0"
                value={form.runtimeVersion}
                onChange={(e) => updateForm('runtimeVersion', e.target.value)}
              />
            </div>
          </div>
        </DrawerSection>
      </Drawer>

      {/* 详情抽屉 */}
      <Drawer
        open={!!selectedImage}
        title={selectedImage ? (
          <span>
            {selectedImage.name} <ImageStatusTag status={selectedImage.status} />
            <span className="m-tag-muted" style={{ marginLeft: 6 }}>{selectedImage.id}</span>
          </span>
        ) : ''}
        subtitle={selectedImage ? (
          <span>
            {vendorLabel(selectedImage.vendor)} {selectedImage.chipModel} · 推理框架 {selectedImage.engine} {selectedImage.engineVersion} · {selectedImage.runtime} {selectedImage.runtimeVersion}
          </span>
        ) : ''}
        onClose={closeDetail}
        width={740}
        testId="image-detail"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={closeDetail}>关闭</button>
            {selectedImage && (
              <>
                <button
                  className="v3-btn"
                  data-testid="btn-new-version-from-image"
                  onClick={() => openNewFrom(selectedImage)}
                  disabled={busyKey !== null}
                >基于此版本新建版本</button>
                <button
                  className="v3-btn ghost"
                  data-testid="btn-edit-image-draft"
                  onClick={() => openEditDraft(selectedImage)}
                  disabled={busyKey !== null || (selectedImage.status !== 'draft' && selectedImage.status !== 'invalid')}
                  title={(selectedImage.status !== 'draft' && selectedImage.status !== 'invalid') ? '已校验/已启用/已停用不可原地编辑，请基于此版本新建版本' : '编辑草稿'}
                >编辑草稿</button>
                {(selectedImage.status === 'draft' || selectedImage.status === 'invalid') && (
                  <LoadingButton
                    className="v3-btn"
                    busy={busyKey === 'validate-image'}
                    data-testid="btn-validate-image"
                    onClick={() => void validateImage(selectedImage)}
                  >模拟校验</LoadingButton>
                )}
                {selectedImage.status === 'valid' && (
                  <LoadingButton
                    className="v3-btn primary"
                    busy={busyKey === 'enable-image'}
                    data-testid="btn-enable-image"
                    onClick={() => void enableImage(selectedImage)}
                  >启用</LoadingButton>
                )}
                {selectedImage.status === 'enabled' && (
                  <button
                    className="v3-btn danger"
                    data-testid="btn-disable-image"
                    onClick={() => setConfirmDisableId(selectedImage.id)}
                    disabled={busyKey !== null}
                  >停用</button>
                )}
                {(selectedImage.status === 'draft' || selectedImage.status === 'invalid') && relatedRecipes.length === 0 && usageLines.length === 0 && (
                  <button
                    className="v3-btn ghost"
                    data-testid="btn-delete-image-draft"
                    onClick={() => setConfirmDeleteId(selectedImage.id)}
                    disabled={busyKey !== null}
                  >删除草稿</button>
                )}
              </>
            )}
          </>
        )}
      >
        {selectedImage && (
          <>
            <NoteBar note={note} />
            {selectedImage.status === 'disabled' && (
              <AlertBar tone="warn">
                该镜像版本已停用：<strong>运行中产线继续运行/计费/服务</strong>；新部署、扩容以及新配方选择将被阻断（新配方需改选已启用镜像或基于此版本新建版本）。停用未修改任何配方/产线引用。
              </AlertBar>
            )}
            {selectedImage.status === 'invalid' && selectedImage.validationMessage && (
              <AlertBar tone="err">模拟校验失败：{selectedImage.validationMessage}。可点击“编辑草稿”修正后重新校验。</AlertBar>
            )}
            {selectedImage.status === 'valid' && (
              <AlertBar tone="info">已通过模拟校验，尚未启用；点击“启用”后新配方/新部署可选。已启用/已发布版本不可原地修改推理框架，请“基于此版本新建版本”。</AlertBar>
            )}
            {(selectedImage.status === 'enabled') && (
              <AlertBar tone="ok">已启用：可作为匹配机型与推理框架的新配方镜像来源。修改推理框架或机型请“基于此版本新建版本”，历史引用保持不变。</AlertBar>
            )}

            <DrawerSection
              title="镜像与推理框架"
              desc="镜像仓库地址与 tag 分项展示；推理框架名称与版本独立列示（统一称推理框架）。"
            >
              <KeyValue
                cols={2}
                items={[
                  { label: '镜像 ID', value: <span className="m-mono">{selectedImage.id}</span> },
                  { label: '来源', value: selectedImage.source === 'preset' ? '预置' : '自定义' },
                  { label: '镜像名称', value: selectedImage.name },
                  { label: '镜像版本', value: <span className="m-mono">{selectedImage.version}</span> },
                  { label: '镜像仓库地址', value: <span className="m-mono">{selectedImage.repoUrl}</span> },
                  { label: 'tag', value: <span className="m-mono">{selectedImage.tag}</span> },
                  { label: '厂商', value: vendorLabel(selectedImage.vendor) },
                  { label: '具体加速卡型号', value: selectedImage.chipModel },
                  { label: '推理框架名称', value: <span className="v3-strong">{selectedImage.engine}</span> },
                  { label: '推理框架版本', value: selectedImage.engineVersion },
                  { label: '运行环境', value: `${selectedImage.runtime} ${selectedImage.runtimeVersion}` },
                  { label: '状态', value: <ImageStatusTag status={selectedImage.status} /> },
                  { label: '创建时间', value: selectedImage.createdAt.replace('T', ' ').slice(0, 19) },
                  { label: '更新时间', value: selectedImage.updatedAt.replace('T', ' ').slice(0, 19) },
                ]}
              />
            </DrawerSection>

            <DrawerSection title="校验信息" desc="模拟校验结果与最近一次原因；失败可编辑草稿修正后重新校验。">
              <div className={`m-msg ${selectedImage.status === 'invalid' ? 'err' : selectedImage.status === 'draft' ? 'muted' : 'ok'}`} data-testid="image-validation-message">
                {selectedImage.validationMessage || '尚无校验记录'}
              </div>
              <div className="v3-help" style={{ marginTop: 6 }}>
                {selectedImage.status === 'draft' && '草稿：可点击“模拟校验”检查必填字段、仓库地址/tag 格式与唯一性。'}
                {selectedImage.status === 'invalid' && '校验失败：可点击“编辑草稿”修正字段（如仓库地址、tag、推理框架名称/版本）后再次模拟校验。'}
                {selectedImage.status === 'valid' && '校验通过：当前状态为 valid，点击“启用”后可用于新配方。'}
                {selectedImage.status === 'enabled' && '已启用：不可原地编辑，如需改推理框架/机型请基于此版本新建版本。'}
                {selectedImage.status === 'disabled' && '已停用：不可直接启用；请基于此版本新建版本后重新校验启用。'}
              </div>
            </DrawerSection>

            <DrawerSection title="版本列表 / 状态" desc="同仓库（或当前版本）的镜像版本与状态；历史配方/运行线保留原版本引用。">
              <div className="v3-table-wrap">
                <table className="v3-table">
                  <thead>
                    <tr><th>版本</th><th>tag</th><th>推理框架</th><th>运行环境</th><th>状态</th><th>操作</th></tr>
                  </thead>
                  <tbody>
                    {siblingVersions.map((v) => (
                      <tr key={v.id} style={v.id === selectedImage.id ? { background: 'var(--v3-brand-weak)' } : undefined} data-testid={`image-version-row-${v.id}`}>
                        <td><span className="m-mono">{v.id}</span> · <span className="m-mono">{v.version}</span>{v.id === selectedImage.id && <Tag tone="brand">当前</Tag>}</td>
                        <td className="m-mono">{v.tag}</td>
                        <td>{v.engine} {v.engineVersion}</td>
                        <td>{v.runtime} {v.runtimeVersion}</td>
                        <td><ImageStatusTag status={v.status} /></td>
                        <td>
                          {v.id === selectedImage.id
                            ? <span className="v3-muted">—</span>
                            : <button className="v3-btn ghost sm" onClick={() => switchToImage(v.id)}>查看</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </DrawerSection>

            <DrawerSection
              title={`关联配方（${relatedRecipes.length}）`}
              desc="历史配方保留原镜像引用；点击进入配方详情。"
              actions={<span className="m-tag-muted" data-testid="image-related-recipes-count">{relatedRecipes.length} 个配方引用</span>}
            >
              <div data-testid="image-related-recipes">
                {relatedRecipes.length === 0 ? (
                  <div className="m-card dim v3-muted">暂无配方引用该镜像版本。</div>
                ) : (
                  <div className="v3-table-wrap">
                    <table className="v3-table">
                      <thead>
                        <tr><th>配方</th><th className="num">版本</th><th>状态</th><th>在用产线</th><th>操作</th></tr>
                      </thead>
                      <tbody>
                        {relatedRecipes.map((r) => (
                          <tr key={r.id} data-testid={`image-related-recipe-${r.id}`}>
                            <td><span className="v3-strong">{r.id}</span> · {r.name}</td>
                            <td className="num">v{r.version}</td>
                            <td><Tag tone={r.status === 'published' ? 'ok' : r.status === 'disabled' ? 'ghost' : 'warn'}>{r.status === 'published' ? '已发布' : r.status === 'disabled' ? '已停用' : r.status === 'approved' ? '已通过' : r.status === 'pending_eval' ? '待评测' : '草稿'}</Tag></td>
                            <td>{r.activeLineCount} 条{r.runningLineCount ? `（运行中 ${r.runningLineCount}）` : ''}</td>
                            <td>
                              <button
                                className="v3-btn ghost sm"
                                data-testid={`btn-image-to-recipe-${r.id}`}
                                onClick={() => navigate(`/models/recipes?id=${encodeURIComponent(r.id)}`)}
                              >查看配方</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </DrawerSection>

            <DrawerSection
              title={`引用产线与运行状态（${usageLines.length}）`}
              desc="停用镜像不改写配方/产线：运行中产线继续运行/计费/服务，新部署/扩容/新配方选择将被阻断。"
            >
              <div data-testid="image-usage-lines">
                {usageLines.length === 0 ? (
                  <div className="m-card dim v3-muted">暂无产线引用该镜像版本（通过其关联配方）。</div>
                ) : (
                  <div className="v3-table-wrap">
                    <table className="v3-table">
                      <thead>
                        <tr><th>产线</th><th>状态</th><th>引用配方</th><th>模型服务</th><th>可调度</th><th>说明</th><th>操作</th></tr>
                      </thead>
                      <tbody>
                        {usageLines.map((l) => (
                          <tr key={l.lineId} data-testid={`image-usage-line-${l.lineId}`}>
                            <td><span className="v3-strong">{l.lineId}</span> · {l.name}</td>
                            <td>
                              <Tag tone={l.status === 'running' ? 'ok' : l.status === 'failed' ? 'err' : 'ghost'}>
                                {l.status === 'running' ? '运行中' : l.status === 'stopped' ? '已停止' : l.status === 'draft' ? '草稿' : l.status === 'offline' ? '已下线' : l.status}
                              </Tag>
                            </td>
                            <td>{l.recipeId} v{l.recipeVersion}</td>
                            <td>{l.serviceId || '—'}</td>
                            <td>{l.schedulable ? <Tag tone="ok">可调度</Tag> : <Tag tone="warn">不可调度</Tag>}</td>
                            <td className="v3-small v3-text-2">{l.reason || (l.schedulable ? '正常服务' : '—')}</td>
                            <td>
                              <button className="v3-btn ghost sm" onClick={() => navigate(`/models/recipes?id=${encodeURIComponent(l.recipeId)}`)}>查看配方</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="m-msg muted" style={{ marginTop: 8 }}>
                停用影响说明：运行中产线继续运行、计费与服务；新部署、扩容以及新配方选择（下拉仅列已启用镜像）将被阻断；历史配方与产线快照保留原镜像引用。
              </div>
            </DrawerSection>
          </>
        )}
      </Drawer>

      {/* 停用确认 */}
      <ConfirmDialog
        open={!!disableTarget}
        title={disableTarget ? `确认停用镜像 ${disableTarget.id}` : '确认停用镜像'}
        onCancel={() => setConfirmDisableId(null)}
        onConfirm={() => void confirmDisableImage()}
        confirmLabel="确认停用"
        tone="danger"
        busy={busyKey === 'disable-image'}
        testId="confirm-disable-image"
        confirmTestId="confirm-disable-image-ok"
      >
        {disableTarget && (
          <>
            <div style={{ marginBottom: 8 }}>
              将停用推理镜像 <strong>{disableTarget.id} · {disableTarget.name}</strong>（推理框架 {disableTarget.engine} {disableTarget.engineVersion}，{disableTarget.vendor} {disableTarget.chipModel}）。
            </div>
            <AlertBar tone="warn">
              停用<strong>不影响运行中产线</strong>：引用产线继续运行/计费/服务；但会阻断新部署、扩容与新配方选择。停用不改写任何配方与产线，历史配方/产线保留原镜像引用。
            </AlertBar>
            <div className="m-affect-list" style={{ marginTop: 8 }}>
              <div className="m-affect-item">关联配方 {disableRecipes.length} 个；引用产线 {disableLines.length} 条{disableLines.filter((l) => l.status === 'running').length ? `（运行中 ${disableLines.filter((l) => l.status === 'running').length} 条继续运行）` : ''}。</div>
              {disableLines.map((l) => (
                <div key={l.lineId} className="m-affect-item" data-testid="disable-image-ref-line">
                  产线 {l.lineId} · {l.status === 'running' ? '运行中（继续运行）' : l.status} · 配方 {l.recipeId} v{l.recipeVersion}
                </div>
              ))}
            </div>
          </>
        )}
      </ConfirmDialog>

      {/* 删除草稿确认 */}
      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget ? `删除镜像草稿 ${deleteTarget.id}` : '删除镜像草稿'}
        onCancel={() => setConfirmDeleteId(null)}
        onConfirm={() => void confirmDeleteImage()}
        confirmLabel="确认删除"
        tone="danger"
        busy={busyKey === 'delete-image'}
        testId="confirm-delete-image"
        confirmTestId="confirm-delete-image-ok"
      >
        {deleteTarget && (
          <div>
            将删除未被任何配方/产线引用的草稿/校验失败镜像 <strong>{deleteTarget.id} · {deleteTarget.name}</strong>（状态 {imageStatusMeta(deleteTarget.status).label}）。删除后不可恢复。
          </div>
        )}
      </ConfirmDialog>
    </div>
  );
}