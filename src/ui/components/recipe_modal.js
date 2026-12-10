// Recipe Detail & "Cozinhar Agora!" Modal (Automatic stock deduction + leftover batch creation)
import { cookRecipeAndDeductStock } from '../../engine/portion_scaler.js';
import { esc, showToast, closeModal } from './toast.js';

export function openRecipeModal(recommendation, { activeMemberIds, slot = 'dinner', onCooked }) {
  const { recipe, totalPortions, scaledIngredients, nutrition, adaptationHints } = recommendation;
  const root = document.getElementById('modal-root');
  if (!root) return;

  const suggestedLeftover = Math.max(0, Math.round((totalPortions >= 2 ? 2 : 0) * 10) / 10);

  root.innerHTML = `
    <div class="modal-backdrop" id="rec-modal-bg">
      <div class="modal-box">
        <div class="card-header">
          <div>
            <h2 class="card-title">${esc(recipe.title)}</h2>
            <div class="muted">${recipe.prep_time_min} min • Escalonado para <strong>${totalPortions.toFixed(1)}</strong> porções</div>
          </div>
          <button class="btn btn-sm" id="rec-close">✕</button>
        </div>

        <div class="chip-row mb-1">
          <span class="badge badge-primary">~${nutrition.kcal} kcal/porção</span>
          <span class="badge">${nutrition.protein_g}g proteína</span>
          <span class="badge">${nutrition.carbs_g}g carb</span>
          <span class="badge">${nutrition.fiber_g}g fibras</span>
        </div>

        ${adaptationHints.length > 0 ? `
          <div class="card mb-1" style="background: var(--warn-soft); border-color: transparent; padding: 0.65rem;">
            <strong>Adaptações sugeridas:</strong>
            <ul style="margin: 0.25rem 0 0 1.2rem; padding: 0;">
              ${adaptationHints.map((h) => `<li>${esc(h)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}

        ${recipe.split_adaptation_md ? `
          <p class="muted mb-1">💡 <strong>Dica da casa:</strong> ${esc(recipe.split_adaptation_md)}</p>
        ` : ''}

        <h3 style="margin: 0.75rem 0 0.35rem; font-size: 0.95rem;">Ingredientes (escalonados)</h3>
        <ul style="margin: 0 0 0.75rem 1.2rem; padding: 0; font-size: 0.9rem;">
          ${scaledIngredients.map((ing) => `
            <li>
              <strong>${ing.scaled_display_qty} ${esc(ing.display_unit)}</strong>
              (${ing.scaled_grams_or_ml} g/ml) — ${esc(ing.food_name.split(',')[0])}
              ${ing.role !== 'essential' ? `<span class="muted">(${esc(ing.role)})</span>` : ''}
            </li>
          `).join('')}
        </ul>

        <h3 style="margin: 0.75rem 0 0.35rem; font-size: 0.95rem;">Modo de Preparo</h3>
        <div style="white-space: pre-line; font-size: 0.9rem; background: var(--surface-2); padding: 0.7rem; border-radius: 8px; margin-bottom: 1rem;">
          ${esc(recipe.instructions_md)}
        </div>

        <div class="card" style="background: var(--primary-soft); border-color: transparent;">
          <h3 style="margin: 0 0 0.5rem; font-size: 0.95rem;">🍳 Confirmar Preparo ("Cozinhei!")</h3>
          <div class="form-row">
            <div class="field">
              <label>Sobraram porções prontas?</label>
              <input type="number" step="0.5" min="0" class="input" id="cook-leftover" value="${suggestedLeftover}" />
            </div>
            <div class="field">
              <label>Guardar sobras onde?</label>
              <select class="select" id="cook-loc">
                <option value="fridge">Geladeira (+3 dias)</option>
                <option value="freezer">Freezer (+60 dias)</option>
              </select>
            </div>
          </div>
          <div style="display: flex; gap: 0.5rem; justify-content: flex-end;">
            <button class="btn" id="rec-cancel">Cancelar</button>
            <button class="btn btn-primary" id="rec-confirm-cook">Abater Estoque & Registrar</button>
          </div>
        </div>
      </div>
    </div>
  `;

  root.querySelector('#rec-close').addEventListener('click', closeModal);
  root.querySelector('#rec-cancel').addEventListener('click', closeModal);
  root.querySelector('#rec-modal-bg').addEventListener('click', (e) => {
    if (e.target.id === 'rec-modal-bg') closeModal();
  });

  root.querySelector('#rec-confirm-cook').addEventListener('click', () => {
    const leftoverPortions = parseFloat(root.querySelector('#cook-leftover').value) || 0;
    const leftoverLocation = root.querySelector('#cook-loc').value;
    const res = cookRecipeAndDeductStock({
      recipe,
      scaledIngredients,
      portionsCooked: totalPortions,
      leftoverPortions,
      leftoverLocation,
      dinerMemberIds: activeMemberIds,
      slot
    });
    closeModal();
    showToast(
      `Refeição registrada! ${res.deductedCount} item(ns) abatidos do estoque` +
      (leftoverPortions > 0 ? ` + ${leftoverPortions} porções salvas.` : '.')
    );
    if (onCooked) onCooked();
  });
}
