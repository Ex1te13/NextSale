// Автотесты LLM AI Notes (с fallback на правила) и обработки ответов клиентов.
// Настоящая модель в тестах не вызывается: её заменяют заглушки и локальный «фейковый» Claude API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');
const N = require('../src/core.js');

const TODAY = '2026-10-17'; // суббота
const demo = fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-history.csv'), 'utf8');

function load() {
  const s = N.createState();
  N.importCSV(s, demo, 'test.csv', TODAY);
  return s;
}
const oppOf = (s, customerId, categoryId) => s.opportunities.find(o => o.customerId === customerId && o.categoryId === categoryId && N.ACTIVE.includes(o.status));
function contacted(s, customerId, categoryId) {
  const o = oppOf(s, customerId, categoryId);
  assert.ok(N.approve(s, o.id).ok);
  assert.ok(N.send(s, o.id, { today: TODAY }).ok);
  return o;
}
const rawNote = over => Object.assign({ has_future_work: true, category_id: 'brakes', action: 'проверка', object: 'тормозные колодки', detail: 'передние',
  due_months: 0, due_days: 0, due_km: 0, season: 'none', due_date: '', confidence: 0.9, reason: 'Проверить тормоза через 2 недели' }, over);

// ---------------- LLM AI Notes ----------------

test('LLM-1: схемы для structured outputs — все поля обязательны, лишних нет', () => {
  for (const schema of [N.NOTE_SCHEMA, N.REPLY_SCHEMA, N.MESSAGE_SCHEMA]) {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
  }
  const p = N.buildNotePrompt('Через 3 месяца проверить тормоза', '2026-07-20');
  assert.equal(p.schema, N.NOTE_SCHEMA);
  assert.deepEqual(p.input, { note: 'Через 3 месяца проверить тормоза', serviceDate: '2026-07-20' });
  assert.match(p.system, /brakes: Тормозная система/, 'в промпте есть каталог услуг');
});

test('LLM-2: заметку, которую правила не понимают, LLM разбирает; срок считает код, а не модель', async () => {
  const note = 'Клиент жаловался на скрип при торможении, глянуть недели через две';
  assert.equal(N.extractFutureWork(note, '2026-10-01'), null, 'правила не узнают «торможение» и «недели через две»');

  let seen = null;
  const llm = async prompt => { seen = prompt; return rawNote({ due_days: 14 }); };
  const { fw, meta } = await N.extractFutureWorkSmart(note, '2026-10-01', llm);
  assert.equal(seen.input.note, note);
  assert.equal(meta.engine, 'llm');
  assert.equal(fw.engine, 'llm');
  assert.equal(fw.categoryId, 'brakes');
  assert.equal(fw.serviceType, 'проверка/тормозные колодки');
  assert.equal(fw.dueDate, '2026-10-15');
  assert.equal(fw.dueInterval, 'через 2 нед.');
  assert.equal(fw.needsReview, false);
  assert.equal(fw.sourceNote, note);
});

test('LLM-3: сроки из LLM — месяцы, км, сезон, явная дата', () => {
  const at = '2026-01-15';
  assert.equal(N.fromLLMNote(rawNote({ due_months: 6 }), 'x', at).dueDate, '2026-07-15');
  assert.equal(N.fromLLMNote(rawNote({ due_km: 4500 }), 'x', at).dueDate, '2026-04-25'); // 4500 / 45 = 100 дн.
  assert.equal(N.fromLLMNote(rawNote({ season: 'winter' }), 'x', at).dueDate, '2026-11-01');
  assert.equal(N.fromLLMNote(rawNote({ due_date: '2026-05-20' }), 'x', at).dueDate, '2026-05-20');
  assert.equal(N.fromLLMNote(rawNote({ has_future_work: false }), 'x', at), null);
});

test('LLM-4: guardrail confidence — без срока или вне каталога → Needs review даже при уверенной модели', () => {
  const noTerm = N.fromLLMNote(rawNote({ confidence: 0.95 }), 'x', '2026-01-15');
  assert.equal(noTerm.needsReview, true);
  assert.equal(noTerm.dueDate, null);
  const other = N.fromLLMNote(rawNote({ category_id: 'none', due_months: 1, confidence: 0.95 }), 'x', '2026-01-15');
  assert.equal(other.needsReview, true);
  assert.equal(other.categoryId, null);
  const unsure = N.fromLLMNote(rawNote({ due_months: 1, confidence: 0.5 }), 'x', '2026-01-15');
  assert.equal(unsure.needsReview, true);
});

