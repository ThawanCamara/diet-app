// P2P Sync Modal: WebRTC DataChannel (PC <-> Mobile) + QR Code + Offline File/QR Fallback
import { exportDatabaseBytes, loadDatabaseFromBytes } from '../../db/database.js';
import { saveVaultNow, downloadSqliteBackup } from '../../db/fs_vault.js';
import { P2PSyncPeer } from '../../sync/webrtc_p2p.js';
import { renderQrSvg, encodeCompactPayload, decodeCompactPayload } from '../../sync/qr_pairing.js';
import { getPendingSyncOps, markOpsApplied, applyIncomingSyncOps } from '../../sync/oplog_merger.js';
import { esc, showToast, closeModal } from './toast.js';

export function openSyncModal({ onSynced }) {
  const root = document.getElementById('modal-root');
  if (!root) return;

  let peer = null;
  const pendingOps = getPendingSyncOps();

  root.innerHTML = `
    <div class="modal-backdrop" id="sync-modal-bg">
      <div class="modal-box">
        <div class="card-header">
          <div>
            <h2 class="card-title">📱 Sincronizar PC ↔ Celular (P2P / Offline)</h2>
            <div class="muted">Túnel direto WebRTC na rede local ou QR/Arquivo sem servidor</div>
          </div>
          <button class="btn btn-sm" id="sync-close">✕</button>
        </div>

        <div class="chip-row mb-1">
          <button class="chip active" data-stab="webrtc">1. Túnel WebRTC P2P</button>
          <button class="chip" data-stab="qr_delta">2. QR Offline (Oplog: ${pendingOps.length})</button>
          <button class="chip" data-stab="file_fallback">3. Arquivo .sqlite</button>
        </div>

        <div id="stab-webrtc">
          <div class="card mb-1" style="background: var(--surface-2);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.5rem;">
              <span>Status P2P: <strong id="p2p-status">Desconectado</strong></span>
              <span id="p2p-progress" class="muted"></span>
            </div>
            <div class="chip-row">
              <button class="btn btn-primary btn-sm" id="p2p-host-btn">🖥️ Sou o PC (Gerar Oferta)</button>
              <button class="btn btn-sm" id="p2p-join-btn">📱 Sou o Celular (Colar/Ler Oferta)</button>
            </div>
          </div>

          <div id="p2p-handshake-area" style="display:none;">
            <div class="field mb-1">
              <label id="p2p-out-label">Código de Conexão (QR / Texto)</label>
              <div id="p2p-qr-box" style="max-width: 220px; margin: 0.5rem auto; background: #fff; padding: 8px; border-radius: 8px;"></div>
              <textarea class="textarea" id="p2p-out-text" rows="3" readonly></textarea>
            </div>
            <div class="field mb-1">
              <label id="p2p-in-label">Colar Resposta do Outro Dispositivo</label>
              <textarea class="textarea" id="p2p-in-text" rows="3" placeholder="Cole aqui o texto gerado no outro dispositivo..."></textarea>
            </div>
            <button class="btn btn-primary btn-sm" id="p2p-complete-btn">Conectar Túnel</button>
          </div>

          <div id="p2p-connected-actions" style="display:none;" class="card mt-1">
            <div class="chip-row">
              <button class="btn btn-primary btn-sm" id="p2p-send-db">⬆️ Enviar Banco Completo (.sqlite → Celular)</button>
              <button class="btn btn-sm" id="p2p-send-ops">📲 Enviar Compras do Celular (${pendingOps.length} ops → PC)</button>
            </div>
          </div>
        </div>

        <div id="stab-qr_delta" style="display:none;">
          <p class="muted">Para sincronizar compras feitas na rua sem Wi-Fi, gere o QR compacto no celular e leia/cole no PC:</p>
          <div class="chip-row mb-1">
            <button class="btn btn-primary btn-sm" id="qr-gen-ops">Gerar QR das Compras (${pendingOps.length} ops)</button>
          </div>
          <div id="qr-delta-out" style="max-width: 240px; margin: 0.5rem auto;"></div>
          <textarea class="textarea mb-1" id="qr-delta-text" rows="2" placeholder="Payload Base64 para copiar/colar..."></textarea>
          <button class="btn btn-sm" id="qr-apply-ops">Aplicar Payload Recebido no PC</button>
        </div>

        <div id="stab-file_fallback" style="display:none;">
          <p class="muted">Alternativa direta via cabo USB, WhatsApp ou AirDrop:</p>
          <div class="chip-row">
            <button class="btn btn-primary btn-sm" id="fb-export-db">⬇️ Exportar .sqlite</button>
            <label class="btn btn-sm" style="cursor:pointer;">
              ⬆️ Importar .sqlite
              <input type="file" id="fb-import-db" accept=".sqlite,.db" style="display:none;" />
            </label>
          </div>
        </div>
      </div>
    </div>
  `;

  const cleanup = () => {
    if (peer) peer.close();
    closeModal();
  };
  root.querySelector('#sync-close').addEventListener('click', cleanup);
  root.querySelector('#sync-modal-bg').addEventListener('click', (e) => {
    if (e.target.id === 'sync-modal-bg') cleanup();
  });

  // Tab switching
  root.querySelectorAll('[data-stab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('[data-stab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.stab;
      ['webrtc', 'qr_delta', 'file_fallback'].forEach((t) => {
        root.querySelector(`#stab-${t}`).style.display = t === target ? 'block' : 'none';
      });
    });
  });

  const initPeer = () => {
    if (peer) peer.close();
    peer = new P2PSyncPeer({
      onStateChange: (st) => {
        const el = root.querySelector('#p2p-status');
        if (el) el.textContent = st;
        const actions = root.querySelector('#p2p-connected-actions');
        if (actions) actions.style.display = st === 'connected' ? 'block' : 'none';
      },
      onProgress: (pct) => {
        const el = root.querySelector('#p2p-progress');
        if (el) el.textContent = pct < 100 ? `${pct}%` : 'Concluído!';
      },
      onMessage: async (msg) => {
        if (msg.type === 'sqlite_clone' && msg.bytes) {
          await loadDatabaseFromBytes(msg.bytes);
          await saveVaultNow();
          showToast('Banco completo recebido e salvo!');
          if (onSynced) onSynced();
        } else if (msg.type === 'oplog_batch' && Array.isArray(msg.ops)) {
          const res = applyIncomingSyncOps(msg.ops);
          await saveVaultNow();
          showToast(`Merge concluído: ${res.applied} aplicadas, ${res.skipped} ignoradas.`);
          if (onSynced) onSynced();
        }
      }
    });
  };

  let isHostMode = true;
  root.querySelector('#p2p-host-btn').addEventListener('click', async () => {
    isHostMode = true;
    initPeer();
    root.querySelector('#p2p-status').textContent = 'Gerando oferta...';
    const offer = await peer.createHostOffer();
    const compact = encodeCompactPayload(JSON.parse(offer));
    root.querySelector('#p2p-handshake-area').style.display = 'block';
    root.querySelector('#p2p-out-label').textContent = '1. Envie/leia esta Oferta no Celular:';
    root.querySelector('#p2p-in-label').textContent = '2. Cole a Resposta gerada pelo Celular:';
    root.querySelector('#p2p-out-text').value = compact;
    try {
      root.querySelector('#p2p-qr-box').innerHTML = renderQrSvg(compact, 3, 2);
    } catch {
      root.querySelector('#p2p-qr-box').innerHTML = '<div class="muted">Oferta longa demais para QR; copie o texto abaixo.</div>';
    }
    root.querySelector('#p2p-status').textContent = 'Aguardando resposta...';
  });

  root.querySelector('#p2p-join-btn').addEventListener('click', () => {
    isHostMode = false;
    initPeer();
    root.querySelector('#p2p-handshake-area').style.display = 'block';
    root.querySelector('#p2p-out-label').textContent = 'Resposta gerada (copie de volta para o PC):';
    root.querySelector('#p2p-in-label').textContent = 'Cole aqui a Oferta do PC:';
    root.querySelector('#p2p-qr-box').innerHTML = '';
    root.querySelector('#p2p-out-text').value = '';
  });

  root.querySelector('#p2p-complete-btn').addEventListener('click', async () => {
    const input = root.querySelector('#p2p-in-text').value.trim();
    if (!input) return;
    try {
      const decoded = decodeCompactPayload(input);
      if (isHostMode) {
        await peer.acceptClientAnswer(decoded);
      } else {
        const ans = await peer.acceptHostOfferAndCreateAnswer(decoded);
        const compactAns = encodeCompactPayload(JSON.parse(ans));
        root.querySelector('#p2p-out-text').value = compactAns;
        try {
          root.querySelector('#p2p-qr-box').innerHTML = renderQrSvg(compactAns, 3, 2);
        } catch {}
      }
    } catch (err) {
      showToast('Código inválido: ' + err.message);
    }
  });

  root.querySelector('#p2p-send-db').addEventListener('click', async () => {
    const bytes = exportDatabaseBytes();
    await peer.sendBinary('sqlite_clone', bytes);
    showToast('Banco enviado para o celular!');
  });

  root.querySelector('#p2p-send-ops').addEventListener('click', () => {
    const ops = getPendingSyncOps();
    peer.sendJson({ type: 'oplog_batch', ops });
    markOpsApplied(ops.map((o) => o.op_id));
    showToast(`${ops.length} operações enviadas ao PC!`);
  });

  // QR Offline Delta tab
  root.querySelector('#qr-gen-ops').addEventListener('click', () => {
    const ops = getPendingSyncOps();
    const compact = encodeCompactPayload(ops);
    root.querySelector('#qr-delta-text').value = compact;
    try {
      root.querySelector('#qr-delta-out').innerHTML = `<div style="background:#fff;padding:8px;border-radius:8px;">${renderQrSvg(compact, 3, 2)}</div>`;
    } catch {
      root.querySelector('#qr-delta-out').innerHTML = '<div class="muted">Payload grande para QR; use o texto Base64 abaixo.</div>';
    }
  });

  root.querySelector('#qr-apply-ops').addEventListener('click', async () => {
    const txt = root.querySelector('#qr-delta-text').value.trim();
    if (!txt) return;
    try {
      const ops = decodeCompactPayload(txt);
      const res = applyIncomingSyncOps(ops);
      await saveVaultNow();
      showToast(`Aplicadas: ${res.applied} operações!`);
      if (onSynced) onSynced();
    } catch (err) {
      showToast('Payload inválido: ' + err.message);
    }
  });

  // File fallback tab
  root.querySelector('#fb-export-db').addEventListener('click', () => {
    downloadSqliteBackup();
  });
  root.querySelector('#fb-import-db').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    await loadDatabaseFromBytes(new Uint8Array(buf));
    await saveVaultNow();
    cleanup();
    showToast(`Banco "${file.name}" importado!`);
    if (onSynced) onSynced();
  });
}
