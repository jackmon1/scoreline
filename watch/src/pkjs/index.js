/* Scoreline for Pebble: the phone side.
 * Runs inside the Pebble phone app only while Scoreline is open on the watch, so nothing
 * is fetched in the background. It pulls scores from ESPN, organizes them, and sends the
 * watch ready-to-draw screens. Settings, favorites and pinned teams are stored here.
 * Written in plain ES5 so it runs in every Pebble phone app.
 */

/* ---------- message protocol (must match main.c) ---------- */
var KIND = { LIST: 0, TEXT: 1, TOAST: 2, GLANCE: 3, ERROR: 4, READY: 5, REFRESH: 6, RELOAD: 7 };
var CONFIG_HTML = require('./config.js');
var F = { SECTION: 1, LIVE: 2, FAV: 4, PIN: 8, FINAL: 16, TEXT: 32, ACTION: 64, CHECKED: 128, GAME: 256, UNCHECKED: 512, BIG: 1024, WRAP: 2048, MUTED: 4096 };
var RS = '\x1e', FS = '\x1f';
var CHUNK = 600;

/* ---------- leagues ---------- */
var LEAGUES = [
  { k: 'nfl', n: 'NFL', p: 'football/nfl', inj: 1 },
  { k: 'cfb', n: 'College Football', s: 'CFB', p: 'football/college-football', rk: 1, q: 'groups=80&limit=300' },
  { k: 'nba', n: 'NBA', p: 'basketball/nba', inj: 1 },
  { k: 'wnba', n: 'WNBA', p: 'basketball/wnba', inj: 1 },
  { k: 'mcbb', n: "Men's College Hoops", s: 'MCBB', p: 'basketball/mens-college-basketball', rk: 1, q: 'groups=50&limit=400' },
  { k: 'wcbb', n: "Women's College Hoops", s: 'WCBB', p: 'basketball/womens-college-basketball', rk: 1, q: 'groups=50&limit=400' },
  { k: 'mlb', n: 'MLB', p: 'baseball/mlb', inj: 1 },
  { k: 'cbase', n: 'College Baseball', s: 'CBASE', p: 'baseball/college-baseball', rk: 1, q: 'limit=300' },
  { k: 'csoft', n: 'College Softball', s: 'CSOFT', p: 'baseball/college-softball', rk: 1, q: 'limit=300' },
  { k: 'nhl', n: 'NHL', p: 'hockey/nhl', inj: 1 },
  { k: 'mchk', n: "Men's College Hockey", s: 'MCHK', p: 'hockey/mens-college-hockey', rk: 1 },
  { k: 'mls', n: 'MLS', p: 'soccer/usa.1' },
  { k: 'nwsl', n: 'NWSL', p: 'soccer/usa.nwsl' },
  { k: 'epl', n: 'Premier League', s: 'EPL', p: 'soccer/eng.1' },
  { k: 'liga', n: 'LaLiga', p: 'soccer/esp.1' },
  { k: 'ucl', n: 'Champions League', s: 'UCL', p: 'soccer/uefa.champions' },
  { k: 'lmx', n: 'Liga MX', p: 'soccer/mex.1' },
  { k: 'wcvb', n: "Women's College Volleyball", s: 'WVB', p: 'volleyball/womens-college-volleyball', rk: 1 },
  { k: 'mlax', n: "Men's College Lacrosse", s: 'MLAX', p: 'lacrosse/mens-college-lacrosse', rk: 1 },
  { k: 'cfl', n: 'CFL', p: 'football/cfl' },
  // special events
  { k: 'wjc', n: 'World Juniors', s: 'WJC', p: 'hockey/wjc', rk: 1, iihf: 1 },
  { k: 'ohm', n: "Olympic Men's Hockey", s: 'OLY HKY', p: 'hockey/olympics-mens-ice-hockey' },
  { k: 'ohw', n: "Olympic Women's Hockey", s: 'OLY WHKY', p: 'hockey/olympics-womens-ice-hockey' },
  { k: 'wc', n: 'FIFA World Cup', s: 'World Cup', p: 'soccer/fifa.world' }
];
var LG = {};
LEAGUES.forEach(function (l) { LG[l.k] = l; });
function short(l) { return l.s || l.n; }
function sportOf(lg) { return LG[lg].p.split('/')[0]; }
var SITE = 'https://site.api.espn.com/apis/site/v2/sports/';
var CORE = 'https://sports.core.api.espn.com/v2/sports/';

/* ---------- settings ---------- */
var DEFAULTS = { sports: ['nfl', 'cfb', 'nba', 'mcbb', 'mlb', 'nhl'], start: 'fav', favs: [], pins: [] };
var S = load();
function load() {
  try {
    var s = JSON.parse(localStorage.getItem('scoreline.watch') || '{}');
    for (var k in DEFAULTS) if (s[k] === undefined) s[k] = JSON.parse(JSON.stringify(DEFAULTS[k]));
    return s;
  } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
}
function save() { try { localStorage.setItem('scoreline.watch', JSON.stringify(S)); } catch (e) {} }
function isFav(lg, id) { return S.favs.some(function (t) { return t.lg === lg && String(t.id) === String(id); }); }
function isPin(lg, id) { return S.pins.some(function (t) { return t.lg === lg && String(t.id) === String(id); }); }
function enabled() { return LEAGUES.filter(function (l) { return S.sports.indexOf(l.k) >= 0; }); }

/* ---------- networking (session cache only) ---------- */
var cache = {};
function getJSON(url, ttl, cb) {
  if (IIHF_RE.test(url)) { iihfHandle(url, cb); return; }
  var hit = cache[url];
  if (hit && hit.d && Date.now() - hit.t < ttl) { cb(null, hit.d); return; }
  if (hit && hit.waiting) { hit.waiting.push(cb); return; }
  cache[url] = { t: hit ? hit.t : 0, d: hit ? hit.d : null, waiting: [cb] };
  var x = new XMLHttpRequest();
  var done = false;
  function finish(err, d) {
    if (done) return; done = true;
    var c = cache[url], w = c.waiting; c.waiting = null;
    if (!err) { c.d = d; c.t = Date.now(); }
    w.forEach(function (f) { if (err && c.d) f(null, c.d); else f(err, d); });
  }
  x.open('GET', url, true);
  x.timeout = 20000;
  x.onload = function () {
    if (x.status < 200 || x.status >= 300) { finish('ESPN answered ' + x.status); return; }
    try { finish(null, JSON.parse(x.responseText)); } catch (e) { finish('Bad data from ESPN'); }
  };
  x.onerror = function () { finish('No connection'); };
  x.ontimeout = function () { finish('Timed out'); };
  x.send();
}
function getText(url, cb) {
  var x = new XMLHttpRequest();
  x.open('GET', url, true); x.timeout = 20000;
  x.onload = function () { if (x.status >= 200 && x.status < 300) cb(null, x.responseText); else cb('HTTP ' + x.status); };
  x.onerror = function () { cb('No connection'); };
  x.ontimeout = function () { cb('Timed out'); };
  x.send();
}
function site(lg, path, ttl, cb) { getJSON(SITE + LG[lg].p + '/' + path, ttl, cb); }
// Waits for several requests; calls back with their results in order (errors become null).
function all(jobs, cb) {
  var out = [], left = jobs.length;
  if (!left) { cb(out); return; }
  jobs.forEach(function (job, i) { job(function (err, d) { out[i] = err ? null : d; if (--left === 0) cb(out); }); });
}

/* ---------- special events: IIHF World Juniors ----------
 * ESPN doesn't carry the World Juniors, so these requests go to the IIHF's own game feed
 * (the data behind iihf.com) and come back in ESPN's shape. */
