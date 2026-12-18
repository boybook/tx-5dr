import { useCallback, useEffect, useMemo, useState } from 'react';

// The native bridge checks both the actual display and the user's system permission.
export const activityStates = ['unsupported', 'ready', 'denied', 'active', 'preview', 'dismissed'] as const;
export function useActivitySupport() {
  const [code, setCode] = useState(0);
  const send = window.electronAPI?.app?.ft8Activity;
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => {
    if (!send) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function probe() {
      const next = await send!('probe').catch(() => 0);
      if (closed) return;
      setCode(next);
      if (next > 0) timer = setTimeout(probe, next === 4 ? 1000 : 15000);
    }
    void probe();
    window.addEventListener('focus', refresh);
    window.addEventListener('resize', refresh);
    return () => {
      closed = true;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('resize', refresh);
    };
  }, [send, refresh, revision]);
  const preview = useCallback(async () => {
    if (!send) return;
    setCode(await send('preview').catch(() => -1));
    refresh();
  }, [send, refresh]);
  return useMemo(() => ({ code, preview, setCode, revision }), [code, preview, revision]);
}
