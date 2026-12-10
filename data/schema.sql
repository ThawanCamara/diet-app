-- DespensaLocal — Schema SQLite Completo (Local-First)
PRAGMA foreign_keys = ON;

-- 1. MORADORES & PERFIS ALIMENTARES DA CASA
CREATE TABLE IF NOT EXISTS household_members (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    portion_factor  REAL NOT NULL DEFAULT 1.0,
    dietary_tags    TEXT NOT NULL DEFAULT '[]',
    nutrition_focus TEXT NOT NULL DEFAULT '[]',
    active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS member_food_rules (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
    food_id     TEXT REFERENCES foods(id) ON DELETE CASCADE,
    category    TEXT,
    rule_type   TEXT NOT NULL, -- 'allergy' | 'hard_dislike' | 'avoid' | 'favorite'
    notes       TEXT
);

-- 2. CATÁLOGO NUTRICIONAL & ALIMENTOS GENÉRICOS (TACO + Custom)
CREATE TABLE IF NOT EXISTS foods (
    id                  TEXT PRIMARY KEY,
    name                TEXT NOT NULL,
    canonical_group     TEXT NOT NULL,
    default_unit        TEXT NOT NULL,
    tracking_mode       TEXT NOT NULL DEFAULT 'exact',
    state               TEXT NOT NULL DEFAULT 'raw',
    yield_factor        REAL NOT NULL DEFAULT 1.0,
    cooked_equiv_id     TEXT REFERENCES foods(id),
    default_shelf_days  INTEGER,
    allergen_tags       TEXT NOT NULL DEFAULT '[]',
    source              TEXT NOT NULL DEFAULT 'taco'
);

CREATE TABLE IF NOT EXISTS food_aliases (
    alias   TEXT PRIMARY KEY,
    food_id TEXT NOT NULL REFERENCES foods(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS food_nutrients (
    food_id         TEXT PRIMARY KEY REFERENCES foods(id) ON DELETE CASCADE,
    kcal            REAL,
    protein_g       REAL,
    carbs_g         REAL,
    fat_g           REAL,
    fiber_g         REAL,
    sodium_mg       REAL,
    calcium_mg      REAL,
    iron_mg         REAL,
    potassium_mg    REAL,
    vitamin_c_mg    REAL,
    extra_json      TEXT
);

CREATE TABLE IF NOT EXISTS unit_conversions (
    id          TEXT PRIMARY KEY,
    food_id     TEXT REFERENCES foods(id) ON DELETE CASCADE,
    unit_name   TEXT NOT NULL,
    grams_equiv REAL NOT NULL
);

-- 3. PRODUTOS COMERCIAIS (Open Food Facts Cache + Cadastro Local)
CREATE TABLE IF NOT EXISTS products (
    id              TEXT PRIMARY KEY,
    ean             TEXT UNIQUE,
    food_id         TEXT REFERENCES foods(id),
    name            TEXT NOT NULL,
    brand           TEXT,
    package_qty     REAL,
    package_unit    TEXT,
    nutrients_json  TEXT,
    allergens_json  TEXT,
    off_cached_at   TEXT
);

-- 4. ESTOQUE DOMÉSTICO (Geladeira, Freezer, Despensa + Sobras Prontas)
CREATE TABLE IF NOT EXISTS inventory_items (
    id              TEXT PRIMARY KEY,
    food_id         TEXT NOT NULL REFERENCES foods(id),
    product_id      TEXT REFERENCES products(id),
    location        TEXT NOT NULL, -- 'fridge' | 'freezer' | 'pantry'
    tracking_mode   TEXT NOT NULL, -- 'exact' | 'level'
    qty_grams_or_ml REAL,
    display_qty     REAL,
    display_unit    TEXT,
    level_status    TEXT,          -- 'full' | 'half' | 'low' | 'empty'
    purchased_at    TEXT,
    expires_at      TEXT,
    unit_cost_brl   REAL,
    updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    meal_types          TEXT NOT NULL,
    base_portions       REAL NOT NULL DEFAULT 2.0,
    prep_time_min       INTEGER NOT NULL DEFAULT 25,
    effort_level        INTEGER NOT NULL DEFAULT 2,
    instructions_md     TEXT NOT NULL,
    split_adaptation_md TEXT,
    is_batch_friendly   INTEGER NOT NULL DEFAULT 1,
    tags                TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
    id                    TEXT PRIMARY KEY,
    recipe_id             TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    food_id               TEXT NOT NULL REFERENCES foods(id),
    qty_grams_or_ml       REAL NOT NULL,
    display_qty           REAL NOT NULL,
    display_unit          TEXT NOT NULL,
    role                  TEXT NOT NULL DEFAULT 'essential', -- 'essential' | 'flexible' | 'optional_topping' | 'seasoning'
    substitute_group_json TEXT
);

CREATE TABLE IF NOT EXISTS prepared_batches (
    id                  TEXT PRIMARY KEY,
    recipe_id           TEXT REFERENCES recipes(id) ON DELETE SET NULL,
    title               TEXT NOT NULL,
    location            TEXT NOT NULL, -- 'fridge' | 'freezer'
    portions_remaining  REAL NOT NULL,
    prepared_at         TEXT NOT NULL,
    expires_at          TEXT NOT NULL,
    notes               TEXT
);

CREATE TABLE IF NOT EXISTS inventory_movements (
    id          TEXT PRIMARY KEY,
    item_id     TEXT,
    food_id     TEXT NOT NULL,
    delta_qty   REAL,
    reason      TEXT NOT NULL, -- 'purchase' | 'cooked' | 'expired_waste' | 'manual_adjust'
    created_at  TEXT NOT NULL
);

-- 6. INTELIGÊNCIA REGIONAL (Porto Alegre: Lojas, Preços & Sazonalidade RS)
CREATE TABLE IF NOT EXISTS stores (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    store_type  TEXT NOT NULL -- 'supermarket' | 'atacarejo' | 'feira' | 'acougue_padaria'
);

CREATE TABLE IF NOT EXISTS price_history (
    id                  TEXT PRIMARY KEY,
    food_id             TEXT NOT NULL REFERENCES foods(id),
    product_id          TEXT REFERENCES products(id),
    store_id            TEXT REFERENCES stores(id),
    price_brl           REAL NOT NULL,
    normalized_price_kg REAL NOT NULL,
    source              TEXT NOT NULL, -- 'manual_purchase' | 'nfce_rs' | 'ceasa_rs' | 'open_prices'
    recorded_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS seasonality_rs (
    food_id     TEXT NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
    month       INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    supply_tier TEXT NOT NULL, -- 'high' | 'medium' | 'low'
    PRIMARY KEY (food_id, month)
);

-- 7. PLANEJAMENTO SEMANAL, HISTÓRICO & SINCRONIZAÇÃO P2P
CREATE TABLE IF NOT EXISTS planned_meals (
    id                  TEXT PRIMARY KEY,
    plan_date           TEXT NOT NULL,
    slot                TEXT NOT NULL, -- 'breakfast' | 'lunch' | 'snack' | 'dinner'
    recipe_id           TEXT REFERENCES recipes(id) ON DELETE SET NULL,
    prepared_batch_id   TEXT REFERENCES prepared_batches(id) ON DELETE SET NULL,
    diner_member_ids    TEXT NOT NULL DEFAULT '[]',
    guest_portions      REAL NOT NULL DEFAULT 0,
    status              TEXT NOT NULL DEFAULT 'planned' -- 'planned' | 'cooked' | 'skipped'
);

CREATE TABLE IF NOT EXISTS shopping_check_state (
    food_id     TEXT PRIMARY KEY REFERENCES foods(id) ON DELETE CASCADE,
    checked     INTEGER NOT NULL DEFAULT 0,
    paid_brl    REAL,
    store_id    TEXT REFERENCES stores(id),
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_oplog (
    op_id        TEXT PRIMARY KEY,
    device_id    TEXT NOT NULL,
    op_type      TEXT NOT NULL, -- 'add_purchase' | 'cache_product' | 'consume_item' | 'set_level' | 'record_price'
    payload_json TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    applied      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Índices para consultas rápidas
CREATE INDEX IF NOT EXISTS idx_inventory_food ON inventory_items(food_id);
CREATE INDEX IF NOT EXISTS idx_inventory_expires ON inventory_items(expires_at);
CREATE INDEX IF NOT EXISTS idx_price_food_date ON price_history(food_id, recorded_at);
CREATE INDEX IF NOT EXISTS idx_planned_date ON planned_meals(plan_date);
CREATE INDEX IF NOT EXISTS idx_recipe_ing_recipe ON recipe_ingredients(recipe_id);
CREATE INDEX IF NOT EXISTS idx_foods_name ON foods(name);
