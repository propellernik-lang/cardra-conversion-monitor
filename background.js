// Cardra Conversion Monitor: конверсия из Dashboard админки (настройки по умолчанию: сегодня, UTC) и цветной значок.
const API = 'https://cardra.com/api/v2/';
const ADMIN_TABS = 'https://cardra.com/admin*';
const DEFAULTS = { inWarn: 1, inCrit: 3, outWarn: 1, outCrit: 3, minOrders: 30 }; // пороги падения за один пересчёт (5 минут), в п.п.
const POLL_MINUTES = 1;     // раз в минуту проверяем, пересчитала ли админка Dashboard
const STEP_MS = 5 * 60e3;   // шаг пересчёта Dashboard
const COLORS = { ok: '#1f9d55', warn: '#d9a400', crit: '#d93025', off: '#6b7280' };

async function getCfg() {
  const { cfg } = await chrome.storage.local.get('cfg');
  const c = cfg || {};
  // Перенос старых настроек (общие пороги только для pay-in).
  const inWarn = c.inWarn ?? c.dropWarn ?? DEFAULTS.inWarn;
  const inCrit = c.inCrit ?? c.dropCrit ?? DEFAULTS.inCrit;
  return {
    inWarn, inCrit,
    outWarn: c.outWarn ?? inWarn,
    outCrit: c.outCrit ?? inCrit,
    minOrders: c.minOrders ?? DEFAULTS.minOrders,
    notify: !!c.notify,
  };
}

const iso = (d) => d.toISOString().slice(0, 19) + 'Z';

// Период Dashboard по умолчанию: текущие сутки по UTC.
function dayRange(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return { date_from: day + 'T00:00:00Z', date_to: day + 'T23:59:59Z' };
}

class ApiError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

async function directPost(path, body) {
  const r = await fetch(API + path, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await r.json(); } catch (e) { /* не JSON */ }
  return { status: r.status, json };
}

// Запасной путь: выполнить запрос из открытой вкладки админки (если сервер не принимает запросы от расширения).
async function tabPost(path, body) {
  const tabs = await chrome.tabs.query({ url: ADMIN_TABS });
  for (const tab of tabs) {
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [API + path, body],
        func: async (url, payload) => {
          const r = await fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          let json = null;
          try { json = await r.json(); } catch (e) { /* не JSON */ }
          return { status: r.status, json };
        },
      });
      if (res && res.result) return res.result;
    } catch (e) { /* вкладка недоступна, пробуем следующую */ }
  }
  return null;
}

async function apiPost(path, body) {
  let res = null;
  try { res = await directPost(path, body); } catch (e) { res = null; }
  if (!res || res.status === 401 || res.status === 403 || !res.json) {
    const viaTab = await tabPost(path, body);
    if (viaTab) res = viaTab;
  }
  if (!res) throw new ApiError('network', 'Нет связи с cardra.com');
  if (res.status === 401 || res.status === 403) throw new ApiError('auth', 'Нужно войти в админку Cardra');
  if (!res.json || res.json.success !== true) {
    const msg = (res.json && res.json.message) || ('HTTP ' + res.status);
    throw new ApiError('api', 'Ошибка API: ' + msg);
  }
  return res.json;
}

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

// Наборы таблиц: общий вид и детали одного провайдера.
const MAIN_GROUPS = [
  { name: 'providers', agg: 'provider', nameKey: 'provider_name', idKey: 'provider_code' },
  { name: 'currencies', agg: 'currency', nameKey: 'currency_code' },
  { name: 'projects', agg: 'project', nameKey: 'project_name', idKey: 'project_id' },
];
const PROJECT_GROUPS = [MAIN_GROUPS[0]];
const DETAIL_GROUPS = [
  MAIN_GROUPS[2],
  { name: 'terminals', agg: 'terminal', nameKey: 'terminal_name', idKey: 'terminal_id' },
];

function intervalRate(item, side) {
  const n = item['orders_count_' + side] ?? item[side + '_orders_count'];
  const rate = parseFloat(item['convertion_rate_' + side]);
  return (n != null && Number(n) === 0) || !Number.isFinite(rate) ? null : rate;
}

