const DEFAULTS = { inWarn: 1, inCrit: 3, outWarn: 1, outCrit: 3, minOrders: 30 };
const STEP_MIN = 5;
const EXTRA = [15, 30, 60];
const normCfg = (c) => {
  c = c || {};
  const inWarn = c.inWarn ?? c.dropWarn ?? DEFAULTS.inWarn;
  const inCrit = c.inCrit ?? c.dropCrit ?? DEFAULTS.inCrit;
  return { extraMinutes: EXTRA.filter(m => c.extraMinutes?.includes(m)), inWarn, inCrit, outWarn: c.outWarn ?? inWarn, outCrit: c.outCrit ?? inCrit, minOrders: c.minOrders ?? DEFAULTS.minOrders, notify: !!c.notify };
};
const TABS = {
  main: [['providers', 'Провайдеры'], ['currencies', 'Валюты'], ['projects', 'Проекты']],
  projects: [['providers', 'Провайдеры']],
  providers: [['projects', 'Проекты'], ['terminals', 'Терминалы']],
};
const IS_WINDOW = new URLSearchParams(location.search).has('window');
const $ = (id) => document.getElementById(id);
let cfg = { ...DEFAULTS };
let snap = null;    // вся платформа
let detail = null;  // выбранный провайдер
let watch = null;   // { key, name } выбранного провайдера
let tab = null;

if (IS_WINDOW) document.body.classList.add('window');

const pct = (v) => (v === null || v === undefined ? '—' : (Math.round(v * 100) / 100) + '%');
const has = (v) => v !== null && v !== undefined;

// Стрелка и изменение за 5 минут (между пересчётами админки), в процентных пунктах.
// Цвет: зелёный рост, жёлтый и красный по порогам падения, мелкие падения серые.
function fillDelta(el, cur, prev, baseCls, warn, crit) {
  el.textContent = '';
  el.className = baseCls || '';
  el.title = '';
  if (!has(cur) || !has(prev)) { el.textContent = '·'; el.classList.add('muted'); el.title = 'Нет данных для сравнения'; return; }
  const d = Math.round((cur - prev) * 100) / 100;
  if (d === 0) { el.textContent = '● 0 п.п.'; el.classList.add('muted'); return; }
  el.textContent = (d > 0 ? '▲ +' : '▼ −') + Math.abs(d) + ' п.п.';
  el.classList.add(d > 0 ? 'up' : d <= -crit ? 'crit' : d <= -warn ? 'warn' : 'muted');
  el.title = `Было ${prev}%, стало ${cur}%`;
}

function cell(text, cls) {
  const td = document.createElement('td');
  td.textContent = text;
  if (cls) td.className = cls;
  return td;
}

function deltaCell(cur, prev, kind) {
  const td = document.createElement('td');
  fillDelta(td, cur, prev, 'd', cfg[kind + 'Warn'], cfg[kind + 'Crit']);
  return td;
}

function adminDelta(el, d, error) {
  el.className = el.tagName === 'TD' ? 'd' : 'delta';
  el.classList.add(!has(d) || d === 0 ? 'muted' : d > 0 ? 'up' : 'crit');
  el.textContent = has(d) ? (d > 0 ? '▲ ' : d < 0 ? '▼ ' : '') + Math.abs(d).toFixed(2) + '%' : '—';
  el.title = has(d) ? 'Изменение к прошлому периоду по данным Dashboard' : error || 'Нет данных для сравнения';
  return el;
}

const timeUTC = t => new Date(t).toISOString().slice(11, 16);

function intervalValue(view, row, kind, minutes) {
  const windows = view.intervals?.[tab]?.[minutes];
  const prev = view.prev?.[tab]?.[row.key];
  const key = row.key;
  const field = kind === 'in' ? 'payin' : 'payout';
  if (minutes === STEP_MIN && (!windows || windows.incomplete) && prev &&
      Math.abs(Date.parse(view.updatedAt) - Date.parse(view.prev.updatedAt) - minutes * 60000) < 30000) {
    const td = deltaCell(row[field], prev[field], kind);
    td.textContent += '*';
    td.title = 'Нет пары интервалов. Дневная конверсия за два пересчёта. ' + td.title;
    return td;
  }
  const a = windows?.before[key], b = windows?.current[key];
  const td = deltaCell(b?.[field], a?.[field], kind);
  if (!has(a?.[field]) || !has(b?.[field])) td.textContent = '—';
  if (windows?.delayed) td.textContent += '†';
  if (windows) {
    const mid = windows.end - minutes * 60000;
    const describe = (start, row) => timeUTC(start) + '–' + timeUTC(start + minutes * 60000)
      + ' UTC: ' + pct(row?.[field]) + ' · всего заказов: ' + (row?.orders || 0);
    td.title = describe(mid - minutes * 60000, a) + '\n' + describe(mid, b);
  }
  return td;
}

