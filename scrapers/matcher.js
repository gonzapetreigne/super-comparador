/**
 * Product Matcher and Normalizer Engine
 * Groups identical products across local supermarkets (Golópolis, Actual, and Día%),
 * calculates price differences, unit prices, and suggests cheaper alternatives.
 */

import { getWordVariations } from './catalogEngine.js';

const STOPWORDS = new Set([
  'de', 'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'con', 'sin', 'en', 'para', 'por', 'del', 'al', 'y', 'o', 'que'
]);

const SUBLINES = [
  'triple proteccion', 'natural care', 'protect plus', 'puro y natural', 'puros y naturales',
  'active sec', 'flexi comfort', 'primeros 100 dias', 'confort sec',
  'comfort sec', 'premium care', 'supersec', 'super sec', 'splashers',
  'oleo calcareo', 'oleo', 'limpieza efectiva', 'manitos y carita', 'manos y cara',
  'limpieza diaria', 'one done', 'dermacare', 'kimbies', 'classic', 'sirenita', 'toy story',
  'higiene y suavidad', 'sensibles', 'sensitive', 'limpieza brillante'
];

// Helper to normalize strings for comparison
export function cleanString(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // remove accents
    .replace(/(\d+)([a-zA-Z]+)/g, '$1 $2') // split 1kg -> 1 kg, 500g -> 500 g
    .replace(/([a-zA-Z]+)(\d+)/g, '$1 $2')
    .replace(/[^a-z0-9\s]/g, ' ')    // remove punctuation
    .replace(/\s+/g, ' ')            // normalize whitespace
    .trim();
}

function isKitOrCombo(title, normalizedTitle) {
  if (!title) return false;
  if (title.includes('+')) return true;
  if (/\b(?:kit|combo|set\s*x|caja\s*cerrada|bulto\s*x|promo\s*x)\b/i.test(title)) return true;
  const str = normalizedTitle !== undefined ? normalizedTitle : cleanString(title);
  return str.includes('kit') || str.includes('combo') || str.includes('bombilla') || str.includes('lata yerbera') || str.includes('termo');
}

