import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import os from 'os';
import dotenv from 'dotenv';

dotenv.config();
dotenv.config({ path: '.env.local' });

import { searchGolopolis } from './scrapers/golopolis.js';
import { searchActual } from './scrapers/actual.js';
import { searchDia } from './scrapers/dia.js';
import { matchProducts } from './scrapers/matcher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Cached catalog metadata reader (avoids synchronous disk reads on every request)
let cachedCatalogInfo = null;
let cachedCatalogInfoMtime = 0;

function getCatalogInfo() {
  try {
    const infoPath = path.join(__dirname, 'data', 'catalog-info.json');
    if (fs.existsSync(infoPath)) {
      const mtime = fs.statSync(infoPath).mtimeMs;
      if (cachedCatalogInfo && cachedCatalogInfoMtime === mtime) {
        return cachedCatalogInfo;
      }
      cachedCatalogInfo = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
      cachedCatalogInfoMtime = mtime;
      return cachedCatalogInfo;
    }
  } catch (e) {
    // fallback
  }
  return {
    lastUpdated: null,
    formattedDate: 'Sin fecha registrada',
    displayDate: '-'
  };
}

// Metadata endpoint
app.get('/api/info', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json(getCatalogInfo());
});

// Bounded in-memory LRU cache for fast repeated searches (TTL: 5 minutes, max 200 entries)
const searchCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

function getCachedSearch(key) {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp >= CACHE_TTL_MS) {
    searchCache.delete(key);
    return null;
  }
  // Refresh LRU order
  searchCache.delete(key);
  searchCache.set(key, entry);
  return entry;
}

function setCachedSearch(key, value) {
  if (searchCache.has(key)) {
    searchCache.delete(key);
  } else if (searchCache.size >= CACHE_MAX_ENTRIES) {
    // Evict oldest entry (FIFO/LRU order of Map)
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) searchCache.delete(oldestKey);
  }
  searchCache.set(key, value);
}

app.get('/api/search', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const query = (req.query.q || '').trim();
  if (!query || query.length < 2) {
    return res.status(400).json({ error: 'Debes ingresar un término de búsqueda válido (mínimo 2 caracteres).' });
  }

  const cacheKey = query.toLowerCase();
  const cached = getCachedSearch(cacheKey);
  if (cached) {
    return res.json({ ...cached.data, fromCache: true });
  }

  console.log(`[Search] Consultando supermercados locales: "${query}"...`);
  const startTime = Date.now();

  try {
    // Run the 3 local supermarket scrapers/catalogs in parallel (Golópolis, Actual, Día%)
    const [golopolisRes, actualRes, diaRes] = await Promise.allSettled([
      searchGolopolis(query),
      searchActual(query),
      searchDia(query)
    ]);

    const golopolisProds = golopolisRes.status === 'fulfilled' ? golopolisRes.value : [];
    const actualProds = actualRes.status === 'fulfilled' ? actualRes.value : [];
    const diaProds = diaRes.status === 'fulfilled' ? diaRes.value : [];

    console.log(`[Search] Resultados: Golópolis (${golopolisProds.length}), Actual (${actualProds.length}), Día (${diaProds.length}) en ${Date.now() - startTime}ms`);

    // Match across all 3 local stores
    const matchedResult = matchProducts(golopolisProds, actualProds, diaProds, query);
    const elapsedMs = Date.now() - startTime;
    const catalogInfo = getCatalogInfo();

    const responseData = {
      query: query,
      elapsedMs: elapsedMs,
      cards: matchedResult.cards,
      totalCards: matchedResult.totalCards,
      lastPriceUpdate: catalogInfo,
      lastUpdatedDate: catalogInfo.formattedDate,
      counts: {
        golopolis: golopolisProds.length,
        actual: actualProds.length,
        dia: diaProds.length
      },
      stores: {
        golopolis: { name: 'Golópolis', branch: 'Las Flores', count: golopolisProds.length },
        actual: { name: 'Actual', branch: 'Las Flores', count: actualProds.length },
        dia: { name: 'Día%', branch: 'Día Online', count: diaProds.length }
      },
      timestamp: new Date().toISOString()
    };

    setCachedSearch(cacheKey, {
      data: responseData,
      timestamp: Date.now()
    });

    return res.json(responseData);
  } catch (error) {
    console.error('[Search] Error general:', error);
    return res.status(500).json({ error: 'Error al consultar las tiendas', details: error.message });
  }
});

// ==========================================
// MODO ADMINISTRADOR: DISPARO Y SEGUIMIENTO EN VIVO
// ==========================================
const REPO_OWNER = 'gonzapetreigne';
const REPO_NAME = 'super-comparador';
const WORKFLOW_NAME = 'update-catalogs.yml';
const DEFAULT_ADMIN_PIN = process.env.ADMIN_PIN || '2026';

