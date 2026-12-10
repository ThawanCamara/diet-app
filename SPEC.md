# Especificação Técnica & Produto — Assistente Doméstico de Alimentação (`DespensaLocal`)

## 1. Visão Geral & Filosofia

O **Assistente Doméstico de Alimentação** (codinome `DespensaLocal`) é um **Web App Local-First (PWA 100% Estático)**, gratuito, sem servidor backend e sem dependência de IA paga, projetado para gerenciar a alimentação real de uma família em **Porto Alegre / RS**.

Diferente de contadores de calorias restritivos ou catálogos genéricos de receitas estrangeiras, o sistema atua como um **motor de decisão doméstica** que responde diariamente à pergunta central:

> *"Considerando o que temos na geladeira e despensa agora, o que está perto de vencer, quem vai comer nesta refeição, o orçamento da casa, a oferta sazonal em Porto Alegre e o que já comemos nos últimos dias — quais são as melhores refeições que podemos preparar?"*

### Princípios Arquiteturais Inegociáveis
1. **Zero Servidor Backend:** Hospedagem puramente estática (HTML5 + CSS + JS ES Modules via **GitHub Pages** ou pasta local), acessível tanto no PC quanto no celular pela mesma URL, sem enviar um único byte dos dados da família para a nuvem.
2. **Zero Dependência de Cache Volátil como Fonte Primária:** Os dados oficiais da casa residem em **um arquivo real no disco rígido do PC** (`.sqlite` + snapshots `.json`) lido e gravado diretamente via **File System Access API**. Limpar o cache do navegador nunca apaga o arquivo da casa.
3. **Sincronização PC ↔ Celular P2P via WebRTC + QR Code:** O PC é o **Cofre Oficial (Single Source of Truth)** no HD; o celular atua como **Satélite de Campo** (no supermercado, feira ou bancada da cozinha). Os dois sincronizam diretamente em rede local/P2P via **WebRTC DataChannel** pareado por **QR Code** (com fallback de Import/Export de arquivo).
4. **Cache-Over-Request:** Nenhuma requisição externa é repetida desnecessariamente. A base nutricional brasileira (**TACO**) é embarcada offline no app; produtos escaneados no **Open Food Facts** ficam cacheados permanentemente no banco SQLite da casa.

---

## 2. Arquitetura do Sistema (Serverless Local-First + WebRTC P2P)

```text
+-----------------------------------------------------------------------------------+
|                        HOSPEDAGEM ESTÁTICA (GitHub Pages)                         |
|   Entrega apenas o código estático (HTML/CSS/JS + sql.js WASM + taco_seed.json)   |
|                     ZERO banco na nuvem · ZERO telemetria                         |
+-----------------------------------------+-----------------------------------------+
                                          |
                 +------------------------+------------------------+
                 v                                                 v
+----------------------------------------+       +----------------------------------+
|     DESKTOP (PC — Cofre Oficial)       |       |   MOBILE (Celular — Satélite)    |
|                                        |       |                                  |
| - SQLite WASM em RAM                   |       | - SQLite WASM / Estado de Sessão |
| - File System Access API: gravação     | <===> | - Scanner EAN (Câmera / Barcode) |
|   direta em D:\...\casa_dados.sqlite   |  P2P  | - Modo Mercado (Checklist + R$)  |
| - Planejamento Semanal & Motor Score   |WebRTC | - Consulta rápida na cozinha     |
| - Importadores (CEASA-RS / NFC-e RS)   | + QR  | - Export/Import JSON (Fallback)  |
+-------------------+--------------------+       +-----------------+----------------+
                    |                                              |
                    +----------------------+-----------------------+
                                           v
                    +----------------------------------------------+
                    |     FONTES EXTERNAS GRATUITAS (Read-Only)    |
                    | - TACO / MapaNutri: Seed JSON 100% Offline   |
                    | - Open Food Facts v2/v3: Busca EAN -> Cache  |
                    | - Open Prices: Preços colaborativos -> Cache |
                    | - CEASA/RS & NFC-e RS: Importação Local      |
                    +----------------------------------------------+
```

### 2.1 Como Funciona a Persistência no Disco (`File System Access API`)
1. Ao abrir o app no Desktop (Chrome/Edge), o usuário seleciona **"Abrir Arquivo da Casa (`casa.sqlite`)"** ou **"Criar Novo Banco Local"**.
2. O navegador concede um `FileSystemFileHandle` apontando diretamente para o arquivo escolhido na máquina do usuário (ex: `D:\Meus_Arquivos\Casa\despensa.sqlite`).
3. O motor **SQLite WebAssembly (`sql.js`)** carrega os bytes do arquivo em memória para consultas SQL instantâneas (`< 1 ms`).
4. A cada mutação (`INSERT` / `UPDATE` / `DELETE`), um *debouncer* (`800 ms`) serializa o banco binário (`db.export()`) e grava atomicamente no disco via `fileHandle.createWritable()`, exibindo no cabeçalho: `Salvo no disco • 17:30:12`.
5. **Snapshot Legível (`.json`):** Botão opcional (e backup periódico configurável) que exporta todas as tabelas de usuário em JSON indentado, legível por humanos e amigável a controle de versão / backup externo.

