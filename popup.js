const DEFAULTS = { inWarn: 1, inCrit: 3, outWarn: 1, outCrit: 3, minOrders: 30 };
const STEP_MIN = 5;
const normCfg = (c) => {
  c = c || {};
  const inWarn = c.inWarn ?? c.dropWarn ?? DEFAULTS.inWarn;
  const inCrit = c.inCrit ?? c.dropCrit ?? DEFAULTS.inCrit;
  return { inWarn, inCrit, outWarn: c.outWarn ?? inWarn, outCrit: c.outCrit ?? inCrit, minOrders: c.minOrders ?? DEFAULTS.minOrders, notify: !!c.notify };
};
const TABS = {
  main: [['providers', 'Провайдеры'], ['methods', 'Методы'], ['currencies', 'Валюты']],
  detail: [['methods', 'Методы'], ['merchants', 'Мерчанты'], ['terminals', 'Терминалы']],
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

function adminDelta(el, d) {
  el.className = el.tagName === 'TD' ? 'd' : 'delta';
  el.classList.add(!has(d) || d === 0 ? 'muted' : d > 0 ? 'up' : 'crit');
  el.textContent = has(d) ? (d > 0 ? '▲ ' : d < 0 ? '▼ ' : '') + Math.abs(d).toFixed(2) + '%' : '—';
  el.title = has(d) ? 'Изменение к прошлому периоду по данным Dashboard' : 'Нет данных для сравнения';
  return el;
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

function render() {
  for (const k of ['inWarn', 'inCrit', 'outWarn', 'outCrit']) $(k).value = cfg[k];
  $('minOrders').value = cfg.minOrders;
  $('notify').checked = !!cfg.notify;
  $('pop').hidden = IS_WINDOW;

  const mode = watch ? 'detail' : 'main';
  const view = watch ? (detail && detail.key === watch.key ? detail : null) : snap;
  $('back').hidden = !watch;
  $('title').textContent = watch ? watch.name : 'Cardra · конверсия';
  document.title = watch ? `${watch.name} · Cardra` : 'Cardra · конверсия';
  renderTabs(mode);
  const clickable = mode === 'main' && tab === 'providers';
  for (const th of document.querySelectorAll('th.change')) {
    th.textContent = clickable ? 'К прошлому' : 'за 5 мин';
    th.title = clickable ? 'К прошлому периоду в Dashboard' : 'В процентных пунктах';
  }

  const err = $('error');
  err.hidden = true; err.textContent = '';
  const currencyError = tab === 'currencies' && view?.currencyError;
  const e = view?.error || snap?.error || (currencyError && { kind: 'api', message: 'Валюты: ' + currencyError });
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
      name.title = `${r.name}: открыть детали`;
      tr.addEventListener('click', () => setWatch({ key: r.key, name: r.name }));
    }
    const rp = p[r.key];
    tr.append(
      name,
      cell(r.orders.toLocaleString('ru-RU')),
      cell(pct(r.payin)),
      clickable ? adminDelta(cell(''), r.comparison?.payin) : deltaCell(r.payin, rp && rp.payin, 'in'),
      cell(pct(r.payout), !r.payout ? 'muted' : ''),
      clickable ? adminDelta(cell(''), r.comparison?.payout) : deltaCell(r.payout, rp && rp.payout, 'out'),
    );
    tbody.append(tr);
  }
  $('empty').hidden = rows.length > 0 || !!currencyError;
  document.querySelector('th.l').textContent = tab === 'currencies' ? 'Валюта' : 'Название';

  const hm = (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const upd = view.updatedAt ? hm(view.updatedAt) : '—';
  const next = view.updatedAt ? hm(new Date(view.updatedAt).getTime() + STEP_MIN * 60e3) : '—';
  const cmp = clickable ? 'изменения к прошлому периоду по данным Dashboard' : prev && prev[tab] && Object.keys(p).length ? `стрелки в таблице: изменение с ${hm(prev.updatedAt)}, в п.п.` : 'стрелки появятся после следующего пересчёта';
  const what = watch ? `Данные админки по провайдеру ${watch.name} за сегодня (UTC)` : 'Данные админки за сегодня (UTC)';
  const hint = clickable ? ' · нажмите на провайдера, чтобы открыть его детали' : '';
  $('footer').textContent = `${what}, пересчёт в ${upd}, следующий ~${next} · ${cmp}${hint}`;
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
  watch = w;
  if (!w) detail = null;
  render();
  await send({ type: 'watch', key: w ? w.key : null, name: w ? w.name : null });
  await load();
}

$('back').addEventListener('click', () => setWatch(null));
$('refresh').addEventListener('click', () => refresh(true));
$('gear').addEventListener('click', () => { $('settings').hidden = !$('settings').hidden; });
$('pop').addEventListener('click', async () => {
  await chrome.windows.create({ url: chrome.runtime.getURL('popup.html?window=1'), type: 'popup', width: 520, height: 680 });
  window.close();
});
$('testNotify').addEventListener('click', () => send({ type: 'testNotify' }));
$('save').addEventListener('click', async () => {
  const n = (id, d) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : d; };
  for (const k of ['inWarn', 'inCrit', 'outWarn', 'outCrit']) cfg[k] = Math.abs(n(k, DEFAULTS[k]));
  cfg.minOrders = n('minOrders', DEFAULTS.minOrders);
  cfg.notify = $('notify').checked;
  await chrome.storage.local.set({ cfg: { ...cfg } });
  $('settings').hidden = true;
  await refresh(false);
});
chrome.storage.onChanged.addListener((ch) => {
  if (ch.snap) snap = ch.snap.newValue || null;
  if (ch.detail) detail = ch.detail.newValue || null;
  if (ch.watch) watch = ch.watch.newValue || null;
  if (ch.snap || ch.detail || ch.watch) render();
});

load().then(() => { if (!snap || !snap.checkedAt || Date.now() - snap.checkedAt > 60e3) refresh(false); });