test('LLM-5: fallback — LLM падает, отвечает мусором или не подключена → правила, результат тот же', async () => {
  const note = 'Через 3 месяца проверить передние тормозные диски';
  const expected = N.extractFutureWork(note, '2026-07-20');
  for (const llm of [async () => { throw new Error('timeout'); }, async () => ({ foo: 1 }), null]) {
    const { fw, meta } = await N.extractFutureWorkSmart(note, '2026-07-20', llm);
    assert.equal(meta.engine, 'rules');
    assert.deepEqual(fw, expected);
  }
  const { meta } = await N.extractFutureWorkSmart(note, '2026-07-20', async () => { throw new Error('Нет связи с Claude API'); });
  assert.equal(meta.fallbackReason, 'Нет связи с Claude API');
});

test('LLM-6: импорт с недоступной LLM даёт ту же очередь, что и правила (демо без ключа не ломается)', async () => {
  const plain = load();
  const s = N.createState();
  N.importCSV(s, demo, 'test.csv', TODAY, { deferRecompute: true });
  assert.equal(s.opportunities.length, 0, 'deferRecompute откладывает построение очереди');
  const stats = await N.analyzeNotes(s, async () => { throw new Error('503'); });
  assert.equal(stats.total, 11);
  assert.equal(stats.rules, 11);
  N.recompute(s, TODAY);
  assert.equal(s.opportunities.length, plain.opportunities.length);
  assert.deepEqual(s.futureWork, plain.futureWork);
});

test('LLM-7: импорт с LLM — opportunities строятся по разбору модели, источник виден', async () => {
  const s = N.createState();
  N.importCSV(s, demo, 'test.csv', TODAY, { deferRecompute: true });
  // Модель «понимает» расплывчатую заметку Сергея про амортизаторы как «через месяц».
  const llm = async p => (/амортизатор/.test(p.input.note)
    ? rawNote({ category_id: 'suspension', object: 'амортизаторы', due_months: 1, confidence: 0.8, reason: 'Подтекают амортизаторы' })
    : { ...rawNote({}), has_future_work: false });
  const stats = await N.analyzeNotes(s, llm, { concurrency: 3 });
  assert.equal(stats.llm, 11);
  N.recompute(s, TODAY);
  const opp = oppOf(s, 'C005', 'suspension');
  assert.ok(opp, 'по заметке LLM создана opportunity');
  assert.equal(opp.reasons[0].kind, 'note');
  assert.equal(opp.dueDate, '2026-09-02');
  assert.ok(Object.values(s.noteMeta).every(m => m.engine === 'llm'));
  assert.ok(s.events.some(e => e.type === 'notes_analyzed' && e.llm === 11));
});

// ---------------- Ответы клиентов ----------------

test('REPLY-1: правила распознают намерение, дату и время', () => {
  const c = text => N.classifyReply(text, TODAY);
  assert.deepEqual((({ intent, date, time }) => ({ intent, date, time }))(c('Да, запишите на вторник в 11')), { intent: 'book', date: '2026-10-20', time: '11:00' });
  assert.equal(c('Давайте завтра после обеда').date, '2026-10-18');
  assert.equal(c('Давайте завтра после обеда').time, '14:00');
  assert.equal(c('25.10 в 9:30 удобно').date, '2026-10-25');
  assert.equal(c('25.10 в 9:30 удобно').time, '09:30');
  assert.equal(c('3 ноября к 10 утра подъеду').date, '2026-11-03');
  assert.equal(c('Не пишите мне больше').intent, 'opt_out');
  assert.equal(c('СТОП').intent, 'opt_out');
  assert.equal(c('Спасибо, уже поменял в другом сервисе').intent, 'decline');
  assert.equal(c('А сколько это будет стоить?').intent, 'question');
  assert.equal(c('Да, а сколько стоит?').hasQuestion, true);
  assert.equal(c('Не смогу, перенесите на понедельник').intent, 'reschedule');
  assert.equal(c('хм').intent, 'unknown');
});

test('REPLY-2: «Да, запишите на вторник в 11» → Booked автоматически, G-3 растёт', () => {
  const s = load();
  const o = contacted(s, 'C001', 'oil');
  const r = N.applyReply(s, o.id, 'Да, запишите на вторник в 11', null, TODAY);
  assert.ok(r.ok, r.error);
  assert.equal(r.action, 'booked');
  assert.equal(o.status, 'booked');
  assert.deepEqual([o.booking.date, o.booking.time, o.booking.source, o.booking.tentative], ['2026-10-20', '11:00', 'reply', false]);
  assert.equal(N.computeMetrics(s).g3, 1);
  assert.equal(N.computeMetrics(s).replies.booked, 1);
  // Дальше обычный путь: Completed с выручкой.
  assert.ok(N.complete(s, o.id, 150).ok);
});

