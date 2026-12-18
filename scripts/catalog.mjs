// Katalog für „Entdecken“: die besten Manhwa und Manhua aus vielen Quellen, durchsuchbar in der App.
// Getrennt von deiner Bibliothek: der Katalog wird nur durchsucht, auf neue Kapitel geprüft wird nur, was du merkst.
// Regeln: nur Manhwa/Manhua (Voyce: Webcomics), keine Mangas, kein BL, kein Yuri, nichts für Erwachsene-only (Hentai).
// Fällt eine Quelle aus (z. B. Sperre), bleiben ihre Einträge aus dem letzten Lauf erhalten.
//
//   node scripts/catalog.mjs            alle Quellen
//   node scripts/catalog.mjs flame      nur eine Quelle neu laden
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { norm, excludeSet, isExcluded } from '../lib/core.js';

const OUT = new URL('../data/catalog.json', import.meta.url);
const LIB = new URL('../data/library.json', import.meta.url);
const FEED = new URL('../data/feed.json', import.meta.url);
const UA = 'Mozilla/5.0 (compatible; manhwa-hub catalog; personal use)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJson = async (u, d) => { try { return JSON.parse(await readFile(u, 'utf8')); } catch { return d; } };
const num = s => { const m = String(s ?? '').match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
const day = s => (s ? String(s).slice(0, 10) : null);
const BLOCK_RE = /\b(yaoi|shounen ai|shonen ai|boys'? ?love|\bbl\b|yuri|shoujo ai|girls'? ?love|\bgl\b|hentai|lolicon|shotacon)\b/i;

async function get(url, type = 'text', opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: type === 'json' ? 'application/json' : 'text/html', ...(opts.headers || {}) } });
  if (!r.ok) { const e = new Error(`${new URL(url).hostname} antwortet ${r.status}`); e.status = r.status; throw e; }
  return type === 'json' ? r.json() : r.text();
}
const post = (url, body, extra = {}) => get(url, 'json', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...extra } });