### 2.2 Como Funciona o Pareamento P2P PC ↔ Celular (`WebRTC` + `QR Code`)
Como não temos servidor backend próprio para guardar estado entre dispositivos, usamos um fluxo **P2P criptografado ponta-a-ponta (DTLS/SCTP nativo do WebRTC)**:

1. **Início da Sessão ("Conectar Celular"):**
   - O PC gera uma oferta WebRTC (`RTCPeerConnection` + `RTCDataChannel("sync")`) ou um *Room Token* efêmero de pareamento (via sinalização leve WebRTC / `PeerJS` público gratuito apenas para o *handshake* ICE/STUN, onde nenhum dado da casa transita pelo sinalizador).
   - O PC exibe um **QR Code de Pareamento** contendo `{ peerId, oneTimeKey }`.
2. **Conexão Direta na Rede Local (LAN):**
   - O celular abre a mesma URL do PWA no GitHub Pages, toca em **"Sincronizar via QR"** e lê a tela do PC.
   - O WebRTC prioriza candidatos `host` (mesma rede Wi-Fi local), fechando um túnel direto entre a placa de rede do PC e o celular em `< 1s`, validado pelo `oneTimeKey`.
3. **Dois Modos de Sincronização pelo Túnel P2P:**
   - **Clone Completo (PC → Celular):** Envia o binário `.sqlite` completo (tipicamente `300 KB – 2 MB`) para o celular levar ao mercado ou consultar na cozinha.
   - **Merge de Operações / Log de Compras (Celular → PC):** No mercado, cada item marcado como comprado, novo código de barras (EAN) escaneado ou preço registrado gera entradas em um `sync_oplog` (com UUID e timestamp). Ao chegar em casa e reconectar via QR Code, o celular envia o pacote de operações para o PC, que aplica a transação no SQLite oficial e grava imediatamente no HD!
4. **Modo Offline / Sem Wi-Fi (Fallback):**
   - Caso o PC não tenha Wi-Fi ou a rede bloqueie WebRTC, o app sempre oferece:
     - **QR Code Compactado (Gzip + Base64)** para deltas pequenos (ex: enviar Lista de Compras de 40 itens ou devolver carrinho comprado sem precisar de rede alguma).
     - **Exportar / Importar Arquivo `.sqlite` ou `.json`**.

---

## 3. Estratégia de Dados, APIs Gratuitas & Política de Cache

| Domínio | Fonte Escolhida | Estratégia Cache-Over-Request | Licença / Observações |
| :--- | :--- | :--- | :--- |
| **Composição Nutricional Base** | **TACO 4ª Ed. (via compilação MapaNutri)** | **100% Offline (Static Seed):** Os 597 alimentos, 29 nutrientes e medidas caseiras vêm pré-empacotados em `data/taco_seed.json` (~350 KB). **Zero requests HTTP.** | CC BY 4.0 (exibir atribuição NEPA/UNICAMP & MapaNutri no rodapé/Sobre). |
| **Referência Nutricional Complementar** | **TBCA (USP/FoRC)** | **Consulta manual sob demanda:** Sem scraping/importação em massa devido aos termos de uso. O usuário pode cadastrar manualmente um alimento regional consultado. | Restrição de reprodução em massa respeitada. |
| **Produtos Industrializados & EAN** | **Open Food Facts (API v3 leitura / v2 busca)** | **Cache Perene Local:** CORS nativo liberado. Ao bipar um EAN (`789...`), consulta `world.openfoodfacts.org` **apenas se o EAN não existir na tabela `products` local**. Salvo uma vez, nunca mais requisita automaticamente. | Open Database License (ODbL). Enviar `User-Agent` descritivo. |
| **Preços Colaborativos** | **Open Prices API (OFF)** | **Cache com TTL longo (14–30 dias):** Consulta opcional ao abrir detalhe de um produto com EAN; prioriza sempre o `price_history` real pago pela própria família. | ODbL / CORS liberado. |
| **Sazonalidade & Atacado POA** | **Matriz Sazonal RS + Importador CEASA/RS** | **Seed Offline + Upload Local:** O app já traz `data/sazonalidade_rs.json` (meses de safra forte/média/fraca no RS para hortifrúti). Permite importar localmente planilhas `.csv`/`.xlsx` baixadas da CEASA/RS sem backend. | Dados públicos estaduais; contorna falta de CORS do portal CEASA. |
| **Preços Reais de Varejo POA** | **Histórico Próprio + Importador NFC-e RS (Fase 3)** | **100% Local:** Registro rápido durante compras + parser JS local para colar dados/HTML/XML da Nota Fiscal Gaúcha (Zaffari, Bourbon, Asun, Stok, etc.), extraindo loja, itens, EAN e preços de uma vez. | Zero chamadas externas; máxima precisão para o bairro da família. |

---

## 4. Modelagem Conceitual & Banco de Dados (SQLite)

