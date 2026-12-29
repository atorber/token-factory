import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import { call, getState, getScenario, getIdentity, setIdentity, switchScenario, resetScenario, useV3, useV3Store, actions, selectors, tx } from './mock/store';
import { runSelfCheck } from './mock/selfcheck';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

// 浏览器自检 / QA 钩子（只读或经同一套 action 入口，不触碰任何后端）。
declare global {
  interface Window {
    __v3?: Record<string, unknown>;
    __v3SelfCheck?: typeof runSelfCheck;
  }
}
window.__v3 = {
  getState, getScenario, getIdentity, setIdentity, switchScenario, resetScenario, call, actions, selectors, tx,
  useV3, useV3Store,
};
window.__v3SelfCheck = runSelfCheck;