// ---------- Manhuatop: Listenseiten enthalten die Daten als JSON (Next.js) ----------
function rscText(html) {
  return [...html.matchAll(/self\.__next_f\.push\(\[1,"(.*?)"\]\)/gs)].map(m => { try { return JSON.parse(`"${m[1]}"`); } catch { return ''; } }).join('');
}
function manhuatopItems(html) {
  const txt = rscText(html), out = [];
  const re = /\{"id":"\d+","slug":"[^"]*","title":/g;
  let m;
  while ((m = re.exec(txt))) {
    let depth = 0, i = m.index, inStr = false;
    for (; i < txt.length; i++) {
      const c = txt[i];
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}' && --depth === 0) break;
    }
    try { const o = JSON.parse(txt.slice(m.index, i + 1)); if (o.path?.startsWith('/manhua/') && o.thumbnail) out.push(o); } catch {}
  }
  return out;
}
async function manhuatopPages(base, max) {
  const all = new Map();
  for (let p = 1; p <= max; p++) {
    const url = p === 1 ? base : `${base}page/${p}/`;
    let items;
    try { items = manhuatopItems(await get(url)); } catch (e) {
      if (p === 1) throw e;
      if (e.status === 404) break; // letzte Seite erreicht
      console.warn(`  ${url}: ${e.message}`); await sleep(3000); continue;
    }
    if (!items.length) break;
    for (const o of items) all.set(o.path, o);
    if (p % 50 === 0) console.log(`  Manhuatop ${base.split('/').slice(-2, -1)[0]}: Seite ${p}, ${all.size}`);
    await sleep(700);
  }
  return all;
}
const MT_BLOCK_GENRES = ['yaoi', 'shounen-ai', 'soft-yaoi', 'yaoibl', 'yuri', 'yuri-gl', 'girls-love', 'shoujo-ai'];
async function fromManhuatop(prev = []) {
  // erst die BL-/Yuri-Kategorien einsammeln, diese Titel fliegen raus
  const blocked = new Set();
  const general = new Set((manhuatopItems(await get('https://manhuatop.org/manhua/'))).map(o => o.path));
  for (const g of MT_BLOCK_GENRES) {
    try {
      const m = await manhuatopPages(`https://manhuatop.org/manhua-genre/${g}/`, 200);
      const paths = [...m.keys()];
      // Schutz: liefert die Kategorie nur die allgemeine Liste (unbekannte Kategorie), nicht verwenden
      if (paths.length && paths.slice(0, 24).every(p => general.has(p)) && paths.length >= 24) { console.warn(`  Kategorie ${g} sieht allgemein aus, übersprungen`); continue; }
      for (const p of paths) blocked.add(p);
    } catch (e) { console.warn(`  Kategorie ${g}: ${e.message}`); }
  }
  console.log(`  Manhuatop: ${blocked.size} BL-/Yuri-Titel ausgeschlossen`);
  const full = !prev.length || new Date().getUTCDay() === 0; // sonntags komplett, sonst nur die zuletzt aktualisierten
  const all = await manhuatopPages('https://manhuatop.org/manhua/', full ? 800 : 40);
  const out = [];
  for (const o of all.values()) {
    if (blocked.has(o.path)) continue;
    if (/manga|novel/i.test(o.mangaType || '')) continue;
    const ch = o.latestChapters?.[0];
    out.push({
      t: o.title, c: o.thumbnail, ty: o.mangaType || null, st: o.status || null,
      rawPop: { mt: o.views || 0 },
      s: { manhuatop: { u: 'https://manhuatop.org' + o.path, l: num(ch?.label), d: day(ch?.updatedAt || o.updatedAt) } },
    });
  }
  if (!full) {
    const seen = new Set(out.map(x => x.s.manhuatop.u));
    for (const x of prev) if (!seen.has(x.s.manhuatop.u) && !blocked.has(x.s.manhuatop.u.replace('https://manhuatop.org', ''))) out.push(x);
  }
  return out;
}

// ---------- Flame: öffentliche Serienliste ----------
async function fromFlame() {
  const d = await get('https://flamecomics.xyz/api/series', 'json');
  const list = Array.isArray(d) ? d : d.series || [];
  return list.filter(s => s.label && !/dropped|cancel/i.test(s.status || '')).map(s => ({
    t: s.label, c: s.image ? (/^https?:/.test(s.image) ? s.image : `https://cdn.flamecomics.xyz/uploads/images/series/${s.id}/${s.image}`) : null,
    ty: 'Manhwa', st: s.status || null,
    s: { flame: { u: `https://flamecomics.xyz/series/${s.id}`, l: num(s.chapter_count), d: null } },
  }));
}

// ---------- Voyce.Me: Sitemap + Serienseite (Genres, Typ, Aufrufe) ----------
async function fromVoyce(prev = []) {
  const xml = await get('https://www.voyce.me/sitemap.xml');
  const slugs = [...new Set([...xml.matchAll(/\/series\/([^/<\s]+)<\/loc>/g)].map(m => m[1]))];
  console.log(`  Voyce: ${slugs.length} Serien in der Sitemap`);
  const full = !prev.length || new Date().getUTCDay() === 0;
  const known = new Map(prev.map(x => [x.s.voyce.u.split('/').pop(), x]));
  const out = full ? [] : slugs.filter(sl => known.has(sl)).map(sl => known.get(sl));
  if (!full) slugs.splice(0, slugs.length, ...slugs.filter(sl => !known.has(sl)));
  let i = 0;
  for (const slug of slugs) {
    i++;
    try {
      const h = await get(`https://www.voyce.me/series/${slug}`);
      const m = h.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
      const s = m && JSON.parse(m[1])?.props?.pageProps?.series;
      if (s?.title) out.push({
        t: s.title, c: s.thumbnail ? `https://cdn.voyce.me/${s.thumbnail}` : null, ty: s.type || 'Webcomic', g: s.genres || [], st: s.status || null,
        rawPop: { vo: s.views_count || 0 },
        s: { voyce: { u: `https://www.voyce.me/series/${slug}`, l: s.chapters_count || null, d: null } },
      });
    } catch (e) { if (e.status === 429) await sleep(10000); }
    if (i % 200 === 0) console.log(`  Voyce: ${i}/${slugs.length}`);
    await sleep(350);
  }
  return out;
}

