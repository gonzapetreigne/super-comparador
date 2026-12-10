import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const OUTPUT_FILE = path.join(DATA_DIR, 'actual.json');

const MAX_RETRIES = 3;

async function fetchPageWithRetry(page) {
  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await fetch('https://actualonline.com.ar/api/products/10', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          'Accept': 'application/json'
        },
        body: JSON.stringify({
          page: page,
          tags: [],
          categoria: 0,
          search: '',
          sortBy: ''
        }),
        signal: AbortSignal.timeout(8000)
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      return Array.isArray(data.products) ? data.products : [];
    } catch (err) {
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        const delayMs = 600 * attempt;
        console.warn(`[Actual Updater] Reintento ${attempt}/${MAX_RETRIES} en página ${page} (${err.message}), esperando ${delayMs}ms...`);
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr;
}

export async function updateActualCatalog() {
  console.log('[Actual Updater] Iniciando actualización del catálogo de Supermercado Actual (Las Flores)...');
  const startTime = Date.now();

  let previousCount = 0;
  if (fs.existsSync(OUTPUT_FILE)) {
    try {
      const prev = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
      if (Array.isArray(prev)) previousCount = prev.length;
    } catch (e) {}
  }

  const allProducts = [];
  const seenIds = new Set();
  let page = 0;
  let abortedByError = false;

  while (true) {
    let products;
    try {
      products = await fetchPageWithRetry(page);
    } catch (err) {
      console.error(`[Actual Updater] Falló página ${page} tras ${MAX_RETRIES} intentos:`, err.message);
      abortedByError = true;
      break;
    }

    if (products.length === 0) {
      break;
    }

    for (const p of products) {
      const id = `act_${p.id}`;
      if (!seenIds.has(id)) {
        seenIds.add(id);

        const price = typeof p.price === 'number' ? p.price : parseFloat(p.price) || 0;
        const originalPrice = (p.price0 && parseFloat(p.price0) > price)
          ? parseFloat(p.price0)
          : (p.old_price ? parseFloat(p.old_price) : null);
        const discount = p.discount
          ? parseFloat(p.discount)
          : (originalPrice ? Math.round(((originalPrice - price) / originalPrice) * 100) : null);

        // Image
        let image = '';
        if (Array.isArray(p.images) && p.images.length > 0 && p.images[0].src) {
          image = p.images[0].src;
        } else if (p.image) {
          image = p.image.startsWith('http') ? p.image : `https://actualonline.com.ar/${p.image.replace(/^\//, '')}`;
        }

        // Brand
        const brand = (p.brand || '').trim();

        // Title & measure
        const rawTitle = (p.title || p.name || p.longDescription || '').trim().replace(/\s+/g, ' ');
        let fullTitle = rawTitle;
        if (brand && !fullTitle.toLowerCase().includes(brand.toLowerCase())) {
          fullTitle = `${fullTitle} ${brand}`;
        }

        // Barcode / EAN
        let ean = null;
        if (p.barCode && String(p.barCode).length >= 7) {
          ean = String(p.barCode).trim();
        } else if (p.alternativo_1 && String(p.alternativo_1).length >= 7) {
          ean = String(p.alternativo_1).trim();
        } else if (p.barcode && String(p.barcode).length >= 7) {
          ean = String(p.barcode).trim();
        } else if (p.ean && String(p.ean).length >= 7) {
          ean = String(p.ean).trim();
        }

        const category = (p.category || p.category_name || p.type || '').trim();
        const isAvailable = (p.stock === undefined || p.stock === null || p.stock > 0 || p.habilitado === 2 || p.habilitado === 1) && price > 0;
        const urlProd = p.slug
          ? `https://actualonline.com.ar/producto/${p.slug}`
          : `https://actualonline.com.ar/inicio?search=${encodeURIComponent(rawTitle || brand)}`;

        allProducts.push({
          id: id,
          store: 'Actual',
          storeId: 'actual',
          branch: 'Las Flores',
          title: fullTitle,
          brand: brand,
          category: category,
          price: Math.round(price * 100) / 100,
          originalPrice: originalPrice ? Math.round(originalPrice * 100) / 100 : null,
          discountPercent: discount ? Math.round(discount) : null,
          ean: ean,
          image: image,
          available: isAvailable,
          url: urlProd
        });
      }
    }

    console.log(`[Actual Updater] Página ${page + 1}: +${products.length} productos (Total acumulado: ${allProducts.length})`);
    page++;

    await new Promise(r => setTimeout(r, 100));
  }

  // Safeguard: never overwrite existing catalog with a truncated partial scrape
  const minSafeCount = previousCount >= 500 ? Math.floor(previousCount * 0.7) : 1;
  if (abortedByError && allProducts.length < minSafeCount) {
    throw new Error(`Descarga incompleta de Actual (${allProducts.length} vs ${previousCount} previos). Se conserva el catálogo anterior.`);
  }

  if (allProducts.length > 0 && allProducts.length >= minSafeCount) {
    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(allProducts, null, 2), 'utf8');
    console.log(`[Actual Updater] Catálogo guardado en data/actual.json (${allProducts.length} productos en ${(Date.now() - startTime) / 1000}s).`);
    return allProducts.length;
  }

  throw new Error(`Cantidad insuficiente de productos en Actual (${allProducts.length}, mínimo esperado ${minSafeCount}). Se conserva el archivo anterior.`);
}

if (process.argv[1] && process.argv[1].endsWith('update-actual.js')) {
  updateActualCatalog()
    .then(count => {
      console.log(`Actualización finalizada. Total: ${count}`);
      process.exit(0);
    })
    .catch(err => {
      console.error(`Error en actualización de Actual:`, err);
      process.exit(1);
    });
}