// Verificar PIN de administrador
app.post('/api/admin/verify-pin', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const { pin } = req.body || {};
  if (pin && String(pin).trim() === DEFAULT_ADMIN_PIN) {
    return res.json({ valid: true });
  }
  return res.status(401).json({ valid: false, error: 'PIN de Administrador incorrecto.' });
});

// Lanzar actualización de catálogos con límite de 1 por día
app.post('/api/admin/trigger-update', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const { pin, token } = req.body || {};

  if (!pin || String(pin).trim() !== DEFAULT_ADMIN_PIN) {
    return res.status(401).json({ error: 'PIN de Administrador incorrecto.' });
  }

  const ghToken = (token || process.env.GITHUB_PAT || process.env.GITHUB_TOKEN || '').trim();

  if (!ghToken) {
    return res.status(400).json({
      error: 'Se necesita un Token de GitHub (PAT) para autorizar el inicio de la actualización en la nube. Podés ingresarlo en el panel.'
    });
  }

  try {
    const headers = {
      'Accept': 'application/vnd.github.v3+json',
      'Authorization': `Bearer ${ghToken}`,
      'User-Agent': 'Super-Comparador-App'
    };

    // 1. Control de Seguridad: Límite de 1 ejecución diaria (usando el token autenticado)
    let previousRunId = null;
    const checkUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_NAME}/runs?per_page=1`;
    const checkRes = await fetch(checkUrl, { headers });

    if (checkRes.ok) {
      const runsData = await checkRes.json();
      const latest = runsData.workflow_runs?.[0];

      if (latest) {
        previousRunId = latest.id;

        // Bloquear si ya hay una ejecución en curso
        if (latest.status === 'in_progress' || latest.status === 'queued') {
          return res.status(409).json({
            error: 'Ya hay una actualización en curso en GitHub Actions. Por favor esperá a que finalice.'
          });
        }

        // Bloquear si se ejecutó con éxito hace menos de 20 horas
        if (latest.conclusion === 'success') {
          const runTime = new Date(latest.created_at).getTime();
          const elapsedMs = Date.now() - runTime;
          const elapsedHours = elapsedMs / (1000 * 60 * 60);
          const COOLDOWN_HOURS = 20;

          if (elapsedHours < COOLDOWN_HOURS) {
            const hoursLeft = Math.ceil(COOLDOWN_HOURS - elapsedHours);
            const hoursAgo = Math.floor(elapsedHours);
            const minutesAgo = Math.floor((elapsedMs % (1000 * 60 * 60)) / (1000 * 60));
            const timeAgoStr = hoursAgo > 0 ? `${hoursAgo}h ${minutesAgo}m` : `${minutesAgo} minutos`;

            return res.status(429).json({
              error: `Límite diario de seguridad activo: Ya se completó una actualización exitosa hace ${timeAgoStr}. Para no sobrecargar los servidores y catálogos de los supermercados, se permite como máximo 1 actualización por día. Podrás volver a actualizar en aproximadamente ${hoursLeft}h.`
            });
          }
        }
      }
    }

    // 2. Disparar el workflow en GitHub Actions
    const url = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_NAME}/dispatches`;
    const ghRes = await fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ref: 'main' })
    });

    if (ghRes.status === 204) {
      return res.json({
        success: true,
        previousRunId,
        message: '¡Actualización iniciada exitosamente en GitHub Actions! El servidor en la nube ya está procesando los catálogos.'
      });
    }

    const errData = await ghRes.json().catch(() => ({}));
    return res.status(ghRes.status).json({
      error: errData.message || `GitHub respondió con error (${ghRes.status}). Verificá que el token tenga permiso 'repo' o 'workflow'.`
    });
  } catch (err) {
    return res.status(500).json({ error: `Error conectando con GitHub: ${err.message}` });
  }
});

