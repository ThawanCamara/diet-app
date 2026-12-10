// Global Vault Status Bar (Desktop HD File System Access + JSON Snapshot + P2P Sync + Theme)
import {
  getVaultStatus,
  openLocalSqliteFile,
  createNewLocalSqliteFile,
  downloadJsonSnapshot,
  downloadSqliteBackup
} from '../../db/fs_vault.js';
import { ensureSchemaAndSeeds } from '../../db/seed_loader.js';
import { esc, showToast } from './toast.js';

export function renderVaultBar(container, { onOpenSync, onReloadApp }) {
  const st = getVaultStatus();
  const timeStr = st.lastSavedAt
    ? st.lastSavedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '--:--';

  const modeLabel = st.saving
    ? 'Salvando...'
    : st.mode === 'fs_handle'
      ? `Salvo no disco • ${timeStr}`
      : `Cache Local • ${timeStr}`;

  const dotClass = st.saving ? 'saving' : st.mode === 'fs_handle' ? '' : 'local';
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

  container.innerHTML = `
    <div class="vault-brand">
      <span>🥗 DespensaLocal</span>
      <span class="vault-status" title="Local de armazenamento do banco SQLite">
        <span class="vault-dot ${dotClass}"></span>
        <strong>${esc(st.fileName)}</strong>
        <span>• ${esc(modeLabel)}</span>
      </span>
    </div>
    <div class="vault-actions">
      ${st.supportsFileSystemAccess ? `
        <button class="btn btn-sm" id="vb-open">Abrir Arquivo</button>
        <button class="btn btn-sm" id="vb-new">Novo Cofre HD</button>
      ` : `
        <button class="btn btn-sm" id="vb-dl-sqlite">Baixar .sqlite</button>
      `}
      <button class="btn btn-sm" id="vb-snapshot">Snapshot JSON</button>
      <button class="btn btn-sm btn-primary" id="vb-sync">📱 Sincronizar Celular (QR P2P)</button>
      <button class="btn btn-sm" id="vb-theme" title="Alternar tema">${isDark ? '☀️' : '🌙'}</button>
    </div>
  `;

  container.querySelector('#vb-open')?.addEventListener('click', async () => {
    try {
      const name = await openLocalSqliteFile();
      await ensureSchemaAndSeeds();
      showToast(`Arquivo "${name}" aberto do disco!`);
      onReloadApp();
    } catch (err) {
      if (err.name !== 'AbortError') showToast(err.message);
    }
  });

  container.querySelector('#vb-new')?.addEventListener('click', async () => {
    try {
      const name = await createNewLocalSqliteFile(ensureSchemaAndSeeds);
      showToast(`Novo cofre "${name}" criado no disco!`);
      onReloadApp();
    } catch (err) {
      if (err.name !== 'AbortError') showToast(err.message);
    }
  });

  container.querySelector('#vb-dl-sqlite')?.addEventListener('click', () => {
    downloadSqliteBackup();
    showToast('Backup .sqlite baixado.');
  });

  container.querySelector('#vb-snapshot')?.addEventListener('click', () => {
    downloadJsonSnapshot();
    showToast('Snapshot JSON exportado.');
  });

  container.querySelector('#vb-sync')?.addEventListener('click', () => {
    onOpenSync();
  });

  container.querySelector('#vb-theme')?.addEventListener('click', () => {
    const next = isDark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('despensa_theme', next);
    renderVaultBar(container, { onOpenSync, onReloadApp });
  });
}