// Extract measure/quantity from product title (e.g. "1kg", "x1K", "900 ml", "1.5 l", "500gr", "pack x 10", "x 36 unidades")
export function extractQuantity(title) {
  if (!title) return null;
  const str = title.toLowerCase().replace(/,/g, '.');

  // Multi-pack detection (e.g. "pack x 6", "pack de 12", "combo x 2", "pack de 3")
  let multiplier = 1;
  const packMatch = str.match(/\b(?:pack|combo|promo)\s*(?:de|x)?\s*(\d+)\b/i) ||
                    str.match(/\b(\d+)\s*(?:pack|unidades\s*x|latas\s*x|botellas\s*x)\b/i);
  if (packMatch) {
    const pVal = parseInt(packMatch[1], 10);
    if (pVal > 1 && pVal <= 48) multiplier = pVal;
  }

  // Fractions: 1/2 kg, 1/4 kg, 1/2 litro
  if (/\b(?:1\/2|medio)\s*(?:kg|kgr|kilo|kilos)\b/i.test(str)) {
    const val = 500 * multiplier;
    return { value: val, unit: 'g', standardUnit: 'kg', standardRatio: (0.5 * multiplier), isPack: multiplier > 1, multiplier };
  }
  if (/\b(?:1\/4|cuarto)\s*(?:kg|kgr|kilo|kilos)\b/i.test(str)) {
    const val = 250 * multiplier;
    return { value: val, unit: 'g', standardUnit: 'kg', standardRatio: (0.25 * multiplier), isPack: multiplier > 1, multiplier };
  }
  if (/\b(?:1\/2|medio)\s*(?:l|lt|litro|litros)\b/i.test(str)) {
    const val = 500 * multiplier;
    return { value: val, unit: 'ml', standardUnit: 'l', standardRatio: (0.5 * multiplier), isPack: multiplier > 1, multiplier };
  }

  // Match milliliters / cc (e.g. 500ml, 750 cc)
  const mlMatch = str.match(/(\d+(?:\.\d+)?)\s*(?:ml|cc)\b/);
  if (mlMatch) {
    const val = parseFloat(mlMatch[1]) * multiplier;
    return { value: val, unit: 'ml', standardUnit: 'l', standardRatio: val / 1000, isPack: multiplier > 1, multiplier };
  }

  // Match liters (e.g. 1.5l, 1l, 2 lts)
  const lMatch = str.match(/(\d+(?:\.\d+)?)\s*(?:l|lt|lts|litro|litros)\b/);
  if (lMatch) {
    const val = parseFloat(lMatch[1]) * multiplier;
    return { value: val, unit: 'l', standardUnit: 'l', standardRatio: val, isPack: multiplier > 1, multiplier };
  }

  // Match kilograms (e.g. 1kg, x1K, 2.9K, 5 kilos)
  const kgMatch = str.match(/(\d+(?:\.\d+)?)\s*(?:kg|kgr|kilo|kilos|k)\b/);
  if (kgMatch) {
    const rawVal = parseFloat(kgMatch[1]);
    if (rawVal > 0 && rawVal <= 50) {
      const val = rawVal * multiplier;
      return { value: val, unit: 'kg', standardUnit: 'kg', standardRatio: val, isPack: multiplier > 1, multiplier };
    }
  }

  // Match grams (e.g. 500g, 400 grs)
  const gMatch = str.match(/(\d+(?:\.\d+)?)\s*(?:g|gr|grs|gramos)\b/);
  if (gMatch) {
    const rawVal = parseFloat(gMatch[1]);
    const val = rawVal * multiplier;
    return { value: val, unit: 'g', standardUnit: 'kg', standardRatio: val / 1000, isPack: multiplier > 1, multiplier };
  }

  // Match count / tea bags / diapers / units:
  // e.g. "x 36 unidades", "x36u", "x36", "36 ud", "36 unidades", "25 saquitos", "50 sobres"
  const uMatch = str.match(/(?:x|\*)\s*(\d+)\s*(?:u|un|ud|unid|unidades)?\b/) ||
                 str.match(/(\d+)\s*(?:saquitos|saq|sobres|ud|unidades|unid|panales|toallitas)\b/);
  if (uMatch) {
    const count = parseInt(uMatch[1], 10);
    if (count > 0 && count < 500) {
      const val = count * (multiplier > 1 ? multiplier : 1);
      return { value: val, unit: 'ud', standardUnit: 'ud', standardRatio: val, isPack: multiplier > 1, multiplier };
    }
  }

  return null;
}

function formatQuantityBadge(qty) {
  if (!qty) return null;
  if (qty.isPack && qty.multiplier > 1) {
    if (qty.unit === 'kg') return `Pack x${qty.multiplier} (${Math.round((qty.value / qty.multiplier) * 10) / 10} kg)`;
    if (qty.unit === 'g') return `Pack x${qty.multiplier} (${Math.round(qty.value / qty.multiplier)} g)`;
    return `Pack x${qty.multiplier}`;
  }
  if (qty.unit === 'kg') {
    return qty.value === 1 ? '1 kg' : `${qty.value} kg`;
  }
  if (qty.unit === 'g') {
    if (qty.value >= 1000 && qty.value % 1000 === 0) {
      return `${qty.value / 1000} kg`;
    }
    return `${qty.value} g`;
  }
  if (qty.unit === 'l') {
    return qty.value === 1 ? '1 litro' : `${qty.value} L`;
  }
  if (qty.unit === 'ml') {
    if (qty.value >= 1000 && qty.value % 1000 === 0) {
      return `${qty.value / 1000} litro`;
    }
    return `${qty.value} ml`;
  }
  if (qty.unit === 'ud') {
    return `${qty.value} saquitos / ud`;
  }
  return `${qty.value} ${qty.unit}`;
}

