// Catalog mocks (M2 §3.1, frozen S1 contract): products and multilingual search, with the 68-product
// Kharghar seed (data/seeds/catalog) and made-up hub prices. Response shapes follow
// backend/api/.../modules/catalog/schemas.py (ProductOut, SearchResults); ids are uuids, the slug is in
// `slug`. Money is integer paise. The admin product endpoints follow catalog/admin_router.py: AdminProduct out,
// ProductIn and ProductPatch in (closed bodies), If-Match on a change.
import { HttpResponse, http } from "msw";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { fieldError, idempotent, mockStore, mockUuid, problem, roleOf } from "./util.js";

// The list in use at the hub: published for Thu 1 Oct 2026 (mocks/prices.js moves it when a new list starts).
export const PRICE_LIST_DATE = "2026-10-01";

/** [slug, English, Hindi, Marathi] */
const CATEGORIES = [
  ["leafy-greens", "Leafy greens", "पत्तेदार सब्ज़ियाँ", "पालेभाज्या"],
  ["vegetables", "Vegetables", "सब्ज़ियाँ", "फळभाज्या"],
  ["roots-tubers", "Roots and tubers", "कंद-मूल", "कंदमुळे"],
  ["fruits", "Fruits", "फल", "फळे"],
  ["dals-pulses", "Dals and pulses", "दालें", "डाळी"],
  ["rice-grains", "Rice and grains", "चावल और अनाज", "तांदूळ आणि धान्य"],
  ["flours", "Flours", "आटा", "पीठ"],
  [
    "poha-sabudana-nuts",
    "Poha, sabudana and groundnuts",
    "पोहा, साबूदाना और मूंगफली",
    "पोहे, साबुदाणा आणि शेंगदाणे",
  ],
  ["oils-ghee", "Oils and ghee", "तेल और घी", "तेल आणि तूप"],
  ["spices-salt-sugar", "Spices, salt and sugar", "मसाले, नमक और चीनी", "मसाले, मीठ आणि साखर"],
  ["dairy-eggs", "Dairy and eggs", "डेयरी और अंडे", "दूध, दही आणि अंडी"],
];

/**
 * [slug, English, Hindi, Marathi, category, kind, step qty, step unit, shelf life in hours,
 * price per step in paise, MRP in paise or null, tags, other spellings people type]
 * @type {[string, string, string, string, string, string, number, string, number, number, number | null, string[], string[]][]}
 */
