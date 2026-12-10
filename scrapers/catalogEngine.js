import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STOP_WORDS = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'con', 'sin', 'en',
  'para', 'por', 'y', 'o', 'al', 'x', 'gr', 'grs', 'g', 'kg', 'ml', 'cc', 'l', 'lt', 'lts'
]);

let cachedGolopolis = null;
let cachedActual = null;

// Pre-normalized index cache keyed by catalog array reference (avoids re-normalizing on every search)
const catalogIndexCache = new WeakMap();

function resolveDataPath(filename) {
  const possiblePaths = [
    path.join(process.cwd(), 'data', filename),
    path.resolve(__dirname, '../data', filename),
    path.join('/var/task', 'data', filename)
  ];

  for (const p of possiblePaths) {
    try {
      if (fs.existsSync(p)) return p;
    } catch (e) {
      // Ignore
    }
  }
  return path.join(process.cwd(), 'data', filename);
}

export function cleanNorm(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildCatalogIndex(catalog) {
  const eanMap = new Map();
  const entries = new Array(catalog.length);

  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];
    const titleNorm = cleanNorm(item.title);
    const brandNorm = cleanNorm(item.brand);
    const catNorm = cleanNorm(item.category);

    const titleTokens = new Set(titleNorm ? titleNorm.split(' ') : []);
    const brandTokens = new Set(brandNorm ? brandNorm.split(' ') : []);
    const catTokens = new Set(catNorm ? catNorm.split(' ') : []);

    if (item.ean) {
      const eanKey = String(item.ean).trim();
      if (!eanMap.has(eanKey)) eanMap.set(eanKey, []);
      eanMap.get(eanKey).push(item);
    }

    entries[i] = {
      item,
      titleNorm,
      brandNorm,
      catNorm,
      titleTokens,
      brandTokens,
      catTokens
    };
  }

  return { entries, eanMap };
}

function getCatalogIndex(catalog) {
  let index = catalogIndexCache.get(catalog);
  if (!index) {
    index = buildCatalogIndex(catalog);
    catalogIndexCache.set(catalog, index);
  }
  return index;
}

export function loadGolopolisCatalog() {
  if (cachedGolopolis && cachedGolopolis.length > 0) return cachedGolopolis;
  try {
    const filePath = resolveDataPath('golopolis.json');
    if (fs.existsSync(filePath)) {
      cachedGolopolis = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      getCatalogIndex(cachedGolopolis);
      console.log(`[Catalog Engine] Golópolis catálogo cargado e indexado: ${cachedGolopolis.length} productos.`);
      return cachedGolopolis;
    }
  } catch (err) {
    console.error('[Catalog Engine] Error cargando data/golopolis.json:', err.message);
  }
  return [];
}

export function loadActualCatalog() {
  if (cachedActual && cachedActual.length > 0) return cachedActual;
  try {
    const filePath = resolveDataPath('actual.json');
    if (fs.existsSync(filePath)) {
      cachedActual = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      getCatalogIndex(cachedActual);
      console.log(`[Catalog Engine] Actual catálogo cargado e indexado: ${cachedActual.length} productos.`);
      return cachedActual;
    }
  } catch (err) {
    console.error('[Catalog Engine] Error cargando data/actual.json:', err.message);
  }
  return [];
}

export function reloadCatalogs() {
  cachedGolopolis = null;
  cachedActual = null;
  loadGolopolisCatalog();
  loadActualCatalog();
}

export function getWordVariations(w) {
  const set = new Set([w]);
  if (w.endsWith('ces') && w.length > 4) {
    set.add(w.slice(0, -3) + 'z'); // e.g. arroces -> arroz, nueces -> nuez
  }
  if (w.endsWith('es') && w.length > 4) {
    set.add(w.slice(0, -2)); // e.g. atunes -> atun, limones -> limon
    set.add(w.slice(0, -1)); // e.g. aceites -> aceite
  } else if (w.endsWith('s') && w.length > 3) {
    set.add(w.slice(0, -1)); // e.g. galletitas -> galletita, fideos -> fideo
  } else {
    set.add(w + 's');
    set.add(w + 'es');
    if (w.endsWith('z') && w.length > 3) {
      set.add(w.slice(0, -1) + 'ces'); // e.g. arroz -> arroces
    }
  }
  return Array.from(set);
}

export function searchInCatalog(catalog, query, maxResults = 40) {
  if (!catalog || !Array.isArray(catalog) || catalog.length === 0) return [];
  const rawClean = cleanNorm(query);
  if (!rawClean) return [];

  const { entries, eanMap } = getCatalogIndex(catalog);

  // 1. Direct barcode / EAN search (O(1))
  const trimmed = query.trim();
  if (/^\d{7,14}$/.test(trimmed)) {
    const eanMatches = eanMap.get(trimmed);
    if (eanMatches && eanMatches.length > 0) return eanMatches;
  }

  const rawWords = rawClean.split(' ').filter(w => w.length > 0);
  const words = rawWords.filter(w => w.length > 1 && !STOP_WORDS.has(w));
  const finalWords = words.length > 0 ? words : rawWords;
  if (finalWords.length === 0) return [];

  const wordGroups = finalWords.map(w => ({
    original: w,
    variations: getWordVariations(w)
  }));
  const firstWord = wordGroups[0].original;
  const wordGroupCount = wordGroups.length;

  const scored = [];

  for (let i = 0; i < entries.length; i++) {
    const { item, titleNorm, brandNorm, catNorm, titleTokens, brandTokens, catTokens } = entries[i];

    let matchedWordCount = 0;
    let score = 0;

    for (let g = 0; g < wordGroupCount; g++) {
      const variations = wordGroups[g].variations;
      let wordMatched = false;

      // Exact token match in title
      for (let v = 0; v < variations.length; v++) {
        if (titleTokens.has(variations[v])) {
          score += 35;
          wordMatched = true;
          break;
        }
      }

      // Exact token match in brand
      if (!wordMatched) {
        for (let v = 0; v < variations.length; v++) {
          if (brandTokens.has(variations[v])) {
            score += 25;
            wordMatched = true;
            break;
          }
        }
      }

      // Exact token match in category
      if (!wordMatched) {
        for (let v = 0; v < variations.length; v++) {
          if (catTokens.has(variations[v])) {
            score += 20;
            wordMatched = true;
            break;
          }
        }
      }

      // Substring match
      if (!wordMatched) {
        for (let v = 0; v < variations.length; v++) {
          const term = variations[v];
          if (titleNorm.includes(term)) {
            score += 15;
            wordMatched = true;
            break;
          } else if (brandNorm.includes(term)) {
            score += 10;
            wordMatched = true;
            break;
          } else if (catNorm.includes(term)) {
            score += 8;
            wordMatched = true;
            break;
          }
        }
      }

      if (wordMatched) {
        matchedWordCount++;
      }
    }

    if (matchedWordCount === 0) continue;

    // Phrase match bonus
    if (titleNorm.includes(rawClean)) {
      score += 60;
    }

    // All words matched bonus
    if (matchedWordCount === wordGroupCount) {
      score += 100;
    }

    // Title starts with first word
    if (titleNorm.startsWith(firstWord)) {
      score += 25;
    }

    scored.push({ item, score, matchedWordCount });
  }

  // Prioritize candidates that match ALL query words if any exist
  const allMatched = scored.filter(s => s.matchedWordCount === wordGroupCount);
  const candidates = allMatched.length > 0 ? allMatched : scored;

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, maxResults).map(c => c.item);
}
