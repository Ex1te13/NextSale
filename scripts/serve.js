// Мини-сервер: node scripts/serve.js → http://localhost:5173
// Отдаёт статические файлы и /api/v1/llm/* (старые пути /api/llm/* тоже работают) — прокси к Claude API для AI Notes и разбора ответов клиентов.
// Ключ API остаётся на сервере и в браузер не попадает. Без ключа /api/llm/* отвечают 503,
// и приложение работает на правилах (fallback) — демо от этого не ломается.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const N = require('../src/core.js');

const root = path.join(__dirname, '..');
const port = Number(process.env.PORT) || 5173;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.csv': 'text/csv', '.pdf': 'application/pdf', '.md': 'text/markdown', '.json': 'application/json' };

// ---------- LLM ----------
const MODEL = process.env.NEXTSALE_LLM_MODEL || 'claude-opus-5-5';
// Серверный fallback при отказе модели поддерживают не все модели (у Haiku его нет).
const SUPPORTS_FALLBACKS = /^claude-(opus-5|fable-5|sonnet-5-5)/.test(MODEL);
const llm = { client: null, Anthropic: null, available: false, reason: '', lastError: null, calls: 0, failures: 0 };

(function initLLM() {
  if (/^(off|0|false)$/i.test(process.env.NEXTSALE_LLM || '')) { llm.reason = 'LLM выключена (NEXTSALE_LLM=off)'; return; }
  try {
    const mod = require('@anthropic-ai/sdk');
    llm.Anthropic = mod.default || mod;
  } catch (e) { llm.reason = 'Не установлен @anthropic-ai/sdk — выполните npm install'; return; }
  const hasProfile = fs.existsSync(path.join(os.homedir(), '.config', 'anthropic'));
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN && !hasProfile) {
    llm.reason = 'Нет ключа: задайте ANTHROPIC_API_KEY или выполните ant auth login';
    return;
  }
  try {
    llm.client = new llm.Anthropic({ timeout: 45000, maxRetries: 1 });
    llm.available = true;
  } catch (e) { llm.reason = 'Не удалось создать клиент Claude: ' + e.message; }
})();

// Один запрос к Claude со строгой JSON-схемой ответа (structured outputs).
async function callClaude({ system, user, schema }) {
  const params = {
    model: MODEL,
    max_tokens: 4000,
    system,
    messages: [{ role: 'user', content: user }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
  };
  let response;
  if (SUPPORTS_FALLBACKS) {
    response = await llm.client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  } else {
    response = await llm.client.messages.create(params);
  }
  if (response.stop_reason === 'refusal') throw new Error('Модель отказалась отвечать');
  if (response.stop_reason === 'max_tokens') throw new Error('Ответ модели обрезан');
  const text = response.content.filter(b => b.type === 'text').map(b => b.text).join('');
  return JSON.parse(text);
}

function describeError(e) {
  const A = llm.Anthropic;
  if (A && e instanceof A.AuthenticationError) return 'Неверный ключ API';
  if (A && e instanceof A.PermissionDeniedError) return 'Нет доступа к модели ' + MODEL;
  if (A && e instanceof A.RateLimitError) return 'Превышен лимит запросов к Claude';
  if (A && e instanceof A.APIConnectionTimeoutError) return 'Claude не ответил вовремя';
  if (A && e instanceof A.APIConnectionError) return 'Нет связи с Claude API';
  if (A && e instanceof A.APIError) return `Ошибка Claude API (${e.status || '—'})`;
  if (e instanceof SyntaxError) return 'Модель вернула невалидный JSON';
  return e.message || String(e);
}

const MAX_BODY = 20000;
function readJSON(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > MAX_BODY) { reject(new Error('Слишком большой запрос')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(new Error('Невалидный JSON')); } });
    req.on('error', reject);
  });
}
function sendJSON(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function handleAPI(req, res, url) {
  // Версия API: /api/v1/llm/* (см. architecture/README.md, 2.3). Старые /api/llm/* оставлены как синонимы.
  if (url.startsWith('/api/v1/llm/')) url = '/api/llm/' + url.slice('/api/v1/llm/'.length);
  if (url === '/api/llm/status' && req.method === 'GET') {
    return sendJSON(res, 200, { available: llm.available, model: llm.available ? MODEL : null, reason: llm.reason, lastError: llm.lastError, calls: llm.calls, failures: llm.failures });
  }
  if (req.method !== 'POST' || !['/api/llm/note', '/api/llm/reply', '/api/llm/message'].includes(url)) return sendJSON(res, 404, { error: 'Not found' });
  if (!llm.available) return sendJSON(res, 503, { error: llm.reason });
  let body;
  try { body = await readJSON(req); } catch (e) { return sendJSON(res, 400, { error: e.message }); }

  // Промпт и схема строятся в core.js — те же, что видят автотесты. Клиент присылает только данные.
  let prompt;
  if (url === '/api/llm/note') {
    if (!body.note || !N.parseDate(body.serviceDate)) return sendJSON(res, 400, { error: 'Нужны note и serviceDate' });
    prompt = N.buildNotePrompt(String(body.note).slice(0, 2000), N.parseDate(body.serviceDate));
  } else if (url === '/api/llm/message') {
    if (!body.firstName || !body.vehicle || !body.service) return sendJSON(res, 400, { error: 'Нужны firstName, vehicle и service' });
    prompt = N.buildMessagePrompt(body);
  } else {
    if (!body.text || !N.parseDate(body.today)) return sendJSON(res, 400, { error: 'Нужны text и today' });
    prompt = N.buildReplyPrompt(String(body.text).slice(0, 2000), N.parseDate(body.today), body.context || {});
  }
  llm.calls++;
  try {
    const raw = await callClaude(prompt);
    llm.lastError = null;
    return sendJSON(res, 200, { raw, model: MODEL });
  } catch (e) {
    llm.failures++;
    llm.lastError = describeError(e);
    console.warn(`[llm] ${url}: ${llm.lastError}`);
    return sendJSON(res, 502, { error: llm.lastError });
  }
}

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url.startsWith('/api/')) { handleAPI(req, res, url).catch(e => sendJSON(res, 500, { error: e.message })); return; }
  if (url.startsWith('/node_modules/')) { res.writeHead(404).end('Not found'); return; }
  const file = path.normalize(path.join(root, url === '/' ? 'index.html' : url));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': (types[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' });
    res.end(data);
  });
});

if (require.main === module) {
  server.listen(port, () => {
    console.log(`NextSale MVP: http://localhost:${port}`);
    console.log(llm.available ? `AI: Claude (${MODEL}) — разбор заметок и ответов через LLM, правила как fallback` : `AI: правила (${llm.reason})`);
  });
}

module.exports = { server, llm, MODEL };
