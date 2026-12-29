import React from 'react';
import type { PageProps } from '../../contract';
import './models.css';
import ModelsRepositoryPage from './p06';
import RecipesPage from './p07';
import BaselinesPage from './p08';

function ImagesPageStub(_props: PageProps) {
  return (
    <div className="v3-page" data-testid="page-P22">
      <div className="v3-page-head">
        <div>
          <h1 className="v3-page-title">推理镜像</h1>
          <p className="v3-page-sub">P22 推理镜像（共享底座占位，页面 Track 随后替换）。</p>
        </div>
      </div>
      <div className="v3-card">
        <div className="v3-card-b">
          Mock 已预置 NVIDIA H800（vLLM）与昇腾 910B（MindIE）镜像版本；请在后续 Track 页面查看列表、详情、登记版本、编辑草稿、模拟校验、启停与关联配方。
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/models/repository': ModelsRepositoryPage,
  '/models/images': ImagesPageStub,
  '/models/recipes': RecipesPage,
  '/models/baselines': BaselinesPage,
};