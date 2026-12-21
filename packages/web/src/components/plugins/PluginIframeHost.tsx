import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Spinner } from '@heroui/react';
import { ConnectionContext } from '../../store/radio/contexts';
import { useWSEvent } from '../../hooks/useWSEvent';
import { createLogger } from '../../utils/logger';
import { getAuthHeaders, getStoredJwt } from '../../utils/authHeaders';
import { forwardPluginIframeKeyboardEvent } from '../../utils/pluginIframeKeyboardEvents';
import { openExternal } from '../../utils/openExternal';
import { PluginIframeRequestGate } from './PluginIframeRequestGate';
import { nextPluginIframeHeight } from './pluginIframeHeight';

const logger = createLogger('PluginIframeHost');

/**
 * Generic iframe host for plugin custom UI pages.
 *
 * Renders a plugin's declared UI page inside a sandboxed iframe. Handles the
 * postMessage bridge protocol for store/file operations, custom invoke/push
 * messaging, CSS token injection, theme syncing and height auto-resize.
 *
 * This component is business-agnostic — it does not know what the iframe
 * renders. Consumers pass `params` to provide context (e.g. a logbook sync
 * host passes `{ callsign: 'W5ABC' }`).
 */

interface PluginIframeHostProps {
  pluginName: string;
  pageId: string;
  /** Arbitrary key-value params forwarded to the iframe as URL query and init message. */
  params?: Record<string, string>;
  minHeight?: number;
  fillHeight?: boolean;
  className?: string;
}

interface PluginPagePushPayload {
  pluginName: string;
  pageId: string;
  pageSessionId: string;
  action: string;
  data?: unknown;
}

type DeferredIframeRequest =
  | {
    kind: 'invoke';
    requestId: string;
    action: string;
    data: unknown;
  }
  | {
    kind: 'store';
    requestId: string;
    payload: Record<string, unknown>;
  }
  | {
    kind: 'file';
    requestId: string;
    payload: Record<string, unknown>;
  };

