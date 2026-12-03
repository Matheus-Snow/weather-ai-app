'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');

const BODY_LIMIT_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 8_000;
const WEATHER_URL = 'https://api.openweathermap.org/data/2.5/weather';
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const WEATHER_ICON_RE = /^\d{2}[dn]$/;
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.avif', '.ico']);
const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'],
  ['.gif', 'image/gif'], ['.svg', 'image/svg+xml'], ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
]);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function setSecurityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
}

function isValidCity(city) {
  return typeof city === 'string' && city.trim().length > 0 && city.trim().length <= 100 && !/[\u0000-\u001f\u007f]/.test(city);
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'Corpo JSON inválido.'); }
}

async function readJsonBody(req) {
  const contentType = (req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new HttpError(415, 'Envie os dados como application/json.');
  const declaredLength = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > BODY_LIMIT_BYTES) {
    req.resume();
    throw new HttpError(413, 'Corpo da solicitação excede o limite permitido.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT_BYTES) {
      req.resume();
      throw new HttpError(413, 'Corpo da solicitação excede o limite permitido.');
    }
    chunks.push(chunk);
  }
  if (!size) throw new HttpError(400, 'Corpo JSON inválido.');
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

function validateOutfitBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Envie um objeto JSON com cidade e dados do clima.');
  const { city, temperature, humidity } = body;
  if (!isValidCity(city)) throw new HttpError(400, 'Informe uma cidade válida (até 100 caracteres).');
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < -100 || temperature > 70) {
    throw new HttpError(400, 'Informe uma temperatura válida entre -100 e 70 °C.');
  }
  if (typeof humidity !== 'number' || !Number.isFinite(humidity) || humidity < 0 || humidity > 100) {
    throw new HttpError(400, 'Informe uma umidade válida entre 0 e 100%.');
  }
  return { city: city.trim(), temperature, humidity };
}

