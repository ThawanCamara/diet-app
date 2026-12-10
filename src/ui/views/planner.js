// Aba 3: "Planejamento Semanal" — 7-day x 4-slot grid + Cook Double / Leftover Allocation
import { query, run, uuid } from '../../db/database.js';
import { esc, showToast } from '../components/toast.js';

const SLOTS = [
  { key: 'breakfast', label: 'Café' },
  { key: 'lunch', label: 'Almoço' },
  { key: 'snack', label: 'Lanche' },
  { key: 'dinner', label: 'Jantar' }
];

export function renderPlannerView(container) {
  const days = [];
  const today = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(today.getTime() + i * 86400000);
    days.push({
      iso: d.toISOString().slice(0, 10),
      label: d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })
    });
  }

  const meals = query(
    `SELECT pm.*, r.title AS recipe_title, r.is_batch_friendly
     FROM planned_meals pm
     LEFT JOIN recipes r ON r.id = pm.recipe_id
     WHERE pm.plan_date BETWEEN ? AND ?`,
    [days[0].iso, days[6].iso]
  );

  const recipes = query(`SELECT id, title, is_batch_friendly FROM recipes ORDER BY title ASC`);
  const members = query(`SELECT id FROM household_members WHERE active = 1`);
  const defaultDiners = JSON.stringify(members.map((m) => m.id));

  container.innerHTML = `
    <div class="card mb-2">
      <div class="section-title" style="margin-bottom: 0.5rem;">
        <span>📅 Planejamento Semanal (7 dias)</span>
      </div>
      <form id="plan-add-form" class="form-row" style="margin-bottom: 0;">
        <div class="field">
          <label>Dia</label>
          <select class="select" id="pl-date">
            ${days.map((d) => `<option value="${d.iso}">${esc(d.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Refeição</label>
          <select class="select" id="pl-slot">
            ${SLOTS.map((s) => `<option value="${s.key}">${s.label}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="grid-column: span 2;">
          <label>Receita</label>
          <select class="select" id="pl-recipe">
            ${recipes.map((r) => `<option value="${esc(r.id)}">${esc(r.title)}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="display:flex; align-items:flex-end; gap: 0.4rem;">
          <button type="submit" class="btn btn-primary" style="width:100%;">Agendar</button>
        </div>
      </form>
      <div class="mt-1">
        <label style="font-size: 0.84rem; cursor: pointer;">
          <input type="checkbox" id="pl-double" />
          <strong>Cozinhar em dobro</strong> (aloca automaticamente a sobra para o almoço do dia seguinte!)
        </label>
      </div>
    </div>

    <div class="planner-grid">
      ${days.map((d) => {
        const dayMeals = meals.filter((m) => m.plan_date === d.iso);
        return `
          <div class="planner-day">
            <strong style="font-size: 0.88rem; border-bottom: 1px solid var(--border); padding-bottom: 0.3rem;">
              ${esc(d.label)}
            </strong>
            ${SLOTS.map((s) => {
              const slotMeals = dayMeals.filter((m) => m.slot === s.key);
              return `
                <div class="planner-slot">
                  <div class="muted" style="font-size: 0.72rem; font-weight: 700;">${s.label.toUpperCase()}</div>
                  ${slotMeals.length === 0 ? `<div class="muted" style="font-size: 0.75rem;">—</div>` : ''}
                  ${slotMeals.map((sm) => `
                    <div style="display:flex; justify-content:space-between; align-items:center; gap: 0.25rem; margin-top: 0.2rem;">
                      <span style="font-weight: 600;">
                        ${sm.status === 'cooked' ? '✅ ' : ''}${esc(sm.recipe_title || 'Sobra pronta')}
                      </span>
                      <button class="btn btn-sm" style="padding: 0 4px; font-size:0.7rem;" data-del-plan="${esc(sm.id)}">✕</button>
                    </div>
                  `).join('')}
                </div>
              `;
            }).join('')}
          </div>
        `;
      }).join('')}
    </div>
  `;

  container.querySelector('#plan-add-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const date = container.querySelector('#pl-date').value;
    const slot = container.querySelector('#pl-slot').value;
    const recipeId = container.querySelector('#pl-recipe').value;
    const cookDouble = container.querySelector('#pl-double').checked;

    run(
      `INSERT INTO planned_meals (id, plan_date, slot, recipe_id, prepared_batch_id, diner_member_ids, guest_portions, status)
       VALUES (?, ?, ?, ?, NULL, ?, 0, 'planned')`,
      [uuid(), date, slot, recipeId, defaultDiners]
    );

    if (cookDouble) {
      const nextDay = new Date(new Date(date + 'T00:00:00').getTime() + 86400000).toISOString().slice(0, 10);
      run(
        `INSERT INTO planned_meals (id, plan_date, slot, recipe_id, prepared_batch_id, diner_member_ids, guest_portions, status)
         VALUES (?, ?, 'lunch', ?, NULL, ?, 0, 'planned')`,
        [uuid(), nextDay, recipeId, defaultDiners]
      );
      showToast('Refeição agendada em dobro + sobra alocada para o dia seguinte!');
    } else {
      showToast('Refeição agendada!');
    }
    renderPlannerView(container);
  });

  container.querySelectorAll('[data-del-plan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      run(`DELETE FROM planned_meals WHERE id = ?`, [btn.dataset.delPlan]);
      renderPlannerView(container);
    });
  });
}
