// M2 页面共享 UI：仅薄封装 + M2 专属组件；通用分页/幂等/空态/错误态复用 m1/common。
import React from 'react';
import { fmt } from '../api';
import {
  M1Head, EmptyBox, ErrorBox, RiskModal, usePagedList, useM1Write, M1Tag, money, num, hitRatioText,
} from '../m1/common';
import type { CapacityConflict, RequirementInput, ServiceSpec } from './types';
import { SIM_NOTE } from './client';

export { EmptyBox, ErrorBox, RiskModal, usePagedList, useM1Write, M1Tag, money, num, hitRatioText };

/** 页面头别名。 */
export const M2Head = M1Head;

/** 只读模拟标签。 */
export function SimTag() {
  return <span className="tag info" title={SIM_NOTE}>只读模拟</span>;
}

/* ---------------- 输入输出并列 Token/s ---------------- */

export function DualSpec({ inputTps, outputTps, compact }: { inputTps: number; outputTps: number; compact?: boolean }) {
  if (compact) {
    return (
      <span className="mono" title={`输入 ${fmt(inputTps)} / 输出 ${fmt(outputTps)} Token/s`}>
        {fmt(inputTps)} / {fmt(outputTps)}
      </span>
    );
  }
  return (
    <span className="mono">
      入 {fmt(inputTps)} · 出 {fmt(outputTps)} <small className="sub">Token/s</small>
    </span>
  );
}

/* ---------------- 标准化规格展示（三输入 → 相同双维） ---------------- */

export function kindLabel(kind: string): string {
  return { independent: '独立吞吐', ratio: '输入:输出比例', units: '标准单元' }[kind] || kind;
}

export function sourceText(src: RequirementInput): string {
  if (src.kind === 'independent') return `独立 ${fmt(src.inputTps)} 入 / ${fmt(src.outputTps)} 出`;
  if (src.kind === 'ratio') return `比例 ${src.ioRatio}（输出 ${fmt(src.outputTps)}）`;
  return `${fmt(src.units)} 单元 × (${fmt(src.unitInputTps)} 入, ${fmt(src.unitOutputTps)} 出)`;
}

export function specSummary(spec: ServiceSpec): string {
  const parts = [`双维 ${fmt(spec.inputTps)} 入 / ${fmt(spec.outputTps)} 出`];
  if (spec.derivation) parts.push(`来源:${kindLabel(spec.derivation)}`);
  if (spec.ruleVersion) parts.push(`规则 v${spec.ruleVersion}`);
  return parts.join(' · ');
}

/* ---------------- 产能冲突展示 ---------------- */

export function ConflictBox({ c }: { c: CapacityConflict }) {
  return (
    <div className="alert err">
      <span className="ai">⛔</span>
      <div>
        <b>产能冲突 CAPACITY_CONFLICT</b>
        <div className="sub mt8">
          最早不足时段：{c.start ? new Date(c.start).toLocaleString('zh-CN') : '-'} ~ {c.end ? new Date(c.end).toLocaleString('zh-CN') : '-'}
        </div>
        <div className="mt8">
          <table className="tbl">
            <thead><tr><th>维度</th><th className="num">需要 required</th><th className="num">可用 available</th><th className="num">缺口 shortfall</th></tr></thead>
            <tbody>
              <tr><td>输入 Token/s</td><td className="num">{fmt(c.required.inputTps)}</td><td className="num">{fmt(c.available.inputTps)}</td><td className="num" style={{ color: 'var(--err)' }}>{fmt(c.shortfall.inputTps)}</td></tr>
              <tr><td>输出 Token/s</td><td className="num">{fmt(c.required.outputTps)}</td><td className="num">{fmt(c.available.outputTps)}</td><td className="num" style={{ color: 'var(--err)' }}>{fmt(c.shortfall.outputTps)}</td></tr>
            </tbody>
          </table>
        </div>
        {c.bottleneck && <div className="sub mt8">瓶颈组：<span className="mono">{c.bottleneck}</span>{c.gap ? ` · 待补量：${c.gap}` : ''}</div>}
      </div>
    </div>
  );
}

/* ---------------- 权限受限字段 ---------------- */

/** 成本/毛利/金额字段：未获分授时隐藏受限值（不泄露），已授权展示。 */
export function GuardedAmount({ canSee, value, unit }: { canSee: boolean; value?: string | number; unit?: string }) {
  if (!canSee) return <span className="sub" title="需成本/毛利/金额单独授权">🔒 已隐藏</span>;
  return <span className="mono">{value === undefined || value === '' ? '-' : `${value}${unit || ''}`}</span>;
}

/* ---------------- 高风险确认默认文案 ---------------- */

export const RISK_TEMPLATES: Record<string, { action: string; impacts: string[]; confirmLabel: string }> = {
  terminate: {
    action: '终止合同并释放全部锁定产能',
    impacts: ['释放该合同名下所有产能锁定（分片回 idle）', '服务项/权益随之失效（不可恢复）', '写审计，需操作人确认与原因'],
    confirmLabel: '确认终止并释放',
  },
  release: {
    action: '释放产能锁定（分片回 idle）',
    impacts: ['释放锁定分片回空闲状态并解除合同保障占用', '解除后该时段产能可被其他合同抢占', '写审计，需操作人确认与原因'],
    confirmLabel: '确认释放',
  },
  change: {
    action: '合同变更：先校验新方案再替换旧分配',
    impacts: ['系统先按新方案校验产能，冲突则保留旧分配', '替换成功后旧分配释放、新分配锁定', '版本 +1，需操作人确认与原因'],
    confirmLabel: '确认变更',
  },
  move: {
    action: '迁移锁定（整套分配为单位切换）',
    impacts: ['整套分配一次性切换，不做部分迁移', '目标分片冲突时保留原分配', '版本 +1，需操作人确认与原因'],
    confirmLabel: '确认迁移',
  },
};