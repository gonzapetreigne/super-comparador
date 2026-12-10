import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

import { updateActualCatalog } from './update-actual.js';
import { updateGolopolisCatalog } from './update-golopolis.js';
import { validateAndAuditCatalogs } from './validate-catalogs.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '../data');
const INFO_FILE = path.join(DATA_DIR, 'catalog-info.json');

function getFormattedSpanishDate(d = new Date()) {
  const months = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
  ];
  return `${d.getDate()} de ${months[d.getMonth()]} de ${d.getFullYear()}`;
}

export async function runWeeklyUpdatePipeline() {
  console.log('====================================================');
  console.log(`[AUTO-UPDATE PIPELINE] INICIANDO ACTUALIZACIÓN DE SUPERMERCADOS LOCALES`);
  console.log(`Fecha: ${new Date().toISOString()} (${getFormattedSpanishDate()})`);
  console.log('====================================================\n');

  const startTime = Date.now();

  let prevInfo = {};
  if (fs.existsSync(INFO_FILE)) {
    try {
      prevInfo = JSON.parse(fs.readFileSync(INFO_FILE, 'utf8'));
    } catch (e) {}
  }
  const existingActualCount = prevInfo.totalProducts?.actual || 0;
  const existingGoloCount = prevInfo.totalProducts?.golopolis || 0;

  const results = {
    actual: 0,
    golopolis: 0,
    errors: []
  };

  // 1. Actualizar Supermercado Actual
  try {
    console.log('\n--- PASO 1/3: Actualizando Supermercado Actual ---');
    results.actual = await updateActualCatalog();
    console.log(`✓ Supermercado Actual finalizado: ${results.actual} productos.`);
  } catch (err) {
    console.error('✗ Error actualizando Actual:', err.message);
    results.errors.push(`Actual: ${err.message}`);
  }

  // 2. Actualizar Supermercado Golópolis
  try {
    console.log('\n--- PASO 2/3: Actualizando Golópolis ---');
    results.golopolis = await updateGolopolisCatalog();
    console.log(`✓ Golópolis finalizado: ${results.golopolis} productos.`);
  } catch (err) {
    console.error('✗ Error actualizando Golópolis:', err.message);
    results.errors.push(`Golópolis: ${err.message}`);
  }

  // Si ambos fallaron completamente, abortar sin falsificar fecha de actualización
  if (results.actual === 0 && results.golopolis === 0) {
    throw new Error(`Fallo total en actualización de catálogos: ${results.errors.join(' | ')}`);
  }

  // 3. Auditoría y Validación en vivo
  console.log('\n--- PASO 3/3: Auditoría y Validación de Precios contra la Web ---');
  let auditReport = null;
  try {
    const previousCounts = {
      actual: existingActualCount,
      golopolis: existingGoloCount
    };
    auditReport = await validateAndAuditCatalogs(previousCounts);
    console.log(`✓ Auditoría finalizada (estado: ${auditReport.status}).`);
  } catch (auditErr) {
    console.warn('⚠ Advertencia durante la auditoría:', auditErr.message);
  }

  // 4. Actualizar metadata de fecha y auditoría
  const now = new Date();
  const formattedDate = getFormattedSpanishDate(now);
  const displayDate = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  const infoData = {
    lastUpdated: now.toISOString(),
    formattedDate: formattedDate,
    displayDate: displayDate,
    totalProducts: {
      actual: results.actual || existingActualCount,
      golopolis: results.golopolis || existingGoloCount
    },
    validation: auditReport ? {
      status: auditReport.status,
      checkedAt: auditReport.checkedAt,
      newProductsAdded: auditReport.newProducts,
      liveVerification: auditReport.liveVerification
    } : {
      status: 'WARNING',
      checkedAt: now.toISOString()
    }
  };
  fs.writeFileSync(INFO_FILE, JSON.stringify(infoData, null, 2), 'utf8');
  console.log(`\n✓ Fecha y reporte de validación guardados en data/catalog-info.json`);

  // 5. Commit y Push a GitHub para auto-deploy en Vercel (evitando despliegues duplicados)
  try {
    console.log('\n--- PUBLICACIÓN: Sincronizando cambios con GitHub y Vercel ---');
    const projectRoot = path.resolve(__dirname, '..');

    execSync('git add data/actual.json data/golopolis.json data/catalog-info.json', { cwd: projectRoot, stdio: 'inherit' });

    const status = execSync('git status --porcelain data/', { cwd: projectRoot, encoding: 'utf8' });
    if (status.trim().length > 0) {
      const commitMsg = `chore(data): auto-update supermarket catalogs (${formattedDate})`;
      execSync(`git commit -m "${commitMsg}"`, { cwd: projectRoot, stdio: 'inherit' });
      execSync('git push origin main', { cwd: projectRoot, stdio: 'inherit' });
      console.log('✓ Cambios enviados a GitHub.');

      // Disparar un solo mecanismo explícito de deploy si está configurado
      if (process.env.VERCEL_DEPLOY_HOOK) {
        try {
          console.log('Disparando Vercel Deploy Hook...');
          await fetch(process.env.VERCEL_DEPLOY_HOOK, { method: 'POST' });
          console.log('✓ Vercel Deploy Hook disparado con éxito.');
        } catch (hErr) {
          console.warn('Advertencia en Vercel Deploy Hook:', hErr.message);
        }
      } else if (process.env.VERCEL_TOKEN) {
        try {
          console.log('Publicando directamente en Vercel producción...');
          execSync(`npx vercel deploy --prod --yes --token="${process.env.VERCEL_TOKEN}"`, { cwd: projectRoot, stdio: 'inherit' });
          console.log('✓ Despliegue en producción de Vercel completado.');
        } catch (vErr) {
          console.warn('ℹ Vercel CLI no desplegó directamente:', vErr.message);
        }
      }
    } else {
      console.log('ℹ No se detectaron cambios en los catálogos.');
    }
  } catch (gitErr) {
    console.warn('⚠ Advertencia al realizar publicación:', gitErr.message);
  }

  const durationMin = Math.round((Date.now() - startTime) / 60000);
  console.log('\n====================================================');
  console.log(`[AUTO-UPDATE PIPELINE] COMPLETADO EN ${durationMin} MINUTOS`);
  console.log(`Resumen: Actual: ${results.actual} | Golópolis: ${results.golopolis}`);
  console.log('====================================================\n');
}

if (process.argv[1] && process.argv[1].endsWith('update-all.js')) {
  runWeeklyUpdatePipeline()
    .then(() => process.exit(0))
    .catch(err => {
      console.error('Fallo en pipeline:', err);
      process.exit(1);
    });
}
