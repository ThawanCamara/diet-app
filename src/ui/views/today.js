// Aba 1: "Hoje / O Que Cozinhar?" — Decision Engine Home
import { query } from '../../db/database.js';
import { recommendRecipes } from '../../engine/recommender.js';
import { consumePreparedBatch } from '../../engine/portion_scaler.js';
import { openRecipeModal } from '../components/recipe_modal.js';
import { esc, showToast } from '../components/toast.js';

const state = {
  selectedMemberIds: null, // null = all active
  guestPortions: 0,
  mealSlot: 'all',
  maxPrepMin: 999,
  searchQuery: ''
};

export function renderTodayView(container, { onNavigate }) {
  const members = query(`SELECT * FROM household_members WHERE active = 1 ORDER BY name ASC`);
  if (state.selectedMemberIds === null) {
    state.selectedMemberIds = members.map((m) => m.id);
  }

  const batches = query(`SELECT * FROM prepared_batches ORDER BY expires_at ASC`);
  const recs = recommendRecipes({
    activeMemberIds: state.selectedMemberIds,
    guestPortions: state.guestPortions,
    mealSlot: state.mealSlot,
    maxPrepMin: state.maxPrepMin,
    searchQuery: state.searchQuery
  });

  const invCount = query(`SELECT COUNT(*) AS cnt FROM inventory_items`)[0]?.cnt || 0;

  container.innerHTML = `
    <div class="card mb-2">
      <div class="section-title" style="margin-bottom: 0.6rem;">
        <span>🍽️ O Que Cozinhar Agora?</span>
        <span class="muted">${recs.length} opções compatíveis</span>
      </div>

      <div class="mb-1">
        <div class="muted mb-1" style="font-size: 0.78rem; font-weight: 700;">QUEM VAI COMER?</div>
        <div class="chip-row">
          ${members.map((m) => {
            const active = state.selectedMemberIds.includes(m.id);
            return `<button class="chip ${active ? 'active' : ''}" data-member-toggle="${esc(m.id)}">
              ${active ? '✓' : '+'} ${esc(m.name)} (${m.portion_factor}x)
            </button>`;
          }).join('')}
          <button class="chip ${state.guestPortions > 0 ? 'active' : ''}" id="btn-guest-toggle">
            + Visita (${state.guestPortions})
          </button>
        </div>
      </div>

      <div class="form-row mt-1" style="margin-bottom: 0;">
        <div class="field">
          <label>Refeição</label>
          <select class="select" id="flt-slot">
            <option value="all" ${state.mealSlot === 'all' ? 'selected' : ''}>Todas</option>
            <option value="breakfast" ${state.mealSlot === 'breakfast' ? 'selected' : ''}>Café da Manhã</option>
            <option value="lunch" ${state.mealSlot === 'lunch' ? 'selected' : ''}>Almoço</option>
            <option value="snack" ${state.mealSlot === 'snack' ? 'selected' : ''}>Lanche</option>
            <option value="dinner" ${state.mealSlot === 'dinner' ? 'selected' : ''}>Jantar</option>
          </select>
        </div>
        <div class="field">
          <label>Tempo Disponível</label>
          <select class="select" id="flt-time">
            <option value="999" ${state.maxPrepMin === 999 ? 'selected' : ''}>Qualquer tempo</option>
            <option value="20" ${state.maxPrepMin === 20 ? 'selected' : ''}>Rápido (até 20 min)</option>
            <option value="35" ${state.maxPrepMin === 35 ? 'selected' : ''}>Até 35 min</option>
          </select>
        </div>
        <div class="field">
          <label>Buscar prato</label>
          <input type="search" class="input" id="flt-search" value="${esc(state.searchQuery)}" placeholder="Ex: feijão, frango, polenta..." />
        </div>
      </div>
    </div>

    ${invCount === 0 ? `
      <div class="card mb-2" style="background: var(--accent-soft); border-color: transparent;">
        <strong>Sua despensa ainda está vazia!</strong>
        <span class="muted">Adicione seus itens na aba Estoque ou carregue uma despensa de exemplo para ver o motor priorizar o que vai vencer.</span>
        <button class="btn btn-sm btn-primary" id="go-pantry-btn" style="margin-left: 0.5rem;">Ir para Estoque</button>
      </div>
    ` : ''}

    ${batches.length > 0 ? `
      <div class="mb-2">
        <h3 class="section-title">🍲 Já Pronto na Geladeira / Freezer</h3>
        <div class="grid-cards">
          ${batches.map((b) => {
            const locLabel = b.location === 'freezer' ? 'Freezer' : 'Geladeira';
            return `
              <div class="card" style="border-left: 4px solid var(--primary);">
                <div class="card-header">
                  <div>
                    <h4 class="card-title">${esc(b.title)}</h4>
                    <div class="muted">${locLabel} • Vence: ${esc(b.expires_at)}</div>
                  </div>
                  <span class="badge badge-primary">${b.portions_remaining} porções</span>
                </div>
                ${b.notes ? `<div class="muted mb-1">${esc(b.notes)}</div>` : ''}
                <button class="btn btn-primary btn-sm" data-consume-batch="${esc(b.id)}">
                  Consumir 1 porção agora
                </button>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : ''}

    <h3 class="section-title">✨ Melhores Sugestões para Agora</h3>
    <div class="grid-cards">
      ${recs.slice(0, 18).map((r, idx) => {
        const rec = r.recipe;
        return `
          <div class="card" style="display:flex; flex-direction:column; justify-content:space-between;">
            <div>
              <div class="card-header">
                <div>
                  <h4 class="card-title">${esc(rec.title)}</h4>
                  <div class="muted">${rec.prep_time_min} min • ${r.coveragePct}% em casa • ${r.totalPortions.toFixed(1)} porções</div>
                </div>
                <div class="score-pill" title="Pontuação multicritério">${r.score}</div>
              </div>

              <div class="chip-row mb-1">
                ${r.reasons.map((rs) => {
                  const cls = rs.type === 'rescue' ? 'badge-danger'
                    : rs.type === 'stock_full' ? 'badge-ok'
                    : rs.type === 'repeat' ? 'badge-warn'
                    : 'badge';
                  return `<span class="badge ${cls}">${esc(rs.text)}</span>`;
                }).join('')}
              </div>

              ${r.adaptationHints.length > 0 ? `
                <div class="muted mb-1" style="font-size: 0.8rem;">
                  🔄 ${esc(r.adaptationHints[0])}
                </div>
              ` : ''}
            </div>

            <div>
              <div class="muted mb-1" style="font-size: 0.78rem;">
                Porção: ~${r.nutrition.kcal} kcal • ${r.nutrition.protein_g}g prot • ${r.nutrition.fiber_g}g fibras
              </div>
              <button class="btn btn-primary btn-sm" data-open-rec="${idx}" style="width:100%;">
                Ver Receita & Cozinhar
              </button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  // Event listeners
  container.querySelector('#go-pantry-btn')?.addEventListener('click', () => onNavigate('pantry'));

  container.querySelectorAll('[data-member-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.memberToggle;
      if (state.selectedMemberIds.includes(id)) {
        if (state.selectedMemberIds.length > 1) {
          state.selectedMemberIds = state.selectedMemberIds.filter((x) => x !== id);
        }
      } else {
        state.selectedMemberIds.push(id);
      }
      renderTodayView(container, { onNavigate });
    });
  });

  container.querySelector('#btn-guest-toggle')?.addEventListener('click', () => {
    state.guestPortions = state.guestPortions === 0 ? 1 : state.guestPortions === 1 ? 2 : 0;
    renderTodayView(container, { onNavigate });
  });

  container.querySelector('#flt-slot')?.addEventListener('change', (e) => {
    state.mealSlot = e.target.value;
    renderTodayView(container, { onNavigate });
  });
  container.querySelector('#flt-time')?.addEventListener('change', (e) => {
    state.maxPrepMin = Number(e.target.value);
    renderTodayView(container, { onNavigate });
  });
  container.querySelector('#flt-search')?.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderTodayView(container, { onNavigate });
  });

  container.querySelectorAll('[data-consume-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const res = consumePreparedBatch(btn.dataset.consumeBatch, 1);
      showToast(res.remaining > 0 ? `1 porção consumida (${res.remaining} restantes).` : 'Última porção consumida!');
      renderTodayView(container, { onNavigate });
    });
  });

  container.querySelectorAll('[data-open-rec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = recs[Number(btn.dataset.openRec)];
      openRecipeModal(r, {
        activeMemberIds: state.selectedMemberIds,
        slot: state.mealSlot === 'all' ? 'dinner' : state.mealSlot,
        onCooked: () => renderTodayView(container, { onNavigate })
      });
    });
  });
}
