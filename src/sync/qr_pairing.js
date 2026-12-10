// Offline SVG QR Code generator (using vendored qrcode.min.js) + compact payload encoding

export function renderQrSvg(text, cellSize = 4, margin = 2) {
  if (typeof window.qrcode !== 'function') {
    throw new Error('qrcode.min.js não carregado.');
  }
  // Type 0 = auto-detect version; 'L' error correction allows larger payloads cleanly
  const qr = window.qrcode(0, 'L');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize, margin, scalable: true });
}

export function encodeCompactPayload(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function decodeCompactPayload(b64) {
  const clean = b64.trim();
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json);
}
