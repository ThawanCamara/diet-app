// Aba 5: "Família, Catálogo & Dados Regionais" — Members, TACO Search, CEASA/RS & NFC-e RS Importers, JSON Backup
import { query, run, getDb, transaction, importJsonSnapshot, uuid } from '../../db/database.js';
import { importCeasaCsvText } from '../../integrations/ceasa_importer.js';
import { parseNfceRsInput, commitNfceRsImport } from '../../integrations/nfce_rs_importer.js';
import { esc, showToast } from '../components/toast.js';

let tacoSearchQuery = '';

export function renderFamilyView(container) {
  const members = query(`SELECT * FROM household_members ORDER BY name ASC`);
  const rules = query(`
    SELECT r.*, m.name AS member_name, f.name AS food_name
    FROM member_food_rules r
    JOIN household_members m ON m.id = r.member_id
    LEFT JOIN foods f ON f.id = r.food_id
  `);
  const foods = query(
    `SELECT f.id, f.name, f.canonical_group, n.kcal, n.protein_g, n.carbs_g, n.fat_g, n.fiber_g
     FROM foods f
     LEFT JOIN food_nutrients n ON n.food_id = f.id
     WHERE f.name LIKE ?
     ORDER BY f.name ASC
     LIMIT 30`,
    [`%${tacoSearchQuery}%`]
  );
  const allFoods = query(`SELECT id, name FROM foods ORDER BY name ASC`);

  container.innerHTML = `
    <div class="grid-2 mb-2">
      <div class="card">
        <h3 class="section-title">👨‍👩‍👧‍👦 Moradores da Casa</h3>
        <div class="mb-1">
          ${members.map((m) => {
            let tags = [];
            try { tags = JSON.parse(m.dietary_tags || '[]'); } catch {}
            return `
              <div style="display:flex; justify-content:space-between; align-items:center; padding: 0.45rem 0; border-bottom: 1px solid var(--border);">
                <div>
                  <strong>${esc(m.name)}</strong>
                  <span class="badge">${m.portion_factor}x porção</span>
                  ${tags.map((t) => `<span class="badge badge-warn">${esc(t)}</span>`).join('')}
                </div>
                <button class="btn btn-sm btn-danger" data-del-member="${esc(m.id)}">✕</button>
              </div>
            `;
          }).join('')}
        </div>

        <form id="add-member-form" class="form-row" style="margin-bottom: 0;">
          <div class="field">
            <label>Nome</label>
            <input type="text" class="input" id="mem-name" placeholder="Ex: Ana" required />
          </div>
          <div class="field">
            <label>Fator Porção</label>
            <input type="number" step="0.1" min="0.3" max="2.5" class="input" id="mem-factor" value="1.0" />
          </div>
          <div class="field">
            <label>Restrição</label>
            <select class="select" id="mem-tag">
              <option value="">Nenhuma</option>
              <option value="sem_lactose">Sem Lactose</option>
              <option value="sem_gluten">Sem Glúten</option>
              <option value="vegetariano">Vegetariano</option>
            </select>
          </div>
          <div class="field" style="display:flex; align-items:flex-end;">
            <button type="submit" class="btn btn-primary" style="width:100%;">+ Morador</button>
          </div>
        </form>
      </div>

      <div class="card">
        <h3 class="section-title">🚫 Alergias, Aversões & Favoritos</h3>
        <div class="mb-1" style="max-height: 160px; overflow-y: auto;">
          ${rules.length === 0 ? `<div class="muted">Nenhuma regra cadastrada.</div>` : ''}
          ${rules.map((r) => `
            <div style="display:flex; justify-content:space-between; align-items:center; padding: 0.35rem 0; border-bottom: 1px solid var(--border); font-size:0.85rem;">
              <span>
                <strong>${esc(r.member_name)}</strong>:
                <span class="badge ${r.rule_type === 'favorite' ? 'badge-ok' : 'badge-danger'}">${esc(r.rule_type)}</span>
                ${esc((r.food_name || r.category || '').split(',')[0])}
              </span>
              <button class="btn btn-sm" data-del-rule="${esc(r.id)}">✕</button>
            </div>
          `).join('')}
        </div>

        <form id="add-rule-form" class="form-row" style="margin-bottom: 0;">
          <div class="field">
            <label>Morador</label>
            <select class="select" id="rl-member">
              ${members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Tipo</label>
            <select class="select" id="rl-type">
              <option value="allergy">Alergia (Bloqueia)</option>
              <option value="hard_dislike">Não come (Bloqueia)</option>
              <option value="avoid">Evitar</option>
              <option value="favorite">Favorito (+Score)</option>
            </select>
          </div>
          <div class="field" style="grid-column: span 2;">
            <label>Alimento</label>
            <select class="select" id="rl-food">
              ${allFoods.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field" style="display:flex; align-items:flex-end;">
            <button type="submit" class="btn btn-primary" style="width:100%;">Salvar Regra</button>
          </div>
        </form>
      </div>
    </div>

    <div class="grid-2 mb-2">
      <div class="card">
        <h3 class="section-title">🧾 Importar NFC-e RS (Nota Fiscal Gaúcha)</h3>
        <p class="muted">Cole o XML da NFC-e ou texto da lista de itens do portal SEFAZ-RS (100% local):</p>
        <textarea class="textarea mb-1" id="nfce-input" rows="4" placeholder="<nfeProc>...</nfeProc> ou linhas: ARROZ CAMIL 1KG 6,49"></textarea>
        <button class="btn btn-primary btn-sm" id="btn-import-nfce">Processar & Salvar Preços/Estoque</button>
      </div>

      <div class="card">
        <h3 class="section-title">🥬 Importar Cotações CEASA/RS & Backup JSON</h3>
        <p class="muted">Importe arquivo CSV de cotações da CEASA/RS ou restaure um Snapshot JSON:</p>
        <div class="chip-row mb-1">
          <label class="btn btn-sm btn-primary" style="cursor:pointer;">
            📄 Importar CSV CEASA/RS
            <input type="file" id="ceasa-file" accept=".csv,.txt" style="display:none;" />
          </label>
          <label class="btn btn-sm" style="cursor:pointer;">
            📥 Restaurar Snapshot JSON
            <input type="file" id="json-restore-file" accept=".json" style="display:none;" />
          </label>
        </div>
        <div class="muted" style="font-size: 0.78rem;">
          Base nutricional: TACO 4ª Edição (NEPA/UNICAMP) via MapaNutri (CC BY 4.0) — 100% Offline.
        </div>
      </div>
    </div>

    <div class="card">
      <div class="section-title">
        <span>📚 Consulta Nutricional TACO Offline (100g)</span>
        <input type="search" class="input" id="taco-search" style="max-width: 280px;" value="${esc(tacoSearchQuery)}" placeholder="Buscar na TACO..." />
      </div>
      <div style="overflow-x: auto;">
        <table style="width: 100%; border-collapse: collapse; font-size: 0.85rem;">
          <thead>
            <tr style="text-align: left; border-bottom: 2px solid var(--border);">
              <th style="padding: 0.45rem;">Alimento</th>
              <th style="padding: 0.45rem;">Grupo</th>
              <th style="padding: 0.45rem;">Kcal</th>
              <th style="padding: 0.45rem;">Prot (g)</th>
              <th style="padding: 0.45rem;">Carb (g)</th>
              <th style="padding: 0.45rem;">Gord (g)</th>
              <th style="padding: 0.45rem;">Fibras (g)</th>
            </tr>
          </thead>
          <tbody>
            ${foods.map((f) => `
              <tr style="border-bottom: 1px solid var(--border);">
                <td style="padding: 0.45rem;"><strong>${esc(f.name)}</strong></td>
                <td style="padding: 0.45rem;"><span class="badge">${esc(f.canonical_group)}</span></td>
                <td style="padding: 0.45rem;">${f.kcal ?? '-'}</td>
                <td style="padding: 0.45rem;">${f.protein_g ?? '-'}</td>
                <td style="padding: 0.45rem;">${f.carbs_g ?? '-'}</td>
                <td style="padding: 0.45rem;">${f.fat_g ?? '-'}</td>
                <td style="padding: 0.45rem;">${f.fiber_g ?? '-'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#add-member-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = container.querySelector('#mem-name').value.trim();
    const factor = parseFloat(container.querySelector('#mem-factor').value) || 1.0;
    const tag = container.querySelector('#mem-tag').value;
    const tags = tag ? [tag] : [];
    run(
      `INSERT INTO household_members (id, name, portion_factor, dietary_tags, nutrition_focus, active)
       VALUES (?, ?, ?, ?, '[]', 1)`,
      [uuid(), name, factor, JSON.stringify(tags)]
    );
    showToast(`Morador "${name}" adicionado!`);
    renderFamilyView(container);
  });

  container.querySelectorAll('[data-del-member]').forEach((btn) => {
    btn.addEventListener('click', () => {
      run(`DELETE FROM household_members WHERE id = ?`, [btn.dataset.delMember]);
      renderFamilyView(container);
    });
  });

  container.querySelector('#add-rule-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    run(
      `INSERT INTO member_food_rules (id, member_id, food_id, category, rule_type, notes)
       VALUES (?, ?, ?, NULL, ?, NULL)`,
      [
        uuid(),
        container.querySelector('#rl-member').value,
        container.querySelector('#rl-food').value,
        container.querySelector('#rl-type').value
      ]
    );
    showToast('Regra alimentar salva!');
    renderFamilyView(container);
  });

  container.querySelectorAll('[data-del-rule]').forEach((btn) => {
    btn.addEventListener('click', () => {
      run(`DELETE FROM member_food_rules WHERE id = ?`, [btn.dataset.delRule]);
      renderFamilyView(container);
    });
  });

  container.querySelector('#btn-import-nfce')?.addEventListener('click', () => {
    try {
      const parsed = parseNfceRsInput(container.querySelector('#nfce-input').value);
      const res = commitNfceRsImport(parsed, true);
      showToast(`NFC-e (${parsed.storeName}): ${res.matchedPrices} preços e ${res.addedStock} itens no estoque!`);
      container.querySelector('#nfce-input').value = '';
    } catch (err) {
      showToast(err.message);
    }
  });

  container.querySelector('#ceasa-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const res = importCeasaCsvText(txt);
      showToast(`CEASA/RS: ${res.imported} cotações importadas!`);
    } catch (err) {
      showToast(err.message);
    }
  });

  container.querySelector('#json-restore-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      importJsonSnapshot(JSON.parse(txt));
      showToast('Snapshot JSON restaurado!');
      renderFamilyView(container);
    } catch (err) {
      showToast('Erro ao restaurar JSON: ' + err.message);
    }
  });

  container.querySelector('#taco-search')?.addEventListener('input', (e) => {
    tacoSearchQuery = e.target.value;
    renderFamilyView(container);
  });
}