### 4.1 Três Decisões de Domínio Cruciais
1. **Separação Estrita `Alimento Genérico` ≠ `Produto Comercial` ≠ `Lote em Estoque`:**
   - *Receitas* pedem **Alimentos Genéricos** (`foods`, ex: *"Arroz branco"* — 200 g, ou *"Molho de tomate"* — 340 g).
   - *Compras e Códigos de Barras* referem-se a **Produtos Comerciais** (`products`, ex: *"Arroz Parboilizado Camil 1kg"*, vinculado a `food_id = Arroz`).
   - *Despensa/Geladeira* armazena **Itens de Estoque** (`inventory_items`, que apontam obrigatoriamente para `food_id` e opcionalmente para `product_id`, com validade e local).
2. **Controle Híbrido de Estoque (Baixo Atrito no Dia a Dia):**
   - **Modo `exact` (Quantitativo):** Para proteínas, laticínios, ovos, hortifrúti e enlatados (`500 g`, `12 un`, `2 latas`). Abatido matematicamente ao cozinhar.
   - **Modo `level` (Nível Visual):** Para itens de base contínua e temperos (sal, azeite, óleo, alho, pimenta, café, ervas): estados `full` (Cheio), `half` (Meio), `low` (Acabando -> entra como sugestão na lista de compras), `empty` (Acabou). Elimina a tortura de pesar 3g de sal ou 10ml de óleo.
3. **Sobras e "Meal Prep" como Cidadãos de Primeira Classe (`prepared_batches`):**
   - Cozinhou uma receita de *Feijão Preto* (8 porções) para 2 pessoas? O sistema abate os ingredientes crus, registra 2 porções consumidas e oferece **guardar 6 porções prontas** na Geladeira (validade padrão: +3 dias) ou Freezer (+60 dias). Nas próximas refeições, o motor prioriza aproveitar ou combinar essas porções já prontas!

### 4.2 Diagrama Entidade-Relacionamento (Simplificado)

```mermaid
erDiagram
    FOODS ||--o{ FOOD_NUTRIENTS : "possui (100g)"
    FOODS ||--o{ FOOD_ALIASES : "sinonimos"
    FOODS ||--o{ UNIT_CONVERSIONS : "medidas caseiras"
    FOODS ||--o{ SEASONALITY_RS : "safra mensal RS"
    FOODS ||--o{ PRODUCTS : "generaliza"
    
    PRODUCTS ||--o{ PRICE_HISTORY : "precos pagos"
    FOODS ||--o{ PRICE_HISTORY : "precos feira/granel"
    STORES ||--o{ PRICE_HISTORY : "registrado em"

    FOODS ||--o{ INVENTORY_ITEMS : "estocado como"
    PRODUCTS |o--o{ INVENTORY_ITEMS : "marca opcional"
    INVENTORY_ITEMS ||--o{ INVENTORY_MOVEMENTS : "historico"

    RECIPES ||--o{ RECIPE_INGREDIENTS : "pede"
    FOODS ||--o{ RECIPE_INGREDIENTS : "ingrediente base"
    RECIPES ||--o{ PREPARED_BATCHES : "gera sobras/marmitas"

    HOUSEHOLD_MEMBERS ||--o{ MEMBER_PREFERENCES : "restricoes/gostos"
    FOODS |o--o{ MEMBER_PREFERENCES : "alvo"

    MEAL_PLANS ||--o{ PLANNED_MEALS : "agenda"
    RECIPES |o--o{ PLANNED_MEALS : "prato"
    PREPARED_BATCHES |o--o{ PLANNED_MEALS : "consome sobra"
    PLANNED_MEALS ||--o{ PLANNED_MEAL_DINERS : "quem vai comer"
    HOUSEHOLD_MEMBERS ||--o{ PLANNED_MEAL_DINERS : "participa"
```

### 4.3 Schema SQL Inicial (SQLite)