async function fetchTable(params, g, interval = false) {
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const j = await apiPost('admin/dashboard/aggregation-table', { ...params, aggregation: g.agg, currency: 'usdt', page });
    if ((interval || g.name === 'projects') && !Array.isArray(j.data?.items)) throw new Error('Нет данных за интервал');
    if (g.name === 'currencies' && !Array.isArray(j.data?.items)) {
      throw new Error('Нет таблицы валют в ответе Cardra');
    }
    const items = (j.data && j.data.items) || [];
    for (const it of items) {
      let code;
      if (g.name === 'currencies') {
        const value = it.currency_code || it.currency?.code || it.currency || it.currency_name;
        if (typeof value !== 'string' || !value.trim()) throw new Error('Не удалось определить валюту');
        code = value.trim().toUpperCase();
      }
      rows.push({
        key: code || String((g.idKey && it[g.idKey]) || it[g.nameKey] || '?'),
        name: code || String(it[g.nameKey] || (g.idKey && it[g.idKey]) || '?'),
        ...(g.name === 'providers' && it.provider_id ? { providerId: it.provider_id } : {}),
        ...(code ? { currencyId: it.currency_id || it.currency?.id } : {}),
        ...(g.name === 'projects' ? { projectId: it.project_id || it.project?.id } : {}),
        orders: num(it.orders_count),
        payin: interval ? intervalRate(it, 'payin') : num(it.convertion_rate_payin),
        payout: interval ? intervalRate(it, 'payout') : num(it.convertion_rate_payout),
      });
    }
    const p = j.meta && j.meta.pagination;
    if (!p || !items.length || page * (p.page_size || items.length) >= (p.total || 0)) break;
  }
  return rows.filter((r) => r.orders > 0).sort((a, b) => b.orders - a.orders);
}

function parseSummary(s) {
  const f = (o) => {
    const delta = parseFloat(o?.delta_percent);
    return { value: num(o?.value), delta: Number.isFinite(delta) ? delta : null };
  };
  const oc = f(s.orders_count); const pi = f(s.convertion_payin); const po = f(s.convertion_payout);
  return { orders: oc.value, ordersDelta: oc.delta, payin: pi.value, payinDelta: pi.delta, payout: po.value, payoutDelta: po.delta };
}

const toMap = (rows) => Object.fromEntries(rows.map((r) => [r.key, { payin: r.payin, payout: r.payout }]));

// Сжатый замер для стрелок «за 5 минут».
function compact(view, groups) {
  const c = { updatedAt: view.updatedAt, summary: { payin: view.summary.payin, payout: view.summary.payout } };
  for (const g of groups) c[g.name] = toMap(view[g.name] || []);
  return c;
}

// Подходит ли сохранённый замер: он должен быть от предыдущего пересчёта админки (около 5 минут назад).
function prevIsFresh(prev, updatedAt) {
  if (!prev || !prev.updatedAt || !updatedAt) return false;
  const age = new Date(updatedAt).getTime() - new Date(prev.updatedAt).getTime();
  return age >= 3 * 60e3 && age <= 8 * 60e3;
}

// Ошибка дополнительной таблицы не должна останавливать мониторинг провайдеров.
async function loadTables(view, params, groups) {
  for (const g of groups) {
    try {
      view[g.name] = await fetchTable(params, g);
    } catch (error) {
      if (groups !== MAIN_GROUPS || g.name === 'providers') throw error;
      (view.tableErrors ||= {})[g.name] = error.message;
    }
  }
}

// Первый запуск или перерыв: те же сутки, но по состоянию на 5 минут раньше.
async function fetchEarlier(range, filter, groups, updatedAt) {
  const end = new Date(new Date(updatedAt).getTime() - STEP_MS);
  if (iso(end) <= range.date_from) return null;
  const params = { date_from: range.date_from, date_to: iso(end), ...filter };
  const view = { updatedAt: end.toISOString(), summary: parseSummary((await apiPost('admin/dashboard/summary', params)).data) };
  await loadTables(view, params, groups);
  return compact(view, groups);
}

// Два полных окна по времени пересчёта Dashboard, включая переход через полночь.
async function groupWindows(updatedAt, group, minutes) {
  const end = Math.floor(Date.parse(updatedAt) / STEP_MS) * STEP_MS;
  if (!Number.isFinite(end)) return null;
  const span = minutes * 60000;
  async function read(until) {
    const params = { date_from: iso(new Date(until - span)), date_to: iso(new Date(until - 1000)) };
    const rows = await fetchTable(params, group, true);
    return Object.fromEntries(rows.map(r => [r.key, r]));
  }
  const [before, current] = await Promise.all([read(end - span), read(end)]);
  if (!Object.keys(current).length && Object.keys(before).length) {
    const earlier = await read(end - 2 * span);
    if (Object.keys(earlier).length) return { end: end - span, before: earlier, current: before, delayed: true };
  }
  return { end, before, current, incomplete: !Object.keys(before).length || !Object.keys(current).length };
}

