import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import * as mock from './mock';
import { runSelfCheck } from './mock/selfcheck';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

/** QA 钩子（仅前端隔离 Mock，不请求 /api、/v1、/healthz）。 */
declare global {
  interface Window {
    __v4?: Record<string, unknown>;
    __v4SelfCheck?: typeof runSelfCheck;
  }
}

window.__v4 = {
  version: mock.mockVersion,
  getState: mock.getState,
  getScenario: mock.getScenario,
  switchScenario: mock.switchScenario,
  resetScenario: mock.resetScenario,
  reloadFromStorage: mock.reloadFromStorage,
  advanceClock: mock.advanceClock,
  setClock: mock.setClock,
  getRole: mock.getRole,
  setRole: mock.setRole,
  injectFault: mock.injectFault,
  recoverFault: mock.recoverFault,
  restoreLine: mock.restoreLine,
  setFaultInjection: mock.setFaultInjection,
  actions: mock.actions,
  selectors: mock.selectors,
  call: mock.call,
  tx: mock.tx,
  storageKeys: mock.STORAGE_KEYS,
};
window.__v4SelfCheck = runSelfCheck;