// ---------- MangaUpdates: bestbewertete Manhwa und Manhua (größte Datenbank) ----------
async function fromMangaUpdates() {
  const out = [];
  for (const [type, pages] of [['Manhwa', 60], ['Manhua', 30]]) {
    for (let page = 1; page <= pages; page++) {
      let d;
      try { d = await post('https://api.mangaupdates.com/v1/series/search', { type: [type], orderby: 'rating', perpage: 100, page }); }
      catch (e) { console.warn(`  MU ${type} Seite ${page}: ${e.message}`); break; }
      const res = d.results || [];
      if (!res.length) break;
      for (const { record: r } of res) {
        if ((r.rating_votes || 0) < 15) continue;
        out.push({
          t: r.title, c: r.image?.url?.original || null, ty: r.type, y: r.year || null, g: (r.genres || []).map(x => x.genre),
          r: r.bayesian_rating || null, mu: String(r.series_id), muUrl: r.url,
          rawPop: { muv: r.rating_votes || 0 },
        });
      }
      await sleep(600);
    }
  }
  return out;
}

// ---------- AniList: Beliebtheit, englische Titel, Genres, Tags ----------
async function fromAniList() {
  const q = `query($p:Int,$c:CountryCode){Page(page:$p,perPage:50){pageInfo{hasNextPage}media(type:MANGA,countryOfOrigin:$c,sort:POPULARITY_DESC,isAdult:false){
    id title{english romaji} synonyms coverImage{large} genres tags{name rank} popularity averageScore status startDate{year} chapters siteUrl format}}}`;
  const out = [];
  for (const [c, pages] of [['KR', 60], ['CN', 30]]) {
    for (let p = 1; p <= pages; p++) {
      let d;
      for (let tries = 0; tries < 4; tries++) {
        try { d = await post('https://graphql.anilist.co', { query: q, variables: { p, c } }); break; }
        catch (e) { if (e.status === 429) { await sleep(30000); continue; } console.warn(`  AniList ${c} ${p}: ${e.message}`); break; }
      }
      const media = d?.data?.Page?.media || [];
      for (const m of media) {
        if (m.format === 'NOVEL') continue;
        const tags = (m.tags || []).filter(t => t.rank >= 40).map(t => t.name);
        out.push({
          t: m.title.english || m.title.romaji, alt: [m.title.romaji, ...(m.synonyms || [])].filter(Boolean),
          c: m.coverImage?.large || null, ty: c === 'KR' ? 'Manhwa' : 'Manhua', y: m.startDate?.year ? String(m.startDate.year) : null,
          g: [...(m.genres || []), ...tags.filter(t => /boys' love|yuri|girls' love|shounen ai|shoujo ai/i.test(t))],
          r: m.averageScore ? m.averageScore / 10 : null, st: m.status ? m.status.toLowerCase() : null, al: m.siteUrl,
          rawPop: { al: m.popularity || 0 },
        });
      }
      if (!d?.data?.Page?.pageInfo?.hasNextPage) break;
      await sleep(2300); // AniList erlaubt etwa 30 Anfragen pro Minute
    }
  }
  return out;
}

