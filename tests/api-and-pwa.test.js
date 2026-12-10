import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import app from '../server.js';
import { verifyLiveSamplePrice } from '../scripts/validate-catalogs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

describe('PWA and static asset integrity', () => {
  it('every asset listed in public/sw.js ASSETS_TO_CACHE exists in public/', () => {
    const swContent = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    const match = swContent.match(/ASSETS_TO_CACHE\s*=\s*\[([\s\S]*?)\]/);
    assert.ok(match, 'ASSETS_TO_CACHE array should exist in sw.js');

    const paths = [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
    assert.ok(paths.length > 0);

    for (const assetPath of paths) {
      if (assetPath === '/') {
        assert.ok(fs.existsSync(path.join(ROOT, 'public', 'index.html')), 'public/index.html must exist');
      } else {
        const diskPath = path.join(ROOT, 'public', assetPath.replace(/^\//, ''));
        assert.ok(fs.existsSync(diskPath), `Missing SW cached asset on disk: ${assetPath}`);
      }
      assert.equal(assetPath.includes('mercadolibre'), false, 'SW should not cache Mercado Libre assets');
    }
  });

  it('every logo in public/app.js STORE_CONFIG exists on disk and MELI is removed', () => {
    const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const logoMatches = [...appJs.matchAll(/logo:\s*'(\/logos\/[^']+)'/g)].map(m => m[1]);
    assert.ok(logoMatches.length >= 3);

    for (const logoPath of logoMatches) {
      const diskPath = path.join(ROOT, 'public', logoPath.replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing logo referenced in app.js: ${logoPath}`);
    }

    assert.equal(appJs.includes('mercadolibre'), false, 'app.js should not reference mercadolibre');
    assert.equal(appJs.includes('fetchMeliBackground'), false, 'fetchMeliBackground should be removed');
  });
});

describe('validate-catalogs price verification helper', () => {
  it('detects exact match, mismatch, missing item, and invalid price', () => {
    assert.equal(verifyLiveSamplePrice(1500, { price: 1500 }).status, 'VERIFIED_MATCH');
    assert.equal(verifyLiveSamplePrice('1500.00', { price: 1500 }).status, 'VERIFIED_MATCH');
    assert.equal(verifyLiveSamplePrice(1850, { price: 1500 }).status, 'PRICE_MISMATCH');
    assert.equal(verifyLiveSamplePrice(1500, undefined).status, 'MISSING_IN_CATALOG');
    assert.equal(verifyLiveSamplePrice(0, { price: 1500 }).status, 'INVALID_PRICE');
  });
});

describe('Express API integration', () => {
  let server;
  let baseUrl;

  before(async () => {
    await new Promise(resolve => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  it('GET /api/health returns 3 local stores without MELI', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, 'ok');
    assert.equal(data.stores.length, 3);
    assert.equal(data.stores.some(s => /mercado\s*libre|meli/i.test(s.name)), false);
  });

  it('GET /api/info returns catalog metadata', async () => {
    const res = await fetch(`${baseUrl}/api/info`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(data.formattedDate);
  });

  it('GET /api/search rejects short query with 400', async () => {
    const res = await fetch(`${baseUrl}/api/search?q=a`);
    assert.equal(res.status, 400);
  });

  it('GET /api/search?q=aceites returns matched local cards and caches response', async () => {
    const res1 = await fetch(`${baseUrl}/api/search?q=aceites`);
    assert.equal(res1.status, 200);
    const data1 = await res1.json();

    assert.ok(data1.totalCards > 0, 'Plural query "aceites" should return cards');
    assert.equal('mercadolibre' in data1.counts, false);
    assert.equal('mercadolibre' in data1.stores, false);
    assert.equal('meliPending' in data1, false);
    for (const card of data1.cards) {
      assert.equal('mercadolibre' in card.prices, false);
    }

    const res2 = await fetch(`${baseUrl}/api/search?q=aceites`);
    const data2 = await res2.json();
    assert.equal(data2.fromCache, true);
  });

  it('GET /api/search/meli is removed (404)', async () => {
    const res = await fetch(`${baseUrl}/api/search/meli?q=yerba`);
    assert.equal(res.status, 404);
  });
});
