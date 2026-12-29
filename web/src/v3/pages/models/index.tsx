import React from 'react';
import type { PageProps } from '../../contract';
import './models.css';
import ModelsRepositoryPage from './p06';
import RecipesPage from './p07';
import BaselinesPage from './p08';
import ImagesPage from './p22';

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/models/repository': ModelsRepositoryPage,
  '/models/images': ImagesPage,
  '/models/recipes': RecipesPage,
  '/models/baselines': BaselinesPage,
};