function intervalCell(view, row, kind) {
  const td = cell('', 'd interval');
  for (const minutes of [STEP_MIN, ...cfg.extraMinutes]) {
    const value = intervalValue(view, row, kind, minutes);
    const line = document.createElement('div');
    line.className = 'periodLine ' + value.className;
    line.title = value.title;
    if (cfg.extraMinutes.length) {
      const label = document.createElement('span');
      label.textContent = minutes + 'м';
      line.append(label);
    }
    line.append(value.textContent);
    td.append(line);
  }
  return td;
}

function renderTabs(mode) {
  const list = TABS[mode];
  if (!list.some(([k]) => k === tab)) tab = list[0][0];
  const nav = $('tabs');
  nav.textContent = '';
  for (const [key, label] of list) {
    const b = document.createElement('button');
    b.className = 'tab' + (key === tab ? ' active' : '');
    b.textContent = label;
    b.addEventListener('click', () => { tab = key; render(); });
    nav.append(b);
  }
}

function fillSettings() {
  for (const m of EXTRA) $('extra' + m).checked = cfg.extraMinutes.includes(m);
  for (const k of ['inWarn', 'inCrit', 'outWarn', 'outCrit']) $(k).value = cfg[k];
  $('minOrders').value = cfg.minOrders;
  $('notify').checked = !!cfg.notify;
}

function render() {
  $('pop').hidden = IS_WINDOW;

  if (watch?.kind === 'merchants') watch = null;
  const mode = watch ? watch.kind || 'providers' : 'main';
  const view = watch ? (detail && detail.key === watch.key && detail.kind === mode ? detail : null) : snap;
  $('back').hidden = !watch;
  const subject = mode === 'projects' ? 'Проект' : 'Провайдер';
  $('back').title = mode === 'projects' ? 'Ко всем проектам' : 'Ко всем провайдерам';
  $('title').textContent = watch ? subject + ' · ' + watch.name : 'Cardra · конверсия';
  document.title = watch ? `${watch.name} · Cardra` : 'Cardra · конверсия';
  renderTabs(mode);
  const main = mode === 'main';
  const clickable = tab === 'providers' || tab === 'projects';
  const links = main && clickable;
  const related = tab === 'providers' ? 'Проекты' : 'Провайдеры';
  $('links').hidden = !links;
  $('links').textContent = related;
  document.body.classList.toggle('linked', links);
  document.body.classList.toggle('projects', tab === 'projects');
  document.body.classList.toggle('overview', main);
  for (const th of document.querySelectorAll('th.interval')) {
    th.hidden = !main;
    th.textContent = cfg.extraMinutes.length ? 'Δ за период' : 'Δ 5 мин';
    th.title = 'Изменение к предыдущему интервалу той же длины, в процентных пунктах';
  }
  for (const th of document.querySelectorAll('th.change')) {
    th.textContent = main ? 'Админка' : 'за 5 мин';
    th.title = main ? 'К прошлому периоду в Dashboard' : 'В процентных пунктах';
  }

  const err = $('error');
  err.hidden = true; err.textContent = '';
  const tableError = view?.tableErrors?.[tab];
  const e = view?.error || snap?.error || (tableError && { kind: 'api', message: tableError });
  if (e) {
    err.hidden = false;
    err.append(e.message + '. ');
    if (e.kind !== 'api') {
      const a = document.createElement('a');
      a.href = 'https://cardra.com/admin'; a.target = '_blank'; a.textContent = 'Открыть админку';
      err.append(a);
    }
  }

  const tbody = $('rows');
  tbody.textContent = '';
  if (!view || !view.summary) {
    for (const id of ['payin', 'payout', 'orders']) { $(id).textContent = '–'; $(id + 'Delta').textContent = ''; }
    $('footer').textContent = e ? '' : 'Загрузка…';
    $('empty').hidden = true;
    return;
  }
  const s = view.summary;
  const prev = view.prev || null;
  $('payin').textContent = pct(s.payin);
  $('payout').textContent = pct(s.payout);
  $('orders').textContent = s.orders.toLocaleString('ru-RU');
  // В карточках то же изменение, что показывает админка (к прошлому периоду).
  adminDelta($('payinDelta'), s.payinDelta);
  adminDelta($('payoutDelta'), s.payoutDelta);
  adminDelta($('ordersDelta'), s.ordersDelta);

  const rows = view[tab] || [];
  const p = (prev && prev[tab]) || {};
  for (const r of rows) {
    const tr = document.createElement('tr');
    if (r.orders < cfg.minOrders) tr.classList.add('small');
    const name = cell(r.name, 'l'); name.title = r.name;
    if (clickable) {
      tr.classList.add('click');
      name.title = r.name + ' · ' + related;
      const target = { kind: tab, key: r.key, name: r.name, projectId: r.projectId, providerId: r.providerId };
      tr.addEventListener('click', () => setWatch(target));
    }
    const rp = p[r.key];
    tr.append(
      name,
      cell(r.orders.toLocaleString('ru-RU')),
      cell(pct(r.payin)),
      main ? adminDelta(cell(''), r.comparison?.payin, r.comparisonError) : deltaCell(r.payin, rp && rp.payin, 'in'),
      ...(main ? [intervalCell(view, r, 'in')] : []),
      cell(pct(r.payout), !r.payout ? 'muted' : ''),
      main ? adminDelta(cell(''), r.comparison?.payout, r.comparisonError) : deltaCell(r.payout, rp && rp.payout, 'out'),
      ...(main ? [intervalCell(view, r, 'out')] : []),
    );
    if (links) {
      const td = cell('', 'linkCell');
      const button = document.createElement('button');
      button.textContent = 'Открыть →';
      button.title = related + ' · ' + r.name;
      td.append(button);
      tr.append(td);
    }
    tbody.append(tr);
  }
  $('empty').hidden = rows.length > 0 || !!tableError;
  document.querySelector('th.l').textContent = tab === 'currencies' ? 'Валюта' : tab === 'projects' ? 'Проект' : 'Название';

  const hm = (t) => timeUTC(new Date(t).getTime());
  const upd = view.updatedAt ? hm(view.updatedAt) : '—';
  const next = view.updatedAt ? hm(new Date(view.updatedAt).getTime() + STEP_MIN * 60e3) : '—';
  const windows = view.intervals?.[tab]?.[STEP_MIN];
  const end = windows?.end;
  const delayed = Object.values(view.intervals?.[tab] || {}).some(w => w?.delayed);
  const intervals = cfg.extraMinutes.length
    ? 'Δ в п.п. к предыдущему интервалу той же длины. Наведите для деталей. — нет данных' +
      (delayed ? ' · † предыдущая пара интервалов' : '') +
      (!end || windows.incomplete ? ' · * изменение дневной конверсии за 5 минут' : '')
    : !end || windows.incomplete
    ? 'Нет пары интервалов. * Изменение дневной конверсии за 5 минут, в п.п.'
    : (windows.delayed ? 'Последний интервал пуст. Предыдущие интервалы: ' : 'Δ 5 мин: ') + timeUTC(end - 300000) + '–' + timeUTC(end) + ' к ' +
    timeUTC(end - 600000) + '–' + timeUTC(end - 300000) + ' UTC, в п.п. Наведите на значение для деталей';
  const cmp = main ? 'Админка: к прошлому периоду · ' + intervals : prev && prev[tab] && Object.keys(p).length ? `стрелки в таблице: изменение с ${hm(prev.updatedAt)}, в п.п.` : 'стрелки появятся после следующего пересчёта';
  const what = watch ? `${subject} ${watch.name} · заказы за сегодня (UTC)` : 'Данные админки за сегодня (UTC)';
  const hint = clickable ? ' · нажмите на строку для просмотра связей по заказам за сегодня' : '';
  $('footer').textContent = `${what}, пересчёт в ${upd} UTC, следующий ~${next} UTC · ${cmp}${hint}`;
}

