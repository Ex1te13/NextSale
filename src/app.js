/* NextSale MVP — интерфейс сервис-менеджера и владельца. Вся логика — в core.js. */
(function () {
  'use strict';
  const N = window.NextSale;
  const STORE = 'nextsale.mvp.v2-rub';
  const app = document.getElementById('app');

  let state = loadState();
  const ui = { view: 'queue', filter: 'today', openId: null, simulateFailure: false, lastImport: null, toast: null, playground: null, busy: null, reply: '', search: '', bulk: null, tone: 'polite' };

  // ---------- LLM (Claude через scripts/serve.js); без него всё работает на правилах ----------
  const LLM = {
    status: { available: false, reason: 'Проверяем подключение…' },
    async refresh() {
      try {
        const r = await fetch('api/v1/llm/status', { cache: 'no-store' });
        LLM.status = r.ok ? await r.json() : { available: false, reason: 'Сервер без LLM' };
      } catch (e) { LLM.status = { available: false, reason: 'Страница открыта без сервера (npm start)' }; }
      render();
    },
    async post(url, body) {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { LLM.refresh(); throw new Error(data.error || 'LLM недоступна'); }
      return data.raw;
    },
    // Функции для ядра: null → ядро сразу берёт правила.
    fn(task) { return LLM.status.available ? prompt => LLM.post('api/v1/llm/' + task, prompt.input) : null; },
  };

  // ---------- Хранилище (localStorage браузера) ----------
  function loadState() {
    try {
      const raw = localStorage.getItem(STORE);
      if (raw) { const s = JSON.parse(raw); s.inbound = s.inbound || []; s.noteMeta = s.noteMeta || {}; return s; }
    } catch (e) { /* приватный режим */ }
    return N.createState();
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* без сохранения */ } }

  // ---------- Утилиты ----------
  const today = () => N.todayISO();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rub = n => Math.round(n).toLocaleString('ru-RU') + '\u00a0₽';
  const pct = n => (n == null ? 'Нет данных' : Math.round(n * 100) + '%');
  const time = iso => new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const opp = id => state.opportunities.find(o => o.id === id);
  const DAY = 86400000;
  const daysTo = (iso, t) => Math.round((Date.parse(iso) - Date.parse(t)) / DAY);
  const plural = (n, one, few, many) => {
    const a = Math.abs(n) % 100, b = a % 10;
    return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many;
  };
  const count = (n, one, few, many) => `${n}\u00a0${plural(n, one, few, many)}`;

  // Названия для людей. Внутренние статусы и типы событий остаются в core.js как в SRS.
  const STATUS = {
    new: 'Новое', reviewed: 'Просмотрено', approved: 'Подтверждено', failed: 'Не отправлено', contacted: 'Ждём ответа',
    booked: 'Записан', completed: 'Визит завершён', rejected: 'Отклонено', declined: 'Клиент отказался', expired: 'Срок истёк',
  };
  const EVENTS = {
    import_completed: 'Файл загружен', notes_analyzed: 'Заметки разобраны', opportunity_created: 'Предложение создано',
    opportunity_reviewed: 'Карточка просмотрена', opportunity_rejected: 'Предложение отклонено', opportunity_expired: 'Срок истёк',
    message_approved: 'Сообщение подтверждено', message_sent: 'Сообщение отправлено', message_failed: 'Сбой отправки', send_blocked: 'Отправка заблокирована',
    reply_received: 'Получен ответ', reply_needs_manager: 'Нужен ответ менеджера', customer_declined: 'Клиент отказался',
    booking_created: 'Создана запись', booking_updated: 'Запись изменена', revenue_completed: 'Визит завершён',
    reminder_prepared: 'Напоминание подготовлено', reminder_sent: 'Напоминание отправлено', bulk_sent: 'Отправка всем уверенным',
    opt_out: 'Клиент отписался', opt_out_removed: 'Подписка возвращена',
  };
  const COLUMNS = { customer_id: 'код клиента', customer_name: 'клиент', vehicle_id: 'госномер или VIN', make_model: 'автомобиль', service_date: 'дата', service_name: 'работа', note: 'рекомендации' };
  // Тексты ядра приводим к словам интерфейса.
  function ru(text) {
    return String(text == null ? '' : text)
      .replace('Opportunity не найдена', 'Предложение не найдено')
      .replace('Opportunity закрыта', 'Предложение закрыто')
      .replace('Completed можно отметить только для Booked', 'Завершить можно только визит, на который есть запись')
      .replace('Opt-out включён, новые сообщения клиенту заблокированы', 'Клиент отписан, больше ему не пишем')
      .replace('Отказ от сообщений (opt-out)', 'Просит больше не писать')
      .replace(/ \((opt-out|Contacted|Contacted \/ Booked|нужен Approve)\)/g, '')
      .replace(/действует cooldown (\d+) дн\./, 'пауза между сообщениями $1 дн.')
      .replace(/в статусе (\w+)/, (m, s) => `в статусе «${STATUS[s.toLowerCase()] || s}»`)
      .replace(' → +', ', ещё ')
      .replace(/\b(customer_id|customer_name|vehicle_id|make_model|service_date|service_name|note)\b/g, (m, k) => COLUMNS[k]);
  }
  const statusText = o => `<span class="status s-${o.status}">${STATUS[o.status]}</span>`;

  function toast(text, kind) {
    ui.toast = { text: ru(text), kind: kind || 'ok', id: Date.now() };
    const id = ui.toast.id;
    setTimeout(() => { if (ui.toast && ui.toast.id === id) { ui.toast = null; render(); } }, 3800);
  }
  function result(r, okText) {
    if (r && r.ok === false) toast(r.error, 'err');
    else if (okText) toast(okText);
    save();
    render();
  }

  // ---------- Шапка ----------
  function header() {
    const tab = (v, label) => `<button class="tab" data-action="nav" data-view="${v}" ${ui.view === v ? 'aria-current="page"' : ''}>${label}</button>`;
    return `<header class="topbar">
      <div class="brand">NextSale</div>
      <nav class="tabs" aria-label="Разделы">
        ${tab('queue', 'Очередь')}${tab('import', 'Импорт и заметки')}${tab('dashboard', 'Результаты')}${tab('log', 'Журнал')}
      </nav>
      ${aiBadge()}
      <div class="shop">${esc(state.settings.shopName)}</div>
    </header>
    ${ui.busy ? `<div class="busy" role="status"><span class="spinner"></span>${esc(ui.busy)}</div>` : ''}`;
  }
  function aiBadge() {
    const st = LLM.status;
    const tip = st.available ? `Заметки механиков и ответы клиентов разбирает ${st.model}. Если модель недоступна, работают правила.${st.lastError ? ' Последняя ошибка: ' + st.lastError : ''}` : 'Заметки и ответы клиентов разбираются по правилам';
    const label = st.available ? (st.lastError ? 'AI: Claude, ошибка' : 'AI: Claude') : 'AI: правила';
    return `<div class="ai-badge ${st.available ? (st.lastError ? 'warn' : 'on') : ''}" title="${esc(tip)}"><i></i>${label}</div>`;
  }

  // ---------- Очередь (US-03, FR-05) ----------
  // Шкала срока: полгода назад … 3 месяца вперёд (раньше 180 дней предложение истекает).
  const SCALE = { from: -180, to: 90 };
  const pos = d => ((Math.max(SCALE.from, Math.min(SCALE.to, d)) - SCALE.from) / (SCALE.to - SCALE.from)) * 100;
  const lateness = d => (d < 0 ? `просрочено на ${count(-d, 'день', 'дня', 'дней')}` : d === 0 ? 'срок сегодня' : `через ${count(d, 'день', 'дня', 'дней')}`);
  const openStatus = o => ['new', 'reviewed', 'approved', 'failed'].includes(o.status);

  // Список на экране: те, кто ждёт ответа, сверху; поиск — по имени, машине, телефону и работе.
  function visible(t) {
    const q = ui.search.trim().toLowerCase(), digits = q.replace(/\D/g, '');
    const base = ui.filter === 'reply' ? N.getQueue(state, t, 'active').filter(o => o.needsAttention)
      : ui.filter === 'remind' ? N.getQueue(state, t, 'active').filter(o => N.reminderReady(state, o, t)) : N.getQueue(state, t, ui.filter);
    const list = q ? base.filter(o => {
      const c = state.customers[o.customerId], v = state.vehicles[o.vehicleId];
      return `${c.name} ${v.makeModel} ${o.title}`.toLowerCase().includes(q)
        || (digits.length > 2 && /^[\d\s()+-]+$/.test(q) && String(c.phone || '').replace(/\D/g, '').includes(digits));
    }) : base;
    const rank = o => (o.needsAttention ? 0 : N.reminderReady(state, o, t) ? 1 : 2);
    return list.map((o, i) => [rank(o), i, o]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  }
  const canWrite = o => openStatus(o) && !state.customers[o.customerId].optOut;
  // Следующий, кому можно написать: после текущего по списку, затем с начала.
  function nextId() {
    const list = visible(today()), i = list.findIndex(o => o.id === ui.openId);
    const next = list.slice(i + 1).concat(list.slice(0, Math.max(0, i))).find(o => canWrite(o) && preflight(o).ok);
    return next ? next.id : null;
  }
  // Можно ли будет отправить, если менеджер подтвердит текст прямо сейчас.
  function preflight(o) {
    const as = Object.assign({}, o, { status: 'approved', approvedText: o.draft });
    return N.canSend(Object.assign({}, state, { opportunities: state.opportunities.map(x => (x.id === o.id ? as : x)) }), o.id, today());
  }

  function queueView() {
    if (!state.opportunities.length) return emptyState();
    const t = today();
    const list = visible(t);
    const todayList = N.getQueue(state, t);
    const toSend = todayList.filter(canWrite);
    const overdue = toSend.filter(o => o.dueDate < t).length;
    const attention = N.getQueue(state, t, 'active').filter(o => o.needsAttention).length;
    const remind = N.getQueue(state, t, 'active').filter(o => N.reminderReady(state, o, t)).length;
    const sure = ui.bulk ? 0 : N.bulkPlan(state, t).sent.length;
    const potential = toSend.reduce((a, o) => a + o.value, 0);
    const filter = (f, label, n) => `<button data-action="filter" data-filter="${f}" class="${f === 'reply' ? 'urgent' : ''}" aria-pressed="${ui.filter === f}">${label} <span>${n}</span></button>`;
    const open = !!opp(ui.openId);

    return `<div class="page-head">
      <h1>Кому написать сегодня</h1>
      <p>${toSend.length
        ? `${plural(toSend.length, 'Ждёт', 'Ждут', 'Ждут')} отправки ${count(toSend.length, 'предложение', 'предложения', 'предложений')}${overdue ? `, из них с прошедшим сроком: ${overdue}` : ''}. Если все клиенты приедут, это около <strong>${rub(potential)}</strong>.`
        : 'Все сообщения отправлены. Новые предложения появятся, когда подойдёт срок.'}</p>
      ${sure ? `<div class="row-btns"><button class="btn primary" data-action="bulk">Отправить всем уверенным (${sure})</button></div>` : ''}
    </div>
    ${bulkPanel()}
    <div class="desk ${open ? 'is-open' : ''}">
      <section class="queue" aria-label="Очередь предложений">
        <div class="filters">
          ${filter('today', 'К работе', todayList.length)}
          ${attention || ui.filter === 'reply' ? filter('reply', 'Нужен ответ', attention) : ''}
          ${remind || ui.filter === 'remind' ? filter('remind', 'Пора напомнить', remind) : ''}
          ${filter('active', 'Все активные', N.getQueue(state, t, 'active').length)}
          ${filter('closed', 'Закрытые', N.getQueue(state, t, 'closed').length)}
          <div class="find"><input type="search" id="search" value="${esc(ui.search)}" placeholder="Имя, машина или телефон" aria-label="Поиск в очереди"></div>
        </div>
        <div class="qhead" aria-hidden="true">
          <span>Клиент</span><span>Что предложить</span>
          <span class="axis"><i style="left:0">полгода назад</i><i style="left:${pos(0)}%">сегодня</i><i style="left:100%">через 3 мес.</i></span>
          <span class="num">Сумма</span><span>Статус</span>
        </div>
        ${list.map(o => row(o, t)).join('') || `<p class="nothing">${ui.search.trim() ? 'Никого не нашли. Проверьте запрос или откройте «Все активные».' : ui.filter === 'reply' ? 'На все вопросы клиентов вы ответили.' : ui.filter === 'remind' ? 'Сейчас напоминать некому.' : ui.filter === 'closed' ? 'Закрытых предложений пока нет.' : 'Здесь пусто: подходящих по сроку предложений нет.'}</p>`}
      </section>
      ${open ? detail() : ''}
    </div>`;
  }
  // Отправка всем уверенным: сначала список на странице, потом одно подтверждение.
  const BLOCK = { opt_out: 'просили не писать', cooldown: 'пауза между сообщениями', confidence: 'низкая уверенность, проверьте сами', error: 'не удалось отправить' };
  const blockedText = list => Object.entries(BLOCK).map(([k, label]) => [label, list.filter(x => x.reason === k).length]).filter(x => x[1]).map(([label, n]) => `${label}: ${n}`).join(', ');
  function bulkPanel() {
    const b = ui.bulk;
    if (!b) return '';
    if (b.done) {
      return `<section class="sheet bulk" aria-label="Итог отправки"><h2>Отправлено сообщений: ${b.done.sent.length}</h2>
        ${b.done.blocked.length ? `<p>Не отправлено: ${b.done.blocked.length} (${blockedText(b.done.blocked)}).</p>` : ''}
        ${b.done.skipped.length ? `<p>Вы исключили: ${b.done.skipped.length}.</p>` : ''}
        <p class="hint">Демо-канал, наружу ничего не ушло. Ответы клиентов появятся в их карточках.</p>
        <div class="row-btns"><button class="btn" data-action="bulk-cancel">Понятно</button></div></section>`;
    }
    const all = N.bulkPlan(state, today()).sent.map(x => x.id).concat(b.skip);
    const plan = N.bulkPlan(state, today(), b.skip);
    const going = new Set(plan.sent.map(x => x.id));
    const items = N.getQueue(state, today()).filter(o => going.has(o.id) || (b.skip.includes(o.id) && all.includes(o.id)));
    return `<section class="sheet bulk" aria-label="Отправка всем уверенным">
      <h2>Проверьте, кому уйдут сообщения</h2>
      <p class="lead">Здесь предложения с уверенностью от ${Math.round(N.BULK_CONFIDENCE * 100)}%. Снимите галочку, чтобы не писать клиенту. Нажмите на имя, чтобы прочитать текст.</p>
      <ul>${items.map(o => `<li><input type="checkbox" data-action="bulk-skip" data-id="${o.id}" aria-label="Отправить: ${esc(state.customers[o.customerId].name)}" ${b.skip.includes(o.id) ? '' : 'checked'}>
        <details><summary><b>${esc(state.customers[o.customerId].name)}</b> ${esc(state.vehicles[o.vehicleId].makeModel)}, ${esc(o.title)}</summary><div class="bubble out">${esc(o.draft)}</div></details><span class="num">${rub(o.value)}</span></li>`).join('')}</ul>
      ${plan.blocked.length ? `<p class="hint">Не уйдут по правилам: ${plan.blocked.length} (${blockedText(plan.blocked)}).</p>` : ''}
      <div class="row-btns"><button class="btn primary" data-action="bulk-send" ${plan.sent.length ? '' : 'disabled'}>Подтвердить и отправить: ${plan.sent.length}</button><button class="btn quiet" data-action="bulk-cancel">Отмена</button></div>
    </section>`;
  }
  function row(o, t) {
    const c = state.customers[o.customerId], v = state.vehicles[o.vehicleId];
    const d = daysTo(o.dueDate, t);
    const live = openStatus(o);
    const a = Math.min(pos(d), pos(0)), b = Math.max(pos(d), pos(0));
    return `<button class="opp ${live ? '' : 'calm'}" data-action="open" data-id="${o.id}" ${ui.openId === o.id ? 'aria-current="true"' : ''} title="${esc(N.positionReason(o, t))}">
      <span class="who"><b>${esc(c.name)}</b><small>${esc(v.makeModel)}</small></span>
      <span class="svc"><b>${esc(o.title)}</b><small class="${d < 0 && live ? 'late' : ''}">${live ? lateness(d) : 'срок ' + N.fmtDate(o.dueDate)}</small></span>
      <span class="track ${d < 0 ? 'past' : 'ahead'}" aria-hidden="true"><i class="span" style="left:${a}%;width:${b - a}%"></i><i class="now" style="left:${pos(0)}%"></i><i class="due" style="left:${pos(d)}%"></i></span>
      <span class="num val">${rub(o.value)}</span>
      <span class="state">${o.needsAttention ? `<span class="status s-failed">Нужен ваш ответ</span>${o.status === 'booked' ? '<small>клиент записан</small>' : ''}` : N.reminderReady(state, o, t) ? '<span class="status s-remind">Пора напомнить</span><small>клиент молчит</small>' : statusText(o)}${o.needsAttention ? '' : c.optOut && live ? '<small>просил не писать</small>' : o.booking && o.booking.source === 'reply' && o.status === 'booked' ? '<small>по ответу клиента</small>' : ''}</span>
    </button>`;
  }
  function emptyState() {
    return `<section class="empty">
      <div class="tag" aria-hidden="true">
        <p class="tag-title">Следующая замена масла</p>
        <dl><div><dt>Дата</dt><dd class="blank"></dd></div><div><dt>Пробег</dt><dd class="blank"></dd></div></dl>
      </div>
      <div>
        <h1>Клиент забудет про&nbsp;бирку под&nbsp;капотом. NextSale&nbsp;напомнит</h1>
        <p>Загрузите историю заказов в CSV. NextSale найдёт, кому пора на обслуживание, прочитает заметки механиков и подготовит сообщения.</p>
        <div class="row-btns">
          <button class="btn primary" data-action="demo">Загрузить демо-автосервис</button>
          <button class="btn" data-action="nav" data-view="import">Загрузить свой CSV</button>
        </div>
      </div>
    </section>`;
  }

  // ---------- Карточка предложения (US-04…US-08) ----------
  function detail() {
    const o = opp(ui.openId);
    const c = state.customers[o.customerId], v = state.vehicles[o.vehicleId];
    const t = today(), d = daysTo(o.dueDate, t);
    const steps = [['new', 'Найдено'], ['reviewed', 'Просмотрено'], ['contacted', 'Отправлено'], ['booked', 'Запись'], ['completed', 'Визит']];
    const idx = steps.findIndex(s => s[0] === (['failed', 'approved'].includes(o.status) ? 'reviewed' : o.status));
    const closed = ['rejected', 'expired', 'declined'].includes(o.status);
    const history = state.events.filter(e => e.oppId === o.id || (e.customerId === o.customerId && /opt_out/.test(e.type)));
    const KIND = { note: 'Заметка механика', mileage: 'По пробегу', interval: 'По времени' };

    return `<aside class="detail" data-id="${o.id}" aria-label="Карточка предложения">
      <div class="dhead">
        <div>
          <h2>${esc(c.name)}</h2>
          <p>${esc(v.makeModel)}, ${c.phone ? `<a href="tel:${esc(c.phone.replace(/[^+\d]/g, ''))}">${esc(c.phone)}</a>` : 'телефон не указан'}</p>
        </div>
        <div class="dnav">
          ${nextId() ? '<button class="btn" data-action="next" title="Следующий, кому можно написать">Следующий</button>' : ''}
          <button class="btn quiet" data-action="close">Закрыть</button>
        </div>
      </div>

      <div class="tag">
        <p class="tag-title">${esc(o.title)}</p>
        <dl>
          <div><dt>Срок</dt><dd>${N.fmtDate(o.dueDate)}</dd></div>
          <div><dt>Пробег</dt><dd>${v.mileage ? v.mileage.toLocaleString('ru-RU') + ' км' : 'нет данных'}</dd></div>
          <div><dt>Сумма</dt><dd>≈ ${rub(o.value)}</dd></div>
        </dl>
        ${openStatus(o) ? `<p class="tag-note">${lateness(d)[0].toUpperCase() + lateness(d).slice(1)}</p>` : ''}
      </div>

      ${closed ? `<div class="note-box">${o.status === 'rejected' ? 'Вы отклонили предложение, сообщение не отправлялось.' : o.status === 'declined' ? `Клиент отказался. ${esc(ru(o.declineReason || 'Услуга не нужна'))}.` : 'Срок прошёл больше полугода назад, предложение закрыто.'}</div>`
        : `<ol class="stepper" aria-label="Этапы">${steps.map(([, label], i) => `<li class="${i < idx ? 'done' : i === idx ? 'cur' : ''}" ${i === idx ? 'aria-current="step"' : ''}>${label}</li>`).join('')}</ol>`}

      ${messageBlock(o, c, t)}
      ${replyBlock(o, t)}
      ${bookingBlock(o, t)}

      <section class="block">
        <h3>Почему пора</h3>
        <ul class="reasons">
          ${o.reasons.map((r, i) => `<li>
            <span class="kind">${KIND[r.kind]}${i === 0 && o.reasons.length > 1 ? '<em>задаёт срок</em>' : ''}</span>
            <div><b>${esc(r.title)}</b>
            <p>${esc(ru(r.detail))}</p>
            <small>Срок ${N.fmtDate(r.dueDate)}, уверенность ${Math.round(r.confidence * 100)}%. ${r.sourceRow ? `Строка ${r.sourceRow} в ${esc(r.sourceFile)}` : 'Из завершённого визита'}</small></div>
          </li>`).join('')}
        </ul>
      </section>

      <section class="block">
        <h3>История</h3>
        <ul class="history">${history.map(e => `<li><time>${time(e.at)}</time><span>${EVENTS[e.type] || esc(e.type)}${e.engine ? (e.engine === 'llm' ? ', разобрал Claude' : ', разобран по правилам') : ''}</span></li>`).join('') || '<li>Событий пока нет</li>'}</ul>
        <label class="check">
          <input type="checkbox" data-action="optout" data-customer="${c.id}" ${c.optOut ? 'checked' : ''}>
          <span>Клиент просил не писать</span>
        </label>
      </section>
    </aside>`;
  }

  function messageBlock(o, c, t) {
    const msgs = state.messages.filter(m => m.oppId === o.id);
    const sent = msgs.find(x => x.status === 'sent' && x.kind !== 'reminder');
    if (sent) {
      return `<section class="block"><h3>Переписка</h3>
        <div class="bubble out">${esc(sent.text)}</div>
        <small class="meta right">${esc(sent.channel)}, ${time(sent.at)}${sent.attempts > 1 ? `, с ${sent.attempts}-й попытки` : ''}</small>
        ${reminderBlock(o, msgs, t)}
        ${o.needsAttention ? `<div class="row-btns"><button class="btn primary" data-action="answered" data-id="${o.id}">Я ответил клиенту</button></div>` : ''}</section>`;
    }
    if (!openStatus(o)) return '';
    const check = preflight(o);
    const failed = msgs.find(x => x.status === 'failed');
    return `<section class="block">
      <h3><label for="msg-text">Сообщение клиенту</label></h3>
      <textarea id="msg-text" data-action="draft" data-id="${o.id}" rows="7">${esc(o.draft)}</textarea>
      <div class="tone"><label for="tone">Тон</label>
        <select id="tone">${[['polite', 'Вежливый'], ['friendly', 'Дружелюбный'], ['short', 'Короткий']].map(([k, l]) => `<option value="${k}" ${ui.tone === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="btn" data-action="write" data-id="${o.id}" ${ui.busy ? 'disabled' : ''}>${LLM.status.available ? 'Написать с Claude' : 'Переписать текст'}</button>
        <small>${o.draftEngine === 'llm' ? 'Текст написал Claude' : 'Текст по шаблону'}</small></div>
      ${failed ? `<div class="note-box err">${esc(ru(failed.error || 'Канал не принял сообщение'))}. Отправьте ещё раз, дубля не будет.</div>` : ''}
      ${!check.ok ? `<div class="note-box warn">${esc(ru(check.error))}</div>` : ''}
      <div class="row-btns">
        <button class="btn primary" data-action="send" data-id="${o.id}" ${check.ok ? '' : 'disabled'}>${failed ? 'Отправить ещё раз' : 'Подтвердить и отправить'}</button>
        ${o.draft !== o.generated ? `<button class="btn" data-action="regen" data-id="${o.id}">Вернуть исходный текст</button>` : ''}
        <button class="btn quiet danger" data-action="reject" data-id="${o.id}">Отклонить</button>
      </div>
      <p class="hint">Текст можно поправить. Канал: ${esc(state.settings.channel)}.</p>
      ${check.ok ? `<label class="check"><input type="checkbox" data-action="simfail" ${ui.simulateFailure ? 'checked' : ''}> <span>Имитировать сбой канала (для демо)</span></label>` : ''}
    </section>`;
  }

  function reminderBlock(o, msgs, t) {
    const second = msgs.find(m => m.kind === 'reminder' && m.status === 'sent');
    if (second) return `<div class="bubble out second">${esc(second.text)}</div><small class="meta right">Напоминание, ${esc(second.channel)}, ${time(second.at)}</small>`;
    if (N.reminderReady(state, o, t)) {
      return `<div class="remind"><label for="rem-text"><b>Клиент молчит, можно напомнить один раз</b></label>
        <textarea id="rem-text" data-id="${o.id}" rows="4">${esc(o.reminder.draft)}</textarea>
        <div class="row-btns"><button class="btn primary" data-action="remind" data-id="${o.id}">Отправить напоминание</button><button class="btn quiet" data-action="remind-no" data-id="${o.id}">Не напоминать</button></div></div>`;
    }
    const waiting = o.status === 'contacted' && !o.reminder && !(state.inbound || []).some(r => r.oppId === o.id);
    return waiting ? `<p class="hint">Если клиент не ответит ${N.REMINDER_AFTER_DAYS} дня, NextSale подготовит одно напоминание. <button class="link" data-action="skip-days" data-id="${o.id}">Промотать ${N.REMINDER_AFTER_DAYS} дня (для демо)</button></p>` : '';
  }

  // Ответ клиента: демо-канал — менеджер вставляет ответ, NextSale сам ставит запись / opt-out / закрывает.
  const REPLY_SAMPLES = ['Да, запишите на субботу в 11', 'Давайте завтра после обеда', 'Спасибо, уже сделал в другом сервисе', 'Не пишите мне больше', 'А сколько это будет стоить?'];
  function replyBlock(o) {
    const replies = (state.inbound || []).filter(r => r.oppId === o.id);
    const canReply = ['contacted', 'booked'].includes(o.status);
    if (!replies.length && !canReply) return '';
    return `<section class="thread">
      ${replies.map(r => `<div class="reply">
        <div class="bubble in">${esc(r.text)}</div>
        <div class="outcome act-${r.action}"><b>${esc(ru(r.note || r.summary))}</b>
          <small>Понято как: ${esc(ru(r.summary))}. Разобрал${r.engine === 'llm' ? ' Claude' : 'и правила'}, уверенность ${Math.round(r.confidence * 100)}%${r.fallbackReason ? `. Claude недоступен: ${esc(r.fallbackReason)}` : ''}</small></div>
      </div>`).join('')}
      ${canReply ? `<div class="reply-form">
        <label for="reply-text">Ответ клиента</label>
        <textarea id="reply-text" rows="2" placeholder="Например: да, запишите на субботу в 11">${esc(ui.reply)}</textarea>
        <div class="samples">${REPLY_SAMPLES.map(x => `<button class="sample" data-action="reply-sample" data-text="${esc(x)}">${esc(x)}</button>`).join('')}</div>
        <button class="btn ${o.status === 'contacted' ? 'primary' : ''}" data-action="reply" data-id="${o.id}" ${ui.busy ? 'disabled' : ''}>Получить ответ клиента</button>
        <p class="hint">Это демо-канал. В пилоте ответы придут из SMS, MAX или Telegram сами.</p>
      </div>` : ''}
    </section>`;
  }

  function bookingBlock(o, t) {
    if (o.status === 'contacted' || o.status === 'booked') {
      const booked = o.status === 'booked';
      const b = o.booking || { date: N.addDays(t, 3), time: '10:00' };
      return `<section class="block">
        <h3>${booked ? (o.booking.tentative ? 'Предварительная запись, уточните время' : 'Запись') : 'Записать вручную'}</h3>
        <div class="form-row">
          <label>Дата<input type="date" id="bk-date" value="${b.date}" min="${t}"></label>
          <label>Время<input type="time" id="bk-time" value="${b.time}"></label>
          <button class="btn" data-action="book" data-id="${o.id}">${booked ? 'Изменить запись' : 'Сохранить запись'}</button>
        </div>
        ${booked ? `<div class="form-row">
          <label>Сумма заказа, ₽<input type="number" id="rev" min="0" step="1" value="${o.value}"></label>
          <button class="btn primary" data-action="complete" data-id="${o.id}">Завершить визит</button>
        </div>` : ''}
      </section>`;
    }
    if (o.status === 'completed') {
      return `<section class="block"><h3>Визит завершён</h3>
        <p class="earned">${rub(o.revenue)}</p>
        <p class="hint">Клиент приезжал ${N.fmtDate(o.booking.date)} в ${esc(o.booking.time)}. Работа добавлена в историю, от неё считается следующий срок.</p></section>`;
    }
    return '';
  }

  // ---------- Импорт и AI Notes (US-01, US-02) ----------
  const NOTE_SAMPLES = ['Клиент жаловался на скрип при торможении, глянуть недели через две', 'На следующем ТО обязательно поменять ремень ГРМ, уже трещины', 'Резина лысая, до холодов переобуть', 'Всё сделали, замечаний нет'];
  function importView() {
    const r = ui.lastImport;
    const notes = state.services.filter(s => s.note).map(s => ({ s, fw: state.futureWork[s.key] }));
    const pg = ui.playground;
    return `<div class="page-head"><h1>Импорт и заметки</h1><p>Выгрузите заказ-наряды из 1С, Excel или своей CRM в CSV. Повторная загрузка не создаёт дублей.</p></div>
    <section class="sheet split">
      <div>
        <label class="drop" id="drop">
          <input type="file" accept=".csv,text/csv" data-action="file">
          <b>Перетащите CSV сюда</b><span>или нажмите, чтобы выбрать файл</span>
        </label>
        <div class="row-btns">
          <button class="btn primary" data-action="demo">Демо-история</button>
          <button class="btn" data-action="demo-errors">Файл с ошибками</button>
          <button class="btn quiet" data-action="template">Скачать шаблон</button>
        </div>
        <details class="spec"><summary>Какие колонки нужны</summary>
          <p>Обязательно: код клиента, клиент, госномер или VIN, автомобиль, дата и хотя бы одна из колонок «Работа» или «Рекомендации».</p>
          <p>По желанию: телефон, пробег, сумма, «Не писать». Даты в виде 31.12.2026. Подойдёт обычный CSV из Excel.</p>
        </details>
      </div>
      <div>
        <h2>Что загрузилось</h2>
        ${r ? (r.ok === false && r.error ? `<div class="note-box err">${esc(ru(r.error))}</div>` : `
          <dl class="tally">
            <div><dt>Загружено строк</dt><dd>${r.imported}</dd></div>
            <div><dt>Пропущено дублей</dt><dd>${r.duplicates}</dd></div>
            <div class="${r.errors.length ? 'bad' : ''}"><dt>Строк с ошибками</dt><dd>${r.errors.length}</dd></div>
            <div><dt>Новых предложений</dt><dd>${r.recompute.created}</dd></div>
            ${r.notes ? `<div><dt>Заметок разобрал Claude</dt><dd>${r.notes.llm}</dd></div><div><dt>Заметок по правилам</dt><dd>${r.notes.rules}</dd></div>` : ''}
          </dl>
          ${r.errors.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>Строка</th><th>Что исправить</th></tr></thead><tbody>${r.errors.map(e => `<tr><td>${e.row}</td><td>${esc(ru(e.message))}</td></tr>`).join('')}</tbody></table></div>` : ''}
          ${r.recompute.created ? '<button class="btn primary" data-action="nav" data-view="queue">Открыть очередь</button>' : ''}`)
        : '<p class="hint">После загрузки здесь будет отчёт: сколько строк принято, какие отклонены и почему.</p>'}
        ${state.imports.length ? `<details class="spec"><summary>Прошлые загрузки</summary><div class="scroll"><table class="tbl"><thead><tr><th>Файл</th><th>Когда</th><th class="num">Строк</th><th class="num">Дублей</th><th class="num">Ошибок</th></tr></thead><tbody>
          ${state.imports.slice().reverse().map(i => `<tr><td>${esc(i.file)}</td><td>${time(i.at)}</td><td class="num">${i.imported}</td><td class="num">${i.duplicates}</td><td class="num">${i.errors}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      </div>
    </section>

    <section class="sheet">
      <h2>Проверить заметку механика</h2>
      <div class="playground">
        <label>Заметка<textarea id="pg-note" rows="2">${esc(pg ? pg.note : 'Через 3 месяца проверить передние тормозные диски')}</textarea></label>
        <label>Дата визита<input type="date" id="pg-date" value="${pg ? pg.date : today()}"></label>
        <button class="btn primary" data-action="parse" ${ui.busy ? 'disabled' : ''}>Разобрать заметку</button>
      </div>
      <div class="samples">${NOTE_SAMPLES.map(x => `<button class="sample" data-action="pg-sample" data-text="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      ${pg && 'rules' in pg ? `<div class="pg-compare">${pg.llm !== undefined ? playgroundResult(pg.llm, 'Claude') : ''}${playgroundResult(pg.rules, pg.fallbackReason ? `Правила (Claude недоступен: ${pg.fallbackReason})` : 'Правила')}</div>` : ''}
    </section>

    ${notes.length ? `<section class="sheet">
      <h2>Заметки из загруженной истории</h2>
      <div class="scroll"><table class="tbl notes"><thead><tr><th>Клиент</th><th>Заметка механика</th><th>Работа</th><th>Срок</th><th class="num">Уверенность</th><th>Результат</th><th>Кто разобрал</th></tr></thead><tbody>
        ${notes.map(({ s, fw }) => `<tr>
          <td><b>${esc(state.customers[s.customerId].name)}</b><small>${esc(state.vehicles[s.vehicleId].makeModel)}, ${N.fmtDate(s.serviceDate)}</small></td>
          <td>${esc(s.note)}</td>
          <td>${fw ? esc(work(fw)) : ''}</td>
          <td>${fw && fw.dueDate ? N.fmtDate(fw.dueDate) + `<small>${esc(fw.dueInterval)}</small>` : ''}</td>
          <td class="num">${fw ? Math.round(fw.confidence * 100) + '%' : ''}</td>
          <td>${!fw ? '<span class="status">Работ не нужно</span>' : fw.needsReview ? `<span class="status s-failed">Проверить вручную</span><small>${esc(fw.reviewReason)}</small>` : '<span class="status s-completed">В очередь</span>'}${fw && fw.llmReason ? `<small>${esc(fw.llmReason)}</small>` : ''}</td>
          <td>${engine(fw, (state.noteMeta || {})[s.key])}</td>
        </tr>`).join('')}</tbody></table></div>
    </section>` : ''}`;
  }
  const work = fw => fw.serviceType.replace('/?', ', работа не определена').replace('/', ': ') + (fw.detail ? `, ${fw.detail}` : '');
  function engine(fw, meta) {
    const e = (fw && fw.engine) || (meta && meta.engine) || 'rules';
    return e === 'llm' ? 'Claude' : `Правила${meta && meta.fallbackReason ? `<small>${esc(meta.fallbackReason)}</small>` : ''}`;
  }
  function playgroundResult(fw, title) {
    return `<div class="pg-col ${!fw ? 'none' : fw.needsReview ? 'review' : 'found'}"><h3>${esc(title)}</h3>
      ${!fw ? '<p>Рекомендаций на будущее не найдено.</p>' : `
      <p class="pg-work">${esc(work(fw))}</p>
      <p>${fw.dueDate ? `Срок ${N.fmtDate(fw.dueDate)} (${esc(fw.dueInterval || '')})` : 'Срок не определён'}, уверенность ${Math.round(fw.confidence * 100)}%</p>
      <p><b>${fw.needsReview ? 'Проверить вручную: ' + esc(fw.reviewReason) : 'Попадёт в очередь'}</b></p>
      ${fw.llmReason ? `<p class="hint">${esc(fw.llmReason)}</p>` : ''}`}</div>`;
  }

  // ---------- Прогноз выручки ----------
  function forecastBlock() {
    const f = N.forecast(state, today());
    const rows = [Object.assign({ label: 'Уже просрочено', late: true }, f.overdue)].concat(f.months.map((m, i) => Object.assign({
      label: (s => s[0].toUpperCase() + s.slice(1))(new Date(m.key + '-15T12:00:00').toLocaleDateString('ru-RU', { month: 'long' })) + (i === 0 ? ', до конца месяца' : ''),
    }, m)));
    const max = Math.max(1, ...rows.map(r => r.total));
    const p = Math.round(f.rate * 100);
    return `<section class="sheet">
      <h2>Прогноз выручки</h2>
      <dl class="money">
        <div><dt>Сейчас в очереди</dt><dd>${rub(f.queue.total)}</dd></div>
        <div><dt>Вернётся, если запишутся ${p}%</dt><dd>${rub(f.queue.expected)}</dd></div>
        <div class="late"><dt>Просрочено, ещё можно вернуть</dt><dd>${rub(f.overdue.total)}</dd></div>
        <div><dt>Упущено, прошло больше полугода</dt><dd>${rub(f.expired.total)}</dd></div>
      </dl>
      <div class="scroll"><table class="tbl forecast"><thead><tr><th>Когда подходит срок</th><th><span class="sr">График суммы</span></th><th class="num">Предложений</th><th class="num">Сумма</th><th class="num">При ${p}%</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td>${r.label}</td><td class="plot" title="${esc(r.label)}: ${rub(r.total)}"><i class="${r.late ? 'late-bar' : ''}" style="width:${(r.total / max) * 100}%"></i></td><td class="num">${r.count}</td><td class="num">${rub(r.total)}</td><td class="num"><b>${rub(r.expected)}</b></td></tr>`).join('')}
      </tbody></table></div>
      <div class="form-row"><label>Сколько клиентов запишется, %<input type="number" id="set-conv" min="0" max="100" value="${state.settings.conversionPct == null ? 8 : state.settings.conversionPct}"></label><button class="btn" data-action="conversion">Пересчитать</button></div>
      <p class="hint">8% — цель пилота, а не измеренный результат. Клиенты, которые просили не писать, не учитываются.</p>
    </section>`;
  }

  // ---------- Результаты пилота (US-08, US-10) ----------
  function dashboardView() {
    const m = N.computeMetrics(state);
    const maxF = Math.max(1, ...m.funnel.map(f => f[1]));
    const FUNNEL = ['Найдено предложений', 'Просмотрено', 'Подтверждено', 'Отправлено', 'Записались', 'Приехали'];
    const done = state.opportunities.filter(o => o.status === 'completed');
    const goal = (id, title, raw, value, target, ok, sub) => `<tr class="${raw == null ? 'nodata' : ok ? 'ok' : 'below'}">
      <td><b>${title}</b><small>${id}. ${sub}</small></td><td class="num big">${raw == null ? '' : value}</td><td class="num">${target}</td>
      <td><span class="verdict">${raw == null ? 'Пока нет данных' : ok ? 'Цель достигнута' : 'Ниже цели'}</span></td></tr>`;
    const v = m.violations;
    return `<div class="page-head"><h1>Результаты пилота</h1><p>${done.length ? `NextSale вернул ${count(done.length, 'клиента', 'клиентов', 'клиентов')} и принёс <strong>${rub(m.revenue)}</strong> при цене подписки ${rub(m.saasPrice)} в месяц.` : `Завершённых визитов пока нет. Выручка появится здесь, когда первый клиент приедет по сообщению NextSale.`}</p></div>
    <section class="sheet">
      <h2>Цели</h2>
      <div class="scroll"><table class="tbl goals"><thead><tr><th>Показатель</th><th class="num">Сейчас</th><th class="num">Цель</th><th>Итог</th></tr></thead><tbody>
      ${goal('G-1', 'Выручка к цене подписки', m.g1, m.g1 == null ? '' : m.g1.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '×', 'от 5×', m.g1 >= 5, `${rub(m.revenue)} при цене ${rub(m.saasPrice)} в месяц`)}
      ${goal('G-2', 'Предложения, которые менеджер одобрил', m.g2, pct(m.g2), 'от 70%', m.g2 >= 0.7, `${m.approved} из ${m.reviewed} решений`)}
      ${goal('G-3', 'Записались после сообщения', m.g3, pct(m.g3), 'от 8%', m.g3 >= 0.08, `Записей: ${m.booked}, отправлено: ${m.contacted}`)}
      ${goal('G-4', 'Нарушения правил отправки', m.g4, String(m.g4), '0', m.g4 === 0, `Без подтверждения ${v.withoutApprove}, отписавшимся ${v.optOut}, дубли ${v.duplicates}, без паузы ${v.cooldown}`)}
      </tbody></table></div>
    </section>
    ${state.opportunities.length ? forecastBlock() : ''}
    <section class="sheet split">
      <div>
        <h2>Путь от находки до визита</h2>
        <div class="funnel">${m.funnel.map(([label, n], i) => `<div class="fr"><span>${FUNNEL[i] || esc(label)}</span><div class="bar"><i style="width:${(n / maxF) * 100}%"></i></div><b>${n}</b></div>`).join('')}</div>
        ${m.needsReview ? `<p class="hint">Заметок ждут ручной проверки: ${m.needsReview}.</p>` : ''}
      </div>
      <div>
        <h2>Ответы клиентов</h2>
        <dl class="tally">
          <div><dt>Получено</dt><dd>${m.replies.total}</dd></div>
          <div><dt>Обработано без менеджера</dt><dd>${m.replies.auto}</dd></div>
          <div><dt>Записей по ответу</dt><dd>${m.replies.booked}</dd></div>
          <div class="${m.replies.manual ? 'bad' : ''}"><dt>Нужен менеджер</dt><dd>${m.replies.manual}</dd></div>
        </dl>
      </div>
    </section>
    <section class="sheet split">
      <div>
        <h2>Выручка по визитам</h2>
        ${done.length ? `<div class="scroll"><table class="tbl"><thead><tr><th>Клиент</th><th>Работа</th><th>Дата</th><th class="num">Выручка</th></tr></thead><tbody>
          ${done.map(o => `<tr><td>${esc(state.customers[o.customerId].name)}</td><td>${esc(o.title)}</td><td>${N.fmtDate(o.booking.date)}</td><td class="num">${rub(o.revenue)}</td></tr>`).join('')}
          <tr class="total"><td colspan="3">Итого</td><td class="num">${rub(m.revenue)}</td></tr></tbody></table></div>` : '<p class="hint">Отправьте сообщение из очереди, запишите клиента и завершите визит.</p>'}
      </div>
      <div>
        <h2>Настройки</h2>
        <div class="form-row">
          <label>Цена подписки, ₽ в месяц<input type="number" min="1" id="set-price" value="${state.settings.saasPrice}"></label>
          <label>Пауза между сообщениями, дней<input type="number" min="0" id="set-cooldown" value="${state.settings.cooldownDays}"></label>
          <button class="btn" data-action="settings">Сохранить настройки</button>
        </div>
      </div>
    </section>`;
  }

  // ---------- Журнал событий (NFR-04) и переписка ----------
  function logView() {
    const ev = state.events.slice().reverse();
    const mail = state.messages.map(m => ({ at: m.at, c: m.customerId, text: m.text, dir: 'out', sub: m.status === 'sent' ? 'отправлено' : 'не отправлено', bad: m.status !== 'sent' }))
      .concat((state.inbound || []).map(r => ({ at: r.at, c: r.customerId, text: r.text, dir: 'in', sub: 'ответ клиента' })))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return `<div class="page-head"><h1>Журнал</h1><p>События записываются без текста сообщений, по ним считаются цели пилота. Время указано в UTC.</p></div>
    <section class="sheet split wide-left">
      <div>
        <h2>События</h2>
        <div class="scroll"><table class="tbl"><thead><tr><th>Время</th><th>Событие</th><th>Объект</th></tr></thead><tbody>
          ${ev.map(e => `<tr><td class="when">${e.at.slice(0, 19).replace('T', ' ')}</td><td>${EVENTS[e.type] || esc(e.type)}<small>${esc(e.type)}</small></td><td>${esc([e.oppId, e.customerId, e.file, e.amount != null ? rub(e.amount) : ''].filter(Boolean).join(', '))}</td></tr>`).join('') || '<tr><td colspan="3">Событий пока нет</td></tr>'}
        </tbody></table></div>
      </div>
      <div>
        <h2>Сообщения</h2>
        <p class="hint">Это демо-канал, наружу ничего не уходит.</p>
        ${mail.map(m => `<article class="mail ${m.dir}"><header><b>${esc(state.customers[m.c].name)}</b><small class="${m.bad ? 'late' : ''}">${m.sub}, ${time(m.at)}</small></header><div class="bubble ${m.dir}">${esc(m.text)}</div></article>`).join('') || '<p>Сообщений пока нет.</p>'}
      </div>
    </section>`;
  }

  // ---------- Рендер ----------
  function render() {
    const active = document.activeElement;
    const focus = active && active.id;
    const sel = focus && active.selectionStart;
    // Кнопки без id находим по data-атрибутам, чтобы фокус клавиатуры не терялся при перерисовке.
    const back = !focus && active && active.dataset && active.dataset.action ? Object.assign({}, active.dataset) : null;
    const old = document.querySelector('.detail');
    const scroll = old && old.dataset.id === ui.openId ? old.scrollTop : 0;
    const views = { queue: queueView, import: importView, dashboard: dashboardView, log: logView };
    app.innerHTML = `${header()}<main>${views[ui.view]()}</main>
      <footer><span>Данные хранятся только в этом браузере</span><button class="link" data-action="reset">Сбросить данные</button></footer>
      ${ui.toast ? `<div class="toast ${ui.toast.kind}" role="status">${esc(ui.toast.text)}</div>` : ''}`;
    document.body.classList.toggle('locked', !!ui.openId);
    const d = document.querySelector('.detail');
    if (d) d.scrollTop = scroll;
    if (focus) {
      const el = document.getElementById(focus);
      if (el) { el.focus(); if (sel != null && el.setSelectionRange) try { el.setSelectionRange(sel, sel); } catch (e) { /* date input */ } }
    } else if (back) {
      const el = [...app.querySelectorAll('[data-action]')].find(x => Object.keys(back).every(k => x.dataset[k] === back[k]));
      if (el) el.focus({ preventScroll: true });
    }
  }

  // Русский Excel сохраняет CSV в windows-1251, остальные программы — в UTF-8.
  async function readCSV(file) {
    const buf = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1251').decode(buf); }
  }

  // Импорт: при подключённой LLM заметки сначала разбирает Claude, потом строится очередь.
  async function doImport(text, name) {
    if (ui.busy) return;
    const llm = LLM.fn('note');
    const r = N.importCSV(state, text, name, today(), { deferRecompute: true });
    ui.view = 'import';
    if (r.ok !== false) {
      const t0 = Date.now();
      if (llm) {
        ui.busy = 'Claude разбирает заметки механиков…';
        render();
        r.notes = await N.analyzeNotes(state, llm, { onProgress: (n, total) => { ui.busy = `Claude разбирает заметки механиков: ${n} из ${total}`; render(); } });
      }
      r.recompute = N.recompute(state, today()); // оставшиеся заметки — правилами
      r.recomputeMs = Date.now() - t0;
    }
    ui.busy = null;
    ui.lastImport = r;
    save();
    if (r.ok === false) toast(r.error, 'err');
    else if (r.notes && r.notes.rules && r.notes.total) toast(`Claude недоступен (${r.notes.fallbackReason}). Заметок разобрано по правилам: ${r.notes.rules}`, 'err');
    else toast(`Загружено строк: ${r.imported}, новых предложений: ${r.recompute.created}${r.notes && r.notes.llm ? `, заметок разобрано Claude: ${r.notes.llm}` : ''}`);
    render();
  }

  // ---------- Действия ----------
  const actions = {
    nav: el => { ui.bulk = null; ui.view = el.dataset.view; ui.openId = null; render(); window.scrollTo(0, 0); },
    filter: el => { ui.filter = el.dataset.filter; render(); },
    open: el => { ui.openId = el.dataset.id; ui.reply = ''; N.markReviewed(state, ui.openId); save(); render(); },
    next: () => { const id = nextId(); if (id) actions.open({ dataset: { id } }); },
    answered: el => { opp(el.dataset.id).needsAttention = false; result({ ok: true }, 'Отмечено: вы ответили клиенту'); },
    bulk: () => { ui.bulk = { skip: [] }; ui.openId = null; render(); },
    'bulk-cancel': () => { ui.bulk = null; render(); },
    'bulk-send': () => {
      const skip = ui.bulk.skip;
      ui.bulk = { skip, done: N.bulkSend(state, today(), skip) };
      save(); render();
    },
    remind: el => result(N.sendReminder(state, el.dataset.id, document.getElementById('rem-text').value, { today: today() }), 'Напоминание отправлено'),
    'remind-no': el => { opp(el.dataset.id).reminder.dismissed = true; result({ ok: true }, 'Напоминать не будем'); },
    'skip-days': el => { // только для показа: сдвигаем дату первого сообщения назад
      const m = state.messages.find(x => x.oppId === el.dataset.id && x.status === 'sent');
      m.sentDate = N.addDays(today(), -N.REMINDER_AFTER_DAYS);
      m.at = new Date(Date.now() - N.REMINDER_AFTER_DAYS * DAY).toISOString();
      const n = N.prepareReminders(state, today());
      result({ ok: true }, n ? 'Прошло 3 дня, напоминание готово' : 'Напоминание не нужно');
    },
    write: async el => {
      const o = opp(el.dataset.id), before = o.draft, llm = LLM.fn('message');
      if (llm) { ui.busy = 'Claude пишет сообщение…'; render(); }
      const r = await N.generateMessageSmart(state, o.id, ui.tone, llm);
      ui.busy = null;
      // Пока модель писала, менеджер мог поправить или отправить текст: его работу не затираем.
      if (!openStatus(o) || o.draft !== before) { toast('Текст изменился, вариант Claude не подставлен'); render(); return; }
      N.updateDraft(state, o.id, r.text);
      o.generated = r.text; o.draftEngine = r.engine;
      result({ ok: true }, r.engine === 'llm' ? 'Claude написал сообщение' : r.fallbackReason ? `Claude недоступен (${r.fallbackReason}), текст по шаблону` : 'Текст переписан по шаблону');
    },
    conversion: () => {
      const v = Number(document.getElementById('set-conv').value);
      if (!(v >= 0 && v <= 100)) { result({ ok: false, error: 'Укажите процент от 0 до 100' }); return; }
      state.settings.conversionPct = v; result({ ok: true }, 'Прогноз пересчитан');
    },
    close: () => { ui.openId = null; ui.reply = ''; render(); },
    demo: () => doImport(window.NEXTSALE_DEMO.history.text, window.NEXTSALE_DEMO.history.name),
    'demo-errors': () => doImport(window.NEXTSALE_DEMO.withErrors.text, window.NEXTSALE_DEMO.withErrors.name),
    template: () => {
      const blob = new Blob(['﻿' + 'Код клиента;Клиент;Телефон;Госномер;Автомобиль;Пробег;Дата;Работа;Рекомендации;Сумма;Не писать\nК-001;Иван Петров;+7 900 000-00-00;А123ВС77;Lada Vesta;84200;05.10.2025;Замена масла;Через 3 месяца проверить тормозные диски;7500;\n'], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'nextsale-template.csv';
      a.click();
      URL.revokeObjectURL(a.href);
    },
    parse: async () => {
      const note = document.getElementById('pg-note').value;
      const date = document.getElementById('pg-date').value || today();
      const rules = N.extractFutureWork(note, date);
      const llm = LLM.fn('note');
      if (!llm) { ui.playground = { note, date, rules, fallbackReason: null }; render(); return; }
      ui.busy = 'Claude разбирает заметку…';
      render();
      const r = await N.extractFutureWorkSmart(note, date, llm);
      ui.busy = null;
      ui.playground = r.meta.engine === 'llm' ? { note, date, llm: r.fw, rules } : { note, date, rules, fallbackReason: r.meta.fallbackReason };
      render();
    },
    reply: async el => {
      const text = document.getElementById('reply-text').value;
      if (!text.trim()) { toast('Вставьте текст ответа клиента', 'err'); render(); return; }
      const id = el.dataset.id, t = today();
      ui.busy = LLM.status.available ? 'Claude разбирает ответ клиента…' : null;
      render();
      const cls = await N.classifyReplySmart(text, t, LLM.fn('reply'), N.replyContext(state, id));
      ui.busy = null;
      const r = N.applyReply(state, id, text, cls, t);
      if (r.ok) ui.reply = '';
      result(r, r.ok ? r.note : '');
    },
    'reply-sample': el => { ui.reply = el.dataset.text; render(); },
    'pg-sample': el => { const pg = ui.playground || { date: today() }; ui.playground = { note: el.dataset.text, date: document.getElementById('pg-date').value || pg.date }; render(); },
    regen: el => { const o = opp(el.dataset.id); o.draft = o.generated; result({ ok: true }, 'Черновик возвращён'); },
    reject: el => result(N.reject(state, el.dataset.id, ''), 'Предложение отклонено'),
    send: el => {
      // Одно нажатие менеджера подтверждает именно этот текст и отправляет его.
      const o = opp(el.dataset.id), text = document.getElementById('msg-text').value;
      if (o.status !== 'failed' || o.approvedText !== text) {
        const a = N.approve(state, o.id, text);
        if (!a.ok) { result(a); return; }
      }
      const r = N.send(state, el.dataset.id, { simulateFailure: ui.simulateFailure, today: today() });
      ui.simulateFailure = false;
      result(r, r.duplicate ? 'Уже отправлено, дубль не создан' : 'Сообщение отправлено');
    },
    book: el => result(N.book(state, el.dataset.id, document.getElementById('bk-date').value, document.getElementById('bk-time').value, today()), 'Запись сохранена'),
    complete: el => {
      const r = N.complete(state, el.dataset.id, document.getElementById('rev').value);
      if (r.ok) N.recompute(state, today()); // следующий цикл обслуживания
      result(r, 'Визит завершён, выручка учтена');
    },
    settings: () => {
      const price = Number(document.getElementById('set-price').value);
      const cd = Number(document.getElementById('set-cooldown').value);
      if (price > 0) state.settings.saasPrice = price;
      if (cd >= 0) state.settings.cooldownDays = cd;
      result({ ok: true }, 'Настройки сохранены');
    },
    reset: () => {
      if (!confirm('Удалить все загруженные данные и начать заново?')) return;
      state = N.createState(); Object.assign(ui, { openId: null, lastImport: null, view: 'queue', filter: 'today', search: '', playground: null, bulk: null });
      save(); render();
    },
  };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-action]');
    if (!el || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
    const fn = actions[el.dataset.action];
    if (fn) { e.preventDefault(); fn(el); }
  });
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.action === 'optout') result(N.setOptOut(state, el.dataset.customer, el.checked), el.checked ? 'Клиенту больше не пишем' : 'Клиенту снова можно писать');
    if (el.id === 'tone') ui.tone = el.value;
    if (el.dataset.action === 'bulk-skip') { const s = ui.bulk.skip; ui.bulk.skip = el.checked ? s.filter(x => x !== el.dataset.id) : s.concat(el.dataset.id); render(); }
    if (el.dataset.action === 'simfail') ui.simulateFailure = el.checked;
    if (el.dataset.action === 'file' && el.files[0]) {
      const f = el.files[0];
      readCSV(f).then(text => doImport(text, f.name));
    }
  });
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.id === 'search') { ui.search = el.value; render(); return; }
    if (el.id === 'rem-text') { opp(el.dataset.id).reminder.draft = el.value; save(); return; }
    if (el.id === 'reply-text') { ui.reply = el.value; return; }
    if (el.dataset.action !== 'draft') return;
    const o = opp(el.dataset.id);
    const changed = o.draft !== o.generated;
    N.updateDraft(state, o.id, el.value);
    save();
    if (changed !== (o.draft !== o.generated)) render(); // показать или убрать «Вернуть исходный текст»
  });
  document.addEventListener('keydown', e => { 
    if (e.key === 'Escape' && ui.openId) { ui.openId = null; render(); return; }
    // Стрелки вверх и вниз листают клиентов, пока открыта карточка и курсор не в поле.
    if (!ui.openId || ui.view !== 'queue' || !['ArrowDown', 'ArrowUp'].includes(e.key) || /INPUT|TEXTAREA|SUMMARY/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
    const list = visible(today()), i = list.findIndex(o => o.id === ui.openId);
    const to = list[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (i < 0 || !to) return;
    e.preventDefault();
    actions.open({ dataset: { id: to.id } });
    const el = document.querySelector('.opp[aria-current]');
    if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); }
  });
  document.addEventListener('dragover', e => { if (e.target.closest('#drop')) { e.preventDefault(); e.target.closest('#drop').classList.add('over'); } });
  document.addEventListener('drop', e => {
    const zone = e.target.closest('#drop');
    if (!zone) return;
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) readCSV(f).then(text => doImport(text, f.name));
  });

  N.recompute(state, today()); // обновить сроки и Expired на сегодняшнюю дату
  save();
  render();
  LLM.refresh();
})();