export const PluginIframeHost: React.FC<PluginIframeHostProps> = ({
  pluginName,
  pageId,
  params,
  minHeight = 300,
  fillHeight = false,
  className,
}) => {
  const { i18n } = useTranslation();
  // ConnectionContext is optional — PluginIframeHost may render outside
  // RadioProvider (e.g. on the standalone LogbookPage). When absent, WebSocket
  // push forwarding is simply disabled.
  const connection = useContext(ConnectionContext);
  const radioService = connection?.state.radioService ?? null;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const requestGateRef = useRef(new PluginIframeRequestGate<DeferredIframeRequest>());
  const keyboardBridgeCleanupRef = useRef<(() => void) | null>(null);
  const [height, setHeight] = useState(minHeight);
  const [loading, setLoading] = useState(true);
  const [pageSessionId, setPageSessionId] = useState<string | null>(null);

  // Resolve the current effective theme from the DOM
  const getTheme = useCallback((): 'dark' | 'light' => {
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  }, []);

  // Build iframe src URL — include locale and theme so the page can use them
  // before the async tx5dr:init postMessage arrives.
  const iframeSrc = React.useMemo(() => {
    const query = new URLSearchParams(params);
    query.set('_locale', i18n.language);
    query.set('_theme', getTheme());
    if (!fillHeight) {
      // Tells the bridge SDK the iframe is sized to its content, so the page
      // must not scroll on its own.
      query.set('_autoHeight', '1');
    }
    const jwt = getStoredJwt();
    if (jwt) {
      query.set('auth_token', jwt);
    }
    return `/api/plugins/${encodeURIComponent(pluginName)}/ui/${encodeURIComponent(pageId)}.html?${query.toString()}`;
  }, [pluginName, pageId, params, i18n.language, getTheme, fillHeight]);

  // Send a message to the iframe
  const postToIframe = useCallback((msg: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(msg, '*');
  }, []);

  const detachIframeKeyboardBridge = useCallback(() => {
    keyboardBridgeCleanupRef.current?.();
    keyboardBridgeCleanupRef.current = null;
  }, []);

  const attachIframeKeyboardBridge = useCallback(() => {
    detachIframeKeyboardBridge();

    const iframeWindow = iframeRef.current?.contentWindow;
    if (!iframeWindow) {
      return;
    }

    const forwardKeyboardEvent = (event: KeyboardEvent) => {
      forwardPluginIframeKeyboardEvent(event);
    };
    const options: AddEventListenerOptions = { capture: true };

    try {
      iframeWindow.addEventListener('keydown', forwardKeyboardEvent, options);
      iframeWindow.addEventListener('keyup', forwardKeyboardEvent, options);
    } catch (error) {
      logger.debug('Plugin iframe keyboard bridge unavailable', {
        pluginName,
        pageId,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    keyboardBridgeCleanupRef.current = () => {
      try {
        iframeWindow.removeEventListener('keydown', forwardKeyboardEvent, options);
        iframeWindow.removeEventListener('keyup', forwardKeyboardEvent, options);
      } catch {
        // The iframe may have navigated before React unmounted this host.
      }
    };
  }, [detachIframeKeyboardBridge, pageId, pluginName]);

  const respondToIframeError = useCallback((requestId: string, error: string) => {
    postToIframe({
      type: 'tx5dr:response',
      requestId,
      error,
    });
  }, [postToIframe]);

  const forwardInvokeRequest = useCallback(async (
    action: string,
    data: unknown,
    requestId: string,
    lockedPageSessionId: string,
  ) => {
    try {
      const response = await fetch(`/api/plugins/${encodeURIComponent(pluginName)}/ui-invoke`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({ pageId, pageSessionId: lockedPageSessionId, action, data }),
      });
      const json = await response.json() as { result?: unknown; error?: string };
      if (!response.ok) {
        postToIframe({ type: 'tx5dr:response', requestId, error: json.error ?? 'Request failed' });
      } else {
        postToIframe({ type: 'tx5dr:response', requestId, result: json.result });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      postToIframe({ type: 'tx5dr:response', requestId, error: message });
    }
  }, [pluginName, pageId, postToIframe]);

  const forwardStoreRequest = useCallback(async (
    payload: Record<string, unknown>,
    requestId: string,
    lockedPageSessionId: string,
  ) => {
    try {
      const response = await fetch(`/api/plugins/${encodeURIComponent(pluginName)}/ui-store`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          pageId,
          pageSessionId: lockedPageSessionId,
          type: payload.type,
          key: payload.key,
          value: payload.value,
          callsign: payload.callsign,
          operatorId: payload.operatorId,
        }),
      });
      const json = await response.json() as { result?: unknown; error?: string };
      if (!response.ok) {
        postToIframe({ type: 'tx5dr:response', requestId, error: json.error ?? 'Request failed' });
      } else {
        postToIframe({ type: 'tx5dr:response', requestId, result: json.result });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      postToIframe({ type: 'tx5dr:response', requestId, error: message });
    }
  }, [pluginName, pageId, postToIframe]);

  const forwardFileRequest = useCallback(async (
    payload: Record<string, unknown>,
    requestId: string,
    lockedPageSessionId: string,
  ) => {
    try {
      const response = await fetch(`/api/plugins/${encodeURIComponent(pluginName)}/ui-files`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          pageId,
          pageSessionId: lockedPageSessionId,
          type: payload.type,
          path: payload.path,
          prefix: payload.prefix,
          data: payload.data,
          callsign: payload.callsign,
          operatorId: payload.operatorId,
        }),
      });
      const json = await response.json() as { result?: unknown; error?: string };
      if (!response.ok) {
        postToIframe({ type: 'tx5dr:response', requestId, error: json.error ?? 'Request failed' });
      } else {
        postToIframe({ type: 'tx5dr:response', requestId, result: json.result });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      postToIframe({ type: 'tx5dr:response', requestId, error: message });
    }
  }, [pluginName, pageId, postToIframe]);

  const dispatchDeferredRequest = useCallback((
    request: DeferredIframeRequest,
    lockedPageSessionId: string,
  ) => {
    switch (request.kind) {
      case 'invoke':
        void forwardInvokeRequest(request.action, request.data, request.requestId, lockedPageSessionId);
        break;
      case 'store':
        void forwardStoreRequest(request.payload, request.requestId, lockedPageSessionId);
        break;
      case 'file':
        void forwardFileRequest(request.payload, request.requestId, lockedPageSessionId);
        break;
    }
  }, [forwardFileRequest, forwardInvokeRequest, forwardStoreRequest]);

  const setLockedPageSessionId = useCallback((nextPageSessionId: string | null) => {
    if (!nextPageSessionId) {
      requestGateRef.current.unlock();
      setPageSessionId(null);
      return;
    }

    const pendingRequests = requestGateRef.current.lock(nextPageSessionId);
    setPageSessionId(nextPageSessionId);
    for (const request of pendingRequests) {
      dispatchDeferredRequest(request, nextPageSessionId);
    }
  }, [dispatchDeferredRequest]);

  const handleInvoke = useCallback((
    action: string,
    data: unknown,
    requestId: string,
  ) => {
    requestGateRef.current.dispatchOrQueue(
      { kind: 'invoke', action, data, requestId },
      dispatchDeferredRequest,
    );
  }, [dispatchDeferredRequest]);

  const handleStoreRequest = useCallback((
    payload: Record<string, unknown>,
    requestId: string,
  ) => {
    requestGateRef.current.dispatchOrQueue(
      { kind: 'store', payload, requestId },
      dispatchDeferredRequest,
    );
  }, [dispatchDeferredRequest]);

  const handleFileRequest = useCallback((
    payload: Record<string, unknown>,
    requestId: string,
  ) => {
    requestGateRef.current.dispatchOrQueue(
      { kind: 'file', payload, requestId },
      dispatchDeferredRequest,
    );
  }, [dispatchDeferredRequest]);

  // Listen for postMessage from the iframe
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const msg = event.data;
      if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('tx5dr:')) return;

      switch (msg.type) {
        case 'tx5dr:invoke':
          void handleInvoke(msg.action, msg.data, msg.requestId);
          break;

        case 'tx5dr:store:get':
        case 'tx5dr:store:set':
        case 'tx5dr:store:delete':
          void handleStoreRequest(msg, msg.requestId);
          break;

        case 'tx5dr:file:upload':
        case 'tx5dr:file:read':
        case 'tx5dr:file:delete':
        case 'tx5dr:file:list':
          void handleFileRequest(msg, msg.requestId);
          break;

        case 'tx5dr:resize': {
          const reported = msg.height;
          if (!fillHeight && typeof reported === 'number' && reported > 0) {
            setHeight((current) => nextPluginIframeHeight(current, reported, minHeight));
          }
          break;
        }

        case 'tx5dr:request-close':
          // Bubble up as a custom DOM event for parent components to handle
          iframeRef.current?.dispatchEvent(
            new CustomEvent('plugin-request-close', { bubbles: true }),
          );
          break;

        case 'tx5dr:open-external':
          if (typeof msg.url === 'string') openExternal(msg.url);
          break;

        default:
          logger.debug('Unknown iframe message type', { type: msg.type });
      }
    };

    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [fillHeight, handleFileRequest, handleInvoke, handleStoreRequest, minHeight]);

  // Send init message when iframe loads
  const handleIframeLoad = useCallback(() => {
    setLoading(false);
    attachIframeKeyboardBridge();
    const iframeWindow = iframeRef.current?.contentWindow as (Window & {
      __TX5DR_PAGE_SESSION_ID__?: string;
    }) | null;
    const nextPageSessionId = typeof iframeWindow?.__TX5DR_PAGE_SESSION_ID__ === 'string'
      ? iframeWindow.__TX5DR_PAGE_SESSION_ID__
      : null;
    if (!nextPageSessionId) {
      const pendingRequests = requestGateRef.current.dropPending();
      for (const request of pendingRequests) {
        respondToIframeError(request.requestId, 'Page session is not ready');
      }
    }
    setLockedPageSessionId(nextPageSessionId);
    postToIframe({
      type: 'tx5dr:init',
      params: params ?? {},
      theme: getTheme(),
      locale: i18n.language,
    });
  }, [attachIframeKeyboardBridge, postToIframe, params, getTheme, i18n.language, respondToIframeError, setLockedPageSessionId]);

  // Observe theme changes on <html> element and forward to iframe
  useEffect(() => {
    const observer = new MutationObserver(() => {
      postToIframe({
        type: 'tx5dr:theme-changed',
        theme: getTheme(),
      });
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => observer.disconnect();
  }, [postToIframe, getTheme]);

  useEffect(() => {
    detachIframeKeyboardBridge();
    setLoading(true);
    requestGateRef.current.dropPending();
    setLockedPageSessionId(null);
  }, [detachIframeKeyboardBridge, iframeSrc, setLockedPageSessionId]);

  useEffect(() => {
    return () => {
      detachIframeKeyboardBridge();
    };
  }, [detachIframeKeyboardBridge]);

  useEffect(() => {
    if (!pageSessionId) {
      return;
    }

    let cancelled = false;
    const sendHeartbeat = async () => {
      try {
        const response = await fetch(`/api/plugins/${encodeURIComponent(pluginName)}/ui-session/heartbeat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ pageId, pageSessionId }),
        });
        if (!response.ok && !cancelled) {
          logger.warn('Plugin page heartbeat failed', {
            pluginName,
            pageId,
            pageSessionId,
            status: response.status,
          });
        }
      } catch (err) {
        if (!cancelled) {
          logger.warn('Plugin page heartbeat request failed', {
            pluginName,
            pageId,
            pageSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };

    void sendHeartbeat();
    const timer = window.setInterval(() => {
      void sendHeartbeat();
    }, 5 * 60 * 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pageSessionId, pluginName, pageId]);

  // Forward plugin push messages from WebSocket to iframe.
  // radioService may be null when rendered outside RadioProvider (e.g. LogbookPage).
  useWSEvent(
    radioService,
    'pluginPagePush',
    (payload: PluginPagePushPayload) => {
      if (
        payload.pluginName === pluginName
        && payload.pageSessionId === pageSessionId
      ) {
        postToIframe({
          type: 'tx5dr:push',
          action: payload.action,
          data: payload.data,
        });
      }
    },
  );

  // Standalone plugin pages (not wrapped in RadioProvider) do not have the
  // app WebSocket, so drain queued page pushes over the existing HTTP bridge.
  useEffect(() => {
    if (!pageSessionId || radioService) {
      return;
    }

    let cancelled = false;
    let inFlight = false;
    let warned = false;

    const pollPushes = async () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      try {
        const response = await fetch(`/api/plugins/${encodeURIComponent(pluginName)}/ui-session/pushes`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getAuthHeaders(),
          },
          body: JSON.stringify({ pageId, pageSessionId }),
        });
        const json = await response.json() as { result?: PluginPagePushPayload[]; error?: string };
        if (!response.ok) {
          throw new Error(json.error ?? 'Plugin page push polling failed');
        }
        if (cancelled || !Array.isArray(json.result)) {
          return;
        }
        for (const payload of json.result) {
          if (
            payload.pluginName === pluginName
            && payload.pageId === pageId
            && payload.pageSessionId === pageSessionId
          ) {
            postToIframe({
              type: 'tx5dr:push',
              action: payload.action,
              data: payload.data,
            });
          }
        }
      } catch (err) {
        if (!cancelled && !warned) {
          warned = true;
          logger.warn('Plugin page push polling failed', {
            pluginName,
            pageId,
            pageSessionId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        inFlight = false;
      }
    };

    void pollPushes();
    const timer = window.setInterval(() => {
      void pollPushes();
    }, 1000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pageId, pageSessionId, pluginName, postToIframe, radioService]);

  return (
    <div
      className={className}
      style={{
        position: 'relative',
        minHeight: fillHeight ? 0 : minHeight,
        height: fillHeight ? '100%' : undefined,
        display: fillHeight ? 'flex' : undefined,
        flexDirection: fillHeight ? 'column' : undefined,
        flex: fillHeight ? '1 1 auto' : undefined,
      }}
    >
      {loading && (
        <div className="absolute inset-0 overflow-hidden rounded-[14px] border border-border/60 bg-surface/85">
          <div className="flex h-full min-h-[inherit] flex-col justify-between p-3">
            <div className="flex items-center gap-2 text-muted">
              <Spinner size="sm" />
              <div className="h-2.5 w-24 animate-pulse rounded-full bg-default-hover/80" />
            </div>
            <div className="space-y-2">
              <div className="h-3 w-2/3 animate-pulse rounded-full bg-default-hover/70" />
              <div className="h-8 w-full animate-pulse rounded-xl bg-default/90" />
              <div className="h-3 w-1/2 animate-pulse rounded-full bg-default-hover/70" />
            </div>
          </div>
        </div>
      )}
      <iframe
        ref={iframeRef}
        src={iframeSrc}
        onLoad={handleIframeLoad}
        sandbox={[
          'allow-scripts',
          'allow-same-origin',
          'allow-forms',
          'allow-popups',
          'allow-popups-to-escape-sandbox',
          'allow-downloads',
          // Some embedded sites rely on user-activated storage access during
          // redirect/login flows inside nested iframes.
          'allow-storage-access-by-user-activation',
        ].join(' ')}
        style={{
          width: '100%',
          height: fillHeight ? '100%' : height,
          flex: fillHeight ? '1 1 auto' : undefined,
          minHeight: fillHeight ? 0 : undefined,
          border: 'none',
          background: 'transparent',
          display: loading ? 'none' : 'block',
        }}
        title={`${pluginName}/${pageId}`}
      />
    </div>
  );
};
