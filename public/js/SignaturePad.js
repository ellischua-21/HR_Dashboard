window.createSignaturePad = function createSignaturePad(canvas, clearButton) {
  const context = canvas.getContext('2d');
  let hasSignature = false;
  let locked = false;
  let drawing = false;
  let interaction = 0;
  let onChange = () => {};

  const notify = () => onChange({ hasSignature, locked });

  function accept() {
    if (!hasSignature || locked) return false;
    drawing = false;
    locked = true;
    interaction++;
    notify();
    return true;
  }

  function clearSurface() {
    const bounds = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(bounds.width * ratio));
    canvas.height = Math.max(1, Math.round(bounds.height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, bounds.width, bounds.height);
    context.strokeStyle = '#14213d';
    context.lineWidth = 2.5;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    hasSignature = false;
  }

  function clear() {
    interaction++;
    drawing = false;
    locked = false;
    clearSurface();
    notify();
  }

  function position(event) {
    const bounds = canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (locked) return;
    event.preventDefault();
    interaction++;
    drawing = true;
    canvas.setPointerCapture(event.pointerId);
    const point = position(event);
    context.beginPath();
    context.arc(point.x, point.y, context.lineWidth / 2, 0, Math.PI * 2);
    context.fillStyle = context.strokeStyle;
    context.fill();
    context.beginPath();
    context.moveTo(point.x, point.y);
    hasSignature = true;
    notify();
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drawing || locked) return;
    const point = position(event);
    context.lineTo(point.x, point.y);
    context.stroke();
    hasSignature = true;
    notify();
  });
  const stopDrawing = () => {
    drawing = false;
    notify();
  };
  canvas.addEventListener('pointerup', stopDrawing);
  canvas.addEventListener('pointercancel', stopDrawing);
  clearButton.addEventListener('click', clear);
  if (canvas.parentElement && typeof document !== 'undefined') {
    const acceptButton = document.createElement('button');
    acceptButton.type = 'button';
    acceptButton.className = 'ghost';
    acceptButton.textContent = 'Use signature';
    const status = document.createElement('span');
    status.className = 'note';
    status.setAttribute('aria-live', 'polite');
    canvas.parentElement.insertBefore(acceptButton, clearButton);
    canvas.parentElement.appendChild(status);
    acceptButton.addEventListener('click', accept);
    onChange = (state) => {
      acceptButton.disabled = !state.hasSignature || state.locked;
      status.textContent = state.locked
        ? 'Clear to change signature.'
        : 'Draw your signature, then select Use signature.';
    };
  }
  clear();

  return {
    clear,
    accept,
    isLocked: () => locked,
    onChange: (callback) => {
      onChange = callback || (() => {});
      notify();
    },
    hasSignature: () => hasSignature,
    interactionVersion: () => interaction,
    loadImage: (source, expectedVersion = interaction) => {
      if (locked || expectedVersion !== interaction)
        return Promise.resolve(false);
      const version = interaction;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return Promise.resolve(false);
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
          if (locked || version !== interaction) return resolve(false);
          clearSurface();
          const scale = Math.min(
            bounds.width / image.naturalWidth,
            bounds.height / image.naturalHeight
          );
          const width = image.naturalWidth * scale;
          const height = image.naturalHeight * scale;
          context.drawImage(
            image,
            (bounds.width - width) / 2,
            (bounds.height - height) / 2,
            width,
            height
          );
          hasSignature = true;
          locked = true;
          interaction++;
          notify();
          resolve(true);
        };
        image.onerror = () =>
          reject(new Error('Could not load the saved signature.'));
        image.src = source;
      });
    },
    toDataURL: () => {
      if (!hasSignature) return '';
      accept();
      const { data, width, height } = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height
      );
      let minX = width,
        minY = height,
        maxX = -1,
        maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const offset = (y * width + x) * 4;
          if (
            data[offset] < 245 ||
            data[offset + 1] < 245 ||
            data[offset + 2] < 245
          ) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      if (maxX < minX || maxY < minY) return '';
      const output = document.createElement('canvas');
      output.width = 560;
      output.height = 112;
      const outputContext = output.getContext('2d');
      outputContext.fillStyle = '#fff';
      outputContext.fillRect(0, 0, output.width, output.height);
      const sourceWidth = maxX - minX + 1;
      const sourceHeight = maxY - minY + 1;
      const scale = Math.min(520 / sourceWidth, 90 / sourceHeight);
      const drawWidth = sourceWidth * scale;
      const drawHeight = sourceHeight * scale;
      outputContext.drawImage(
        canvas,
        minX,
        minY,
        sourceWidth,
        sourceHeight,
        (output.width - drawWidth) / 2,
        (output.height - drawHeight) / 2,
        drawWidth,
        drawHeight
      );
      return output.toDataURL('image/png');
    }
  };
};