// Загружает один вид (вся платформа или один провайдер). Если админка не пересчитала данные, возвращает старый.
async function loadView({ range, filter, groups, old, force, now }) {
  const params = { ...range, ...filter };
  const s = (await apiPost('admin/dashboard/summary', params)).data;
  const updatedAt = s.updated_at || null;
  const same = old && old.summary && !old.error && old.range && old.range.date_from === range.date_from;
  const needsTables = groups === MAIN_GROUPS && groups.some(g => !old?.[g.name]);
  if (!force && same && !needsTables && old.updatedAt === updatedAt) {
    const cached = { ...old, checkedAt: now.getTime() };
    if (groups === MAIN_GROUPS) await loadMetrics(cached);
    return cached;
  }
  const view = { range, checkedAt: now.getTime(), updatedAt, summary: parseSummary(s), prev: null, error: null };
  await loadTables(view, params, groups);
  let candidate = null;
  if (same) candidate = old.updatedAt !== updatedAt ? compact(old, groups) : (old.prev || null);
  if (prevIsFresh(candidate, updatedAt)) view.prev = candidate;
  else { try { view.prev = await fetchEarlier(range, filter, groups, updatedAt); } catch (e) { view.prev = null; } }
  if (groups === MAIN_GROUPS) await loadMetrics(view);
  return view;
}

async function providerIds(rows) {
  const { provIds = {} } = await chrome.storage.local.get('provIds');
  const ids = { ...provIds };
  for (const r of rows) if (r.providerId) ids[r.key] = r.providerId;
  const missing = () => rows.some(r => !ids[r.key]);
  for (let page = 1; missing() && page <= 20; page++) {
    const j = await apiPost('admin/providers/list', { page, page_size: 100 });
    const items = j.data?.items || j.data || [];
    for (const p of items) ids[String(p.provider_code)] = p.id;
    const meta = j.meta?.pagination;
    if (!items.length || !meta || page * (meta.page_size || items.length) >= meta.total) break;
  }
  if (rows.some(r => ids[r.key] !== provIds[r.key])) await chrome.storage.local.set({ provIds: ids });
  return ids;
}

// Независимые интервалы и карточки Dashboard для каждой вкладки.
async function loadMetrics(view) {
  const { cfg } = await chrome.storage.local.get('cfg');
  const periods = [5, ...[15, 30, 60].filter(m => cfg?.extraMinutes?.includes(m))];
  const previous = view.intervals;
  view.intervals = {};
  for (const group of MAIN_GROUPS) {
    const rows = view[group.name];
    if (!rows?.length) continue;
    const windows = view.intervals[group.name] = {};
    for (const minutes of periods) {
      const old = previous?.[group.name]?.[minutes];
      windows[minutes] = old && !old.delayed && !old.incomplete ? old :
        await groupWindows(view.updatedAt, group, minutes).catch(() => old || null);
    }
    const missing = rows.filter(row => !row.comparison);
    if (missing.length) await loadComparisons(view.range, missing, group);
  }
}

async function currencyIds(rows) {
  const { currencyIdsByCode = {} } = await chrome.storage.local.get('currencyIdsByCode');
  const ids = { ...currencyIdsByCode };
  for (const r of rows) if (r.currencyId) ids[r.key] = r.currencyId;
  for (let page = 1; page <= 20 && rows.some(r => !ids[r.key]); page++) {
    const j = await apiPost('admin/currencies/list', { page, page_size: 100 });
    const items = j.data?.items || j.data || [];
    for (const item of items) {
      const code = item.code || item.currency_code || item.name;
      if (code) ids[String(code).toUpperCase()] = item.id || item.currency_id;
    }
    const meta = j.meta?.pagination;
    if (!items.length || !meta || page * (meta.page_size || items.length) >= meta.total) break;
  }
  if (rows.some(r => ids[r.key] !== currencyIdsByCode[r.key])) await chrome.storage.local.set({ currencyIdsByCode: ids });
  return ids;
}