async function fetchExternal(fetchImpl, url, options, timeoutMs) {
  try {
    return await fetchImpl(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new HttpError(504, 'O serviço externo demorou demais para responder. Tente novamente.');
    throw new HttpError(502, 'Não foi possível consultar o serviço externo agora.');
  }
}

async function readUpstreamJson(response) {
  try { return await response.json(); } catch { throw new HttpError(502, 'O serviço externo retornou uma resposta inválida.'); }
}

function normalizeWeather(data) {
  const weather = Array.isArray(data?.weather) ? data.weather[0] : null;
  const temperature = data?.main?.temp;
  const humidity = data?.main?.humidity;
  if (typeof data?.name !== 'string' || !data.name.trim() || typeof temperature !== 'number' || !Number.isFinite(temperature) ||
      typeof humidity !== 'number' || !Number.isFinite(humidity) || humidity < 0 || humidity > 100 ||
      typeof weather?.description !== 'string' || !weather.description.trim()) {
    throw new HttpError(502, 'O serviço de clima retornou dados incompletos.');
  }
  return {
    city: data.name.trim(), temperature, humidity,
    icon: typeof weather.icon === 'string' && WEATHER_ICON_RE.test(weather.icon) ? weather.icon : '',
    description: weather.description.trim(),
  };
}

async function handleWeather(url, res, deps) {
  const city = url.searchParams.get('city');
  if (!isValidCity(city)) throw new HttpError(400, 'Informe uma cidade válida (até 100 caracteres).');
  const key = deps.env.OPENWEATHER_API_KEY;
  if (typeof key !== 'string' || !key.trim()) throw new HttpError(503, 'O serviço de clima não está configurado.');
  const upstreamUrl = new URL(WEATHER_URL);
  upstreamUrl.searchParams.set('q', city.trim());
  upstreamUrl.searchParams.set('appid', key.trim());
  upstreamUrl.searchParams.set('units', 'metric');
  upstreamUrl.searchParams.set('lang', 'pt_br');
  const response = await fetchExternal(deps.fetchImpl, upstreamUrl.toString(), { method: 'GET', headers: { accept: 'application/json' } }, deps.timeoutMs);
  if (response.status === 404) throw new HttpError(404, 'Cidade não encontrada. Confira o nome e tente novamente.');
  if ([401, 403].includes(response.status)) throw new HttpError(502, 'Não foi possível autenticar no serviço de clima.');
  if (response.status === 429) throw new HttpError(503, 'O serviço de clima está temporariamente indisponível. Tente novamente.');
  if (!response.ok) throw new HttpError(502, 'Não foi possível obter o clima agora.');
  sendJson(res, 200, normalizeWeather(await readUpstreamJson(response)));
}

async function handleOutfit(req, res, deps) {
  const { city, temperature, humidity } = validateOutfitBody(await readJsonBody(req));
  const key = deps.env.GROQ_API_KEY;
  if (typeof key !== 'string' || !key.trim()) throw new HttpError(503, 'O serviço de sugestões não está configurado.');
  const response = await fetchExternal(deps.fetchImpl, GROQ_URL, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${key.trim()}` },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile', temperature: 0.7, max_tokens: 180,
      messages: [
        { role: 'system', content: 'Você é um assistente de moda. Responda em português brasileiro, com uma sugestão curta, prática e adequada ao clima. Não invente condições meteorológicas.' },
        { role: 'user', content: `Sugira uma roupa apropriada para ${city}. Temperatura: ${temperature} °C; umidade: ${humidity}%.` },
      ],
    }),
  }, deps.timeoutMs);
  if ([401, 403].includes(response.status)) throw new HttpError(502, 'Não foi possível autenticar no serviço de sugestões.');
  if (response.status === 429) throw new HttpError(503, 'O serviço de sugestões está temporariamente ocupado. Tente novamente.');
  if (!response.ok) throw new HttpError(502, 'Não foi possível gerar uma sugestão agora.');
  const data = await readUpstreamJson(response);
  const suggestion = data?.choices?.[0]?.message?.content;
  if (typeof suggestion !== 'string' || !suggestion.trim()) throw new HttpError(502, 'O serviço de sugestões retornou uma resposta inválida.');
  sendJson(res, 200, { suggestion: suggestion.trim().slice(0, 2_000) });
}

function safeStaticPath(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\\') || decoded.includes('\0')) return null;
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const segments = relative.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))) return null;
  const ext = path.extname(relative).toLowerCase();
  if (relative === 'index.html' || relative === 'styles.css' || relative === 'scripts.js') return relative;
  if (!IMAGE_EXTENSIONS.has(ext)) return null;
  return relative;
}

async function serveStatic(pathname, res, staticDir) {
  const relative = safeStaticPath(pathname);
  if (!relative) throw new HttpError(404, 'Página ou arquivo não encontrado.');
  let root;
  try { root = await fs.realpath(staticDir); } catch { throw new HttpError(404, 'Página ou arquivo não encontrado.'); }
  const target = path.resolve(root, relative);
  if (!target.startsWith(`${root}${path.sep}`)) throw new HttpError(404, 'Página ou arquivo não encontrado.');
  let realTarget;
  let stat;
  try { realTarget = await fs.realpath(target); stat = await fs.stat(realTarget); } catch { throw new HttpError(404, 'Página ou arquivo não encontrado.'); }
  if (!realTarget.startsWith(`${root}${path.sep}`) || !stat.isFile()) throw new HttpError(404, 'Página ou arquivo não encontrado.');
  res.writeHead(200, {
    'content-type': MIME_TYPES.get(path.extname(relative).toLowerCase()),
    'content-length': stat.size, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
  });
  const stream = createReadStream(realTarget);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function createServer(options = {}) {
  const deps = {
    fetchImpl: options.fetchImpl || globalThis.fetch,
    env: options.env || process.env,
    staticDir: options.staticDir || __dirname,
    timeoutMs: Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS,
  };
  if (typeof deps.fetchImpl !== 'function') throw new TypeError('fetchImpl deve ser uma função.');
  return http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    try {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST');
        throw new HttpError(405, 'Método não permitido.');
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/weather' && req.method === 'GET') await handleWeather(url, res, deps);
      else if (url.pathname === '/api/outfit' && req.method === 'POST') await handleOutfit(req, res, deps);
      else if (url.pathname.startsWith('/api/')) throw new HttpError(404, 'Rota da API não encontrada.');
      else if (req.method === 'GET') await serveStatic(url.pathname, res, deps.staticDir);
      else { res.setHeader('allow', 'GET'); throw new HttpError(405, 'Método não permitido.'); }
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof HttpError ? error.message : 'Ocorreu um erro interno. Tente novamente.';
      sendJson(res, status, { error: message });
    }
  });
}

module.exports = { createServer };

if (require.main === module) {
  const port = Number.parseInt(process.env.PORT || '3000', 10);
  const server = createServer();
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write(`Weather AI backend listening on port ${port}\\n`);
  });
}