// Extract diaper size (RN, P, M, G, XG, XXG, XXXG)
function extractDiaperSize(s) {
  if (!s.includes('panal') && !s.includes('huggies') && !s.includes('pampers') && !s.includes('babysec')) return null;
  const m = s.match(/\b(rn|recien nacido|xxxg|xxg|xg|g|m|p)\b/);
  if (m) {
    let size = m[1];
    if (size === 'recien nacido') size = 'rn';
    return size;
  }
  return null;
}

// Baby category isolation: distinguish diapers, wipes, and combos
function getProductType(s) {
  const hasDiaper = /\b(panal|panales|pants|bombachita|up and go)\b/.test(s) || extractDiaperSize(s) !== null;
  const hasWipe = /\b(toallit|toallitas|toallita|toalla humeda|toallas humedas|wipes|toall)\b/.test(s);
  if (hasDiaper && hasWipe) return 'combo_diaper_wipe';
  if (hasDiaper) return 'diaper';
  if (hasWipe) return 'wipe';
  return null;
}

// Extract product sub-line / variant
function extractSubLine(s) {
  for (let i = 0; i < SUBLINES.length; i++) {
    if (s.includes(SUBLINES[i])) return SUBLINES[i].replace(/\s+/g, '_');
  }
  return null;
}

// Pre-compute normalized features ONCE per product (turns O(N^2) regex work into O(N))
function extractProductFeatures(prod) {
  const t = cleanString(prod.title);
  const b = cleanString(prod.brand);
  const full = (b && !t.includes(b)) ? `${b} ${t}` : t;
  const simWords = full ? full.split(' ').filter(w => w.length > 2) : [];
  const simWordSet = new Set(simWords);
  const type = getProductType(t);

  return {
    prod,
    t,
    b,
    full,
    simWords,
    simWordSet,
    isKit: isKitOrCombo(prod.title, t),
    type,
    subLine: extractSubLine(t),
    diaperSize: type === 'diaper' ? extractDiaperSize(t) : null,
    qty: extractQuantity(prod.title),
    isLata: /\b(?:lata|latas)\b/.test(t),
    isBotella: /\b(?:botella|botellas|pet|vidrio)\b/.test(t),
    isZero: /\b(?:zero|sin azucar|sin azucares|light|diet)\b/.test(t),
    isOriginal: /\b(?:original|sabor original|clasica|clasico|comun)\b/.test(t),
    isShampoo: /\b(?:shampoo|champu)\b/.test(t),
    isAcond: /\b(?:acondicionador|enjuague)\b/.test(t),
    isLiquido: /\b(?:liquido|liquida)\b/.test(t),
    isPanBarra: /\b(?:pan|barra|pastilla)\b/.test(t),
    isMayo: t.includes('mayonesa'),
    isMostaza: t.includes('mostaza'),
    isKetchup: t.includes('ketchup'),
    isDesm: t.includes('desmenuzado'),
    isLomito: t.includes('lomito') || t.includes('lomo') || t.includes('trozos') || t.includes('solido') || t.includes('entero'),
    isCocido: t.includes('cocido') || t.includes('saquito') || t.includes('sobre'),
    isSinPalo: t.includes('despalada') || t.includes('sin palo'),
    isDesc: t.includes('descremada') || t.includes('desnatada'),
    isAceite: t.includes('aceite'),
    isNatural: t.includes('natural') || t.includes('agua')
  };
}

// Fast token-set similarity between two pre-tokenized word lists
function calculateTokenSimilarity(words1, wordSet2, len2) {
  const len1 = words1.length;
  if (len1 === 0 || len2 === 0) return 0;

  let common = 0;
  for (let i = 0; i < len1; i++) {
    if (wordSet2.has(words1[i])) common++;
  }

  const dice = (2 * common) / (len1 + len2);
  const minLen = len1 < len2 ? len1 : len2;
  const containment = common / minLen;
  return Math.max(dice, containment * 0.7);
}

function getTokens(str) {
  if (!str) return [];
  return cleanString(str)
    .split(' ')
    .filter(w => w.length >= 2 && !STOPWORDS.has(w));
}