// ---------- Scan-Gruppen bei MangaUpdates: wer übersetzt was ----------
// id = Gruppe bei MangaUpdates, site = Webseite der Gruppe (für die Suche dort)
export const GROUPS = {
  asura: { id: 43229596679, name: 'Asura', site: 'asurascans.com' },
  flame: { id: null, name: 'Flame', site: 'flamecomics.xyz' },
  reaper: { id: 11782777312, name: 'Reaper', site: 'reaperscans.com' },
  hive: { id: 2596030869, name: 'Hive', site: 'hivetoons.org' },
  thunder: { id: 14216424754, name: 'Thunderscans', site: 'en-thunderscans.com' },
  reset: { id: 29220865805, name: 'Reset', site: 'tasho.net' },
  vortex: { id: 36815069742, name: 'Vortex', site: 'vortexscans.org' },
  gdscans: { id: 62806084700, name: 'Galaxy Degen', site: 'gdscans.com' },
  violet: { id: 71508340202, name: 'Violet', site: 'violetscans.com' },
  demonic: { id: 49607540673, name: 'Demonic', site: 'demonicscans.org' },
  hijala: { id: 40131978609, name: 'Hijala', site: 'en-hijala.com' },
  rokari: { id: 26921687624, name: 'Rokari', site: 'rokaricomics.com' },
};
async function fromGroups(lib, feed) {
  const slugs = new Map(), known = new Map();
  for (const s of lib.series || []) {
    const i = feed.series?.[s.uid] || {};
    const id = String(s.muId || i.muId || '');
    if (!id) continue;
    if (s.asura) slugs.set(id, s.asura);
    if (i.cover) known.set(id, i);
  }
  const out = [];
  for (const [key, g] of Object.entries(GROUPS)) {
    if (!g.id) continue;
    let d;
    try { d = await get(`https://api.mangaupdates.com/v1/groups/${g.id}/series`, 'json'); } catch (e) { console.warn(`  Gruppe ${g.name}: ${e.message}`); continue; }
    for (const x of d.series_titles || []) {
      const id = String(x.series_id), i = known.get(id) || {};
      const u = key === 'asura' && slugs.get(id) ? `https://asurascans.com/comics/${slugs.get(id)}` : null;
      out.push({
        t: x.title, mu: id, c: i.cover || null, ty: i.type || null, g: i.allGenres || i.genres || null, r: i.muRating || null,
        s: { [key]: { u, l: key === 'asura' ? i.latest ?? null : null, d: key === 'asura' ? i.latestDate || null : null } },
        fromGroup: true,
      });
    }
    console.log(`  Gruppe ${g.name}: ${(d.series_titles || []).length}`);
    await sleep(600);
  }
  return out;
}

// ---------- Zusammenführen: gleiche Serie (MangaUpdates-Nummer oder Titel) = ein Eintrag ----------
const key = t => norm(String(t ?? '').replace(/\((manhwa|manhua|webtoon|remake|official|\d{4})\)/gi, '')).replace(/(mhtop|mh)$/, '');
function merge(lists) {
  const items = [], byKey = new Map(), byMu = new Map();
  for (const it of lists.flat()) {
    const keys = [it.t, ...(it.alt || [])].map(key).filter(k => k && k.length > 2);
    let cur = (it.mu && byMu.get(it.mu)) || keys.map(k => byKey.get(k)).find(Boolean);
    if (!cur) { cur = { t: it.t, s: {}, rawPop: {}, g: [] }; items.push(cur); }
    cur.s = { ...cur.s, ...(it.s || {}) };
    cur.rawPop = { ...cur.rawPop, ...(it.rawPop || {}) };
    for (const f of ['c', 'ty', 'y', 'r', 'mu', 'muUrl', 'al', 'st']) if (cur[f] == null && it[f] != null) cur[f] = it[f];
    if (it.r != null && it.mu) cur.r = it.r; // MangaUpdates-Wertung bevorzugt
    if (it.g?.length) cur.g = [...new Set([...(cur.g || []), ...it.g])];
    if (!it.fromGroup) cur.solid = true;
    if (it.mu) byMu.set(it.mu, cur);
    for (const k of keys) if (!byKey.has(k)) byKey.set(k, cur);
  }
  return items;
}

