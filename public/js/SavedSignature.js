// Reusable signature images stay in server storage; this holds only active canvases in memory.
(function () {
  const pads = new Map();

  function cancel(pad) {
    const request = pads.get(pad);
    if (!request) return;
    request.cancelled = true;
    pads.delete(pad);
  }

  window.fillSavedSignature = (pad, target, callbacks = {}) => {
    cancel(pad);
    const request = { owner: session?.email, cancelled: false, target };
    for (const [otherPad, otherRequest] of pads) {
      if (!otherRequest.target.isConnected) cancel(otherPad);
    }
    const interaction = pad.interactionVersion();
    const dialog = target.closest('dialog');
    pads.set(pad, request);
    api('getMySavedSignature')
      .then(async (saved) => {
        if (
          request.cancelled ||
          pads.get(pad) !== request ||
          request.owner !== session?.email ||
          !target.isConnected ||
          (dialog && !dialog.open) ||
          target.closest('.view[hidden]')
        )
          return;
        if (saved.signature && interaction === pad.interactionVersion())
          await pad.loadImage(saved.signature, interaction);
        if (!request.cancelled && pads.get(pad) === request)
          callbacks.onLoaded?.(Boolean(saved.signature));
      })
      .catch((error) => {
        if (!request.cancelled && pads.get(pad) === request)
          callbacks.onError?.(error);
      });
    return () => cancel(pad);
  };

  window.clearSavedSignaturePads = () => {
    for (const pad of pads.keys()) pad.clear();
    for (const request of pads.values()) request.cancelled = true;
    pads.clear();
  };
})();
