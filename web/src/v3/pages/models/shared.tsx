import React, { useRef, useState } from 'react';
import type { ActionResult, BaselineRecord, LineRecord, ModelRecord, ModelVersion, RecipeRecord, V3State } from '../../mock/types';
import { Tag } from '../../shell/ui';
import { fmtInt } from '../../format';

export type Note = { tone: 'ok' | 'err' | 'warn' | 'info'; msg: string } | null;

export function VersionStatusTag({ status }: { status: ModelVersion['status'] }) {
  const meta: Record<ModelVersion['status'], { label: string; tone: 'ok' | 'err' | 'warn' | 'ghost' }> = {
    pending: { label: '待校验', tone: 'warn' },
    valid: { label: '可用', tone: 'ok' },
    invalid: { label: '校验失败', tone: 'err' },
    disabled: { label: '停用', tone: 'ghost' },
  };
  const m = meta[status] || { label: status, tone: 'ghost' as const };
  return <Tag tone={m.tone} dot>{m.label}</Tag>;
}

export function RecipeStatusTag({ status }: { status: RecipeRecord['status'] }) {
  const meta: Record<RecipeRecord['status'], { label: string; tone: 'ok' | 'err' | 'warn' | 'info' | 'ghost' }> = {
    draft: { label: '草稿', tone: 'ghost' },
    pending_eval: { label: '待评测', tone: 'warn' },
    approved: { label: '已通过', tone: 'info' },
    published: { label: '已发布', tone: 'ok' },
    disabled: { label: '已停用', tone: 'ghost' },
  };
  const m = meta[status] || { label: status, tone: 'ghost' as const };
  return <Tag tone={m.tone} dot>{m.label}</Tag>;
}

export function BaselineStatusTag({ status }: { status: BaselineRecord['status'] }) {
  const meta: Record<BaselineRecord['status'], { label: string; tone: 'ok' | 'err' | 'warn' | 'info' | 'ghost' }> = {
    draft: { label: '草稿', tone: 'warn' },
    published: { label: '已发布', tone: 'ok' },
    replaced: { label: '被替换', tone: 'ghost' },
    disabled: { label: '停用', tone: 'ghost' },
  };
  const m = meta[status] || { label: status, tone: 'ghost' as const };
  return <Tag tone={m.tone} dot>{m.label}</Tag>;
}

export function QualityTag({ result }: { result: BaselineRecord['qualityResult'] }) {
  const meta: Record<BaselineRecord['qualityResult'], { label: string; tone: 'ok' | 'err' | 'warn' }> = {
    pass: { label: '质量通过', tone: 'ok' },
    pending: { label: '质量待定', tone: 'warn' },
    fail: { label: '质量未通过', tone: 'err' },
  };
  const m = meta[result] || { label: result, tone: 'warn' as const };
  return <Tag tone={m.tone}>{m.label}</Tag>;
}

export function recipeSourceLabel(r: Pick<RecipeRecord, 'source'>): string {
  return r.source === 'preset' ? '预置' : '自定义';
}

export function topologyLabel(t: RecipeRecord['topology']): string {
  return t === 'pd' ? 'PD 分离' : 'PD 混合';
}

export function effectiveBaselineFor(state: V3State, recipeId: string, recipeVersion: number): BaselineRecord | undefined {
  return state.baselines.find((b) => b.recipeId === recipeId && b.recipeVersion === recipeVersion && b.status === 'published');
}

export function baselinesForRecipe(state: V3State, recipeId: string): BaselineRecord[] {
  return state.baselines.filter((b) => b.recipeId === recipeId);
}

export function linesForRecipe(state: V3State, recipeId: string): LineRecord[] {
  return state.lines.filter((l) => l.recipeId === recipeId);
}

/** 与基线相关的产线：同配方产线，或投产快照/当前引用指向该基线。 */
export function linesForBaseline(state: V3State, b: BaselineRecord): LineRecord[] {
  return state.lines.filter((l) => l.recipeId === b.recipeId || l.baselineId === b.id || l.baselineSnapshot?.code === b.code);
}

export function runningLinesForVersion(state: V3State, modelId: string, versionId: string): LineRecord[] {
  return state.lines.filter((l) => l.modelId === modelId && l.versionId === versionId && l.status === 'running');
}

export function modelVersionStatusLabel(status: ModelVersion['status']): string {
  return { pending: '待校验', valid: '可用', invalid: '校验失败', disabled: '停用' }[status] || status;
}

export function validVersions(state: V3State): Array<{ model: ModelRecord; version: ModelVersion }> {
  const out: Array<{ model: ModelRecord; version: ModelVersion }> = [];
  for (const m of state.models) {
    for (const v of m.versions) {
      if (v.status === 'valid') out.push({ model: m, version: v });
    }
  }
  return out;
}

export function recipeModelLabel(state: V3State, r: RecipeRecord): string {
  const m = state.models.find((x) => x.id === r.modelId);
  return `${r.modelId}${m ? ` ${m.name}` : ''} · ${r.versionId}`;
}

export function fmtSnapshot(snap: LineRecord['baselineSnapshot'] | undefined | null): string {
  if (!snap) return '—';
  return `${snap.code} · 输入 ${fmtInt(snap.inputThroughput)} / 命中 ${snap.hitRatePct}% / 输出 ${fmtInt(snap.outputThroughput)}`;
}

export function fmtScale(s: BaselineRecord['testScale']): string {
  return s.label || `${s.nodes} 台 ${s.cards} 卡`;
}

/** 阻止重复提交并让按钮呈现“提交中…”的通用异步锁。 */
export function useLockedAction() {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyRef = useRef(false);
  async function run(key: string, fn: () => ActionResult<any>): Promise<ActionResult<any> | null> {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusyKey(key);
    await new Promise((resolve) => setTimeout(resolve, 45));
    try {
      return fn();
    } finally {
      busyRef.current = false;
      setBusyKey(null);
    }
  }
  return { busyKey, run };
}

export function NoteBar({ note }: { note: Note }) {
  if (!note) return null;
  return <div className={`m-msg ${note.tone}`}>{note.msg}</div>;
}

export function DrawerSection({
  title, desc, actions, children,
}: { title: React.ReactNode; desc?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="m-section">
      <div className="m-section-h">
        <div>
          <div className="m-section-title">{title}</div>
          {desc && <div className="m-section-desc">{desc}</div>}
        </div>
        {actions && <div className="m-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}