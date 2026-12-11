import './i18n/index';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { HeroUIProvider } from '@heroui/react';
import { configureApi } from '@tx5dr/core';
import { getApiBaseUrl } from './utils/config';
import { SpectrumPage } from './pages/SpectrumPage';
import { detachSpectrumSubscriptionPauseFromWorkspace } from './utils/spectrumSubscriptionPause';
import './styles/global';

configureApi(getApiBaseUrl());
detachSpectrumSubscriptionPauseFromWorkspace();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <HeroUIProvider>
    <SpectrumPage />
  </HeroUIProvider>
);