// Consultar progreso y estado en vivo del workflow
app.get('/api/admin/workflow-status', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = (bearerToken || req.query.token || process.env.GITHUB_PAT || process.env.GITHUB_TOKEN || '').trim();

  const headers = {
    'User-Agent': 'Super-Comparador-App',
    'Accept': 'application/vnd.github.v3+json'
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const runsUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_NAME}/runs?per_page=1`;
    const runsRes = await fetch(runsUrl, { headers });

    if (!runsRes.ok) {
      const errData = await runsRes.json().catch(() => ({}));
      return res.status(runsRes.status).json({
        error: errData.message || 'Error consultando GitHub Actions.'
      });
    }

    const data = await runsRes.json();
    const latestRun = data.workflow_runs?.[0] || null;

    if (!latestRun) {
      return res.json({ hasRun: false, run: null });
    }

    const now = Date.now();
    const startedAt = new Date(latestRun.run_started_at || latestRun.created_at).getTime();
    const elapsedSec = Math.max(0, Math.floor((now - startedAt) / 1000));

    // Consultar detalles de los pasos si está en curso
    let steps = [];
    if (latestRun.id && (latestRun.status === 'in_progress' || latestRun.status === 'queued')) {
      try {
        const jobsRes = await fetch(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/actions/runs/${latestRun.id}/jobs`, { headers });
        if (jobsRes.ok) {
          const jobsData = await jobsRes.json();
          const mainJob = jobsData.jobs?.[0];
          steps = mainJob?.steps || [];
        }
      } catch (e) {}
    }

    // Calcular porcentaje y etapa amigable para el usuario
    let percent = 0;
    let stepDescription = 'Preparando ejecución...';

    if (latestRun.status === 'queued') {
      percent = 8;
      stepDescription = 'En cola en los servidores de GitHub...';
    } else if (latestRun.status === 'in_progress') {
      const updateStep = steps.find(s => s.name?.includes('Ejecutar actualización'));
      if (!updateStep || updateStep.status === 'queued') {
        percent = 18;
        stepDescription = 'Iniciando máquina virtual y configurando dependencias...';
      } else if (updateStep.status === 'in_progress') {
        if (elapsedSec < 45) {
          percent = Math.min(42, 22 + Math.floor(elapsedSec * 0.45));
          stepDescription = 'Descargando catálogos de Supermercado Actual y Golópolis...';
        } else if (elapsedSec < 120) {
          percent = Math.min(76, 42 + Math.floor((elapsedSec - 45) * 0.45));
          stepDescription = 'Auditando y validando 100% de precios contra las webs oficiales...';
        } else {
          percent = Math.min(92, 76 + Math.floor((elapsedSec - 120) * 0.2));
          stepDescription = 'Guardando cambios y sincronizando despliegue en Vercel...';
        }
      } else if (updateStep.status === 'completed') {
        percent = 95;
        stepDescription = 'Publicando nueva versión en producción de Vercel...';
      }
    } else if (latestRun.status === 'completed') {
      percent = 100;
      if (latestRun.conclusion === 'success') {
        stepDescription = '¡Actualización y validación finalizadas con éxito!';
      } else {
        stepDescription = `Finalizado con estado: ${latestRun.conclusion || 'desconocido'}.`;
      }
    }

    // Calcular disponibilidad diaria (Límite de 1 por día)
    let canRunToday = true;
    let cooldownRemainingHours = 0;
    let lastSuccessTimeAgo = null;

    if (latestRun.conclusion === 'success') {
      const runTime = new Date(latestRun.created_at).getTime();
      const elapsedMs = now - runTime;
      const elapsedHours = elapsedMs / (1000 * 60 * 60);
      const COOLDOWN_HOURS = 20;

      if (elapsedHours < COOLDOWN_HOURS) {
        canRunToday = false;
        cooldownRemainingHours = Math.ceil(COOLDOWN_HOURS - elapsedHours);
        const hoursAgo = Math.floor(elapsedHours);
        const minutesAgo = Math.floor((elapsedMs % (1000 * 60 * 60)) / (1000 * 60));
        lastSuccessTimeAgo = hoursAgo > 0 ? `${hoursAgo}h ${minutesAgo}m` : `${minutesAgo} minutos`;
      }
    }

    if (latestRun.status === 'in_progress' || latestRun.status === 'queued') {
      canRunToday = false;
    }

    return res.json({
      hasRun: true,
      canRunToday,
      cooldownRemainingHours,
      lastSuccessTimeAgo,
      run: {
        id: latestRun.id,
        status: latestRun.status,
        conclusion: latestRun.conclusion,
        htmlUrl: latestRun.html_url,
        startedAt: latestRun.run_started_at || latestRun.created_at,
        updatedAt: latestRun.updated_at,
        elapsedSec,
        percent,
        stepDescription
      }
    });
  } catch (err) {
    return res.status(500).json({ error: `Error: ${err.message}` });
  }
});

// Health check endpoint
app.get('/api/health', async (req, res) => {
  res.json({
    status: 'ok',
    app: 'Comparador de Supermercados Las Flores',
    version: '1.3.0',
    deployment: process.env.VERCEL ? 'vercel-serverless' : 'standalone-node',
    stores: [
      { name: 'Golópolis', branch: 'Las Flores', id: 227 },
      { name: 'Actual Supermercados', branch: 'Las Flores', id: 10 },
      { name: 'Día%', branch: 'Día Online' }
    ]
  });
});

function getLocalNetworkIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

// Start standalone server only when executed directly and NOT on Vercel Serverless
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (!process.env.VERCEL && isDirectRun) {
  app.listen(PORT, '0.0.0.0', () => {
    const localIp = getLocalNetworkIp();
    console.log(`\n================================================================`);
    console.log(`🛒 Comparador de Precios - Supermercados Las Flores`);
    console.log(`================================================================`);
    console.log(`PC (Navegador):        http://localhost:${PORT}`);
    console.log(`Celular (Misma Wi-Fi): http://${localIp}:${PORT}`);
    console.log(`================================================================\n`);
  });
}

export default app;