async function loadComparisons(range, rows, group) {
  const currency = group.name === 'currencies';
  const project = group.name === 'projects';
  const ids = project ? {} : await (currency ? currencyIds(rows) : providerIds(rows)).catch(e => {
    for (const r of rows) r.comparisonError = e.message;
    return {};
  });
  async function compare(row) {
    const id = project ? row.projectId : (currency ? row.currencyId : row.providerId) || ids[row.key];
    if (!id) {
      row.comparisonError ||= 'Нет идентификатора для фильтра Dashboard';
      return;
    }
    delete row.comparisonError;
    try {
      const filter = project ? { project_ids: [id] } : currency ? { currency_ids: [id] } : { provider_ids: [id] };
      const { data } = await apiPost('admin/dashboard/summary', { ...range, ...filter });
      const s = parseSummary(data);
      if (s.orders !== row.orders || s.payin !== row.payin || s.payout !== row.payout) {
        row.comparisonError = 'Сводка и таблица Dashboard расходятся';
        return;
      }
      row.comparison = { payin: s.payinDelta, payout: s.payoutDelta };
    } catch (error) { row.comparisonError = error.message; }
  }
  for (let i = 0; i < rows.length; i += 3) {
    await Promise.all(rows.slice(i, i + 3).map(compare));
  }
}

const round2 = (v) => Math.round(v * 100) / 100;

// Уровень по изменению конверсии за один пересчёт (в п.п.): важны только падения.
function levelOf(change, warn, crit) {
  if (change <= -crit) return 'crit';
  if (change <= -warn) return 'warn';
  return 'ok';
}

const RANK = { ok: 0, warn: 1, crit: 2 };
const worst = (a, b) => (RANK[b] > RANK[a] ? b : a);

function pairLevel(cur, prev, cfg) {
  return worst(
    levelOf(cur.payin - prev.payin, cfg.inWarn, cfg.inCrit),
    levelOf(cur.payout - prev.payout, cfg.outWarn, cfg.outCrit),
  );
}

// Цвет значка: самое сильное падение pay-in или pay-out среди общей конверсии и провайдеров с достаточным числом заказов.
function overallLevel(snap, cfg) {
  const prev = snap.prev;
  if (!prev || !prev.summary) return null;
  let level = pairLevel(snap.summary, prev.summary, cfg);
  for (const r of snap.providers) {
    const p = prev.providers[r.key];
    if (!p || r.orders < cfg.minOrders) continue;
    level = worst(level, pairLevel(r, p, cfg));
  }
  return level;
}

// Резкие падения (до красного порога) за последний пересчёт: общая конверсия и провайдеры с достаточным числом заказов.
function findDrops(snap, cfg) {
  const prev = snap.prev;
  const out = [];
  if (!prev || !prev.summary) return out;
  const check = (name, cur, p) => {
    for (const [field, label, crit] of [['payin', 'pay-in', cfg.inCrit], ['payout', 'pay-out', cfg.outCrit]]) {
      const d = round2(cur[field] - p[field]);
      if (d <= -crit) out.push({ name, label, from: p[field], to: cur[field], d });
    }
  };
  check('Вся платформа', snap.summary, prev.summary);
  for (const r of snap.providers) {
    const p = prev.providers[r.key];
    if (p && r.orders >= cfg.minOrders) check(r.name, r, p);
  }
  return out.sort((a, b) => a.d - b.d);
}

function showNotification(title, message) {
  chrome.notifications.create('ccm-' + Date.now(), {
    type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title, message, priority: 2,
  });
}

function notifyDrops(drops) {
  const lines = drops.slice(0, 4).map((x) => `${x.name} ${x.label}: ${x.from}% → ${x.to}% (${x.d} п.п.)`);
  if (drops.length > 4) lines.push(`и ещё ${drops.length - 4}`);
  showNotification('Cardra: резкое падение конверсии за 5 минут', lines.join('\n'));
}

async function setBadge(text, color, title) {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: '#ffffff' });
  await chrome.action.setTitle({ title });
}

// На значке: изменение общей конверсии pay-in за 5 минут.
function badgeText(d) {
  const a = Math.abs(d);
  const t = a >= 10 ? String(Math.round(a)) : a.toFixed(1);
  if (parseFloat(t) === 0) return '0';
  return (d > 0 ? '+' : '-') + t;
}