// biome-ignore format: one product per line
const PRODUCTS = [
  ["palak", "Spinach (palak)", "पालक", "पालक", "leafy-greens", "veg", 1, "bunch", 48, 2500, null, ["leafy", "high_fibre"], ["spinach", "paalak"]],
  ["methi", "Fenugreek leaves (methi)", "मेथी", "मेथी", "leafy-greens", "veg", 1, "bunch", 48, 2000, null, ["leafy", "high_fibre"], ["fenugreek", "methi bhaji"]],
  ["coriander", "Coriander (dhania)", "हरा धनिया", "कोथिंबीर", "leafy-greens", "veg", 1, "bunch", 48, 1500, null, ["leafy"], ["dhania", "dhaniya", "cilantro", "kothimbir"]],
  ["mint", "Mint (pudina)", "पुदीना", "पुदिना", "leafy-greens", "veg", 1, "bunch", 48, 1500, null, ["leafy"], ["pudina", "pudeena"]],
  ["dill", "Dill (shepu)", "सोआ", "शेपू", "leafy-greens", "veg", 1, "bunch", 48, 2000, null, ["leafy"], ["shepu", "suva", "soya"]],
  ["curry-leaves", "Curry leaves (kadi patta)", "करी पत्ता", "कढीपत्ता", "leafy-greens", "veg", 1, "bunch", 72, 1000, null, ["leafy"], ["kadi patta", "kadipatta", "curry patta"]],
  ["red-amaranth", "Red amaranth (lal math)", "लाल चौलाई", "लाल माठ", "leafy-greens", "veg", 1, "bunch", 48, 2000, null, ["leafy", "high_fibre"], ["lal math", "chaulai", "laal maath"]],
  ["spring-onion", "Spring onion", "हरा प्याज", "कांद्याची पात", "leafy-greens", "veg", 1, "bunch", 48, 2000, null, ["leafy", "onion_garlic"], ["kandyachi paat", "hara pyaz", "green onion"]],
  ["tomato", "Tomato", "टमाटर", "टोमॅटो", "vegetables", "veg", 500, "g", 120, 2500, null, [], ["tamatar", "tamater", "tometo"]],
  ["bhindi", "Okra (bhindi)", "भिंडी", "भेंडी", "vegetables", "veg", 250, "g", 72, 2000, null, ["high_fibre"], ["okra", "lady finger", "ladies finger", "bhendi"]],
  ["brinjal", "Brinjal (baingan)", "बैंगन", "वांगी", "vegetables", "veg", 500, "g", 96, 3000, null, [], ["baingan", "vangi", "eggplant", "aubergine", "vange"]],
  ["cauliflower", "Cauliflower", "फूलगोभी", "फुलकोबी", "vegetables", "veg", 1, "piece", 96, 3500, null, [], ["phool gobhi", "gobi", "phulkobi"]],
  ["cabbage", "Cabbage", "पत्तागोभी", "कोबी", "vegetables", "veg", 1, "piece", 168, 3000, null, [], ["patta gobhi", "band gobhi", "kobi"]],
  ["green-peas", "Green peas (matar)", "हरी मटर", "हिरवा वाटाणा", "vegetables", "veg", 500, "g", 96, 5000, null, ["high_protein"], ["matar", "mutter", "vatana", "peas"]],
  ["cucumber", "Cucumber", "खीरा", "काकडी", "vegetables", "veg", 500, "g", 96, 2000, null, ["fasting_ok"], ["kheera", "khira", "kakdi"]],
  ["bottle-gourd", "Bottle gourd (lauki)", "लौकी", "दुधी भोपळा", "vegetables", "veg", 1, "piece", 120, 3000, null, ["gourd"], ["lauki", "dudhi", "ghiya", "doodhi"]],
  ["ridge-gourd", "Ridge gourd (turai)", "तोरई", "दोडका", "vegetables", "veg", 500, "g", 96, 2800, null, ["gourd"], ["turai", "torai", "dodka"]],
  ["bitter-gourd", "Bitter gourd (karela)", "करेला", "कारले", "vegetables", "veg", 250, "g", 96, 2200, null, ["gourd"], ["karela", "karle", "karli"]],
  ["red-pumpkin", "Red pumpkin", "कद्दू", "लाल भोपळा", "vegetables", "veg", 500, "g", 240, 1800, null, ["gourd", "fasting_ok"], ["kaddu", "bhopla", "pumpkin"]],
  ["capsicum", "Capsicum (shimla mirch)", "शिमला मिर्च", "ढोबळी मिरची", "vegetables", "veg", 250, "g", 120, 2500, null, [], ["shimla mirch", "bell pepper", "dhobli mirchi"]],
  ["french-beans", "French beans", "फ्रेंच बीन्स", "फरसबी", "vegetables", "veg", 250, "g", 96, 2200, null, ["high_fibre"], ["beans", "farasbi", "pharasbi"]],
  ["cluster-beans", "Cluster beans (gavar)", "ग्वार फली", "गवार", "vegetables", "veg", 250, "g", 96, 2400, null, ["high_fibre"], ["gavar", "guar", "gawar"]],
  ["drumstick", "Drumstick (shevga)", "सहजन", "शेवगा", "vegetables", "veg", 250, "g", 120, 3500, null, [], ["shevga", "sahjan", "moringa", "drumsticks"]],
  ["green-chilli", "Green chilli", "हरी मिर्च", "हिरवी मिरची", "vegetables", "veg", 100, "g", 120, 1200, null, [], ["mirchi", "hari mirch", "hirvi mirchi", "chilli"]],
  ["lemon", "Lemon (nimbu)", "नींबू", "लिंबू", "vegetables", "veg", 4, "piece", 168, 2000, null, [], ["nimbu", "limbu", "lime"]],
  ["onion", "Onion", "प्याज", "कांदा", "roots-tubers", "veg", 1, "kg", 720, 4000, null, ["root", "onion_garlic"], ["pyaz", "pyaaz", "kanda", "kaanda"]],
  ["potato", "Potato", "आलू", "बटाटा", "roots-tubers", "veg", 1, "kg", 720, 3500, null, ["root", "fasting_ok"], ["aloo", "alu", "batata"]],
  ["garlic", "Garlic", "लहसुन", "लसूण", "roots-tubers", "veg", 100, "g", 720, 2800, null, ["root", "onion_garlic"], ["lahsun", "lehsun", "lasun"]],
  ["ginger", "Ginger", "अदरक", "आले", "roots-tubers", "veg", 100, "g", 336, 2200, null, ["root"], ["adrak", "aale"]],
  ["carrot", "Carrot", "गाजर", "गाजर", "roots-tubers", "veg", 500, "g", 168, 3000, null, ["root"], ["gajar"]],
  ["radish", "Radish (mooli)", "मूली", "मुळा", "roots-tubers", "veg", 500, "g", 120, 1400, null, ["root"], ["mooli", "muli", "mula"]],
  ["beetroot", "Beetroot", "चुकंदर", "बीट", "roots-tubers", "veg", 500, "g", 240, 2000, null, ["root"], ["chukandar", "beet"]],
  ["sweet-potato", "Sweet potato", "शकरकंद", "रताळे", "roots-tubers", "veg", 500, "g", 336, 3000, null, ["root", "fasting_ok"], ["shakarkand", "ratale", "ratali"]],
  ["banana", "Banana", "केला", "केळी", "fruits", "fruit", 6, "piece", 96, 4000, null, ["fasting_ok"], ["kela", "keli", "bananas"]],
  ["apple", "Apple", "सेब", "सफरचंद", "fruits", "fruit", 500, "g", 336, 9000, null, ["fasting_ok"], ["seb", "safarchand", "apples"]],
  ["papaya", "Papaya", "पपीता", "पपई", "fruits", "fruit", 1, "piece", 96, 4500, null, ["fasting_ok"], ["papita", "papai"]],
  ["orange", "Orange", "संतरा", "संत्रे", "fruits", "fruit", 1, "kg", 240, 9000, null, ["fasting_ok"], ["santra", "santre", "oranges"]],
  ["pomegranate", "Pomegranate", "अनार", "डाळिंब", "fruits", "fruit", 500, "g", 336, 8500, null, ["fasting_ok"], ["anar", "dalimb", "dalimbh"]],
  ["guava", "Guava", "अमरूद", "पेरू", "fruits", "fruit", 500, "g", 120, 4000, null, ["fasting_ok", "high_fibre"], ["amrud", "amrood", "peru"]],
  ["watermelon", "Watermelon", "तरबूज", "कलिंगड", "fruits", "fruit", 1, "piece", 240, 6000, null, ["fasting_ok"], ["tarbooz", "kalingad", "tarbuj"]],
  ["grapes", "Grapes", "अंगूर", "द्राक्षे", "fruits", "fruit", 500, "g", 96, 6000, null, ["fasting_ok"], ["angoor", "angur", "draksha"]],
  ["chikoo", "Sapota (chikoo)", "चीकू", "चिकू", "fruits", "fruit", 500, "g", 96, 4000, null, ["fasting_ok"], ["chikoo", "chiku", "sapota"]],
  ["mosambi", "Sweet lime (mosambi)", "मौसमी", "मोसंबी", "fruits", "fruit", 1, "kg", 240, 8000, null, ["fasting_ok"], ["mosambi", "mausambi", "sweet lime"]],
  ["custard-apple", "Custard apple (sitaphal)", "सीताफल", "सीताफळ", "fruits", "fruit", 500, "g", 72, 6000, null, ["fasting_ok"], ["sitaphal", "seetaphal"]],
  ["pineapple", "Pineapple", "अनानास", "अननस", "fruits", "fruit", 1, "piece", 168, 5500, null, ["fasting_ok"], ["ananas", "annanas"]],
  ["toor-dal", "Toor dal", "अरहर दाल", "तूर डाळ", "dals-pulses", "staple", 500, "g", 4320, 9000, 10500, ["high_protein"], ["tur dal", "arhar dal", "toor daal", "tuvar dal"]],
  ["moong-dal", "Moong dal", "मूंग दाल", "मूग डाळ", "dals-pulses", "staple", 500, "g", 4320, 7000, null, ["high_protein"], ["moong daal", "mung dal", "mug dal"]],
  ["masoor-dal", "Masoor dal", "मसूर दाल", "मसूर डाळ", "dals-pulses", "staple", 500, "g", 4320, 6000, null, ["high_protein"], ["masoor daal", "red lentils"]],
  ["chana-dal", "Chana dal", "चना दाल", "हरभरा डाळ", "dals-pulses", "staple", 500, "g", 4320, 5000, null, ["high_protein"], ["chana daal", "harbhara dal", "bengal gram"]],
  ["basmati-rice", "Basmati rice", "बासमती चावल", "बासमती तांदूळ", "rice-grains", "staple", 1, "kg", 8640, 13000, 14500, [], ["basmati", "chawal", "tandul"]],
  ["kolam-rice", "Kolam rice", "कोलम चावल", "कोलम तांदूळ", "rice-grains", "staple", 1, "kg", 8640, 7000, null, [], ["kolam", "chawal", "tandul"]],
  ["wheat-atta", "Wheat atta", "गेहूं का आटा", "गव्हाचे पीठ", "flours", "staple", 1, "kg", 2160, 5500, null, ["high_fibre"], ["atta", "aata", "gehu atta", "kanik"]],
  ["jowar-atta", "Jowar flour", "ज्वार का आटा", "ज्वारीचे पीठ", "flours", "staple", 1, "kg", 2160, 6000, null, ["high_fibre"], ["jowar", "jwari", "jowar atta", "sorghum"]],
  ["besan", "Besan (gram flour)", "बेसन", "बेसन", "flours", "staple", 500, "g", 2880, 4500, null, ["high_protein"], ["besan", "gram flour", "chickpea flour"]],
  ["poha", "Poha (flattened rice)", "पोहा", "पोहे", "poha-sabudana-nuts", "staple", 500, "g", 4320, 3500, null, [], ["pohe", "chivda rice", "flattened rice"]],
  ["sabudana", "Sabudana", "साबूदाना", "साबुदाणा", "poha-sabudana-nuts", "staple", 500, "g", 8640, 5000, null, ["fasting_ok"], ["sago", "tapioca pearls"]],
  ["groundnuts", "Groundnuts (peanuts)", "मूंगफली", "शेंगदाणे", "poha-sabudana-nuts", "staple", 500, "g", 4320, 5500, null, ["fasting_ok", "high_protein"], ["moongphali", "shengdane", "peanuts", "shengdana"]],
  ["groundnut-oil", "Groundnut oil", "मूंगफली का तेल", "शेंगदाणा तेल", "oils-ghee", "staple", 1, "l", 8640, 19000, null, [], ["peanut oil", "shengdana tel", "oil"]],
  ["ghee", "Ghee", "घी", "तूप", "oils-ghee", "staple", 500, "ml", 4320, 33000, 36000, ["fasting_ok", "dairy"], ["toop", "tup", "desi ghee"]],
  ["salt", "Salt", "नमक", "मीठ", "spices-salt-sugar", "staple", 1, "kg", 17280, 2200, null, [], ["namak", "meeth"]],
  ["turmeric", "Turmeric powder", "हल्दी", "हळद", "spices-salt-sugar", "staple", 100, "g", 8640, 2800, null, [], ["haldi", "halad"]],
  ["red-chilli-powder", "Red chilli powder", "लाल मिर्च पाउडर", "लाल तिखट", "spices-salt-sugar", "staple", 100, "g", 8640, 3000, null, [], ["lal mirch", "mirchi powder", "tikhat", "chilli powder"]],
  ["sugar", "Sugar", "चीनी", "साखर", "spices-salt-sugar", "staple", 1, "kg", 17280, 4800, null, [], ["cheeni", "chini", "sakhar"]],
  ["jaggery", "Jaggery (gul)", "गुड़", "गूळ", "spices-salt-sugar", "staple", 500, "g", 4320, 4000, null, [], ["gud", "gur", "gul"]],
  ["milk", "Milk", "दूध", "दूध", "dairy-eggs", "staple", 500, "ml", 48, 3400, 3400, ["dairy", "fasting_ok"], ["doodh", "dudh"]],
  ["curd", "Curd (dahi)", "दही", "दही", "dairy-eggs", "staple", 400, "g", 96, 3800, null, ["dairy", "fasting_ok"], ["dahi", "yogurt", "yoghurt"]],
  ["paneer", "Paneer", "पनीर", "पनीर", "dairy-eggs", "staple", 200, "g", 96, 9000, 10000, ["dairy", "fasting_ok", "high_protein"], ["cottage cheese"]],
  ["eggs", "Eggs", "अंडे", "अंडी", "dairy-eggs", "staple", 6, "piece", 336, 4500, null, ["egg", "high_protein"], ["anda", "ande", "andi", "egg"]],
];
const LANGS = /** @type {const} */ (["en", "hi", "mr"]);
const DEVANAGARI = /[ऀ-ॿ]/;
const HUB_ID = KHARGHAR_HUB_ID;

