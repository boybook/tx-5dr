import React, { useEffect, useState } from 'react';
import { PluginMarketplace } from './PluginMarketplace';

interface PluginMarketPageProps {
  /** Selects this plugin in the marketplace when the page opens or the name changes. */
  focusPluginName?: string;
  /** Opens an installed plugin's card on the automation or other plugins page. */
  onOpenPlugin?: (pluginName: string) => void;
}

/**
 * Settings › Plugins › Plugin marketplace: the catalog list and the selected plugin's
 * details fill the page, with no page header or card around them. Installed plugins,
 * the plugin directory and logs are on the plugin management page.
 */
export const PluginMarketPage: React.FC<PluginMarketPageProps> = ({ focusPluginName, onOpenPlugin }) => {
  const [focusRequest, setFocusRequest] = useState<{ name: string; key: number } | null>(null);

  useEffect(() => {
    if (focusPluginName) setFocusRequest((previous) => ({ name: focusPluginName, key: (previous?.key ?? 0) + 1 }));
  }, [focusPluginName]);

  return <PluginMarketplace isActive bare onOpenPlugin={onOpenPlugin} focusRequest={focusRequest} />;
};
