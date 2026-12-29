import { useEffect, useMemo, useRef, useState } from 'react';
import type { V4State } from '../mock/types';
import type { Role } from '../permissions';
import { searchObjects } from '../mock/core';
import { navigate } from '../router';
import { Modal, Badge } from '../components/ui';
import { NavIcon } from './icons';

const KIND_LABEL: Record<string, string> = {
  page: '菜单',
  node: '节点',
  customer: '客户',
  productLine: '产品线',
  productionLine: '生产线',
  model: '模型',
  demand: '需求',
  alert: '告警',
  request: '请求',
  gateway: '网关',
  user: '用户',
};

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  state: V4State;
  role: Role;
}

export function CommandPalette({ open, onClose, state, role }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const results = useMemo(() => searchObjects(state, query, role), [state, query, role]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  const choose = (path: string) => {
    navigate(path);
    onClose();
  };

  return (
    <Modal open={open} title="搜索功能与对象" onClose={onClose} width={640} testId="command-palette">
      <div className="v4-search-box">
        <div style={{ position: 'relative' }}>
          <input
            ref={inputRef}
            data-testid="search-input"
            className="v4-input"
            style={{ paddingLeft: 34, height: 38 }}
            placeholder="输入菜单、节点、产品线、生产线、客户、需求或告警…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                const item = results[active];
                if (item) choose(item.path);
              }
            }}
          />
          <span
            style={{
              position: 'absolute',
              left: 11,
              top: '50%',
              transform: 'translateY(-50%)',
              color: '#8894a7',
              display: 'inline-flex',
              pointerEvents: 'none',
            }}
          >
            <NavIcon name="search" size={15} />
          </span>
        </div>
        <div className="v4-search-tip">仅展示当前角色授权范围内的菜单与对象 · ↑↓ 选择 · Enter 打开 · Esc 关闭</div>
      </div>

      {results.length === 0 ? (
        <div className="v4-search-empty">未找到匹配的菜单或对象</div>
      ) : (
        <ul className="v4-search-results">
          {results.map((item, idx) => (
            <li key={`${item.kind}-${item.id}`}>
              <button
                type="button"
                className={`v4-search-result ${idx === active ? 'is-active' : ''}`.trim()}
                data-testid={`search-result-${idx}`}
                onMouseEnter={() => setActive(idx)}
                onClick={() => choose(item.path)}
              >
                <Badge tone={item.kind === 'page' ? 'blue' : 'gray'}>{KIND_LABEL[item.kind] || item.kind}</Badge>
                <span className="v4-search-result-main">
                  <span className="v4-search-result-label">{item.label}</span>
                  {item.sub ? <span className="v4-search-result-sub">{item.sub}</span> : null}
                </span>
                <span className="v4-search-result-path">{item.path.split('?')[0]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