/**
 * The catalog in memory (active products with this hub's price per step). Other mocks that change
 * prices, such as a price-list publish, edit these objects.
 */
export function catalogStore() {
  return mockStore("catalog", () => ({
    priceValidFrom: PRICE_LIST_DATE,
    categories: CATEGORIES.map(([slug, en, hi, mr]) => ({ slug, names: { en, hi, mr } })),
    products: PRODUCTS.map(
      ([slug, en, hi, mr, category, kind, qty, unit, shelf, paise, mrp, tags, synonyms], i) => ({
        id: mockUuid("b000", i + 1),
        slug,
        names: { en, hi, mr },
        category,
        kind,
        step: { qty, unit },
        shelf_life_h: shelf,
        price_paise: /** @type {number | null} */ (paise), // null until a price list includes the product
        mrp_paise: mrp,
        tags,
        /** @type {Synonym[]} */
        synonyms: synonyms.map((term) => ({
          lang: DEVANAGARI.test(term) ? "hi" : "hinglish",
          term,
        })),
        active: true,
        version: 1,
      }),
    ),
  }));
}

/** @typedef {ReturnType<typeof catalogStore>["products"][number]} Product */
/** @typedef {{ lang: "en" | "hi" | "mr" | "hinglish", term: string }} Synonym */