test('REPLY-3: «Да» без даты → предварительная запись на ближайший рабочий день, 10:00', () => {
  const s = load();
  const o = contacted(s, 'C001', 'oil');
  N.applyReply(s, o.id, 'Да, давайте', null, TODAY); // TODAY — суббота, воскресенье пропускаем
  assert.equal(o.status, 'booked');
  assert.deepEqual([o.booking.date, o.booking.time, o.booking.tentative], ['2026-10-19', '10:00', true]);
});

test('REPLY-4: «Не пишите больше» → opt-out, отправки клиенту заблокированы, в журнале нет текста', () => {
  const s = load();
  const o = contacted(s, 'C002', 'oil');
  const r = N.applyReply(s, o.id, 'Не пишите мне больше, пожалуйста', null, TODAY);
  assert.equal(r.action, 'opt_out');
  assert.equal(s.customers.C002.optOut, true);
  assert.equal(o.status, 'declined');
  const other = oppOf(s, 'C002', 'brakes');
  N.approve(s, other.id);
  assert.match(N.canSend(s, other.id, '2026-12-01').error, /opt-out/);
  const json = JSON.stringify(s.events);
  assert.ok(!json.includes('Не пишите'), 'NFR-04: текст ответа не попадает в журнал событий');
  assert.ok(s.events.some(e => e.type === 'opt_out' && e.customerId === 'C002'));
  assert.equal(N.computeMetrics(s).g4, 0);
});

test('REPLY-5: opt-out выполняется даже при низкой уверенности модели', () => {
  const s = load();
  const o = contacted(s, 'C002', 'oil');
  N.applyReply(s, o.id, 'отстаньте уже', { intent: 'opt_out', date: null, time: null, confidence: 0.4, summary: 'opt-out', engine: 'llm' }, TODAY);
  assert.equal(s.customers.C002.optOut, true);
});

test('REPLY-6: «уже сделал» → Declined; вопрос → менеджеру, статус не меняется', () => {
  const s = load();
  const a = contacted(s, 'C001', 'oil');
  assert.equal(N.applyReply(s, a.id, 'Спасибо, уже поменял', null, TODAY).action, 'declined');
  assert.equal(a.status, 'declined');
  assert.ok(N.CLOSED.includes('declined'));
  assert.equal(N.computeMetrics(s).g2, 1, 'отказ клиента не портит долю одобренных менеджером');

  const b = contacted(s, 'C003', 'oil');
  const r = N.applyReply(s, b.id, 'А сколько это будет стоить?', null, '2026-11-05');
  assert.equal(r.action, 'manual');
  assert.equal(b.status, 'contacted');
  assert.equal(b.needsAttention, true);
  assert.equal(N.computeMetrics(s).replies.manual, 1);
});

test('REPLY-7: перенос записи по ответу обновляет запись без дубля', () => {
  const s = load();
  const o = contacted(s, 'C001', 'oil');
  N.applyReply(s, o.id, 'Да, во вторник в 11', null, TODAY);
  const r = N.applyReply(s, o.id, 'Не смогу, перенесите на четверг в 15:00', null, TODAY);
  assert.equal(r.action, 'rescheduled');
  assert.deepEqual([o.booking.date, o.booking.time], ['2026-10-22', '15:00']);
  assert.equal(s.events.filter(e => e.type === 'booking_created').length, 1);
  assert.equal(N.applyReply(s, o.id, 'Перенесите, пожалуйста', null, TODAY).action, 'manual', 'перенос без нового времени — менеджеру');
});

test('REPLY-8: ответ до отправки сообщения не принимается', () => {
  const s = load();
  const o = oppOf(s, 'C001', 'oil');
  assert.equal(N.applyReply(s, o.id, 'Да', null, TODAY).ok, false);
});

test('REPLY-9: LLM-разбор ответа и fallback на правила', async () => {
  const llm = async p => {
    assert.equal(p.input.text, 'Можно в начале следующей недели, лучше с утра?');
    assert.match(p.system, /2026-10-19 — понедельник/, 'модель получает календарь для дат');
    return { intent: 'book', date: '2026-10-19', time: '10:00', has_question: false, confidence: 0.86, summary: 'Записать на понедельник утром' };
  };
  const ctx = { service: 'Замена масла', vehicle: 'BMW 320i' };
  const cls = await N.classifyReplySmart('Можно в начале следующей недели, лучше с утра?', TODAY, llm, ctx);
  assert.deepEqual([cls.intent, cls.date, cls.time, cls.engine], ['book', '2026-10-19', '10:00', 'llm']);

  const past = N.fromLLMReply({ intent: 'book', date: '2026-01-01', time: '25:00', has_question: false, confidence: 2, summary: '' }, TODAY);
  assert.deepEqual([past.date, past.time, past.confidence], [null, null, 1], 'дата в прошлом и неверное время отбрасываются');

  const wrong = await N.classifyReplySmart('Спасибо, но больше не пишите', TODAY, async () => ({ intent: 'book', date: '', time: '', has_question: false, confidence: 0.9, summary: '' }));
  assert.equal(wrong.intent, 'opt_out', 'страховка: явный отказ от сообщений не перекрывается ошибкой модели');

  const fb = await N.classifyReplySmart('Не пишите мне', TODAY, async () => { throw new Error('Нет связи с Claude API'); });
  assert.deepEqual([fb.intent, fb.engine, fb.fallbackReason], ['opt_out', 'rules', 'Нет связи с Claude API']);
});