```sql
-- 1. MORADORES & PERFIS ALIMENTARES DA CASA
CREATE TABLE household_members (
    id              TEXT PRIMARY KEY,          -- UUID
    name            TEXT NOT NULL,
    portion_factor  REAL NOT NULL DEFAULT 1.0, -- Ex: 1.0 adulto, 1.3 apetite maior, 0.6 criança
    dietary_tags    TEXT NOT NULL DEFAULT '[]',-- JSON: ["sem_lactose", "vegetariano"]
    nutrition_focus TEXT NOT NULL DEFAULT '[]',-- JSON: ["mais_proteina", "menos_sodio"]
    active          INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE member_food_rules (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES household_members(id) ON DELETE CASCADE,
    food_id     TEXT REFERENCES foods(id),
    category    TEXT,                          -- Caso a regra valha para um grupo inteiro (ex: "miudos")
    rule_type   TEXT NOT NULL,                 -- 'allergy' | 'hard_dislike' | 'avoid' | 'favorite'
    notes       TEXT
);

-- 2. CATÁLOGO NUTRICIONAL & ALIMENTOS GENÉRICOS (TACO + Custom)
CREATE TABLE foods (
    id                  TEXT PRIMARY KEY,      -- Ex: 'taco_001' ou UUID para customizados
    name                TEXT NOT NULL,         -- Ex: 'Arroz, tipo 1, cru'
    canonical_group     TEXT NOT NULL,         -- 'cereais' | 'leguminosas' | 'proteinas' | 'hortalicas' | 'frutas' | 'laticinios' | 'temperos' | 'outros'
    default_unit        TEXT NOT NULL,         -- 'g' | 'ml' | 'un'
    tracking_mode       TEXT NOT NULL DEFAULT 'exact', -- 'exact' | 'level'
    state               TEXT NOT NULL DEFAULT 'raw',   -- 'raw' | 'cooked' | 'ready'
    yield_factor        REAL NOT NULL DEFAULT 1.0,     -- Ex: Arroz cru -> cozido = 2.5
    cooked_equiv_id     TEXT REFERENCES foods(id),     -- Link opcional cru -> cozido na TACO
    default_shelf_days  INTEGER,               -- Validade estimada pós-compra (ex: tomate = 7, frango geladeira = 3)
    allergen_tags       TEXT NOT NULL DEFAULT '[]',    -- JSON: ["lactose", "gluten", "amendoim", "ovo"]
    source              TEXT NOT NULL DEFAULT 'taco'   -- 'taco' | 'tbca_manual' | 'user'
);

CREATE TABLE food_aliases (
    alias   TEXT PRIMARY KEY,                  -- Ex: 'bergamota' -> aponta para Mexerica/Tangerina na TACO; 'aipim' -> Mandioca
    food_id TEXT NOT NULL REFERENCES foods(id) ON DELETE CASCADE
);

CREATE TABLE food_nutrients (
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
    extra_json      TEXT                       -- Demais micronutrientes dos 29 da TACO em JSON compacto
);

CREATE TABLE unit_conversions (
    id          TEXT PRIMARY KEY,
    food_id     TEXT REFERENCES foods(id) ON DELETE CASCADE, -- NULL se conversao universal (ex: 1 colher sopa agua = 15ml)
    unit_name   TEXT NOT NULL,                 -- 'xicara', 'colher_sopa', 'dente', 'unidade_media', 'lata'
    grams_equiv REAL NOT NULL                  -- Equivalente em gramas ou ml
);

-- 3. PRODUTOS COMERCIAIS (Open Food Facts Cache + Cadastro Local)
CREATE TABLE products (
    id              TEXT PRIMARY KEY,
    ean             TEXT UNIQUE,               -- Código de barras (EAN-13 / EAN-8)
    food_id         TEXT REFERENCES foods(id), -- Vínculo com o alimento genérico
    name            TEXT NOT NULL,             -- Ex: 'Leite UHT Integral Elegê 1L'
    brand           TEXT,
    package_qty     REAL,                      -- Ex: 1000
    package_unit    TEXT,                      -- Ex: 'ml'
    nutrients_json  TEXT,                      -- Dados do rótulo via OFF (fallback quando difere da TACO)
    allergens_json  TEXT,
    off_cached_at   TEXT                       -- Timestamp ISO da última consulta ao Open Food Facts
);

-- 4. ESTOQUE DOMÉSTICO (Geladeira, Freezer, Despensa + Sobras Prontas)
CREATE TABLE inventory_items (
    id              TEXT PRIMARY KEY,
    food_id         TEXT NOT NULL REFERENCES foods(id),
    product_id      TEXT REFERENCES products(id),
    location        TEXT NOT NULL,             -- 'fridge' | 'freezer' | 'pantry'
    tracking_mode   TEXT NOT NULL,             -- 'exact' | 'level'
    qty_grams_or_ml REAL,                      -- Usado quando tracking_mode = 'exact'
    display_qty     REAL,                      -- Quantidade na unidade amigável (ex: 6 ovos)
    display_unit    TEXT,                      -- 'un', 'g', 'kg', 'ml', 'L'
    level_status    TEXT,                      -- 'full' | 'half' | 'low' | 'empty' (quando tracking_mode = 'level')
    purchased_at    TEXT,
    expires_at      TEXT,                      -- Data ISO YYYY-MM-DD
    unit_cost_brl   REAL,                      -- Custo proporcional para cálculo de desperdício/receita
    updated_at      TEXT NOT NULL
);

CREATE TABLE prepared_batches (
    id                  TEXT PRIMARY KEY,
    recipe_id           TEXT NOT NULL REFERENCES recipes(id),
    title               TEXT NOT NULL,         -- Ex: 'Feijão preto temperado (Panela)'
    location            TEXT NOT NULL,         -- 'fridge' | 'freezer'
    portions_remaining  REAL NOT NULL,
    prepared_at         TEXT NOT NULL,
    expires_at          TEXT NOT NULL,
    notes               TEXT
);

CREATE TABLE inventory_movements (
    id          TEXT PRIMARY KEY,
    item_id     TEXT,
    food_id     TEXT NOT NULL,
    delta_qty   REAL,
    reason      TEXT NOT NULL,                 -- 'purchase' | 'cooked' | 'expired_waste' | 'manual_adjust'
    created_at  TEXT NOT NULL
);

-- 5. RECEITAS & SUBSTITUIÇÕES
CREATE TABLE recipes (
    id                  TEXT PRIMARY KEY,
    title               TEXT NOT NULL,
    meal_types          TEXT NOT NULL,         -- JSON: ["lunch", "dinner"] ou ["breakfast", "snack"]
    base_portions       REAL NOT NULL DEFAULT 2.0,
    prep_time_min       INTEGER NOT NULL DEFAULT 25,
    effort_level        INTEGER NOT NULL DEFAULT 2, -- 1 (Muito rápido/1 panela) a 3 (Elaborado)
    instructions_md     TEXT NOT NULL,
    split_adaptation_md TEXT,                  -- Dica p/ perfis diferentes (ex: "Separar porção sem queijo antes de gratinar")
    is_batch_friendly   INTEGER NOT NULL DEFAULT 1, -- Bom para congelar/guardar sobras?
    tags                TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE recipe_ingredients (
    id                  TEXT PRIMARY KEY,
    recipe_id           TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    food_id             TEXT NOT NULL REFERENCES foods(id),
    qty_grams_or_ml     REAL NOT NULL,         -- Normalizado p/ cálculo nutricional e baixa de estoque
    display_qty         REAL NOT NULL,         -- Ex: 1
    display_unit        TEXT NOT NULL,         -- Ex: 'xicara'
    role                TEXT NOT NULL DEFAULT 'essential', -- 'essential' | 'flexible' | 'optional_topping' | 'seasoning'
    substitute_group_json TEXT                 -- JSON de food_ids aceitos como substituição direta (ex: ["feijao_carioca", "lentilha"])
);

-- 6. INTELIGÊNCIA REGIONAL (Porto Alegre: Lojas, Preços & Sazonalidade RS)
CREATE TABLE stores (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,                 -- Ex: 'Zaffari Higienópolis', 'Feira Modelo Bom Fim', 'Stok Center'
    store_type  TEXT NOT NULL                  -- 'supermarket' | 'atacarejo' | 'feira' | 'acougue_padaria'
);

CREATE TABLE price_history (
    id                  TEXT PRIMARY KEY,
    food_id             TEXT NOT NULL REFERENCES foods(id),
    product_id          TEXT REFERENCES products(id),
    store_id            TEXT REFERENCES stores(id),
    price_brl           REAL NOT NULL,         -- Preço da embalagem ou kg
    normalized_price_kg REAL NOT NULL,         -- Preço normalizado por kg ou L (permite comparar marcas/mercados!)
    source              TEXT NOT NULL,         -- 'manual_purchase' | 'nfce_rs' | 'ceasa_rs' | 'open_prices'
    recorded_at         TEXT NOT NULL
);

CREATE TABLE seasonality_rs (
    food_id     TEXT NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
    month       INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    supply_tier TEXT NOT NULL,                 -- 'high' (Safra/Barato) | 'medium' | 'low' (Entressafra/Caro)
    PRIMARY KEY (food_id, month)
);

-- 7. PLANEJAMENTO SEMANAL, HISTÓRICO & SINCRONIZAÇÃO P2P
CREATE TABLE planned_meals (
    id                  TEXT PRIMARY KEY,
    plan_date           TEXT NOT NULL,         -- YYYY-MM-DD
    slot                TEXT NOT NULL,         -- 'breakfast' | 'lunch' | 'snack' | 'dinner'
    recipe_id           TEXT REFERENCES recipes(id),
    prepared_batch_id   TEXT REFERENCES prepared_batches(id), -- Se for consumir sobra pronta!
    diner_member_ids    TEXT NOT NULL,         -- JSON array de household_members IDs presentes nesta refeição
    guest_portions      REAL NOT NULL DEFAULT 0,
    status              TEXT NOT NULL DEFAULT 'planned' -- 'planned' | 'cooked' | 'skipped'
);

CREATE TABLE sync_oplog (
    op_id       TEXT PRIMARY KEY,              -- UUID gerado no celular ou PC
    device_id   TEXT NOT NULL,
    op_type     TEXT NOT NULL,                 -- 'add_purchase' | 'cache_product' | 'consume_item'
    payload_json TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    applied     INTEGER NOT NULL DEFAULT 0
);
```