/** Lower-case, accent-free Latin; Devanagari is left as typed (combining marks are letters there). */
const fold = (/** @type {string} */ s) =>
  /[ऀ-ॿ]/.test(s) ? s.normalize("NFC") : s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

/** @param {Request} request @returns {"en" | "hi" | "mr"} */
function langOf(request) {
  const lang = (request.headers.get("accept-language") ?? "").slice(0, 2);
  return LANGS.find((l) => l === lang) ?? "en";
}

/** The step with its label (English only in the mock; the real API localises it). @param {Product} p */
function stepOf(p) {
  return { ...p.step, label: `${p.step.qty} ${p.step.unit}` };
}

/** A category's id: stable per seed position. @param {string} slug */
export const categoryId = (slug) =>
  mockUuid("b0c0", 1 + CATEGORIES.findIndex(([seed]) => seed === slug));

/** CategoryRef of the contract. @param {string} slug @param {"en" | "hi" | "mr"} lang */
function categoryRef(slug, lang) {
  const category = catalogStore().categories.find((c) => c.slug === slug);
  return { id: categoryId(slug), slug, name: category?.names[lang] ?? slug };
}

/** ProductOut of the contract. @param {Product} p @param {"en" | "hi" | "mr"} lang */
function productOut(p, lang) {
  return {
    id: p.id,
    slug: p.slug,
    kind: p.kind,
    category: categoryRef(p.category, lang),
    name: p.names[lang],
    names: p.names,
    step: stepOf(p),
    tags: p.tags,
    shelf_life_h: p.shelf_life_h,
    image_url: null,
    price:
      p.price_paise == null
        ? null
        : {
            price_paise: p.price_paise,
            mrp_paise: p.mrp_paise,
            hub_id: HUB_ID,
            valid_from: catalogStore().priceValidFrom,
          },
  };
}