// ---------------- Сервер /api/llm ----------------

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'serve.js')], {
      env: Object.assign({ PATH: process.env.PATH, HOME: '/nonexistent-home' }, env), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', d => { out += d; if (out.includes('\n') && /AI:/.test(out)) resolve({ child, out }); });
    child.on('error', reject);
    setTimeout(() => reject(new Error('сервер не стартовал: ' + out)), 5000);
  });
}
async function api(port, url, body) {
  const r = await fetch(`http://127.0.0.1:${port}${url}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { status: r.status, data: await r.json() };
}

test('SRV-1: без ключа сервер честно сообщает, что LLM нет, и отвечает 503', async () => {
  const { child, out } = await startServer({ PORT: '5191' });
  try {
    assert.match(out, /AI: правила/);
    const st = await api(5191, '/api/llm/status');
    assert.equal(st.data.available, false);
    assert.match(st.data.reason, /ANTHROPIC_API_KEY|npm install/);
    assert.equal((await api(5191, '/api/llm/note', { note: 'x', serviceDate: '2026-01-01' })).status, 503);
    // версионированные пути из контракта (architecture/README.md, 2.3)
    assert.equal((await api(5191, '/api/v1/llm/status')).data.available, false);
    const v1 = await api(5191, '/api/v1/llm/reply', { text: 'Да, запишите на субботу в 11', today: '2026-12-16' });
    assert.equal(v1.status, 503);
    assert.equal(typeof v1.data.error, 'string');
  } finally { child.kill(); }
});

let sdkInstalled = true;
try { require.resolve('@anthropic-ai/sdk'); } catch (e) { sdkInstalled = false; }

test('SRV-2: с ключом сервер вызывает Claude API со схемой и отдаёт сырой JSON', { skip: !sdkInstalled && 'SDK не установлен — выполните npm install' }, async () => {
  const requests = [];
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      const answer = rawNote({ due_days: 14 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 10, output_tokens: 10 } }));
    });
  });
  await new Promise(r => fake.listen(5193, r));
  const { child } = await startServer({ PORT: '5192', ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:5193' });
  try {
    const st = await api(5192, '/api/llm/status');
    assert.equal(st.data.available, true);
    assert.equal(st.data.model, 'claude-opus-5-5');
    const r = await api(5192, '/api/llm/note', { note: 'Скрипят тормоза, глянуть недели через две', serviceDate: '2026-10-01' });
    assert.equal(r.status, 200);
    assert.equal(r.data.raw.due_days, 14);
    const sent = requests[0];
    assert.match(sent.url, /\/v1\/messages/);
    assert.match(sent.headers['x-api-key'] || sent.headers.authorization, /test-key/);
    assert.match(sent.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
    assert.equal(sent.body.model, 'claude-opus-5-5');
    assert.equal(sent.body.fallbacks, 'default');
    assert.equal(sent.body.output_config.format.type, 'json_schema');
    assert.deepEqual(sent.body.output_config.format.schema, N.NOTE_SCHEMA);
    assert.match(sent.body.messages[0].content, /Скрипят тормоза/);

    // Ответ клиента идёт тем же путём, со своей схемой.
    const rr = await api(5192, '/api/llm/reply', { text: 'Да, в субботу', today: TODAY, context: { service: 'Замена масла' } });
    assert.equal(rr.status, 200);
    assert.deepEqual(requests[1].body.output_config.format.schema, N.REPLY_SCHEMA);

    // Текст сообщения клиенту.
    const mm = await api(5192, '/api/llm/message', { firstName: 'Иван', vehicle: 'BMW 320i', service: 'замена масла', tone: 'short' });
    assert.equal(mm.status, 200);
    assert.deepEqual(requests[2].body.output_config.format.schema, N.MESSAGE_SCHEMA);
    assert.match(requests[2].body.messages[0].content, /BMW 320i/);
    assert.equal((await api(5192, '/api/llm/message', { vehicle: 'BMW' })).status, 400);
  } finally { child.kill(); fake.close(); }
});
