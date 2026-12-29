import { useState, type FormEvent } from 'react';
import { Btn, EmptyState, Field, Modal, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { strategyLabel } from '../../format';
import { getRole, useV4Store } from '../../mock/store';
import { BEIJING_TIMEZONE, canUseSystem, factoryCenterLock, systemActions } from '../../mock/system';
import type { Factory, V4State } from '../../mock/types';
import { navigate } from '../../router';
import { Details, FormError } from './details';

const timezoneLabel = '北京时间（UTC+08:00）';

function FactoryEditor({ factory, state, onClose, onSaved }: {
  factory: Factory; state: V4State; onClose: () => void; onSaved: () => void;
}) {
  const [error, setError] = useState('');
  const lock = factoryCenterLock(state);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      systemActions.updateFactorySettings({
        name: String(data.get('name')),
        code: String(data.get('code')),
        owner: String(data.get('owner')),
        centerId: lock ? factory.centerId : String(data.get('centerId')),
        timezone: BEIJING_TIMEZONE,
      });
      onSaved();
    } catch (error) {
      setError((error as Error).message);
    }
  }

  return (
    <Modal open title="编辑工厂资料" onClose={onClose} testId="factory-editor" footer={
      <><Btn onClick={onClose}>取消</Btn><Btn type="submit" form="v4-factory-form" variant="primary">保存</Btn></>
    }>
      <form id="v4-factory-form" onSubmit={save}>
        <Field label="工厂名称" htmlFor="factory-name" required>
          <input className="v4-input" id="factory-name" name="name" maxLength={64} defaultValue={factory.name} required />
        </Field>
        <Field label="工厂编码" htmlFor="factory-code" required hint="1–32 位字母、数字、下划线或连字符。">
          <input className="v4-input" id="factory-code" name="code" maxLength={32} defaultValue={factory.code} required />
        </Field>
        <Field label="算力中心" htmlFor="factory-center" required hint={lock}>
          <select className="v4-select" id="factory-center" name="centerId" defaultValue={factory.centerId} disabled={Boolean(lock)} required>
            {state.centers.map((center) => <option key={center.id} value={center.id}>{center.code} · {center.name}</option>)}
          </select>
        </Field>
        <Field label="负责人" htmlFor="factory-owner" required>
          <input className="v4-input" id="factory-owner" name="owner" maxLength={64} defaultValue={factory.owner} required />
        </Field>
        <Details fields={[[ '时区', timezoneLabel ]]} />
        <FormError message={error} />
      </form>
    </Modal>
  );
}

function FactorySettings({ state, role }: { state: V4State; role: ReturnType<typeof getRole> }) {
  const factory = state.factory;
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const editable = canUseSystem(state, role, 'system:edit');
  const center = state.centers.find((item) => item.id === factory?.centerId);
  const lock = factoryCenterLock(state);

  return (
    <div className="v4-page" data-testid="page-P29">
      <PageHeader title="工厂设置" />
      {factory ? <>
        <Panel title="基础资料" description={lock} actions={editable &&
          <Btn variant="primary" data-testid="edit-factory" onClick={() => { setSaved(false); setEditing(true); }}>编辑资料</Btn>
        }>
          <Details fields={[
            ['工厂名称', factory.name], ['工厂编码', factory.code],
            ['算力中心', center ? `${center.code} · ${center.name}` : factory.centerId],
            ['时区', factory.timezone === BEIJING_TIMEZONE ? timezoneLabel : factory.timezone],
            ['负责人', factory.owner],
          ]} />
          {editable && saved && <p role="status">工厂资料已保存。</p>}
        </Panel>
        <Panel title="网关摘要" actions={<Btn onClick={() => navigate('/scheduling/gateway')}>查看网关</Btn>}>
          {state.gateways.length === 0 ? <EmptyState title="尚无网关入口" description="接入产品线后可在推理网关查看可用目标。" /> :
            state.gateways.map((gateway) => {
              const products = state.productLines.filter((product) => gateway.productLineIds.includes(product.id));
              const policies = state.policies.filter((policy) => policy.status === '生效' && gateway.productLineIds.includes(policy.productLineId));
              return <div className="v4-system-policy" key={gateway.id}>
                <Details fields={[
                  ['入口状态', <StatusBadge status={gateway.status} />],
                  ['产品线', products.map((product) => `${product.code} · ${product.name}`).join('、') || '未接入'],
                  ['健康目标 / 总目标', `${gateway.healthyTargets} / ${gateway.totalTargets}`],
                  ['生效策略', policies.map((policy) => {
                    const product = products.find((item) => item.id === policy.productLineId);
                    return `${product?.code ?? policy.productLineId} · ${strategyLabel(policy.strategy)} v${policy.version}`;
                  }).join('、') || '无生效策略'],
                ]} />
              </div>;
            })}
        </Panel>
        {editable && editing && <FactoryEditor factory={factory} state={state}
          onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setSaved(true); }} />}
      </> : <Panel>
        <EmptyState title="尚未创建工厂" description="前往算力中心登记中心并查看建厂流程。"
          action={<Btn variant="primary" onClick={() => navigate('/compute/centers')}>前往算力中心</Btn>} />
      </Panel>}
    </div>
  );
}

export default function P29Page() {
  const state = useV4Store();
  const role = getRole();
  return <FactorySettings key={`${state.scenario}:${role}:${state.factory?.id ?? ''}`} state={state} role={role} />;
}