---

## 5. O Motor de Recomendação ("O Que Cozinhar Agora?")

O motor roda 100% em JavaScript local em menos de `15 ms` para centenas de receitas, levando em conta **quem está marcado para comer naquela refeição** (`ActiveDiners`).

### Etapa 1 — Filtro Rígido Familiar (Hard Constraints)
Para os moradores selecionados na refeição (ex: `[✓ Pessoa A, ✓ Pessoa B]`):
- Calcula o **Fator Total de Porções**: $P_{\text{total}} = \sum \text{portion\_factor}_i + \text{convidados}$.
- **Elimina** receitas que contenham ingrediente `essential` com regra `allergy` ou `hard_dislike` de qualquer participante ativo.
- **Sinaliza adaptação** caso a restrição esteja apenas em um ingrediente `optional_topping` ou `flexible` com substituto válido em estoque (ex: *"Substituir leite comum por bebida vegetal / retirar queijo de 1 porção"*).

### Etapa 2 — Pontuação Multicritério (0 a 100 pontos)
Para cada receita candidata $R$ escalada para $P_{\text{total}}$ porções:

$$\text{Score}(R) = 30 \cdot U_{\text{validade}} + 25 \cdot C_{\text{estoque}} - 15 \cdot P_{\text{custo\_faltante}} + 10 \cdot N_{\text{nutri}} + 10 \cdot S_{\text{poa}} + 10 \cdot G_{\text{gosto}} - 20 \cdot R_{\text{repetição}}$$

