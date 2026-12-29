import type { ComponentType } from 'react';
import type { PageProps } from '../../contract';
import { FactoryPage } from './Factory';
import { UsersPage } from './Users';
import { AlertsPage } from './Alerts';
import { AuditPage } from './Audit';

export const pages: Record<string, ComponentType<PageProps>> = {
  '/system/factory': FactoryPage,
  '/system/users': UsersPage,
  '/system/alerts': AlertsPage,
  '/system/audit': AuditPage,
};
