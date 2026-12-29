import { useState, type FormEvent } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store } from '../../mock';
import { updateFactorySettings } from '../../mock/actions-infra';
import type { Factory } from '../../mock/types';
import { AlertBar, EmptyState, KeyValue, LoadingButton, PageHeader, Tag } from '../../shell/ui';
import { dateTime, Field, Select } from './shared';

export function FactoryPage(props: PageProps) {
  const { state, scenario, identityEpoch } = useV3Store();
  const factory = state.factory;
  return <div className="v3-page" data-testid="page-P18">
    <PageHeader title="工厂设置" subtitle="管理工厂基本资料、所属中心和模拟环境。" actions={factory &&
      <button className="v3-btn" onClick={() => props.navigate('/system/audit?object=' + encodeURIComponent(factory.id))}>查看变更日志</button>} />
    {factory ? <FactoryForm key={JSON.stringify([scenario, identityEpoch, factory])} factory={factory} {...props} /> :
      <section className="v3-card"><div className="v3-card-b">
        <EmptyState icon="building" title="尚未建立工厂" desc="请先登记算力中心，再在该中心创建工厂。"
          action={<button className="v3-btn primary" onClick={() => props.navigate('/compute/centers')}>前往算力中心</button>} />
      </div></section>}
  </div>;
}

function FactoryForm({ factory, navigate, notify }: PageProps & { factory: Factory }) {
  const { state, actions, tx, identity, identityInfo } = useV3Store();
  const [name, setName] = useState(factory.name);
  const [code, setCode] = useState(factory.code);
  const [owner, setOwner] = useState(factory.owner);
  const [gatewayUrl, setGatewayUrl] = useState(factory.gatewayUrl);
  const [centerId, setCenterId] = useState(factory.centerId);
  const [error, setError] = useState('');
  const operating = factory.status === 'operating';
  const lockOwnership = operating || factory.ownershipLocked || state.lines.length > 0;
  const lockTimezone = operating || factory.timezoneLocked;
  const center = state.centers.find((item) => item.id === factory.centerId);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = { name, owner, gatewayUrl, centerId: lockOwnership ? undefined : centerId };
    const nextCode = code.trim();
    if (!lockOwnership && !nextCode) {
      setError('请输入工厂编码。');
      return;
    }
    const result = lockOwnership || nextCode === factory.code
      ? actions.updateFactorySettings(payload)
      : tx((draft) => {
        const result = updateFactorySettings(draft, payload, { identity, actor: identityInfo.name, role: identityInfo.roleLabel });
        if (!result.ok || !draft.factory) return { ok: false, error: result.error || '保存工厂设置失败' };
        // The base action accepts code in its payload but does not apply it.
        draft.factory.code = nextCode;
        const record = draft.audit.at(-1);
        if (record?.action === 'factory.update' && record.after && typeof record.after === 'object') {
          record.after = { ...record.after, code: nextCode };
        }
      }, { objectType: 'factory', objectId: factory.id, objectName: factory.name });
    if (!result.ok) {
      setError(result.error || '保存工厂设置失败');
      return;
    }
    setError('');
    notify('工厂设置已保存，可在操作日志中查看变更。', 'ok');
  }

  return <div className="v3-grid-2">
    <section className="v3-card">
      <div className="v3-card-h"><span className="v3-card-title">基本资料</span><Tag tone={operating ? 'ok' : 'info'}>{operating ? '已投产' : '建设中'}</Tag></div>
      <div className="v3-card-b">
        {(lockOwnership || lockTimezone) && <div data-testid="factory-locked-tip">
          <AlertBar tone="info">投产后保护工厂编码、中心归属及统计时区，以保持历史成本和统计口径一致。名称、负责人和统一网关地址仍可修改。</AlertBar>
        </div>}
        <form data-testid="ffactory-form" onSubmit={save}>
          <div className="v3-form-grid">
            <Field label="工厂名称"><input className="v3-input" value={name} onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="工厂编码"><input className="v3-input" value={code} onChange={(event) => setCode(event.target.value)} disabled={lockOwnership} /></Field>
            <Field label="所属中心">{lockOwnership
              ? <input className="v3-input" value={center ? center.code + ' · ' + center.name : factory.centerId} disabled />
              : <Select label="所属中心" value={centerId} onChange={setCenterId} options={state.centers.map((item) => [item.id, item.code + ' · ' + item.name])} />}
            </Field>
            <Field label="负责人"><input className="v3-input" value={owner} onChange={(event) => setOwner(event.target.value)} /></Field>
            <Field label="统计时区"><input className="v3-input" value={factory.timezone} disabled={lockTimezone} readOnly /></Field>
            <Field label="统一网关地址" full><input className="v3-input" value={gatewayUrl} onChange={(event) => setGatewayUrl(event.target.value)} /></Field>
          </div>
          {error && <p role="alert" className="v3-error-text">{error}</p>}
          <div className="v3-form-actions"><LoadingButton type="submit" data-testid="btn-save-factory">保存设置</LoadingButton></div>
        </form>
      </div>
    </section>
    <div>
      <section className="v3-card">
        <div className="v3-card-h"><span className="v3-card-title">中心归属</span></div>
        <div className="v3-card-b">
          <KeyValue items={[
            { label: '中心编码', value: center?.code || factory.centerId },
            { label: '中心名称', value: center?.name || '—' },
            { label: '地域', value: center?.region || '—' },
            { label: '机房', value: center?.room || '—' },
          ]} />
          <div className="v3-form-actions"><button className="v3-btn sm" onClick={() => navigate('/compute/centers?id=' + encodeURIComponent(factory.centerId))}>查看所属中心</button></div>
        </div>
      </section>
      <section className="v3-card">
        <div className="v3-card-h"><span className="v3-card-title">模拟环境</span><Tag tone="info">V3 隔离 Mock</Tag></div>
        <div className="v3-card-b">
          <KeyValue cols={1} items={[
            { label: '模拟时钟', value: dateTime(state.clock) },
            { label: '扩展效率', value: '1（演示固定值）' },
            { label: '最近更新', value: dateTime(factory.updatedAt) },
            { label: '变更记录', value: '保存设置后可按工厂对象在操作日志中查询。' },
          ]} />
        </div>
      </section>
    </div>
  </div>;
}
