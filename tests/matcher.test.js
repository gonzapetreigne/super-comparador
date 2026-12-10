import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractQuantity, matchTwoProducts, matchProducts } from '../scrapers/matcher.js';
import { searchInCatalog, loadGolopolisCatalog, loadActualCatalog } from '../scrapers/catalogEngine.js';

describe('matcher - extractQuantity', () => {
  it('extracts Golópolis shorthand x1K / x2.9K / x5K kilograms properly', () => {
    const q1 = extractQuantity('ARROZ AMANDA LARGO FINO x1K');
    assert.deepEqual({ value: q1.value, unit: q1.unit, standardUnit: q1.standardUnit }, { value: 1, unit: 'kg', standardUnit: 'kg' });

    const q2 = extractQuantity('MAYONESA HELLMANNS x2,9K');
    assert.deepEqual({ value: q2.value, unit: q2.unit, standardUnit: q2.standardUnit }, { value: 2.9, unit: 'kg', standardUnit: 'kg' });

    const q3 = extractQuantity('ARROZ GALLO CARNAROLI x5K');
    assert.deepEqual({ value: q3.value, unit: q3.unit, standardUnit: 'kg', standardRatio: q3.standardRatio }, { value: 5, unit: 'kg', standardUnit: 'kg', standardRatio: 5 });
  });

  it('extracts grams, ml, liters, fractions, and unit counts', () => {
    assert.equal(extractQuantity('Yerba Playadito 500gr').standardRatio, 0.5);
    assert.equal(extractQuantity('Aceite Natura 900 ml').standardRatio, 0.9);
    assert.equal(extractQuantity('Coca Cola 1,5L').standardRatio, 1.5);
    assert.equal(extractQuantity('Yerba 1/2 kg').standardRatio, 0.5);
    assert.equal(extractQuantity('Te Taragui 25 saquitos').value, 25);
  });
});

describe('matcher - matchTwoProducts rules', () => {
  it('separates lata vs botella containers (regression test for dead-code bug)', () => {
    const lata = { id: 'g1', storeId: 'golopolis', title: 'Cerveza Quilmes Lata 473ml', brand: 'Quilmes', price: 1500 };
    const botella = { id: 'a1', storeId: 'actual', title: 'Cerveza Quilmes Botella 473ml', brand: 'Quilmes', price: 1600 };
    const lata2 = { id: 'a2', storeId: 'actual', title: 'Cerveza Quilmes Lata 473 ml', brand: 'Quilmes', price: 1550 };

    assert.equal(matchTwoProducts(lata, botella), false);
    assert.equal(matchTwoProducts(botella, lata), false);
    assert.equal(matchTwoProducts(lata, lata2), true);
  });

  it('matches x1K Golópolis product with 1 KG Actual product', () => {
    const golo = { id: 'g1', storeId: 'golopolis', title: 'ARROZ LARGO FINO GALLO x1K', brand: 'GALLO', price: 2200 };
    const actual = { id: 'a1', storeId: 'actual', title: 'Arroz Largo Fino Gallo 1 kg', brand: 'Gallo', price: 2400 };
    assert.equal(matchTwoProducts(golo, actual), true);
  });

  it('keeps incompatible variants separated (zero vs original, descremada vs entera, aceite vs natural)', () => {
    assert.equal(matchTwoProducts(
      { id: '1', storeId: 'golopolis', title: 'Coca Cola Original 2.25L', brand: 'Coca Cola', price: 3200 },
      { id: '2', storeId: 'actual', title: 'Coca Cola Zero Sin Azucar 2.25L', brand: 'Coca Cola', price: 3200 }
    ), false);

    assert.equal(matchTwoProducts(
      { id: '3', storeId: 'golopolis', title: 'Leche La Serenisima Entera 1L', brand: 'La Serenisima', price: 1800 },
      { id: '4', storeId: 'actual', title: 'Leche La Serenisima Descremada 1L', brand: 'La Serenisima', price: 1800 }
    ), false);

    assert.equal(matchTwoProducts(
      { id: '5', storeId: 'golopolis', title: 'Atun La Campagnola en Aceite 170g', brand: 'La Campagnola', price: 3500 },
      { id: '6', storeId: 'actual', title: 'Atun La Campagnola al Natural 170g', brand: 'La Campagnola', price: 3500 }
    ), false);
  });
});

