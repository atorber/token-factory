/** V3 页面组件统一契约（Track 只能 import 此文件与 v3 公共模块）。 */
export interface PageProps {
  navigate: (path: string, opts?: { replace?: boolean }) => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;
  query: URLSearchParams;
}