var IIHF_API = 'https://game-center-api.iihf.com/game-center/tournaments/';
var IIHF_TOURN = { 2027: 781, 2028: 786 };   // by the year the tournament ends
var IIHF_NAMES = { AUT: 'Austria', CAN: 'Canada', CZE: 'Czechia', DEN: 'Denmark', FIN: 'Finland', GER: 'Germany', KAZ: 'Kazakhstan', LAT: 'Latvia', NOR: 'Norway', SLO: 'Slovenia', SUI: 'Switzerland', SVK: 'Slovakia', SWE: 'Sweden', USA: 'United States' };
var IIHF_RE = /\/hockey\/(leagues\/)?wjc(\/|\?|$)/;
function iihfTid() { var d = new Date(); return IIHF_TOURN[d.getFullYear() + (d.getMonth() >= 6 ? 1 : 0)] || 0; }
function iihfOk(c) { return /^[A-Z]{3}$/.test(c || '') && c !== 'WSF' && c !== 'LSF'; }
function iihfName(c) { return IIHF_NAMES[c] || c; }
function iihfTeam(c) { return { id: c, abbreviation: c, displayName: iihfName(c), shortDisplayName: iihfName(c), name: iihfName(c), location: iihfName(c) }; }
function iihfRaw(path, ttl, cb) {
  var url = IIHF_API + path, hit = cache[url];
  if (hit && hit.d && Date.now() - hit.t < ttl) { cb(null, hit.d); return; }
  getText(url, function (err, txt) {
    if (err) { if (hit && hit.d) cb(null, hit.d); else cb(err); return; }
    try { var d = JSON.parse(txt); cache[url] = { t: Date.now(), d: d }; cb(null, d); } catch (e) { cb('Bad data from the IIHF'); }
  });
}
function iihfGames(cb) {
  var t = iihfTid(); if (!t) { cb(null, t, []); return; }
  iihfRaw(t + '/schedule', 20e3, function (err, d) {
    if (err) { cb(err); return; }
    var list = (d instanceof Array ? d : d && d.games) || [];
    cb(null, t, list.filter(function (g) { return g && typeof g === 'object'; }));
  });
}
function iihfTable(list) {
  var T = {};
  function row(c) { return T[c] || (T[c] = { c: c, w: 0, otw: 0, otl: 0, l: 0, gf: 0, ga: 0, pts: 0, group: '' }); }
  list.forEach(function (g) {
    var h = g.homeTeamCode, a = g.guestTeamCode;
    if (g.group && /prelim/i.test(g.stage || 'prelim')) { if (iihfOk(h)) row(h).group = g.group; if (iihfOk(a)) row(a).group = g.group; }
    if (g.status !== 'completed' || !iihfOk(h) || !iihfOk(a)) return;
    var hs = +g.homeScore || 0, as = +g.guestScore || 0; if (hs === as) return;
    var W = hs > as ? h : a, L = hs > as ? a : h;
    row(h).gf += hs; row(h).ga += as; row(a).gf += as; row(a).ga += hs;
    if (g.overtime || g.shootout) { row(W).otw++; row(W).pts += 2; row(L).otl++; row(L).pts++; } else { row(W).w++; row(W).pts += 3; row(L).l++; }
  });
  return T;
}
function iihfRec(r) { return r ? (r.w + r.otw) + '-' + r.l + '-' + r.otl : '0-0-0'; }
function iihfStatus(g) {
  var st = g.status, text = g.statusText || '', state = st === 'completed' ? 'post' : st === 'inPlay' ? 'in' : 'pre', detail;
  if (/postpon|cancel/i.test(st + ' ' + text)) { state = 'post'; detail = text || st; }
  else if (state === 'post') detail = g.shootout ? 'Final/SO' : g.overtime ? 'Final/OT' : 'Final';
  else if (state === 'in') detail = text.replace(/^Period (\d)$/, 'P$1').replace(/^Period (\d) Ended$/, 'End P$1') || 'Live';
  else detail = 'Scheduled';
  var period = state === 'post' ? (g.shootout ? 5 : g.overtime ? 4 : 3) : +((/[123]/.exec(text) || [])[0] || 0);
  return { period: period, type: { state: state, completed: state === 'post', detail: detail, shortDetail: detail, description: detail } };
}
function iihfEvent(t, g, T) {
  var h = g.homeTeamCode, a = g.guestTeamCode;
  if (!g.number || !g.dateTime || !iihfOk(h) || !iihfOk(a)) return null;
  var id = String(t * 1000 + (+g.number)), s = iihfStatus(g), hs = +g.homeScore || 0, as = +g.guestScore || 0;
  function comp(c, side, sc, other) {
    return { id: c, homeAway: side, score: s.type.state === 'pre' ? '' : String(sc), winner: s.type.completed ? sc > other : undefined, team: iihfTeam(c), records: [{ type: 'total', summary: iihfRec(T[c]) }] };
  }
  var date = new Date(g.dateTime).toISOString();
  return { id: id, date: date, name: iihfName(a) + ' at ' + iihfName(h), shortName: a + ' @ ' + h, status: s,
    competitions: [{ id: id, date: date, status: s, neutralSite: true, venue: { fullName: g.venue || '' }, notes: [{ headline: [g.stage, g.group ? 'Group ' + g.group : ''].filter(Boolean).join(' - ') }],
      competitors: [comp(h, 'home', hs, as), comp(a, 'away', as, hs)], broadcasts: [] }] };
}
function iihfPlayers(d) {
  var best = [];
  (function walk(o, dep) {
    if (!o || typeof o !== 'object' || dep > 5) return;
    if (o instanceof Array) { if (o.some(function (x) { return x && (x.familyName || x.lastName); })) { if (o.length > best.length) best = o; return; } o.forEach(function (x) { walk(x, dep + 1); }); return; }
    for (var k in o) walk(o[k], dep + 1);
  })(d, 0);
  return best;
}
function iihfPName(p) {
  return [p.givenName || p.firstName || '', p.familyName || p.lastName || ''].filter(Boolean).map(function (s) {
    s = String(s); return s.charAt(0) + s.slice(1).toLowerCase().replace(/([ -])(\w)/g, function (m, x, y) { return x + y.toUpperCase(); });
  }).join(' ');
}
function iihfPos(p) { var x = String(p.position || '').toUpperCase(); return x === 'GK' ? 'G' : x; }
// Answers one ESPN-style request for the World Juniors.
function iihfHandle(url, cb) {
  var path = url.split('?')[0], qs = url.split('?')[1] || '', m;
  function q(k) { var r = new RegExp('(?:^|&)' + k + '=([^&]*)').exec(qs); return r ? decodeURIComponent(r[1]) : null; }
  if (/\/news$/.test(path)) { cb(null, { articles: [] }); return; }
  if (/\/injuries$/.test(path)) { cb(null, { injuries: [] }); return; }
  if ((m = /\/teams\/(\w+)\/roster$/.exec(path))) {
    var t0 = iihfTid(); if (!t0) { cb(null, { athletes: [] }); return; }
    iihfRaw(t0 + '/teams/' + m[1] + '/roster', 30 * 60e3, function (err, d) {
      if (err) { cb(err); return; }
      var ps = iihfPlayers(d);
      function grp(lab, pos) {
        return { position: lab, items: ps.filter(function (p) { return iihfPos(p) === pos; }).map(function (p) {
          return { id: '', displayName: iihfPName(p), jersey: String(p.number || ''), position: { abbreviation: iihfPos(p) } }; }) };
      }
      cb(null, { athletes: [grp('Forwards', 'F'), grp('Defense', 'D'), grp('Goalies', 'G')].filter(function (g) { return g.items.length; }) });
    });
    return;
  }
  iihfGames(function (err, t, list) {
    if (err) { cb(err); return; }
    var T = iihfTable(list);
    function evs(f) { return list.filter(f).map(function (g) { return iihfEvent(t, g, T); }).filter(Boolean).sort(function (x, y) { return new Date(x.date) - new Date(y.date); }); }
    if (/\/scoreboard$/.test(path)) {
      var day = q('dates') || ymd(new Date());
      cb(null, { events: evs(function (g) { var d = new Date(g.dateTime); return !isNaN(d) && ymd(d) === day; }) }); return;
    }
    if ((m = /\/teams\/(\w+)\/schedule$/.exec(path))) {
      var c = m[1]; cb(null, { team: iihfTeam(c), events: evs(function (g) { return g.homeTeamCode === c || g.guestTeamCode === c; }) }); return;
    }
    if ((m = /\/teams\/(\w+)$/.exec(path))) {
      var tm = iihfTeam(m[1]); tm.record = { items: [{ type: 'total', summary: iihfRec(T[m[1]]) }] };
      if (T[m[1]] && T[m[1]].group) tm.standingSummary = 'Group ' + T[m[1]].group;
      cb(null, { team: tm }); return;
    }
    if (/\/teams$/.test(path)) {
      var seen = {}, teams = [];
      list.forEach(function (g) { [g.homeTeamCode, g.guestTeamCode].forEach(function (x) { if (iihfOk(x) && !seen[x]) { seen[x] = 1; teams.push({ team: iihfTeam(x) }); } }); });
      cb(null, { sports: [{ leagues: [{ teams: teams }] }] }); return;
    }
    if (/\/rankings$/.test(path)) {
      var by = {};
      for (var k in T) if (T[k].group) (by[T[k].group] = by[T[k].group] || []).push(T[k]);
      cb(null, { rankings: Object.keys(by).sort().map(function (gname) {
        return { name: 'Group ' + gname, shortName: 'Group ' + gname, ranks: by[gname].sort(function (x, y) { return y.pts - x.pts || (y.gf - y.ga) - (x.gf - x.ga) || y.gf - x.gf; }).map(function (r, i) {
          return { current: i + 1, previous: i + 1, team: iihfTeam(r.c), points: r.pts, recordSummary: iihfRec(r) }; }) }; }) });
      return;
    }
    if (/\/summary$/.test(path)) {
      var id = +q('event'), n = id % 1000, g = list.filter(function (x) { return +x.number === n; })[0];
      var ev = g && iihfEvent(t, g, T);
      if (!ev) { cb('Game not found'); return; }
      var out = { header: { id: ev.id, competitions: [ev.competitions[0]] }, gameInfo: { venue: { fullName: g.venue || '' } }, plays: [] };
      if (g.status === 'scheduled') { cb(null, out); return; }
      all([function (d) { iihfRaw(t + '/games/' + n + '/events', 15e3, d); },
           function (d) { iihfRaw(t + '/teams/' + g.homeTeamCode + '/roster', 30 * 60e3, d); },
           function (d) { iihfRaw(t + '/teams/' + g.guestTeamCode + '/roster', 30 * 60e3, d); }], function (r) {
        var names = {};
        [r[1], r[2]].forEach(function (x) { iihfPlayers(x).forEach(function (p) { names[String(p.id || p.playerId)] = iihfPName(p); }); });
        var raw = (r[0] instanceof Array ? r[0] : r[0] && r[0].events) || [];
        var ph = 0, pa = 0;
        raw.forEach(function (e, i) {
          if (!e || (e.type !== 'goal' && e.type !== 'penalty')) return;
          var per = { '1': 1, '2': 2, '3': 3, OT: 4, GWS: 5 }[e.period] || 0;
          var hs = e.homeScore != null ? +e.homeScore : ph, as = e.guestScore != null ? +e.guestScore : pa;
          var tc = e.teamCode || (hs > ph ? g.homeTeamCode : as > pa ? g.guestTeamCode : '');
          var who = names[String(e.playerId)] || '';
          var assists = (e.assistIds || []).map(function (x) { return names[String(x)]; }).filter(Boolean);
          var ends = per >= 1 && per <= 3 ? per * 1200 : 0, tm = String(e.time || '').split(':'), at = (+tm[0] || 0) * 60 + (+tm[1] || 0);
          var clock = ends && e.time ? Math.floor(Math.max(0, ends - at) / 60) + ':' + ('0' + Math.max(0, ends - at) % 60).slice(-2) : '';
          var text = e.type === 'goal' ? (iihfName(tc) + ' goal' + (who ? ': ' + who : '') + (assists.length ? ' (' + assists.join(', ') + ')' : ''))
            : (iihfName(tc) + ' penalty' + (who ? ': ' + who : ''));
          out.plays.push({ id: String(e.id || i), text: text, type: { text: e.type === 'goal' ? 'Goal' : 'Penalty' }, scoringPlay: e.type === 'goal', team: { id: tc },
            period: { number: per }, clock: { displayValue: clock }, homeScore: hs, awayScore: as });
          ph = hs; pa = as;
        });
        cb(null, out);
      });
      return;
    }
    cb('Not available for the World Juniors');
  });
}

