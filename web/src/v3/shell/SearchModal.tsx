import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../components/Icon';
import { Modal } from './ui';
import type { Identity, V3State } from '../mock/types';
import { scopedSearch } from '../permissions';

export function SearchModal({
  open, onClose, onNavigate, state, identity,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
  state: V3State;
  identity: Identity;
}) {
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      setQ('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const res = useMemo(() => scopedSearch(state, identity, q), [state, identity, q]);

  const pick = (path: string) => {
    onNavigate(path);
    onClose();
  };

  return (
    <Modal open={open} title="搜索页面与对象" onClose={onClose} width={640} testId="search-modal">
      <div className="v3-search-input-wrap">
        <Icon name="search" size={18} />
        <input
          ref={inputRef}
          className="v3-input v3-search-input"
          data-testid="search-input"
          placeholder="搜索页面、节点、集群、模型、配方、产线、服务、应用、请求、告警…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (res.hits[0]) pick(res.hits[0].path);
              else if (res.pages[0]) pick(res.pages[0].path);
            }
            if (e.key === 'Escape') onClose();
          }}
        />
        <kbd className="v3-kbd">Esc</kbd>
      </div>
      <div className="v3-search-results">
        {res.pages.length > 0 && (
          <section className="v3-search-section">
            <div className="v3-search-section-title">页面（{res.pages.length}）</div>
            <div className="v3-search-list">
              {res.pages.slice(0, 10).map((p) => (
                <button key={p.id} className="v3-search-row" onClick={() => pick(p.path)} data-testid={`search-page-${p.id}`}>
                  <span className="v3-search-ic"><Icon name="file-text" size={15} /></span>
                  <span className="v3-search-label">{p.label}</span>
                  <span className="v3-search-sub">{p.id} · {p.path}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {res.hits.length > 0 && (
          <section className="v3-search-section">
            <div className="v3-search-section-title">对象（{res.hits.length}）</div>
            <div className="v3-search-list">
              {res.hits.map((h) => (
                <button key={`${h.type}-${h.id}`} className="v3-search-row" onClick={() => pick(h.path)} data-testid={`search-hit-${h.type}-${h.id}`}>
                  <span className="v3-search-ic"><Icon name="box" size={15} /></span>
                  <span className="v3-search-label">{h.label}</span>
                  <span className="v3-search-sub">{h.type} · {h.sub}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {q.trim() && res.pages.length === 0 && res.hits.length === 0 && (
          <div className="v3-search-empty">
            <div>没有找到匹配“{q}”的页面或对象（仅显示当前身份有权访问的内容）。</div>
          </div>
        )}
        {!q.trim() && (
          <div className="v3-search-hint">输入关键词搜索；结果按当前身份权限过滤。按 Enter 打开首个结果。</div>
        )}
      </div>
    </Modal>
  );
}