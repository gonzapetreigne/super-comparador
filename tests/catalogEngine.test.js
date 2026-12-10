import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanNorm,
  getWordVariations,
  searchInCatalog,
  loadGolopolisCatalog,
  loadActualCatalog
} from '../scrapers/catalogEngine.js';

describe('catalogEngine', () => {
  it('normalizes accents, punctuation, and extra whitespace', () => {
    assert.equal(cleanNorm('  Azúcar   Ledesma 1Kg! '), 'azucar ledesma 1kg');
    assert.equal(cleanNorm('Pañales Huggies®'), 'panales huggies');
  });

  it('generates Spanish singular/plural variations including -es and -ces/-z', () => {
    assert.ok(getWordVariations('aceites').includes('aceite'));
    assert.ok(getWordVariations('atunes').includes('atun'));
    assert.ok(getWordVariations('galletitas').includes('galletita'));
    assert.ok(getWordVariations('fideos').includes('fideo'));
    assert.ok(getWordVariations('arroces').includes('arroz'));
    assert.ok(getWordVariations('arroz').includes('arroces'));
  });

  it('supports O(1) exact EAN barcode lookup', () => {
    const sampleCatalog = [
      { id: '1', title: 'Aceite Natura 900ml', brand: 'Natura', category: 'Aceites', ean: '7790272001001' },
      { id: '2', title: 'Yerba Playadito 1kg', brand: 'Playadito', category: 'Yerbas', ean: '7793704000102' }
    ];
    const matches = searchInCatalog(sampleCatalog, '7793704000102');
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, '2');
  });

  it('searches real local catalogs rapidly using precomputed index', () => {
    const golo = loadGolopolisCatalog();
    const actual = loadActualCatalog();
    assert.ok(golo.length > 0, 'Golópolis catalog should be loaded');
    assert.ok(actual.length > 0, 'Actual catalog should be loaded');

    // Warm index already built on load; measure search latency
    const queries = ['aceites', 'atunes', 'yerba', 'leche', 'fideos', 'galletitas', 'arroz'];
    for (const q of queries) {
      const t0 = performance.now();
      const g = searchInCatalog(golo, q);
      const a = searchInCatalog(actual, q);
      const ms = performance.now() - t0;

      assert.ok(g.length > 0 || a.length > 0, `Expected results for "${q}"`);
      assert.ok(ms < 25, `Search for "${q}" took ${ms.toFixed(1)}ms (expected <25ms)`);
    }
  });
});
