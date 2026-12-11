import './i18n/index';
import './radio-capability/capability-registration';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { Toast } from '@heroui/react';
import { configureApi } from '@tx5dr/core';
import { getApiBaseUrl } from './utils/config';
import App from './App';
import './index.css';

// 配置API基础URL
configureApi(getApiBaseUrl());

function ThemedApp() {
  return (
    <>
      <Toast.Provider placement="top" className="top-[60px]" />
      <App />
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <ThemedApp />
); 
