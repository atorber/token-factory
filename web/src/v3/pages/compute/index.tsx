import React from 'react';
import type { PageProps } from '../../contract';
import P02Page from './P02';
import P03Page from './P03';
import P04Page from './P04';
import P05Page from './P05';
import './compute.css';

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/compute/centers': P02Page,
  '/compute/pool': P03Page,
  '/compute/clusters': P04Page,
  '/compute/groups': P05Page,
};

export default P02Page;