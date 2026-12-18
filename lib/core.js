// Gemeinsame Logik für App (Browser) und Update-Skript (Node).

export const STATUS = {
  reading: 'Lese ich',
  plan: 'Geplant',
  paused: 'Pausiert',
  done: 'Fertig',
  dropped: 'Abgebrochen',
};
export const ACTIVE = new Set(['reading', 'plan', 'paused']);
// Nur bei diesen gibt es Benachrichtigungen und „neue Kapitel“-Listen. Geplante Serien laufen still mit.
export const FOLLOW = new Set(['reading', 'paused']);

// Bekannte Seiten. `group` = Name der Gruppe bei MangaUpdates,
// `next` = wie die Adresse eines bestimmten Kapitels aussieht.
export const SITES = [
  {
    id: 'asura', name: 'Asura', test: h => /asura/.test(h), group: /asura/i,
    next: (u, n) => u.replace(/\/chapter\/[^/]*\/?$/, '').replace(/\/+$/, '') + '/chapter/' + n,
  },
  { id: 'flame', name: 'Flame', test: h => /flamecomics/.test(h), group: /flame/i },
  {
    id: 'manhuatop', name: 'Manhuatop', test: h => /manhuatop/.test(h),
    next: (u, n) => { const b = manhuatopBase(u); return b ? `${b}/chapter-${String(n).replace('.', '-')}/` : null; },
  },
  { id: 'mgread', name: 'MGRead', test: h => /mgread/.test(h) },
  { id: 'voyce', name: 'Voyce', test: h => /voyce/.test(h) },
];

// Asura-Adressen: /comics/<name>[-<code>]. Der Code wechselt ab und zu, Asura öffnet die Seite aber auch ohne ihn.
// Deshalb bauen wir alle Links ohne Code, dann übersteht jeder Link einen Wechsel.
const ASURA = { origin: 'https://asurascans.com', code: 'a2cee785' };
export function configureSites(settings) {
  const a = settings?.asura;
  if (a?.origin) ASURA.origin = a.origin;
  if (a?.code) ASURA.code = a.code;
}
export const asuraCode = () => ({ ...ASURA });
// Aus einem echten Asura-Link Domain und Code lesen
export function asuraFromUrl(url) {
  try {
    const u = new URL(url);
    if (!/asura/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:comics|series)\/[^/]*?-([0-9a-f]{8})(?:\/|$)/i);
    return m ? { origin: u.origin, code: m[1].toLowerCase() } : null;
  } catch { return null; }
}
export const slugify = t => String(t ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/(\d),(?=\d{3})/g, '$1')
  .replace(/['’`]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
// Gespeicherte Asura-Links immer auf aktuellen Code und aktuelle Domain bringen
export function fixAsura(url) {
  try {
    const u = new URL(url);
    if (!/asura/.test(u.hostname)) return url;
    const m = u.pathname.match(/^\/(?:comics|series)\/([^/]+?)(?:-[0-9a-f]{8})?(\/.*)?$/i);
    return m ? `${ASURA.origin}/comics/${m[1]}${m[2] || ''}` : url;
  } catch { return url; }
}
// Asura benennt Serien oft anders als MangaUpdates („Log-In Murim“ = „murim-login“). Deshalb wird nichts geraten:
// `entry.asura` ist der geprüfte Asura-Name der Serie. Ohne ihn gibt es eine Suche statt einer Fehlerseite.
export function asuraSlugFromUrl(url) {
  try {
    const u = new URL(url);
    if (!/asura/.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:comics|series)\/([^/]+?)(?:-[0-9a-f]{8})?(?:\/|$)/i);
    return m ? m[1].toLowerCase() : null;
  } catch { return null; }
}
export function asuraLink(entry) {
  return entry?.asura ? `${ASURA.origin}/comics/${entry.asura}` : null;
}

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

export function siteOf(url) {
  const h = hostOf(url);
  return SITES.find(s => s.test(h)) || { id: 'other', name: h || 'Link' };
}

export function manhuatopBase(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^\/(manhua|manga|manhwa)\/([^/]+)/);
    return m ? `${u.origin}/${m[1]}/${m[2]}` : null;
  } catch { return null; }
}

// "319-320" -> 320, "c.10.5" -> 10.5, "" -> null
export function parseChapter(s) {
  const m = String(s ?? '').match(/\d+(?:\.\d+)?/g);
  return m ? Math.max(...m.map(Number)) : null;
}

export const fmtCh = n => (n == null ? '–' : String(Math.round(n * 10) / 10));

// Titel aus einem Serien-Link raten: /series/omniscient-readers-viewpoint-7f873ca6 -> "omniscient readers viewpoint"
export function titleFromUrl(url) {
  let parts;
  try { parts = new URL(url).pathname.split('/').filter(Boolean); } catch { return ''; }
  const i = parts.findIndex(p => /^(series|manhua|manhwa|manga|comic|comics|title|webtoon)$/i.test(p));
  let slug = i >= 0 ? parts[i + 1] : parts.find(p => !/^chapter/i.test(p) && !/^\d+$/.test(p));
  if (!slug || /^\d+$/.test(slug)) return '';
  slug = decodeURIComponent(slug)
    .replace(/-[0-9a-f]{6,}$/i, '')
    .replace(/-(mhtop|mh|manhwa|manhua)$/i, '');
  return slug.replace(/[-_]+/g, ' ').trim();
}

export const norm = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');

// MangaUpdates-ID aus Zahl oder Link (https://www.mangaupdates.com/series/n50wl4o/...)
export function muIdFrom(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/mangaupdates\.com\/series\/([0-9a-z]+)/i);
  return m ? parseInt(m[1], 36) : null;
}

