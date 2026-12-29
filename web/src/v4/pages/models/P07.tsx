
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { modelsActions as a, modelsSelectors as x } from '../../mock/models';
import { useV4Store } from '../../mock/store';
import type { ImageVersion } from '../../mock/types';
import { Detail, Details, distinct, Filter, Grid, input, Page, select, time, useActions, type Values } from '../compute/DomainUI';

export default function P07Page() {
  const s = useV4Store();
  const query = new URLSearchParams(location.search);
  const [id, setId] = useState(query.get('image') || '');
  const [machine, setMachine] = useState(query.get('model') || '');
  const [framework, setFramework] = useState('');
  const [status, setStatus] = useState('');
  const image = s.images.find((i) => i.id === id);
  const action = useActions();
  const machines = s.catalog.machineModels.map((m) => m.model);
  function form(i?: ImageVersion) {
    return {
      fields: (v: Values) => {
        const ascend = (v.nodeModel || i?.models[0] || machine || 'H800').includes('910B');
        return [input('repo', '镜像仓库', i?.repo || 'registry.local/inference'), input('tag', '标签', i ? '' : 'vllm-0.7.2-cuda12.4'),
          select('nodeModel', '适配机型', machines, i?.models[0] || machine || 'H800'),
          input('framework', '框架', i?.framework || (ascend ? 'MindIE' : 'vLLM')),
          input('frameworkVersion', '框架版本', i?.frameworkVersion || (ascend ? '2.0.RC1' : '0.7.2')),
          input('runtime', '运行环境', i?.runtime || (ascend ? 'CANN 8.0' : 'CUDA 12.4')),
          input('digest', '内容摘要', i ? '' : 'sha256:demo072124'), input('driverReq', '驱动条件', i?.driverReq, false),
          input('note', '说明', '', false)];
      },
      submit: (v: Values) => {
        const p = { ...v, repo: v.repo, tag: v.tag, framework: v.framework, models: [v.nodeModel] };
        setId((i ? a.copyImage(i.id, p) : a.addImage(p)).id);
      },
    };
  }
  const reference = image && x.modelReferences(s, image.id, 'image');
  const alternatives = image ? s.images.filter((i) => i.id !== image.id && i.status === '已启用' && i.models.some((m) => image.models.includes(m))) : [];
  return <Page id="P07" title="推理镜像" description="按版本固定框架、运行环境与内容摘要。" actions={action.button('登记镜像', form(), false, true)}>
    <Panel title="镜像版本">
      {!s.images.length && <p>从零建厂 · 登记 H800 的 vLLM 0.7.2 / CUDA 12.4 镜像，校验后启用。</p>}
      {query.has('return') && <p><a href="/models/recipes?new=1">返回新建生产配方</a></p>}
      <div className="cm-filters">
        <Filter label="机型" options={machines} value={machine} change={setMachine} />
        <Filter label="框架" options={distinct(s.images.map((i) => i.framework))} value={framework} change={setFramework} />
        <Filter label="状态" options={['草稿', '校验失败', '已启用', '停用']} value={status} change={setStatus} />
      </div>
      <Grid headers={['仓库', '标签', '机型', '框架版本', '运行环境', '内容摘要', '校验', '状态']} rows={x.filteredImages(s, machine, framework, status).map((i) => [
        <Btn size="sm" variant="ghost" onClick={() => setId(i.id)}>{i.repo}</Btn>, i.tag, i.models.join('、'), i.framework + ' ' + i.frameworkVersion,
        i.runtime, i.digest, x.imageChecked(s, i) ? '通过' : i.status === '校验失败' ? '失败' : '待校验', <StatusBadge status={i.status} />,
      ])} />
    </Panel>
    {image && reference && <Detail title={image.repo + ':' + image.tag} close={() => setId('')}>
      <Details entries={[[ '机型', image.models.join('、') ], ['框架', image.framework + ' ' + image.frameworkVersion], ['运行环境', image.runtime],
        ['内容摘要', image.digest], ['驱动条件', image.driverReq], ['登记时间', time(image.createdAt)], ['启停', image.status],
        ['校验', x.imageChecked(s, image) ? '通过' : image.status === '校验失败' ? '失败' : '待校验']]} />
      <div className="cm-buttons">
        {action.button('校验镜像', { preview: <p>核对仓库版本、运行环境和内容摘要格式。</p>, submit: () => a.validateImage(image.id) })}
        {action.button(image.status === '已启用' ? '停用镜像' : '启用镜像', {
          preview: image.status === '已启用' ? <p>停用将阻止新引用、扩容和重新部署。在运生产线 {reference.running.map((l) => l.code).join('、') || '无'} 继续运行。</p> : undefined,
          submit: () => a.setImageEnabled(image.id, image.status !== '已启用'),
        }, image.status !== '已启用' && !x.imageChecked(s, image))}
        {action.button('基于版本新建', form(image))}
      </div>
      <h3>关联配方与在运产线</h3>
      <Grid headers={['配方版本', '状态', '在运产线', '复评']} rows={reference.recipes.map((r) => [
        <a href={'/models/recipes?recipe=' + encodeURIComponent(r.id)}>{r.code} · {r.version}</a>, r.status,
        reference.running.filter((l) => l.recipeVersionId === r.id).map((l) => l.code).join('、') || '—',
        <a href={'/models/qa?recipe=' + encodeURIComponent(r.id)}>查看评测记录</a>,
      ])} />
      <h3>替代镜像</h3><Grid headers={['镜像', '适用机型', '环境']} rows={alternatives.map((i) => [
        <Btn size="sm" onClick={() => setId(i.id)}>{i.repo}:{i.tag}</Btn>, i.models.join('、'), i.runtime,
      ])} />
    </Detail>}
    {action.modal}
  </Page>;
}
