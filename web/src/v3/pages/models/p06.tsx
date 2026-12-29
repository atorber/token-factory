import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import {
  useV3Store, MODEL_CATEGORIES, MODEL_SCOPE_HINT, isRecipeEligibleModel, labelModelCategory, recipeScopeError,
} from '../../mock';
import type { ModelCategory, ModelRecord, ModelVersion } from '../../mock/types';
import {
  AlertBar, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, Modal, PageHeader, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import { fmtInt } from '../../format';
import {
  DrawerSection, NoteBar, VersionStatusTag, modelVersionStatusLabel,
  runningLinesForVersion, useLockedAction, type Note,
} from './shared';

interface ModelFormState {
  name: string;
  category: ModelCategory | '';
  provider: string;
  params: string;
  maxContext: string;
  description: string;
}

interface VersionFormState {
  version: string;
  weightUri: string;
  format: string;
  sizeGb: string;
  precision: string;
}

interface VersionEditState {
  weightUri: string;
  format: string;
  sizeGb: string;
  precision: string;
}

const FORMAT_OPTIONS = ['safetensors', 'gguf', 'pytorch'];
const PRECISION_OPTIONS = ['BF16', 'FP16', 'FP8', 'INT8'];

function emptyModelForm(): ModelFormState {
  return { name: '', category: '', provider: '', params: '', maxContext: '32768', description: '' };
}

function emptyVersionForm(): VersionFormState {
  return { version: '', weightUri: '', format: 'safetensors', sizeGb: '', precision: 'BF16' };
}

function parsePositiveInt(v: string): number | null {
  if (v.trim() === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

export default function ModelsRepositoryPage({ navigate, notify, query }: PageProps) {
  const { state, actions } = useV3Store();
  const { busyKey, run } = useLockedAction();

  const [q, setQ] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  const [addModelOpen, setAddModelOpen] = useState(false);
  const [modelForm, setModelForm] = useState<ModelFormState>(emptyModelForm());
  const [modelError, setModelError] = useState('');

  const [selectedModelId, setSelectedModelId] = useState<string | null>(() => query.get('id'));
  const [detailNote, setDetailNote] = useState<Note>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});

  const [addVersionOpen, setAddVersionOpen] = useState(false);
  const [versionForm, setVersionForm] = useState<VersionFormState>(emptyVersionForm());
  const [versionError, setVersionError] = useState('');

  const [editVersionId, setEditVersionId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<VersionEditState>({ weightUri: '', format: 'safetensors', sizeGb: '', precision: 'BF16' });
  const [editError, setEditError] = useState('');

  useEffect(() => {
    const id = query.get('id');
    if (id) {
      setSelectedModelId(id);
      setDetailNote(null);
    }
  }, [query.toString()]);

  const providers = useMemo(
    () => Array.from(new Set(state.models.map((m) => m.provider).filter((p) => !!p))),
    [state.models],
  );

  const filteredModels = useMemo(() => {
    const key = q.trim().toLowerCase();
    return state.models.filter((m) => {
      if (providerFilter && m.provider !== providerFilter) return false;
      if (categoryFilter && labelModelCategory(m.category) !== categoryFilter) return false;
      if (!key) return true;
      const hay = [m.id, m.name, m.provider, m.params, m.description || '', labelModelCategory(m.category)].join(' ').toLowerCase();
      return hay.includes(key);
    });
  }, [state.models, q, providerFilter, categoryFilter]);

  const selectedModel: ModelRecord | null = selectedModelId
    ? state.models.find((m) => m.id === selectedModelId) || null
    : null;

  function openDetail(modelId: string) {
    setSelectedModelId(modelId);
    setDetailNote(null);
    setRowErrors({});
  }

  function closeDetail() {
    setSelectedModelId(null);
    setDetailNote(null);
    const next = new URLSearchParams(query.toString());
    if (next.has('id')) {
      next.delete('id');
      const qs = next.toString();
      navigate(`/models/repository${qs ? `?${qs}` : ''}`, { replace: true });
    }
  }

  function openAddModel() {
    setModelForm(emptyModelForm());
    setModelError('');
    setAddModelOpen(true);
  }

  function fillModelSample() {
    const ex = state.formExamples.model as Record<string, unknown>;
    setModelForm({
      name: String(ex.name ?? ''),
      category: 'text_generation',
      provider: String(ex.provider ?? ''),
      params: String(ex.params ?? ''),
      maxContext: String(ex.maxContext ?? 32768),
      description: String(ex.description ?? ''),
    });
    setModelError('');
  }

  async function submitModel() {
    const name = modelForm.name.trim();
    if (!name) { setModelError('请填写模型名称'); return; }
    if (state.models.some((m) => m.name === name)) {
      setModelError(`模型名称「${name}」已存在，请使用唯一名称`);
      return;
    }
    if (!modelForm.category) { setModelError('请选择模型类别'); return; }
    const isText = modelForm.category === 'text_generation';
    const maxContext = isText ? parsePositiveInt(modelForm.maxContext) : 0;
    if (isText && maxContext === null) { setModelError('最大上下文须为正整数（Token）'); return; }
    setModelError('');
    const res = await run('create-model', () => actions.createModel({
      name,
      category: modelForm.category,
      provider: modelForm.provider.trim(),
      params: modelForm.params.trim(),
      maxContext: isText ? maxContext : 0,
      description: modelForm.description.trim(),
    }));
    if (!res) return;
    if (!res.ok) {
      setModelError(res.error || '新增模型失败');
      notify(res.error || '新增模型失败', 'err');
      return;
    }
    const created = res.data as ModelRecord;
    setAddModelOpen(false);
    notify(`已登记模型 ${created.id} ${created.name}`, 'ok');
    setSelectedModelId(created.id);
    setRowErrors({});
    setDetailNote({ tone: 'ok', msg: `已新增模型 ${created.id} ${created.name}，请继续录入权重版本并完成模拟校验。` });
  }

  function openAddVersion() {
    setVersionForm(emptyVersionForm());
    setVersionError('');
    setAddVersionOpen(true);
  }

  function fillVersionSample() {
    if (!selectedModel) return;
    const ex = state.formExamples.modelVersion as Record<string, unknown>;
    const version = String(ex.version ?? 'V1');
    const sampleUri = selectedModel.id === 'M01'
      ? String(ex.weightUri ?? 'mock://weights/M01/V1')
      : `mock://weights/${selectedModel.id}/${version}`;
    setVersionForm({
      version,
      weightUri: sampleUri,
      format: String(ex.format ?? 'safetensors'),
      sizeGb: String(ex.sizeGb ?? 0),
      precision: String(ex.precision ?? 'BF16'),
    });
    setVersionError('');
  }

  async function submitVersion() {
    if (!selectedModel) return;
    const version = versionForm.version.trim();
    if (!version) { setVersionError('请填写版本号（如 V1）'); return; }
    if (selectedModel.versions.some((v) => v.id === version || v.version === version)) {
      setVersionError(`版本 ${version} 已存在，请使用新的版本号`);
      return;
    }
    const weightUri = versionForm.weightUri.trim();
    if (!weightUri) { setVersionError('请填写权重地址（示例：mock://weights/M01/V1）'); return; }
    const sizeNum = versionForm.sizeGb.trim() === '' ? 0 : Number(versionForm.sizeGb);
    if (!Number.isFinite(sizeNum) || sizeNum < 0) { setVersionError('权重大小须为非负数（GB）'); return; }
    setVersionError('');
    const res = await run('add-version', () => actions.addModelVersion({
      modelId: selectedModel.id,
      version,
      weightUri,
      format: versionForm.format.trim() || 'safetensors',
      sizeGb: sizeNum,
      precision: versionForm.precision.trim() || 'BF16',
    }));
    if (!res) return;
    if (!res.ok) {
      setVersionError(res.error || '录入版本失败');
      notify(res.error || '录入版本失败', 'err');
      return;
    }
    const created = res.data as ModelVersion;
    setAddVersionOpen(false);
    notify(`已录入版本 ${created.version}（待校验）`, 'ok');
    setDetailNote({ tone: 'info', msg: `已录入权重版本 ${created.version}（待校验）。请点击该版本的“模拟校验”检查权重地址可读性。` });
  }

  async function validateVersion(m: ModelRecord, v: ModelVersion) {
    const key = `validate-${v.id}`;
    const res = await run(key, () => actions.validateModelVersion({ modelId: m.id, versionId: v.id }));
    if (!res) return;
    if (!res.ok) {
      const msg = res.error || '校验失败';
      setRowErrors((prev) => ({ ...prev, [v.id]: msg }));
      setDetailNote({ tone: 'err', msg });
      notify(msg, 'err');
      return;
    }
    const data = res.data as { status: 'valid' | 'invalid'; message: string };
    if (data.status === 'valid') {
      setRowErrors((prev) => { const next = { ...prev }; delete next[v.id]; return next; });
      setDetailNote({ tone: 'ok', msg: `${v.version} ${data.message}` });
      notify(isRecipeEligibleModel(m)
        ? `版本 ${v.version} 校验通过，可在生产配方中创建配方`
        : `版本 ${v.version} 校验通过；${labelModelCategory(m.category)}类模型仅支持登记与权重版本管理`, 'ok');
    } else {
      setRowErrors((prev) => ({ ...prev, [v.id]: data.message }));
      setDetailNote({ tone: 'err', msg: `${v.version} ${data.message}` });
      notify(data.message, 'err');
    }
  }

  async function toggleVersion(m: ModelRecord, v: ModelVersion) {
    const enable = v.status === 'disabled';
    const key = `toggle-${v.id}`;
    const res = await run(key, () => actions.toggleModelVersion({ modelId: m.id, versionId: v.id, enabled: enable }));
    if (!res) return;
    if (!res.ok) {
      const msg = res.error || '启停操作失败';
      setRowErrors((prev) => ({ ...prev, [v.id]: msg }));
      setDetailNote({ tone: 'err', msg });
      notify(msg, 'err');
      return;
    }
    setRowErrors((prev) => { const next = { ...prev }; delete next[v.id]; return next; });
    const msg = enable ? `版本 ${v.version} 已启用` : `版本 ${v.version} 已停用`;
    setDetailNote({ tone: 'ok', msg });
    notify(msg, 'ok');
  }

  function openEditVersion(v: ModelVersion) {
    setEditVersionId(v.id);
    setEditForm({ weightUri: v.weightUri, format: v.format, sizeGb: String(v.sizeGb ?? 0), precision: v.precision });
    setEditError('');
  }

  async function submitEditVersion() {
    if (!selectedModel || !editVersionId) return;
    const weightUri = editForm.weightUri.trim();
    if (!weightUri) { setEditError('请填写权重地址（示例：mock://weights/M01/V1）'); return; }
    const sizeNum = editForm.sizeGb.trim() === '' ? 0 : Number(editForm.sizeGb);
    if (!Number.isFinite(sizeNum) || sizeNum < 0) { setEditError('权重大小须为非负数（GB）'); return; }
    setEditError('');
    const res = await run('edit-version', () => actions.editModelVersion({
      modelId: selectedModel.id,
      versionId: editVersionId,
      weightUri,
      format: editForm.format.trim() || 'safetensors',
      sizeGb: sizeNum,
      precision: editForm.precision.trim() || 'BF16',
    }));
    if (!res) return;
    if (!res.ok) {
      setEditError(res.error || '修改版本失败');
      notify(res.error || '修改版本失败', 'err');
      return;
    }
    setRowErrors((prev) => { const next = { ...prev }; delete next[editVersionId]; return next; });
    setEditVersionId(null);
    notify('已修改权重版本，请重新校验', 'ok');
    setDetailNote({ tone: 'ok', msg: '权重版本已修改，状态回到待校验；请重新点击“模拟校验”。' });
  }

  const editingVersion = selectedModel && editVersionId
    ? selectedModel.versions.find((v) => v.id === editVersionId) || null
    : null;

  const modelRecipes = selectedModel ? state.recipes.filter((r) => r.modelId === selectedModel.id) : [];
  const modelLines = selectedModel ? state.lines.filter((l) => l.modelId === selectedModel.id) : [];

  const duplicateModelName = modelForm.name.trim() !== '' && state.models.some((m) => m.name === modelForm.name.trim());
  const modelCategory = modelForm.category || '';
  const isTextCategory = modelCategory === 'text_generation';
  const maxContextLiveError = isTextCategory && modelForm.maxContext.trim() !== '' && parsePositiveInt(modelForm.maxContext) === null
    ? '最大上下文须为正整数'
    : '';

  return (
    <div className="v3-page" data-testid="page-P06">
      <PageHeader
        title="模型仓库"
        subtitle={<span>登记模型（按模型类别区分）与权重版本，模拟校验权重地址；文本生成类模型校验通过后可在生产配方中选择。{state.scenario === 'fresh' ? ' 当前为从零建厂场景。' : ''}</span>}
        actions={(
          <button className="v3-btn primary" data-testid="btn-add-model" onClick={openAddModel}>
            <Icon name="box" size={16} />新增模型
          </button>
        )}
      />

      <div className="v3-card">
        <div className="v3-card-h">
          <div className="v3-card-title">模型列表</div>
          <div className="v3-card-desc">共 {state.models.length} 个模型 · 可用版本数 = 已通过模拟校验的版本数</div>
        </div>
        <div className="v3-card-b">
          <FilterBar
            actions={(
              <button
                className="v3-btn ghost sm"
                onClick={() => { setQ(''); setProviderFilter(''); setCategoryFilter(''); }}
                disabled={!q && !providerFilter && !categoryFilter}
              >清除筛选</button>
            )}
          >
            <input
              className="v3-input"
              style={{ minWidth: 220 }}
              placeholder="搜索模型名称 / ID / 提供方 / 参数"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="搜索模型"
            />
            <select
              className="v3-select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="按模型类别筛选"
              data-testid="model-category-filter"
            >
              <option value="">全部类别</option>
              {MODEL_CATEGORIES.map((c) => <option key={c.value} value={c.label}>{c.label}</option>)}
            </select>
            <select
              className="v3-select"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              aria-label="按提供方筛选"
            >
              <option value="">全部提供方</option>
              {providers.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </FilterBar>

          {state.models.length === 0 ? (
            <EmptyState
              icon="box"
              title="尚未登记模型"
              desc={<span>先登记模型（如 Qwen3-32B 等），再录入权重版本并完成模拟校验。<br />文本生成类模型校验通过后可在生产配方中选择该版本；其他类别仅支持登记与权重版本管理。</span>}
              action={<button className="v3-btn primary" onClick={openAddModel}>登记第一个模型</button>}
            />
          ) : filteredModels.length === 0 ? (
            <EmptyState
              icon="search"
              title="没有符合筛选的模型"
              desc="可清除搜索关键词或切换模型类别/提供方筛选。"
              action={<button className="v3-btn" onClick={() => { setQ(''); setProviderFilter(''); setCategoryFilter(''); }}>清除筛选</button>}
            />
          ) : (
            <div className="v3-table-wrap">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th>模型类别</th>
                    <th>提供方</th>
                    <th>参数量</th>
                    <th className="num">最大上下文</th>
                    <th className="num">可用版本数</th>
                    <th>关联</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredModels.map((m) => {
                    const validCount = m.versions.filter((v) => v.status === 'valid').length;
                    const recipeCount = state.recipes.filter((r) => r.modelId === m.id).length;
                    const lineCount = state.lines.filter((l) => l.modelId === m.id).length;
                    return (
                      <tr
                        key={m.id}
                        className="m-row-click"
                        data-testid={`model-row-${m.id}`}
                        data-category={m.category}
                        onClick={() => openDetail(m.id)}
                      >
                        <td>
                          <div className="v3-strong">{m.name} <span className="m-tag-muted">· {m.id}</span></div>
                          {m.description && <div className="v3-small v3-text-2">{m.description}</div>}
                        </td>
                        <td>
                          <Tag tone={m.category === 'text_generation' ? 'info' : 'ghost'}>{labelModelCategory(m.category)}</Tag>
                          {m.category !== 'text_generation' && (
                            <div className="v3-small v3-text-2" data-testid="model-scope-note">仅登记与权重版本管理</div>
                          )}
                        </td>
                        <td>{m.provider || '—'}</td>
                        <td>{m.params || '—'}</td>
                        <td className="num">{m.category === 'text_generation' ? fmtInt(m.maxContext) : '—'}</td>
                        <td className="num">
                          <span className="v3-strong">{validCount}</span>
                          <span className="v3-muted"> / {m.versions.length}</span>
                        </td>
                        <td className="v3-small v3-text-2">配方 {recipeCount} · 产线 {lineCount}</td>
                        <td>
                          <button
                            className="v3-btn ghost sm"
                            onClick={(e) => { e.stopPropagation(); openDetail(m.id); }}
                          >查看详情</button>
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

      <Modal
        open={addModelOpen}
        title="新增模型"
        onClose={() => setAddModelOpen(false)}
        width={560}
        testId="model-form"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setAddModelOpen(false)} disabled={busyKey === 'create-model'}>取消</button>
            <LoadingButton busy={busyKey === 'create-model'} onClick={() => void submitModel()} data-testid="btn-submit-model">保存模型</LoadingButton>
          </>
        )}
      >
        <div className="m-row-between mb-2" style={{ marginBottom: 10 }}>
          <div className="v3-help">名称唯一；模型类别必选；文本生成类模型需填写上下文长度，其他类别仅需登记通用字段与权重版本。</div>
          <button className="v3-btn ghost sm" data-testid="btn-fill-model-sample" onClick={fillModelSample}>一键填入样例</button>
        </div>
        {modelError && <AlertBar tone="err"><span data-testid="model-form-error">{modelError}</span></AlertBar>}
        <div className="v3-form-grid">
          <div className="v3-field">
            <label className="v3-label">模型名称<span className="req">*</span></label>
            <input
              className="v3-input"
              name="modelName"
              placeholder="如 Qwen3-32B"
              value={modelForm.name}
              onChange={(e) => setModelForm((f) => ({ ...f, name: e.target.value }))}
            />
            {duplicateModelName && <div className="v3-error-text">名称「{modelForm.name.trim()}」已存在，请更换唯一名称</div>}
          </div>
          <div className="v3-field">
            <label className="v3-label">模型类别<span className="req">*</span></label>
            <select
              className="v3-select"
              name="category"
              data-testid="model-category-select"
              value={modelForm.category}
              onChange={(e) => setModelForm((f) => ({ ...f, category: e.target.value as ModelCategory | '' }))}
            >
              <option value="">请选择模型类别</option>
              {MODEL_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            <div className="v3-help">类别决定后续可进入的流程：仅文本生成类支持生产配方、QA 与在线推理投产。</div>
          </div>
          <div className="v3-field">
            <label className="v3-label">提供方</label>
            <input
              className="v3-input"
              name="provider"
              placeholder="如 阿里云通义"
              value={modelForm.provider}
              onChange={(e) => setModelForm((f) => ({ ...f, provider: e.target.value }))}
            />
          </div>
          <div className="v3-field">
            <label className="v3-label">参数量</label>
            <input
              className="v3-input"
              name="params"
              placeholder="如 32B / 671B (MoE 37B 激活)"
              value={modelForm.params}
              onChange={(e) => setModelForm((f) => ({ ...f, params: e.target.value }))}
            />
          </div>
          {isTextCategory && (
            <div className="v3-field" data-testid="model-max-context-field">
              <label className="v3-label">最大上下文（Token）<span className="req">*</span></label>
              <input
                className="v3-input"
                name="maxContext"
                type="number"
                min={1}
                step={1}
                placeholder="32768"
                value={modelForm.maxContext}
                onChange={(e) => setModelForm((f) => ({ ...f, maxContext: e.target.value }))}
              />
              {maxContextLiveError && <div className="v3-error-text">{maxContextLiveError}</div>}
            </div>
          )}
          <div className="v3-field full">
            <label className="v3-label">说明</label>
            <textarea
              className="v3-textarea"
              name="description"
              placeholder="可选：模型用途、版本说明等"
              value={modelForm.description}
              onChange={(e) => setModelForm((f) => ({ ...f, description: e.target.value }))}
            />
          </div>
        </div>
      </Modal>

      <Drawer
        open={!!selectedModel}
        title={selectedModel ? (<span>{selectedModel.name} <Tag tone="info">{selectedModel.id}</Tag></span>) : ''}
        subtitle={selectedModel
          ? `${selectedModel.provider || '未填提供方'} · ${selectedModel.params || '参数未知'} · ${labelModelCategory(selectedModel.category)}${isRecipeEligibleModel(selectedModel) ? ` · 上下文上限 ${fmtInt(selectedModel.maxContext)} Token` : ' · 上下文不适用'}`
          : ''}
        onClose={closeDetail}
        width={660}
        testId="model-detail"
        footer={<button className="v3-btn" onClick={closeDetail}>关闭</button>}
      >
        {selectedModel && (
          <>
            <NoteBar note={detailNote} />
            <KeyValue
              cols={2}
              items={[
                { label: '模型 ID', value: <span className="m-mono">{selectedModel.id}</span> },
                { label: '名称', value: selectedModel.name },
                { label: '模型类别', value: <Tag tone={selectedModel.category === 'text_generation' ? 'info' : 'ghost'}>{labelModelCategory(selectedModel.category)}</Tag> },
                { label: '提供方', value: selectedModel.provider || '—' },
                { label: '参数量', value: selectedModel.params || '—' },
                { label: '最大上下文', value: isRecipeEligibleModel(selectedModel) ? `${fmtInt(selectedModel.maxContext)} Token` : '不适用' },
                { label: '可用版本数', value: `${selectedModel.versions.filter((v) => v.status === 'valid').length} / ${selectedModel.versions.length}` },
                { label: '说明', value: <span className="m-wrap">{selectedModel.description || '—'}</span> },
              ]}
            />

            {!isRecipeEligibleModel(selectedModel) && (
              <AlertBar tone="warn">
                <span data-testid="model-scope-hint">
                  {MODEL_SCOPE_HINT}。当前类别「{labelModelCategory(selectedModel.category)}」。
                </span>
              </AlertBar>
            )}

            <DrawerSection
              title="权重版本"
              desc="手工录入版本号、权重地址、格式、大小与精度；模拟校验通过（可用）后，文本生成类模型才能在生产配方中被选用。"
              actions={(
                <button className="v3-btn primary sm" data-testid="btn-add-version" onClick={openAddVersion}>
                  <Icon name="plus" size={14} />录入权重版本
                </button>
              )}
            >
              {selectedModel.versions.length === 0 ? (
                <div className="m-card dim" data-testid="version-empty">
                  <div className="v3-muted">尚未录入权重版本。点击“录入权重版本”填写版本号与权重地址后执行模拟校验。</div>
                </div>
              ) : (
                selectedModel.versions.map((v) => {
                  const runningLines = runningLinesForVersion(state, selectedModel.id, v.id);
                  const errMsg = rowErrors[v.id] || (v.status === 'invalid' ? (v.validateNote || '模拟校验失败') : '');
                  const statusBusy = busyKey === `validate-${v.id}`;
                  const toggleBusy = busyKey === `toggle-${v.id}`;
                  return (
                    <div
                      key={v.id}
                      className={`m-subcard ${v.status === 'invalid' ? 'err' : v.status === 'disabled' ? 'dim' : ''}`}
                      data-testid="version-row"
                      data-version-id={v.id}
                    >
                      <div className="m-row-between">
                        <div className="m-row">
                          <span className="v3-strong">{v.version}</span>
                          <span className="m-tag-muted">版本 ID {v.id}</span>
                          <VersionStatusTag status={v.status} />
                        </div>
                        <div className="m-actions">
                          <LoadingButton
                            busy={statusBusy}
                            className="v3-btn sm primary"
                            data-testid="btn-validate-version"
                            disabled={v.status === 'disabled'}
                            onClick={() => void validateVersion(selectedModel, v)}
                          >模拟校验</LoadingButton>
                          <button
                            className="v3-btn ghost sm"
                            data-testid="btn-edit-version"
                            onClick={() => openEditVersion(v)}
                          >{v.status === 'invalid' ? '修改地址' : '编辑'}</button>
                          <LoadingButton
                            busy={toggleBusy}
                            className="v3-btn ghost sm"
                            data-testid="btn-toggle-version"
                            onClick={() => void toggleVersion(selectedModel, v)}
                          >{v.status === 'disabled' ? '启用' : '停用'}</LoadingButton>
                          <button
                            className="v3-btn ghost sm"
                            data-testid="btn-create-recipe-from-version"
                            disabled={!isRecipeEligibleModel(selectedModel) || v.status !== 'valid'}
                            title={!isRecipeEligibleModel(selectedModel)
                              ? recipeScopeError(selectedModel)
                              : (v.status !== 'valid' ? `版本${modelVersionStatusLabel(v.status)}，校验通过后可创建配方` : '携带模型与版本前往生产配方新建配方')}
                            onClick={() => {
                              if (!isRecipeEligibleModel(selectedModel)) {
                                notify(recipeScopeError(selectedModel), 'warn');
                                return;
                              }
                              navigate(`/models/recipes?modelId=${encodeURIComponent(selectedModel.id)}&versionId=${encodeURIComponent(v.id)}&action=new`);
                            }}
                          >创建配方 <Icon name="arrow-right" size={13} /></button>
                        </div>
                      </div>

                      <div className="m-row v3-small v3-text-2">
                        <span>权重地址：<span className="m-mono">{v.weightUri}</span></span>
                        <span>格式：{v.format}</span>
                        <span>大小：{v.sizeGb ? `${v.sizeGb} GB` : '未填'}</span>
                        <span>精度：{v.precision}</span>
                      </div>

                      {errMsg && <div className="m-msg err" data-testid="version-error">{errMsg}</div>}
                      {!errMsg && v.status === 'valid' && (
                        <div className="m-msg ok">{v.validateNote || '模拟校验通过：权重地址可读，格式与精度合法'}{v.validatedAt ? `（校验时间 ${v.validatedAt.replace('T', ' ').slice(0, 19)}）` : ''}</div>
                      )}
                      {!errMsg && v.status === 'pending' && (
                        <div className="m-msg muted">待校验：点击“模拟校验”检查权重地址是否可读（示例：mock://weights/{selectedModel.id}/V1）。</div>
                      )}
                      {!errMsg && v.status === 'disabled' && (
                        <div className="m-msg muted">版本已停用；点击“启用”后恢复可用（未校验过则回到待校验）。</div>
                      )}
                      {runningLines.length > 0 && v.status !== 'disabled' && (
                        <div className="m-msg warn">
                          被运行中产线 {runningLines.map((l) => l.id).join('、')} 引用，禁止停用；需先停止或下线相关产线。
                        </div>
                      )}
                      {!isRecipeEligibleModel(selectedModel) && (
                        <div className="m-msg warn" data-testid="version-scope-hint">
                          {recipeScopeError(selectedModel)}；该类别不可创建配方、不跳转生产配方。
                        </div>
                      )}
                      {isRecipeEligibleModel(selectedModel) && v.status !== 'valid' && (
                        <div className="v3-help">校验通过后可点击“创建配方”，携带 {selectedModel.id} / {v.version} 前往生产配方新建配方。</div>
                      )}
                      {isRecipeEligibleModel(selectedModel) && v.status === 'valid' && (
                        <div className="v3-help">校验通过后可点击“创建配方”，携带 {selectedModel.id} / {v.version} 前往生产配方新建配方。</div>
                      )}
                    </div>
                  );
                })
              )}
            </DrawerSection>

            <DrawerSection title="关联配方" desc="引用本模型（任意版本）的生产配方；仅文本生成类模型可进入配方与 QA。">
              {modelRecipes.length === 0 ? (
                <div className="m-card dim v3-muted">
                  {isRecipeEligibleModel(selectedModel)
                    ? '暂无配方。可对已校验通过的版本点击“创建配方”前往生产配方。'
                    : `暂无配方；${MODEL_SCOPE_HINT}。`}
                </div>
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table">
                    <thead>
                      <tr><th>配方</th><th>模型版本</th><th>状态</th><th>有效基线</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {modelRecipes.map((r) => (
                        <tr key={r.id}>
                          <td>{r.id} · {r.name}</td>
                          <td className="m-mono">{r.versionId}</td>
                          <td><Tag tone={r.status === 'published' ? 'ok' : r.status === 'disabled' ? 'ghost' : 'warn'}>{r.status === 'draft' ? '草稿' : r.status === 'pending_eval' ? '待评测' : r.status === 'approved' ? '已通过' : r.status === 'published' ? '已发布' : '已停用'}</Tag></td>
                          <td>{r.baselineId ? <span className="m-mono">{r.baselineId}</span> : '—'}</td>
                          <td>
                            <button className="v3-btn ghost sm" onClick={() => navigate(`/models/recipes?id=${encodeURIComponent(r.id)}`)}>查看配方</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </DrawerSection>

            <DrawerSection title="关联产线" desc="使用本模型版本的生产线。">
              {modelLines.length === 0 ? (
                <div className="m-card dim v3-muted">暂无产线使用本模型。</div>
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table">
                    <thead>
                      <tr><th>产线</th><th>模型版本</th><th>配方</th><th>拓扑</th><th>状态</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {modelLines.map((l) => (
                        <tr key={l.id}>
                          <td>{l.id} · {l.name}</td>
                          <td className="m-mono">{l.versionId}</td>
                          <td className="m-mono">{l.recipeId}</td>
                          <td>{l.topology === 'pd' ? 'PD 分离' : 'PD 混合'}</td>
                          <td><Tag tone={l.status === 'running' ? 'ok' : l.status === 'failed' ? 'err' : 'ghost'}>{l.status === 'running' ? '运行中' : l.status === 'stopped' ? '已停止' : l.status === 'draft' ? '草稿' : l.status === 'offline' ? '已下线' : l.status}</Tag></td>
                          <td>
                            <button className="v3-btn ghost sm" onClick={() => navigate(`/production-line/lines?id=${encodeURIComponent(l.id)}`)}>查看产线</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </DrawerSection>
          </>
        )}
      </Drawer>

      <Modal
        open={addVersionOpen}
        title={selectedModel ? `录入权重版本 · ${selectedModel.name}` : '录入权重版本'}
        onClose={() => setAddVersionOpen(false)}
        width={560}
        testId="version-form"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setAddVersionOpen(false)} disabled={busyKey === 'add-version'}>取消</button>
            <LoadingButton busy={busyKey === 'add-version'} onClick={() => void submitVersion()} data-testid="btn-submit-version">保存版本</LoadingButton>
          </>
        )}
      >
        <div className="m-row-between" style={{ marginBottom: 10 }}>
          <div className="v3-help">保存后状态为“待校验”；仅 mock://weights/… 地址在开关关闭时可通过模拟校验。</div>
          <button className="v3-btn ghost sm" data-testid="btn-fill-version-sample" onClick={fillVersionSample}>一键填入样例</button>
        </div>
        {versionError && <AlertBar tone="err"><span data-testid="version-form-error">{versionError}</span></AlertBar>}
        <div className="v3-form-grid">
          <div className="v3-field">
            <label className="v3-label">版本号<span className="req">*</span></label>
            <input
              className="v3-input"
              name="version"
              placeholder="如 V1"
              value={versionForm.version}
              onChange={(e) => setVersionForm((f) => ({ ...f, version: e.target.value }))}
            />
          </div>
          <div className="v3-field">
            <label className="v3-label">权重地址<span className="req">*</span></label>
            <input
              className="v3-input m-mono"
              name="weightUri"
              placeholder={`mock://weights/${selectedModel?.id || 'M01'}/V1`}
              value={versionForm.weightUri}
              onChange={(e) => setVersionForm((f) => ({ ...f, weightUri: e.target.value }))}
            />
          </div>
          <div className="v3-field">
            <label className="v3-label">格式</label>
            <select
              className="v3-select"
              name="format"
              value={versionForm.format}
              onChange={(e) => setVersionForm((f) => ({ ...f, format: e.target.value }))}
            >
              {FORMAT_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </div>
          <div className="v3-field">
            <label className="v3-label">大小（GB）</label>
            <input
              className="v3-input"
              name="sizeGb"
              type="number"
              min={0}
              step={1}
              placeholder="64"
              value={versionForm.sizeGb}
              onChange={(e) => setVersionForm((f) => ({ ...f, sizeGb: e.target.value }))}
            />
          </div>
          <div className="v3-field">
            <label className="v3-label">精度</label>
            <select
              className="v3-select"
              name="precision"
              value={versionForm.precision}
              onChange={(e) => setVersionForm((f) => ({ ...f, precision: e.target.value }))}
            >
              {PRECISION_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!editingVersion && !!selectedModel}
        title={editingVersion ? `修改权重版本 · ${editingVersion.version}` : '修改权重版本'}
        onClose={() => setEditVersionId(null)}
        width={560}
        testId="version-edit-form"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => setEditVersionId(null)} disabled={busyKey === 'edit-version'}>取消</button>
            <LoadingButton busy={busyKey === 'edit-version'} onClick={() => void submitEditVersion()} data-testid="btn-submit-edit-version">保存修改</LoadingButton>
          </>
        )}
      >
        {editError && <AlertBar tone="err"><span data-testid="version-edit-error">{editError}</span></AlertBar>}
        <AlertBar tone="info">修改权重地址/格式/精度/大小后，版本状态回到“待校验”，需重新执行模拟校验。</AlertBar>
        <div className="v3-form-grid">
          <div className="v3-field full">
            <label className="v3-label">权重地址<span className="req">*</span></label>
            <input
              className="v3-input m-mono"
              name="editWeightUri"
              placeholder="mock://weights/M01/V1"
              value={editForm.weightUri}
              onChange={(e) => setEditForm((f) => ({ ...f, weightUri: e.target.value }))}
            />
            <div className="v3-help">失败示例地址（非 mock://weights/…）可修改为 mock://weights/&lt;模型ID&gt;/&lt;版本&gt; 后重新校验。</div>
          </div>
          <div className="v3-field">
            <label className="v3-label">格式</label>
            <select
              className="v3-select"
              name="editFormat"
              value={editForm.format}
              onChange={(e) => setEditForm((f) => ({ ...f, format: e.target.value }))}
            >
              {FORMAT_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </div>
          <div className="v3-field">
            <label className="v3-label">大小（GB）</label>
            <input
              className="v3-input"
              name="editSizeGb"
              type="number"
              min={0}
              step={1}
              value={editForm.sizeGb}
              onChange={(e) => setEditForm((f) => ({ ...f, sizeGb: e.target.value }))}
            />
          </div>
          <div className="v3-field">
            <label className="v3-label">精度</label>
            <select
              className="v3-select"
              name="editPrecision"
              value={editForm.precision}
              onChange={(e) => setEditForm((f) => ({ ...f, precision: e.target.value }))}
            >
              {PRECISION_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </div>
        </div>
      </Modal>
    </div>
  );
}