// Link zu Kapitel n: exakter Link aus dem Feed, sonst Muster der Seite, sonst Serienseite.
export function readUrl(entry, info, n) {
  const links = (entry.links || []).map(l => ({ ...l, url: fixAsura(l.url) }));
  for (const l of info?.links || []) {
    const hit = (l.recent || []).find(([c]) => c === n);
    if (hit) return hit[1];
  }
  for (const l of links) {
    const s = siteOf(l.url);
    if (s.next) { const u = s.next(l.url, fmtCh(n)); if (u) return u; }
  }
  const a = asuraLink(entry);
  if (a) return SITES[0].next(a, fmtCh(n));
  return links[0]?.url || searchLink(entry, info)?.url || info?.url || null;
}

// Rückfall ohne bekannten Link: Websuche nach der Serie auf der Seite der Gruppe (lädt immer, erster Treffer ist die Serie).
const SEARCH = [
  { re: /asura/i, name: 'Asura', get site() { return hostOf(ASURA.origin); } },
  { re: /flame/i, name: 'Flame', site: 'flamecomics.xyz' },
];
export function searchLink(entry, info) {
  const title = (info?.title || entry.title || '').trim();
  if (!title) return null;
  const hint = [entry.group, info?.latestSrc, ...Object.keys(info?.groups || {})].filter(Boolean).join(' ');
  const s = SEARCH.find(x => x.re.test(hint));
  if (!s) return null;
  // DuckDuckGo mit vorangestelltem Backslash öffnet sofort den ersten Treffer, also die Serienseite selbst.
  return { name: s.name, url: `https://www.google.com/search?q=${encodeURIComponent(`${s.site} comics ${title}`)}` };
}

// Serien-Adresse aus einem geteilten Link (Kapitel-Link → Serie), ohne Tracking-Anhang
export function seriesUrl(url) {
  try {
    const u = new URL(url); u.hash = ''; u.search = '';
    u.pathname = u.pathname.replace(/\/(chapter|ch|kapitel)[-/][^/]*\/?$/i, '/').replace(/\/chapter-[\d.]+\/?$/i, '/');
    if (!/manhuatop/.test(u.hostname)) u.pathname = u.pathname.replace(/\/$/, '');
    return u.toString();
  } catch { return url; }
}

// Welche Serie meint ein geteilter Link? Titel aus der Adresse mit Bibliothek vergleichen (tolerant).
export function matchTitle(candidates, t) {
  const words = x => String(x).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 1);
  const nt = norm(t), wt = new Set(words(t));
  if (!nt) return null;
  let best = null, bestScore = 0;
  for (const c of candidates) for (const name of c.names) {
    const n = norm(name);
    if (!n) continue;
    let sc = 0;
    if (n === nt) sc = 1;
    else if ((n.startsWith(nt) || nt.startsWith(n)) && Math.min(n.length, nt.length) / Math.max(n.length, nt.length) >= 0.55) sc = 0.9;
    else {
      const wn = new Set(words(name)); const inter = [...wt].filter(w => wn.has(w)).length;
      sc = inter / Math.max(1, Math.max(wt.size, wn.size));
    }
    if (sc > bestScore) { bestScore = sc; best = c; }
  }
  return bestScore >= 0.75 ? best : null;
}

// ---------- Geschmack ----------
// Pro Genre: wie weit liegen deine Bewertungen über/unter deinem Schnitt.
export function tasteModel(series, feed) {
  const rated = series.filter(s => s.rating > 0);
  const mean = rated.length ? rated.reduce((a, s) => a + s.rating, 0) / rated.length : 7;
  const g = {};
  for (const s of series) {
    for (const x of feed?.series?.[s.uid]?.genres || []) {
      const e = (g[x] ||= { genre: x, n: 0, rated: 0, sum: 0, ratings: [] });
      e.n++;
      if (s.rating > 0) { e.rated++; e.sum += s.rating - mean; e.ratings.push(s.rating); }
    }
  }
  const genres = Object.values(g).map(e => ({
    ...e,
    avg: e.rated ? mean + e.sum / e.rated : null,
    // Schrumpfung: wenige Bewertungen zählen weniger; Menge in der Bibliothek gibt etwas Bonus.
    aff: e.sum / (e.rated + 3) + 0.15 * Math.log1p(e.n),
  })).sort((a, b) => b.aff - a.aff);
  return { mean, rated: rated.length, genres, aff: Object.fromEntries(genres.map(e => [e.genre, e.aff])) };
}

export function predict(model, genres, muRating) {
  let p = model.mean;
  const a = (genres || []).map(x => model.aff[x] ?? 0);
  if (a.length) p += a.reduce((x, y) => x + y, 0) / Math.sqrt(a.length);
  if (muRating) p += (muRating - 7.5) * 0.4;
  return Math.round(Math.min(10, Math.max(1, p)) * 10) / 10;
}

// ---------- Ausgeschlossene Genres ----------
// Standard: kein Boys Love, kein Yuri/Girls Love. In den Einstellungen änderbar.
export const DEFAULT_EXCLUDE = ['Shounen Ai', 'Yaoi', 'Boys Love', 'BL', 'Shoujo Ai', 'Yuri', 'Girls Love', 'GL'];
// Nie empfehlen, unabhängig von den Einstellungen.
const ALWAYS_EXCLUDE = ['Lolicon', 'Shotacon', 'Hentai'];
export const excludeSet = settings =>
  new Set([...(Array.isArray(settings?.exclude) ? settings.exclude : DEFAULT_EXCLUDE), ...ALWAYS_EXCLUDE].map(norm));
export const isExcluded = (genres, ex) => (genres || []).some(g => ex.has(norm(g)));
export const visibleGenres = (genres, ex) => (genres || []).filter(g => !ex.has(norm(g)));
