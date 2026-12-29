
import { useState } from 'react';
import { Btn, Panel, StatusBadge } from '../../components/ui';
import { modelsActions as a, modelsSelectors as x } from '../../mock/models';
import { useV4Store } from '../../mock/store';
import type { QaRecord, Vec } from '../../mock/types';
import { beijing, Detail, Details, distinct, Filter, Grid, input, option, Page, select, time, useActions, type Values } from '../compute/DomainUI';

function throughput(value?: Vec | null) {
  return value ? value.in.toLocaleString('en-US') + ' / ' + value.out.toLocaleString('en-US') : '待评测';
}
export default function P09Page() {
  const s = useV4Store();
  const query = new URLSearchParams(location.search);
  const [recipe, setRecipe] = useState(query.get('recipe') || '');
  const [env, setEnv] = useState('');
  const [conclusion, setConclusion] = useState('');
  const [id, setId] = useState('');
  const [baselineId, setBaselineId] = useState('');
  const [comparison, setComparison] = useState<string[]>([]);
  const action = useActions();
  const eligible = s.recipes.filter((r) => {
    const v = s.modelVersions.find((item) => item.id === r.modelVersionId);
    return !!v && x.isTextModel(s, v.modelId);
  });
  const frozen = eligible.filter((r) => ['待评测', '已发布'].includes(r.status));
  const label = (key: string) => {
    const r = s.recipes.find((item) => item.id === key);
    return r ? r.code + ' · ' + r.version + ' · ' + r.name : key;
  };
  const record = s.qaRecords.find((item) => item.id === id);
  const baseline = s.qaBaselines.find((b) => b.id === baselineId);
  const compare = s.qaRecords.filter((q) => comparison.includes(q.id));
  const filtered = x.filteredQa(s, recipe, env, conclusion);
  function publish(q: QaRecord, kind: 'standard' | 'scene') {
    const prior = kind === 'standard' && x.standardBaselineOfRecipe(s, q.recipeVersionId);
    return {
      fields: [input('name', '基线名称', kind === 'standard' ? '标准基线' : q.scene),
        input('effectiveFrom', '生效时间（北京时间）', s.clock.slice(0, 16), true, 'datetime-local'),
        ...(prior ? [input('reason', '替换理由', '', true, 'textarea')] : [])],
      preview: (v: Values) => {
        const impact = x.baselineImpact(s, q, beijing(v.effectiveFrom) || s.clock);
        return <>
          <p>证据 {q.id} · 联合吞吐 {throughput(q.throughput)} Token/s · 命中率 {q.hitRate}%。</p>
          <p>适用环境与规模以评测记录为准。目标规模不匹配时需要补测，当前记录没有外推依据。</p>
          {kind === 'standard' && <>
            <h3>产线影响与重算预览</h3>
            <Grid headers={['产线', '当前标准', '新基线对应标准', '规模依据']} rows={impact.proposed.map((item) => [
              item.line.code, throughput(item.now.standard), throughput(item.estimate), item.exact ? '同规模实测' : '目标规模待评测',
            ])} />
            <Grid headers={['产品线', '当前保障输入 / 输出', '当前保障缺口', '重算有效产能', '重算保障缺口']} rows={impact.ledgers.map((ledger) => [
              ledger.productLineId, throughput(ledger.guaranteed), throughput(ledger.gap), throughput(ledger.projected), throughput(ledger.projectedGap),
            ])} />
          </>}
        </>;
      },
      submit: (v: Values) => {
        const values = { recipeVersionId: q.recipeVersionId, recordId: q.id, name: v.name, effectiveFrom: beijing(v.effectiveFrom), reason: v.reason };
        setBaselineId((kind === 'standard' ? a.publishStandardBaseline(values) : a.publishSceneBaseline(values)).id);
        setId('');
      },
    };
  }
  return <Page id="P09" title="QA 评测" description="追加评测证据，发布标准与场景基线。" actions={action.button('手工登记评测', {
    fields: (v) => {
      const selected = frozen.find((r) => r.id === v.recipeVersionId) || frozen.find((r) => r.id === recipe) || frozen[0];
      return [select('recipeVersionId', '冻结配方版本', frozen.map((r) => option(r.id, label(r.id))), selected?.id),
        input('reviewer', '评测人员', 'QA-值班'), input('testedAt', '评测时间（北京时间）', s.clock.slice(0, 16), true, 'datetime-local'),
        input('environment', '环境', '标准测试环境'), input('scale', '各角色规模', '混合 1 台 × 8 卡'),
        input('scaleNodes', '实测总节点', selected?.instanceSpec.nodesPerInstance || 1, true, 'number'),
        input('cards', '实测总卡数', (selected?.instanceSpec.nodesPerInstance ?? 1) * (selected?.instanceSpec.cardsPerNode ?? 8), true, 'number'),
        input('scene', '场景', '标准文本场景'), input('load', '负载', '输入 5,000 / 输出 1,000 Token/请求，32 并发'),
        input('in', '联合输入吞吐 Token/s', 50000, true, 'number'), input('out', '联合输出吞吐 Token/s', 10000, true, 'number'),
        input('hitRate', '命中率 %', 60, true, 'number'), input('quality', '质量结果', '效果达标'),
        input('stability', '稳定性结果', '稳定性达标'), select('conclusion', '结论', ['通过', '不通过', '待复核'], '通过'),
        input('reportRef', '报告引用', '', false), input('notes', '未达标项与限制', '', v.conclusion === '不通过', 'textarea')];
    },
    submit: (v) => setId(a.addQaRecord({ recipeVersionId: v.recipeVersionId, reviewer: v.reviewer, testedAt: beijing(v.testedAt),
      environment: v.environment, scale: v.scale, scaleNodes: +v.scaleNodes, cards: +v.cards, scene: v.scene, load: v.load,
      throughput: { in: +v.in, out: +v.out }, hitRate: +v.hitRate, quality: v.quality, stability: v.stability,
      conclusion: v.conclusion as QaRecord['conclusion'], reportRef: v.reportRef, notes: v.notes }).id),
  }, !frozen.length, true)}>
    <Panel title="评测记录">
      {!s.qaRecords.length && <p>从零建厂 · 冻结 R01 后登记效果、稳定性和联合吞吐，发布 50,000 / 10,000 Token/s、命中率 60% 的标准基线。</p>}
      {recipe && !eligible.some((r) => r.id === recipe) && <p>此配方版本暂不开放 QA 评测。</p>}
      <div className="cm-filters">
        <Filter label="配方版本" value={recipe} options={eligible.map((r) => option(r.id, label(r.id)))} change={setRecipe} />
        <Filter label="环境" value={env} options={distinct(s.qaRecords.map((q) => q.environment))} change={setEnv} />
        <Filter label="结论" value={conclusion} options={['通过', '不通过', '待复核']} change={setConclusion} />
      </div>
      <Grid headers={['比较', '记录', '配方版本', '环境', '规模', '联合吞吐', '命中率', '结论']} rows={filtered.map((q) => [
        <input aria-label={'比较 ' + q.id} type="checkbox" checked={comparison.includes(q.id)} onChange={(e) =>
          setComparison((current) => e.target.checked ? [...current, q.id] : current.filter((key) => key !== q.id))} />,
        <Btn size="sm" variant="ghost" onClick={() => setId(q.id)}>{q.id}</Btn>, label(q.recipeVersionId), q.environment, q.scale,
        throughput(q.throughput), q.hitRate + '%', <StatusBadge status={q.conclusion} />,
      ])} />
      {compare.length > 1 && <><h3>评测比较</h3><Grid headers={['记录', '环境 / 负载', '规模', '输入 / 输出', '质量 / 稳定性', '结论']}
        rows={compare.map((q) => [q.id, q.environment + ' · ' + q.load, q.scale, throughput(q.throughput), q.quality + ' / ' + q.stability, q.conclusion])} /></>}
    </Panel>
    {(['standard', 'scene'] as const).map((kind) => <Panel key={kind} title={kind === 'standard' ? '标准基线' : '场景基线'}>
      <Grid headers={['基线', '配方版本', '吞吐 Token/s', '命中率', '生效时间', '状态']} rows={s.qaBaselines
        .filter((b) => b.kind === kind && (!recipe || b.recipeVersionId === recipe))
        .map((b) => [<Btn size="sm" variant="ghost" onClick={() => setBaselineId(b.id)}>{b.name}</Btn>, label(b.recipeVersionId),
          throughput(b.points[0]?.throughput), b.points[0] ? b.points[0].hitRate + '%' : '—', time(b.effectiveFrom), <StatusBadge status={x.baselineStatus(s, b)} />])} />
    </Panel>)}
    {record && <Detail title={record.id + ' · ' + label(record.recipeVersionId)} close={() => setId('')}>
      <Details entries={[[ '评测人员', record.reviewer ], ['评测时间', time(record.testedAt)], ['环境', record.environment], ['各角色规模', record.scale],
        ['场景', record.scene], ['负载', record.load], ['联合吞吐 Token/s', throughput(record.throughput)], ['命中率', record.hitRate + '%'],
        ['质量', record.quality], ['稳定性', record.stability], ['结论', record.conclusion], ['未达标项与限制', record.notes],
        ['报告', x.qaReports(s, record).join('、') || '—']]} />
      <p>关键环境、权重、精度、镜像、拓扑或参数变化须重新评测。跨规模应用须有实测或经验证的外推依据。</p>
      <div className="cm-buttons">
        {action.button('关联报告', { fields: [input('ref', '报告引用')], submit: (v) => a.linkQaReport(record.id, v.ref) })}
        {action.button(x.standardBaselineOfRecipe(s, record.recipeVersionId) ? '替换标准基线' : '发布标准基线', publish(record, 'standard'),
          record.conclusion !== '通过' || !frozen.some((r) => r.id === record.recipeVersionId), true)}
        {action.button('发布场景基线', publish(record, 'scene'), record.conclusion !== '通过' || !frozen.some((r) => r.id === record.recipeVersionId))}
      </div>
    </Detail>}
    {baseline && <Detail title={baseline.name} close={() => setBaselineId('')}>
      <Details entries={[[ '配方版本', label(baseline.recipeVersionId) ], ['状态', x.baselineStatus(s, baseline)], ['生效时间', time(baseline.effectiveFrom)],
        ['替换理由', baseline.replaceReason], ['后继基线', baseline.replacedBy]]} />
      <Grid headers={['规模', '吞吐 Token/s', '命中率', '方法', '证据', '结束']} rows={baseline.points.map((p) => [
        p.scaleNodes + ' 台 / ' + p.cards + ' 卡', throughput(p.throughput), p.hitRate + '%', p.method, p.evidenceRef, time(p.effectiveTo ?? undefined),
      ])} />
    </Detail>}
    {action.modal}
  </Page>;
}
