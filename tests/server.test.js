'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

async function withServer(options, run) {
  const staticDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weather-ai-static-'));
  const server = createServer({ staticDir, env: {}, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`, staticDir);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await fs.rm(staticDir, { recursive: true, force: true });
  }
}

const weatherReply = {
  name: 'São Paulo', main: { temp: 23.4, humidity: 68 },
  weather: [{ icon: '01d', description: 'céu limpo' }],
};
const validOutfit = { city: 'Curitiba', temperature: 17, humidity: 70 };
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

 test('GET /api/weather consulta OpenWeather e normaliza apenas os campos públicos', async () => {
  let calledUrl;
  await withServer({
    env: { OPENWEATHER_API_KEY: 'fake-weather-secret' },
    fetchImpl: async (url) => { calledUrl = new URL(url); return jsonResponse(weatherReply); },
  }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=S%C3%A3o%20Paulo`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { city: 'São Paulo', temperature: 23.4, humidity: 68, icon: '01d', description: 'céu limpo' });
    assert.equal(calledUrl.searchParams.get('appid'), 'fake-weather-secret');
    assert.equal(calledUrl.searchParams.get('units'), 'metric');
    assert.equal(calledUrl.searchParams.get('lang'), 'pt_br');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('GET /api/weather valida a cidade antes de chamar serviço externo', async () => {
  let calls = 0;
  await withServer({ env: { OPENWEATHER_API_KEY: 'x' }, fetchImpl: async () => { calls++; return jsonResponse(weatherReply); } }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=%20`);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /cidade/i);
    assert.equal(calls, 0);
  });
});

test('GET /api/weather trata cidade não encontrada e resposta externa inválida', async (t) => {
  await t.test('404 de OpenWeather', async () => withServer({ env: { OPENWEATHER_API_KEY: 'x' }, fetchImpl: async () => jsonResponse({}, 404) }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=Atlantis`);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /não encontrada/i);
  }));
  await t.test('dados incompletos', async () => withServer({ env: { OPENWEATHER_API_KEY: 'x' }, fetchImpl: async () => jsonResponse({ name: 'X', main: {}, weather: [] }) }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=X`);
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /incompletos/i);
  }));
});

test('GET /api/weather retorna erro apropriado sem chave configurada', async () => {
  await withServer({ fetchImpl: async () => { throw new Error('não deveria chamar'); } }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=Rio`);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /não está configurado/i);
  });
});

test('POST /api/outfit valida entrada e retorna sugestão do Groq', async () => {
  let captured;
  await withServer({
    env: { GROQ_API_KEY: 'fake-groq-secret' },
    fetchImpl: async (url, options) => {
      captured = { url, options, request: JSON.parse(options.body) };
      return jsonResponse({ choices: [{ message: { content: 'Use uma jaqueta leve e calça confortável.' } }] });
    },
  }, async (base) => {
    const response = await fetch(`${base}/api/outfit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validOutfit) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { suggestion: 'Use uma jaqueta leve e calça confortável.' });
    assert.equal(captured.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(captured.options.headers.authorization, 'Bearer fake-groq-secret');
    assert.match(captured.request.messages[1].content, /Curitiba/);
  });
});

test('POST /api/outfit valida números e não consulta Groq em entrada inválida', async () => {
  let calls = 0;
  await withServer({ env: { GROQ_API_KEY: 'x' }, fetchImpl: async () => { calls++; return jsonResponse({}); } }, async (base) => {
    for (const value of [
      { ...validOutfit, temperature: '17' }, { ...validOutfit, humidity: 101 }, { ...validOutfit, city: '' }, [], null,
    ]) {
      const response = await fetch(`${base}/api/outfit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
      assert.equal(response.status, 400);
    }
    assert.equal(calls, 0);
  });
});

test('POST /api/outfit trata chave ausente, JSON inválido e tipo de conteúdo incorreto', async () => {
  await withServer({ fetchImpl: async () => { throw new Error('não deveria chamar'); } }, async (base) => {
    const absentKey = await fetch(`${base}/api/outfit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validOutfit) });
    assert.equal(absentKey.status, 503);
    const badJson = await fetch(`${base}/api/outfit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    assert.equal(badJson.status, 400);
    const badType = await fetch(`${base}/api/outfit`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(badType.status, 415);
  });
});

test('POST /api/outfit limita o tamanho do corpo', async () => {
  await withServer({ env: { GROQ_API_KEY: 'x' }, fetchImpl: async () => { throw new Error('não deveria chamar'); } }, async (base) => {
    const response = await fetch(`${base}/api/outfit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...validOutfit, padding: 'x'.repeat(9_000) }) });
    assert.equal(response.status, 413);
  });
});

test('erros upstream e timeout não vazam detalhes ou segredos', async (t) => {
  const secret = 'do-not-leak-secret';
  await t.test('erro de rede opaco', async () => withServer({ env: { OPENWEATHER_API_KEY: secret }, fetchImpl: async () => { throw new Error(`failure ${secret}`); } }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=Rio`);
    const text = await response.text();
    assert.equal(response.status, 502);
    assert.doesNotMatch(text, new RegExp(secret));
    assert.match(text, /Não foi possível consultar/);
  }));
  await t.test('timeout', async () => withServer({ env: { OPENWEATHER_API_KEY: secret }, fetchImpl: async () => { const error = new Error(secret); error.name = 'TimeoutError'; throw error; } }, async (base) => {
    const response = await fetch(`${base}/api/weather?city=Rio`);
    const text = await response.text();
    assert.equal(response.status, 504);
    assert.doesNotMatch(text, new RegExp(secret));
  }));
});

test('arquivos estáticos servem frontend/imagens locais sem permitir traversal ou arquivos secretos', async () => {
  await withServer({}, async (base, dir) => {
    await fs.writeFile(path.join(dir, 'index.html'), '<h1>Weather</h1>');
    await fs.writeFile(path.join(dir, 'styles.css'), 'body {}');
    await fs.writeFile(path.join(dir, 'scripts.js'), 'void 0;');
    await fs.mkdir(path.join(dir, 'images'));
    await fs.writeFile(path.join(dir, 'images', 'sun.svg'), '<svg></svg>');
    await fs.writeFile(path.join(dir, '.env'), 'SECRET=never');
    for (const [url, type] of [['/', 'text/html'], ['/styles.css', 'text/css'], ['/scripts.js', 'text/javascript'], ['/images/sun.svg', 'image/svg+xml']]) {
      const response = await fetch(`${base}${url}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type').split(';')[0], type);
    }
    for (const url of ['/.env', '/images/../../.env', '/missing.txt', '/server.js']) {
      const response = await fetch(`${base}${url}`);
      assert.equal(response.status, 404, url);
    }
  });
});

test('rota desconhecida e método não permitido retornam códigos seguros', async () => {
  await withServer({}, async (base) => {
    assert.equal((await fetch(`${base}/api/not-real`)).status, 404);
    const response = await fetch(`${base}/api/weather`, { method: 'DELETE' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET, POST');
  });
});