// Beliebtheit 0–100 aus den Rangplätzen je Quelle
function popularity(items) {
  const metrics = ['al', 'mt', 'vo', 'muv'];
  for (const m of metrics) {
    const vals = items.map(x => x.rawPop?.[m]).filter(v => v > 0).sort((a, b) => a - b);
    if (!vals.length) continue;
    for (const x of items) {
      const v = x.rawPop?.[m];
      if (!(v > 0)) continue;
      let lo = 0, hi = vals.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (vals[mid] < v) lo = mid + 1; else hi = mid; }
      const pct = Math.round((lo / vals.length) * 100);
      x.p = Math.max(x.p || 0, m === 'al' ? pct : pct - 5); // AniList-Beliebtheit zählt am meisten
    }
  }
}

// ---------- Startseite: angesagt diesen Monat (AniList-Trends) + Bestenlisten, klein und schnell ladbar ----------
const HOME = new URL('../data/home.json', import.meta.url);
async function buildHome(cat, lib) {
  const q = `query($c:CountryCode,$p:Int){Page(page:$p,perPage:50){media(type:MANGA,countryOfOrigin:$c,sort:TRENDING_DESC,isAdult:false){
    id trending popularity averageScore title{english romaji} synonyms genres tags{name rank} coverImage{extraLarge color} bannerImage description(asHtml:false) chapters status format}}}`;
  const ex = excludeSet(lib.settings);
  const byKey = new Map();
  for (const it of cat.items) for (const k of [key(it.t)]) if (!byKey.has(k)) byKey.set(k, it);
  const byMuTitle = new Map(cat.items.map(it => [key(it.t), it]));
  const trend = [];
  for (const [c, p] of [['KR', 1], ['KR', 2], ['CN', 1]]) {
    let d;
    try { d = await post('https://graphql.anilist.co', { query: q, variables: { c, p } }); } catch (e) { console.warn(`  Trends ${c}: ${e.message}`); continue; }
    for (const m of d?.data?.Page?.media || []) {
      if (m.format === 'NOVEL') continue;
      const tags = (m.tags || []).filter(t => t.rank >= 40).map(t => t.name);
      const g = [...(m.genres || []), ...tags.filter(t => /boys' love|yuri|girls' love|shounen ai|shoujo ai/i.test(t))];
      if (isExcluded(g, ex) || g.some(x => BLOCK_RE.test(x)) || g.includes('Hentai')) continue;
      const names = [m.title.english, m.title.romaji, ...(m.synonyms || [])].filter(Boolean);
      const hit = names.map(key).map(k => byKey.get(k) || byMuTitle.get(k)).find(Boolean);
      trend.push({
        t: hit?.t || m.title.english || m.title.romaji, c: m.coverImage?.extraLarge || hit?.c, b: m.bannerImage || null, col: m.coverImage?.color || null,
        ty: c === 'KR' ? 'Manhwa' : 'Manhua', g: (m.genres || []).slice(0, 4), r: m.averageScore ? m.averageScore / 10 : hit?.r,
        d: (m.description || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').slice(0, 260), trend: m.trending, pop: m.popularity,
        mu: hit?.mu, s: hit?.s || {},
      });
    }
    await sleep(1500);
  }
  trend.sort((a, b) => b.trend - a.trend);
  const top = cat.items.filter(it => it.r && it.p >= 60).sort((a, b) => b.r - a.r).slice(0, 24);
  const fresh = cat.items.filter(it => Object.values(it.s || {}).some(x => x.d) && it.p >= 40)
    .map(it => [Object.values(it.s).map(x => x.d || '').sort().pop(), it]).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 24).map(x => x[1]);
  const home = { updatedAt: new Date().toISOString(), month: new Date().toLocaleDateString('de-DE', { month: 'long', year: 'numeric' }), trending: trend.slice(0, 30), top, fresh, groups: cat.groups, total: cat.total };
  await writeFile(HOME, JSON.stringify(home) + '\n');
  console.log(`Startseite: ${home.trending.length} angesagt, ${top.length} Top, ${fresh.length} frisch`);
}