async function load() {
  const st = await chrome.storage.local.get(['cfg', 'snap', 'detail', 'watch']);
  cfg = normCfg(st.cfg);
  snap = st.snap || null;
  detail = st.detail || null;
  watch = st.watch || null;
  render();
}

async function send(msg) {
  try { await chrome.runtime.sendMessage(msg); } catch (e) { /* воркер перезапускается */ }
}

async function refresh(force) {
  $('refresh').disabled = true;
  await send({ type: 'refresh', force: !!force });
  $('refresh').disabled = false;
  await load();
}

async function setWatch(w) {
  tab = w ? (w.kind === 'projects' ? 'providers' : 'projects') : (watch?.kind || 'providers');
  watch = w;
  if (!w) detail = null;
  render();
  await send({ type: 'watch', ...w });
  await load();
}

$('back').addEventListener('click', () => setWatch(null));
$('refresh').addEventListener('click', () => refresh(true));
$('gear').addEventListener('click', () => { if ($('settings').hidden) fillSettings(); $('settings').hidden = !$('settings').hidden; });
$('pop').addEventListener('click', async () => {
  await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?window=1'), type: 'popup', width: 810, height: 680 });
  window.close();
});
$('testNotify').addEventListener('click', () => send({ type: 'testNotify' }));
$('save').addEventListener('click', async () => {
  const n = (id, d) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : d; };
  for (const k of ['inWarn', 'inCrit', 'outWarn', 'outCrit']) cfg[k] = Math.abs(n(k, DEFAULTS[k]));
  cfg.minOrders = n('minOrders', DEFAULTS.minOrders);
  cfg.notify = $('notify').checked;
  cfg.extraMinutes = EXTRA.filter(m => $('extra' + m).checked);
  await chrome.storage.local.set({ cfg: { ...cfg } });
  $('settings').hidden = true;
  render();
  await refresh(false);
});
chrome.storage.onChanged.addListener((ch) => {
  if (ch.cfg) cfg = normCfg(ch.cfg.newValue);
  if (ch.snap) snap = ch.snap.newValue || null;
  if (ch.detail) detail = ch.detail.newValue || null;
  if (ch.watch) watch = ch.watch.newValue || null;
  if (ch.cfg || ch.snap || ch.detail || ch.watch) render();
});

load().then(() => { if (!snap || !snap.checkedAt || Date.now() - snap.checkedAt > 60e3) refresh(false); });