/**
 * How well a query matches a product: 4 a whole spelling, 3 prefix of a spelling, 2 prefix of a word, 1 anywhere, with
 * the spelling that matched best.
 * @param {Product} p @param {string} q folded
 */
function match(p, q) {
  let best = { score: 0, matched: "" };
  for (const spelling of [...Object.values(p.names), ...p.synonyms.map((s) => s.term)]) {
    const s = fold(spelling);
    const score =
      s === q
        ? 4
        : s.startsWith(q)
          ? 3
          : s.split(/[\s()]+/).some((w) => w.startsWith(q))
            ? 2
            : s.includes(q)
              ? 1
              : 0;
    if (score > best.score) best = { score, matched: spelling };
  }
  return best;
}

const UNITS = ["g", "kg", "ml", "l", "piece", "bunch", "pack"];
/** The kinds the console may add (catalog EDITABLE_KINDS); kits come from POST /v1/admin/kits. */
const EDITABLE_KINDS = ["veg", "fruit", "staple", "salad"];
/** catalog TAGS: the codes the planner knows. */
const TAG_CODES = [
  "dairy",
  "egg",
  "fasting_ok",
  "gourd",
  "high_fibre",
  "high_protein",
  "leafy",
  "onion_garlic",
  "root",
];
const TERM_LANGS = ["en", "hi", "mr", "hinglish"];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What a change may set; slug, kind and step are accepted by the schema and refused by the service. */
const PATCH_FIELDS = [
  "slug",
  "kind",
  "step",
  "category_id",
  "names",
  "shelf_life_h",
  "tags",
  "nutrition",
  "synonyms",
  "active",
];
const IN_FIELDS = PATCH_FIELDS.filter((f) => f !== "active");

/**
 * The audit trail of one product, newest first (what `GET /v1/admin/products/{id}/history` reads). It starts
 * with the creation, made by an admin on the day the catalog was seeded.
 * @param {string} id
 * @returns {{ at: string, by: { id: string, name: string | null } | null, action: string, changed: Record<string, { from: unknown, to: unknown }> }[]}
 */
function historyOf(id) {
  const trails = mockStore("product-history", () => new Map());
  if (!trails.has(id)) {
    const p = catalogStore().products.find((x) => x.id === id);
    trails.set(id, [
      {
        at: "2026-09-10T08:30:00Z",
        by: { id: mockUuid("a100", 1), name: "Neha Iyer" },
        action: "catalog.product_created",
        changed: p ? { names: { from: null, to: p.names }, step: { from: null, to: p.step } } : {},
      },
    ]);
  }
  return trails.get(id);
}

/** AdminProduct of the contract: the editable record, with every spelling and its version. @param {Product} p */
function adminProduct(p) {
  return {
    id: p.id,
    slug: p.slug,
    kind: p.kind,
    category: categoryRef(p.category, "en"),
    name: p.names.en,
    names: p.names,
    step: stepOf(p),
    tags: p.tags,
    shelf_life_h: p.shelf_life_h,
    image_url: null,
    active: p.active,
    version: p.version,
    nutrition: null,
    synonyms: p.synonyms,
    used_by_recipes: 0,
    data_source: "real",
    updated_at: "2026-09-10T08:30:00Z",
    updated_by: null,
  };
}

/** The product as the API answers it, with `ETag: "<version>"`. @param {Product} p @param {Record<string, unknown>} [extra] @param {number} [status] */
const saved = (p, extra = {}, status = 200) =>
  HttpResponse.json(
    { ...adminProduct(p), ...extra },
    { status, headers: { etag: `"${p.version}"` } },
  );

/**
 * What pydantic refuses in a ProductIn (`create`) or ProductPatch body, as 422 `request.invalid` items: unknown
 * fields (both are closed), missing required ones, wrong types and ranges.
 * @param {any} body @param {boolean} create
 */