1. **$U_{\text{validade}}$ (Anti-Desperdício — Peso Máximo):**
   - Verifica se a receita consome itens do estoque (ou `prepared_batches`) que vencem em $\le 2$ dias (`1.0`), $\le 5$ dias (`0.6`) ou itens frescos abertos. Uma receita que salva um peito de frango ou maço de couve vencendo amanhã sobe imediatamente para o topo.
2. **$C_{\text{estoque}}$ (Aproveitamento da Geladeira/Despensa):**
   - Proporção dos ingredientes essenciais e flexíveis já disponíveis em casa (incluindo substituições diretas configuradas na receita, ex: receita pede *feijão carioca*, mas há *feijão preto*).
3. **$P_{\text{custo\_faltante}}$ (Penalidade de Orçamento):**
   - Soma o custo estimado apenas do que precisa ser comprado, usando a mediana recente do `price_history` local da família em POA. Se o custo adicional for `R$ 0,00`, penalidade é zero!
4. **$N_{\text{nutri}}$ (Equilíbrio Nutricional Não-Restritivo):**
   - Avalia densidade nutricional positiva da refeição (presença equilibrada de fonte proteica + fibras/hortaliças + carboidrato de qualidade e sódio moderado), bonificando focos opcionais dos moradores ativos.
5. **$S_{\text{poa}}$ (Sazonalidade Regional RS):**
   - Caso faltem hortaliças/frutas para comprar, bonifica receitas cujos ingredientes faltantes estejam em `supply_tier = 'high'` no mês corrente no Rio Grande do Sul (ex: bergamota, brócolis e couve no outono/inverno gaúcho; tomate, pêssego e abobrinha no verão).
6. **$G_{\text{gosto}}$ (Afinidade Familiar) & $R_{\text{repetição}}$ (Variedade):**
   - Bonifica ingredientes `favorite`, desconta `avoid`, e aplica penalidade forte se a mesma receita (ou mesma proteína/preparo idêntico) já foi consumida nos últimos 3–4 dias (exceto quando é consumo explícito de `prepared_batches` / sobra planejada!).

### Etapa 3 — Explicabilidade Visual (Zero "Caixa Preta")
Em vez de mostrar apenas uma nota abstrata, cada card de sugestão exibe os **motivos reais** da recomendação:
- `[Salva: Tomate e Cenoura (vencem em 2 dias)]`
- `[100% em casa • Custo extra R$ 0,00]` *(ou `[Falta: Requeijão (~R$ 7,90 no Zaffari)]`)*
- `[Rende 4 porções: Jantar hoje + Almoço amanhã]`
- `[Estimativa/porção: ~520 kcal • 34g prot • 9g fibras]`

---

## 6. Vocabulário Regional & Catálogo Inicial (Realidade de Porto Alegre)

Para evitar a síndrome de "app americano traduzido", o seed inicial do projeto já nasce adaptado ao vocabulário e aos mercados de Porto Alegre:

- **Dicionário de Sinônimos Regionais (`food_aliases`):**
  - `Bergamota` ↔ Mexerica / Tangerina (TACO)
  - `Aipim` ↔ Mandioca / Macaxeira (TACO)
  - `Moranga` / `Cabotiá` ↔ Abóbora cabotian (TACO)
  - `Cacetinho` ↔ Pão francês / Pão de trigo francês (TACO)
  - `Guisado` ↔ Carne bovina moída (acém/patinho) (TACO)
  - `Massa` ↔ Macarrão de trigo
  - `Polenta` ↔ Fubá de milho / Farinha de milho
  - `Chimarrão / Erva-mate` (opcional em despensa para controle de estoque/compra, neutro em calorias)
- **Coleção Inicial de Receitas Base (30–50 preparações reais e modulares):**
  - *Pratos do dia a dia:* Arroz + feijão preto + bife/frango grelhado + salada; Guisado refogado com batata/cenoura; Polenta cremosa com molho de guisado ou frango ensopado; Arroz carreteiro de aproveitamento; Lentilha com legumes; Omelete de forno / frittata limpa-geladeira; Sopa/caldo de legumes com frango desfiado (inverno POA); Panqueca caseira; Macarrão alho e óleo com brócolis; Sobrecoxa assada com batata-doce e cebola.
  - *Café / Lanche:* Pão/cacetinho com ovos mexidos e queijo; Mingau/vitamina de aveia com banana; Iogurte natural com fruta da estação (bergamota, mamão, maçã, banana) e amendoim/aveia; Crepioca.

