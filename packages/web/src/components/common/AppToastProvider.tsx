import React, { useEffect } from 'react';
import { Toast } from '@heroui/react';
import { registerToastOutlet } from '../../utils/toast';

/** HeroUI's toast region, registered so `addToast` knows toasts will be seen here. */
export function AppToastProvider(props: React.ComponentProps<typeof Toast.Provider>) {
  useEffect(() => registerToastOutlet(), []);
  return <Toast.Provider {...props} />;
}
