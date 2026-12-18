// Прогноз выручки, отправка всем уверенным, повторное напоминание, тексты от Claude.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const N = require('../src/core.js');

const TODAY = '2026-10-17';
const demo = fs.readFileSync(path.join(__dirname, '..', 'data', 'demo-history.csv'), 'utf8');
function load() { const s = N.createState(); N.importCSV(s, demo, 'test.csv', TODAY); return s; }
const oppOf = (s, c, cat) => s.opportunities.find(o => o.customerId === c && o.categoryId === cat && N.ACTIVE.includes(o.status));
const OPEN = ['new', 'reviewed', 'approved', 'failed'];
function contact(s, o) { assert.ok(N.approve(s, o.id).ok); assert.ok(N.send(s, o.id, { today: TODAY }).ok); return o; }

test('FC-1: прогноз — суммы очереди, просрочки и месяцев, конверсия 8%', () => {
  const s = load(), f = N.forecast(s, TODAY);
  const open = s.opportunities.filter(o => OPEN.includes(o.status) && !s.customers[o.customerId].optOut);
  const sum = l => l.reduce((a, o) => a + o.value, 0);
  assert.equal(f.rate, 0.08);
  assert.equal(f.overdue.total, sum(open.filter(o => o.dueDate < TODAY)));
  assert.ok(f.overdue.total > 0);
  assert.ok(Math.abs(f.queue.expected - f.queue.total * 0.08) < 1e-6);
  assert.deepEqual(f.months.map(m => m.key), ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
  assert.equal(f.months.reduce((a, m) => a + m.total, 0), sum(open.filter(o => o.dueDate >= TODAY && o.dueDate < '2027-04-01')));
  s.settings.conversionPct = 20;
  assert.equal(N.forecast(s, TODAY).rate, 0.2);
});

test('FC-2: отписавшиеся и уже записанные в прогноз не попадают', () => {
  const s = load(), before = N.forecast(s, TODAY).overdue.total;
  const o = oppOf(s, 'C001', 'oil');
  N.setOptOut(s, 'C001', true);
  assert.equal(N.forecast(s, TODAY).overdue.total, before - o.value);
});

test('BULK-1: план ничего не меняет, отправка совпадает с планом и не нарушает правила', () => {
  const s = load(), snap = JSON.stringify(s);
  const plan = N.bulkPlan(s, TODAY);
  assert.equal(JSON.stringify(s), snap);
  const r = N.bulkSend(s, TODAY);
  assert.ok(r.sent.length > 0);
  assert.deepEqual(r, plan);
  const m = N.computeMetrics(s);
  assert.equal(m.g4, 0);
  for (const { id } of r.sent) {
    const o = s.opportunities.find(x => x.id === id);
    assert.equal(o.status, 'contacted');
    assert.ok(o.confidence >= N.BULK_CONFIDENCE);
    assert.ok(o.reviewedAt && o.approvedAt);
  }
  assert.ok(r.blocked.some(b => b.reason === 'opt_out'));
  const clients = s.messages.map(x => x.customerId);
  assert.equal(new Set(clients).size, clients.length, 'одному клиенту — одно сообщение');
});

test('BULK-2: повтор не создаёт дублей, исключённые и заблокированные не тронуты', () => {
  const s = load();
  const first = N.bulkPlan(s, TODAY).sent[0].id;
  const r = N.bulkSend(s, TODAY, [first]);
  assert.deepEqual(r.skipped, [{ id: first }]);
  assert.equal(s.opportunities.find(o => o.id === first).status, 'new');
  for (const b of r.blocked) assert.equal(s.opportunities.find(o => o.id === b.id).status, 'new');
  const n = s.messages.length;
  N.bulkSend(s, TODAY, [first]);
  assert.equal(s.messages.length, n);
});

test('BULK-3: пауза между сообщениями действует на два предложения одного клиента', () => {
  const s = load();
  contact(s, oppOf(s, 'C002', 'oil'));
  const r = N.bulkSend(s, '2026-10-20');
  assert.equal(r.blocked.find(b => b.id === oppOf(s, 'C002', 'brakes').id).reason, 'cooldown');
});

test('REM-1: напоминание готовится через 3 дня молчания и отправляется один раз', () => {
  const s = load(), o = contact(s, oppOf(s, 'C001', 'oil'));
  N.recompute(s, '2026-10-19');
  assert.equal(o.reminder, undefined);
  assert.equal(N.sendReminder(s, o.id, 'Текст', { today: '2026-10-19' }).ok, false);
  N.recompute(s, '2026-10-20');
  assert.ok(N.reminderReady(s, o, '2026-10-20'));
  assert.match(o.reminder.draft, /Иван.*СТОП/s);
  assert.ok(N.sendReminder(s, o.id, o.reminder.draft, { today: '2026-10-20' }).ok);
  assert.equal(N.sendReminder(s, o.id, o.reminder.draft, { today: '2026-10-30' }).ok, false);
  N.recompute(s, '2026-10-30');
  assert.equal(N.reminderReady(s, o, '2026-10-30'), false);
  assert.equal(s.messages.filter(m => m.oppId === o.id).length, 2);
  assert.equal(N.computeMetrics(s).g4, 0);
  assert.equal(N.computeMetrics(s).contacted, 1);
  assert.ok(s.events.every(e => !JSON.stringify(e).includes('здравствуйте')));
});

test('REM-2: после ответа или отписки напоминания нет, после напоминания ответ принимается', () => {
  const a = load(), o = contact(a, oppOf(a, 'C001', 'oil'));
  N.applyReply(a, o.id, 'А сколько это будет стоить?', null, TODAY);
  N.recompute(a, '2026-10-25');
  assert.equal(o.reminder, undefined);
  const b = load(), p = contact(b, oppOf(b, 'C001', 'oil'));
  N.recompute(b, '2026-10-20');
  N.setOptOut(b, 'C001', true);
  assert.equal(N.reminderReady(b, p, '2026-10-20'), false);
  assert.equal(N.sendReminder(b, p.id, 'Текст', { today: '2026-10-20' }).ok, false);
  N.setOptOut(b, 'C001', false);
  assert.ok(N.sendReminder(b, p.id, 'Текст', { today: '2026-10-20' }).ok);
  assert.equal(N.applyReply(b, p.id, 'Да, запишите на субботу в 11', null, '2026-10-20').action, 'booked');
});

test('MSG-1: Claude получает машину, историю и тон, но не телефон и фамилию', async () => {
  const s = load(), o = oppOf(s, 'C002', 'brakes');
  let seen;
  const r = await N.generateMessageSmart(s, o.id, 'friendly', async p => { seen = p; return { text: 'Анна, добрый день! Это Автосервис «Мотор». Пора проверить тормозные диски Kia Rio. Когда вам удобно приехать?' }; });
  assert.equal(r.engine, 'llm');
  assert.match(r.text, /ответьте СТОП\.$/);
  assert.equal(seen.schema, N.MESSAGE_SCHEMA);
  assert.match(seen.user, /Kia Rio/);
  assert.match(seen.user, /Через 3 месяца проверить/);
  assert.match(seen.system, /дружелюбный/);
  assert.doesNotMatch(seen.user + seen.system, /Смирнова|916/);
});

test('MSG-2: без ключа, при ошибке и при выдуманной цене остаётся шаблон', async () => {
  const s = load(), o = oppOf(s, 'C001', 'oil'), template = N.generateMessage(s, o);
  assert.deepEqual(await N.generateMessageSmart(s, o.id, 'polite', null), { text: template, engine: 'rules', fallbackReason: null });
  const bad = [async () => { throw new Error('нет сети'); }, async () => ({ text: '' }), async () => ({ text: 'Иван, приезжайте на замену масла, для вас скидка 50% до конца недели!' }), async () => ({ text: 'Уважаемый клиент, приезжайте к нам на замену масла, будем рады!' })];
  for (const llm of bad) {
    const r = await N.generateMessageSmart(s, o.id, 'polite', llm);
    assert.equal(r.text, template);
    assert.equal(r.engine, 'rules');
    assert.ok(r.fallbackReason);
  }
  for (const tone of ['friendly', 'short']) assert.match(N.generateMessage(s, o, tone), /Иван.*BMW 320i.*СТОП/s);
});
