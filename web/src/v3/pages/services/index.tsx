import React from 'react';
import type { PageProps } from '../../contract';
import './services.css';
import { ServicesPage } from './P12';
import { RequestsPage } from './P14';

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/services/bindings': ServicesPage,
  '/services/requests': RequestsPage,
};