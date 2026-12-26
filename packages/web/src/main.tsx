import './i18n/index';
import './radio-capability/capability-registration';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { configureApi } from '@tx5dr/core';
import { getApiBaseUrl } from './utils/config';
import App from './App';
import { AppToastProvider } from './components/common/AppToastProvider';
import './index.css';

// 配置API基础URL
configureApi(getApiBaseUrl());

function ThemedApp() {
  return (
    <>
      <AppToastProvider placement="top" className="top-[max(60px,calc(var(--page-inset-top)+0.5rem))]" />
      <App />
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ThemedApp />
); 
