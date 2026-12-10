// App Bootstrap, Navigation Router, Vault Auto-Save & Service Worker Registration
import { restoreLastIdbOrCreate, attachAutoSave, onVaultStatus } from './db/fs_vault.js';
import { ensureSchemaAndSeeds } from './db/seed_loader.js';
import { renderVaultBar } from './ui/components/vault_bar.js';
import { openSyncModal } from './ui/components/sync_modal.js';
import { renderTodayView } from './ui/views/today.js';
import { renderPantryView } from './ui/views/pantry.js';
import { renderPlannerView } from './ui/views/planner.js';
import { renderShoppingView } from './ui/views/shopping.js';
import { renderFamilyView } from './ui/views/family.js';
import { showToast } from './ui/components/toast.js';

const TABS = [
  { id: 'today', icon: '🍳', label: 'Hoje' },
  { id: 'pantry', icon: '🧊', label: 'Estoque' },
  { id: 'planner', icon: '📅', label: 'Semana' },
  { id: 'shopping', icon: '🛒', label: 'Compras' },
  { id: 'family', icon: '👨‍👩‍👧‍👦', label: 'Família' }
];

let activeTab = 'today';

function applySavedTheme() {
  const saved = localStorage.getItem('despensa_theme');
  if (saved) {
    document.documentElement.setAttribute('data-theme', saved);
  } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
}

function renderShell() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <header class="vault-bar" id="vault-bar"></header>
    <div class="main-layout">
      <nav class="side-nav" id="side-nav">
        ${TABS.map((t) => `
          <button class="nav-btn ${t.id === activeTab ? 'active' : ''}" data-tab="${t.id}">
            <span>${t.icon}</span>
            <span>${t.label}</span>
          </button>
        `).join('')}
      </nav>
      <main class="content-area" id="main-content"></main>
    </div>
    <nav class="mobile-nav" id="mobile-nav">
      ${TABS.map((t) => `
        <button class="nav-btn ${t.id === activeTab ? 'active' : ''}" data-tab="${t.id}">
          <span>${t.icon}</span>
          <span>${t.label}</span>
        </button>
      `).join('')}
    </nav>
  `;

  app.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.dataset.tab);
    });
  });

  updateVaultBar();
  renderActiveView();
}

function updateVaultBar() {
  const vb = document.getElementById('vault-bar');
  if (!vb) return;
  renderVaultBar(vb, {
    onOpenSync: () => openSyncModal({ onSynced: () => renderShell() }),
    onReloadApp: () => renderShell()
  });
}

function navigateTo(tabId) {
  activeTab = tabId;
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeTab);
  });
  renderActiveView();
}

function renderActiveView() {
  const main = document.getElementById('main-content');
  if (!main) return;
  if (activeTab === 'today') renderTodayView(main, { onNavigate: navigateTo });
  else if (activeTab === 'pantry') renderPantryView(main);
  else if (activeTab === 'planner') renderPlannerView(main);
  else if (activeTab === 'shopping') renderShoppingView(main);
  else if (activeTab === 'family') renderFamilyView(main);
}

async function bootstrap() {
  applySavedTheme();
  try {
    await restoreLastIdbOrCreate();
    await ensureSchemaAndSeeds();
    attachAutoSave();
    onVaultStatus(() => updateVaultBar());
    renderShell();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  } catch (err) {
    console.error('Erro ao inicializar DespensaLocal:', err);
    document.getElementById('app').innerHTML = `
      <div class="card" style="margin: 2rem auto; max-width: 560px;">
        <h2>Erro ao inicializar o DespensaLocal</h2>
        <p class="muted">${err.message}</p>
        <p class="muted">Dica: sirva a pasta via servidor HTTP estático (ex: <code>python -m http.server</code> ou GitHub Pages) para habilitar ES Modules e SQLite WASM.</p>
      </div>
    `;
    showToast('Erro de inicialização.');
  }
}

bootstrap();
