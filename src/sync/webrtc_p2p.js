// Serverless WebRTC P2P DataChannel (PC <-> Mobile) with chunked binary/JSON transfer
// Uses ICE gathering completion so the SDP Offer/Answer is self-contained (zero signaling server needed!)

const CHUNK_SIZE = 16384; // 16 KB safe SCTP chunk

export class P2PSyncPeer {
  constructor({ onStateChange, onMessage, onProgress } = {}) {
    this.pc = null;
    this.dc = null;
    this.onStateChange = onStateChange || (() => {});
    this.onMessage = onMessage || (() => {});
    this.onProgress = onProgress || (() => {});
    this.incomingBuffers = [];
    this.incomingMeta = null;
    this.receivedBytes = 0;
  }

  _createPeerConnection() {
    this.close();
    this.pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });

    this.pc.onconnectionstatechange = () => {
      this.onStateChange(this.pc.connectionState);
    };
  }

  _setupDataChannel(dc) {
    this.dc = dc;
    this.dc.binaryType = 'arraybuffer';

    this.dc.onopen = () => {
      this.onStateChange('connected');
    };
    this.dc.onclose = () => {
      this.onStateChange('disconnected');
    };
    this.dc.onmessage = (ev) => {
      this._handleIncoming(ev.data);
    };
  }

  async createHostOffer() {
    this._createPeerConnection();
    const dc = this.pc.createDataChannel('despensa_sync', { ordered: true });
    this._setupDataChannel(dc);

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await waitForIceGathering(this.pc, 2500);
    return JSON.stringify(this.pc.localDescription);
  }

  async acceptHostOfferAndCreateAnswer(offerJson) {
    this._createPeerConnection();
    this.pc.ondatachannel = (ev) => {
      this._setupDataChannel(ev.channel);
    };
    const offerDesc = typeof offerJson === 'string' ? JSON.parse(offerJson) : offerJson;
    await this.pc.setRemoteDescription(offerDesc);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await waitForIceGathering(this.pc, 2500);
    return JSON.stringify(this.pc.localDescription);
  }

  async acceptClientAnswer(answerJson) {
    const answerDesc = typeof answerJson === 'string' ? JSON.parse(answerJson) : answerJson;
    await this.pc.setRemoteDescription(answerDesc);
  }

  sendJson(obj) {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error('Canal P2P não está conectado.');
    }
    this.dc.send(JSON.stringify(obj));
  }

  async sendBinary(type, uint8Array) {
    if (!this.dc || this.dc.readyState !== 'open') {
      throw new Error('Canal P2P não está conectado.');
    }
    const total = uint8Array.byteLength;
    this.dc.send(JSON.stringify({ __chunkStart: true, type, total }));

    let offset = 0;
    while (offset < total) {
      const slice = uint8Array.slice(offset, offset + CHUNK_SIZE);
      while (this.dc.bufferedAmount > 262144) {
        await new Promise((r) => setTimeout(r, 20));
      }
      this.dc.send(slice);
      offset += slice.byteLength;
      this.onProgress(Math.min(100, Math.round((offset / total) * 100)));
    }
    this.dc.send(JSON.stringify({ __chunkEnd: true, type, total }));
  }

  _handleIncoming(data) {
    if (typeof data === 'string') {
      const msg = JSON.parse(data);
      if (msg.__chunkStart) {
        this.incomingMeta = msg;
        this.incomingBuffers = [];
        this.receivedBytes = 0;
        return;
      }
      if (msg.__chunkEnd) {
        const full = new Uint8Array(this.receivedBytes);
        let pos = 0;
        for (const buf of this.incomingBuffers) {
          full.set(buf, pos);
          pos += buf.byteLength;
        }
        const type = this.incomingMeta?.type || 'binary';
        this.incomingMeta = null;
        this.incomingBuffers = [];
        this.onProgress(100);
        this.onMessage({ type, bytes: full });
        return;
      }
      this.onMessage(msg);
      return;
    }

    if (data instanceof ArrayBuffer) {
      const arr = new Uint8Array(data);
      this.incomingBuffers.push(arr);
      this.receivedBytes += arr.byteLength;
      if (this.incomingMeta?.total) {
        this.onProgress(Math.min(99, Math.round((this.receivedBytes / this.incomingMeta.total) * 100)));
      }
    }
  }

  close() {
    try { if (this.dc) this.dc.close(); } catch (_) {}
    try { if (this.pc) this.pc.close(); } catch (_) {}
    this.dc = null;
    this.pc = null;
  }
}

function waitForIceGathering(pc, timeoutMs = 2500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const check = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', check);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', check);
  });
}