function matchTwoFeatures(f1, f2) {
  const p1 = f1.prod;
  const p2 = f2.prod;

  if (f1.isKit !== f2.isKit) return false;

  // Baby product type isolation: diaper vs wipe vs combo
  if ((f1.type || f2.type) && f1.type !== f2.type) return false;

  // Baby product sub-line matching: triple protección, natural care, etc.
  if (f1.type || f2.type) {
    if (f1.subLine !== f2.subLine) return false;
  } else {
    if (f1.subLine && f2.subLine && f1.subLine !== f2.subLine) return false;
  }

  // Diaper size matching: do not match Talle M with Talle XG
  if (f1.type === 'diaper' || f2.type === 'diaper') {
    if (f1.diaperSize && f2.diaperSize && f1.diaperSize !== f2.diaperSize) return false;
  }

  // Price sanity ratio safeguard (<= 2.2x)
  if (p1.price > 0 && p2.price > 0) {
    const minP = Math.min(p1.price, p2.price);
    const maxP = Math.max(p1.price, p2.price);
    if (minP > 0 && (maxP / minP) > 2.2) return false;
  }

  const q1 = f1.qty;
  const q2 = f2.qty;
  let qtyMatch = false;
  if (q1 && q2) {
    if (q1.standardUnit !== q2.standardUnit) return false;
    if (Math.abs(q1.standardRatio - q2.standardRatio) > 0.05) return false;
    if (q1.isPack !== q2.isPack) return false;
    if (q1.multiplier !== q2.multiplier) return false;
    qtyMatch = true;
  } else if ((q1 && !q2) || (!q1 && q2)) {
    // One product has a specific quantity and the other has none: only match on exact EAN
    if (!p1.ean || !p2.ean || p1.ean !== p2.ean) {
      return false;
    }
    qtyMatch = true;
  }

  // Beverage container type: lata vs botella/pet
  if (f1.isLata && !f1.isBotella && f2.isBotella && !f2.isLata) return false;
  if (f1.isBotella && !f1.isLata && f2.isLata && !f2.isBotella) return false;

  // Soda flavor/version: original vs zero/light
  if (f1.isZero && f2.isOriginal) return false;
  if (f1.isOriginal && f2.isZero) return false;

  // Shampoo vs conditioner
  if (f1.isShampoo && !f1.isAcond && f2.isAcond && !f2.isShampoo) return false;
  if (f1.isAcond && !f1.isShampoo && f2.isShampoo && !f2.isAcond) return false;

  // Soap: liquid vs bar
  if (f1.isLiquido && f2.isPanBarra) return false;
  if (f1.isPanBarra && f2.isLiquido) return false;

  // Condiments: mayonnaise vs mustard vs ketchup
  if (f1.isMayo !== f2.isMayo) return false;
  if (f1.isMostaza !== f2.isMostaza) return false;
  if (f1.isKetchup !== f2.isKetchup) return false;

  // Tuna: desmenuzado vs lomito/trozos/solido
  if (f1.isDesm && !f1.isLomito && f2.isLomito && !f2.isDesm) return false;
  if (f1.isLomito && !f1.isDesm && f2.isDesm && !f2.isLomito) return false;

  // Do not mix mate cocido / saquitos with loose yerba
  if (f1.isCocido !== f2.isCocido) return false;

  // Do not mix despalada (sin palo) with tradicional / suave (con palo)
  if (f1.isSinPalo !== f2.isSinPalo) return false;

  // Do not mix leche descremada with leche entera
  if (f1.isDesc !== f2.isDesc) return false;

  // Tuna: do not mix atun al natural with atun en aceite
  if (f1.isAceite && !f1.isNatural && f2.isNatural && !f2.isAceite) return false;
  if (f1.isNatural && !f1.isAceite && f2.isAceite && !f2.isNatural) return false;

  const b1 = f1.b;
  const b2 = f2.b;
  const brandMatch = (b1 && b2 && (b1.includes(b2) || b2.includes(b1))) ||
                     (b1 && f2.t.includes(b1)) ||
                     (b2 && f1.t.includes(b2)) ||
                     (!b1 && !b2);

  if (!brandMatch) return false;

  const sim = calculateTokenSimilarity(f1.simWords, f2.simWordSet, f2.simWords.length);
  const requiredSim = qtyMatch ? 0.38 : 0.50;
  return sim >= requiredSim;
}

