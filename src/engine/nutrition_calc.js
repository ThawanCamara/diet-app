// Nutritional calculation per portion using TACO (100g base) + yield_factor
import { query } from '../db/database.js';

export function loadNutrientMap() {
  const rows = query(`
    SELECT f.id, f.state, f.yield_factor,
           n.kcal, n.protein_g, n.carbs_g, n.fat_g, n.fiber_g, n.sodium_mg,
           n.calcium_mg, n.iron_mg, n.potassium_mg, n.vitamin_c_mg
    FROM foods f
    LEFT JOIN food_nutrients n ON n.food_id = f.id
  `);
  const map = new Map();
  for (const r of rows) {
    map.set(r.id, r);
  }
  return map;
}

export function estimateRecipeNutritionPerPortion(ingredients, basePortions, nutrientMap) {
  const totals = {
    kcal: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
    fiber_g: 0,
    sodium_mg: 0,
    calcium_mg: 0,
    iron_mg: 0,
    vitamin_c_mg: 0
  };

  for (const ing of ingredients) {
    const n = nutrientMap.get(ing.food_id);
    if (!n) continue;
    const grams = Number(ing.qty_grams_or_ml) || 0;
    const factor = grams / 100.0;

    totals.kcal += (Number(n.kcal) || 0) * factor;
    totals.protein_g += (Number(n.protein_g) || 0) * factor;
    totals.carbs_g += (Number(n.carbs_g) || 0) * factor;
    totals.fat_g += (Number(n.fat_g) || 0) * factor;
    totals.fiber_g += (Number(n.fiber_g) || 0) * factor;
    totals.sodium_mg += (Number(n.sodium_mg) || 0) * factor;
    totals.calcium_mg += (Number(n.calcium_mg) || 0) * factor;
    totals.iron_mg += (Number(n.iron_mg) || 0) * factor;
    totals.vitamin_c_mg += (Number(n.vitamin_c_mg) || 0) * factor;
  }

  const div = Math.max(1, Number(basePortions) || 2);
  return {
    kcal: Math.round(totals.kcal / div),
    protein_g: Math.round(totals.protein_g / div),
    carbs_g: Math.round(totals.carbs_g / div),
    fat_g: Math.round(totals.fat_g / div),
    fiber_g: Math.round((totals.fiber_g / div) * 10) / 10,
    sodium_mg: Math.round(totals.sodium_mg / div),
    calcium_mg: Math.round(totals.calcium_mg / div),
    iron_mg: Math.round((totals.iron_mg / div) * 10) / 10,
    vitamin_c_mg: Math.round(totals.vitamin_c_mg / div)
  };
}