// ---------- Neueste Kapitel für alle (auch ohne eigene Prüfung): klein, alle 2 Stunden ----------
// Schlüssel = Host + Pfad der Serienseite, Wert = [neuestes Kapitel, Datum]
const LATEST = new URL('../data/latest.json', import.meta.url);
export const pathKey = u => { try { const x = new URL(u); return (x.hostname.replace(/^www\./, '') + x.pathname).replace(/\/+$/, ''); } catch { return null; } };
async function buildLatest({ catalog, crawl }) {
  const old = await readJson(LATEST, { items: {} });
  const items = old.items || {};
  const put = (u, l, d) => {
    const k = pathKey(u); if (!k || l == null) return;
    const cur = items[k];
    if (!cur || l > cur[0] || (l === cur[0] && d && (!cur[1] || d > cur[1]))) items[k] = [l, d || cur?.[1] || null];
  };
  if (catalog) for (const it of catalog.items) for (const v of Object.values(it.s || {})) if (v.u && v.l) put(v.u, v.l, v.d);
  if (crawl) {
    // MangaUpdates: alle Veröffentlichungen der letzten Tage, von allen Gruppen (auch Asura). Von GitHub aus erreichbar.
    // nur Serien aus dem Katalog (keine Mangas), damit die Datei klein bleibt
    const catMu = new Set((catalog?.items || []).map(it => it.mu).filter(Boolean));
    const catT = new Set((catalog?.items || []).map(it => key(it.t)));
    let n = 0;
    for (let page = 1; page <= 5; page++) {
      let d;
      try { d = await get(`https://api.mangaupdates.com/v1/releases/days?page=${page}&perpage=100&include_metadata=true`, 'json'); }
      catch (e) { console.warn(`  MangaUpdates-Releases: ${e.message}`); break; }
      const res = d.results || [];
      for (const { record: r, metadata: m } of res) {
        const sid = m?.series?.series_id; if (!sid) continue;
        const tkey0 = key(m.series.title || '');
        if (!catMu.has(String(sid)) && !catT.has(tkey0)) continue;
        const chs = String(r.chapter || '').match(/\d+(?:\.\d+)?/g); if (!chs) continue;
        const l = Math.max(...chs.map(Number));
        const k = 'mu:' + sid, cur = items[k];
        if (!cur || l > cur[0]) items[k] = [l, r.release_date || null];
        const tk = 't:' + key(m.series.title);
        if (m.series.title && (!items[tk] || l > items[tk][0])) items[tk] = [l, r.release_date || null];
        n++;
      }
      if (res.length < 100) break;
      await sleep(700);
    }
    console.log(`MangaUpdates: ${n} Veröffentlichungen gelesen`);
    // Manhuatop sperrt GitHub-Server; lokal klappt es, dann nehmen wir es mit
    try {
      const all = await manhuatopPages('https://manhuatop.org/manhua/', 15);
      for (const o of all.values()) { const ch = o.latestChapters?.[0]; put('https://manhuatop.org' + o.path, num(ch?.label), day(ch?.updatedAt || o.updatedAt)); }
      console.log(`Manhuatop: ${all.size} zuletzt aktualisierte Serien gelesen`);
    } catch (e) { console.warn(`Manhuatop übersprungen: ${e.message}`); }
  }
  // Manhuatop-Einträge ohne Bewegung seit 60 Tagen entfernen, damit die Datei klein bleibt (die App merkt sich den Stand beim Merken)
  const cut = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  for (const [k, v] of Object.entries(items)) if ((k.startsWith('manhuatop.org') || k.startsWith('mu:') || k.startsWith('t:')) && (!v[1] || v[1] < cut)) delete items[k];
  await writeFile(LATEST, JSON.stringify({ updatedAt: new Date().toISOString(), items }) + '\n');
  console.log(`Neueste Kapitel: ${Object.keys(items).length} Serien`);
}