async function paint(snap, cfg) {
  const level = overallLevel(snap, cfg);
  const now = `Cardra pay-in ${snap.summary.payin}% · pay-out ${snap.summary.payout}%`;
  if (!level) { await setBadge('…', COLORS.off, now + ' · изменение появится после пересчёта'); return null; }
  const d = round2(snap.summary.payin - snap.prev.summary.payin);
  const o = round2(snap.summary.payout - snap.prev.summary.payout);
  const sg = (v) => (v > 0 ? '+' : '') + v;
  await setBadge(badgeText(d), COLORS[level], `${now} · за 5 минут: pay-in ${sg(d)} п.п., pay-out ${sg(o)} п.п.`);
  return level;
}

let running = null;
function refresh(force) {
  if (!running) running = doRefresh(force).finally(() => { running = null; });
  return running;
}

let detailRequest = 0;
async function refreshDetail(force, now) {
  const request = ++detailRequest;
  const { watch, detail: old } = await chrome.storage.local.get(['watch', 'detail']);
  if (!watch || watch.kind === 'merchants') return null;
  const kind = watch.kind || 'providers';
  const project = kind === 'projects';
  const mine = old?.key === watch.key && old.kind === kind ? old : null;
  let detail;
  try {
    const id = project ? watch.projectId : (await providerIds([watch]))[watch.key];
    if (!id) throw new ApiError('api', project ? 'Не найден ID проекта' : 'Провайдер не найден в админке');
    const filter = project ? { project_ids: [id] } : { provider_ids: [id] };
    const groups = project ? PROJECT_GROUPS : DETAIL_GROUPS;
    const view = await loadView({ range: dayRange(now), filter, groups, old: mine, force, now });
    detail = { ...view, ...watch, kind };
  } catch (e) {
    const error = { kind: e.kind || 'unknown', message: e.message || String(e), at: Date.now() };
    detail = { ...(mine || {}), ...watch, kind, error };
  }
  if (request !== detailRequest) return null;
  await chrome.storage.local.set({ detail });
  return detail;
}

async function doRefresh(force) {
  const cfg = await getCfg();
  const { snap: old } = await chrome.storage.local.get('snap');
  const now = new Date();
  let snap = null;
  try {
    snap = await loadView({ range: dayRange(now), filter: {}, groups: MAIN_GROUPS, old, force, now });
    snap.level = await paint(snap, cfg);
    await chrome.storage.local.set({ snap });
    // Уведомление один раз на каждый новый пересчёт админки.
    const fresh = old && old.updatedAt && old.updatedAt !== snap.updatedAt;
    if (cfg.notify && fresh) {
      const drops = findDrops(snap, cfg);
      if (drops.length) notifyDrops(drops);
    }
  } catch (e) {
    const error = { kind: e.kind || 'unknown', message: e.message || String(e), at: Date.now() };
    await chrome.storage.local.set({ snap: { ...(old || {}), error } });
    await setBadge(error.kind === 'auth' ? '?' : '!', COLORS.off, error.message);
    return null;
  }
  await refreshDetail(force, now);
  return snap;
}

function schedule() {
  chrome.alarms.create('poll', { periodInMinutes: POLL_MINUTES, delayInMinutes: 0.1 });
}

chrome.runtime.onInstalled.addListener(async () => {
  const { watch } = await chrome.storage.local.get('watch');
  const reset = ['snap', 'detail', 'cps', 'hist'];
  if (watch?.kind === 'merchants') reset.push('watch');
  await chrome.storage.local.remove(reset);
  schedule();
});
chrome.runtime.onStartup.addListener(schedule);
chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.windows.create({ url: chrome.runtime.getURL('popup.html?window=1'), type: 'popup', width: 810, height: 680 });
});
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'poll') refresh(false); });
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg) return false;
  if (msg.type === 'refresh') {
    refresh(!!msg.force).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'testNotify') {
    showNotification('Cardra: проверка уведомлений', 'Так будет выглядеть уведомление о резком падении конверсии.');
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'watch') {
    detailRequest++;
    const watch = { kind: msg.kind, key: msg.key, name: msg.name, projectId: msg.projectId, providerId: msg.providerId };
    const set = msg.key ? chrome.storage.local.set({ watch }) : chrome.storage.local.remove(['watch', 'detail']);
    set.then(() => (msg.key ? refreshDetail(false, new Date()) : null)).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

if (typeof module !== 'undefined') module.exports = { dayRange, levelOf, overallLevel, refresh, refreshDetail, prevIsFresh, badgeText, findDrops };
