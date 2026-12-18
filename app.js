import { STATUS, ACTIVE, FOLLOW, searchLink, configureSites, asuraLink, asuraFromUrl, asuraSlugFromUrl, siteOf, titleFromUrl, muIdFrom, readUrl, fmtCh, tasteModel, predict, norm, DEFAULT_EXCLUDE, excludeSet, isExcluded, visibleGenres } from './lib/core.js';

{
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ls = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('mh.' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('mh.' + k, JSON.stringify(v)); } catch {} },
  };
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const uid = () => Math.random().toString(36).slice(2, 10);

  // ---------- Zustand ----------
  const guess = (() => {
    const h = location.hostname;
    return h.endsWith('.github.io') ? { owner: h.split('.')[0], repo: location.pathname.split('/')[1] || '' } : {};
  })();
  const cfg = { ...guess, ...ls.get('cfg', {}) };
  let lib = ls.get('lib', null);
  let libSha = ls.get('sha', null);
  let dirty = ls.get('dirty', false);
  let feed = ls.get('feed', { series: {}, recs: [] });
  const ui = { tab: 'home', view: 'genres', sort: 'taste', status: 'active', genre: '', q: '', dgenre: '', ...ls.get('ui', {}) };
  ui.tab = 'home'; // die App startet immer auf der Startseite
  const connected = () => !!(cfg.owner && cfg.repo && cfg.token);
  const emptyLib = () => ({ version: 1, settings: { groups: [] }, series: [] });

  // ---------- GitHub ----------
  async function gh(path, opt = {}) {
    const r = await fetch(`https://api.github.com/repos/${cfg.owner}/${cfg.repo}/${path}`, {
      ...opt, cache: 'no-store',
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) },
    });
    if (!r.ok) { const e = new Error(r.status === 401 ? 'Token ungültig' : r.status === 404 ? 'Repo oder Datei nicht gefunden' : `GitHub ${r.status}`); e.status = r.status; throw e; }
    return r.status === 204 ? null : r;
  }
  const b64d = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
  const b64e = s => { let x = ''; for (const c of new TextEncoder().encode(s)) x += String.fromCharCode(c); return btoa(x); };

  async function pull() {
    setSync('lädt…');
    try {
      if (connected()) {
        const [l, f] = await Promise.all([
          gh('contents/data/library.json').then(r => r.json()),
          gh('contents/data/feed.json', { headers: { Accept: 'application/vnd.github.raw+json' } }).then(r => r.json()).catch(() => null),
        ]);
        if (f) feed = f;
        const remote = JSON.parse(b64d(l.content));
        // Bibliothek wurde zurückgesetzt (neue epoch): alten Stand auf dem Gerät verwerfen
        if (dirty && lib && (lib.epoch || 0) === (remote.epoch || 0)) { libSha = l.sha; await push(); }
        else { lib = remote; libSha = l.sha; dirty = false; ls.set('dirty', false); }
      } else {
        const f = await fetch('data/feed.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (f) feed = f;
        // Ohne Verbindung (geteilter Link): eigene, leere Bibliothek auf diesem Gerät.
        // Von der Bibliothek im Repo werden nur die Einstellungen übernommen, nie die Serien.
        const remote = await fetch('data/library.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (!lib || (remote && !lib.own && (remote.epoch || 0) !== (lib.epoch || 0))) lib = { ...emptyLib(), settings: remote?.settings || emptyLib().settings, epoch: remote?.epoch };
        else if (remote?.settings) lib.settings = { ...remote.settings, ...lib.settings, asura: remote.settings.asura || lib.settings?.asura };
        lib.own = true;
      }
      lib ||= emptyLib();
      ls.set('lib', lib); ls.set('feed', feed); ls.set('sha', libSha);
      setSync(stamp());
    } catch (e) {
      lib ||= emptyLib();
      setSync(e.message, true);
    }
    render();
  }

  let saveTimer;
  function commit(msg) {
    ls.set('lib', lib); dirty = true; ls.set('dirty', true);
    render();
    if (msg) toast(msg);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(push, 1200);
  }
  async function push() {
    if (!connected()) { setSync('lokal gespeichert'); return; }
    setSync('speichert…');
    const body = () => JSON.stringify({ message: 'App: Bibliothek aktualisiert', content: b64e(JSON.stringify({ ...lib, own: undefined }, null, 2) + '\n'), sha: libSha || undefined });
    try {
      let r;
      try { r = await gh('contents/data/library.json', { method: 'PUT', body: body() }); }
      catch (e) {
        if (e.status !== 409 && e.status !== 422) throw e;
        // Zwischendurch geändert (z. B. vom Telegram-Bot): zusammenführen, neuere Einträge gewinnen.
        const cur = await gh('contents/data/library.json').then(x => x.json());
        lib = merge(JSON.parse(b64d(cur.content)), lib);
        libSha = cur.sha;
        r = await gh('contents/data/library.json', { method: 'PUT', body: body() });
      }
      libSha = (await r.json()).content.sha;
      dirty = false; lib.deleted = []; ls.set('dirty', false); ls.set('sha', libSha); ls.set('lib', lib);
      setSync('gespeichert · Check läuft');
      setTimeout(refreshFeed, 75000);
    } catch (e) { setSync('Speichern fehlgeschlagen: ' + e.message, true); }
  }
  function merge(remote, local) {
    const out = { ...remote, settings: local.settings || remote.settings };
    const lmap = new Map(local.series.map(s => [s.uid, s]));
    const deleted = new Set(local.deleted || []);
    out.series = remote.series.filter(s => !deleted.has(s.uid)).map(s => {
      const l = lmap.get(s.uid); lmap.delete(s.uid);
      return l && (l.upd || 0) >= (s.upd || 0) ? l : s;
    }).concat([...lmap.values()]);
    out.deleted = [];
    return out;
  }
  async function refreshFeed() {
    try {
      feed = connected()
        ? await gh('contents/data/feed.json', { headers: { Accept: 'application/vnd.github.raw+json' } }).then(r => r.json())
        : await fetch('data/feed.json', { cache: 'no-store' }).then(r => r.json());
      ls.set('feed', feed); setSync(stamp()); render();
    } catch {}
  }

  // ---------- Hilfen ----------
  // Ausgeschlossene Genres (Standard: Boys Love, Yuri) sofort überall ausblenden, auch vor dem nächsten Check.
  // Neueste Kapitel für alle (alle 2 Stunden aktualisiert): für Serien, die der 10-Minuten-Check nicht kennt
  let latest = ls.get('latest', null);
  const pathKey = u => { try { const x = new URL(u); return (x.hostname.replace(/^www\./, '') + x.pathname).replace(/\/+$/, ''); } catch { return null; } };
  fetch('data/latest.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(d => { if (d) { latest = d; ls.set('latest', d); if (lib) render(); } }).catch(() => {});
  function localInfo(s) {
    let l = s.cl?.l ?? null, d = s.cl?.d ?? null;
    const urls = [...(s.links || []).map(x => x.url), ...(s.asura ? [`https://asurascans.com/comics/${s.asura}`] : [])];
    const keys = [...urls.map(pathKey), s.muId ? 'mu:' + (muIdFrom(s.muId) || s.muId) : null, s.title ? 't:' + norm(s.title) : null];
    for (const k of keys) {
      const v = k && latest?.items?.[k];
      if (v && (l == null || v[0] > l || (v[0] === l && v[1] && (!d || v[1] > d)))) { l = v[0]; d = v[1] || d; }
    }
    return { latest: l, latestDate: d, cover: s.cover, title: s.title, genres: s.genres || [] };
  }
  function view() {
    const ex = excludeSet(lib?.settings);
    const series = {};
    for (const [k, v] of Object.entries(feed.series || {})) series[k] = { ...v, genres: visibleGenres(v.allGenres || v.genres, ex) };
    for (const s of lib?.series || []) {
      const f = series[s.uid], li = localInfo(s);
      if (!f) series[s.uid] = li;
      else if (li.latest != null && (f.latest == null || li.latest > f.latest)) series[s.uid] = { ...f, latest: li.latest, latestDate: li.latestDate || f.latestDate };
    }
    const recs = (feed.recs || []).filter(r => !isExcluded(r.allGenres || r.genres, ex)).map(r => ({ ...r, genres: visibleGenres(r.allGenres || r.genres, ex) }));
    return { ...feed, series, recs };
  }
  let shown = { series: {}, recs: [] };
  // Zuletzt angeklickt: wird beim Tippen auf „Jetzt lesen“ gemerkt (auf diesem Gerät)
  let recent = ls.get('recent', []);
  function noteOpen(uid, ch) {
    recent = [{ uid, t: Date.now(), ch: ch === '' ? null : Number(ch) }, ...recent.filter(r => r.uid !== uid)].slice(0, 150);
    ls.set('recent', recent);
  }
  // Klicks im Katalog/auf der Startseite (Serien, die noch nicht in der Bibliothek sind)
  function noteCat(it, url, site) {
    const e = { k: it.k, t: Date.now(), title: it.t, c: it.c || null, url, site: site || '', mu: it.mu || null, ty: it.ty || null };
    recent = [e, ...recent.filter(r => r.k !== it.k)].slice(0, 150);
    ls.set('recent', recent);
  }
  const recentList = () => recent.filter(r => r.uid).map(r => ({ r, s: lib.series.find(x => x.uid === r.uid) })).filter(x => x.s);
  const info = s => shown.series?.[s.uid] || {};
  const titleOf = s => s.title || info(s).title || titleFromUrl(s.links?.[0]?.url) || 'Unbenannt';
  const unreadOf = s => { const l = info(s).latest; return l != null ? Math.max(0, l - (s.read || 0)) : 0; };
  const model = () => tasteModel(lib.series, shown);
  const scoreOf = (s, m) => s.rating > 0 ? s.rating : predict(m, info(s).genres, info(s).muRating);
  const ago = iso => {
    if (!iso) return 'noch nie';
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    return m < 1 ? 'gerade eben' : m < 60 ? `vor ${m} Min.` : m < 1440 ? `vor ${Math.round(m / 60)} Std.` : `vor ${Math.round(m / 1440)} Tagen`;
  };
  const stamp = () => `geprüft ${ago(feed.updatedAt)}`;
  const dateDe = d => d ? new Date(d + (d.length === 10 ? 'T12:00' : '')).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' }) : '';
  function setSync(t, err) { const b = $('#sync'); b.innerHTML = t.startsWith('geprüft ') ? `<span class="hide-sm">geprüft </span>${esc(t.slice(8))}` : esc(t); b.title = t; b.classList.toggle('err', !!err); }
  let toastT;
  let undoFn = null;
  function toast(t, undo) {
    const el = $('#toast'); undoFn = undo || null;
    el.innerHTML = esc(t) + (undo ? ' <button type="button" data-act="undo">Rückgängig</button>' : '');
    el.classList.toggle('act', !!undo); el.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => { el.classList.remove('on'); undoFn = null; }, undo ? 5000 : 2200);
  }
  const cover = (url, t) => url
    ? `<img class="cover" src="${esc(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=cover>${esc(t.slice(0, 1).toUpperCase()).replace(/'/g, '')}</div>'">`
    : `<div class="cover">${esc(t.slice(0, 1).toUpperCase())}</div>`;

  // ---------- Ansichten ----------
  function render() {
    if (!lib) return;
    configureSites(lib.settings);
    ls.set('ui', ui);
    shown = view();
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === ui.tab ? 'page' : 'false'));
    const n = lib.series.filter(s => FOLLOW.has(s.status) && unreadOf(s) > 0).length;
    $('#newCount').textContent = n || '';
    // Kein Banner mehr: nur ein kleiner Punkt am Zahnrad, solange dieses Gerät nicht verbunden ist
    $('#banner').innerHTML = '';
    $('#setBtn').classList.toggle('dot', !connected());
    $('#setBtn').title = connected() ? 'Einstellungen' : 'Einstellungen · dieses Gerät ist nicht verbunden, Änderungen werden nicht gespeichert';
    const m = model();
    $('#main').innerHTML = ({ home: vHome, updates: vUpdates, recent: vRecent, library: vLibrary, discover: vDiscover, taste: vTaste })[ui.tab](m);
  }

  function cardHtml(s, m, extra = '') {
    const i = info(s), t = titleOf(s), un = unreadOf(s), read = s.read || 0, follow = FOLLOW.has(s.status);
    const pct = i.latest ? Math.min(100, (read / i.latest) * 100) : 0;
    const sites = [...new Set((s.links || []).map(l => siteOf(l.url).name))].join(', ');
    const next = readUrl(s, i, un > 0 ? read + 1 : (i.latest ?? read + 1));
    const sc = scoreOf(s, m);
    const sl = (s.links || []).length || asuraLink(s) ? null : searchLink(s, i);
    const label = `▶ Jetzt lesen · Kap. ${fmtCh(un > 0 ? read + 1 : (i.latest ?? read + 1))}`;
    const prog = follow || read
      ? `<div class="prog"><span>Kap. ${fmtCh(read)} / ${fmtCh(i.latest)}</span><span class="bar"><i style="width:${pct}%"></i></span>${un > 0 && follow ? `<span class="new">+${fmtCh(un)} neu</span>` : ''}</div>`
      : i.latest != null ? `<div class="prog"><span>${fmtCh(i.latest)} Kapitel</span></div>` : '';
    return `<article class="card${un > 0 && follow ? ' unread' : ''}" data-uid="${esc(s.uid)}">
      <div class="cv" data-act="edit">${cover(i.cover || s.cover, t)}</div>
      <div class="body">
        <span class="score${s.rating ? ' mine' : ''}" title="${s.rating ? 'Deine Wertung' : 'Vorhersage nach deinem Geschmack'}">${s.rating ? '★ ' + s.rating : '≈ ' + sc}</span>
        <h3 data-act="edit">${esc(t)}</h3>${extra}
        <div class="meta">${esc([STATUS[s.status], i.type, sites].filter(Boolean).join(' · '))}</div>
        <div class="tags">${(i.genres || []).slice(0, 4).map(g => `<span>${esc(g)}</span>`).join('')}</div>
        ${prog}
        ${i.latest != null ? `<div class="meta">Neuestes: ${fmtCh(i.latest)}${i.latestSrc ? ' bei ' + esc(i.latestSrc) : ''}${i.latestDate ? ', ' + dateDe(i.latestDate) : ''}</div>` : i.checked ? '' : '<div class="meta">Wird beim nächsten Check erkannt</div>'}
        ${i.error && i.latest == null ? `<div class="err-line">${esc(i.error)}</div>` : ''}
      </div>
      <div class="acts">
        ${sl ? `<a class="btn primary grow" href="${esc(sl.url)}" target="_blank" rel="noopener" data-open="">Auf ${esc(sl.name)} suchen</a>`
          : next ? `<a class="btn primary grow" href="${esc(next)}" target="_blank" rel="noopener" data-open="${un > 0 ? read + 1 : (i.latest ?? read + 1)}">${label}</a>` : '<span class="grow"></span>'}
        ${s.status === 'plan' ? `<button type="button" data-act="start" title="Auf „Lese ich“ stellen, dann gibt es Benachrichtigungen">Lese ich</button>` : ''}
        ${un > 0 && follow ? `<button type="button" data-act="inc" title="Ein Kapitel gelesen">+1</button><button type="button" class="ico" data-act="all" title="Alles gelesen" aria-label="Alles gelesen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12.5l4.5 4.5L15 8.5M10.5 16.5l.5.5L22 6"/></svg></button>` : ''}
        <button type="button" class="ico" data-act="edit" title="Bearbeiten${sl ? ' und Link speichern' : ''}" aria-label="Bearbeiten"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>
      </div>
    </article>`;
  }

  function vUpdates(m) {
    if (!lib.series.length) return emptyState();
    const act = lib.series.filter(s => FOLLOW.has(s.status));
    const un = act.filter(s => unreadOf(s) > 0).sort((a, b) => String(info(b).latestDate || '').localeCompare(String(info(a).latestDate || '')) || unreadOf(a) - unreadOf(b));
    const total = un.reduce((a, s) => a + unreadOf(s), 0);
    const upToDate = act.filter(s => unreadOf(s) === 0);
    const rl = recentList().slice(0, 12);
    const shelf = rl.length ? `<section class="genre-row recent-row"><header><h2>Zuletzt angeklickt</h2><button type="button" class="all-link" data-tab-go="recent">Alle</button></header>
      <div class="shelf">${rl.map(({ r, s }) => recentTile(s, r)).join('')}</div></section>` : '';
    return `<section class="hero"><h1>${un.length ? `${fmtCh(total)} neue Kapitel` : 'Alles gelesen'}</h1><p>${un.length ? `in ${un.length} Serien` : 'Nichts verpasst'} · ${stamp()}</p></section>
      ${shelf}
      ${un.length ? `${rl.length ? '<h2 class="section-title">Neue Kapitel</h2>' : ''}<div class="list">${un.map(s => cardHtml(s, m)).join('')}</div>` : ''}
      ${upToDate.length ? `<h2 class="section-title">Auf dem neuesten Stand</h2><div class="compact">${upToDate.map(s => `<button type="button" data-uid="${esc(s.uid)}" data-act="edit"><span>${esc(titleOf(s))}</span><span>Kap. ${fmtCh(info(s).latest ?? s.read)}${info(s).latestDate ? ' · ' + dateDe(info(s).latestDate) : ''}</span></button>`).join('')}</div>` : ''}`;
  }

  function filtered(m) {
    const q = norm(ui.q);
    let list = lib.series.filter(s =>
      (ui.status === 'all' || (ui.status === 'active' ? ACTIVE.has(s.status) : s.status === ui.status)) &&
      (!ui.genre || (info(s).genres || []).includes(ui.genre)) &&
      (!q || norm(titleOf(s)).includes(q)));
    const by = {
      taste: (a, b) => scoreOf(b, m) - scoreOf(a, m),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || scoreOf(b, m) - scoreOf(a, m),
      latest: (a, b) => String(info(b).latestDate || '').localeCompare(String(info(a).latestDate || '')),
      unread: (a, b) => unreadOf(b) - unreadOf(a),
      az: (a, b) => titleOf(a).localeCompare(titleOf(b), 'de'),
    }[ui.sort];
    return list.sort(by);
  }

  let limit = 40;
  const SHELF_MAX = 24;
  function vLibrary(m) {
    if (!lib.series.length) return emptyState();
    const genres = m.genres.map(g => g.genre);
    const controls = `<section class="hero"><h1>${lib.series.length} Serien</h1><p>${lib.series.filter(s => s.status === 'reading').length} am Lesen · ${m.rated} bewertet</p></section>
      <div class="controls">
        <input type="search" id="q" placeholder="Suchen…" value="${esc(ui.q)}" aria-label="Suchen" enterkeyhint="search" autocomplete="off">
        <select id="status" aria-label="Status"><option value="active">Aktiv</option><option value="all">Alle</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <select id="sort" aria-label="Sortierung"><option value="taste">Geschmack</option><option value="rating">Meine Wertung</option><option value="latest">Neueste</option><option value="unread">Ungelesen</option><option value="az">A–Z</option></select>
        <span class="seg" role="group" aria-label="Ansicht"><button type="button" data-view="genres" aria-label="Genre-Reihen" title="Genre-Reihen" aria-pressed="${ui.view === 'genres'}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="4" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg><span>Genres</span></button><button type="button" data-view="list" aria-label="Liste" title="Liste" aria-pressed="${ui.view === 'list'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg><span>Liste</span></button></span>
      </div>
      <div class="chips" id="genreChips"><button type="button" class="chip" data-genre="" aria-pressed="${!ui.genre}">Alle Genres</button>${genres.map(g => `<button type="button" class="chip" data-genre="${esc(g)}" aria-pressed="${ui.genre === g}">${esc(g)}</button>`).join('')}</div>`;
    const sel = html => html.replace(`value="${ui.status}"`, `value="${ui.status}" selected`).replace(`value="${ui.sort}"`, `value="${ui.sort}" selected`);
    return sel(controls) + `<div id="libResults">${libResults(m)}</div>`;
  }
  function libResults(m) {
    const list = filtered(m);
    if (!list.length) return `<p class="empty">Keine Serie passt zu diesem Filter.</p>`;
    if (ui.view === 'list' || ui.genre || ui.q) {
      const more = list.length - limit;
      return `<p class="count">${list.length} ${list.length === 1 ? 'Serie' : 'Serien'}</p><div class="list">${list.slice(0, limit).map(s => cardHtml(s, m)).join('')}</div>
        ${more > 0 ? `<button type="button" class="btn more" data-act="more">${Math.min(more, 40)} weitere anzeigen (noch ${more})</button>` : ''}`;
    }
    // Genre-Reihen, Genres nach deinem Geschmack sortiert
    const rows = m.genres.map(g => ({ g, items: list.filter(s => (info(s).genres || []).includes(g.genre)) })).filter(r => r.items.length);
    const none = list.filter(s => !(info(s).genres || []).length);
    if (none.length) rows.push({ g: { genre: 'Noch ohne Genre', avg: null }, items: none });
    return rows.map(({ g, items }) => `<section class="genre-row"><header><h2>${esc(g.genre)}</h2><span>${items.length} · ${g.avg != null ? 'dein Schnitt ' + g.avg.toFixed(1) : 'noch unbewertet'}</span>${items.length > SHELF_MAX && g.genre !== 'Noch ohne Genre' ? `<button type="button" class="all-link" data-genre="${esc(g.genre)}">Alle</button>` : ''}</header>
      <div class="shelf">${items.slice(0, SHELF_MAX).map(s => tile(s, m)).join('')}${items.length > SHELF_MAX && g.genre !== 'Noch ohne Genre' ? `<button type="button" class="tile more-tile" data-genre="${esc(g.genre)}"><span class="cover">+${items.length - SHELF_MAX}</span><span class="t">Alle ${esc(g.genre)}</span></button>` : ''}</div></section>`).join('');
  }

  function tile(s, m, sub) {
    const i = info(s), t = titleOf(s), un = unreadOf(s);
    return `<button type="button" class="tile" data-uid="${esc(s.uid)}" data-act="edit">
      <div style="position:relative">${cover(i.cover || s.cover, t)}${un > 0 && FOLLOW.has(s.status) ? `<span class="badge">+${fmtCh(un)}</span>` : ''}</div>
      <div class="t">${esc(t)}</div><div class="s">${sub ? esc(sub) : `${s.rating ? '★ ' + s.rating : '≈ ' + scoreOf(s, m)} · Kap. ${fmtCh(s.read || 0)}/${fmtCh(i.latest)}`}</div></button>`;
  }

  // Kachel „Zuletzt angeklickt“: Tippen öffnet direkt das nächste Kapitel
  function recentTile(s, r) {
    const i = info(s), t = titleOf(s), read = s.read || 0, un = unreadOf(s);
    const sl = (s.links || []).length || asuraLink(s) ? null : searchLink(s, i);
    const ch = un > 0 ? read + 1 : (i.latest ?? read + 1);
    const url = sl ? sl.url : readUrl(s, i, ch);
    if (!url) return tile(s, null, '');
    return `<a class="tile" data-uid="${esc(s.uid)}" data-open="${sl ? '' : ch}" href="${esc(url)}" target="_blank" rel="noopener">
      <div style="position:relative">${cover(i.cover || s.cover, t)}${un > 0 && FOLLOW.has(s.status) ? `<span class="badge">+${fmtCh(un)}</span>` : ''}</div>
      <div class="t">${esc(t)}</div><div class="s">${sl ? 'Suchen' : '▶ Kap. ' + fmtCh(ch)} · ${esc(ago(new Date(r.t).toISOString()).replace('vor ', ''))}</div></a>`;
  }

  function vRecent(m) {
    const lk = libKeys();
    const rows = recent.map(r => {
      if (r.uid) { const s = lib.series.find(x => x.uid === r.uid); return s && { r, s }; }
      // Katalog-Eintrag, der inzwischen gemerkt wurde: als Bibliotheks-Serie zeigen
      const it = { t: r.title, mu: r.mu, k: r.k };
      const s = inLib(it, lk) ? libFor(it, lk) : null;
      return { r, s: s || null, it };
    }).filter(Boolean);
    if (!rows.length) return `<section class="hero"><h1>Verlauf</h1></section><p class="empty">Noch nichts geöffnet. Alles, worauf du zum Lesen tippst, auf der Startseite, in Entdecken oder in deiner Bibliothek, erscheint hier, das Neueste oben.</p>`;
    const dayOf = t => { const d = new Date(t), n = new Date(); const diff = Math.round((new Date(n.toDateString()) - new Date(d.toDateString())) / 864e5);
      return diff === 0 ? 'Heute' : diff === 1 ? 'Gestern' : d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }); };
    const time = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const row = ({ r, s, it }) => {
      if (s) {
        const i = info(s), read = s.read || 0, n = unreadOf(s), ch = n > 0 ? read + 1 : (i.latest ?? read + 1);
        const sl = (s.links || []).length || asuraLink(s) ? null : searchLink(s, i);
        const url = sl ? sl.url : readUrl(s, i, ch);
        return `<div class="hrow" data-uid="${esc(s.uid)}">
          <div class="cv" data-act="edit">${cover(i.cover || s.cover, titleOf(s))}</div>
          <div class="hb"><div class="ht" data-act="edit">${esc(titleOf(s))}</div>
            <div class="hs">${time(r.t)}${r.ch != null ? ' · Kap. ' + fmtCh(r.ch) + ' geöffnet' : ''}${n > 0 ? ` · <b>+${fmtCh(n)} neu</b>` : ''}</div></div>
          ${url ? `<a class="btn primary" href="${esc(url)}" target="_blank" rel="noopener" data-open="${sl ? '' : ch}">${sl ? 'Suchen' : '▶ Kap. ' + fmtCh(ch)}</a>` : ''}
        </div>`;
      }
      return `<div class="hrow" data-k="${esc(r.k)}">
        <a class="cv" href="${esc(r.url)}" target="_blank" rel="noopener" data-cat-open>${cover(r.c, r.title)}</a>
        <div class="hb"><div class="ht">${esc(r.title)}</div><div class="hs">${time(r.t)}${r.site ? ' · ' + esc(r.site) : ''}</div></div>
        <button type="button" class="btn ico" data-act="cat-add" title="Merken" aria-label="Merken">+</button>
        <a class="btn primary" href="${esc(r.url)}" target="_blank" rel="noopener" data-cat-open>▶ Lesen</a>
      </div>`;
    };
    let out = '', last = '';
    for (const x of rows) { const d = dayOf(x.r.t); if (d !== last) { out += `<h2 class="hday">${d}</h2>`; last = d; } out += row(x); }
    return `<section class="hero"><h1>Verlauf</h1><p>${rows.length} Serien · auf diesem Gerät</p></section>
      <div class="hlist">${out}</div>
      <p style="text-align:center;margin-top:20px"><button type="button" class="btn" data-act="clear-recent">Verlauf leeren</button></p>`;
  }

  // ---------- Startseite ----------
  let home = null, homeIdx = new Map();
  fetch('data/home.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(h => {
    if (!h) return;
    home = h;
    for (const it of [...h.trending, ...h.top, ...h.fresh]) { it.k = norm(it.t); homeIdx.set(it.k, it); }
    if (ui.tab === 'home') render();
  }).catch(() => {});
  const libFor = (it, lk) => inLib(it, lk) && lib.series.find(s => (it.mu && String(s.muId || info(s).muId || '') === it.mu) || [titleOf(s), s.title, info(s).title, s.asura].some(x => x && tkey(x) === tkey(it.t)));

  function vHome(m) {
    const lk = libKeys();
    const greet = (h => h < 11 ? 'Guten Morgen' : h < 18 ? 'Hallo' : 'Guten Abend')(new Date().getHours());
    const un = lib.series.filter(s => FOLLOW.has(s.status) && unreadOf(s) > 0);
    const total = un.reduce((a, s) => a + unreadOf(s), 0);
    // Weiterlesen: zuletzt geöffnete zuerst, dann Serien mit neuen Kapiteln
    const seen = new Set(), cont = [];
    for (const { s } of recentList()) if (!seen.has(s.uid) && FOLLOW.has(s.status)) { seen.add(s.uid); cont.push(s); }
    for (const s of un.sort((a, b) => String(info(b).latestDate || '').localeCompare(String(info(a).latestDate || '')))) if (!seen.has(s.uid)) { seen.add(s.uid); cont.push(s); }
    const contTile = s => {
      const i = info(s), n = unreadOf(s), read = s.read || 0, ch = n > 0 ? read + 1 : (i.latest ?? read + 1);
      const sl = (s.links || []).length || asuraLink(s) ? null : searchLink(s, i);
      const url = sl ? sl.url : readUrl(s, i, ch);
      return `<a class="tile" data-uid="${esc(s.uid)}" data-open="${sl ? '' : ch}" href="${esc(url || '#')}" target="_blank" rel="noopener">
        <div style="position:relative">${cover(i.cover || s.cover, titleOf(s))}${n > 0 ? `<span class="badge">+${fmtCh(n)}</span>` : ''}</div>
        <div class="t">${esc(titleOf(s))}</div><div class="s">${sl ? 'Suchen' : `▶ Kap. ${fmtCh(ch)}`}</div></a>`;
    };
    const tr = home?.trending || [];
    const spot = tr.slice(0, 5), rest = tr.slice(5, 20);
    const spotCard = (it, i) => {
      const rd = catRead(it), have = libFor(it, lk);
      const bg = it.b || it.c;
      return `<article class="spot" data-k="${esc(it.k)}" style="--col:${esc(it.col || '#e5392f')}">
        ${bg ? `<img class="spot-bg" src="${esc(bg)}" alt="" loading="${i ? 'lazy' : 'eager'}" referrerpolicy="no-referrer">` : ''}
        <div class="spot-in">
          ${it.c ? `<img class="spot-cover" src="${esc(it.c)}" alt="" referrerpolicy="no-referrer">` : ''}
          <div class="spot-txt">
            <span class="spot-rank">#${i + 1} im ${esc((home.month || '').split(' ')[0])}</span>
            <h2>${esc(it.t)}</h2>
            <div class="spot-meta">${esc([it.ty, it.r ? '★ ' + it.r.toFixed(1) : '', ...(it.g || []).slice(0, 3)].filter(Boolean).join(' · '))}</div>
            <p>${esc(it.d || '')}</p>
            <div class="spot-acts">
              ${have ? `<button type="button" class="btn primary" data-uid="${esc(have.uid)}" data-act="edit">✓ In deiner Bibliothek</button>`
                : `<a class="btn primary" href="${esc(rd.url)}" target="_blank" rel="noopener">${esc(rd.label)}${rd.site ? ' · ' + esc(rd.site) : ''}</a><button type="button" class="btn" data-act="cat-add">+ Merken</button>`}
            </div>
          </div>
        </div>
      </article>`;
    };
    const rankTile = (it, n) => `<article class="rtile" data-k="${esc(it.k)}">
      <a class="cv" href="${esc(catRead(it).url)}" target="_blank" rel="noopener"><span class="rnum">${n}</span>${cover(it.c, it.t)}</a>
      <div class="t">${esc(it.t)}</div>
      <div class="s">${libFor(it, lk) ? '✓ Bibliothek' : `<button type="button" class="linkbtn" data-act="cat-add">+ Merken</button>`}</div></article>`;
    const shelfOf = (title, items, go) => items.length ? `<section class="genre-row"><header><h2>${title}</h2>${go ? `<button type="button" class="all-link" data-go-discover="${go}">Alle</button>` : ''}</header>
      <div class="shelf">${items.map(it => `<article class="rtile" data-k="${esc(it.k)}"><a class="cv" href="${esc(catRead(it).url)}" target="_blank" rel="noopener">${cover(it.c, it.t)}${it.r ? `<span class="badge">★ ${it.r}</span>` : ''}</a>
        <div class="t">${esc(it.t)}</div><div class="s">${libFor(it, lk) ? '✓ Bibliothek' : `<button type="button" class="linkbtn" data-act="cat-add">+ Merken</button>`}</div></article>`).join('')}</div></section>` : '';
    const genres = ['Action', 'Fantasy', 'Martial Arts', 'Romance', 'Comedy', 'Drama', 'Adventure', 'Supernatural', 'Historical', 'School Life', 'Psychological', 'Slice of Life'];
    return `<section class="home-head"><div><p class="eyebrow">${greet}</p><h1>${un.length ? `${fmtCh(total)} neue Kapitel warten` : 'Alles gelesen'}</h1></div>
        ${un.length ? `<button type="button" class="btn" data-tab-go="updates">Zu den neuen Kapiteln</button>` : ''}</section>
      ${cont.length ? `<section class="genre-row"><header><h2>Weiterlesen</h2><button type="button" class="all-link" data-tab-go="recent">Verlauf</button></header><div class="shelf">${cont.slice(0, 16).map(contTile).join('')}</div></section>` : ''}
      ${spot.length ? `<section class="genre-row"><header><h2>Meistgefragt im ${esc(home.month || '')}</h2></header><div class="spots">${spot.map(spotCard).join('')}</div></section>` : home ? '' : '<p class="meta">Trends laden…</p>'}
      ${rest.length ? `<section class="genre-row"><header><h2>Top-Trends Platz 6–${5 + rest.length}</h2></header><div class="shelf ranks">${rest.map((it, i) => rankTile(it, i + 6)).join('')}</div></section>` : ''}
      ${shelfOf('Bestbewertet', home?.top || [], 'rating')}
      ${shelfOf('Frische Kapitel', home?.fresh || [], 'new')}
      <section class="genre-row"><header><h2>Stöbern nach Genre</h2></header><div class="gchips">${genres.map(g => `<button type="button" class="gchip" data-go-genre="${esc(g)}">${esc(g)}</button>`).join('')}</div></section>
      ${home ? `<p class="meta home-foot">${home.total ? home.total.toLocaleString('de-DE') + ' Titel im Katalog · ' : ''}Trends von AniList, aktualisiert ${dateDe(home.updatedAt.slice(0, 10))}</p>` : ''}`;
  }

  // ---------- Entdecken: Katalog aus vielen Seiten ----------
  let cat = null, catErr = null, catLimit = 60;
  async function loadCat() {
    if (cat || catErr === 'loading') return;
    catErr = 'loading';
    try {
      const d = await fetch('data/catalog.json').then(r => { if (!r.ok) throw new Error('Katalog fehlt noch'); return r.json(); });
      for (const it of d.items) { it.k = norm(it.t); it.q = it.t.toLowerCase(); }
      cat = d; catErr = null;
    } catch (e) { catErr = e.message; }
    if (ui.tab === 'discover') render();
  }
  const SITE_ORDER = ['asura', 'flame', 'manhuatop', 'voyce'];
  const siteName = k => (cat || home)?.groups?.[k]?.name || { manhuatop: 'Manhuatop', voyce: 'Voyce' }[k] || k;
  const siteHost = k => (cat || home)?.groups?.[k]?.site || { manhuatop: 'manhuatop.org', voyce: 'voyce.me' }[k] || '';
  function catRead(it) {
    const keys = Object.keys(it.s || {}).sort((a, b) => (SITE_ORDER.indexOf(a) + 1 || 99) - (SITE_ORDER.indexOf(b) + 1 || 99));
    const k = keys.find(x => it.s[x].u) ;
    if (k) return { url: it.s[k].u, label: '▶ Lesen', site: siteName(k), direct: true };
    const g = keys[0];
    const q = g ? `${siteHost(g)} ${it.t}` : `${it.t} ${it.ty || 'manhwa'} read online`;
    return { url: 'https://www.google.com/search?q=' + encodeURIComponent(q), label: '🔎 Suchen', site: g ? siteName(g) : '', direct: false };
  }
  // Titel ohne Zusätze wie „(Team Argo)“ oder „(Remake)“ vergleichen
  const tkey = t => norm(String(t || '').replace(/\([^)]*\)/g, ''));
  function libKeys() {
    const mu = new Set(), t = new Set();
    for (const s of lib.series) {
      const id = s.muId || info(s).muId; if (id) mu.add(String(muIdFrom(id) || id));
      for (const x of [titleOf(s), s.title, info(s).title, s.asura]) if (x) t.add(tkey(x));
    }
    return { mu, t };
  }
  const inLib = (it, lk) => (it.mu && lk.mu.has(it.mu)) || lk.t.has(tkey(it.t));

  function vDiscover(m) {
    if (!cat) { loadCat(); return `<section class="hero"><h1>Entdecken</h1><p>${catErr && catErr !== 'loading' ? esc(catErr) : 'Katalog lädt…'}</p></section>`; }
    const lk = libKeys(), q = (ui.dq || '').trim().toLowerCase();
    const sort = ui.dsort || 'pop';
    const sites = Object.entries(cat.sites || {}).sort((a, b) => b[1] - a[1]);
    const genreCount = {};
    for (const it of cat.items) for (const g of it.g || []) genreCount[g] = (genreCount[g] || 0) + 1;
    const genres = Object.entries(genreCount).filter(([, n]) => n >= 30).sort((a, b) => (m.aff[b[0]] ?? 0) - (m.aff[a[0]] ?? 0) || b[1] - a[1]).map(x => x[0]).slice(0, 30);
    const recs = !q && !ui.dsite && !ui.dgenre ? (shown.recs || []).filter(r => !lk.mu.has(String(r.muId))).map(r => ({ ...r, p: predict(m, r.genres, r.muRating) })).sort((a, b) => b.p - a.p).slice(0, 20) : [];
    return `<section class="hero"><h1>Entdecken</h1><p>${cat.total.toLocaleString('de-DE')} Manhwa &amp; Manhua von ${sites.length} Seiten · ohne Manga, BL und Yuri</p></section>
      <div class="controls">
        <input type="search" id="dq" placeholder="Titel suchen…" value="${esc(ui.dq || '')}" autocomplete="off">
        <select id="dsite" aria-label="Seite"><option value="">Alle Seiten</option>${sites.map(([k, n]) => `<option value="${esc(k)}"${ui.dsite === k ? ' selected' : ''}>${esc(siteName(k))} (${n})</option>`).join('')}</select>
        <select id="dsort" aria-label="Sortierung">${[['pop', 'Beliebt'], ['taste', 'Für dich'], ['rating', 'Bewertung'], ['new', 'Neue Kapitel'], ['az', 'A–Z']].map(([k, v]) => `<option value="${k}"${sort === k ? ' selected' : ''}>${v}</option>`).join('')}</select>
        <select id="dtype" aria-label="Typ"><option value="">Alle</option><option value="manhwa"${ui.dtype === 'manhwa' ? ' selected' : ''}>Manhwa</option><option value="manhua"${ui.dtype === 'manhua' ? ' selected' : ''}>Manhua</option></select>
      </div>
      <div class="chips"><button type="button" class="chip" data-dgenre="" aria-pressed="${!ui.dgenre}">Alle Genres</button>${genres.map(g => `<button type="button" class="chip" data-dgenre="${esc(g)}" aria-pressed="${ui.dgenre === g}">${esc(g)}</button>`).join('')}
        <button type="button" class="chip" data-act="dhide" aria-pressed="${!!ui.dhide}">Ohne meine</button></div>
      ${recs.length ? `<h2 class="section-title">Für dich empfohlen</h2><div class="shelf">${recs.map(r => `<button type="button" class="tile" data-mu="${r.muId}" data-act="rec-add" title="Merken">
          <div style="position:relative">${cover(r.cover, r.title || '?')}<span class="badge">≈ ${r.p}</span></div><div class="t">${esc(r.title)}</div><div class="s">+ Merken</div></button>`).join('')}</div>` : ''}
      <div id="catResults">${catResults(m)}</div>`;
  }
  function catResults(m) {
    const lk = libKeys(), q = (ui.dq || '').trim().toLowerCase(), qn = norm(q), sort = ui.dsort || 'pop';
    let items = cat.items;
    if (ui.dsite) items = items.filter(it => it.s?.[ui.dsite]);
    if (ui.dtype) items = items.filter(it => (it.ty || '').toLowerCase() === ui.dtype);
    if (ui.dgenre) items = items.filter(it => (it.g || []).includes(ui.dgenre));
    if (ui.dhide) items = items.filter(it => !inLib(it, lk));
    if (q) items = items.filter(it => it.q.includes(q) || (qn && it.k.includes(qn)));
    const fit = it => predict(m, it.g, it.r);
    if (sort === 'taste') items = items.map(it => [fit(it), it]).sort((a, b) => b[0] - a[0] || b[1].p - a[1].p).map(x => x[1]);
    else if (sort === 'rating') items = [...items].sort((a, b) => (b.r || 0) - (a.r || 0) || b.p - a.p);
    else if (sort === 'new') items = [...items].sort((a, b) => newest(b).localeCompare(newest(a)) || b.p - a.p);
    else if (sort === 'az') items = [...items].sort((a, b) => a.t.localeCompare(b.t));
    return `<p class="meta">${items.length.toLocaleString('de-DE')} Treffer</p>
      <div class="cgrid">${items.slice(0, catLimit).map(it => catTile(it, lk, m, sort)).join('')}</div>
      ${items.length > catLimit ? `<button type="button" class="btn more" data-act="cmore">Mehr anzeigen (noch ${(items.length - catLimit).toLocaleString('de-DE')})</button>` : ''}`;
  }
  const newest = it => Object.values(it.s || {}).map(x => x.d || '').sort().pop() || '';
  function catTile(it, lk, m, sort) {
    const rd = catRead(it), have = inLib(it, lk);
    const sub = [it.ty, it.r ? '★ ' + it.r : '', sort === 'taste' ? '≈ ' + predict(m, it.g, it.r) : ''].filter(Boolean).join(' · ');
    const latest = Math.max(0, ...Object.values(it.s || {}).map(x => x.l || 0));
    return `<article class="ctile" data-k="${esc(it.k)}">
      <a class="cv" href="${esc(rd.url)}" target="_blank" rel="noopener">${cover(it.c, it.t)}${latest ? `<span class="badge">${fmtCh(latest)} Kap.</span>` : ''}</a>
      <div class="t" title="${esc(it.t)}">${esc(it.t)}</div>
      <div class="s">${esc(sub)}</div>
      <div class="s sites">${esc(Object.keys(it.s || {}).map(siteName).slice(0, 3).join(' · '))}</div>
      <div class="ca"><a class="btn primary" href="${esc(rd.url)}" target="_blank" rel="noopener" title="${esc(rd.site ? rd.label + ' auf ' + rd.site : rd.label)}">${esc(rd.label)}</a>
        <button type="button" class="btn ico${have ? ' on' : ''}" data-act="cat-add" aria-label="${have ? 'In deiner Bibliothek' : 'Merken'}" title="${have ? 'In deiner Bibliothek' : 'Merken'}">${have ? '✓' : '+'}</button></div>
    </article>`;
  }
  function addFromCat(it) {
    const links = [];
    let asura = null;
    for (const [k, v] of Object.entries(it.s || {})) {
      if (!v.u) continue;
      if (k === 'asura') { asura = asuraSlugFromUrl(v.u); continue; }
      links.push({ url: v.u });
    }
    const srcs = Object.values(it.s || {});
    const cl = { l: Math.max(0, ...srcs.map(x => Number(x.l) || 0)) || null, d: srcs.map(x => x.d || '').sort().pop() || null };
    const s = { uid: uid(), title: it.t, links, status: 'plan', rating: 0, read: 0, notes: '', added: today(), upd: Date.now(), cover: it.c || undefined, genres: (it.g || []).slice(0, 8), cl };
    if (it.mu) s.muId = it.mu;
    if (asura) s.asura = asura;
    if (!links.length && !asura) { const g = Object.keys(it.s || {})[0]; if (g) s.group = siteName(g); }
    lib.series.push(s);
    commit(`${it.t} gemerkt`);
  }

  function vTaste(m) {
    if (!m.rated) return `<section class="hero"><h1>Dein Geschmack</h1></section><p class="empty">Bewerte deine Serien von 1 bis 10. Daraus lernt die App, welche Genres du magst, und sortiert danach Bibliothek und Empfehlungen.</p>`;
    const top = m.genres.filter(g => g.rated);
    const max = Math.max(0.5, ...top.map(g => Math.abs(g.aff)));
    const fav = top[0];
    const best = lib.series.filter(s => s.rating > 0).sort((a, b) => b.rating - a.rating).slice(0, 8);
    return `<section class="hero"><h1>${fav ? esc(fav.genre) + ' liegt dir am meisten' : 'Dein Geschmack'}</h1><p>Aus ${m.rated} Bewertungen gelernt</p></section>
      <div class="taste-top">
        <div class="stat hot"><b>${m.mean.toFixed(1)}</b><span>dein Durchschnitt</span></div>
        <div class="stat"><b>${m.rated}</b><span>bewertete Serien</span></div>
        <div class="stat"><b>${lib.series.filter(s => s.status === 'done').length}</b><span>fertig gelesen</span></div>
      </div>
      <h2 class="section-title">Genres: über oder unter deinem Schnitt</h2>
      <div class="gbars">${top.map(g => {
        const w = Math.abs(g.aff) / max * 50;
        return `<div class="gbar"><span>${esc(g.genre)}</span><span class="track"><i class="${g.aff < 0 ? 'neg' : ''}" style="${g.aff < 0 ? `right:50%;width:${w}%` : `left:50%;width:${w}%`}"></i></span><span class="v">${g.avg.toFixed(1)} · ${g.rated}×</span></div>`;
      }).join('')}</div>
      <h2 class="section-title">Deine Bestenliste</h2>
      <div class="compact">${best.map(s => `<button type="button" data-uid="${esc(s.uid)}" data-act="edit"><span>${esc(titleOf(s))}</span><span>★ ${s.rating}</span></button>`).join('')}</div>`;
  }

  function emptyState() {
    return `<div class="empty"><h2>Deine Bibliothek ist leer</h2><p>Du entscheidest, was hier rein kommt: Tippe auf der Startseite oder in Entdecken bei einer Serie auf „+ Merken“. Oder füge einen Link von Asura, Flame, Manhuatop oder einer anderen Seite ein.</p>
      <p class="btn-row" style="justify-content:center"><button type="button" class="btn primary" data-tab-go="discover">Entdecken</button><button type="button" class="btn" data-act="add">Link einfügen</button></p></div>`;
  }

  // ---------- Bearbeiten ----------
  let editing = null;
  const statusSel = $('#fStatus');
  statusSel.innerHTML = Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  $('#fRating').innerHTML = `<button type="button" role="radio" data-r="0" aria-label="Keine Wertung">–</button>` + Array.from({ length: 10 }, (_, i) => `<button type="button" role="radio" data-r="${i + 1}">${i + 1}</button>`).join('');
  let rating = 0;
  const setRating = r => { rating = r; document.querySelectorAll('#fRating button').forEach(b => b.setAttribute('aria-checked', String(Number(b.dataset.r) === r))); };

  function openEdit(s) {
    editing = s;
    $('#editTitle').textContent = s ? titleOf(s) : 'Serie hinzufügen';
    $('#fLinks').value = [...(s?.links || []).map(l => l.url), ...(s && asuraLink(s) && !(s.links || []).some(l => siteOf(l.url).id === 'asura') ? [asuraLink(s)] : [])].join('\n');
    $('#fTitle').value = s?.title || '';
    $('#fTitle').placeholder = s ? titleOf(s) : 'wird aus dem Link erkannt';
    statusSel.value = s?.status || 'reading';
    $('#fRead').value = s?.read || 0;
    $('#fNotes').value = s?.notes || '';
    $('#fMu').value = s?.muId || '';
    setRating(s?.rating || 0);
    $('#fDelete').hidden = !s;
    $('#editForm').classList.toggle('adding', !s);
    const lat = s ? info(s).latest : null;
    $('#fLatest').hidden = lat == null;
    if (lat != null) { $('#fLatest').textContent = `Bis ${fmtCh(lat)} (neuestes)`; $('#fLatest').dataset.n = lat; }
    detect();
    $('#edit').showModal();
    if (!s) $('#fLinks').focus(); else $('#edit form').scrollTop = 0;
  }
  function linksFromField() { return $('#fLinks').value.split(/\s+/).map(x => x.trim()).filter(x => /^https?:\/\//.test(x)); }
  function detect() {
    const ls_ = linksFromField();
    const i = editing ? info(editing) : {};
    const auto = editing && !ls_.length ? asuraLink(editing) : null;
    const sl = editing && !ls_.length && !auto ? searchLink(editing, i) : null;
    if (auto) {
      $('#fDetected').innerHTML = `Asura: <a href="${esc(auto)}" target="_blank" rel="noopener">${esc(auto.replace(/^https:\/\//, ''))}</a>. Falsche Seite? Den richtigen Asura-Link oben einfügen.`;
      return;
    }
    if (sl) {
      $('#fDetected').innerHTML = `Noch kein Asura-Link bekannt. <a href="${esc(sl.url)}" target="_blank" rel="noopener">Auf ${esc(sl.name)} suchen</a>, die Serie öffnen und ihre Adresse oben einfügen. Danach geht „Jetzt lesen“ direkt ins Kapitel.`;
      return;
    }
    $('#fDetected').textContent = ls_.length
      ? ls_.map(u => siteOf(u).name).join(', ') + (i.latest != null ? ` · neuestes Kapitel ${fmtCh(i.latest)}` : '') + (!editing && titleFromUrl(ls_[0]) ? ` · erkannt: „${titleFromUrl(ls_[0])}“` : '')
      : 'Tipp: Für Asura und MGRead kommen die Kapitel über MangaUpdates, für Flame und Manhuatop direkt von der Seite.';
  }
  $('#fLinks').addEventListener('input', detect);
  $('#fRating').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setRating(Number(b.dataset.r)); });
  document.querySelectorAll('.stepper button').forEach(b => b.addEventListener('click', () => { const f = $('#fRead'); f.value = Math.max(0, (Number(f.value) || 0) + Number(b.dataset.step)); }));
  $('#fCancel').addEventListener('click', () => $('#edit').close());
  $('#fLatest').addEventListener('click', () => { $('#fRead').value = $('#fLatest').dataset.n; if (statusSel.value === 'plan') statusSel.value = 'reading'; });
  $('#fDelete').addEventListener('click', () => {
    if (!editing) return;
    if ($('#fDelete').dataset.sure !== '1') { $('#fDelete').dataset.sure = '1'; $('#fDelete').textContent = 'Wirklich löschen?'; return; }
    lib.series = lib.series.filter(s => s !== editing);
    (lib.deleted ||= []).push(editing.uid);
    $('#edit').close(); commit('Gelöscht');
  });
  $('#edit').addEventListener('close', () => { $('#fDelete').dataset.sure = ''; $('#fDelete').textContent = 'Löschen'; });
  $('#editForm').addEventListener('submit', e => {
    e.preventDefault();
    const links = linksFromField();
    const title = $('#fTitle').value.trim();
    if (!links.length && !title) { $('#fDetected').textContent = 'Bitte einen Link oder einen Titel eingeben.'; return; }
    const s = editing || { uid: uid(), added: today() };
    const prevLinks = (s.links || []).map(l => l.url).join('\n');
    Object.assign(s, {
      title, links: links.map(url => ({ url })), status: statusSel.value, rating,
      read: Math.max(0, Number($('#fRead').value) || 0), notes: $('#fNotes').value.trim(),
      muId: $('#fMu').value.trim() || null, upd: Date.now(),
    });
    if (!editing) lib.series.push(s);
    // Asura-Link: geprüften Namen merken (Code wird immer aktuell ergänzt)
    const aslug = links.map(asuraSlugFromUrl).find(Boolean);
    if (aslug) { s.asura = aslug; s.links = s.links.filter(l => siteOf(l.url).id !== 'asura'); }
    // Asura-Link mit neuem Code? Gilt dann für alle Serien
    const ac = links.map(asuraFromUrl).find(Boolean);
    if (ac && (ac.code !== lib.settings?.asura?.code || ac.origin !== lib.settings?.asura?.origin)) lib.settings = { ...(lib.settings || {}), asura: ac };
    $('#edit').close();
    commit(editing ? (prevLinks !== links.join('\n') ? 'Gespeichert · Kapitel werden neu geprüft' : 'Gespeichert') : 'Hinzugefügt · Kapitel kommen in ca. 1–2 Min.');
  });

  // ---------- Einstellungen ----------
  function openSettings() {
    $('#sOwner').value = cfg.owner || ''; $('#sRepo').value = cfg.repo || ''; $('#sToken').value = cfg.token || '';
    $('#sGroups').value = (lib.settings?.groups || []).join(', ');
    $('#sExclude').value = (Array.isArray(lib.settings?.exclude) ? lib.settings.exclude : DEFAULT_EXCLUDE).join(', ');
    $('#sMsg').textContent = ''; $('#sMsg2').textContent = ''; $('#sImport').value = '';
    $('#sGh').open = connected();
    $('#sNewToken').href = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
      name: 'manhwa-hub', description: 'Manhwa Hub App', target_name: cfg.owner || '', expires_in: 'none', contents: 'write', actions: 'write',
    });
    $('#settings').showModal();
  }
  function readCfg() { cfg.owner = $('#sOwner').value.trim(); cfg.repo = $('#sRepo').value.trim(); cfg.token = $('#sToken').value.trim(); ls.set('cfg', cfg); }
  $('#sClose').addEventListener('click', () => $('#settings').close());
  $('#sTest').addEventListener('click', async () => {
    readCfg(); $('#sMsg').textContent = 'Teste…';
    try { await gh('contents/data/library.json'); $('#sMsg').textContent = 'Verbunden. Deine Bibliothek wird jetzt in GitHub gespeichert.'; }
    catch (e) {
      $('#sMsg').textContent = 'Fehler: ' + e.message + ({
        401: '. Der Token ist unvollständig kopiert oder abgelaufen.',
        403: '. Beim Token fehlt „Contents: Read and write“.',
        404: `. Der Token sieht ${cfg.owner}/${cfg.repo} nicht: beim Erstellen als ${cfg.owner} eingeloggt sein und bei „Repository access“ manhwa-hub auswählen.`,
      }[e.status] || '');
    }
  });
  $('#sRun').addEventListener('click', async () => {
    readCfg(); $('#sMsg').textContent = 'Starte…';
    try {
      await gh('actions/workflows/update.yml/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main' }) });
      $('#sMsg').textContent = 'Check gestartet. Ergebnisse in etwa 1–2 Minuten.';
      setTimeout(refreshFeed, 90000);
    } catch (e) { $('#sMsg').textContent = 'Fehler: ' + e.message + (e.status === 403 ? ' (Token braucht Actions: Read and write)' : ''); }
  });
  $('#sReplace').addEventListener('click', () => {
    const from = $('#sFrom').value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), to = $('#sTo').value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!from || !to) return;
    let n = 0;
    for (const s of lib.series) for (const l of s.links || []) {
      try { const u = new URL(l.url); if (u.hostname.replace(/^www\./, '') === from.replace(/^www\./, '')) { u.hostname = to; l.url = u.toString(); s.upd = Date.now(); n++; } } catch {}
    }
    $('#sMsg').textContent = `${n} Links umgestellt.`;
    if (n) commit();
  });
  const libText = () => JSON.stringify({ ...lib, own: undefined, history: recent }, null, 2);
  function importLib(text) {
    const x = JSON.parse(text);
    if (!Array.isArray(x.series)) throw new Error('keine Bibliothek');
    if (Array.isArray(x.history)) { recent = x.history; ls.set('recent', recent); }
    delete x.history;
    lib = { ...emptyLib(), ...x, settings: { ...(lib?.settings || {}), ...(x.settings || {}) }, epoch: lib?.epoch, own: lib?.own };
  }
  $('#sFile').addEventListener('change', async e => {
    const f = e.target.files?.[0]; if (!f) return;
    try { importLib(await f.text()); $('#settings').close(); commit(`${lib.series.length} Serien geladen`); }
    catch { $('#sMsg2').textContent = 'Die Datei ist keine gültige Sicherung.'; }
    e.target.value = '';
  });
  $('#sExport').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([libText()], { type: 'application/json' }));
    a.download = `manhwa-hub-${today()}.json`; a.click(); URL.revokeObjectURL(a.href);
  });
  $('#sCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(libText()); $('#sMsg2').textContent = 'Kopiert. Auf dem anderen Gerät unten einfügen und speichern.'; } catch { $('#sMsg2').textContent = 'Kopieren nicht erlaubt.'; }
  });
  $('#setForm').addEventListener('submit', e => {
    e.preventDefault();
    const before = `${cfg.owner}/${cfg.repo}/${cfg.token}`;
    readCfg();
    lib.settings = { ...(lib.settings || {}), groups: $('#sGroups').value.split(',').map(x => x.trim()).filter(Boolean), exclude: $('#sExclude').value.split(',').map(x => x.trim()).filter(Boolean) };
    const imp = $('#sImport').value.trim();
    if (imp) {
      try { importLib(imp); }
      catch { $('#sMsg2').textContent = 'Der eingefügte Text ist keine gültige Sicherung.'; return; }
    }
    $('#settings').close();
    if (before !== `${cfg.owner}/${cfg.repo}/${cfg.token}` && !imp) { dirty = false; ls.set('dirty', false); pull(); }
    else commit('Gespeichert');
  });

  // ---------- Ereignisse ----------
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (ui.tab === b.dataset.tab) return scrollTo({ top: 0, behavior: 'smooth' }); // nochmal tippen = nach oben
    ui.tab = b.dataset.tab; limit = 40; render(); scrollTo(0, 0);
    const mn = $('#main'); mn.classList.remove('enter'); void mn.offsetWidth; mn.classList.add('enter');
  });
  $('#addBtn').addEventListener('click', () => openEdit(null));
  $('#setBtn').addEventListener('click', openSettings);
  $('#sync').addEventListener('click', pull);
  document.addEventListener('click', e => {
    const co = e.target.closest('[data-k] a[target=_blank]');
    if (co && !co.closest('[data-uid]')) {
      const k = co.closest('[data-k]').dataset.k, rv = recent.find(r => r.k === k);
      const it = cat?.items.find(x => x.k === k) || homeIdx.get(k);
      if (it) { const rd = catRead(it); noteCat(it, co.href, rd.site); }
      else if (rv) noteCat({ k, t: rv.title, c: rv.c, mu: rv.mu, ty: rv.ty }, co.href, rv.site);
      if (ui.tab === 'recent') setTimeout(render, 300);
      return;
    }
    const op = e.target.closest('a[data-open]');
    if (op) {
      const u = op.closest('[data-uid]')?.dataset.uid, s = u && lib.series.find(x => x.uid === u);
      if (!s) return;
      noteOpen(u, op.dataset.open);
      const ch = op.dataset.open === '' ? null : Number(op.dataset.open);
      if (ch != null && ch > (s.read || 0)) {
        // Tippen auf „Jetzt lesen“ zählt das Kapitel als gelesen, beim nächsten Mal geht es mit dem folgenden weiter
        const prev = { read: s.read || 0, status: s.status };
        setTimeout(() => {
          s.read = ch; if (s.status === 'plan') s.status = 'reading'; s.upd = Date.now();
          commit();
          toast(`Kap. ${fmtCh(ch)} als gelesen gezählt`, () => { s.read = prev.read; s.status = prev.status; s.upd = Date.now(); commit('Zurückgesetzt'); });
        }, 250);
      } else if (ui.tab === 'recent' || ui.tab === 'updates') setTimeout(render, 300);
      return;
    }
    const gd = e.target.closest('[data-go-discover],[data-go-genre]');
    if (gd) { ui.tab = 'discover'; ui.dq = ''; ui.dsite = ''; catLimit = 60; if (gd.dataset.goDiscover) { ui.dsort = gd.dataset.goDiscover; ui.dgenre = ''; } else { ui.dgenre = gd.dataset.goGenre; ui.dsort = 'pop'; } render(); scrollTo(0, 0); return; }
    const go = e.target.closest('[data-tab-go]');
    if (go) { ui.tab = go.dataset.tabGo; render(); scrollTo(0, 0); const mn = $('#main'); mn.classList.remove('enter'); void mn.offsetWidth; mn.classList.add('enter'); return; }
    const t = e.target.closest('[data-act],[data-view],[data-genre],[data-dgenre]');
    if (!t) return;
    if (t.dataset.view) { ui.view = t.dataset.view; limit = 40; return render(); }
    if (t.dataset.genre !== undefined && !t.dataset.act) { ui.genre = ui.genre === t.dataset.genre && !t.classList.contains('all-link') && !t.classList.contains('more-tile') ? '' : t.dataset.genre; limit = 40; render(); if (!t.classList.contains('chip')) scrollTo(0, 0); return; }
    if (t.dataset.dgenre !== undefined && !t.dataset.act) { ui.dgenre = t.dataset.dgenre; catLimit = 60; return render(); }
    const act = t.dataset.act;
    if (act === 'settings') return openSettings();
    if (act === 'add') return openEdit(null);
    if (act === 'clear-recent') { recent = []; ls.set('recent', recent); return render(); }
    if (act === 'cmore') { catLimit += 60; const r = $('#catResults'); if (r) r.innerHTML = catResults(model()); return; }
    if (act === 'dhide') { ui.dhide = !ui.dhide; catLimit = 60; return render(); }
    if (act === 'undo') { const f = undoFn; undoFn = null; $('#toast').classList.remove('on'); if (f) f(); return; }
    if (act === 'cat-add') {
      const k = t.closest('[data-k]').dataset.k;
      const rv = recent.find(r => r.k === k);
      const it = cat?.items.find(x => x.k === k) || homeIdx.get(k) || (rv && { t: rv.title, c: rv.c, mu: rv.mu, ty: rv.ty, k, s: {} });
      if (!it) return;
      if (inLib(it, libKeys())) return toast('Schon in deiner Bibliothek');
      return addFromCat(it);
    }
    if (act === 'more') { limit += 40; const r = $('#libResults'); if (r) r.innerHTML = libResults(model()); return; }
    const s = lib.series.find(x => x.uid === t.closest('[data-uid]')?.dataset.uid);
    if (act === 'edit' && s) return openEdit(s);
    if (act === 'start' && s) { s.status = 'reading'; s.upd = Date.now(); commit(`${titleOf(s)}: Lese ich`); return openEdit(s); }
    if (act === 'inc' && s) { s.read = (s.read || 0) + 1; s.upd = Date.now(); return commit(`${titleOf(s)}: Kapitel ${fmtCh(s.read)} gelesen`); }
    if (act === 'all' && s) { s.read = info(s).latest; s.upd = Date.now(); return commit(`${titleOf(s)}: alles gelesen`); }
    if (act === 'rec-add') {
      const r = (shown.recs || []).find(x => String(x.muId) === t.closest('[data-mu]').dataset.mu);
      if (!r) return;
      lib.series.push({ uid: uid(), title: r.title, links: [], muId: String(r.muId), status: 'plan', rating: 0, read: 0, notes: '', added: today(), upd: Date.now() });
      return commit(`${r.title} gemerkt. Link zur Leseseite kannst du später ergänzen.`);
    }
  });
  let qT;
  document.addEventListener('input', e => {
    if (e.target.id === 'dq') { ui.dq = e.target.value; catLimit = 60; clearTimeout(qT); qT = setTimeout(() => { ls.set('ui', ui); const r = $('#catResults'); if (r && cat) r.innerHTML = catResults(model()); }, 150); }
    if (e.target.id === 'q') { ui.q = e.target.value; limit = 40; clearTimeout(qT); qT = setTimeout(() => { ls.set('ui', ui); const r = $('#libResults'); if (r) r.innerHTML = libResults(model()); }, 120); }
  });
  document.addEventListener('change', e => {
    if (['dsite', 'dsort', 'dtype'].includes(e.target.id)) { ui[e.target.id] = e.target.value; catLimit = 60; return render(); }
    if (e.target.id === 'sort') { ui.sort = e.target.value; limit = 40; render(); }
    if (e.target.id === 'status') { ui.status = e.target.value; limit = 40; render(); }
  });
  // Immer aktuell: beim Zurückkehren in die App und alle 5 Minuten neu laden
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshFeed(); });
  setInterval(() => { if (!document.hidden) refreshFeed(); }, 5 * 60000);
  setInterval(() => { if (!dirty) setSync(stamp()); }, 60000);

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (lib) render();
  pull();
}
