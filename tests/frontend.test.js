'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const appScript = fs.readFileSync(path.join(__dirname, '..', 'scripts.js'), 'utf8');

class FakeElement {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.textContent = '';
    this.value = '';
    this.className = '';
    this.disabled = false;
  }
  addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
  async dispatch(type, event = {}) {
    for (const callback of this.listeners[type] || []) await callback({ preventDefault() {}, ...event });
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() { this.focused = true; }
  querySelector(selector) {
    if (selector === '.botao-ia') return this.find((item) => item.className === 'botao-ia');
    if (selector === '#resposta-ia') return this.find((item) => item.id === 'resposta-ia');
    return null;
  }
  find(predicate) {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const nested = child.find?.(predicate);
      if (nested) return nested;
    }
    return null;
  }
  requestSubmit() { return this.dispatch('submit'); }
}

function setup({ fetchImpl = async () => response({}), speech } = {}) {
  const nodes = {
    '#form-busca': new FakeElement('form'),
    '#input-cidade': new FakeElement('input'),
    '#botao-buscar': new FakeElement('button'),
    '#botao-voz': new FakeElement('button'),
    '#resultado': new FakeElement('section'),
    '#mensagem': new FakeElement('p')
  };
  const document = {
    querySelector: (selector) => nodes[selector],
    createElement: (tag) => new FakeElement(tag)
  };
  const window = speech || {};
  vm.runInNewContext(appScript, { document, window, fetch: fetchImpl, encodeURIComponent, console });
  return { nodes };
}

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, json: async () => data };
}

const weatherData = { city: 'São Paulo', temperature: 22.6, humidity: 61, icon: '01d', description: 'céu limpo' };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// The public event handlers launch async work; let the mocked fetch promises settle.
async function submit(nodes, city) {
  nodes['#input-cidade'].value = city;
  await nodes['#form-busca'].dispatch('submit');
  await tick();
  await tick();
}

test('bloqueia consulta vazia e direciona o foco para o campo', async () => {
  const { nodes } = setup();
  await submit(nodes, '   ');
  assert.match(nodes['#mensagem'].textContent, /Digite o nome de uma cidade/);
  assert.equal(nodes['#input-cidade'].focused, true);
});

test('busca clima na rota local, codifica cidade e renderiza texto sem interpretar HTML', async () => {
  const calls = [];
  const { nodes } = setup({ fetchImpl: async (...args) => { calls.push(args); return response({ ...weatherData, city: '<img src=x onerror=alert(1)>' }); } });
  await submit(nodes, 'São Paulo & região');
  assert.equal(calls[0][0], '/api/weather?city=S%C3%A3o%20Paulo%20%26%20regi%C3%A3o');
  assert.equal(nodes['#resultado'].find((node) => node.className === 'cidade').textContent, '<img src=x onerror=alert(1)>');
  assert.match(nodes['#mensagem'].textContent, /atualizado/);
  assert.equal(nodes['#resultado'].getAttribute('aria-busy'), 'false');
});

test('trata falha HTTP com mensagem e libera os controles', async () => {
  const { nodes } = setup({ fetchImpl: async () => response({ error: 'Cidade não encontrada.' }, 404) });
  await submit(nodes, 'Atlantis');
  assert.equal(nodes['#mensagem'].textContent, 'Cidade não encontrada.');
  assert.equal(nodes['#botao-buscar'].disabled, false);
});

test('solicita sugestão ao backend com valores numéricos do clima', async () => {
  const calls = [];
  const { nodes } = setup({ fetchImpl: async (url, options = {}) => {
    calls.push({ url, options });
    return url === '/api/outfit' ? response({ suggestion: 'Camisa leve e uma jaqueta.' }) : response(weatherData);
  } });
  await submit(nodes, 'São Paulo');
  await nodes['#resultado'].querySelector('.botao-ia').dispatch('click');
  await tick();
  assert.equal(calls[1].url, '/api/outfit');
  assert.equal(calls[1].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].options.body), { city: 'São Paulo', temperature: 22.6, humidity: 61 });
  assert.equal(nodes['#resultado'].querySelector('#resposta-ia').textContent, 'Camisa leve e uma jaqueta.');
});

test('mostra indisponibilidade da busca por voz sem suporte', async () => {
  const { nodes } = setup();
  await nodes['#botao-voz'].dispatch('click');
  assert.match(nodes['#mensagem'].textContent, /não é compatível/);
});

test('trata permissão de microfone negada', async () => {
  class MockRecognition {
    start() { this.onerror({ error: 'not-allowed' }); }
  }
  const { nodes } = setup({ speech: { SpeechRecognition: MockRecognition } });
  await nodes['#botao-voz'].dispatch('click');
  assert.match(nodes['#mensagem'].textContent, /Acesso ao microfone negado/);
});

test('valida formato da resposta do clima antes de exibir', async () => {
  const { nodes } = setup({ fetchImpl: async () => response({ city: '<b>', temperature: 'quente', humidity: 50, description: 'céu' }) });
  await submit(nodes, 'Teste');
  assert.match(nodes['#mensagem'].textContent, /dados do clima recebidos estão incompletos/);
  assert.equal(nodes['#resultado'].children.length, 0);
});