function bodyErrors(body, create) {
  /** @type {ReturnType<typeof fieldError>[]} */
  const errors = [];
  /** @param {string | (string | number)[]} field @param {string} message @param {string} type */
  const bad = (field, message, type) => errors.push(fieldError(field, message, type));
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return [fieldError([], "Input should be a valid dictionary", "model_attributes_type")];
  const allowed = create ? IN_FIELDS : PATCH_FIELDS;
  for (const k of Object.keys(body))
    if (!allowed.includes(k)) bad(k, "Extra inputs are not permitted", "extra_forbidden");
  if (create)
    for (const k of ["slug", "kind", "category_id", "names", "step"])
      if (body[k] === undefined) bad(k, "Field required", "missing");
  const has = (/** @type {string} */ k) => body[k] !== undefined && body[k] !== null;
  if (has("slug") && create && !(SLUG.test(body.slug) && body.slug.length <= 60))
    bad(
      "slug",
      "String should match pattern '^[a-z0-9]+(-[a-z0-9]+)*$'",
      "string_pattern_mismatch",
    );
  if (has("kind") && (typeof body.kind !== "string" || body.kind.length > 20))
    bad("kind", "Input should be a valid string", "string_type");
  if (has("category_id") && !UUID.test(String(body.category_id)))
    bad("category_id", "Input should be a valid UUID", "uuid_parsing");
  if (has("names")) {
    if (typeof body.names !== "object" || Array.isArray(body.names))
      bad("names", "Input should be a valid dictionary", "model_attributes_type");
    else
      for (const [k, v] of Object.entries(body.names)) {
        if (!(/** @type {readonly string[]} */ (LANGS).includes(k)))
          bad(["names", k], "Extra inputs are not permitted", "extra_forbidden");
        else if (v !== null && (typeof v !== "string" || v.length > 80))
          bad(["names", k], "String should have at most 80 characters", "string_too_long");
      }
  }
  if (has("step")) {
    const step = body.step;
    if (typeof step !== "object" || Array.isArray(step))
      bad("step", "Input should be a valid dictionary", "model_attributes_type");
    else {
      for (const k of Object.keys(step))
        if (k !== "qty" && k !== "unit")
          bad(["step", k], "Extra inputs are not permitted", "extra_forbidden");
      if (!Number.isInteger(step.qty) || step.qty < 1 || step.qty > 100000)
        bad(["step", "qty"], "Input should be a whole number from 1 to 100000", "int_parsing");
      if (!UNITS.includes(step.unit))
        bad(["step", "unit"], `Input should be one of ${UNITS.join(", ")}`, "enum");
    }
  }
  if (
    has("shelf_life_h") &&
    !(Number.isInteger(body.shelf_life_h) && body.shelf_life_h >= 1 && body.shelf_life_h <= 8760)
  )
    bad("shelf_life_h", "Input should be a whole number from 1 to 8760", "less_than_equal");
  if (
    has("tags") &&
    (!Array.isArray(body.tags) ||
      body.tags.length > 20 ||
      body.tags.some((/** @type {unknown} */ t) => typeof t !== "string" || t.length > 40))
  )
    bad("tags", "Input should be a list of up to 20 codes", "list_type");
  if (has("synonyms")) {
    if (!Array.isArray(body.synonyms) || body.synonyms.length > 30)
      bad("synonyms", "Input should be a list of up to 30 spellings", "list_type");
    else
      body.synonyms.forEach((/** @type {any} */ s, /** @type {number} */ i) => {
        if (typeof s !== "object" || s === null || Array.isArray(s)) {
          bad(["synonyms", i], "Input should be a valid dictionary", "model_attributes_type");
          return;
        }
        for (const k of Object.keys(s))
          if (k !== "lang" && k !== "term")
            bad(["synonyms", i, k], "Extra inputs are not permitted", "extra_forbidden");
        if (!TERM_LANGS.includes(s.lang))
          bad(
            ["synonyms", i, "lang"],
            "Input should be 'en', 'hi', 'mr' or 'hinglish'",
            "literal_error",
          );
        if (typeof s.term !== "string" || s.term.length < 1 || s.term.length > 60)
          bad(["synonyms", i, "term"], "String should have 1 to 60 characters", "string_too_long");
      });
  }
  if (has("nutrition") && (typeof body.nutrition !== "object" || Array.isArray(body.nutrition)))
    bad("nutrition", "Input should be a valid dictionary", "model_attributes_type");
  if (has("active") && typeof body.active !== "boolean")
    bad("active", "Input should be a valid boolean", "bool_parsing");
  return errors;
}

/**
 * catalog.admin `checked_names`: all three names, spaces collapsed, or the 422 `catalog.names_incomplete` to send.
 * @param {Record<string, string | null | undefined>} names
 * @returns {{ en: string, hi: string, mr: string } | Response}
 */
function checkedNames(names) {
  const given = {
    en: (names.en ?? "").split(/\s+/).filter(Boolean).join(" "),
    hi: (names.hi ?? "").split(/\s+/).filter(Boolean).join(" "),
    mr: (names.mr ?? "").split(/\s+/).filter(Boolean).join(" "),
  };
  const missing = LANGS.filter((lang) => !given[lang]);
  return missing.length
    ? problem(422, "catalog.names_incomplete", "A name is needed in English, Hindi and Marathi.", {
        missing,
      })
    : given;
}

/** The tags without repeats, or the 422 `catalog.tag_unknown` to send. @param {string[]} tags */
function checkedTags(tags) {
  const unknown = [...new Set(tags.filter((t) => !TAG_CODES.includes(t)))].sort();
  return unknown.length
    ? problem(422, "catalog.tag_unknown", "Unknown tags.", { tags: unknown })
    : [...new Set(tags)];
}

/** The slug of the category with this id, or null. @param {string} id */
const categorySlugOf = (id) =>
  catalogStore().categories.find((c) => categoryId(c.slug) === id)?.slug ?? null;
const categoryUnknown = () => problem(422, "catalog.category_unknown", "No such category.");

/** The fields the audit log keeps (catalog.admin `_snapshot`). @param {Product} p */
const snapshot = (p) => ({
  category_id: categoryId(p.category),
  names: p.names,
  shelf_life_h: p.shelf_life_h,
  tags: p.tags,
  synonyms: p.synonyms,
  active: p.active,
});

const forbidden = () => problem(403, "auth.forbidden", "Only an admin can change the catalog");
const invalid = (/** @type {ReturnType<typeof fieldError>[]} */ errors) =>
  problem(422, "request.invalid", "Request validation failed", { errors });

