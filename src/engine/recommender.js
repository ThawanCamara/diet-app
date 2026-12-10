// Multicriteria Decision Engine: "O Que Cozinhar Agora?"
import { query } from '../db/database.js';
import { loadNutrientMap, estimateRecipeNutritionPerPortion } from './nutrition_calc.js';
import { computeTotalPortions, scaleRecipeIngredients } from './portion_scaler.js';

function parseJson(str, fallback = []) {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}

function daysUntil(isoDate) {
  if (!isoDate) return 999;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const target = new Date(isoDate + 'T00:00:00');
  return Math.round((target - now) / 86400000);
}

export function recommendRecipes({
  activeMemberIds = [],
  guestPortions = 0,
  mealSlot = 'all',     // 'all' | 'breakfast' | 'lunch' | 'snack' | 'dinner'
  maxPrepMin = 999,
  searchQuery = ''
} = {}) {
  const allMembers = query(`SELECT * FROM household_members WHERE active = 1`);
  const activeMembers = activeMemberIds.length > 0
    ? allMembers.filter((m) => activeMemberIds.includes(m.id))
    : allMembers;

  const totalPortions = computeTotalPortions(activeMembers, guestPortions);

  // Load member rules & dietary tags
  const rules = activeMembers.length > 0
    ? query(
        `SELECT * FROM member_food_rules WHERE member_id IN (${activeMembers.map(() => '?').join(',')})`,
        activeMembers.map((m) => m.id)
      )
    : [];

  const dietaryTags = new Set();
  const nutritionFocus = new Set();
  for (const m of activeMembers) {
    for (const t of parseJson(m.dietary_tags)) dietaryTags.add(t);
    for (const f of parseJson(m.nutrition_focus)) nutritionFocus.add(f);
  }

  // Load inventory grouped by food_id
  const inventoryRows = query(`
    SELECT i.*, f.name AS food_name, f.canonical_group, f.allergen_tags
    FROM inventory_items i
    JOIN foods f ON f.id = i.food_id
  `);
  const invByFood = new Map();
  for (const row of inventoryRows) {
    if (!invByFood.has(row.food_id)) invByFood.set(row.food_id, []);
    invByFood.get(row.food_id).push(row);
  }

  // Load recent prices (median/latest per food_id)
  const priceRows = query(`
    SELECT ph.food_id, ph.normalized_price_kg, s.name AS store_name
    FROM price_history ph
    LEFT JOIN stores s ON s.id = ph.store_id
    ORDER BY ph.recorded_at DESC
  `);
  const priceByFood = new Map();
  for (const p of priceRows) {
    if (!priceByFood.has(p.food_id)) priceByFood.set(p.food_id, p);
  }

  // Load current month RS seasonality
  const currentMonth = new Date().getMonth() + 1;
  const seasonRows = query(`SELECT food_id, supply_tier FROM seasonality_rs WHERE month = ?`, [currentMonth]);
  const seasonByFood = new Map(seasonRows.map((s) => [s.food_id, s.supply_tier]));

  // Load recent cooked meals (last 4 days) for repetition penalty
  const fourDaysAgo = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10);
  const recentMeals = query(
    `SELECT recipe_id, plan_date FROM planned_meals WHERE status = 'cooked' AND plan_date >= ? AND recipe_id IS NOT NULL`,
    [fourDaysAgo]
  );
  const recentRecipeIds = new Set(recentMeals.map((r) => r.recipe_id));

  // Load all recipes & ingredients
  const recipes = query(`SELECT * FROM recipes`);
  const allIngredients = query(`
    SELECT ri.*, f.name AS food_name, f.canonical_group, f.allergen_tags
    FROM recipe_ingredients ri
    JOIN foods f ON f.id = ri.food_id
  `);
  const ingsByRecipe = new Map();
  for (const ing of allIngredients) {
    if (!ingsByRecipe.has(ing.recipe_id)) ingsByRecipe.set(ing.recipe_id, []);
    ingsByRecipe.get(ing.recipe_id).push(ing);
  }

  const nutrientMap = loadNutrientMap();
  const qLower = (searchQuery || '').trim().toLowerCase();

  const results = [];

  for (const rec of recipes) {
    const mealTypes = parseJson(rec.meal_types);
    if (mealSlot !== 'all' && !mealTypes.includes(mealSlot)) continue;
    if ((Number(rec.prep_time_min) || 30) > maxPrepMin) continue;
    if (qLower && !rec.title.toLowerCase().includes(qLower)) continue;

    const rawIngs = ingsByRecipe.get(rec.id) || [];
    const scaledIngs = scaleRecipeIngredients(rec, rawIngs, totalPortions);

    // --- STAGE 1: Hard Constraints ---
    let blocked = false;
    const adaptationHints = [];

    for (const ing of scaledIngs) {
      const allergens = parseJson(ing.allergen_tags);
      const memberBlocks = rules.filter(
        (r) =>
          (r.rule_type === 'allergy' || r.rule_type === 'hard_dislike') &&
          (r.food_id === ing.food_id || (r.category && r.category === ing.canonical_group))
      );

      let tagBlocked = false;
      if (dietaryTags.has('sem_lactose') && allergens.includes('lactose')) tagBlocked = true;
      if (dietaryTags.has('sem_gluten') && allergens.includes('gluten')) tagBlocked = true;
      if (dietaryTags.has('vegetariano') && ing.canonical_group === 'proteinas' && !allergens.includes('ovo')) {
        // Note: eggs are allowed for ovolacto-vegetarians; meat/fish blocked
        if (!ing.food_name.toLowerCase().includes('ovo')) tagBlocked = true;
      }

      if (memberBlocks.length > 0 || tagBlocked) {
        if (ing.role === 'essential') {
          blocked = true;
          break;
        } else {
          adaptationHints.push(`Adaptar/omitir: ${ing.food_name.split(',')[0]}`);
        }
      }
    }

    if (blocked) continue;

    // --- STAGE 2: Multicriteria Score ---
    let urgencyMax = 0;
    const rescuedItems = [];
    let coveredCount = 0;
    let totalCheckCount = 0;
    let missingCostBrl = 0;
    const missingItems = [];
    let seasonBonus = 0;
    let seasonCount = 0;
    let tasteScore = 0;

    for (const ing of scaledIngs) {
      const isSeasoning = ing.role === 'seasoning';
      const subs = parseJson(ing.substitute_group_json);
      const candidates = [ing.food_id, ...subs];

      let bestInv = null;
      let usedSubName = null;

      for (const cid of candidates) {
        const list = invByFood.get(cid) || [];
        if (list.length > 0) {
          // Pick item with earliest expiration or non-empty level
          const usable = list.find((it) => it.tracking_mode === 'exact' ? (Number(it.qty_grams_or_ml) || 0) > 0 : it.level_status !== 'empty');
          if (usable) {
            bestInv = usable;
            if (cid !== ing.food_id) usedSubName = usable.food_name.split(',')[0];
            break;
          }
        }
      }

      if (!isSeasoning) totalCheckCount++;

      if (bestInv) {
        if (!isSeasoning) coveredCount++;
        if (usedSubName) {
          adaptationHints.push(`Substituir ${ing.food_name.split(',')[0]} por ${usedSubName}`);
        }
        // Check expiration urgency
        if (bestInv.expires_at) {
          const d = daysUntil(bestInv.expires_at);
          if (d <= 2) {
            urgencyMax = Math.max(urgencyMax, 1.0);
            rescuedItems.push({ name: bestInv.food_name.split(',')[0], days: d });
          } else if (d <= 5) {
            urgencyMax = Math.max(urgencyMax, 0.6);
            rescuedItems.push({ name: bestInv.food_name.split(',')[0], days: d });
          }
        }
      } else if (!isSeasoning && ing.role !== 'optional_topping') {
        // Missing ingredient
        const pInfo = priceByFood.get(ing.food_id);
        const estCost = pInfo ? (pInfo.normalized_price_kg / 1000) * ing.scaled_grams_or_ml : 2.5;
        missingCostBrl += estCost;
        missingItems.push({
          food_id: ing.food_id,
          name: ing.food_name.split(',')[0],
          estCost: Math.round(estCost * 100) / 100,
          store: pInfo?.store_name || null
        });

        const tier = seasonByFood.get(ing.food_id);
        if (tier) {
          seasonCount++;
          if (tier === 'high') seasonBonus += 1.0;
          else if (tier === 'medium') seasonBonus += 0.5;
        }
      }

      // Taste rules
      for (const r of rules) {
        if (r.food_id === ing.food_id) {
          if (r.rule_type === 'favorite') tasteScore += 0.35;
          if (r.rule_type === 'avoid') tasteScore -= 0.4;
        }
      }
    }

    const uValidade = urgencyMax; // 0..1
    const cEstoque = totalCheckCount > 0 ? coveredCount / totalCheckCount : 1;
    const pCusto = Math.min(1.0, missingCostBrl / 35.0);
    const nutrition = estimateRecipeNutritionPerPortion(rawIngs, rec.base_portions, nutrientMap);

    // Nutrition score (non-restrictive balance)
    let nNutri = 0.4;
    if (nutrition.protein_g >= 18) nNutri += 0.25;
    if (nutrition.fiber_g >= 4) nNutri += 0.2;
    if (nutrition.sodium_mg <= 700) nNutri += 0.15;
    if (nutritionFocus.has('mais_proteina') && nutrition.protein_g >= 25) nNutri = Math.min(1, nNutri + 0.15);
    if (nutritionFocus.has('menos_sodio') && nutrition.sodium_mg > 800) nNutri = Math.max(0, nNutri - 0.25);

    const sPoa = seasonCount > 0 ? seasonBonus / seasonCount : (cEstoque === 1 ? 0.5 : 0.3);
    const gGosto = Math.max(0, Math.min(1, 0.5 + tasteScore));
    const rRepeticao = recentRecipeIds.has(rec.id) ? 1.0 : 0.0;

    // Formula from SPEC.md (max ~85 raw, normalized to 0..100)
    const rawScore =
      30 * uValidade +
      25 * cEstoque -
      15 * pCusto +
      10 * nNutri +
      10 * sPoa +
      10 * gGosto -
      20 * rRepeticao;

    const score = Math.max(0, Math.min(100, Math.round((rawScore / 85) * 100)));

    // --- STAGE 3: Explainability ---
    const reasons = [];
    if (rescuedItems.length > 0) {
      const names = [...new Set(rescuedItems.map((x) => x.name))].slice(0, 2).join(' e ');
      const minD = Math.min(...rescuedItems.map((x) => x.days));
      const when = minD <= 0 ? 'vence hoje!' : minD === 1 ? 'vence amanhã' : `vence em ${minD} dias`;
      reasons.push({ type: 'rescue', text: `Salva: ${names} (${when})` });
    }
    if (missingItems.length === 0) {
      reasons.push({ type: 'stock_full', text: '100% em casa • Custo extra R$ 0,00' });
    } else {
      const names = missingItems.slice(0, 2).map((m) => m.name).join(', ');
      const extra = missingItems.length > 2 ? ` +${missingItems.length - 2}` : '';
      reasons.push({
        type: 'missing',
        text: `Falta: ${names}${extra} (~R$ ${missingCostBrl.toFixed(2).replace('.', ',')})`
      });
    }
    if (rRepeticao > 0) {
      reasons.push({ type: 'repeat', text: 'Preparado recentemente' });
    }

    results.push({
      recipe: rec,
      score,
      totalPortions,
      scaledIngredients: scaledIngs,
      nutrition,
      coveragePct: Math.round(cEstoque * 100),
      missingItems,
      missingCostBrl: Math.round(missingCostBrl * 100) / 100,
      rescuedItems,
      adaptationHints,
      reasons
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}