---

## 7. Interface & Fluxo das 6 Telas Principais (Responsive Desktop + Mobile)

1. **Barra Superior Global (Status & Cofre):**
   - Indicador do arquivo local aberto (`despensa_casa.sqlite • Salvo há 3s` | Botão `Abrir/Trocar Arquivo` | `Snapshot JSON`).
   - Botão **`Sincronizar Celular (QR P2P)`** mostrando status da conexão WebRTC quando pareado.
2. **Aba 1 — "Hoje / O Que Cozinhar?" (Home de Decisão):**
   - Seletor rápido de **Quem vai comer** (`[✓ Morador 1] [✓ Morador 2] [+ Visita]`), **Tipo de Refeição** (Almoço/Jantar/Lanche) e **Tempo disponível** (`Até 20 min` | `Qualquer`).
   - Seção de destaque **"Já Pronto na Geladeira"** (`prepared_batches` — sobras e marmitas esperando consumo).
   - Ranking de receitas sugeridas com 1 clique em **"Cozinhar Agora"** (abre modal rápido confirmando baixa automática dos itens e perguntando: *"Sobrou? Guardar X porções na geladeira/freezer"*).
3. **Aba 2 — Geladeira, Freezer & Despensa:**
   - Visão em cartões/tabela agrupada por local, com semáforo de validade (Vermelho $\le 2$ dias, Amarelo $\le 5$ dias, Verde OK).
   - Toggle rápido de nível (`Cheio | Meio | Acabando | Zero`) para itens básicos/temperos.
   - Botão **"Entrada Rápida de Compra"** + **Leitor de Código de Barras pela Câmera** (consulta cache local -> fallback Open Food Facts).
4. **Aba 3 — Planejamento Semanal:**
   - Grade de 7 dias × 4 refeições. Permite arrastar receitas, planejar **"Cozinhar em Dobro"** no domingo/segunda e alocar as sobras automaticamente na terça/quarta!
5. **Aba 4 — Lista de Compras & Orçamento (Modo Mercado no Mobile):**
   - Consolida automaticamente: `(Ingredientes faltantes do plano semanal)` + `(Itens de base marcados como "Acabando")`.
   - Agrupa por corredor/categoria ou por tipo de estabelecimento (*Feira/Hortifrúti* vs *Supermercado/Atacarejo*).
   - Mostra preço estimado (baseado no histórico da casa) e sugere trocas sazonais (*"Brócolis está na safra RS este mês, ~35% mais em conta que couve-flor"*).
   - No celular, vira um checklist de botões grandes para usar com uma mão no mercado, já permitindo digitar o valor pago para alimentar o `price_history`.
6. **Aba 5 — Família, Catálogo & Dados Regionais:**
   - Gestão dos perfis dos moradores (porções, alergias, gostos).
   - Consulta nutricional TACO + editor simples de receitas da família.
   - Importadores locais (planilha CEASA/RS, NFC-e RS e backup JSON).

---

## 8. Stack Técnica Detalhada (Leve, Sem Build Complexo)

- **Frontend:** HTML5 Semântico + CSS Moderno (CSS Grid/Flexbox, Custom Properties para Tema Claro/Escuro, Design Responsivo Desktop-First + Mobile Bottom-Nav) + **JavaScript Vanilla (ES2023 Modules)**.
  - *Por que sem React/Next/Node build pesado?* Zero `node_modules` quebrando daqui a 2 anos; basta fazer `git push` da pasta para o **GitHub Pages** (ou abrir localmente) e tudo funciona instantaneamente.
- **Motor de Banco de Dados:** `sql.js` (SQLite 3 oficial compilado em WebAssembly, ~600 KB gzipado).
- **Persistência Nativa:** `File System Access API` (`showOpenFilePicker`, `showSaveFilePicker`, `FileSystemWritableFileStream`) no Desktop + `IndexedDB` temporário apenas no Satélite Mobile enquanto está na rua antes do merge P2P com o PC.
- **Sincronização P2P & QR Code:**
  - `WebRTC` (`RTCPeerConnection` + `RTCDataChannel`, com helper leve `PeerJS` ESM para sinalização do handshake inicial).
  - Geração de QR Code local (`qrcode-generator` / SVG puro offline, `< 15 KB`) + Leitura de QR Code e Código de Barras EAN via API nativa `BarcodeDetector` (presente no Chrome Android) com fallback leve `html5-qrcode` / `ZXing-wasm`.
- **PWA Offline:** `manifest.webmanifest` + `sw.js` (Service Worker com estratégia *Stale-While-Revalidate* para os arquivos estáticos do app, garantindo que o app abra no PC ou no subsolo de um supermercado mesmo **100% sem sinal de internet**!).

---

## 9. Estrutura de Pastas Proposta