/* ---------- text helpers ---------- */
function clean(s) {
  s = String(s == null ? '' : s);
  s = s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...');
  s = s.replace(/[\x00-\x1f]/g, ' ').replace(/[{}]/g, '');
  return s.replace(/[^\x20-\xff]/g, '');
}
function pad(n) { return (n < 10 ? '0' : '') + n; }
var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function clock(d) { var h = d.getHours(), m = d.getMinutes(); return ((h % 12) || 12) + ':' + pad(m) + (h < 12 ? ' AM' : ' PM'); }
function ymd(d) { return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()); }
function dayDiff(d) { var a = new Date(); a.setHours(0, 0, 0, 0); var b = new Date(d); b.setHours(0, 0, 0, 0); return Math.round((b - a) / 864e5); }
function when(iso) {
  var d = new Date(iso); if (isNaN(d)) return 'TBD';
  var dd = dayDiff(d);
  if (dd === 0) return clock(d);
  if (dd === 1) return 'Tmrw ' + clock(d);
  if (dd > 1 && dd < 7) return DAYS[d.getDay()] + ' ' + clock(d);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + clock(d);
}
function dayLabel(key) {
  var d = new Date(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8));
  var dd = dayDiff(d);
  if (dd === 0) return 'Today'; if (dd === -1) return 'Yesterday'; if (dd === 1) return 'Tomorrow';
  return DAYS[d.getDay()] + ' ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
}
function shiftDay(key, n) { var d = new Date(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8)); d.setDate(d.getDate() + n); return ymd(d); }
function num(x) { if (x == null || x === '') return null; if (typeof x === 'number') return x; var s = String(x).trim().toLowerCase(); if (s === 'even' || s === 'ev') return 100; if (s === 'pk' || s === 'pick') return 0; var n = parseFloat(s.replace(/^[ou]/, '')); return isNaN(n) ? null : n; }
function sign(n) { return n == null ? '-' : (n > 0 ? '+' + n : String(n)); }
function line(n) { return n == null ? '-' : (n === 0 ? 'PK' : (n > 0 ? '+' + n : String(n))); }
function scoreOf(c) { var s = c && c.score; if (s && typeof s === 'object') return String(s.displayValue != null ? s.displayValue : (s.value != null ? s.value : '')); return s == null ? '' : String(s); }
function logoTeam(t) { return t || {}; }

/* ---------- list building ---------- */
function List(title) { this.title = title; this.items = []; this.refresh = 0; }
List.prototype.section = function (t) { this.items.push([F.SECTION, '', t, '', '', '', '']); return this; };
List.prototype.add = function (flags, key, t1, t2, t3, t4, t5) { this.items.push([flags, key || '', t1 || '', t2 || '', t3 || '', t4 || '', t5 || '']); return this; };
List.prototype.encode = function () {
  return this.items.map(function (it) { return [it[0]].concat(it.slice(1).map(clean)).join(FS); }).join(RS);
};

/* ---------- sending to the watch ---------- */
var queue = [], sending = false, newestReq = 0;
function enqueue(dict) { queue.push({ d: dict, tries: 0 }); pump(); }
function pump() {
  if (sending || !queue.length) return;
  var m = queue[0];
  // skip leftovers of requests the watch has moved on from
  if (m.d.REQ && m.d.REQ < newestReq && m.d.KIND !== KIND.TOAST && m.d.KIND !== KIND.GLANCE && m.d.IDX > 0) { queue.shift(); pump(); return; }
  sending = true;
  Pebble.sendAppMessage(m.d, function () { queue.shift(); sending = false; pump(); },
    function () { sending = false; if (++m.tries > 3) queue.shift(); setTimeout(pump, 200); });
}
function sendChunks(kind, req, title, data, refresh) {
  var n = Math.max(1, Math.ceil(data.length / CHUNK));
  for (var i = 0; i < n; i++) {
    var d = { KIND: kind, REQ: req, IDX: i, COUNT: n, DATA: data.slice(i * CHUNK, (i + 1) * CHUNK) };
    if (i === 0) { d.TITLE = clean(title).slice(0, 40); d.REFRESH = refresh || 0; }
    enqueue(d);
  }
}
function sendList(req, list) { sendChunks(KIND.LIST, req, list.title, list.encode(), list.refresh); }
function sendText(req, title, text) { sendChunks(KIND.TEXT, req, title, clean(text.replace(/\n/g, '\u0001')).replace(/\u0001/g, '\n')); }
function sendText2(req, title, text) { // keeps line breaks
  var t = String(text).split('\n').map(clean).join('\n');
  sendChunks(KIND.TEXT, req, title, t);
}
function toast(req, msg) { enqueue({ KIND: KIND.TOAST, REQ: req, DATA: clean(msg) }); }
function fail(req, msg) { enqueue({ KIND: KIND.ERROR, REQ: req, DATA: clean(msg || "Couldn't load this") }); }
function refreshWatch(req) { enqueue({ KIND: KIND.REFRESH, REQ: req }); }

/* ---------- games ---------- */
function comps(ev) { return (ev.competitions && ev.competitions.length) ? ev.competitions : []; }
function gameOf(lg, ev) {
  var c = comps(ev)[0]; if (!c) return null;
  var cs = c.competitors || []; if (cs.length !== 2 || !cs[0].team) return null;
  var away = cs.filter(function (x) { return x.homeAway === 'away'; })[0] || cs[1];
  var home = cs.filter(function (x) { return x.homeAway === 'home'; })[0] || cs[0];
  var type = (c.status || ev.status || {}).type || {};
  return { lg: lg, id: String(ev.id), date: ev.date || c.date, state: type.state || 'pre', detail: type.shortDetail || type.detail || '', c: c, away: away, home: home, ev: ev };
}
function teamId(c) { return String((c.team && c.team.id) || c.id || ''); }
function abbr(c) { var t = c.team || {}; return t.abbreviation || t.shortDisplayName || t.displayName || '?'; }
function rankOf(c) { var r = c.curatedRank ? c.curatedRank.current : (c.rank || null); return r && r <= 25 ? r : null; }
function statusText(g) {
  if (g.state === 'pre') { if (/TBD|TBA/i.test(g.detail)) return 'TBD'; if (/postpon|cancel|delay/i.test(g.detail)) return g.detail; return when(g.date); }
  if (g.state === 'in') return g.detail || 'Live';
  return g.detail || 'Final';
}
function gameFlags(g) {
  var f = F.GAME;
  if (g.state === 'in') f |= F.LIVE;
  if (g.state === 'post') f |= F.FINAL;
  if (isFav(g.lg, teamId(g.away)) || isFav(g.lg, teamId(g.home))) f |= F.FAV;
  else if (isPin(g.lg, teamId(g.away)) || isPin(g.lg, teamId(g.home))) f |= F.PIN;
  return f;
}
function addGame(list, g, prefix) {
  var label = function (c) { var r = rankOf(c); return (r ? r + ' ' : '') + abbr(c); };
  list.add(gameFlags(g), 'game:' + g.lg + ':' + g.id, label(g.away), label(g.home), (prefix || '') + statusText(g),
    g.state === 'pre' ? '' : scoreOf(g.away), g.state === 'pre' ? '' : scoreOf(g.home));
}
var STATE_ORDER = { 'in': 0, 'pre': 1, 'post': 2 };
function byState(a, b) {
  var d = STATE_ORDER[a.state] - STATE_ORDER[b.state]; if (d) return d;
  var ta = new Date(a.date).getTime(), tb = new Date(b.date).getTime();
  return a.state === 'post' ? tb - ta : ta - tb;
}
function boardURL(lg, day) {
  var l = LG[lg];
  return SITE + l.p + '/scoreboard?dates=' + day + (l.q ? '&' + l.q : '');
}
function board(lg, day, cb) { getJSON(boardURL(lg, day), day === ymd(new Date()) ? 25e3 : 5 * 60e3, cb); }
function schedule(lg, id, cb) {
  site(lg, 'teams/' + id + '/schedule', 5 * 60e3, function (err, d) {
    if (err) { cb(err); return; }
    cb(null, (d.events || []).map(function (ev) {
      var g = gameOf(lg, ev); if (!g) return null;
      // schedule competitors may hold the id outside .team
      return g;
    }).filter(Boolean), d.team || {});
  });
}