export function matchTwoProducts(p1, p2) {
  return matchTwoFeatures(extractProductFeatures(p1), extractProductFeatures(p2));
}

export function matchProducts(golopolisProducts = [], actualProducts = [], diaProducts = [], query = '') {
  let allProducts = [
    ...golopolisProducts,
    ...actualProducts,
    ...diaProducts
  ];

  const queryTokens = getTokens(query);
  const queryTokenVariations = queryTokens.map(tok => getWordVariations(tok));
  const isBarcodeQuery = /^\d{7,14}$/.test((query || '').trim());

  // If query is provided (and not an EAN barcode), keep products matching at least one query token or its plural/singular variation
  if (queryTokenVariations.length > 0 && !isBarcodeQuery) {
    allProducts = allProducts.filter(p => {
      const fullText = cleanString(`${p.title} ${p.brand || ''} ${p.category || ''}`);
      return queryTokenVariations.some(vars => vars.some(v => fullText.includes(v)));
    });
  }

  // Precompute normalized features once per product
  const featureById = new Map();
  for (let i = 0; i < allProducts.length; i++) {
    const p = allProducts[i];
    if (!featureById.has(p.id)) {
      featureById.set(p.id, extractProductFeatures(p));
    }
  }

  const matchedGroups = [];
  const visited = new Set();

  // First pass: Match by exact EAN / Barcode (when available)
  const eanMap = new Map();
  for (const prod of allProducts) {
    if (prod.ean) {
      if (!eanMap.has(prod.ean)) eanMap.set(prod.ean, []);
      eanMap.get(prod.ean).push(prod);
    }
  }

  for (const [ean, prods] of eanMap.entries()) {
    const storesRepresented = new Set(prods.map(p => p.storeId));
    if (storesRepresented.size > 1) {
      const group = {
        id: `group_ean_${ean}`,
        matchedBy: 'ean',
        ean: ean,
        products: []
      };

      for (const p of prods) {
        if (!visited.has(p.id)) {
          group.products.push(p);
          visited.add(p.id);
        }
      }

      if (group.products.length > 0) {
        matchedGroups.push(group);
      }
    }
  }

  // Second pass A: Merge remaining products into existing groups from Pass 1
  const remaining = allProducts.filter(p => !visited.has(p.id));
  for (const current of remaining) {
    if (visited.has(current.id)) continue;
    const fCurrent = featureById.get(current.id);
    for (const group of matchedGroups) {
      if (group.products.some(p => p.storeId === current.storeId)) continue;
      if (group.products.every(p => matchTwoFeatures(fCurrent, featureById.get(p.id)))) {
        group.products.push(current);
        visited.add(current.id);
        break;
      }
    }
  }

  // Second pass B: Group remaining unvisited products together
  const stillRemaining = allProducts.filter(p => !visited.has(p.id));
  for (let i = 0; i < stillRemaining.length; i++) {
    const current = stillRemaining[i];
    if (visited.has(current.id)) continue;

    const fCurrent = featureById.get(current.id);
    const group = {
      id: `group_text_${current.id}`,
      matchedBy: 'text',
      ean: current.ean,
      products: [current]
    };
    visited.add(current.id);

    const storeBest = new Map();
    for (let j = i + 1; j < stillRemaining.length; j++) {
      const other = stillRemaining[j];
      if (visited.has(other.id)) continue;
      if (other.storeId === current.storeId) continue;

      if (matchTwoFeatures(fCurrent, featureById.get(other.id))) {
        const existing = storeBest.get(other.storeId);
        // Prefer available items; among available items pick the lowest price
        const otherAvail = other.available !== false && other.price > 0;
        const existAvail = existing && existing.available !== false && existing.price > 0;
        if (!existing || (otherAvail && (!existAvail || other.price < existing.price))) {
          storeBest.set(other.storeId, other);
        }
      }
    }

    for (const prod of storeBest.values()) {
      group.products.push(prod);
      visited.add(prod.id);
    }

    matchedGroups.push(group);
  }

  // Build unified comparison cards
  let cards = matchedGroups.map(group => {
    // Determine overall quantity across all items in group
    let qty = null;
    for (const p of group.products) {
      const q = featureById.get(p.id)?.qty || extractQuantity(p.title);
      if (q) {
        qty = q;
        break;
      }
    }

    const mainProduct = group.products[0];
    const brand = group.products.find(p => p.brand)?.brand || mainProduct.brand || '';
    const image = group.products.find(p => p.image)?.image || '';

    // Pick cleanest title among products
    let title = mainProduct.title;
    const goodTitleProd = group.products.find(p => {
      const t = (p.title || '').toLowerCase();
      const b = (brand || '').toLowerCase();
      return b && t.includes(b) && (t.includes('kg') || t.includes('gr') || t.includes('litro') || t.includes('ml') || t.includes('saquito'));
    });
    if (goodTitleProd) {
      title = goodTitleProd.title;
    }

    // Clean trailing duplicate quantity mentions (e.g. "x1Kg x1Kg")
    title = title.replace(/\s+x\d+\s*(?:kg|kgr|g|gr|grs|l|ml)\b/gi, '').trim();

    // Clean all-caps titles if necessary
    if (title === title.toUpperCase() && title.length > 5) {
      title = title.toLowerCase().replace(/(?:^|\s)\S/g, a => a.toUpperCase());
    }

    // Ensure brand is present in title
    if (brand && !title.toLowerCase().includes(brand.toLowerCase())) {
      title = `${title} ${brand}`.trim();
    }

    // Map store prices (only the 3 local supermarkets)
    const prices = {
      golopolis: null,
      actual: null,
      dia: null
    };

    group.products.forEach(p => {
      if (!(p.storeId in prices)) return;
      const isAvail = p.available !== false && p.price > 0;
      const prev = prices[p.storeId];
      const prevAvail = prev && prev.available !== false && prev.price > 0;

      if (!prev || (isAvail && (!prevAvail || p.price < prev.price))) {
        let unitPriceStr = null;
        if (qty && qty.standardRatio > 0 && p.price > 0) {
          const unitPrice = Math.round(p.price / qty.standardRatio);
          unitPriceStr = `$${unitPrice.toLocaleString('es-AR')} / ${qty.standardUnit}`;
        }

        prices[p.storeId] = {
          productId: p.id,
          store: p.store,
          branch: p.branch,
          title: p.title,
          price: p.price,
          originalPrice: p.originalPrice,
          discountPercent: p.discountPercent,
          promotionText: p.promotionText,
          unitPriceText: unitPriceStr,
          available: p.available,
          url: p.url,
          image: p.image
        };
      }
    });

    // Guardrail: Remove any outlier store price that exceeds 2.2x the lowest price
    let validEntries = Object.entries(prices).filter(([_, info]) => info && info.price > 0 && info.available !== false);
    validEntries.sort((a, b) => a[1].price - b[1].price);

    if (validEntries.length > 1) {
      const minBase = validEntries[0][1].price;
      for (const [storeId, info] of Object.entries(prices)) {
        if (info && info.price > minBase * 2.2) {
          prices[storeId] = null;
        }
      }
      validEntries = Object.entries(prices).filter(([_, info]) => info && info.price > 0 && info.available !== false);
      validEntries.sort((a, b) => a[1].price - b[1].price);
    }

    const minPrice = validEntries.length > 0 ? validEntries[0][1].price : 0;
    const maxPrice = validEntries.length > 0 ? validEntries[validEntries.length - 1][1].price : 0;
    const cheapestStoreId = validEntries.length > 0 ? validEntries[0][0] : null;
    const diffAmount = maxPrice - minPrice;
    const diffPercent = minPrice > 0 ? Math.round((diffAmount / minPrice) * 100) : 0;
    const minUnitPrice = (qty && qty.standardRatio > 0 && minPrice > 0) ? (minPrice / qty.standardRatio) : null;

    // Calculate relevance score using plural/singular variations
    let relevanceScore = 0;
    if (queryTokenVariations.length > 0) {
      const cardText = cleanString(`${title} ${brand}`);
      for (let k = 0; k < queryTokenVariations.length; k++) {
        if (queryTokenVariations[k].some(v => cardText.includes(v))) {
          relevanceScore++;
        }
      }
    }

    const titleWords = cleanString(title).split(' ').filter(w => w.length > 2);

    return {
      id: group.id,
      title: title,
      brand: brand,
      image: image,
      ean: group.ean,
      quantityInfo: formatQuantityBadge(qty),
      prices: prices,
      storeCount: validEntries.length,
      cheapestStore: cheapestStoreId,
      minPrice: minPrice,
      maxPrice: maxPrice,
      diffAmount: Math.round(diffAmount * 100) / 100,
      diffPercent: diffPercent,
      relevanceScore: relevanceScore,
      cheaperAlternatives: [],
      _meta: {
        titleWords,
        titleWordSet: new Set(titleWords),
        standardUnit: qty ? qty.standardUnit : null,
        minUnitPrice
      }
    };
  });

  // Filter out any card that has zero available stores
  cards = cards.filter(card => card.storeCount > 0);

  // Calculate cheaper alternatives comparing unit prices when quantities are known
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (card.minPrice <= 0) continue;

    const candidates = [];
    for (let j = 0; j < cards.length; j++) {
      if (i === j) continue;
      const other = cards[j];
      if (other.minPrice <= 0 || other.minPrice >= card.minPrice) continue;

      // Prevent suggesting a smaller pack that is actually more expensive per kg/L/ud
      const cUnit = card._meta.standardUnit;
      const oUnit = other._meta.standardUnit;
      if (cUnit && oUnit) {
        if (cUnit !== oUnit) continue;
        if (card._meta.minUnitPrice && other._meta.minUnitPrice && other._meta.minUnitPrice >= card._meta.minUnitPrice * 0.98) {
          continue;
        }
      }

      const sim = calculateTokenSimilarity(card._meta.titleWords, other._meta.titleWordSet, other._meta.titleWords.length);
      if (sim >= 0.3) {
        candidates.push(other);
      }
    }

    candidates.sort((a, b) => {
      if (a._meta.minUnitPrice && b._meta.minUnitPrice) {
        return a._meta.minUnitPrice - b._meta.minUnitPrice;
      }
      return a.minPrice - b.minPrice;
    });

    card.cheaperAlternatives = candidates.slice(0, 2).map(c => ({
      id: c.id,
      title: c.title,
      brand: c.brand,
      minPrice: c.minPrice,
      cheapestStore: c.cheapestStore,
      savingAmount: Math.round((card.minPrice - c.minPrice) * 100) / 100
    }));
  }

  // Strip internal _meta before returning
  for (let i = 0; i < cards.length; i++) {
    delete cards[i]._meta;
  }

  // Sort cards:
  // 1. Higher relevance score (matches more search tokens)
  // 2. More stores compared (best side-by-side comparison)
  // 3. Largest saving difference percentage
  // 4. Lowest minimum price
  cards.sort((a, b) => {
    if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
    if (b.storeCount !== a.storeCount) return b.storeCount - a.storeCount;
    if (b.diffPercent !== a.diffPercent) return b.diffPercent - a.diffPercent;
    return a.minPrice - b.minPrice;
  });

  return {
    cards,
    totalCards: cards.length,
    counts: {
      golopolis: golopolisProducts.length,
      actual: actualProducts.length,
      dia: diaProducts.length
    }
  };
}