export const catalogHandlers = [
  // GET /v1/products?kind=&category=&tag=&cursor=&limit= → active products A to Z by English name.
  // (The real list has no `q` and no inactive products; the Catalog page filters in the browser.)
  http.get("*/v1/products", ({ request }) => {
    const url = new URL(request.url);
    const lang = langOf(request);
    const { kind, category, tag } = Object.fromEntries(url.searchParams);
    const limit = Math.min(Number(url.searchParams.get("limit")) || 50, 100);
    const offset = Number(url.searchParams.get("cursor")) || 0;
    const all = catalogStore()
      .products.filter((p) => p.active && (!kind || p.kind === kind))
      .filter((p) => (!category || p.category === category) && (!tag || p.tags.includes(tag)))
      .sort((a, b) => a.names.en.localeCompare(b.names.en));
    const items = all.slice(offset, offset + limit).map((p) => productOut(p, lang));
    return HttpResponse.json({
      items,
      next_cursor: offset + limit < all.length ? String(offset + limit) : null,
    });
  }),

  http.get("*/v1/products/:id", ({ request, params }) => {
    const p = catalogStore().products.find((x) => x.id === params.id && x.active);
    return p
      ? HttpResponse.json(productOut(p, langOf(request)))
      : problem(404, "catalog.product_not_found", "No such product");
  }),

  // GET /v1/search?q=&limit= → up to 20 best matches in English, Hindi, Marathi or typed Hinglish.
  http.get("*/v1/search", ({ request }) => {
    const url = new URL(request.url);
    const q = fold(url.searchParams.get("q")?.trim() ?? "");
    if (!q) return problem(422, "request.invalid", "q is required");
    const lang = langOf(request);
    const limit = Math.min(Number(url.searchParams.get("limit")) || 10, 20);
    const items = catalogStore()
      .products.filter((p) => p.active)
      .map((p) => ({ p, ...match(p, q) }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score || a.p.names.en.localeCompare(b.p.names.en))
      .slice(0, limit)
      .map(({ p, matched }) => ({
        product_id: p.slug,
        slug: p.slug,
        name: p.names[lang],
        matched,
        step: stepOf(p),
        price_paise: p.price_paise,
      }));
    return HttpResponse.json({ items });
  }),
  // GET /v1/admin/products?active=false&cursor=&limit= → @proposal (not in the contract yet): the products
  // that are switched off (ProductOut plus `active`), for the Catalog's "Show inactive". A row of the
  // real list has no `active`: it only lists active products.
  http.get("*/v1/admin/products", ({ request }) => {
    if (roleOf(request) !== "admin") return forbidden();
    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get("limit")) || 50, 100);
    const offset = Number(url.searchParams.get("cursor")) || 0;
    // `kind=kit` lists the kits (M2 §3.6), active or not; otherwise the switched-off products.
    const kind = url.searchParams.get("kind");
    const all = catalogStore()
      .products.filter((p) => (kind ? p.kind === kind : !p.active))
      .sort((a, b) => a.names.en.localeCompare(b.names.en));
    return HttpResponse.json({
      items: all
        .slice(offset, offset + limit)
        .map((p) => ({ ...productOut(p, "en"), active: p.active })),
      next_cursor: offset + limit < all.length ? String(offset + limit) : null,
    });
  }),

  // GET /v1/admin/products/{id} (M2 §3.3, admin and hub manager) → AdminProduct, with `ETag: "<version>"`.
  http.get("*/v1/admin/products/:id", ({ request, params }) => {
    const role = roleOf(request);
    if (role !== "admin" && role !== "hub_manager") return forbidden();
    const p = catalogStore().products.find((x) => x.id === params.id);
    return p ? saved(p) : problem(404, "catalog.product_not_found", "No such product");
  }),

  // GET /v1/admin/products/{id}/history (M2 §3.3, admin and hub_manager) → { items: [HistoryEntry] }, newest
  // first, at most 100: who changed what, from the audit log. Every product starts with its creation; each
  // PATCH adds one entry holding the fields that changed, `{ from, to }`.
  http.get("*/v1/admin/products/:id/history", ({ request, params }) => {
    const role = roleOf(request);
    if (role !== "admin" && role !== "hub_manager") return forbidden();
    const p = catalogStore().products.find((x) => x.id === params.id);
    if (!p) return problem(404, "catalog.product_not_found", "No such product");
    return HttpResponse.json({ items: historyOf(p.id).slice(0, 100) });
  }),

  // PATCH /v1/admin/products/{id} (M2 §3.3, admin): a ProductPatch of the fields to change, with If-Match: the version
  // as read (428 request.precondition_required without it, 412 catalog.version_conflict when stale). Slug, kind and
  // step never change (422 catalog.field_immutable); `synonyms` replaces the whole list. → ProductSaved. A change
  // that changes nothing keeps the version and writes no history.
  http.patch("*/v1/admin/products/:id", async ({ request, params }) => {
    if (roleOf(request) !== "admin") return forbidden();
    const ifMatch = request.headers.get("if-match");
    if (ifMatch === null)
      return problem(
        428,
        "request.precondition_required",
        'Send If-Match with the ETag from your last read, e.g. If-Match: "3".',
      );
    const body = /** @type {any} */ (await request.json().catch(() => null));
    const errors = bodyErrors(body, false);
    if (errors.length) return invalid(errors);
    const immutable = ["slug", "kind", "step"].filter((k) => k in body);
    if (immutable.length)
      return problem(
        422,
        "catalog.field_immutable",
        "Slug, kind and step never change: create a new product and deactivate this one.",
        { fields: immutable },
      );
    const nulls = Object.keys(body)
      .filter((k) => body[k] === null && k !== "shelf_life_h" && k !== "nutrition")
      .sort();
    if (nulls.length)
      return problem(422, "request.invalid", `These cannot be null: ${nulls.join(", ")}.`);
    const p = catalogStore().products.find((x) => x.id === params.id);
    if (!p) return problem(404, "catalog.product_not_found", "No such product");
    const tag = ifMatch
      .trim()
      .replace(/^W\//, "")
      .replace(/^"+|"+$/g, "");
    if (!/^\d+$/.test(tag) || Number(tag) !== p.version)
      return problem(
        412,
        "catalog.version_conflict",
        "Someone else saved this product; reload it.",
      );

    const next = { ...p };
    if (body.names) {
      const names = checkedNames(body.names);
      if (names instanceof Response) return names;
      next.names = names;
    }
    if (body.tags) {
      const tags = checkedTags(body.tags);
      if (tags instanceof Response) return tags;
      next.tags = tags;
    }
    if (body.category_id) {
      const slug = categorySlugOf(body.category_id);
      if (!slug) return categoryUnknown();
      next.category = slug;
    }
    if ("shelf_life_h" in body) next.shelf_life_h = body.shelf_life_h;
    if (body.synonyms)
      next.synonyms = body.synonyms.map((/** @type {Synonym} */ s) => ({
        lang: s.lang,
        term: s.term,
      }));
    if (body.active === true && !p.active && p.kind === "kit")
      return problem(
        409,
        "catalog.kit_not_sellable",
        "Kits cannot be sold until hubs can assemble them.",
      );
    if (typeof body.active === "boolean") next.active = body.active;

    const [before, after] = [snapshot(p), snapshot(next)];
    /** @type {Record<string, { from: unknown, to: unknown }>} */
    const changed = {};
    for (const key of /** @type {(keyof typeof before)[]} */ (Object.keys(before)))
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key]))
        changed[key] = { from: before[key], to: after[key] };
    if (Object.keys(changed).length) {
      Object.assign(p, next, { version: p.version + 1 });
      historyOf(p.id).unshift({
        at: new Date().toISOString(),
        by: { id: mockUuid("a100", 1), name: "Neha Iyer" },
        action: "catalog.product_updated",
        changed,
      });
    }
    return saved(p, { recipes_recomputed: [] });
  }),

  // POST /v1/admin/products (M2 §3.3, admin, Idempotency-Key): a ProductIn → 201 AdminProduct, active, version 1.
  // 409 catalog.slug_taken; 422 catalog.kind_not_editable (only veg, fruit, staple, salad), catalog.names_incomplete,
  // catalog.tag_unknown, catalog.category_unknown. A new product has no price until a price list includes it.
  http.post("*/v1/admin/products", ({ request }) =>
    idempotent(request, (body) => {
      if (roleOf(request) !== "admin") return forbidden();
      const errors = bodyErrors(body, true);
      if (errors.length) return invalid(errors);
      if (!EDITABLE_KINDS.includes(body.kind))
        return problem(
          422,
          "catalog.kind_not_editable",
          "The console creates vegetables, fruits, staples and salads.",
        );
      const names = checkedNames(body.names);
      if (names instanceof Response) return names;
      const tags = checkedTags(body.tags ?? []);
      if (tags instanceof Response) return tags;
      const category = categorySlugOf(body.category_id);
      if (!category) return categoryUnknown();
      const { products } = catalogStore();
      if (products.some((x) => x.slug === body.slug))
        return problem(409, "catalog.slug_taken", "Another product has this slug.");
      const p = {
        id: mockUuid("b000", products.length + 1),
        slug: /** @type {string} */ (body.slug),
        names,
        category,
        kind: /** @type {string} */ (body.kind),
        step: { qty: body.step.qty, unit: body.step.unit },
        shelf_life_h: body.shelf_life_h ?? null,
        price_paise: null,
        mrp_paise: null,
        tags,
        synonyms: (body.synonyms ?? []).map((/** @type {Synonym} */ s) => ({
          lang: s.lang,
          term: s.term,
        })),
        active: true,
        version: 1,
      };
      products.push(p);
      return saved(p, {}, 201);
    }),
  ),

  // GET /v1/categories (M2 §3.1) → Categories: every category with its names; top-level ones have no parent.
  http.get("*/v1/categories", ({ request }) => {
    const lang = langOf(request);
    return HttpResponse.json({
      items: catalogStore().categories.map((c) => ({
        id: categoryId(c.slug),
        slug: c.slug,
        name: c.names[lang],
        names: c.names,
        parent_id: null,
      })),
    });
  }),
];
