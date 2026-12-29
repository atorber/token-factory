
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { modelCategories, modelsActions as a, modelsSelectors as x } from '../../mock/models';
import { useV4Store } from '../../mock/store';
import type { ModelCategory } from '../../mock/types';
import { Detail, Details, Filter, Grid, input, Page, select, split, useActions } from '../compute/DomainUI';

export default function P06Page() {
  const s = useV4Store();
  const [category, setCategory] = useState('');
  const [id, setId] = useState('');
  const m = s.models.find((item) => item.id === id);
  const action = useActions();
  return <Page id="P06" title="模型仓库" description="模型、能力版本与权重按版本登记和校验。" actions={action.button('新增模型', {
    fields: [input('name', '模型名称'), select('category', '类别', modelCategories, '文本生成'), input('vendor', '厂商'),
      input('paramScale', '参数规模', '7B'), input('architecture', '架构', '', false), input('description', '说明', '', false, 'textarea')],
    submit: (v) => setId(a.addModel({ ...v, name: v.name, category: v.category as ModelCategory }).id),
  }, false, true)}>
    <Panel title="模型列表">
      {!s.models.length && <p>从零建厂 · 新增文本生成模型，登记版本，再登记并校验 BF16 权重。</p>}
      <div className="cm-filters"><Filter label="类别" value={category} options={modelCategories} change={setCategory} /></div>
      <Grid headers={['模型', '类别', '厂商', '参数规模', '版本数量']} rows={s.models.filter((item) => !category || item.category === category).map((item) => [
        <Btn size="sm" variant="ghost" onClick={() => setId(item.id)}>{item.name}</Btn>, item.category, item.vendor, item.paramScale, x.versionsOfModel(s, item.id).length,
      ])} />
    </Panel>
    {m && <Detail title={m.name + ' · 模型详情'} close={() => setId('')}>
      {m.category !== '文本生成' && <p>此类别支持版本、权重登记及校验，暂不开放配方、评测及在线投产。</p>}
      <Details entries={[[ '类别', m.category ], ['厂商', m.vendor], ['参数规模', m.paramScale], ['架构', m.architecture], ['说明', m.description]]} />
      {action.button('登记版本', {
        fields: [input('version', '版本号', 'v1'), input('releaseDate', '发布日期', s.clock.slice(0, 10), true, 'date'),
          input('capabilities', '能力（逗号分隔）', m.category === '文本生成' ? '对话,长上下文' : m.category),
          ...(m.category === '文本生成' ? [input('maxContext', '最大上下文', 32768, true, 'number'), input('maxOutput', '最大输出长度', 8192, true, 'number')] : []),
          input('notes', '说明', '', false, 'textarea')],
        submit: (v) => a.addModelVersion({ modelId: m.id, version: v.version, releaseDate: v.releaseDate, capabilities: split(v.capabilities), notes: v.notes,
          maxContext: v.maxContext ? +v.maxContext : undefined, maxOutput: v.maxOutput ? +v.maxOutput : undefined }),
      }, false, true)}
      <h3>模型版本</h3>
      {x.versionsOfModel(s, m.id).map((v) => <details key={v.id} open>
        <summary>{v.version} · {v.releaseDate} · {v.status}</summary>
        <Details entries={[[ '能力', v.capabilities.join('、') ], ['最大上下文', v.maxContext], ['最大输出', v.maxOutput], ['说明', v.notes]]} />
        <div className="cm-buttons">
          {action.button(v.status === '停用' ? '启用版本' : '停用版本', { submit: () => a.setModelVersionEnabled(v.id, v.status === '停用') })}
          {action.button('登记权重', {
            fields: [input('code', '权重编号', 'W-' + v.id + '-BF16'), input('precision', '精度', 'BF16'), input('quantization', '量化', '无', false),
              input('format', '格式', 'safetensors'), input('sizeGb', '大小（GB）', 16, true, 'number'), input('storageRef', '存储引用', 's3://tf-weights/' + v.id),
              input('checksum', '校验值', 'sha256:' + v.id.toLowerCase())],
            submit: (p) => a.addWeight({ modelVersionId: v.id, code: p.code, precision: p.precision, quantization: p.quantization, format: p.format,
              sizeGb: +p.sizeGb, storageRef: p.storageRef, checksum: p.checksum }),
          })}
        </div>
        {x.weightsOfVersion(s, v.id).map((w) => <details key={w.id}>
          <summary>{w.code} · {w.precision} · <StatusBadge status={w.status} /></summary>
          <Details entries={[[ '量化', w.quantization ], ['格式', w.format], ['大小', w.sizeGb + ' GB'], ['存储引用', w.storageRef], ['校验值', w.checksum]]} />
          <div className="cm-buttons">
            {action.button('校验权重', { submit: () => a.validateWeight(w.id) })}
            {action.button(w.status === '停用' ? '启用权重' : '停用权重', { submit: () => a.setWeightEnabled(w.id, w.status === '停用') }, w.status === '草稿')}
          </div>
        </details>)}
      </details>)}
    </Detail>}
    {action.modal}
  </Page>;
}
