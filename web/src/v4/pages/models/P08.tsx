
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { modelsActions as a, modelsSelectors as x } from '../../mock/models';
import { useV4Store, getRole } from '../../mock/store';
import type { RecipeVersion } from '../../mock/types';
import { Detail, Details, Filter, Grid, input, option, Page, select, useActions, type Values } from '../compute/DomainUI';

function advancedValue(value: unknown) {
  return typeof value === 'string' ? value : value ? JSON.stringify(value) : '';
}

export default function P08Page() {
  const s = useV4Store();
  const query = new URLSearchParams(location.search);
  const [id, setId] = useState(query.get('recipe') || '');
  const [version, setVersion] = useState('');
  const [machine, setMachine] = useState('');
  const [topology, setTopology] = useState('');
  const [status, setStatus] = useState('');
  const action = useActions();
  const r = s.recipes.find((item) => item.id === id);
  const image = s.images.find((i) => i.id === r?.imageId);
  const weight = s.weights.find((w) => w.id === r?.weightId);
  const parent = r && x.recipeParent(s, r.id);
  const versions = s.modelVersions.filter((v) => x.isTextModel(s, v.modelId) && v.status !== '停用');
  const showVersion = (id: string) => {
    const v = s.modelVersions.find((item) => item.id === id);
    return (s.models.find((m) => m.id === v?.modelId)?.name || '') + ' · ' + (v?.version || id);
  };
  function form(source?: RecipeVersion, edit = false) {
    const first = versions[0]?.id || '';
    const baseModel = source?.nodeModel || 'H800';
    const spec = source?.instanceSpec;
    const i = source?.inference;
    const p = source?.parallel;
    const pSize = spec?.pSpec?.match(/^(\d+) 台 × (\d+) 卡$/);
    const dSize = spec?.dSpec?.match(/^(\d+) 台 × (\d+) 卡$/);
    return {
      defaults: { modelVersionId: source?.modelVersionId || first, nodeModel: baseModel, weightId: source?.weightId || '',
        imageId: source?.imageId || '', topology: spec?.topology || '混合' },
      onChange: (v: Values, key: string) => {
        if (key === 'nodeModel') {
          const changed = { ...v, imageId: '', cards: String(s.catalog.machineModels.find((m) => m.model === v.nodeModel)?.cardsPerNode ?? 8), memory: '',
            tp: String(s.catalog.machineModels.find((m) => m.model === v.nodeModel)?.cardsPerNode ?? 8), pp: '1', dp: '1', ep: '1', collective: '', args: '', env: '', kvTransport: '' };
          return changed;
        }
        if (key === 'modelVersionId') return { ...v, weightId: '', context: String(s.modelVersions.find((item) => item.id === v.modelVersionId)?.maxContext ?? '') };
        return v;
      },
      fields: (v: Values) => {
        const selectedModel = v.nodeModel || baseModel;
        const selectedVersion = v.modelVersionId || first;
        const changedModel = selectedModel !== baseModel;
        const cards = s.catalog.machineModels.find((m) => m.model === selectedModel)?.cardsPerNode ?? 8;
        const model = s.modelVersions.find((item) => item.id === selectedVersion);
        const imgs = s.images.filter((item) => item.status === '已启用' && item.models.includes(selectedModel));
        return [
          input('name', '配方名称', source?.name || 'H800 混合配方'),
          ...(!edit ? [input('code', '配方编码', source?.code || (s.recipes.length ? '' : 'R01'), false),
            input('version', '版本号', source ? 'v' + ((Number(source.version.replace(/^v/, '')) || 1) + 1) : 'v1')] : []),
          select('modelVersionId', '文本模型版本', versions.map((item) => option(item.id, showVersion(item.id))), selectedVersion),
          select('weightId', '已校验权重', s.weights.filter((w) => w.modelVersionId === selectedVersion && w.status === '已校验').map((w) => option(w.id, w.code + ' · ' + w.precision))),
          select('nodeModel', '机型', s.catalog.machineModels.map((m) => m.model), baseModel),
          select('imageId', '已启用匹配镜像', imgs.map((item) => option(item.id, item.tag + ' · ' + item.framework + ' ' + item.frameworkVersion + ' · ' + item.runtime))),
          select('topology', '拓扑', ['混合', '分离'], spec?.topology || '混合'), input('nodes', '单实例节点数（整机独占）', spec?.nodesPerInstance ?? 1, true, 'number'),
          input('cards', '单节点卡数', changedModel ? cards : spec?.cardsPerNode ?? cards, true, 'number'),
          input('memory', '单节点最低显存 GB', changedModel ? '' : spec?.memoryGb, false, 'number'),
          ...(v.topology === '分离' ? [input('pNodes', 'P · 单实例节点数', pSize?.[1] || 1, true, 'number'),
            input('pCards', 'P · 单节点卡数', pSize?.[2] || cards, true, 'number'),
            input('dNodes', 'D · 单实例节点数', dSize?.[1] || 1, true, 'number'),
            input('dCards', 'D · 单节点卡数', dSize?.[2] || cards, true, 'number'),
            input('kvTransport', 'KV 传输条件', changedModel ? '' : spec?.kvTransport)] : []),
          input('tp', 'TP', changedModel ? cards : p?.tp ?? cards, true, 'number'), input('pp', 'PP', changedModel ? 1 : p?.pp ?? 1, true, 'number'),
          input('dp', 'DP', changedModel ? 1 : p?.dp ?? 1, true, 'number'), input('ep', 'EP', changedModel ? 1 : p?.ep ?? 1, true, 'number'),
          input('context', '最大上下文', i?.maxContext ?? model?.maxContext, true, 'number'),
          input('concurrency', '最大并发', i?.maxConcurrency ?? 32, true, 'number'), input('batch', '批量', i?.batchSize ?? 16, true, 'number'),
          input('memoryRatio', '显存比例', i?.gpuMemUtil ?? .9, true, 'number'), input('kvCache', 'KV Cache', i?.kvCache || '自动'),
          select('prefix', '前缀缓存', ['启用', '关闭'], i?.prefixCache === false ? '关闭' : '启用'),
          select('chunked', '分块预填充', ['启用', '关闭'], i?.chunkedPrefill === false ? '关闭' : '启用'),
          select('speculative', '推测解码', ['启用', '关闭'], i?.speculativeDecoding ? '启用' : '关闭'),
          input('collective', '集合通信', changedModel ? '' : String(source?.advanced?.collective || ''), false),
          input('args', '启动参数', changedModel ? '' : String(source?.advanced?.args || (Array.isArray(source?.advanced?.startupArgs) ? source.advanced.startupArgs.join(' ') : '')), false, 'textarea'),
          input('env', '环境变量', changedModel ? '' : advancedValue(source?.advanced?.env), false, 'textarea'),
        ];
      },
      preview: (v: Values) => {
        const img = s.images.find((item) => item.id === v.imageId && item.models.includes(v.nodeModel));
        const w = s.weights.find((item) => item.id === v.weightId);
        return <><Details entries={[[ '精度（权重）', w?.precision ], ['框架版本（镜像）', img && img.framework + ' ' + img.frameworkVersion], ['运行环境（镜像）', img?.runtime]]} />
          {!s.images.some((item) => item.status === '已启用' && item.models.includes(v.nodeModel)) &&
            <p>当前机型缺少已启用镜像。<a href={'/models/images?return=recipes&model=' + encodeURIComponent(v.nodeModel)}>登记镜像</a></p>}</>;
      },
      submit: (v: Values) => {
        const data = {
          code: v.code, name: v.name, version: v.version, modelVersionId: v.modelVersionId, weightId: v.weightId, imageId: v.imageId, nodeModel: v.nodeModel,
          instanceSpec: { role: (v.topology === '分离' ? 'P' : '混合') as 'P' | '混合', topology: v.topology as '分离' | '混合',
            nodesPerInstance: v.topology === '分离' ? +v.pNodes : +v.nodes, cardsPerNode: v.topology === '分离' ? +v.pCards : +v.cards,
            memoryGb: v.memory ? +v.memory : undefined, pSpec: v.pNodes && v.pNodes + ' 台 × ' + v.pCards + ' 卡',
            dSpec: v.dNodes && v.dNodes + ' 台 × ' + v.dCards + ' 卡', kvTransport: v.kvTransport },
          parallel: { tp: +v.tp, pp: +v.pp, dp: +v.dp, ep: +v.ep },
          inference: { maxContext: +v.context, maxConcurrency: +v.concurrency, batchSize: +v.batch, gpuMemUtil: +v.memoryRatio,
            kvCache: v.kvCache, prefixCache: v.prefix === '启用', chunkedPrefill: v.chunked === '启用', speculativeDecoding: v.speculative === '启用' },
          advanced: { collective: v.collective, args: v.args, env: v.env },
        };
        setId((source ? (edit ? a.updateDraftRecipe(source.id, data) : a.copyRecipe(source.id, data)) : a.addRecipe(data)).id);
      },
    };
  }
  const eligible = r && versions.some((v) => v.id === r.modelVersionId);
  return <Page id="P08" title="生产配方" description="校验推理配置、冻结送评，然后按标准基线发布。" actions={action.button('新建配方', form(), !versions.length, true)}>
    <Panel title="配方版本">
      {!s.recipes.length && <p>从零建厂 · 建立 R01 混合配方，单实例 1 台 8 卡，校验并冻结送评。</p>}
      {!versions.length && <p><a href="/models/repository">先登记文本生成模型及版本</a></p>}
      {query.has('new') && getRole() !== 'viewer' && <p>匹配镜像启用后，可使用「新建配方」继续配置。</p>}
      <div className="cm-filters">
        <Filter label="模型版本" options={versions.map((v) => option(v.id, showVersion(v.id)))} value={version} change={setVersion} />
        <Filter label="机型" options={s.catalog.machineModels.map((m) => m.model)} value={machine} change={setMachine} />
        <Filter label="拓扑" options={['混合', '分离']} value={topology} change={setTopology} />
        <Filter label="状态" options={['草稿', '待评测', '已发布', '停用']} value={status} change={setStatus} />
      </div>
      <Grid headers={['配方版本', '模型', '机型', '拓扑', '实例规格', '状态']} rows={x.filteredRecipes(s, version, machine, topology, status).map((item) => [
        <Btn size="sm" variant="ghost" onClick={() => setId(item.id)}>{item.code} · {item.version} · {item.name}</Btn>,
        showVersion(item.modelVersionId), item.nodeModel, item.instanceSpec.topology,
        item.instanceSpec.nodesPerInstance + ' 台 × ' + item.instanceSpec.cardsPerNode + ' 卡', <StatusBadge status={item.status} />,
      ])} />
    </Panel>
    {r && <Detail title={r.code + ' · ' + r.version + ' · ' + r.name} close={() => setId('')}>
      {!eligible && <p>当前模型版本无法用于配方、评测或在线投产。</p>}
      <div className="cm-buttons">
        {action.button('复制为新版本', form(r), !eligible)}
        {r.status === '草稿' && action.button('修改草稿', form(r, true), !eligible)}
        {action.button('校验配置', { submit: () => a.validateRecipe(r.id) }, !eligible || r.status !== '草稿')}
        {action.button('冻结送评', { preview: <p>冻结后参数变更需要创建新版本，重新评测。</p>, submit: () => a.submitRecipe(r.id) },
          !eligible || r.status !== '草稿' || !x.recipeChecked(s, r.id))}
        {action.button('发布配方', { submit: () => a.publishRecipe(r.id) }, !eligible || !x.standardBaselineOfRecipe(s, r.id) || r.status === '已发布')}
        {action.button('停用配方', { submit: () => a.disableRecipe(r.id) }, r.status !== '已发布')}
        {eligible && <a href={'/models/qa?recipe=' + encodeURIComponent(r.id)}>查看或登记 QA</a>}
      </div>
      <p>投产准入 · {x.recipeDeploymentReasons(s, r.id).join('；') || '配置与标准基线已就绪'}</p>
      <h3>基础配置</h3>
      <Details entries={[[ '模型版本', showVersion(r.modelVersionId) ], ['权重与精度', weight && weight.code + ' · ' + weight.precision],
        ['机型', r.nodeModel], ['镜像', image?.tag], ['框架版本', image && image.framework + ' ' + image.frameworkVersion], ['运行环境', image?.runtime],
        ['拓扑', r.instanceSpec.topology], ['整机独占', r.instanceSpec.nodesPerInstance + ' 台 × ' + r.instanceSpec.cardsPerNode + ' 卡'],
        ['单节点显存', r.instanceSpec.memoryGb], ['P 规格', r.instanceSpec.pSpec], ['D 规格', r.instanceSpec.dSpec], ['KV 传输', r.instanceSpec.kvTransport],
        ['TP / PP / DP / EP', Object.values(r.parallel).join(' / ')], ['校验', x.recipeChecked(s, r.id) ? '通过' : r.status]]} />
      <h3>推理与高级参数</h3><Details entries={[
        ['上下文 / 并发 / 批量', [r.inference.maxContext, r.inference.maxConcurrency, r.inference.batchSize].join(' / ')],
        ['显存比例', r.inference.gpuMemUtil], ['KV Cache', r.inference.kvCache], ['前缀缓存', r.inference.prefixCache ? '启用' : '关闭'],
        ['分块预填充', r.inference.chunkedPrefill ? '启用' : '关闭'], ['推测解码', r.inference.speculativeDecoding ? '启用' : '关闭'],
        ['集合通信', String(r.advanced?.collective || '—')], ['启动参数', advancedValue(r.advanced?.args ?? r.advanced?.startupArgs)], ['环境变量', advancedValue(r.advanced?.env)],
      ]} />
      <h3>版本差异</h3>
      {parent ? <Grid headers={['字段', parent.version, r.version]} rows={(['modelVersionId', 'weightId', 'imageId', 'nodeModel', 'instanceSpec', 'parallel', 'inference', 'advanced'] as const)
        .filter((key) => JSON.stringify(parent[key]) !== JSON.stringify(r[key])).map((key) => [key, JSON.stringify(parent[key]), JSON.stringify(r[key])])} /> : <p>无来源版本。</p>}
      <h3>评测与部署引用</h3>
      <Details entries={[[ '评测次数', s.qaRecords.filter((q) => q.recipeVersionId === r.id).length ], ['标准基线', x.standardBaselineOfRecipe(s, r.id)?.name],
        ['生产线', x.modelReferences(s, r.id, 'recipe').lines.map((l) => l.code).join('、') || '无']]} />
    </Detail>}
    {action.modal}
  </Page>;
}
