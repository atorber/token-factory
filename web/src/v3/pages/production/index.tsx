import type React from 'react';
import type { PageProps } from '../../contract';
import P09 from './P09';
import P10 from './P10';
import P11 from './P11';

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/planning/demands': P09,
  '/capacity/ledger': P10,
  '/production-line/lines': P11,
};