/* ---------- screens ---------- */
var screens = {};

screens.start = function (req) {
  var s = S.start;
  if (s === 'menu') return screens.menu(req);
  if (s === 'live') return screens.live(req, [], true);
  if (s === 'rank') return screens.rankmenu(req, [], true);
  if (s.indexOf('sport:') === 0 && LG[s.slice(6)]) return screens.sport(req, [s.slice(6)], true);
  return screens.fav(req, [], true);
};

screens.menu = function (req) {
  var l = new List('Scoreline');
  l.add(0, 'fav', 'Favorites', S.favs.length ? S.favs.length + ' team' + (S.favs.length > 1 ? 's' : '') : 'Add teams from any team page');
  l.add(0, 'live', 'Live now', 'Games on right now');
  l.section('Sports');
  enabled().forEach(function (lg) { l.add(0, 'sport:' + lg.k, lg.n, ''); });
  if (!enabled().length) l.add(F.MUTED | F.WRAP, '', 'No sports chosen', 'Pick some in Scoreline\'s settings in the Pebble app on your phone.');
  l.section('More');
  l.add(0, 'rankmenu', 'Rankings', 'Polls with weekly moves');
  l.add(F.MUTED | F.WRAP, '', 'Settings', 'In the Pebble app on your phone: Scoreline > gear icon. Choose sports, your start screen, favorites and pinned teams.');
  sendList(req, l);
};
function withMenu(l, top) { if (top) l.add(F.MUTED, 'menu', 'Menu', 'All sports and rankings'); }

screens.fav = function (req, a, top) {
  var l = new List('Favorites');
  withMenu(l, top);
  if (!S.favs.length) {
    l.add(F.MUTED | F.WRAP, '', 'No favorite teams yet', 'Add them in Scoreline\'s settings in the Pebble app on your phone, or open a game, tap a team and turn on Favorite.');
    sendList(req, l); return;
  }
  all(S.favs.map(function (t) { return function (cb) { schedule(t.lg, t.id, cb); }; }), function (res) {
    var seen = {}, games = [];
    res.forEach(function (list, i) {
      if (!list) return;
      var now = Date.now();
      var past = list.filter(function (g) { return g.state === 'post'; });
      var live = list.filter(function (g) { return g.state === 'in'; });
      var next = list.filter(function (g) { return g.state === 'pre' && new Date(g.date).getTime() > now - 6 * 3600e3; });
      [past[past.length - 1], live[0], next[0]].forEach(function (g) {
        if (g && !seen[g.lg + g.id]) { seen[g.lg + g.id] = 1; games.push(g); }
      });
    });
    games.sort(byState);
    var cur = '';
    games.forEach(function (g) {
      var sec = g.state === 'in' ? 'Live now' : g.state === 'pre' ? 'Upcoming' : 'Recent';
      if (sec !== cur) { l.section(sec); cur = sec; }
      addGame(l, g, LG[g.lg] && S.sports.length > 1 ? '' : '');
    });
    if (!games.length) l.add(F.MUTED, '', "Couldn't load your teams' games", 'Check your phone connection');
    l.refresh = games.some(function (g) { return g.state === 'in'; }) ? 30 : 0;
    sendList(req, l);
    updateGlance(res);
  });
};

screens.live = function (req, a, top) {
  var l = new List('Live now');
  withMenu(l, top);
  var lgs = enabled(), day = ymd(new Date());
  all(lgs.map(function (lg) { return function (cb) { board(lg.k, day, cb); }; }), function (res) {
    var games = [];
    res.forEach(function (d, i) { if (d) (d.events || []).forEach(function (ev) { var g = gameOf(lgs[i].k, ev); if (g && g.state === 'in') games.push(g); }); });
    groupGames(l, games, true);
    if (!games.length) l.add(F.MUTED, '', 'Nothing live right now', 'Check a sport for today\'s schedule');
    l.refresh = 30;
    sendList(req, l);
  });
};
function groupGames(l, games, showLeague) {
  var favs = [], pins = [], rest = [];
  games.forEach(function (g) {
    var f = gameFlags(g);
    (f & F.FAV ? favs : f & F.PIN ? pins : rest).push(g);
  });
  [['Favorites', favs], ['Pinned', pins], ['Other games', rest]].forEach(function (grp) {
    if (!grp[1].length) return;
    grp[1].sort(byState);
    l.section(grp[0] + (grp[0] === 'Other games' && !favs.length && !pins.length ? '' : ''));
    grp[1].forEach(function (g) { addGame(l, g, showLeague ? short(LG[g.lg]) + ' ' : ''); });
  });
}

screens.sport = function (req, a, top) {
  var lg = a[0], day = a[1] || ymd(new Date());
  if (!LG[lg]) return fail(req, 'Unknown sport');
  board(lg, day, function (err, d) {
    if (err) return fail(req, err);
    var l = new List(short(LG[lg]) + ' - ' + dayLabel(day));
    withMenu(l, top);
    l.add(F.MUTED, 'sport:' + lg + ':' + shiftDay(day, -1), '< ' + dayLabel(shiftDay(day, -1)), '');
    if (day !== ymd(new Date())) l.add(F.MUTED, 'sport:' + lg, 'Back to today', '');
    var games = (d.events || []).map(function (ev) { return gameOf(lg, ev); }).filter(Boolean);
    groupGames(l, games, false);
    if (!games.length) l.add(F.MUTED, '', 'No games ' + (dayLabel(day) === 'Today' ? 'today' : 'on this day'), '');
    l.section('');
    l.add(F.MUTED, 'sport:' + lg + ':' + shiftDay(day, 1), dayLabel(shiftDay(day, 1)) + ' >', '');
    l.add(F.MUTED, 'teams:' + lg, 'All ' + short(LG[lg]) + ' teams', 'Browse to favorite or pin');
    l.refresh = games.some(function (g) { return g.state === 'in'; }) ? 30 : 0;
    sendList(req, l);
  });
};

/* ---------- game ---------- */
function summary(lg, id, cb) { site(lg, 'summary?event=' + id, 20e3, cb); }
function gameFromSummary(lg, id, d) {
  var c = (d.header && d.header.competitions && d.header.competitions[0]) || {};
  var cs = c.competitors || [];
  var away = cs.filter(function (x) { return x.homeAway === 'away'; })[0] || cs[1] || {};
  var home = cs.filter(function (x) { return x.homeAway === 'home'; })[0] || cs[0] || {};
  var type = (c.status || {}).type || {};
  return { lg: lg, id: id, date: c.date, state: type.state || 'pre', detail: type.shortDetail || type.detail || '', c: c, away: away, home: home };
}
screens.game = function (req, a) {
  var lg = a[0], id = a[1];
  summary(lg, id, function (err, d) {
    if (err) return fail(req, err);
    var g = gameFromSummary(lg, id, d);
    var l = new List(abbr(g.away) + ' @ ' + abbr(g.home));
    var tv = ((g.c.broadcasts || [])[0] || {}).media; tv = tv ? tv.shortName : '';
    l.section(statusText(g) + (tv && g.state !== 'post' ? ' - ' + tv : ''));
    [g.away, g.home].forEach(function (c) {
      var t = c.team || {}, r = rankOf(c);
      var rec = ((c.record || c.records || [])[0] || {}).summary || '';
      var f = F.BIG | (isFav(lg, teamId(c)) ? F.FAV : isPin(lg, teamId(c)) ? F.PIN : 0) | (g.state === 'post' && c.winner === false ? F.FINAL : 0);
      l.add(f, 'team:' + lg + ':' + teamId(c), (r ? '#' + r + ' ' : '') + (t.shortDisplayName || t.displayName || abbr(c)), rec + (rec ? ' - ' : '') + 'tap for team', '', g.state === 'pre' ? '' : scoreOf(c));
    });
    l.section('This game');
    if (!LG[lg].iihf) l.add(F.TEXT, 'bet:' + lg + ':' + id, 'Betting', g.state === 'post' ? 'Lines and how they paid out' : 'Spread, moneyline, total');
    l.add(F.TEXT, 'info:' + lg + ':' + id, 'Game info', 'Venue, TV, weather, leaders');
    if (g.state !== 'pre') l.add(0, 'plays:' + lg + ':' + id, 'Key plays', 'Scoring and big plays');
    if (g.state !== 'post') l.add(F.ACTION, 'tl:' + lg + ':' + id, 'Add to timeline', 'Pin it with a 30-minute reminder');
    l.section('Teams');
    [g.away, g.home].forEach(function (c) { l.add(0, 'roster:' + lg + ':' + teamId(c), 'Roster: ' + abbr(c), 'Active players'); });
    if (!LG[lg].iihf) [g.away, g.home].forEach(function (c) { l.add(0, 'inj:' + lg + ':' + teamId(c), 'Injuries: ' + abbr(c), 'Who is out or questionable'); });
    l.refresh = g.state === 'in' ? 30 : 0;
    sendList(req, l);
  });
};

