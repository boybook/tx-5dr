import React from 'react';

/**
 * Drives the "force stop" prompt next to an operator's PTT switch.
 *
 * The prompt opens on its own when the operator has switched transmit off
 * while its audio is still on air. Once the operator requests a stop or
 * dismisses the prompt, it stays closed for the rest of that on-air episode;
 * the episode ends when PTT drops or transmit is switched back on.
 */
export function useForceStopPrompt({ isTransmitting, isInActivePTT }: {
  isTransmitting: boolean;
  isInActivePTT: boolean;
}) {
  const [isOpen, setIsOpen] = React.useState(false);
  // Set by a stop request (waiting for the server) or a manual dismiss.
  const [isSuppressed, setIsSuppressed] = React.useState(false);

  const episodeEnded = !isInActivePTT || isTransmitting;
  React.useEffect(() => {
    if (episodeEnded) {
      setIsSuppressed(false);
    }
  }, [episodeEnded]);

  const shouldShow = !episodeEnded && !isSuppressed;
  React.useEffect(() => {
    setIsOpen(shouldShow);
  }, [shouldShow]);

  const close = React.useCallback(() => {
    setIsSuppressed(true);
    setIsOpen(false);
  }, []);

  return {
    isOpen,
    /** The operator asked to stop; keep the prompt closed until PTT drops. */
    markStopRequested: close,
    /** The operator dismissed the prompt; do not reopen it this episode. */
    dismiss: close,
  };
}
