#!/usr/bin/env node
// Prüft alle Serien aus data/library.json auf neue Kapitel und schreibt data/feed.json.
// Verarbeitet außerdem Nachrichten an den Telegram-Bot und bereitet Telegram-Beiträge vor.
//
//   node scripts/update.mjs          prüfen, Telegram aktualisieren, Dateien schreiben
//   node scripts/update.mjs --test   Testnachricht an Telegram schicken
//   node scripts/update.mjs --test   Testnachricht an Telegram schicken

import { readFile, writeFile, rm } from 'node:fs/promises';
import {
  ACTIVE, FOLLOW, searchLink, seriesUrl, matchTitle, configureSites, asuraFromUrl, asuraLink, asuraCode, fixAsura, asuraSlugFromUrl, siteOf, parseChapter, titleFromUrl, norm, muIdFrom, readUrl, fmtCh,
  tasteModel, predict, excludeSet, isExcluded, visibleGenres,
} from '../lib/core.js';

const LIB = 'data/library.json';
const FEED = 'data/feed.json';
const MU = 'https://api.mangaupdates.com/v1';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const DAY = 864e5;
const DETAIL_TTL = 7 * DAY;
const REC_TTL = 30 * DAY;
const REC_FETCH_LIMIT = 12;
const RUN_BUDGET = 7 * 60000; // höchstens 7 Minuten Prüfen pro Lauf
// Wie oft (Minuten) je Status geprüft wird
const DUE_MIN = { reading: 0, paused: 50, plan: 50, done: 360, dropped: 720 };
const MAX_NEW_CARDS = 40;  // neue Serien-Beiträge pro Lauf (Telegram erlaubt ~20/Min. pro Kanal)
const MAX_EDITS = 80;

// Token aus dem Secret heraussuchen, auch wenn Text wie „HTTP API:“ mitkopiert wurde.
const TG_RAW = process.env.TELEGRAM_BOT_TOKEN || '';
const TG_TOKEN = TG_RAW.match(/\d{6,}:[\w-]{30,}/)?.[0] || TG_RAW.replace(/\s+/g, '');
// Chat-IDs ebenso tolerant: "-100123…" oder "@kanalname"
const pickId = v => String(v || '').match(/-?\d{5,}|@\w{4,}/)?.[0] || '';
const TG_CHAT = pickId(process.env.TELEGRAM_CHAT_ID);
const TG_ALLOWED = new Set([pickId(process.env.TELEGRAM_OWNER_ID), TG_CHAT].filter(Boolean));
const APP_URL = process.env.APP_URL || '';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => writeFile(f, JSON.stringify(v, null, 2) + '\n');
const uid = () => Math.random().toString(36).slice(2, 10);
const today = () => new Date().toISOString().slice(0, 10);

async function get(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { 'User-Agent': UA, ...(opt.headers || {}) }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} antwortet ${r.status}`);
  return r;
}

// ---------- MangaUpdates ----------
let lastMu = 0;
async function mu(path, body) {
  for (let i = 0; i < 4; i++) {
    const wait = 800 - (Date.now() - lastMu);
    if (wait > 0) await sleep(wait);
    lastMu = Date.now();
    const r = await fetch(MU + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
    }).catch(e => ({ ok: false, status: 0, err: e }));
    if (r.ok) return r.json();
    if (r.status === 0 || r.status === 429 || r.status >= 500) { await sleep(4000 * (i + 1)); continue; }
    throw new Error(`MangaUpdates ${path} -> ${r.status}`);
  }
  throw new Error(`MangaUpdates ${path} nicht erreichbar`);
}

async function muSearch(q) {
  const d = await mu('/series/search', { search: q, perpage: 10 });
  const nq = norm(q);
  let best = null, bestScore = -Infinity;
  (d.results || []).forEach((r, i) => {
    const rec = r.record;
    let sc = -i;
    if (norm(rec.title) === nq || norm(r.hit_title) === nq) sc += 100;
    else if (norm(rec.title).includes(nq) || norm(r.hit_title).includes(nq)) sc += 20;
    if (/manhwa|manhua|manga/i.test(rec.type)) sc += 15;
    if (/novel/i.test(rec.type)) sc -= 60;
    if (sc > bestScore) { bestScore = sc; best = rec; }
  });
  return best?.series_id ?? null;
}

const cleanDesc = s => String(s || '')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[*_#>]+/g, '')
  .replace(/\n{2,}/g, '\n').trim().slice(0, 600);

function pickDetails(d) {
  const recIds = [
    ...(d.recommendations || []).map(r => ({ id: r.series_id, w: r.weight || 1 })),
    ...(d.category_recommendations || []).map(r => ({ id: r.series_id, w: r.weight || 1 })),
  ].filter(r => r.id).slice(0, 14).map((r, i) => [r.id, Math.round(100 / (1 + i * 0.2))]);
  return {
    title: d.title,
    url: d.url,
    cover: d.image?.url?.original || null,
    allGenres: (d.genres || []).map(g => g.genre),
    type: d.type,
    year: d.year,
    muRating: d.bayesian_rating || null,
    muStatus: String(d.status || '').split('\n')[0].slice(0, 80),
    completed: !!d.completed,
    desc: cleanDesc(d.description),
    recIds,
  };
}

async function muReleases(id) {
  const d = await mu('/releases/search', { search: String(id), search_type: 'series', perpage: 40 });
  const byGroup = {};
  for (const { record: r } of d.results || []) {
    const ch = parseChapter(r.chapter);
    if (ch == null) continue;
    for (const g of r.groups || [{ name: '?' }]) {
      const cur = byGroup[g.name];
      if (!cur || ch > cur.ch) byGroup[g.name] = { ch, date: r.release_date || r.time_added?.as_rfc3339?.slice(0, 10) };
    }
  }
  return byGroup;
}

// ---------- Seiten, die sich direkt abfragen lassen ----------
const ADAPTERS = {
  async flame(url) {
    const u = new URL(url);
    const id = u.pathname.match(/\/series\/(\d+)/)?.[1];
    if (!id) throw new Error('Flame-Link ohne Serien-Nummer');
    const html = await (await get(`${u.origin}/series/${id}`)).text();
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error('Flame-Seite hat sich geändert');
    const p = JSON.parse(m[1]).props?.pageProps || {};
    const ch = (p.chapters || [])
      .map(c => ({ n: parseChapter(c.chapter), url: `${u.origin}/series/${id}/${c.token}`, t: c.release_date }))
      .filter(c => c.n != null).sort((a, b) => b.n - a.n);
    if (!ch.length) throw new Error('keine Kapitel gefunden');
    return {
      title: p.series?.title, genres: p.series?.tags,
      latest: ch[0].n, date: ch[0].t ? new Date(ch[0].t * 1000).toISOString().slice(0, 10) : null,
      recent: ch.slice(0, 40).map(c => [c.n, c.url]),
    };
  },
  async manhuatop(url) {
    const u = new URL(url);
    const m = u.pathname.match(/^\/(manhua|manga|manhwa)\/([^/]+)/);
    if (!m) throw new Error('Manhuatop-Link ohne Serie');
    const base = `${u.origin}/${m[1]}/${m[2]}`;
    const html = await (await get(base + '/')).text();
    const re = new RegExp(`/${m[1]}/${m[2]}/chapter-(\\d+(?:[.-]\\d+)?)/`, 'g');
    let best = null;
    for (const x of html.matchAll(re)) {
      const n = Number(x[1].replace('-', '.'));
      if (best == null || n > best.n) best = { n, slug: x[1] };
    }
    if (!best) throw new Error('keine Kapitel gefunden');
    const date = html.match(new RegExp(`chapter-${best.slug}\\\\?"[^{}]{0,200}?date\\\\?":\\\\?"(\\d{4}-\\d\\d-\\d\\d)`))?.[1] || null;
    return { latest: best.n, date, recent: [[best.n, `${base}/chapter-${best.slug}/`]] };
  },
  async voyce(url) {
    const slug = new URL(url).pathname.match(/\/series\/([^/]+)/)?.[1];
    if (!slug) throw new Error('Voyce-Link ohne Serie');
    const html = await (await get(`https://www.voyce.me/series/${slug}`)).text();
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    const sr = m && JSON.parse(m[1]).props?.pageProps?.series;
    if (!sr) throw new Error('Voyce-Seite hat sich geändert');
    const n = Number(sr.chapters_count) || null;
    if (!n) throw new Error('keine Kapitel gefunden');
    return { title: sr.title, genres: sr.genres, latest: n, date: null, recent: [] };
  },
  // Asura und MGRead liegen hinter Cloudflare: dafür springt MangaUpdates ein.
};