describe('matcher - matchProducts regressions & performance', () => {
  it('returns cards for plural queries like "aceites" and "atunes" (regression test)', () => {
    const golo = loadGolopolisCatalog();
    const actual = loadActualCatalog();

    // Warm up JIT + ICU locale formatting before measuring latency
    matchProducts(searchInCatalog(golo, 'arroz'), searchInCatalog(actual, 'arroz'), [], 'arroz');

    for (const q of ['aceites', 'atunes', 'fideos', 'galletitas', 'yerbas']) {
      const g = searchInCatalog(golo, q);
      const a = searchInCatalog(actual, q);
      const t0 = performance.now();
      const result = matchProducts(g, a, [], q);
      const elapsed = performance.now() - t0;

      assert.ok(result.totalCards > 0, `Expected matched cards for plural query "${q}", got 0`);
      assert.ok(elapsed < 50, `matchProducts for "${q}" took ${elapsed.toFixed(1)}ms (expected <50ms)`);

      // Verify Mercado Libre is completely absent
      assert.equal('mercadolibre' in result.counts, false);
      for (const card of result.cards) {
        assert.equal('mercadolibre' in card.prices, false);
      }
    }
  });

  it('does not let an unavailable cheaper product hide an available product in the same store', () => {
    const golo = [
      { id: 'g_unavail', store: 'Golópolis', storeId: 'golopolis', branch: 'Las Flores', title: 'Yerba Playadito 1kg', brand: 'Playadito', price: 1000, available: false, ean: '7793704000102' },
      { id: 'g_avail', store: 'Golópolis', storeId: 'golopolis', branch: 'Las Flores', title: 'Yerba Playadito 1kg', brand: 'Playadito', price: 4200, available: true, ean: '7793704000102' }
    ];
    const actual = [
      { id: 'a_avail', store: 'Actual', storeId: 'actual', branch: 'Las Flores', title: 'Yerba Mate Playadito 1 kg', brand: 'Playadito', price: 4500, available: true, ean: '7793704000102' }
    ];

    const res = matchProducts(golo, actual, [], 'yerba playadito');
    assert.equal(res.totalCards, 1);
    assert.equal(res.cards[0].prices.golopolis.price, 4200);
    assert.equal(res.cards[0].prices.golopolis.available, true);
    assert.equal(res.cards[0].cheapestStore, 'golopolis');
  });

  it('compares unit prices for cheaperAlternatives (does not recommend costlier-per-kg small pack)', () => {
    const golo = [
      { id: 'g1', store: 'Golópolis', storeId: 'golopolis', branch: 'Las Flores', title: 'Yerba Mate Taragui 1kg', brand: 'Taragui', price: 4000, available: true },
      { id: 'g2', store: 'Golópolis', storeId: 'golopolis', branch: 'Las Flores', title: 'Yerba Mate Taragui 250g', brand: 'Taragui', price: 1500, available: true }, // $6000/kg -> more expensive per kg!
      { id: 'g3', store: 'Golópolis', storeId: 'golopolis', branch: 'Las Flores', title: 'Yerba Mate Amanda 1kg', brand: 'Amanda', price: 3200, available: true } // $3200/kg -> genuinely cheaper!
    ];

    const res = matchProducts(golo, [], [], 'yerba mate');
    const taragui1kg = res.cards.find(c => c.title.toLowerCase().includes('taragui') && c.quantityInfo === '1 kg');
    assert.ok(taragui1kg, 'Taragui 1kg card should exist');
    const altTitles = taragui1kg.cheaperAlternatives.map(a => a.title.toLowerCase());
    assert.equal(altTitles.some(t => t.includes('250')), false, 'Should NOT suggest 250g pack ($6000/kg) as cheaper than 1kg ($4000/kg)');
    assert.equal(altTitles.some(t => t.includes('amanda')), true, 'Should suggest Amanda 1kg ($3200/kg) as genuinely cheaper');
  });
});
