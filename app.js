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
  const ui = { tab: 'updates', view: 'genres', sort: 'taste', status: 'active', genre: '', q: '', dgenre: '', ...ls.get('ui', {}) };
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
        if (dirty && lib) { libSha = l.sha; await push(); }
        else { lib = JSON.parse(b64d(l.content)); libSha = l.sha; }
      } else {
        const f = await fetch('data/feed.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (f) feed = f;
        if (!lib) lib = await fetch('data/library.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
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
    if (!connected()) { setSync('nur auf diesem Gerät'); return; }
    setSync('speichert…');
    const body = () => JSON.stringify({ message: 'App: Bibliothek aktualisiert', content: b64e(JSON.stringify(lib, null, 2) + '\n'), sha: libSha || undefined });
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
  function view() {
    const ex = excludeSet(lib?.settings);
    const series = {};
    for (const [k, v] of Object.entries(feed.series || {})) series[k] = { ...v, genres: visibleGenres(v.allGenres || v.genres, ex) };
    const recs = (feed.recs || []).filter(r => !isExcluded(r.allGenres || r.genres, ex)).map(r => ({ ...r, genres: visibleGenres(r.allGenres || r.genres, ex) }));
    return { ...feed, series, recs };
  }
  let shown = { series: {}, recs: [] };
  // Zuletzt angeklickt: wird beim Tippen auf „Jetzt lesen“ gemerkt (auf diesem Gerät)
  let recent = ls.get('recent', []);
  function noteOpen(uid, ch) {
    recent = [{ uid, t: Date.now(), ch: ch === '' ? null : Number(ch) }, ...recent.filter(r => r.uid !== uid)].slice(0, 60);
    ls.set('recent', recent);
  }
  const recentList = () => recent.map(r => ({ r, s: lib.series.find(x => x.uid === r.uid) })).filter(x => x.s);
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
  function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 2200); }
  const cover = (url, t) => url
    ? `<img class="cover" src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=cover>${esc(t.slice(0, 1).toUpperCase()).replace(/'/g, '')}</div>'">`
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
    $('#main').innerHTML = ({ updates: vUpdates, recent: vRecent, library: vLibrary, discover: vDiscover, taste: vTaste })[ui.tab](m);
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
      <div class="cv" data-act="edit">${cover(i.cover, t)}</div>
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
      <div style="position:relative">${cover(i.cover, t)}${un > 0 && FOLLOW.has(s.status) ? `<span class="badge">+${fmtCh(un)}</span>` : ''}</div>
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
      <div style="position:relative">${cover(i.cover, t)}${un > 0 && FOLLOW.has(s.status) ? `<span class="badge">+${fmtCh(un)}</span>` : ''}</div>
      <div class="t">${esc(t)}</div><div class="s">${sl ? 'Suchen' : '▶ Kap. ' + fmtCh(ch)} · ${esc(ago(new Date(r.t).toISOString()).replace('vor ', ''))}</div></a>`;
  }

  function vRecent(m) {
    const rl = recentList();
    if (!rl.length) return `<section class="hero"><h1>Zuletzt angeklickt</h1></section><p class="empty">Noch nichts geöffnet. Sobald du bei einer Serie auf „Jetzt lesen“ tippst, erscheint sie hier, die neueste oben.</p>`;
    return `<section class="hero"><h1>Zuletzt angeklickt</h1><p>${rl.length} Serien · auf diesem Gerät</p></section>
      <div class="list">${rl.map(({ r, s }) => cardHtml(s, m, `<div class="opened">Geöffnet ${esc(ago(new Date(r.t).toISOString()))}${r.ch != null ? ' · Kapitel ' + fmtCh(r.ch) : ''}</div>`)).join('')}</div>
      <p style="text-align:center;margin-top:16px"><button type="button" class="btn" data-act="clear-recent">Verlauf leeren</button></p>`;
  }

  function vDiscover(m) {
    const have = new Set(lib.series.map(s => info(s).muId || muIdFrom(s.muId)).filter(Boolean));
    let recs = (shown.recs || []).filter(r => !have.has(r.muId)).map(r => ({ ...r, p: predict(m, r.genres, r.muRating) }));
    const genres = [...new Set(recs.flatMap(r => r.genres || []))].sort((a, b) => (m.aff[b] ?? 0) - (m.aff[a] ?? 0));
    if (ui.dgenre) recs = recs.filter(r => (r.genres || []).includes(ui.dgenre));
    recs.sort((a, b) => b.p - a.p || b.score - a.score);
    const head = `<section class="hero"><h1>Für dich</h1><p>Empfehlungen aus deinen Lieblingsserien, sortiert nach deinem Geschmack</p></section>`;
    if (!feed.recs?.length) return head + `<p class="empty">Bewerte ein paar Serien mit 7 oder mehr. Beim nächsten Check erscheinen hier passende Empfehlungen.</p>`;
    return head + `<div class="chips"><button type="button" class="chip" data-dgenre="" aria-pressed="${!ui.dgenre}">Alle</button>${genres.map(g => `<button type="button" class="chip" data-dgenre="${esc(g)}" aria-pressed="${ui.dgenre === g}">${esc(g)}</button>`).join('')}</div>
      <div class="list">${recs.map(r => `<article class="card" data-mu="${r.muId}">
        ${cover(r.cover, r.title || '?')}
        <div><span class="score" title="Vorhersage nach deinem Geschmack">≈ ${r.p}</span>
          <h3>${esc(r.title)}</h3>
          <div class="meta">${esc([r.type, r.year, r.muRating ? 'MU ' + r.muRating : ''].filter(Boolean).join(' · '))}</div>
          <div class="tags">${(r.genres || []).slice(0, 5).map(g => `<span>${esc(g)}</span>`).join('')}</div>
          <p class="meta" style="margin:4px 0 8px;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${esc(r.desc || '')}</p>
          <div class="acts"><button type="button" class="primary" data-act="rec-add">Merken</button>${r.url ? `<a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener">Infos</a>` : ''}</div>
        </div></article>`).join('')}</div>`;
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
    return `<div class="empty"><h2>Deine Bibliothek ist leer</h2><p>Füge deine erste Serie hinzu: einfach den Link von Asura, Flame, Manhuatop, MGRead oder einer anderen Seite einfügen.</p><p><button type="button" class="btn primary" data-act="add">Serie hinzufügen</button></p></div>`;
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
    $('#sMsg').textContent = ''; $('#sImport').value = '';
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
  const libText = () => JSON.stringify(lib, null, 2);
  $('#sExport').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([libText()], { type: 'application/json' }));
    a.download = `manhwa-hub-${today()}.json`; a.click(); URL.revokeObjectURL(a.href);
  });
  $('#sCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(libText()); $('#sMsg').textContent = 'Kopiert.'; } catch { $('#sMsg').textContent = 'Kopieren nicht erlaubt.'; }
  });
  $('#setForm').addEventListener('submit', e => {
    e.preventDefault();
    const before = `${cfg.owner}/${cfg.repo}/${cfg.token}`;
    readCfg();
    lib.settings = { ...(lib.settings || {}), groups: $('#sGroups').value.split(',').map(x => x.trim()).filter(Boolean), exclude: $('#sExclude').value.split(',').map(x => x.trim()).filter(Boolean) };
    const imp = $('#sImport').value.trim();
    if (imp) {
      try { const x = JSON.parse(imp); if (!Array.isArray(x.series)) throw 0; lib = { ...emptyLib(), ...x }; }
      catch { $('#sMsg').textContent = 'Der eingefügte Text ist keine gültige Bibliothek.'; return; }
    }
    $('#settings').close();
    if (before !== `${cfg.owner}/${cfg.repo}/${cfg.token}` && !imp) { dirty = false; ls.set('dirty', false); pull(); }
    else commit('Gespeichert');
  });

  // ---------- Ereignisse ----------
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { ui.tab = b.dataset.tab; limit = 40; render(); scrollTo(0, 0); } });
  $('#addBtn').addEventListener('click', () => openEdit(null));
  $('#setBtn').addEventListener('click', openSettings);
  $('#sync').addEventListener('click', pull);
  document.addEventListener('click', e => {
    const op = e.target.closest('a[data-open]');
    if (op) { const u = op.closest('[data-uid]')?.dataset.uid; if (u) { noteOpen(u, op.dataset.open); if (ui.tab === 'recent' || ui.tab === 'updates') setTimeout(render, 300); } return; }
    const go = e.target.closest('[data-tab-go]');
    if (go) { ui.tab = go.dataset.tabGo; render(); scrollTo(0, 0); return; }
    const t = e.target.closest('[data-act],[data-view],[data-genre],[data-dgenre]');
    if (!t) return;
    if (t.dataset.view) { ui.view = t.dataset.view; limit = 40; return render(); }
    if (t.dataset.genre !== undefined && !t.dataset.act) { ui.genre = ui.genre === t.dataset.genre && !t.classList.contains('all-link') && !t.classList.contains('more-tile') ? '' : t.dataset.genre; limit = 40; render(); if (!t.classList.contains('chip')) scrollTo(0, 0); return; }
    if (t.dataset.dgenre !== undefined && !t.dataset.act) { ui.dgenre = t.dataset.dgenre; return render(); }
    const act = t.dataset.act;
    if (act === 'settings') return openSettings();
    if (act === 'add') return openEdit(null);
    if (act === 'clear-recent') { recent = []; ls.set('recent', recent); return render(); }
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
    if (e.target.id === 'q') { ui.q = e.target.value; limit = 40; clearTimeout(qT); qT = setTimeout(() => { ls.set('ui', ui); const r = $('#libResults'); if (r) r.innerHTML = libResults(model()); }, 120); }
  });
  document.addEventListener('change', e => {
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