// ---------- Telegram ----------
async function tg(method, body, retried = false) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  const j = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (!j.ok && j.error_code === 429 && !retried) {
    await sleep(((j.parameters?.retry_after || 5) + 1) * 1000);
    return tg(method, body, true);
  }
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
  return j.result;
}
const tag = s => '#' + String(s).replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 40);

function seriesTitle(s, info) { return s.title || info?.title || titleFromUrl(s.links?.[0]?.url) || 'Unbenannt'; }

// Nachrichten an den Bot: Links hinzufügen, "Gelesen"-Knöpfe, /id
// Telegram ist abschaltbar: settings.telegram = false in der Bibliothek (Standard: aus)
const tgOn = lib => !!TG_TOKEN && lib.settings?.telegram === true;

async function handleBot(lib, feed, replies) {
  if (!tgOn(lib)) return false;
  let changed = false;
  console.log(`Telegram: Bot-Nummer ${TG_TOKEN.split(':')[0] || '–'}, Token-Länge ${TG_TOKEN.length}`);
  await tg('getMe', {}).then(me => console.log(`Telegram: angemeldet als @${me.username}`)).catch(e => console.warn('Telegram getMe: ' + e.message));
  if (!/^\d+:[\w-]{30,}$/.test(TG_TOKEN)) console.warn('TELEGRAM_BOT_TOKEN sieht nicht wie ein Bot-Token aus (erwartet: Zahlen:Buchstaben, ca. 46 Zeichen). Länge jetzt: ' + TG_TOKEN.length);
  const updates = await tg('getUpdates', { offset: (feed.tg?.offset || 0) + 1, timeout: 0, allowed_updates: ['message', 'channel_post', 'callback_query'] }).catch(e => { console.warn(e.message); return []; });
  for (const u of updates) {
    feed.tg = { ...(feed.tg || {}), offset: u.update_id };
    const msg = u.message || u.channel_post;
    const from = String(u.callback_query?.from?.id ?? msg?.from?.id ?? msg?.chat?.id ?? '');
    const chat = msg?.chat?.id ?? u.callback_query?.message?.chat?.id;
    const text = msg?.text || msg?.caption || '';
    if (msg && /^\/(start|id)\b/.test(text)) {
      replies.push({ chat, text: `Chat-ID: <code>${chat}</code>\nDeine User-ID: <code>${msg.from?.id ?? '–'}</code>\n\nTrag die Chat-ID als <b>TELEGRAM_CHAT_ID</b> und deine User-ID als <b>TELEGRAM_OWNER_ID</b> in den Repository-Secrets ein.` });
      continue;
    }
    if (!TG_ALLOWED.has(from)) continue;
    if (u.callback_query) {
      const [k, id, n] = String(u.callback_query.data || '').split('|');
      const s = lib.series.find(x => x.uid === id);
      if (k === 'r' && s) {
        s.read = Math.max(s.read || 0, Number(n));
        s.upd = Date.now(); changed = true;
        replies.push({ edit: { chat, message_id: u.callback_query.message.message_id }, read: Number(n) });
      }
      tg('answerCallbackQuery', { callback_query_id: u.callback_query.id, text: 'Gespeichert' }).catch(() => {});
      continue;
    }
    const urls = text.match(/https?:\/\/[^\s<>"]+/g) || [];
    for (const raw of urls) {
      // Asura-Link? Dann Code und Domain für alle Serien übernehmen (ein Link reicht)
      const ac = asuraFromUrl(raw), cur = asuraCode();
      if (ac && (ac.code !== cur.code || ac.origin !== cur.origin)) {
        lib.settings = { ...(lib.settings || {}), asura: ac }; configureSites(lib.settings); changed = true;
        replies.push({ chat, text: `✓ Asura-Code aktualisiert (${esc(ac.code)}). Alle Asura-Links sind angepasst.` });
      }
      if (/asura/.test(raw) && !/\/(comics|series)\/[^/]+/.test(raw)) { if (!ac) replies.push({ chat, text: 'Schick mir den Link einer Serie auf Asura (…/comics/name-code), dann passe ich alle Links an.' }); continue; }
      // Geteilt wie aus dem Browser: Kapitel-Link → Serien-Link, Titel aus der Adresse
      const url = seriesUrl(fixAsura(raw));
      const t = titleFromUrl(url);
      const site = siteOf(url);
      const cands = lib.series.map(s => ({ s, names: [s.title, feed.series[s.uid]?.title, ...(feed.series[s.uid]?.altTitles || [])].filter(Boolean) }));
      let existing = lib.series.find(s => (s.links || []).some(l => seriesUrl(l.url) === url) || (s.asura && s.asura === asuraSlugFromUrl(url))) || (t ? matchTitle(cands, t)?.s : null);
      // Titel zu verschieden (z. B. Asura „Pick Me Up, Infinite Gacha“ = MangaUpdates „Pick Me Up!“)? Über MangaUpdates zuordnen
      if (!existing && t) {
        const mid = await muSearch(t).catch(() => null);
        if (mid) existing = lib.series.find(s => String(s.muId || feed.series[s.uid]?.muId || '') === String(mid)) || null;
      }
      const aslug = asuraSlugFromUrl(url);
      if (existing && aslug) {
        // Asura: nur den geprüften Namen merken, der Code wird immer aktuell ergänzt
        const name = seriesTitle(existing, feed.series[existing.uid]);
        if (existing.asura !== aslug) { existing.asura = aslug; existing.links = (existing.links || []).filter(l => siteOf(l.url).id !== 'asura'); existing.upd = Date.now(); changed = true; }
        replies.push({ chat, text: `✓ Asura-Link gespeichert bei <b>${esc(name)}</b>.\nAb jetzt öffnet „Jetzt lesen“ direkt das richtige Kapitel.` });
      } else if (existing) {
        const name = seriesTitle(existing, feed.series[existing.uid]);
        existing.links ||= [];
        if (!existing.links.some(l => seriesUrl(l.url) === url)) {
          // gleiche Seite schon verlinkt (z. B. alte Domain)? dann ersetzen statt doppeln
          const k = existing.links.findIndex(l => siteOf(l.url).id === site.id && site.id !== 'other');
          if (k >= 0) existing.links[k] = { url }; else existing.links.push({ url });
          existing.upd = Date.now(); changed = true;
        }
        replies.push({ chat, text: `✓ Link gespeichert bei <b>${esc(name)}</b> (${esc(site.name)}).\nAb jetzt öffnet „Jetzt lesen“ direkt das richtige Kapitel.${existing.status === 'plan' ? '\n\nLiest du sie gerade? Stell sie in der App auf „Lese ich“, dann bekommst du neue Kapitel mit Ton.' : ''}` });
      } else {
        const s = { uid: uid(), title: '', links: [{ url }], muId: null, status: 'reading', rating: 0, read: 0, notes: '', added: today(), upd: Date.now() };
        lib.series.push(s); changed = true;
        replies.push({ chat, text: `Neu hinzugefügt (${esc(site.name)})`, fallback: t || url, uid: s.uid });
      }
    }
  }
  return changed;
}

// ---------- Hauptlauf ----------
async function run() {
  const lib = await readJson(LIB, { version: 1, settings: {}, series: [] });
  configureSites(lib.settings);
  const feed = await readJson(FEED, {});
  feed.series ||= {}; feed.recCache ||= {}; feed.tg ||= {};
  const outbox = { posts: [], replies: [] };

  const libChanged = await handleBot(lib, feed, outbox.replies);
  const extraGroups = (lib.settings?.groups || []).map(g => new RegExp(g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));

  const ex = excludeSet(lib.settings);
  const keep = new Set();
  // Viele Serien: „Lese ich“ wird jedes Mal geprüft, der Rest seltener; dazu ein Zeitlimit pro Lauf.
  const started = Date.now();
  const age = s => { const c = feed.series[s.uid]?.checked; return c ? (Date.now() - Date.parse(c)) / 60000 : Infinity; };
  const order = [...lib.series].sort((a, b) => (b.status === 'reading') - (a.status === 'reading') || age(b) - age(a));
  let checked = 0, skipped = 0;
  const blockedSites = new Set();
  for (const s of order) {
    keep.add(s.uid);
    const prev = feed.series[s.uid] || {};
    const changed = (prev.links || []).map(l => l.url).join('|') !== (s.links || []).map(l => l.url).join('|')
      || (s.muId && muIdFrom(s.muId) !== prev.muId);
    const due = !prev.checked || changed || age(s) >= (DUE_MIN[s.status || 'reading'] ?? 50);
    if (!due || (Date.now() - started > RUN_BUDGET && prev.checked)) { skipped++; continue; }
    checked++;
    const cur = { ...prev, error: null, checked: new Date().toISOString() };
    const errors = [];

    // 1) Seiten direkt
    cur.links = [];
    for (const l of s.links || []) {
      const site = siteOf(l.url);
      const r = { url: l.url, site: site.id, name: site.name };
      if (ADAPTERS[site.id] && !blockedSites.has(site.id)) {
        try { Object.assign(r, await ADAPTERS[site.id](l.url)); } catch (e) {
          // Seite sperrt diesen Server (z. B. Flame bei GitHub): für den Rest des Laufs überspringen, MangaUpdates springt ein.
          if (/ 40[13]$/.test(e.message)) blockedSites.add(site.id);
          else { r.error = e.message; errors.push(`${site.name}: ${e.message}`); }
          const old = (prev.links || []).find(x => x.url === l.url);
          if (old?.recent) r.recent = old.recent;
        }
      }
      cur.links.push(r);
    }

    // 2) MangaUpdates
    try {
      const q = s.title || cur.links.find(l => l.title)?.title || titleFromUrl(s.links?.[0]?.url);
      let id = muIdFrom(s.muId);
      if (!id && prev.muId && prev.muQuery === q) id = prev.muId;
      if (!id && q) { id = await muSearch(q); cur.muQuery = q; }
      cur.muId = id || null;
      if (id) {
        if (prev.muId !== id || !prev.detailsAt || !prev.allGenres || Date.now() - prev.detailsAt > DETAIL_TTL) {
          Object.assign(cur, pickDetails(await mu(`/series/${id}`)), { detailsAt: Date.now() });
        }
        cur.groups = await muReleases(id);
      } else {
        cur.groups = {};
      }
    } catch (e) { errors.push(e.message); }

    if (!cur.allGenres?.length) cur.allGenres = cur.links.find(l => l.genres?.length)?.genres || [];
    cur.genres = visibleGenres(cur.allGenres, ex);
    if (!cur.title) cur.title = cur.links.find(l => l.title)?.title || titleFromUrl(s.links?.[0]?.url);

    // 3) Neuestes Kapitel bestimmen: direkte Seiten + bevorzugte Gruppen (aus deinen Links und Einstellungen)
    const wanted = [...new Set((s.links || []).map(l => siteOf(l.url)).filter(x => x.group))].map(x => x.group).concat(extraGroups)
      .concat(s.group ? [new RegExp(s.group.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')] : []);
    const cands = cur.links.filter(l => l.latest != null).map(l => ({ n: l.latest, date: l.date, src: l.name }));
    const groups = Object.entries(cur.groups || {});
    const pref = groups.filter(([g]) => wanted.some(re => re.test(g)));
    for (const [g, v] of (pref.length ? pref : groups)) cands.push({ n: v.ch, date: v.date, src: g });
    cands.sort((a, b) => b.n - a.n || String(b.date).localeCompare(String(a.date)));
    if (cands[0]) { cur.latest = cands[0].n; cur.latestSrc = cands[0].src; cur.latestDate = cands[0].date || prev.latestDate || null; }
    if (cur.latest != null && prev.latest != null && cur.latest > prev.latest) cur.newAt = new Date().toISOString();
    cur.error = errors.length && cur.latest == null ? errors.join(' · ') : (errors.length ? errors.join(' · ') : null);

    // 4) Telegram-Beitrag, wenn wirklich neu (nicht beim allerersten Check)
    const seen = Math.max(prev.latest ?? Infinity, s.read || 0);
    if (prev.latest != null && cur.latest > seen && FOLLOW.has(s.status || 'reading')) {
      outbox.posts.push({ uid: s.uid, from: seen, to: cur.latest });
    }
    feed.series[s.uid] = cur;
    console.log(`${(cur.title || '?').slice(0, 40).padEnd(40)} ${fmtCh(cur.latest).padStart(6)}  ${cur.latestSrc || ''}${cur.error ? '  ! ' + cur.error : ''}`);
    if (Date.now() - started > RUN_BUDGET && !prev.checked) break; // neue Serien: Rest beim nächsten Lauf
  }
  for (const s of lib.series) keep.add(s.uid);
  for (const k of Object.keys(feed.series)) if (!keep.has(k)) delete feed.series[k];

  await buildRecs(lib, feed);
  feed.updatedAt = new Date().toISOString();

  // Erst speichern, dann Telegram: so geht der Kapitelstand nie verloren.
  if (libChanged) await writeJson(LIB, lib);
  await writeJson(FEED, feed);
  if (tgOn(lib)) { try { await syncTelegram(lib, feed, outbox); } catch (e) { console.warn('Telegram:', e.message); } }
  else console.log('Telegram: abgeschaltet.');
  await writeJson(FEED, feed);
  if (blockedSites.size) console.log(`Gesperrt für diesen Server: ${[...blockedSites].join(', ')} – dort zählt MangaUpdates.`);
  console.log(`\n${checked} von ${lib.series.length} Serien geprüft (${skipped} noch nicht fällig), ${outbox.posts.length} Benachrichtigungen, ${feed.recs.length} Empfehlungen.`);
}

async function buildRecs(lib, feed) {
  const inLib = new Set(Object.values(feed.series).map(s => s.muId).filter(Boolean));
  const pool = {};
  for (const s of lib.series) {
    const w = s.rating > 0 ? s.rating - 5.5 : (s.status === 'reading' ? 0.8 : 0);
    if (w <= 0) continue;
    for (const [id, score] of feed.series[s.uid]?.recIds || []) {
      if (inLib.has(id)) continue;
      pool[id] = (pool[id] || 0) + w * score;
    }
  }
  const top = Object.entries(pool).sort((a, b) => b[1] - a[1]).slice(0, 48);
  let fetched = 0;
  for (const [id] of top) {
    const c = feed.recCache[id];
    if (c && c.allGenres && Date.now() - c.at < REC_TTL) continue;
    if (fetched >= REC_FETCH_LIMIT) break;
    try {
      const d = pickDetails(await mu(`/series/${id}`));
      delete d.recIds;
      feed.recCache[id] = { ...d, at: Date.now() };
      fetched++;
    } catch (e) { console.warn('Empfehlung', id, e.message); }
  }
  const keepIds = new Set(top.map(([id]) => String(id)));
  for (const k of Object.keys(feed.recCache)) if (!keepIds.has(k)) delete feed.recCache[k];
  const ex = excludeSet(lib.settings);
  feed.recs = top
    .filter(([id]) => feed.recCache[id] && !/novel/i.test(feed.recCache[id].type || '') && !isExcluded(feed.recCache[id].allGenres, ex))
    .map(([id, score]) => {
      const { at, allGenres, ...r } = feed.recCache[id];
      return { muId: Number(id), score: Math.round(score), ...r, allGenres, genres: visibleGenres(allGenres, ex) };
    });
}

// ---------- Telegram: Serien-Beiträge, Benachrichtigungen, Index ----------
// Aufbau wie bei Archiv-Kanälen: ein Beitrag pro Serie (wird still aktuell gehalten),
// neue Kapitel als Antwort darauf (mit Benachrichtigung), oben ein angepinnter Index nach Genre.

const hash = s => { let h = 0; for (const c of s) h = (h * 31 + c.codePointAt(0)) | 0; return h; };
const tgLink = (chat, id) => {
  const c = String(chat);
  if (c.startsWith('-100')) return `https://t.me/c/${c.slice(4)}/${id}`;
  if (c.startsWith('@')) return `https://t.me/${c.slice(1)}/${id}`;
  return null;
};
const okUrl = u => /^https?:\/\/[^\s]+$/.test(u || '');
const pubStatus = s => String(s || '').match(/\((ongoing|complete|completed|hiatus|cancelled|canceled|finished|dropped)\)/i)?.[1] || '';

function card(s, info, model) {
  const title = seriesTitle(s, info);
  const read = s.read || 0;
  const unread = info.latest != null ? Math.max(0, info.latest - read) : 0;
  const genres = info.genres || [];
  const meta = [info.type, info.year, pubStatus(info.muStatus)].filter(Boolean).join(' · ');
  const lines = [`<b>${esc(title)}</b>`];
  if (meta) lines.push(esc(meta));
  lines.push('');
  lines.push(`Kapitel: ${fmtCh(read)} gelesen · ${fmtCh(info.latest)} erschienen${info.latestSrc ? ` (${esc(info.latestSrc)})` : ''}`);
  lines.push(info.latest == null ? 'Noch keine Kapitel-Infos' : unread > 0 ? `<b>${fmtCh(unread)} ungelesen</b>` : 'Auf dem neuesten Stand');
  lines.push(s.rating > 0 ? `Deine Wertung: ★ ${s.rating}/10` : `Für dich: ≈ ${predict(model, genres, info.muRating)}/10`);
  if (info.muRating) lines.push(`MangaUpdates: ${info.muRating}${okUrl(info.url) ? ` · <a href="${esc(info.url)}">Infos</a>` : ''}`);
  lines.push(`Status: ${esc((STATUS_DE[s.status] || STATUS_DE.reading))}`);
  if (genres.length) lines.push(`Genres: ${esc(genres.join(', '))}`);
  if (s.notes) lines.push(`Notiz: ${esc(s.notes.slice(0, 200))}`);
  lines.push('', [...genres.slice(0, 6).map(tag), tag(title)].join(' '));
  const next = read + 1;
  const go = unread > 0 ? readUrl(s, info, next) : readUrl(s, info, info.latest ?? next);
  const direct = (s.links || []).length > 0 || !!asuraLink(s);
  const sl = direct ? null : searchLink(s, info);
  let caption = lines.join('\n');
  if (caption.length > 1000) caption = lines.filter(l => !l.startsWith('#')).join('\n');
  if (caption.length > 1000) caption = caption.slice(0, 990).replace(/<[^>]*$/, '') + '…';

  const kb = [];
  if (okUrl(go)) kb.push([{ text: sl ? `🔎 Auf ${sl.name} suchen` : `▶️ JETZT LESEN · Kapitel ${fmtCh(unread > 0 ? next : (info.latest ?? next))}`, url: go }]);
  const sites = (s.links || []).filter(l => okUrl(l.url)).slice(0, 4).map(l => ({ text: siteOf(l.url).name, url: fixAsura(l.url) }));
  if (sites.length) kb.push(sites);
  if (unread > 0) {
    const row = [{ text: `Gelesen bis ${fmtCh(info.latest)}`, callback_data: `r|${s.uid}|${info.latest}` }];
    if (unread > 1) row.push({ text: '+1 gelesen', callback_data: `r|${s.uid}|${next}` });
    kb.push(row);
  }
  return { caption, keyboard: kb };
}

const STATUS_DE = { reading: 'Lese ich', plan: 'Geplant', paused: 'Pausiert', done: 'Fertig', dropped: 'Abgebrochen' };

function indexChunks(lib, feed, model) {
  const t = feed.tg || {};
  const info = s => feed.series[s.uid] || {};
  const link = (s, label) => {
    const u = tgLink(TG_CHAT, t.cards?.[s.uid]?.id) || readUrl(s, info(s), (s.read || 0) + 1);
    return okUrl(u) ? `<a href="${esc(u)}">${esc(label)}</a>` : esc(label);
  };
  const prog = s => `${fmtCh(s.read || 0)}/${fmtCh(info(s).latest)}`;
  const score = s => s.rating || predict(model, info(s).genres, info(s).muRating);
  const follow = lib.series.filter(s => FOLLOW.has(s.status || 'reading'));
  const plan = lib.series.filter(s => s.status === 'plan');
  const rest = lib.series.filter(s => !ACTIVE.has(s.status || 'reading'));
  const unread = follow.filter(s => info(s).latest > (s.read || 0))
    .sort((a, b) => String(info(b).latestDate).localeCompare(String(info(a).latestDate)));

  const out = ['<b>INDEX</b>', `${follow.length} am Lesen · ${plan.length} geplant · ${unread.length} mit neuen Kapiteln`, ''];
  out.push(unread.length ? '<b>NEUE KAPITEL</b>' : '<b>ALLES GELESEN</b>');
  for (const s of unread) out.push(`▸ ${link(s, seriesTitle(s, info(s)))} · ${prog(s)}`);

  // Jede Serie einmal, unter ihrem Lieblingsgenre; Genres und Serien nach deinem Geschmack sortiert.
  const rank = Object.fromEntries(model.genres.map((g, i) => [g.genre, i]));
  const byGenre = (list, title, line) => {
    if (!list.length) return;
    out.push('', `<b>━━ ${title} ━━</b>`);
    const by = {};
    for (const s of list) {
      const g = (info(s).genres || []).slice().sort((a, b) => (rank[a] ?? 999) - (rank[b] ?? 999))[0] || 'Ohne Genre';
      (by[g] ||= []).push(s);
    }
    for (const g of Object.keys(by).sort((a, b) => (rank[a] ?? 999) - (rank[b] ?? 999))) {
      out.push('', `<b>${esc(g.toUpperCase())}</b> ${tag(g)}`);
      for (const s of by[g].sort((a, b) => score(b) - score(a))) out.push(line(s));
    }
  };
  byGenre(follow, 'LESE ICH', s => `${s.rating ? '★' + s.rating : '≈' + score(s)}  ${link(s, seriesTitle(s, info(s)))} · ${prog(s)}`);
  byGenre(plan, 'GEPLANT', s => `${s.rating ? '★' + s.rating : '≈' + score(s)}  ${link(s, seriesTitle(s, info(s)))} · ${fmtCh(info(s).latest)} Kap.`);
  if (rest.length) {
    out.push('', '<b>━━ ARCHIV ━━</b>');
    for (const s of rest.sort((a, b) => score(b) - score(a))) out.push(`${STATUS_DE[s.status]}: ${link(s, seriesTitle(s, info(s)))}${s.rating ? ' ★' + s.rating : ''}`);
  }
  if (okUrl(APP_URL)) out.push('', `<a href="${esc(APP_URL)}">Alles in der App öffnen</a>`);

  // Teile: höchstens ~3800 Zeichen und 80 Links pro Nachricht
  const chunks = [{ text: '', links: 0 }];
  for (const l of out) {
    const n = (l.match(/<a /g) || []).length;
    const c = chunks.at(-1);
    if ((c.text + l).length > 3800 || c.links + n > 80) chunks.push({ text: '', links: 0 });
    chunks.at(-1).text += l + '\n';
    chunks.at(-1).links += n;
  }
  return chunks.map(c => c.text.trim()).filter(Boolean);
}

async function syncIndex(lib, feed, model) {
  const t = feed.tg;
  t.index ||= [];
  const chunks = indexChunks(lib, feed, model);
  const h = hash(chunks.join('|'));
  if (t.indexHash === h && t.index.length === chunks.length) return;
  const stamp = `\n\n<i>Stand ${new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</i>`;
  for (let i = 0; i < chunks.length; i++) {
    const nextLink = i < chunks.length - 1 && t.index[i + 1] && tgLink(TG_CHAT, t.index[i + 1]);
    const text = chunks[i] + (nextLink ? `\n\n<a href="${nextLink}">Weiter zu Teil ${i + 2}</a>` : '') + (i === 0 ? stamp : '');
    const opts = { chat_id: TG_CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true };
    if (t.index[i]) {
      try { await tg('editMessageText', { ...opts, message_id: t.index[i] }); await sleep(400); continue; } catch (e) {
        if (/not modified/.test(e.message)) continue;
        if (!/not found|can't be edited|MESSAGE_ID_INVALID/i.test(e.message)) { console.warn(e.message); continue; }
      }
    }
    const m = await tg('sendMessage', { ...opts, disable_notification: true }).catch(e => { console.warn(e.message); return null; });
    if (!m) continue;
    t.index[i] = m.message_id;
    if (i === 0) await tg('pinChatMessage', { chat_id: TG_CHAT, message_id: m.message_id, disable_notification: true }).catch(e => console.warn('Anpinnen:', e.message));
    await sleep(3100);
  }
  for (const id of t.index.splice(chunks.length)) await tg('deleteMessage', { chat_id: TG_CHAT, message_id: id }).catch(() => {});
  t.indexHash = h;
}

async function syncTelegram(lib, feed, outbox) {
  if (!TG_TOKEN) { console.log('Telegram: kein TELEGRAM_BOT_TOKEN gesetzt, übersprungen.'); return; }
  const model = tasteModel(lib.series, feed);
  const t = (feed.tg ||= {});
  const byUid = Object.fromEntries(lib.series.map(s => [s.uid, s]));

  if (!TG_CHAT) {
    for (const r of outbox.replies) if (!r.edit) await tg('sendMessage', { chat_id: r.chat, text: r.text + (r.fallback ? `: ${esc(r.fallback)}` : ''), parse_mode: 'HTML' }).catch(e => console.warn(e.message));
    console.log('Telegram: kein TELEGRAM_CHAT_ID gesetzt, nur Bot-Antworten.');
    return;
  }
  if (t.chat && t.chat !== TG_CHAT) { t.cards = {}; t.index = []; t.indexHash = null; }
  t.chat = TG_CHAT;
  t.cards ||= {};

  // 2) Serien-Beiträge anlegen oder still aktualisieren
  let sent = 0, edited = 0;
  const rank = { reading: 0, paused: 1, plan: 2, done: 3, dropped: 4 };
  for (const s of [...lib.series].sort((a, b) => (rank[a.status] ?? 0) - (rank[b.status] ?? 0))) {
    const info = feed.series[s.uid];
    if (!info) continue;
    if (!t.cards[s.uid] && sent >= MAX_NEW_CARDS) continue;
    if (t.cards[s.uid] && edited >= MAX_EDITS) continue;
    const { caption, keyboard } = card(s, info, model);
    const h = hash(caption + JSON.stringify(keyboard) + (info.cover || ''));
    const c = t.cards[s.uid];
    if (c?.h === h) continue;
    const reply_markup = { inline_keyboard: keyboard };
    if (c) {
      try {
        if (c.photo) await tg('editMessageCaption', { chat_id: TG_CHAT, message_id: c.id, caption, parse_mode: 'HTML', reply_markup });
        else await tg('editMessageText', { chat_id: TG_CHAT, message_id: c.id, text: caption, parse_mode: 'HTML', reply_markup, disable_web_page_preview: true });
        c.h = h; edited++; await sleep(400); continue;
      } catch (e) {
        if (/not modified/.test(e.message)) { c.h = h; continue; }
        if (!/not found|can't be edited|MESSAGE_ID_INVALID/i.test(e.message)) { console.warn(e.message); continue; }
      }
    }
    const base = { chat_id: TG_CHAT, parse_mode: 'HTML', reply_markup, disable_notification: true };
    let m = null, photo = false;
    if (info.cover) { m = await tg('sendPhoto', { ...base, photo: info.cover, caption }).catch(() => null); photo = !!m; }
    if (!m) m = await tg('sendMessage', { ...base, text: caption, disable_web_page_preview: true }).catch(e => { console.warn(e.message); return null; });
    if (m) { t.cards[s.uid] = { id: m.message_id, photo, h }; sent++; }
    await sleep(3100); // Telegram erlaubt etwa 20 Beiträge pro Minute in einem Kanal
  }
  for (const id of Object.keys(t.cards)) {
    if (byUid[id]) continue;
    await tg('deleteMessage', { chat_id: TG_CHAT, message_id: t.cards[id].id }).catch(() => {});
    delete t.cards[id];
  }

  // Antworten des Bots
  for (const r of outbox.replies) {
    try {
      if (r.edit) {
        const isCard = Object.values(t.cards || {}).some(c => c.id === r.edit.message_id);
        if (!isCard) await tg('editMessageReplyMarkup', { chat_id: r.edit.chat, message_id: r.edit.message_id, reply_markup: { inline_keyboard: [[{ text: `✓ Gelesen bis ${fmtCh(r.read)}`, callback_data: 'noop' }]] } });
      } else {
        let text = r.text;
        const i = r.uid && feed.series[r.uid];
        if (r.uid) text += `: <b>${esc(i?.title || r.fallback)}</b>`;
        if (i?.latest != null) text += `\nNeuestes Kapitel: ${fmtCh(i.latest)}${i.latestSrc ? ` (${esc(i.latestSrc)})` : ''}`;
        if (r.uid && t.cards?.[r.uid] && tgLink(TG_CHAT, t.cards[r.uid].id)) text += `\n<a href="${tgLink(TG_CHAT, t.cards[r.uid].id)}">Zum Serien-Beitrag</a>`;
        await tg('sendMessage', { chat_id: r.chat, text, parse_mode: 'HTML', disable_web_page_preview: true });
      }
    } catch (e) { console.warn(e.message); }
    await sleep(400);
  }
  // 3) Neue Kapitel: Antwort auf den Serien-Beitrag, mit Ton
  for (const p of outbox.posts) {
    const s = byUid[p.uid], info = feed.series[p.uid];
    if (!s || !info) continue;
    const title = seriesTitle(s, info);
    const range = p.to - p.from > 1 && Number.isFinite(p.from) ? ` (${fmtCh(p.from + 1)}–${fmtCh(p.to)})` : '';
    const go = readUrl(s, info, (s.read || 0) + 1);
    const sl = (s.links || []).length || asuraLink(s) ? null : searchLink(s, info);
    const text = `<b>Neu: ${esc(title)}</b>\nKapitel ${fmtCh(p.to)} ist da${range}${info.latestSrc ? ` · ${esc(info.latestSrc)}` : ''}\n\n${[...(info.genres || []).slice(0, 4).map(tag), tag(title)].join(' ')}`;
    const kb = [];
    if (okUrl(go)) kb.push([{ text: sl ? `🔎 Auf ${sl.name} suchen` : `▶️ JETZT LESEN · Kapitel ${fmtCh((s.read || 0) + 1)}`, url: go }]);
    kb.push([{ text: `Gelesen bis ${fmtCh(p.to)}`, callback_data: `r|${s.uid}|${p.to}` }]);
    const reply = t.cards[s.uid] ? { reply_parameters: { message_id: t.cards[s.uid].id, allow_sending_without_reply: true } } : {};
    const preview = { disable_web_page_preview: true };
    await tg('sendMessage', { chat_id: TG_CHAT, text, parse_mode: 'HTML', ...preview, reply_markup: { inline_keyboard: kb }, ...reply })
      .catch(e => console.warn(e.message));
    await sleep(3100);
  }

  // 4) Index
  await syncIndex(lib, feed, model);
  console.log(`Telegram: ${sent} Serien-Beiträge neu, ${edited} aktualisiert, ${outbox.posts.length} Benachrichtigungen.`);
}

async function test() {
  if (!TG_TOKEN || !TG_CHAT) throw new Error('TELEGRAM_BOT_TOKEN und TELEGRAM_CHAT_ID müssen gesetzt sein.');
  await tg('sendMessage', { chat_id: TG_CHAT, text: '<b>Manhwa Hub</b> ist verbunden. Serien-Beiträge, Index und neue Kapitel landen ab jetzt hier.', parse_mode: 'HTML' });
  console.log('Testnachricht verschickt.');
}

// ---------- Flame Comics direkt von der Seite importieren ----------
// Laufende, pausierte und abgeschlossene Serien. Was schon in der Bibliothek ist (gleiche
// MangaUpdates-Nummer oder exakt gleicher Titel), bekommt nur den Flame-Link dazu – keine Dopplungen.
async function importFlame() {
  const lib = await readJson(LIB, { version: 1, settings: {}, series: [] });
  configureSites(lib.settings);
  const feed = await readJson(FEED, {});
  feed.series ||= {};
  const ex = excludeSet(lib.settings);
  const origin = 'https://flamecomics.xyz';
  const list = (await (await get(`${origin}/api/series`)).json())
    .filter(x => /ongoing|hiatus|completed/i.test(x.status || ''));
  const byMu = new Map(), byTitle = new Map();
  for (const s of lib.series) {
    const i = feed.series[s.uid] || {};
    const id = muIdFrom(s.muId) || i.muId;
    if (id) byMu.set(id, s);
    for (const t of [s.title, i.title]) if (t) byTitle.set(norm(t), s);
  }
  console.log(`Flame: ${list.length} Serien (laufend, pausiert, abgeschlossen).`);
  let added = 0, merged = 0, already = 0, blocked = 0;
  const limit = Number(process.env.IMPORT_LIMIT) || Infinity;
  for (const it of list.slice(0, limit)) {
    const url = `${origin}/series/${it.id}`;
    try {
      if (lib.series.some(s => (s.links || []).some(l => /flamecomics/.test(l.url) && l.url.match(/\/series\/(\d+)/)?.[1] === String(it.id)))) { already++; continue; }
      const html = await (await get(url)).text();
      const p = JSON.parse(html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)[1]).props.pageProps;
      const title = p.series?.title || it.label;
      const names = [title, ...(p.series?.altTitles || [])].map(x => norm(String(x).trim())).filter(Boolean);
      if (isExcluded(p.series?.tags, ex)) { blocked++; continue; }
      // MangaUpdates-Nummer nur bei eindeutigem Titel-Treffer übernehmen
      let muId = null;
      const r = await mu('/series/search', { search: title, perpage: 10 });
      for (const { record: rec, hit_title } of r.results || []) {
        if (/novel/i.test(rec.type || '')) continue;
        if (names.includes(norm(rec.title)) || names.includes(norm(hit_title))) { muId = rec.series_id; break; }
      }
      const twin = (muId && byMu.get(muId)) || names.map(n => byTitle.get(n)).find(Boolean);
      if (twin) {
        twin.links ||= [];
        twin.links.push({ url });
        twin.upd = Date.now();
        merged++;
        console.log(`  + Flame-Link bei „${feed.series[twin.uid]?.title || twin.title}“`);
        continue;
      }
      let d = null;
      if (muId) { d = pickDetails(await mu(`/series/${muId}`)); if (isExcluded(d.allGenres, ex)) { blocked++; continue; } }
      const s = { uid: uid(), title: '', links: [{ url }], muId: muId ? String(muId) : null, status: 'plan', rating: 0, read: 0, notes: '', added: today(), upd: Date.now() };
      lib.series.push(s);
      if (muId) byMu.set(muId, s);
      byTitle.set(norm(title), s);
      const ch = (p.chapters || []).map(c => ({ n: parseChapter(c.chapter), url: `${origin}/series/${it.id}/${c.token}`, t: c.release_date })).filter(c => c.n != null).sort((a, b) => b.n - a.n);
      feed.series[s.uid] = {
        ...(d || {}), title: d?.title || title, allGenres: d?.allGenres || p.series?.tags || [],
        genres: visibleGenres(d?.allGenres || p.series?.tags || [], ex), detailsAt: d ? Date.now() : undefined, muId,
        links: [{ url, site: 'flame', name: 'Flame', title, latest: ch[0]?.n ?? null, date: ch[0]?.t ? new Date(ch[0].t * 1000).toISOString().slice(0, 10) : null, recent: ch.slice(0, 40).map(c => [c.n, c.url]) }],
        groups: {}, latest: ch[0]?.n ?? null, latestSrc: 'Flame', latestDate: ch[0]?.t ? new Date(ch[0].t * 1000).toISOString().slice(0, 10) : null,
        checked: new Date().toISOString(),
      };
      added++;
    } catch (e) { console.warn(it.label, e.message); }
  }
  await writeJson(LIB, lib);
  await writeJson(FEED, feed);
  console.log(`Fertig: ${added} neu als „Geplant“, ${merged} schon vorhanden (Flame-Link ergänzt), ${already} hatten den Link schon, ${blocked} wegen Genre ausgelassen.`);
}

// ---------- Katalog einer Gruppe importieren (z. B. alles von Asura) ----------
// node scripts/update.mjs --import Asura [Tage]
// Nimmt jede Serie, bei der die Gruppe in den letzten [Tage] Tagen ein Kapitel veröffentlicht hat,
// ohne ausgeschlossene Genres (Standard: Boys Love, Yuri) und ohne Novels, als „Geplant“ auf.
async function importGroup(name, days = 180) {
  const lib = await readJson(LIB, { version: 1, settings: {}, series: [] });
  configureSites(lib.settings);
  const feed = await readJson(FEED, {});
  feed.series ||= {};
  const ex = excludeSet(lib.settings);
  const g = (await mu('/groups/search', { search: name, perpage: 10 })).results
    ?.map(r => r.record).find(r => norm(r.name) === norm(name)) ;
  if (!g) throw new Error(`Gruppe „${name}“ nicht bei MangaUpdates gefunden`);
  const list = (await mu(`/groups/${g.group_id}/series`)).series_titles || [];
  const have = new Set(lib.series.map(s => muIdFrom(s.muId) || feed.series[s.uid]?.muId).filter(Boolean));
  const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const since = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  console.log(`${g.name}: ${list.length} Serien bei MangaUpdates, ${have.size} schon in der Bibliothek.`);
  let added = 0, old = 0, blocked = 0, novels = 0;
  let seen = 0;
  const limit = Number(process.env.IMPORT_LIMIT) || Infinity;
  for (const it of list) {
    if (have.has(it.series_id)) continue;
    if (++seen > limit) break;
    try {
      const groups = await muReleases(it.series_id);
      const own = Object.entries(groups).filter(([k]) => re.test(k)).map(([, v]) => v).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      if (!own || String(own.date) < since) { old++; continue; }
      const d = pickDetails(await mu(`/series/${it.series_id}`));
      if (/novel/i.test(d.type || '')) { novels++; continue; }
      if (isExcluded(d.allGenres, ex)) { blocked++; continue; }
      const s = { uid: uid(), title: '', links: [], muId: String(it.series_id), group: g.name, status: 'plan', rating: 0, read: 0, notes: '', added: today(), upd: Date.now() };
      lib.series.push(s);
      const best = Object.entries(groups).filter(([k]) => re.test(k)).map(([k, v]) => ({ ...v, k })).sort((a, b) => b.ch - a.ch)[0];
      feed.series[s.uid] = {
        ...d, genres: visibleGenres(d.allGenres, ex), detailsAt: Date.now(), muId: it.series_id, links: [], groups,
        latest: best.ch, latestSrc: best.k, latestDate: best.date, checked: new Date().toISOString(),
      };
      added++;
      if (added % 20 === 0) { console.log(`${added} hinzugefügt …`); await writeJson(LIB, lib); await writeJson(FEED, feed); }
    } catch (e) { console.warn(it.title, e.message); }
  }
  await writeJson(LIB, lib);
  await writeJson(FEED, feed);
  console.log(`Fertig: ${added} neu als „Geplant“, ${old} ohne ${g.name}-Kapitel seit ${since}, ${blocked} wegen Genre ausgelassen, ${novels} Novels.`);
}

const arg = process.argv[2];
(arg === '--test' ? test() : arg === '--import' ? (/flame/i.test(process.argv[3] || '') ? importFlame() : importGroup(process.argv[3] || 'Asura', Number(process.argv[4]) || 180)) : run())
  .catch(e => { console.error(e); process.exit(1); });
