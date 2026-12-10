// Camera Barcode & QR Scanner using native BarcodeDetector API with clean cleanup

export function supportsBarcodeDetector() {
  return 'BarcodeDetector' in window && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
}

export async function startCameraScanner(videoEl, { formats = ['ean_13', 'ean_8', 'qr_code'], onDetect, onError } = {}) {
  if (!supportsBarcodeDetector()) {
    throw new Error('BarcodeDetector nativo não disponível neste navegador. Digite o código manualmente.');
  }

  const detector = new window.BarcodeDetector({ formats });
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' } },
    audio: false
  });
  videoEl.srcObject = stream;
  await videoEl.play();

  let active = true;
  let rafId = null;

  const scanFrame = async () => {
    if (!active) return;
    try {
      if (videoEl.readyState >= 2) {
        const codes = await detector.detect(videoEl);
        if (codes && codes.length > 0) {
          active = false;
          stop();
          onDetect(codes[0].rawValue, codes[0].format);
          return;
        }
      }
    } catch (err) {
      if (onError) onError(err);
    }
    rafId = requestAnimationFrame(scanFrame);
  };

  const stop = () => {
    active = false;
    if (rafId) cancelAnimationFrame(rafId);
    for (const track of stream.getTracks()) {
      track.stop();
    }
    videoEl.srcObject = null;
  };

  rafId = requestAnimationFrame(scanFrame);
  return { stop };
}