async function main() {
  // Rohdaten je Quelle, gepackt: damit gesperrte Quellen (Flame sperrt GitHub) ihre Einträge behalten
  const RAW = new URL('../data/catalog-raw.json.gz', import.meta.url);
  const old = await readFile(RAW).then(b => JSON.parse(gunzipSync(b).toString())).catch(() => ({}));
  const lib = await readJson(LIB, { series: [] }), feed = await readJson(FEED, { series: {} });
  const only = process.argv.slice(2).filter(Boolean);
  if (only.length === 1 && only[0] === 'home') return buildHome(await readJson(OUT, { items: [] }), lib);
  if (only.length === 1 && only[0] === 'fresh') return buildLatest({ crawl: true, catalog: await readJson(OUT, { items: [] }) });
  const sources = {
    anilist: fromAniList, mangaupdates: fromMangaUpdates, manhuatop: () => fromManhuatop(old.raw?.manhuatop), flame: fromFlame, voyce: () => fromVoyce(old.raw?.voyce),
    groups: () => fromGroups(lib, feed),
  };
  const lists = [], counts = {};
  for (const [name, fn] of Object.entries(sources)) {
    let res = null;
    if (!only.length || only.includes(name)) {
      console.log(`${name}…`);
      try { res = await fn(); console.log(`${name}: ${res.length} Titel`); } catch (e) { console.warn(`${name}: übersprungen (${e.message}), alte Einträge bleiben`); }
    }
    if (!res) res = (old.raw?.[name] || []);
    lists.push(res); counts[name] = res.length;
    (old.raw ||= {})[name] = res;
    await writeFile(RAW, gzipSync(JSON.stringify({ updatedAt: new Date().toISOString(), raw: old.raw }), { level: 9 }));
  }
  // Ausschlüsse: deine Einstellungen (Standard: BL, Yuri) + immer Hentai/Loli/Shota; keine Mangas
  const ex = excludeSet(lib.settings);
  let items = merge(lists).filter(x => {
    if (/^(manga|novel|doujinshi|oel)$/i.test(x.ty || '')) return false;
    if (isExcluded(x.g, ex) || (x.g || []).some(g => BLOCK_RE.test(g))) return false;
    if (!x.solid && !x.ty) return false; // nur aus Gruppenlisten, ohne Daten: weglassen
    return true;
  });
  popularity(items);
  items = items.map(x => {
    const o = { t: x.t, c: x.c || undefined, ty: x.ty || undefined, y: x.y || undefined, g: x.g?.length ? x.g.filter(g => !/boys' love|girls' love/i.test(g)).slice(0, 8) : undefined,
      r: x.r != null ? Math.round(x.r * 10) / 10 : undefined, p: x.p || 0, st: x.st || undefined, mu: x.mu || undefined, al: x.al || undefined, s: x.s };
    for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
    return o;
  }).sort((a, b) => b.p - a.p || (b.r || 0) - (a.r || 0));
  const bySite = {};
  for (const x of items) for (const k of Object.keys(x.s || {})) bySite[k] = (bySite[k] || 0) + 1;
  await writeFile(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), total: items.length, sites: bySite, groups: Object.fromEntries(Object.entries(GROUPS).map(([k, g]) => [k, { name: g.name, site: g.site }])), items }) + '\n');
  console.log(`Katalog: ${items.length} Titel. Pro Seite: ${JSON.stringify(bySite)}`);
  const fin = await readJson(OUT, { items: [] });
  await buildLatest({ catalog: fin });
  await buildHome(fin, lib);
}
main().catch(e => { console.error(e); process.exit(1); });
