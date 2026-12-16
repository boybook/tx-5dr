import React, { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { LiveSelectTargetResult } from '@tx5dr/contracts';
import type { LiveStation } from '../../../utils/liveDecodes';
import { LiveFeedClient } from './LiveFeedClient';
import type { LiveFeedState } from './liveFeedStore';

const LiveFeedContext = createContext<LiveFeedClient | null>(null);

interface LiveFeedProviderProps {
  /** A client to use instead of the default socket (tests, storybook). */
  client?: LiveFeedClient;
  /** Keep the provider mounted while allowing pages to opt into the socket. */
  enabled?: boolean;
  children: React.ReactNode;
}

/**
 * Opens the live map's connection for its subtree and closes it on unmount.
 * Components read the feed through {@link useLiveFeed} and act through
 * {@link useLiveFeedActions}; none of them touches the socket.
 */
export const LiveFeedProvider: React.FC<LiveFeedProviderProps> = ({ client, enabled = true, children }) => {
  const [feedClient] = useState(() => client ?? new LiveFeedClient());
  useEffect(() => {
    if (!enabled) {
      feedClient.stop();
      return;
    }
    feedClient.start();
    return () => feedClient.stop();
  }, [enabled, feedClient]);
  return <LiveFeedContext.Provider value={feedClient}>{children}</LiveFeedContext.Provider>;
};

function useLiveFeedClient(): LiveFeedClient {
  const client = useContext(LiveFeedContext);
  if (!client) throw new Error('useLiveFeed must be used inside LiveFeedProvider');
  return client;
}

/**
 * One slice of the feed. The component re-renders only when that slice
 * changes, so pick the narrowest one (the store keeps unchanged slices as the
 * same objects).
 */
export function useLiveFeed<T>(selector: (state: LiveFeedState) => T): T {
  const { store } = useLiveFeedClient();
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

export interface LiveFeedActions {
  selectTarget(operatorId: string, station: LiveStation): Promise<LiveSelectTargetResult>;
}

export function useLiveFeedActions(): LiveFeedActions {
  const client = useLiveFeedClient();
  return useMemo(() => ({
    selectTarget: (operatorId, station) => client.selectTarget(operatorId, station),
  }), [client]);
}