```text
util_apps/
└── AssistenteAlimentar/
    ├── SPEC.md                       # Esta especificação técnica e funcional
    ├── index.html                    # Shell principal da aplicação (SPA leve)
    ├── manifest.webmanifest          # Configuração PWA (instalável no PC e Celular)
    ├── sw.js                         # Service Worker para funcionamento 100% offline
    ├── assets/
    │   ├── css/
    │   │   ├── tokens.css            # Variáveis de design, cores, tipografia, dark/light
    │   │   ├── layout.css            # Grid Desktop + Bottom-Nav Mobile
    │   │   └── components.css        # Cards, badges de validade, modais, tabelas
    │   ├── icons/                    # Ícones SVG vetoriais locais
    │   └── vendor/                   # Bibliotecas locais pinadas (zero dependência de CDN cair!)
    │       ├── sql-wasm.js
    │       ├── sql-wasm.wasm
    │       └── qrcode.min.js
    ├── data/
    │   ├── schema.sql                # DDL completo do SQLite + índices
    │   ├── taco_seed.json            # 597 alimentos TACO/MapaNutri + medidas caseiras (Offline)
    │   ├── aliases_poa.json          # Sinônimos regionais RS (bergamota, aipim, guisado...)
    │   ├── sazonalidade_rs.json      # Matriz mensal de safra de hortifrúti no RS
    │   └── starter_recipes.json      # 35+ receitas brasileiras acessíveis e estruturadas
    └── src/
        ├── main.js                   # Bootstrap do app e roteador de abas
        ├── db/
        │   ├── database.js           # Wrapper SQLite WASM + migrations + queries base
        │   ├── fs_vault.js           # File System Access API (Auto-save .sqlite + Snapshot .json)
        │   └── seed_loader.js        # Popula TACO, sazonalidade e receitas no primeiro banco
        ├── sync/
        │   ├── webrtc_p2p.js         # Pareamento P2P PC <-> Mobile via WebRTC DataChannel
        │   ├── qr_pairing.js         # Geração/leitura do QR de handshake e QR Gzip fallback
        │   └── oplog_merger.js       # Resolução e merge de compras vindas do celular
        ├── integrations/
        │   ├── open_food_facts.js    # Client OFF v2/v3 com política estrita Cache-First
        │   ├── barcode_scanner.js    # Câmera EAN-13 / QR Code
        │   ├── ceasa_importer.js     # Parser local de planilhas/CSV de cotações CEASA/RS
        │   └── nfce_rs_importer.js   # Parser local de Nota Fiscal Gaúcha (HTML/XML colado)
        ├── engine/
        │   ├── recommender.js        # Algoritmo multicritério "O Que Cozinhar Agora?"
        │   ├── nutrition_calc.js     # Cálculo nutricional com fator de cocção e porções familiares
        │   ├── portion_scaler.js     # Escalonamento por moradores presentes + geração de sobras
        │   └── shopping_builder.js   # Consolidação de faltantes + itens 'low' + estimativa R$
        └── ui/
            ├── views/                # Telas: today.js, pantry.js, planner.js, shopping.js, family.js
            └── components/           # Componentes reutilizáveis (VaultBar, SyncModal, RecipeCard)
```

---

## 10. Roadmap de Implementação Incremental (Sem Risco de Escopo Infinito)

### Fase 1 — Fundação & Cofre Local (MVP Core)
- Estrutura PWA estática + `sql.js` + **Cofre `File System Access API`** (Criar/Abrir/Auto-salvar `.sqlite` no HD + Export/Import `.json`).
- Carga automática do seed offline da **TACO (597 alimentos)** + sinônimos de Porto Alegre + medidas caseiras.
- Cadastro de **Moradores da Casa** (fatores de porção, alergias e aversões).
- Gestão de **Geladeira, Freezer e Despensa** (modo quantitativo + modo nível rápido `Cheio/Meio/Acabando`) e controle de validade.

### Fase 2 — Receitas, Sobras & Motor "O Que Cozinhar Agora?"
- Catálogo inicial de **35–50 receitas brasileiras do dia a dia** estruturadas.
- Motor de recomendação multicritério (validade + cobertura de estoque + filtros dos moradores presentes + cálculo nutricional estimado por porção).
- Fluxo **"Cozinhei!"**: abate automático do estoque e criação de **Sobras / Panela Pronta (`prepared_batches`)** na geladeira/freezer.

### Fase 3 — Pareamento P2P Mobile (WebRTC + QR) & Modo Mercado
- Pareamento **PC ↔ Celular via WebRTC DataChannel + QR Code** (clonar banco para o celular e devolver `sync_oplog` das compras feitas na rua).
- Integração **Open Food Facts** com **Scanner de Código de Barras EAN** pela câmera do celular e cache permanente em `products`.
- Tela **Modo Mercado** mobile-friendly com registro de preço pago no momento da compra.

### Fase 4 — Planejamento Semanal & Inteligência Regional POA
- Calendário semanal (com suporte a *"Cozinhar em dobro e alocar sobra"*).
- Geração automática da **Lista de Compras Inteligente** consolidada com orçamento estimado pelo `price_history`.
- Matriz de **Sazonalidade RS** ativa nas recomendações de compra + importadores locais para **CEASA/RS** e **NFC-e Gaúcha (SEFAZ-RS)**.