function normOdds(o, away, home) {
  if (!o || typeof o !== 'object') return null;
  var ps = o.pointSpread || {}, ml = o.moneyline || {}, tot = o.total || {}, H = o.homeTeamOdds || {}, A = o.awayTeamOdds || {};
  var abA = abbr(away).toUpperCase(), abH = abbr(home).toUpperCase();
  var spread = null, m = /^\s*([A-Za-z0-9&.'\- ]+?)\s+([+-]?\d+(?:\.\d+)?)\s*$/.exec(o.details || '');
  if (m) { var ab = m[1].trim().toUpperCase(), v = parseFloat(m[2]); if (ab === abH) spread = v; else if (ab === abA) spread = -v; }
  if (spread == null && /^\s*(even|pk|pick)/i.test(o.details || '')) spread = 0;
  if (spread == null) spread = num(ps.home && ps.home.close && ps.home.close.line);
  if (spread == null && o.spread != null) { spread = num(o.spread); if (spread != null) { if (H.favorite === true && spread > 0) spread = -spread; if (A.favorite === true && spread < 0) spread = -spread; } }
  function pick() { for (var i = 0; i < arguments.length; i++) if (arguments[i] != null && arguments[i] !== '') return arguments[i]; return null; }
  function g2(o2, a, b) { return o2 && o2[a] ? o2[a][b] : null; }
  var r = {
    provider: (o.provider && (o.provider.displayName || o.provider.name)) || '',
    spread: spread, spreadOpen: num(g2(ps.home, 'open', 'line')),
    hSp: pick(H.spreadOdds, g2(ps.home, 'close', 'odds')), aSp: pick(A.spreadOdds, g2(ps.away, 'close', 'odds')),
    hML: num(pick(H.moneyLine, g2(ml.home, 'close', 'odds'))), aML: num(pick(A.moneyLine, g2(ml.away, 'close', 'odds'))),
    total: num(pick(o.overUnder, g2(tot.over, 'close', 'line'))), totalOpen: num(g2(tot.over, 'open', 'line')),
    oOdds: pick(o.overOdds, g2(tot.over, 'close', 'odds')), uOdds: pick(o.underOdds, g2(tot.under, 'close', 'odds'))
  };
  if (r.spread == null && r.total == null && r.hML == null && r.aML == null) return null;
  return r;
}
function implied(ml) { return ml == null ? null : (ml < 0 ? -ml / (-ml + 100) : 100 / (ml + 100)); }
function pct(p) { return Math.round(p * 100) + '%'; }

screens.bet = function (req, a) {
  var lg = a[0], id = a[1];
  summary(lg, id, function (err, d) {
    if (err) return fail(req, err);
    var g = gameFromSummary(lg, id, d), A = abbr(g.away), H = abbr(g.home);
    var src = (d.pickcenter || []).concat(d.odds || [], g.c.odds || []);
    var o = null; for (var i = 0; i < src.length && !o; i++) o = normOdds(src[i], g.away, g.home);
    var t = [];
    if (!o) t.push('No betting lines posted for this game yet.', '', 'Lines usually show up a few days before kickoff.');
    else {
      if (o.provider) t.push('Lines from ' + o.provider, '');
      if (o.spread != null) {
        var fav = o.spread < 0 ? H : o.spread > 0 ? A : null;
        t.push('SPREAD', fav ? fav + ' ' + line(-Math.abs(o.spread)) : "Pick'em");
        t.push(A + ' ' + line(-o.spread) + (o.aSp != null ? ' (' + sign(num(o.aSp)) + ')' : '') + '  ' + H + ' ' + line(o.spread) + (o.hSp != null ? ' (' + sign(num(o.hSp)) + ')' : ''));
        if (o.spreadOpen != null) t.push('Opened ' + (o.spread < 0 ? H + ' ' + line(o.spreadOpen) : A + ' ' + line(-o.spreadOpen)));
        t.push('');
      }
      if (o.aML != null || o.hML != null) {
        t.push('MONEYLINE', A + ' ' + sign(o.aML) + '  ' + H + ' ' + sign(o.hML));
        var pa = implied(o.aML), ph = implied(o.hML);
        if (pa != null && ph != null) t.push('Implied: ' + A + ' ' + pct(pa / (pa + ph)) + ', ' + H + ' ' + pct(ph / (pa + ph)));
        t.push('');
      }
      if (o.total != null) {
        t.push('TOTAL', 'O/U ' + o.total + (o.oOdds != null ? '  Over ' + sign(num(o.oOdds)) : '') + (o.uOdds != null ? '  Under ' + sign(num(o.uOdds)) : ''));
        if (o.totalOpen != null) t.push('Opened ' + o.totalOpen);
        t.push('');
      }
      var as = parseFloat(scoreOf(g.away)), hs = parseFloat(scoreOf(g.home));
      if (g.state !== 'pre' && !isNaN(as) && !isNaN(hs)) {
        t.push(g.state === 'post' ? 'RESULT' : 'RIGHT NOW');
        if (o.spread != null) { var adj = hs + o.spread - as; t.push(adj === 0 ? 'Push on the spread' : (adj > 0 ? H : A) + (g.state === 'post' ? ' covered' : ' covering') + ' by ' + Math.abs(adj)); }
        if (o.total != null) { var sum = as + hs; t.push(sum === o.total ? 'Total pushed' : (sum > o.total ? 'Over' : 'Under') + ': ' + sum + ' pts vs ' + o.total); }
        t.push('');
      }
    }
    var wp = d.winprobability, hp = null, srcWp = '';
    if (g.state === 'in' && wp && wp.length) { hp = num(wp[wp.length - 1].homeWinPercentage); srcWp = 'ESPN live'; }
    if (hp == null && d.predictor && d.predictor.homeTeam) { var gp = num(d.predictor.homeTeam.gameProjection); if (gp != null) { hp = gp / 100; srcWp = 'ESPN predictor'; } }
    if (hp != null && g.state !== 'post') t.push('WIN CHANCE (' + srcWp + ')', A + ' ' + pct(1 - hp) + '  ' + H + ' ' + pct(hp), '');
    (d.againstTheSpread || []).forEach(function (x, i) {
      if (i === 0) t.push('AGAINST THE SPREAD');
      var recs = (x.records || []).filter(function (r) { return r.summary; }).map(function (r) { return (r.displayName || r.description || 'ATS') + ' ' + r.summary; });
      if (recs.length) t.push(((x.team && x.team.abbreviation) || '') + ': ' + recs.join(', '));
    });
    t.push('', 'For entertainment. Gambling problem? Call 1-800-GAMBLER.');
    sendText2(req, 'Betting', t.join('\n'));
  });
};

screens.info = function (req, a) {
  var lg = a[0], id = a[1];
  summary(lg, id, function (err, d) {
    if (err) return fail(req, err);
    var g = gameFromSummary(lg, id, d), gi = d.gameInfo || {}, v = gi.venue || {}, t = [];
    var dt = new Date(g.date);
    t.push((g.away.team || {}).displayName + ' at ' + (g.home.team || {}).displayName);
    t.push(isNaN(dt) ? '' : DAYS[dt.getDay()] + ', ' + MONTHS[dt.getMonth()] + ' ' + dt.getDate() + ' at ' + clock(dt));
    t.push('Status: ' + statusText(g), '');
    var tv = (g.c.broadcasts || []).map(function (b) { return b.media && b.media.shortName; }).filter(Boolean);
    if (tv.length) t.push('TV: ' + tv.join(', '));
    if (v.fullName) t.push('Venue: ' + v.fullName + (v.address && v.address.city ? ', ' + v.address.city + (v.address.state ? ', ' + v.address.state : '') : ''));
    if (gi.weather) t.push('Weather: ' + [gi.weather.temperature != null ? gi.weather.temperature + 'F' : '', gi.weather.displayValue || ''].filter(Boolean).join(', '));
    if (gi.attendance) t.push('Attendance: ' + Number(gi.attendance).toLocaleString());
    if (d.seasonseries && d.seasonseries[0] && d.seasonseries[0].summary) t.push('Series: ' + d.seasonseries[0].summary);
    [g.away, g.home].forEach(function (c) { var rec = ((c.record || c.records || [])[0] || {}).summary; if (rec) t.push(abbr(c) + ' record: ' + rec); });
    var n = Math.max((g.away.linescores || []).length, (g.home.linescores || []).length);
    if (n && g.state !== 'pre') {
      t.push('', 'SCORING BY PERIOD');
      [g.away, g.home].forEach(function (c) { t.push(abbr(c) + ': ' + (c.linescores || []).map(function (x) { return x.displayValue != null ? x.displayValue : x.value; }).join(' ') + ' = ' + scoreOf(c)); });
    }
    var L = d.leaders || [];
    if (L.length) {
      t.push('', g.state === 'pre' ? 'SEASON LEADERS' : 'GAME LEADERS');
      L.forEach(function (tl) {
        var ab = (tl.team && tl.team.abbreviation) || '';
        (tl.leaders || []).slice(0, 3).forEach(function (cat) {
          var x = (cat.leaders || [])[0]; if (!x) return;
          t.push(ab + ' ' + (cat.shortDisplayName || cat.displayName || cat.name) + ': ' + ((x.athlete && (x.athlete.shortName || x.athlete.displayName)) || '') + ' - ' + (x.displayValue || ''));
        });
      });
    }
    sendText2(req, 'Game info', t.join('\n'));
  });
};

screens.plays = function (req, a) {
  var lg = a[0], id = a[1];
  summary(lg, id, function (err, d) {
    if (err) return fail(req, err);
    var g = gameFromSummary(lg, id, d), sp = sportOf(lg), l = new List('Key plays');
    var src = (d.scoringPlays && d.scoringPlays.length) ? d.scoringPlays
      : (d.keyEvents && d.keyEvents.length) ? d.keyEvents
      : (d.plays || []).filter(function (p) { return p.scoringPlay; });
    var awayId = teamId(g.away);
    src = src.slice(-40).reverse();
    src.forEach(function (p) {
      var per = p.period ? (p.period.displayValue || (p.period.number ? (sp === 'football' || sp === 'basketball' ? 'Q' : 'P') + p.period.number : '')) : '';
      var clk = p.clock ? p.clock.displayValue : '';
      var tag = (p.type && p.type.text) || '';
      var team = p.team && p.team.id ? (String(p.team.id) === awayId ? abbr(g.away) : abbr(g.home)) : '';
      var sc = p.awayScore != null && p.homeScore != null ? abbr(g.away) + ' ' + p.awayScore + '-' + p.homeScore + ' ' + abbr(g.home) : '';
      l.add(F.WRAP | (sc ? 0 : F.MUTED), '', [team, tag].filter(Boolean).join(' ') + (per || clk ? ' - ' + [per, clk].filter(Boolean).join(' ') : ''), p.text || '', '', sc);
    });
    if (!src.length) l.add(F.MUTED, '', 'No scoring yet', '');
    l.refresh = g.state === 'in' ? 30 : 0;
    sendList(req, l);
  });
};

screens.tl = function (req, a) {
  var lg = a[0], id = a[1];
  summary(lg, id, function (err, d) {
    if (err) return toast(req, "Couldn't reach ESPN");
    var g = gameFromSummary(lg, id, d), sp = sportOf(lg);
    var icon = { football: 'AMERICAN_FOOTBALL', basketball: 'BASKETBALL', hockey: 'HOCKEY_GAME', soccer: 'SOCCER_GAME', baseball: 'BASEBALL' }[sp] || 'TIMELINE_SPORTS';
    var tv = ((g.c.broadcasts || [])[0] || {}).media;
    var v = (d.gameInfo || {}).venue || {};
    var pin = {
      id: 'scoreline-' + lg + '-' + id,
      time: new Date(g.date).toISOString(),
      duration: sp === 'football' ? 210 : sp === 'baseball' ? 180 : 150,
      layout: {
        type: 'genericPin',
        title: clean(abbr(g.away) + ' at ' + abbr(g.home)),
        subtitle: clean(LG[lg].n + (tv ? ' - ' + tv.shortName : '')),
        body: clean([(g.away.team || {}).displayName + ' at ' + (g.home.team || {}).displayName, v.fullName || ''].filter(Boolean).join('\n')),
        tinyIcon: 'system://images/' + icon
      },
      reminders: [{ time: new Date(new Date(g.date).getTime() - 30 * 60e3).toISOString(), layout: { type: 'genericReminder', title: clean(abbr(g.away) + ' at ' + abbr(g.home) + ' starts soon'), tinyIcon: 'system://images/' + icon } }]
    };
    try {
      if (typeof Pebble.insertTimelinePin === 'function') { Pebble.insertTimelinePin(pin); toast(req, 'Added to your timeline'); }
      else {
        var x = new XMLHttpRequest();
        x.open('PUT', 'https://timeline-api.rebble.io/v1/user/pins/' + pin.id, true);
        x.setRequestHeader('Content-Type', 'application/json');
        x.onload = function () { toast(req, x.status < 300 ? 'Added to your timeline' : "Timeline didn't accept it"); };
        x.onerror = function () { toast(req, "Couldn't add it to the timeline"); };
        x.send(JSON.stringify(pin));
      }
    } catch (e) { toast(req, "Couldn't add it to the timeline"); }
  });
};

/* ---------- teams ---------- */
screens.team = function (req, a) {
  var lg = a[0], id = a[1];
  all([function (cb) { site(lg, 'teams/' + id, 10 * 60e3, cb); }, function (cb) { schedule(lg, id, cb); }], function (r) {
    var team = (r[0] && r[0].team) || {}, games = r[1] || [];
    if (!r[0] && !r[1]) return fail(req, "Couldn't load this team");
    var name = team.displayName || team.shortDisplayName || 'Team';
    var l = new List(team.shortDisplayName || name);
    l.section(name);
    var items = (team.record && team.record.items) || [];
    var total = (items.filter(function (x) { return x.type === 'total'; })[0] || items[0] || {}).summary;
    var home = (items.filter(function (x) { return x.type === 'home'; })[0] || {}).summary;
    var road = (items.filter(function (x) { return x.type === 'road' || x.type === 'away'; })[0] || {}).summary;
    if (total || team.standingSummary) l.add(F.MUTED, '', 'Record ' + (total || '-'), [team.standingSummary, home ? 'Home ' + home : '', road ? 'Away ' + road : ''].filter(Boolean).join(' - '));
    if (team.rank && team.rank <= 25) l.add(F.MUTED, '', 'Ranked #' + team.rank, '');
    var now = Date.now();
    var live = games.filter(function (g) { return g.state === 'in'; })[0];
    var next = games.filter(function (g) { return g.state === 'pre' && new Date(g.date).getTime() > now - 6 * 3600e3; })[0];
    var last = games.filter(function (g) { return g.state === 'post'; }).pop();
    if (live || next || last) {
      l.section('Games');
      if (live) addGame(l, live, 'LIVE ');
      if (next) addGame(l, next, 'Next ');
      if (last) addGame(l, last, 'Last ');
    }
    l.section('Your teams');
    l.add(F.ACTION | (isFav(lg, id) ? F.CHECKED : F.UNCHECKED), 'favt:' + lg + ':' + id, 'Favorite', 'On your Favorites screen, listed first');
    l.add(F.ACTION | (isPin(lg, id) ? F.CHECKED : F.UNCHECKED), 'pint:' + lg + ':' + id, 'Pinned', 'Listed right after favorites');
    l.section('More');
    l.add(0, 'roster:' + lg + ':' + id, 'Roster', 'Active players');
    if (!LG[lg].iihf) l.add(0, 'inj:' + lg + ':' + id, 'Injuries', 'Out, doubtful, questionable');
    l.add(0, 'sched:' + lg + ':' + id, 'Schedule', games.length ? games.length + ' games this season' : 'Full season');
    l.add(0, 'news:' + lg + ':' + id, 'News', 'Latest stories');
    l.refresh = live ? 30 : 0;
    sendList(req, l);
  });
};
function toggleTeam(req, a, listName) {
  var lg = a[0], id = a[1], arr = S[listName];
  var i = -1; arr.forEach(function (t, j) { if (t.lg === lg && String(t.id) === String(id)) i = j; });
  site(lg, 'teams/' + id, 10 * 60e3, function (err, d) {
    var t = (d && d.team) || {};
    var name = t.shortDisplayName || t.displayName || 'Team';
    if (i >= 0) { arr.splice(i, 1); toast(req, name + (listName === 'favs' ? ' removed from favorites' : ' unpinned')); }
    else {
      arr.push({ lg: lg, id: String(id), name: t.displayName || name, short: name, abbr: t.abbreviation || '' });
      // a team is either a favorite or pinned
      var other = listName === 'favs' ? S.pins : S.favs;
      for (var k = other.length - 1; k >= 0; k--) if (other[k].lg === lg && String(other[k].id) === String(id)) other.splice(k, 1);
      if (S.sports.indexOf(lg) < 0) S.sports.push(lg);
      toast(req, name + (listName === 'favs' ? ' is a favorite' : ' is pinned'));
    }
    save();
    refreshWatch(req);
  });
}
screens.favt = function (req, a) { toggleTeam(req, a, 'favs'); };
screens.pint = function (req, a) { toggleTeam(req, a, 'pins'); };

function rosterOf(lg, id, cb) {
  site(lg, 'teams/' + id + '/roster', 30 * 60e3, function (err, d) {
    if (err) return cb(err);
    var a = d.athletes || [], groups = [];
    if (a.length && a[0].items) groups = a.map(function (g) { return { label: g.position || '', items: g.items || [] }; });
    else groups = [{ label: '', items: a }];
    cb(null, groups);
  });
}
function nice(s) { return String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, function (c) { return c.toUpperCase(); }); }
function injShort(s) { s = String(s || ''); if (/out|reserve|^ir/i.test(s)) return 'OUT'; if (/doubt/i.test(s)) return 'D'; if (/question/i.test(s)) return 'Q'; if (/probable/i.test(s)) return 'P'; if (/day-to-day/i.test(s)) return 'DTD'; return s.slice(0, 4).toUpperCase(); }

screens.roster = function (req, a) {
  var lg = a[0], id = a[1];
  rosterOf(lg, id, function (err, groups) {
    if (err) return fail(req, err);
    var l = new List('Roster'), n = 0;
    groups.forEach(function (g) {
      if (!g.items.length) return;
      if (g.label) l.section(nice(g.label));
      g.items.slice().sort(function (x, y) { return (parseInt(x.jersey, 10) || 999) - (parseInt(y.jersey, 10) || 999); }).forEach(function (p) {
        n++;
        var inj = p.injuries && p.injuries[0] ? injShort(p.injuries[0].status) : '';
        l.add(p.id ? F.TEXT : 0, p.id ? 'player:' + lg + ':' + id + ':' + p.id : '', (p.jersey ? '#' + p.jersey + ' ' : '') + (p.displayName || p.fullName || ''),
          [p.position && p.position.abbreviation, p.displayHeight, p.displayWeight].filter(Boolean).join(' - '), inj);
      });
    });
    if (!n) l.add(F.MUTED, '', 'No roster published yet', '');
    sendList(req, l);
  });
};
screens.player = function (req, a) {
  var lg = a[0], teamIdArg = a[1], pid = a[2];
  rosterOf(lg, teamIdArg, function (err, groups) {
    if (err) return fail(req, err);
    var p = null; groups.forEach(function (g) { g.items.forEach(function (x) { if (String(x.id) === String(pid)) p = x; }); });
    if (!p) return fail(req, 'Player not found');
    var t = [p.displayName || p.fullName];
    t.push([p.jersey ? '#' + p.jersey : '', p.position && (p.position.displayName || p.position.abbreviation)].filter(Boolean).join(' - '), '');
    if (p.displayHeight || p.displayWeight) t.push('Size: ' + [p.displayHeight, p.displayWeight].filter(Boolean).join(', '));
    if (p.age) t.push('Age: ' + p.age);
    var exp = p.experience ? (p.experience.displayValue || (p.experience.years != null ? (p.experience.years ? p.experience.years + ' yrs' : 'Rookie') : '')) : '';
    if (exp) t.push('Experience: ' + exp);
    if (p.college && p.college.name) t.push('College: ' + p.college.name);
    if (p.birthPlace) t.push('From: ' + [p.birthPlace.city, p.birthPlace.state || p.birthPlace.country].filter(Boolean).join(', '));
    if (p.status && p.status.name) t.push('Status: ' + p.status.name);
    if (p.injuries && p.injuries[0]) {
      var i = p.injuries[0];
      t.push('', 'INJURY', (i.status || '') + (i.details && i.details.type ? ': ' + i.details.type : ''), i.shortComment || '');
    }
    sendText2(req, p.shortName || p.displayName || 'Player', t.join('\n'));
  });
};

screens.inj = function (req, a) {
  var lg = a[0], id = a[1];
  function show(list) {
    var l = new List('Injuries');
    if (!list.length) l.add(F.MUTED | F.WRAP, '', 'No reported injuries', LG[lg].rk ? "College teams often don't publish injury reports, so this can be incomplete." : 'Nothing on the current report.');
    list.forEach(function (i) { l.add(F.WRAP, '', i.name + (i.pos ? ' (' + i.pos + ')' : ''), [i.detail, i.note].filter(Boolean).join('. '), injShort(i.status)); });
    sendList(req, l);
  }
  function fromRoster() {
    rosterOf(lg, id, function (err, groups) {
      var list = [];
      (groups || []).forEach(function (g) { g.items.forEach(function (p) { var i = p.injuries && p.injuries[0]; if (i) list.push({ name: p.displayName, pos: p.position && p.position.abbreviation, status: i.status, detail: i.details && [i.details.type, i.details.location].filter(Boolean).join(' '), note: i.shortComment }); }); });
      show(list);
    });
  }
  if (!LG[lg].inj) return fromRoster();
  site(lg, 'injuries', 10 * 60e3, function (err, d) {
    if (err) return fromRoster();
    var t = (d.injuries || []).filter(function (x) { return String(x.id) === String(id); })[0];
    if (!t) return fromRoster();
    show((t.injuries || []).map(function (i) {
      var at = i.athlete || {};
      return { name: at.displayName || '', pos: at.position && at.position.abbreviation, status: i.status || (i.type && i.type.description), detail: i.details && [i.details.type, i.details.location].filter(Boolean).join(' '), note: i.shortComment || '' };
    }));
  });
};

screens.sched = function (req, a) {
  var lg = a[0], id = a[1];
  schedule(lg, id, function (err, games) {
    if (err) return fail(req, err);
    var l = new List('Schedule');
    var now = Date.now(), past = games.filter(function (g) { return g.state === 'post'; }), rest = games.filter(function (g) { return g.state !== 'post'; });
    if (rest.length) { l.section('Coming up'); rest.forEach(function (g) { addGame(l, g); }); }
    if (past.length) { l.section('Results'); past.slice().reverse().forEach(function (g) { addGame(l, g); }); }
    if (!games.length) l.add(F.MUTED, '', 'No games scheduled', '');
    sendList(req, l);
  });
};

var newsCache = {};
screens.news = function (req, a) {
  var lg = a[0], id = a[1];
  site(lg, 'news?team=' + id + '&limit=50', 10 * 60e3, function (err, d) {
    if (err) return fail(req, err);
    var arts = (d.articles || []).filter(function (x) {
      return x.headline && (x.categories || []).some(function (c) { return String(c.teamId != null ? c.teamId : (c.team && c.team.id) || '') === String(id); });
    }).slice(0, 20);
    newsCache[lg + ':' + id] = arts;
    var l = new List('News');
    arts.forEach(function (x, i) { l.add(F.TEXT | F.WRAP, 'story:' + lg + ':' + id + ':' + i, x.headline, ago(x.published)); });
    if (!arts.length) l.add(F.MUTED, '', 'No recent stories', '');
    sendList(req, l);
  });
};
function ago(ts) { var m = Math.round((Date.now() - new Date(ts)) / 60000); if (isNaN(m)) return ''; if (m < 60) return m + 'm ago'; var h = Math.round(m / 60); if (h < 24) return h + 'h ago'; return Math.round(h / 24) + 'd ago'; }
screens.story = function (req, a) {
  var arts = newsCache[a[0] + ':' + a[1]] || [], x = arts[+a[2]];
  if (!x) return fail(req, 'Story not found');
  sendText2(req, 'News', [x.headline, ago(x.published), '', x.description || '', '', 'Full story on ESPN.com'].join('\n'));
};

screens.teams = function (req, a) {
  var lg = a[0], letter = a[1];
  site(lg, 'teams?limit=1000', 24 * 3600e3, function (err, d) {
    if (err) return fail(req, err);
    var teams = (((d.sports || [])[0] || {}).leagues || [{}])[0].teams || [];
    teams = teams.map(function (x) { return x.team; }).filter(Boolean).sort(function (x, y) { return String(x.displayName).localeCompare(String(y.displayName)); });
    var l = new List(short(LG[lg]) + ' teams');
    if (teams.length > 60 && !letter) {
      var letters = {};
      teams.forEach(function (t) { var c = String(t.displayName || '?').charAt(0).toUpperCase(); letters[c] = (letters[c] || 0) + 1; });
      Object.keys(letters).sort().forEach(function (c) { l.add(0, 'teams:' + lg + ':' + c, c, letters[c] + ' teams'); });
    } else {
      teams.filter(function (t) { return !letter || String(t.displayName || '').charAt(0).toUpperCase() === letter; }).forEach(function (t) {
        l.add(isFav(lg, t.id) ? F.FAV : isPin(lg, t.id) ? F.PIN : 0, 'team:' + lg + ':' + t.id, t.displayName, t.abbreviation || '');
      });
    }
    sendList(req, l);
  });
};

/* ---------- rankings ---------- */
screens.rankmenu = function (req, a, top) {
  var l = new List('Rankings');
  withMenu(l, top);
  var ranked = LEAGUES.filter(function (x) { return x.rk; });
  ranked.sort(function (x, y) { return (S.sports.indexOf(x.k) < 0) - (S.sports.indexOf(y.k) < 0); });
  ranked.forEach(function (x) { l.add(S.sports.indexOf(x.k) < 0 ? F.MUTED : 0, 'rank:' + x.k, x.n, ''); });
  sendList(req, l);
};
screens.rank = function (req, a) {
  var lg = a[0], pi = +(a[1] || 0);
  site(lg, 'rankings', 10 * 60e3, function (err, d) {
    if (err) return fail(req, err);
    var polls = (d.rankings || []).filter(function (p) { return p.ranks && p.ranks.length; });
    var l = new List(short(LG[lg]) + ' rankings');
    if (!polls.length) { l.add(F.MUTED | F.WRAP, '', 'No poll out right now', 'Rankings return once the season\'s polls start.'); return sendList(req, l); }
    if (pi >= polls.length) pi = 0;
    var p = polls[pi];
    if (polls.length > 1) l.add(F.MUTED, 'rank:' + lg + ':' + ((pi + 1) % polls.length), p.shortName || p.name, 'Tap to switch poll');
    else l.section(p.shortName || p.name);
    p.ranks.forEach(function (r) {
      var cur = +r.current, prev = +r.previous, mv = !prev ? 'NEW' : prev > cur ? '+' + (prev - cur) : prev < cur ? '-' + (cur - prev) : '';
      var t = r.team || {}, nm = t.location || t.nickname || t.name || '';
      l.add(isFav(lg, t.id) ? F.FAV : isPin(lg, t.id) ? F.PIN : 0, 'team:' + lg + ':' + t.id, cur + '. ' + nm,
        [r.recordSummary, r.points ? Math.round(r.points) + ' pts' : '', r.firstPlaceVotes ? r.firstPlaceVotes + ' 1st' : ''].filter(Boolean).join(' - '), mv);
    });
    var out = (p.droppedOut || []).map(function (r) { return (r.team && (r.team.location || r.team.name)) || ''; }).filter(Boolean);
    if (out.length) l.add(F.MUTED | F.WRAP, '', 'Dropped out', out.join(', '));
    sendList(req, l);
  });
};

/* ---------- settings ---------- */
screens.settings = function (req) {
  var l = new List('Settings');
  l.add(0, 'sports', 'Sports', S.sports.length + ' shown');
  var startName = { fav: 'Favorites', menu: 'Menu', live: 'Live now', rank: 'Rankings' }[S.start] || (S.start.indexOf('sport:') === 0 && LG[S.start.slice(6)] ? LG[S.start.slice(6)].n : 'Favorites');
  l.add(0, 'startpick', 'Opens to', startName);
  l.add(0, 'favlist', 'Favorite teams', S.favs.length + (S.favs.length === 1 ? ' team' : ' teams'));
  l.add(0, 'pinlist', 'Pinned teams', S.pins.length + (S.pins.length === 1 ? ' team' : ' teams'));
  l.add(0, 'findteam', 'Find a team', 'Browse any sport\'s teams');
  l.section('How lists are ordered');
  l.add(F.MUTED | F.WRAP, '', 'Favorites, then pinned, then others', 'Gold bar = favorite. Blue bar = pinned. Red dot = live.');
  l.section('Battery');
  l.add(F.MUTED | F.WRAP, '', 'Data loads only while Scoreline is open', 'Live screens refresh every 30 seconds while you look at them.');
  sendList(req, l);
};
screens.sports = function (req) {
  var l = new List('Sports');
  LEAGUES.forEach(function (x) { l.add(F.ACTION | (S.sports.indexOf(x.k) >= 0 ? F.CHECKED : F.UNCHECKED), 'sporttog:' + x.k, x.n, ''); });
  sendList(req, l);
};
screens.sporttog = function (req, a) {
  var i = S.sports.indexOf(a[0]);
  if (i >= 0) S.sports.splice(i, 1); else S.sports.push(a[0]);
  S.sports.sort(function (x, y) { return LEAGUES.indexOf(LG[x]) - LEAGUES.indexOf(LG[y]); });
  save(); refreshWatch(req);
};
screens.startpick = function (req) {
  var l = new List('Opens to');
  var opts = [['fav', 'Favorites', 'Your teams: live, upcoming, recent'], ['menu', 'Menu', 'All sports and screens'], ['live', 'Live now', 'Every live game'], ['rank', 'Rankings', 'Polls']];
  enabled().forEach(function (x) { opts.push(['sport:' + x.k, x.n, "Today's games"]); });
  opts.forEach(function (o) { l.add(F.ACTION | (S.start === o[0] ? F.CHECKED : F.UNCHECKED), 'startset:' + o[0], o[1], o[2]); });
  sendList(req, l);
};
screens.startset = function (req, a) { S.start = a.join(':'); save(); toast(req, 'Scoreline will open here'); refreshWatch(req); };
function teamList(req, title, arr) {
  var l = new List(title);
  if (!arr.length) l.add(F.MUTED | F.WRAP, '', 'None yet', 'Add teams in Scoreline\'s settings in the Pebble app.');
  arr.forEach(function (t) { l.add(title === 'Favorites' ? F.FAV : F.PIN, 'team:' + t.lg + ':' + t.id, t.name || t.short, LG[t.lg] ? LG[t.lg].n : ''); });
  sendList(req, l);
}
screens.favlist = function (req) { teamList(req, 'Favorites', S.favs); };
screens.pinlist = function (req) { teamList(req, 'Pinned', S.pins); };
screens.findteam = function (req) {
  var l = new List('Find a team');
  LEAGUES.forEach(function (x) { l.add(S.sports.indexOf(x.k) < 0 ? F.MUTED : 0, 'teams:' + x.k, x.n, ''); });
  sendList(req, l);
};

/* ---------- app glance: next game under the app name ---------- */
function updateGlance(scheduleResults) {
  var games = [], seen = {}, now = Date.now();
  (scheduleResults || []).forEach(function (list) {
    (list || []).forEach(function (g) {
      var t = new Date(g.date).getTime();
      if (g.state === 'pre' && t > now && !seen[g.lg + g.id]) { seen[g.lg + g.id] = 1; games.push(g); }
    });
  });
  games.sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
  // Each slice shows until that game starts, then the next one takes over (no phone needed).
  // The watch stores this in 256 bytes, so keep it short.
  var data = '';
  games.slice(0, 6).forEach(function (g) {
    var d = new Date(g.date);
    var slice = clean(abbr(g.away) + ' @ ' + abbr(g.home) + ' ' + DAYS[d.getDay()] + ' ' + clock(d)) + FS + Math.floor(d.getTime() / 1000);
    if ((data + RS + slice).length < 240) data = data ? data + RS + slice : slice;
  });
  enqueue({ KIND: KIND.GLANCE, DATA: data || ('No upcoming games' + FS + '0') });
}
function refreshGlanceQuietly() {
  if (!S.favs.length) { enqueue({ KIND: KIND.GLANCE, DATA: 'Add favorite teams' + FS + '0' }); return; }
  all(S.favs.map(function (t) { return function (cb) { schedule(t.lg, t.id, cb); }; }), updateGlance);
}

/* ---------- settings page in the Pebble phone app ---------- */
// Every sport's team list, packed small ("id~name~short~abbr!..."), saved on the phone for a week.
// The settings page can't reach ESPN itself, so these lists are built into the page.
var TEAMS_KEY = 'scoreline.teams', TEAMS_TTL = 7 * 864e5;
function teamLists(cb) {
  var cache = {};
  try { cache = JSON.parse(localStorage.getItem(TEAMS_KEY) || '{}'); } catch (e) { cache = {}; }
  var need = LEAGUES.filter(function (l) { return !(cache[l.k] && Date.now() - cache[l.k].t < TEAMS_TTL); });
  all(need.map(function (l) { return function (done) { getJSON(SITE + l.p + '/teams?limit=1000', 864e5, done); }; }), function (res) {
    res.forEach(function (d, i) {
      if (!d) return;
      var teams = (((d.sports || [])[0] || {}).leagues || [{}])[0].teams || [];
      var packed = teams.map(function (x) { return x.team; }).filter(Boolean).map(function (t) {
        return [t.id, t.displayName, t.shortDisplayName || '', t.abbreviation || ''].map(function (v) { return clean(v).replace(/[~!]/g, ' '); }).join('~');
      }).join('!');
      if (packed) cache[need[i].k] = { t: Date.now(), v: packed };
    });
    try { localStorage.setItem(TEAMS_KEY, JSON.stringify(cache)); } catch (e) {}
    var out = {};
    for (var k in cache) out[k] = cache[k].v;
    cb(out);
  });
}
function configURL(teams) {
  var state = JSON.stringify({ S: S, teams: teams || {}, leagues: LEAGUES.map(function (l) { return { k: l.k, n: l.n, p: l.p }; }) }).replace(/</g, '\\u003c');
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(CONFIG_HTML.replace('__STATE__', function () { return state; }));
}
function applySettings(raw) {
  var r = null;
  try { r = JSON.parse(decodeURIComponent(raw)); } catch (e) { try { r = JSON.parse(raw); } catch (e2) { return false; } }
  if (!r || typeof r !== 'object') return false;
  function team(t) { return t && LG[t.lg] && /^\w+$/.test(String(t.id)) ? { lg: t.lg, id: String(t.id), name: clean(t.name || ''), short: clean(t.short || t.name || ''), abbr: clean(t.abbr || '') } : null; }
  if (Array.isArray(r.sports)) S.sports = r.sports.filter(function (k) { return LG[k]; });
  if (typeof r.start === 'string' && (/^(fav|menu|live|rank)$/.test(r.start) || (r.start.indexOf('sport:') === 0 && LG[r.start.slice(6)]))) S.start = r.start;
  if (Array.isArray(r.favs)) S.favs = r.favs.map(team).filter(Boolean);
  if (Array.isArray(r.pins)) S.pins = r.pins.map(team).filter(Boolean).filter(function (t) { return !isFav(t.lg, t.id); });
  save();
  return true;
}
Pebble.addEventListener('showConfiguration', function () { teamLists(function (teams) { Pebble.openURL(configURL(teams)); }); });
Pebble.addEventListener('webviewclosed', function (e) {
  if (!e || !e.response) return;   // closed with Cancel
  if (applySettings(e.response)) {
    enqueue({ KIND: KIND.RELOAD, DATA: 'Settings updated' });
    refreshGlanceQuietly();
  }
});

/* ---------- wiring ---------- */
function handle(cmd, req) {
  var parts = String(cmd || '').split(':'), name = parts.shift();
  var fn = screens[name];
  if (!fn) { fail(req, 'Unknown screen'); return; }
  try { fn(req, parts, false); } catch (e) { fail(req, 'Something went wrong: ' + e.message); }
}
Pebble.addEventListener('ready', function () {
  enqueue({ KIND: KIND.READY });
  if (S.start !== 'fav') setTimeout(refreshGlanceQuietly, 4000);
});
Pebble.addEventListener('appmessage', function (e) {
  var p = e.payload || {};
  var cmd = p.CMD !== undefined ? p.CMD : p[0];
  var req = p.REQ !== undefined ? p.REQ : p[1];
  if (cmd === undefined) return;
  if (req > newestReq) newestReq = req;
  if (cmd === 'start') { var parts = []; screens.start(req, parts); return; }
  handle(cmd, req);
});

// exported for tests (ignored on the phone)
if (typeof module !== 'undefined') module.exports = { screens: screens, handle: handle, S: function () { return S; }, configURL: configURL, applySettings: applySettings, teamLists: teamLists };
