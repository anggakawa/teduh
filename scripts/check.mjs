// Browser check for Teduh (design/ui SPEC §10). Usage: SITE_DIR=site node scripts/check.mjs [baseUrl]  (default http://localhost:8765/, serving SITE_DIR)
// TEDUH_DATA (default data/) is the source the site was built from; the gratis counts are compared with it and the
// build tests run scripts/build-data.py on temp copies of it. CI sets TEDUH_DATA=tests/fixtures/data.
// Needs playwright-core (PW_DIR, default /tmp/pw) and Chrome (CHROME, default /usr/bin/google-chrome).
// Time-aware copy is checked at a fixed moment via the read-only ?now= override (Saturday 31 Oct 2026, 13.56 WITA).
import { createRequire } from 'module';
import { readFileSync, readdirSync, writeFileSync, cpSync, mkdtempSync, rmSync, existsSync } from 'fs';
import { spawnSync } from 'child_process';
import os from 'os';
import { fileURLToPath } from 'url';
import path from 'path';
import { stubTiles, isTileUrl, TILE_HOSTS, LIVE } from './tile-stub.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.SITE_DIR ? path.resolve(process.env.SITE_DIR) : path.resolve(here, '../site');
const require = createRequire((process.env.PW_DIR || '/tmp/pw') + '/');
const { chromium } = require('playwright-core');
const base = (process.argv[2] || 'http://localhost:8765/').replace(/\/?$/, '/');
const NOW = '?now=2026-10-31T13:56';
const data = JSON.parse(readFileSync(path.join(root, 'data/places.json'), 'utf8')).places;
const TITLE = 'Teduh — Peta layanan Banjarbaru';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const dicek = iso => `dicek ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const tokens = readFileSync(path.join(root, 'css/tokens.css'), 'utf8');
const appCss = readFileSync(path.join(root, 'css/app.css'), 'utf8');

const fails = [];
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails.push(msg); };
const isTile = isTileUrl;
const wait = (p, ms = 350) => p.waitForTimeout(ms);

// ---- static: tokens + no stale hardcoded values (SPEC §1, §10 "Tokens") ----
ok(/--sheet-peek:\s*288px/.test(tokens) && /--chip-h:\s*36px/.test(tokens) && /--unverified-ring:\s*#8A948F/i.test(tokens) && /--z-qexit:\s*3000/.test(tokens), 'tokens.css is the design/ui drop-in (peek 288, chip 36, ring #8A948F, z-qexit 3000)');
const stale = ['#B9B2A6', '250px', '34px', 'z-index: 1100', '.22s', 'orange'].filter(s => appCss.toLowerCase().includes(s.toLowerCase()));
ok(stale.length === 0, `app.css hardcodes none of the old values (${stale.join(', ') || 'none'})`);

// ---- static: BPJS data (SCHEMA v4 bpjs_info) ----
const builtFiles = ['data/places.json', 'data/hotlines.json', 'data/data.js', 'data/build-report.json'].map(f => [f, readFileSync(path.join(root, f), 'utf8')]);
const leaks = builtFiles.map(([f, t]) => [f, (t.match(/catatan_internal/g) || []).length]).filter(([, n]) => n);
ok(leaks.length === 0, `built data never carries catatan_internal (${builtFiles.map(([f]) => f).join(', ')}: ${leaks.map(x => x.join(' ')).join(', ') || '0 hits'})`);
const BPJS_KEYS = ['status', 'rujukan', 'catatan_display', 'sources', 'checked'];   // basis is not shipped (QA R-m3)
const bpjsRecs = data.filter(p => p.bpjs_info);
ok(bpjsRecs.length > 0 && bpjsRecs.every(p => Object.keys(p.bpjs_info).every(k => BPJS_KEYS.includes(k)) && (p.bpjs_info.sources || []).every(s => Object.keys(s).every(k => ['url', 'note', 'checked'].includes(k)))),
  `bpjs_info ships only the public fields, no basis (${bpjsRecs.length} places)`);
ok(data.every(p => !p.biaya_gratis || !('basis' in p.biaya_gratis)), 'biaya_gratis ships without basis');
const bStat = st => data.filter(p => p._d.bpjs?.status === st);
const accepts = data.filter(p => p._d.bpjs?.accepts);
ok(accepts.length > 0 && accepts.every(p => ['ya', 'sebagian'].includes(p.bpjs_info.status)) && data.filter(p => ['ya', 'sebagian'].includes(p.bpjs_info?.status)).length === accepts.length, `_d.bpjs.accepts = ya + sebagian (${accepts.length})`);
// ---- static: biaya_gratis (SCHEMA v5) ----
const ARCHIVE = path.resolve(process.env.TEDUH_DATA || path.join(here, '../data'));
const gStat = st => data.filter(p => p._d.gratis?.status === st);
const GRATIS_KEYS = ['status', 'syarat_display', 'perlu_cek_ulang', 'sources', 'checked'];
ok(data.filter(p => p.biaya_gratis).every(p => Object.keys(p.biaya_gratis).every(k => GRATIS_KEYS.includes(k)) && (p.biaya_gratis.sources || []).every(s => typeof s === 'object' && Object.keys(s).every(k => ['url', 'note', 'checked'].includes(k)))),
  `biaya_gratis ships only status, syarat_display, perlu_cek_ulang, sources (url/note/checked), checked (${data.filter(p => p.biaya_gratis).length} places)`);
if (!existsSync(path.join(ARCHIVE, 'places'))) ok(false, `gratis counts need the source data at ${ARCHIVE} (set TEDUH_DATA)`);
else {
  const arc = readdirSync(path.join(ARCHIVE, 'places')).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(path.join(ARCHIVE, 'places', f), 'utf8')));
  const want = {}, got = {};
  for (const r of arc) if (r.biaya_gratis?.status) want[r.biaya_gratis.status] = (want[r.biaya_gratis.status] || 0) + 1;
  for (const p of data) if (p._d.gratis) got[p._d.gratis.status] = (got[p._d.gratis.status] || 0) + 1;
  const fmt = o => Object.keys(o).sort().map(k => `${k} ${o[k]}`).join(', ');
  ok(fmt(want) === fmt(got) && arc.filter(r => ['ya', 'bersyarat'].includes(r.biaya_gratis?.status)).every(r => data.find(p => p.id === r.id)?._d.gratis?.status === r.biaya_gratis.status), `biaya_gratis statuses match the source files (${fmt(got)})`);
}
ok(data.every(p => !(p._d.tags || []).some(t => /gratis/i.test(t))), 'no "Gratis" in _d.tags: the tag is rendered from _d.gratis only');
ok(gStat('ya').every(p => p._d.gratis.tag === 'Gratis') && gStat('bersyarat').every(p => p._d.gratis.tag === 'Gratis bersyarat') && [...gStat('tidak'), ...gStat('belum_diketahui')].every(p => p._d.gratis.tag === null),
  `gratis tag: ya "Gratis" (${gStat('ya').length}), bersyarat "Gratis bersyarat" (${gStat('bersyarat').length}), none for tidak (${gStat('tidak').length}) / belum_diketahui (${gStat('belum_diketahui').length})`);
ok(data.every(p => !(p._d.tags || []).includes('BPJS') || !p._d.bpjs), 'no legacy "BPJS" tag where bpjs_info drives the chip');

// ---- build: leak guard + invalid status, on a temp copy of the source data (never data/ itself) ----
{
  const SRC = ARCHIVE;
  if (!existsSync(path.join(SRC, 'places'))) ok(false, `build tests need the source data at ${SRC} (set TEDUH_DATA)`);
  else {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'teduh-build-'));
    const fresh = name => { const d = path.join(tmp, name); cpSync(path.join(SRC, 'places'), path.join(d, 'places'), { recursive: true }); cpSync(path.join(SRC, 'hotlines.json'), path.join(d, 'hotlines.json')); return d; };
    const build = (src, out) => spawnSync('python3', [path.join(here, 'build-data.py'), '--src', src, '--out', out], { encoding: 'utf8' });
    const firstFile = d => path.join(d, 'places', readdirSync(path.join(d, 'places')).filter(f => f.endsWith('.json')).sort()[0]);
    const patchJson = (f, fn) => { const o = JSON.parse(readFileSync(f, 'utf8')); fn(o); writeFileSync(f, JSON.stringify(o)); };
    // 1. top-level key on a place
    let src = fresh('a'), out = path.join(tmp, 'out-a');
    patchJson(firstFile(src), o => { o.catatan_internal = 'INJECTED'; });
    let r = build(src, out);
    ok(r.status !== 0 && /catatan_internal would ship in places\.json/.test(r.stderr) && !existsSync(out), `build guard: catatan_internal on a place -> exit ${r.status}, nothing written`);
    // 2. inside hotlines.json (QA M2)
    src = fresh('b'); out = path.join(tmp, 'out-b');
    patchJson(path.join(src, 'hotlines.json'), o => { (Array.isArray(o) ? o[0] : o).catatan_internal = 'INJECTED'; });
    r = build(src, out);
    ok(r.status !== 0 && /hotlines\.json/.test(r.stderr) && /data\.js/.test(r.stderr) && !existsSync(out), `build guard: catatan_internal in hotlines -> exit ${r.status}, names hotlines.json + data.js, nothing written`);
    // 3. control + invalid status: bpjs_info.catatan_internal and sources[].catatan_internal are stripped (exit 0);
    //    an unknown status drops only the status and keeps catatan_display (QA m9)
    src = fresh('c'); out = path.join(tmp, 'out-c');
    const f = firstFile(src); let id;
    patchJson(f, o => { id = o.id; o.bpjs_info = { status: 'row', rujukan: true, catatan_display: 'Catatan uji.', catatan_internal: 'INJECTED', sources: [{ url: 'https://example.org', catatan_internal: 'INJECTED' }], checked: '2026-11-01' }; });
    r = build(src, out);
    const built = r.status === 0 ? JSON.parse(readFileSync(path.join(out, 'places.json'), 'utf8')).places.find(p => p.id === id) : null;
    const outText = r.status === 0 ? ['places.json', 'hotlines.json', 'data.js', 'build-report.json'].map(n => readFileSync(path.join(out, n), 'utf8')).join('') : 'x';
    ok(r.status === 0 && !outText.includes('catatan_internal'), `build: internal notes inside bpjs_info / sources are stripped, exit 0 (${r.status})`);
    ok(built && built._d.bpjs === null && built.bpjs_info && built.bpjs_info.catatan_display === 'Catatan uji.' && !('status' in built.bpjs_info) && !('rujukan' in built.bpjs_info) && /status dropped, catatan_display kept/.test(r.stdout),
      'build: invalid bpjs_info.status -> no chip/filter data, status dropped, catatan_display kept');
    // 4. a camelCase internal key anywhere -> exit non-zero (QA M2 optional)
    src = fresh('d'); out = path.join(tmp, 'out-d');
    patchJson(firstFile(src), o => { o.services_meta = { catatanInternal: 'INJECTED' }; });
    r = build(src, out);
    ok(r.status !== 0 && /key named \*internal\*/.test(r.stderr) && !existsSync(out), `build guard: a key named *Internal* -> exit ${r.status}, nothing written`);
    // 4b. QA R-M1: the guard folds keys (NFKC + casefold, dotless ı -> i)
    for (const [label, key] of [['NOTE_INTERNAL', 'NOTE_INTERNAL'], ['catatan-internal', 'catatan-internal'], ['"catatan internal"', 'catatan internal'], ['dotless ı', 'catatan_\u0131nternal']]) {
      src = fresh('k' + label.length); out = path.join(tmp, 'out-k' + label.length);
      patchJson(firstFile(src), o => { o.services_meta = [{ [key]: 'INJECTED' }]; });
      r = build(src, out);
      ok(r.status !== 0 && /key named \*internal\*/.test(r.stderr) && !existsSync(out), `build guard: key ${label} -> exit ${r.status}, nothing written`);
    }
    // 4c. QA R2-M2: hidden / look-alike characters inside a key (folding alone missed these): any key that is not
    //     ^[A-Za-z0-9_-]+$ fails, on a place (top level and nested) and in hotlines.json
    for (const [label, key] of [['zero-width', 'catatan_inter\u200bnal'], ['soft hyphen', 'catatan_inter\u00adnal'], ['Cyrillic і', 'catatan_\u0456nternal']]) {
      for (const where of ['place', 'nested', 'hotlines']) {
        const tag = 'z' + label.length + where; src = fresh(tag); out = path.join(tmp, 'out-' + tag);
        if (where === 'hotlines') patchJson(path.join(src, 'hotlines.json'), o => { (Array.isArray(o) ? o[0] : o.hotlines ? o.hotlines[0] : o)[key] = 'SECRET'; });
        else patchJson(firstFile(src), o => { if (where === 'place') o[key] = 'SECRET'; else o.services_meta = [{ [key]: 'SECRET' }]; });
        r = build(src, out);
        ok(r.status !== 0 && /hidden\/non-ASCII/.test(r.stderr) && !existsSync(out), `build guard: key with ${label} (${where}) -> exit ${r.status}, nothing written`);
      }
    }
    // 4d. QA R3-M2: "internal" split by "_" or "-" (catatan_inter_nal, inter-nal, …) is still an internal key
    for (const [where, key] of [['hotlines', 'inter-nal'], ['place', 'catatan_inter_nal'], ['nested', 'In-Ter_Nal'], ['nested', 'intern_al'], ['hotlines', 'i_n_t_e_r_n_a_l']]) {
      const tag = 'k' + key.length + where; src = fresh(tag); out = path.join(tmp, 'out-' + tag);
      if (where === 'hotlines') patchJson(path.join(src, 'hotlines.json'), o => { (Array.isArray(o) ? o[0] : o.hotlines ? o.hotlines[0] : o)[key] = 'SECRET'; });
      else patchJson(firstFile(src), o => { if (where === 'place') o[key] = 'SECRET'; else o.services_meta = [{ [key]: 'SECRET' }]; });
      r = build(src, out);
      ok(r.status !== 0 && /key named \*internal\*/.test(r.stderr) && !existsSync(out), `build guard: key "${key}" (${where}) -> exit ${r.status}, nothing written`);
    }
    // 4e. QA R4: second gate - a phone (even split by a time and a comma) or an email in bpjs_info / biaya_gratis stops the build --strict
    for (const [label, fn] of [['phone after "jam 08.12,"', o => { o.bpjs_info = { status: 'ya', catatan_display: 'Hubungi jam 08.12, 3456 7890' }; }],
                               ['email', o => { o.biaya_gratis = { status: 'ya', syarat_display: 'Tanya admin@example.org' }; }]]) {
      const tag = 'p' + label.length; src = fresh(tag); out = path.join(tmp, 'out-' + tag);
      patchJson(firstFile(src), fn);
      r = spawnSync('python3', [path.join(here, 'build-data.py'), '--src', src, '--out', out, '--strict'], { encoding: 'utf8' });
      ok(r.status !== 0 && /phone or email in bpjs_info \/ biaya_gratis would ship/.test(r.stderr) && !existsSync(out), `build --strict gate: ${label} in bpjs/gratis -> exit ${r.status}, nothing written`);
    }
    // 5. gratis negatives (QA m3): the tag comes only from biaya_gratis.status. Expected values are written out
    //    here as literals, not recomputed with the build's rules.
    src = fresh('e'); out = path.join(tmp, 'out-e');
    const files = readdirSync(path.join(src, 'places')).filter(f => f.endsWith('.json')).sort().map(f => path.join(src, 'places', f));
    const cases = {
      textSaysGratis: o => { o.bpjs_info = { status: 'tidak_relevan', catatan_display: 'Layanan ini gratis untuk semua.' }; o.cost = 'Gratis'; o.biaya_gratis = { status: 'tidak', syarat_display: 'Bayar sesuai tarif.' }; },
      costFreeNoField: o => { o.cost = 'Free (gratis)'; delete o.biaya_gratis; },
      bpjsYaUnknownCost: o => { o.bpjs_info = { status: 'ya', rujukan: true, catatan_display: 'Terima BPJS.' }; o.biaya_gratis = { status: 'belum_diketahui', syarat_display: 'Biaya belum diketahui.' }; },
      invalidStatus: o => { o.biaya_gratis = { status: 'gratis', syarat_display: 'Catatan uji gratis.', basis: 'none' }; },
      notObject: o => { o.biaya_gratis = 'gratis'; },
      bersyaratStale: o => { o.biaya_gratis = { status: 'bersyarat', syarat_display: 'Gratis untuk yang tidak mampu.', basis: 'old_source', perlu_cek_ulang: true,
        sources: ['catatan tanpa URL', 'https://example.org/a', { url: 'https://example.org/b', note: 'n', checked: '2026-11-01', extra: 'x' }], checked: '2026-11-01' }; }
    };
    const caseIds = {};
    Object.entries(cases).forEach(([name, fn], i) => patchJson(files[i], o => { caseIds[name] = o.id; fn(o); }));
    r = build(src, out);
    const eb = r.status === 0 ? JSON.parse(readFileSync(path.join(out, 'places.json'), 'utf8')).places : [];
    const E = name => eb.find(p => p.id === caseIds[name]);
    const noTag = p => p && !(p._d.tags || []).some(t => /gratis/i.test(t)) && !(p._d.gratis && p._d.gratis.tag);
    ok(r.status === 0 && noTag(E('textSaysGratis')) && E('textSaysGratis')._d.gratis.status === 'tidak', 'build: "gratis" in catatan_display / cost but biaya_gratis tidak -> no tag');
    ok(noTag(E('costFreeNoField')) && E('costFreeNoField')._d.gratis === null, 'build: cost "Free (gratis)" without biaya_gratis -> no tag (no text parsing)');
    ok(noTag(E('bpjsYaUnknownCost')) && E('bpjsYaUnknownCost')._d.bpjs.accepts === true, 'build: BPJS ya never implies gratis');
    ok(noTag(E('invalidStatus')) && E('invalidStatus')._d.gratis === null && E('invalidStatus').biaya_gratis.syarat_display === 'Catatan uji gratis.' && !('status' in E('invalidStatus').biaya_gratis) && !('basis' in E('invalidStatus').biaya_gratis),
      'build: invalid biaya_gratis.status -> no tag, status dropped, syarat_display kept, basis not shipped');
    ok(noTag(E('notObject')) && !('biaya_gratis' in E('notObject')), 'build: biaya_gratis that is not an object is dropped');
    const bs = E('bersyaratStale');
    ok(bs && bs._d.gratis.tag === 'Gratis bersyarat' && bs._d.gratis.recheck === true && bs._d.gratis.syarat === 'Gratis untuk yang tidak mampu.' && !('basis' in bs.biaya_gratis) &&
      JSON.stringify(bs.biaya_gratis.sources) === JSON.stringify([{ url: 'https://example.org/a' }, { url: 'https://example.org/b', note: 'n', checked: '2026-11-01' }]),
      'build: bersyarat + perlu_cek_ulang -> "Gratis bersyarat", recheck, sources whitelisted (non-URL strings dropped)');
    rmSync(tmp, { recursive: true, force: true });
  }
}
const hexes = (appCss.match(/#[0-9a-f]{3,8}\b/gi) || []).filter(h => h.toUpperCase() !== '#F3E3B5');
ok(hexes.length === 0, `app.css has no raw colours besides the search <mark> (${hexes.join(', ') || 'none'})`);

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron', OSM_URL = /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/;
const ATTR_VEC = 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap', ATTR_OSM = '© OpenStreetMap contributors';
const siteSrc = ['index.html', 'js/map.js', 'js/config.js', 'js/app.js'].map(f => readFileSync(path.join(root, f), 'utf8')).join('\n');
ok(!/no-referrer/i.test(siteSrc) && /<meta name="referrer" content="strict-origin-when-cross-origin">/.test(siteSrc), 'referrer policy: strict-origin-when-cross-origin, "no-referrer" appears nowhere (OSM tile policy needs a Referer)');

// ================= live tile verification (LIVE_TILES=1 only; one desktop + one mobile load, nothing else) =================
if (LIVE) {
  for (const [vp, mob] of [[{ width: 1440, height: 900 }, false], [{ width: 390, height: 844 }, true]]) {
    const ctx = await browser.newContext({ viewport: vp, isMobile: mob, hasTouch: mob });
    const p = await ctx.newPage(), res = [];
    p.on('response', r => { if (isTile(r.url())) res.push({ u: r.url(), s: r.status(), ref: r.request().headers()['referer'] || null }); });
    await p.goto(base + 'index.html'); await p.waitForSelector('body[data-ready="1"]'); await wait(p, 5000);
    const info = await p.evaluate(() => ({ base: Peta.map.baseInfo(), attr: document.querySelector('.leaflet-control-attribution').textContent, err: document.getElementById('tileError').hidden }));
    const tilesN = res.filter(r => /\.(pbf|png)$/.test(r.u)).length, notOk = res.filter(r => r.s !== 200);
    ok(info.base.kind === 'vector' && res.some(r => r.u === STYLE_URL), `live ${vp.width}: base map is OpenFreeMap Positron (${info.base.kind})`);
    ok(tilesN > 0 && notOk.length === 0, `live ${vp.width}: ${tilesN} tiles, every tile-host response 200, none 403 (${notOk.map(r => r.s + ' ' + r.u).join(' | ') || 'ok'})`);
    ok(res.every(r => r.ref), `live ${vp.width}: every tile request carries a Referer (${[...new Set(res.map(r => r.ref))].join(', ')})`);
    ok(info.attr.includes(ATTR_VEC) && info.err, `live ${vp.width}: attribution "${ATTR_VEC}", no tile error banner`);
    await ctx.close();
  }
  await browser.close();
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL CHECKS PASSED');
  process.exit(fails.length ? 1 : 0);
}

// Every other context is kept off the public tile servers (scripts/tile-stub.mjs). tileLog = what was intercepted,
// tileSeen = every tile-host request the browser made; equal lengths prove nothing reached a real tile server.
const tileLog = [], tileSeen = [];
const newContext0 = browser.newContext.bind(browser);
browser.newContext = async o => {
  const c = await newContext0(o);
  c.on('request', r => { if (isTile(r.url())) tileSeen.push(r.url()); });
  await stubTiles(c, tileLog);
  return c;
};
const abortTiles = (p, re = TILE_HOSTS) => p.route(re, r => { tileLog.push({ url: r.request().url(), referer: r.request().headers()['referer'] || null, how: 'abort' }); return r.abort(); });

async function open(url, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: !!mobile, hasTouch: !!mobile, timezoneId: 'Asia/Makassar' });
  const page = await ctx.newPage();
  const errors = [], bad = [], assets = new Map();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !isTile(m.text())) errors.push(m.text()); });
  page.on('requestfailed', r => { if (!isTile(r.url())) bad.push(r.url() + ' ' + r.failure()?.errorText); });
  page.on('response', r => {
    const u = r.url();
    if (/\/assets\//.test(u)) assets.set(u.replace(/^.*\/assets\//, 'assets/'), r.status());
    if (r.status() >= 400 && !isTile(u)) bad.push(u + ' ' + r.status());
  });
  // record any storage / history writes
  await page.addInitScript(() => {
    window.__writes = [];
    for (const s of ['localStorage', 'sessionStorage']) {
      try { const st = window[s]; const orig = st.setItem.bind(st); st.setItem = (k, v) => { window.__writes.push(s + ':' + k); return orig(k, v); }; } catch (e) {}
    }
    const ps = history.pushState.bind(history), rs = history.replaceState.bind(history);
    history.pushState = (...a) => { window.__writes.push('pushState'); return ps(...a); };
    history.replaceState = (...a) => { window.__writes.push('replaceState'); return rs(...a); };
    try { const od = indexedDB.open.bind(indexedDB); indexedDB.open = (...a) => { window.__writes.push('indexedDB'); return od(...a); }; } catch (e) {}
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await wait(page, 2000);
  return { page, ctx, errors, bad, assets };
}

const shouldPin = data.filter(p => typeof p.lat === 'number' && typeof p.lng === 'number').map(p => p.id);
const approxOnly = data.filter(p => !(typeof p.lat === 'number' && typeof p.lng === 'number'));
const nc = data.filter(p => p._d.needs_check);
const byId = Object.fromEntries(data.map(p => [p.id, p]));
const TC = 'traitcare-biro-psikologi-banjarbaru', SG = 'biro-sagraha-psikologi-banjarbaru', RSD = 'rsd-idaman-kota-banjarbaru';

// ================= loading skeleton (data delayed) =================
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.route('**/data/places.json', async r => { await new Promise(res => setTimeout(res, 1500)); r.continue(); });
  await p.goto(base + 'index.html' + NOW);
  await wait(p, 300);
  const sk = await p.evaluate(() => ({ vis: !document.getElementById('skeleton').hidden, n: document.querySelectorAll('#skeleton .skc').length,
    anim: getComputedStyle(document.querySelector('.sk')).animationDuration, h: document.getElementById('sh1').textContent }));
  ok(sk.vis && sk.n === 3 && sk.anim === '1.2s' && sk.h === 'Memuat…', `loading: 3 skeleton cards with 1.2s shimmer + "Memuat…" (${JSON.stringify(sk)})`);
  await p.waitForSelector('body[data-ready="1"]');
  ok(await p.locator('#skeleton').isHidden(), 'loading: skeleton replaced by the list');
  await ctx.close();
}
// ================= data error =================
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  await p.route('**/data/**', r => r.abort());
  await p.goto(base + 'index.html' + NOW);
  await p.waitForSelector('body[data-ready="error"]', { timeout: 15000 });
  const de = await p.evaluate(() => ({ h: document.getElementById('sh1').textContent, tels: [...document.querySelectorAll('#dataError a[href^="tel:"]')].map(a => a.getAttribute('href')) }));
  ok(de.h === 'Data belum bisa dimuat' && de.tels.includes('tel:112') && de.tels.includes('tel:129'), `data error: message + emergency tel links (${JSON.stringify(de)})`);
  ok(await p.locator('#emgRow').isVisible(), 'data error: Darurat row still visible');
  await ctx.close();
}
// ================= tile error =================
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await abortTiles(p);
  await p.goto(base + 'index.html' + NOW);
  await p.waitForSelector('body[data-ready="1"]');
  await wait(p, 3000);
  ok(await p.locator('#tileError').isVisible() && await p.locator('.card').count() === data.length, 'tile error: "Peta belum bisa dimuat" notice with retry; the list still works');
  await p.unroute(TILE_HOSTS); await p.click('#tileRetry'); await wait(p, 2500);
  ok(await p.locator('#tileError').isHidden() && await p.evaluate(() => Peta.map.baseInfo().kind) === 'vector', 'tile error: "Coba lagi" reloads the base map and hides the notice once tiles load');
  await ctx.close();
}

// ================= base map fallback: OpenFreeMap unreachable -> OSM raster with a Referer =================
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await abortTiles(p, /openfreemap\.org/);
  const from = tileLog.length;
  await p.goto(base + 'index.html' + NOW);
  await p.waitForSelector('body[data-ready="1"]');
  await wait(p, 2500);
  const info = await p.evaluate(() => ({ base: Peta.map.baseInfo(), attr: document.querySelector('.leaflet-control-attribution').textContent, err: document.getElementById('tileError').hidden, filt: getComputedStyle(document.querySelector('.leaflet-tile-pane .teduh-tiles') || document.body).filter }));
  const osm = tileLog.slice(from).filter(t => t.how === 'stub');
  ok(info.base.kind === 'raster' && osm.length > 0 && osm.every(t => OSM_URL.test(t.url)), `fallback: OpenFreeMap down -> OSM raster tiles at https://tile.openstreetmap.org/{z}/{x}/{y}.png (${osm.length})`);
  ok(osm.every(t => t.referer === base.replace(/^(\w+:\/\/[^/]+).*$/, '$1/')), `fallback: every OSM tile request sends the site origin as Referer (${[...new Set(osm.map(t => t.referer))].join(', ')})`);
  ok(info.attr.includes(ATTR_OSM) && !info.attr.includes('OpenFreeMap') && info.err, `fallback: attribution switches to "${ATTR_OSM}", no error banner`);
  ok(/saturate/.test(info.filt), `fallback: OSM raster is desaturated via .teduh-tiles (${info.filt})`);
  await ctx.close();
}

// ================= desktop =================
const D = await open(base + 'index.html' + NOW, { width: 1440, height: 900 });
const { page } = D;
ok(await page.title() === TITLE, `title is "${TITLE}"`);
const st = await page.evaluate(() => ({
  ids: Peta.map.pinnedIds(),
  info: Object.fromEntries(Peta.map.pinnedIds().map(id => [id, Peta.map.markerInfo(id)])),
  via: window.__PETA_STATE__.via,
  font: getComputedStyle(document.body).fontFamily,
  fontOk: document.fonts.check('600 17px "Plus Jakarta Sans"'),
}));
ok(st.via === 'fetch', `data loaded via fetch (${st.via})`);
const bm = await page.evaluate(() => ({ base: Peta.map.baseInfo(), attr: document.querySelector('.leaflet-control-attribution').textContent, err: document.getElementById('tileError').hidden, canvas: !!document.querySelector('.leaflet-gl-layer canvas'), meta: document.querySelector('meta[name=referrer]').content }));
const vt = tileLog.filter(t => t.how === 'stub' && /openfreemap/.test(t.url));
ok(bm.base.kind === 'vector' && bm.canvas && vt.some(t => t.url === STYLE_URL), `base map: OpenFreeMap Positron (${STYLE_URL}) drawn by MapLibre in Leaflet`);
ok(vt.some(t => /\/planet\/.+\.pbf$/.test(t.url)) && vt.every(t => new URL(t.url).host === 'tiles.openfreemap.org'), `base map: vector tiles requested from tiles.openfreemap.org only (${vt.length} requests)`);
ok(bm.meta === 'strict-origin-when-cross-origin' && vt.every(t => t.referer === base.replace(/^(\w+:\/\/[^/]+).*$/, '$1/')), `base map: tile requests send the site origin as Referer (${[...new Set(vt.map(t => t.referer))].join(', ')})`);
ok(bm.attr.includes(ATTR_VEC) && bm.err, `base map: attribution "${ATTR_VEC}" visible, no tile error banner`);
ok(/Plus Jakarta Sans/.test(st.font) && st.fontOk, 'Plus Jakarta Sans loaded (self-hosted)');
ok(st.ids.length === shouldPin.length, `pins ${st.ids.length} == places with real lat/lng ${shouldPin.length}`);
ok(approxOnly.every(p => !st.ids.includes(p.id)), `no pin for the ${approxOnly.length} places without real lat/lng (approx_coords never pinned)`);
const pinnedNc = nc.filter(p => st.ids.includes(p.id));
ok(pinnedNc.every(p => st.info[p.id].iconUrl === `assets/markers/${p._d.group}--belum-dicek.svg`), `every pinned "belum dicek" place uses the hollow marker (${pinnedNc.length})`);
ok(st.ids.filter(id => !byId[id]._d.needs_check).every(id => st.info[id].iconUrl === `assets/markers/${byId[id]._d.group}--terverifikasi.svg`), 'verified places use the filled marker');
ok(st.ids.every(id => st.info[id].title === `${byId[id].name_display || byId[id].name} (${byId[id]._d.needs_check ? 'Belum dicek' : 'Terverifikasi'})`), 'marker title/alt = "name (Terverifikasi|Belum dicek)"');
const imgs = await page.$$eval('.leaflet-marker-icon.teduh-pin', els => els.map(e => e.naturalWidth));
ok(imgs.length > 0 && imgs.every(w => w > 0), `marker SVGs loaded (${imgs.length} on screen)`);
ok(D.bad.length === 0, 'no 404s / failed requests (excluding tiles)' + (D.bad.length ? ': ' + D.bad.join(' | ') : ''));

// desktop chrome (d01)
const dt = await page.evaluate(() => {
  const r = id => document.getElementById(id).getBoundingClientRect();
  const q = document.getElementById('q');
  return { brand: document.querySelector('.brand .wm').textContent, tag: document.querySelector('.tagline').textContent, brandH: document.getElementById('brand').getBoundingClientRect().height,
    ph: q.placeholder, qexit: r('quickExit'), legend: r('legendBtn'), legendText: document.getElementById('legendBtn').textContent.trim(), legendOpen: !document.getElementById('legendPop').hidden,
    zoom: !!document.getElementById('zoomCtl').offsetHeight, panel: r('sheet').width, sh1: document.getElementById('sh1').textContent, sh2: document.getElementById('sh2').textContent,
    sort: document.getElementById('sortLabel').textContent, attr: document.querySelector('.leaflet-control-attribution').textContent,
    chips: [...document.querySelectorAll('#chips .chip')].map(c => c.textContent.trim()) };
});
ok(dt.brand === 'Teduh' && /Peta layanan bantuan/.test(dt.tag) && Math.round(dt.brandH) === 64, 'desktop: 64px panel header with logo, "Teduh" and tagline');
ok(dt.ph === 'Cari layanan, tempat, BPJS…', 'search placeholder "Cari layanan, tempat, BPJS…"');
ok(dt.qexit.top === 16 && 1440 - dt.qexit.right === 16, 'desktop: Keluar cepat fixed top-right 16px');
ok(dt.legendText === 'Keterangan' && !dt.legendOpen && dt.legend.left === 380 + 16, 'desktop: "Keterangan" pill top-left of the map, collapsed by default');
ok(dt.zoom, 'desktop: zoom control bottom-right');
ok(Math.round(dt.panel) === 380, 'desktop: 380px panel');
ok(dt.sh1 === `${data.length} layanan` && dt.sh2 === `${shouldPin.length} di peta · ${approxOnly.length} tanpa titik lokasi` && dt.sort === 'Buka dulu', `desktop header "${dt.sh1}" / "${dt.sh2}" / "${dt.sort}"`);
ok(/Leaflet/.test(dt.attr) && dt.attr.includes(ATTR_VEC), `desktop attribution "Leaflet | ${ATTR_VEC}"`);
ok(dt.chips[0] === 'Terverifikasi saja' && dt.chips[1] === 'Buka hari ini' && dt.chips[2] === 'Terima BPJS' && dt.chips.length === 7, `chips: 3 toggles first (incl. "Terima BPJS"), then 4 categories (${dt.chips.join(' | ')})`);
await page.hover('#quickExit'); await wait(page, 250);
ok(await page.locator('#qexitTip').evaluate(e => getComputedStyle(e).opacity === '1' && /Esc/.test(e.textContent)), 'desktop: Keluar cepat tooltip "Tekan Esc 3× untuk keluar"');
await page.mouse.move(700, 500);

// list cards
const cards = await page.$$eval('.card', bs => bs.map(b => ({ id: b.dataset.id, name: b.querySelector('.cname').textContent,
  nc: b.querySelector('.ncchip')?.textContent || null, ok: b.querySelector('.st.ok')?.textContent || '', cchip: !!b.querySelector('.cchip'),
  aria: b.getAttribute('aria-label'), hrs: b.querySelector('.hrs')?.textContent || '', unpinned: !!b.closest('#listUnpinned') })));
ok(cards.length === data.length, `list shows all ${data.length} places`);
ok(cards[0].id.startsWith('ego-psychology'), `default sort "Buka dulu": Ego Psychology first (${cards[0].id})`);
ok(cards.every(c => !c.cchip), 'cards carry no category chip (tile colour/icon only)');
ok(nc.every(p => cards.find(c => c.id === p.id)?.nc === 'Belum dicek'), `every unchecked place has the grey "Belum dicek" chip, no date (${nc.length})`);
ok(cards.filter(c => !byId[c.id]._d.needs_check).every(c => c.ok === `Terverifikasi · ${dicek(byId[c.id]._d.checked)}`), 'verified cards read "Terverifikasi · dicek Okt 2026"');
const badAria = cards.filter(c => !(c.aria && c.aria.startsWith((byId[c.id].name_display || byId[c.id].name) + ', ') && c.aria.split(', ').length >= 3)).map(c => c.aria);
ok(badAria.length === 0, 'cards have aria-label "name, status, hours"' + (badAria.length ? ': ' + badAria.join(' | ') : ''));
ok(approxOnly.every(p => cards.find(c => c.id === p.id)?.unpinned) && await page.locator('#unpinnedTitle').textContent() === 'Tanpa titik di peta', 'unpinned places listed under "Tanpa titik di peta"');
// BPJS chip on cards (SCHEMA v4): ya / sebagian (+ perlu rujukan) and tidak; the grey "belum diketahui" chip is
// detail-only (Angga, 2026-11-01); none for tidak_relevan; unknown is never "tidak".
const bc = await page.$$eval('.card', bs => bs.map(b => { const t = b.querySelector('.tag.bpjs');
  return { id: b.dataset.id, st: t?.dataset.bpjs || null, text: t?.textContent || '', aria: t?.getAttribute('aria-label') || '', card: b.getAttribute('aria-label'),
    gratis: b.querySelector('.tag-gratis')?.textContent || null, first: b.querySelector('.crow--tags .tag') === t && !!t }; }));
const bcOf = id => bc.find(c => c.id === id);
const gLabel = p => p._d.gratis.tag + (p._d.gratis.recheck ? ' · cek ulang' : '');   // QA R-m1: the card tag carries the recheck hint
for (const st of ['ya', 'sebagian', 'tidak']) ok(bStat(st).every(p => bcOf(p.id)?.st === st) && bc.filter(c => c.st === st).length === bStat(st).length, `card BPJS chip "${st}" on exactly the ${bStat(st).length} places with that status`);
ok(bStat('belum_diketahui').length > 0 && bStat('belum_diketahui').every(p => bcOf(p.id).st === null) && bc.every(c => c.st !== 'belum_diketahui'), `no "BPJS belum diketahui" chip on cards (detail only; ${bStat('belum_diketahui').length} places)`);
ok(bStat('tidak_relevan').length > 0 && bStat('tidak_relevan').every(p => bcOf(p.id).st === null), `no BPJS chip where BPJS is tidak_relevan (${bStat('tidak_relevan').length})`);
ok(bc.filter(c => c.st).every(c => c.first), 'BPJS chip leads the tag row');
ok(bStat('ya').every(p => /^BPJS( · perlu rujukan)?$/.test(bcOf(p.id).text) && /^Terima BPJS/.test(bcOf(p.id).aria)) && bStat('sebagian').every(p => /^BPJS sebagian/.test(bcOf(p.id).text)), 'ya chip "BPJS", sebagian chip "BPJS sebagian"');
ok(data.filter(p => p._d.bpjs?.rujukan).every(p => / · perlu rujukan$/.test(bcOf(p.id).text) && /rujukan/.test(bcOf(p.id).aria)), `rujukan:true reads "· perlu rujukan" (${data.filter(p => p._d.bpjs?.rujukan).length})`);
const TIDAK = /tidak (terima|menerima) bpjs|tanpa bpjs|non.?bpjs|bukan bpjs/i;
ok(bStat('belum_diketahui').every(p => !TIDAK.test(bcOf(p.id).card) && !/BPJS/.test(bcOf(p.id).card)), 'unknown BPJS: card aria says nothing about BPJS (never "tidak")');
ok(bc.filter(c => c.st).every(c => c.card.includes(c.aria)), 'card aria-label carries the BPJS status when the chip shows');
ok(gStat('ya').every(p => bcOf(p.id).gratis === gLabel(p) && gLabel(p).startsWith('Gratis')) && gStat('bersyarat').every(p => bcOf(p.id).gratis === gLabel(p) && gLabel(p).startsWith('Gratis bersyarat')) && bc.filter(c => c.gratis).length === gStat('ya').length + gStat('bersyarat').length,
  `card gratis tag: "Gratis" on ${gStat('ya').length}, "Gratis bersyarat" on ${gStat('bersyarat').length}, nowhere else`);
ok(gStat('bersyarat').every(p => /Gratis dengan syarat/.test(bcOf(p.id).card)) && gStat('ya').every(p => /, Gratis(,|$)/.test(bcOf(p.id).card)), 'card aria carries the gratis tag');
const rechecks = [...gStat('ya'), ...gStat('bersyarat')].filter(p => p._d.gratis.recheck);
ok(rechecks.every(p => / · cek ulang$/.test(bcOf(p.id).gratis) && /Gratis[^,]*, perlu dicek ulang/.test(bcOf(p.id).card)) &&
   [...gStat('ya'), ...gStat('bersyarat')].filter(p => !p._d.gratis.recheck).every(p => !/cek ulang/.test(bcOf(p.id).gratis + bcOf(p.id).card)),
  `perlu_cek_ulang: card tag "· cek ulang" + aria "perlu dicek ulang" on ${rechecks.length} (${rechecks.map(p => p.id).join(', ')}), nowhere else`);
// Puspaga Provinsi regression (QA, 6196841): the 2019 source never said gratis -> no tag, no row, no "Gratis" in aria
const PUSPAGA = 'puspaga-provinsi-kalimantan-selatan';
ok(bcOf(PUSPAGA) && byId[PUSPAGA]._d.gratis?.status === 'belum_diketahui' && bcOf(PUSPAGA).gratis === null && !/gratis/i.test(bcOf(PUSPAGA).card),
  `${PUSPAGA}: belum_diketahui, no gratis tag on the card, no "Gratis" in its aria label`);
ok(accepts.filter(p => !['ya', 'bersyarat'].includes(p._d.gratis?.status)).every(p => !bcOf(p.id).gratis), 'BPJS acceptance never shows a gratis tag on its own');
const gStyle = await page.evaluate(() => { const g = document.querySelector('.card .tag-gratis'), t = document.querySelector('.card .tag:not(.bpjs):not(.tag-gratis)'); return g && t ? [getComputedStyle(g).color, getComputedStyle(t).color] : null; });
ok(!gStyle || gStyle[0] !== gStyle[1], '.tag-gratis has its own style');

// Synthetic places rendered through Peta.ui.fragments: paths the live data does not reach (QA m2).
const fx = await page.evaluate(() => {
  const F = Peta.ui.fragments, base = window.__PETA_STATE__.get().places[0];
  const mk = (bpjs, info) => { const p = JSON.parse(JSON.stringify(base)); p.id = 'fixture'; p._d.tags = []; p._d.regional = false; p._d.bpjs = bpjs;
    if (info === undefined) delete p.bpjs_info; else p.bpjs_info = info; return p; };
  const html = h => { const d = document.createElement('div'); d.innerHTML = h; return d; };
  const read = p => { const c = html(F.card(p, { words: [] })).querySelector('.card'), ct = c.querySelector('.tag.bpjs'), dh = html(F.tagsHtml(p, {})).querySelector('.tag.bpjs'), row = html(F.bpjsRow(p));
    return { cardChip: ct ? ct.textContent : null, cardCls: ct ? ct.className : '', cardChipAria: ct ? ct.getAttribute('aria-label') : null, cardAria: c.getAttribute('aria-label'),
      headChip: dh ? dh.textContent : null, headRole: dh ? dh.getAttribute('role') : null, row: row.textContent, rowHidden: row.querySelector('.tag.bpjs')?.getAttribute('aria-hidden') || null, rowLabel: row.querySelector('.ilab')?.textContent || null,
      undef: /undefined|null/.test(c.outerHTML + row.innerHTML) }; };
  const B = (status, rujukan) => ({ status, rujukan: rujukan === undefined ? null : rujukan, accepts: status === 'ya' || status === 'sebagian' });
  return {
    tidak: read(mk(B('tidak'), { status: 'tidak', catatan_display: 'Sumber menyebut tidak melayani BPJS.' })),
    none: read(mk(null, undefined)),
    noNote: read(mk(B('ya', true), { status: 'ya', rujukan: true })),
    rjFalse: read(mk(B('ya', false), { status: 'ya', rujukan: false, catatan_display: 'Catatan uji.' })),
    sebagianFalse: read(mk(B('sebagian', false), { status: 'sebagian', rujukan: false, catatan_display: 'Catatan uji.' })),
    invalid: read(mk(null, { catatan_display: 'Catatan uji tanpa status.' })),
    hostile: [read(mk(B('row'), { status: 'row' })), read(mk(B('filter'), { status: 'filter' })), read(mk(B('"><b>x</b>'), { status: '"><b>x</b>' })), read(mk(B('toString'), { status: 'toString' }))],
    unknown: read(mk(B('belum_diketahui'), { status: 'belum_diketahui', catatan_display: 'Belum ada sumber.' })),
    relevan: read(mk(B('tidak_relevan'), { status: 'tidak_relevan', catatan_display: 'Bukan layanan kesehatan.' })),
    tok: [['bpjs jkn kis', 'kis'], ['kisaran biaya', 'kis'], ['kisah anak', 'kis'], ['rs jiwa', 'rs'], ['kursus', 'rs'], ['psikolog anak', 'psik'], ['tes iq', 'iq'], ['bpjs', 'bpjs'],
          ['psikolog anak', 'psi'], ['terapi wicara', 'ter'], ['rsud idaman', 'rs'], ['layanan jkn', 'jkn'], ['jknmobile', 'jkn'], ['bpjstk', 'bpjs'], ['tumbuh kembang', 'emb']].map(([t, w]) => Peta.util.matchToken(t, w))
  };
});
ok(fx.tidak.cardChip === 'Tidak terima BPJS' && /\bbpjs--tidak\b/.test(fx.tidak.cardCls) && fx.tidak.cardChipAria === 'Menurut sumber, tidak terima BPJS' && fx.tidak.cardAria.endsWith(', Menurut sumber, tidak terima BPJS'),
  `fixture tidak: card chip "Tidak terima BPJS", .bpjs--tidak, aria (${fx.tidak.cardChip})`);
ok(fx.tidak.headChip === 'Tidak terima BPJS' && fx.tidak.headRole === 'img' && fx.tidak.rowHidden === 'true' && fx.tidak.row.includes('Sumber menyebut tidak melayani BPJS.'), 'fixture tidak: detail header chip announced once, row copy aria-hidden, note shown');
ok(fx.none.cardChip === null && fx.none.headChip === null && fx.none.row === '' && !/BPJS/.test(fx.none.cardAria) && !fx.none.undef, 'fixture bpjs null: no chip, no row, no BPJS words, no "undefined"');
ok(fx.noNote.cardChip === 'BPJS · perlu rujukan' && fx.noNote.row === '', 'fixture no catatan_display: chip shows, no detail row');
ok(fx.rjFalse.cardChip === 'BPJS' && fx.rjFalse.cardChipAria === 'Terima BPJS' && fx.sebagianFalse.cardChip === 'BPJS sebagian' && !/rujukan/.test(fx.rjFalse.cardAria + fx.sebagianFalse.cardAria), 'fixture rujukan:false: no "perlu rujukan" text or aria');
ok(fx.invalid.cardChip === null && fx.invalid.headChip === null && fx.invalid.rowLabel === 'BPJS' && fx.invalid.row.includes('Catatan uji tanpa status.'), 'fixture status dropped: no chip, detail row "BPJS" + catatan_display');
ok(fx.hostile.every(h => h.cardChip === null && h.headChip === null && !h.undef), 'fixture hostile statuses (row, filter, markup, toString): no chip, no "undefined" (hasOwnProperty lookup)');
ok(fx.unknown.cardChip === null && !/BPJS/.test(fx.unknown.cardAria) && fx.unknown.headChip === 'BPJS belum diketahui' && fx.unknown.rowHidden === 'true', 'fixture belum_diketahui: nothing on the card, grey chip in the detail');
ok(fx.relevan.cardChip === null && fx.relevan.headChip === null && fx.relevan.rowLabel === 'BPJS' && fx.relevan.row.includes('Bukan layanan kesehatan.'), 'fixture tidak_relevan: no chip anywhere, note in the detail row');
const gx = await page.evaluate(() => {
  const F = Peta.ui.fragments, base = window.__PETA_STATE__.get().places[0];
  const mk = (gratis, bpjs) => { const p = JSON.parse(JSON.stringify(base)); p.id = 'fixture'; p._d.tags = []; p._d.regional = false; p._d.gratis = gratis; p._d.bpjs = bpjs || null; return p; };
  const html = h => { const d = document.createElement('div'); d.innerHTML = h; return d; };
  const read = p => { const c = html(F.card(p, { words: [] })).querySelector('.card'), row = html(F.gratisRow(p));
    return { tag: c.querySelector('.tag-gratis')?.textContent || null, aria: c.getAttribute('aria-label'), row: row.textContent, rowHidden: row.querySelector('.tag-gratis')?.getAttribute('aria-hidden') || null,
      recheck: row.querySelector('.recheck')?.textContent || null, undef: /undefined/.test(c.outerHTML + row.innerHTML) }; };
  const G = (status, syarat, recheck) => ({ status, tag: null, syarat: syarat || null, recheck: !!recheck });
  return {
    ya: read(mk(G('ya', 'Gratis untuk semua warga.'))), bersyarat: read(mk(G('bersyarat', 'Bawa SKTM.', true))),
    tidak: read(mk(G('tidak', 'Bayar sesuai tarif.'))), unknown: read(mk(G('belum_diketahui', 'Biaya belum diketahui.'))), none: read(mk(null)),
    bpjsOnly: read(mk(null, { status: 'ya', rujukan: true, accepts: true })), hostile: [read(mk(G('status'))), read(mk(G('"><b>x</b>'))), read(mk(G('hasOwnProperty')))]
  };
});
ok(gx.ya.tag === 'Gratis' && gx.ya.row.includes('Gratis untuk semua warga.') && gx.ya.recheck === null && gx.ya.rowHidden === 'true', 'fixture gratis ya: "Gratis" tag, syarat in the detail, no recheck note');
ok(gx.bersyarat.tag === 'Gratis bersyarat · cek ulang' && /Gratis dengan syarat, perlu dicek ulang/.test(gx.bersyarat.aria) && !/cek ulang/.test(gx.ya.tag + gx.ya.aria) && gx.bersyarat.row.includes('Bawa SKTM.') && gx.bersyarat.recheck === 'perlu dicek ulang', 'fixture gratis bersyarat + perlu_cek_ulang: card "Gratis bersyarat · cek ulang" + aria "perlu dicek ulang", syarat + "perlu dicek ulang" in the detail');
ok([gx.tidak, gx.unknown, gx.none, gx.bpjsOnly].every(x => x.tag === null && x.row === '' && !/gratis/i.test(x.aria)), 'fixtures gratis tidak / belum_diketahui / null / BPJS-only: no tag, no row, nothing in aria');
ok(gx.hostile.every(x => x.tag === null && x.row === '' && !x.undef), 'fixtures hostile gratis statuses: no tag, no "undefined"');
ok(fx.tok.join() === 'true,false,false,true,false,true,true,true,true,true,true,true,false,false,false',
  `search: bpjs/jkn/kis match whole words only ("kis" never hits "kisaran"/"kisah", "jkn" not "jknmobile"); other short tokens prefix-match at word start ("psi" finds "psikolog", "ter" "terapi", "rs" "rsud" but not "kursus", "emb" not mid-word) (${fx.tok.join()})`);
const nopin = await page.$$eval('#listUnpinned .card', bs => bs.map(b => !!b.querySelector('.hrs--nopin .ic')));
ok(nopin.length > 0 && nopin.every(Boolean), `unpinned cards show the pin-off line instead of the hours line (SPEC §11.2, ${nopin.length})`);
const H = id => cards.find(c => c.id === id).hrs;
ok(/^Buka sekarang 08\.00–18\.00$/.test(H(cards[0].id)), `time-aware: Ego "Buka sekarang 08.00–18.00" (${H(cards[0].id)})`);
ok(/Buka nanti 15\.00–21\.00/.test(cards.find(c => /birru/.test(c.id) && /Buka nanti/.test(c.hrs))?.hrs || ''), 'time-aware: Al-Birru "Buka nanti 15.00–21.00"');
ok(/sudah tutup/.test(H(SG)), `time-aware: Sagraha closed earlier today (${H(SG)})`);
ok(/IGD 24 jam/.test(H(RSD)) && /sudah tutup/.test(H(RSD)), `time-aware: RSD Idaman "${H(RSD)}"`);
ok(cards.every(c => c.hrs.trim().length > 0), 'every card has an hours line with a clock icon');

// no orange / dashed "!" anywhere
const styleScan = await page.evaluate(() => {
  const css = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules].map(r => r.cssText); } catch { return []; } }).join('\n');
  const bangs = [...document.querySelectorAll('.leaflet-marker-pane *, #legendPop *, .card *, #detailBody *')].filter(e => e.children.length === 0 && e.textContent.trim() === '!').length;
  const dashed = [...document.querySelectorAll('.leaflet-marker-pane *, #legendPop *, .chips *, .cards *')].filter(e => getComputedStyle(e).borderStyle.includes('dashed')).length;
  return { orange: /orange|--color-warn|badge--warn/i.test(css), bangs, dashed };
});
ok(!styleScan.orange && styleScan.bangs === 0 && styleScan.dashed === 0, `no orange, dashed or "!" unchecked styling (${JSON.stringify(styleScan)})`);

// clusters
await page.evaluate(() => Peta.map.getMap().setZoom(11, { animate: false }));
await wait(page, 800);
const cl = await page.$$eval('.leaflet-marker-pane .teduh-cluster', els => els.map(e => ({ w: e.getBoundingClientRect().width, aria: e.getAttribute('aria-label'), badge: e.querySelector('.tc-unchecked')?.textContent || null,
  ring: getComputedStyle(e).borderTopColor })));
ok(cl.length > 0 && cl.every(c => Math.round(c.w) === 40 && c.ring === 'rgb(47, 111, 98)') && cl.some(c => c.badge) && cl.every(c => !c.badge || /belum dicek/.test(c.aria)),
  `clusters: 40px white disc, primary ring, grey count = belum dicek (${cl.length})`);
await page.evaluate(() => Peta.map.fit(Peta.map.pinnedIds()));
await wait(page, 600);

// legend popover (c01)
await page.click('#legendBtn'); await wait(page);
const lg = await page.evaluate(() => ({ open: !document.getElementById('legendPop').hidden, imgs: [...document.querySelectorAll('#legendPop img')].map(i => i.getAttribute('src')), text: document.getElementById('legendPop').textContent }));
ok(lg.open && lg.imgs.length === 5 && lg.imgs.filter(s => s.includes('belum-dicek')).length === 1 && /Keterangan/.test(lg.text) && /Belum dicek/.test(lg.text), 'legend popover: 4 category pins + hollow "Belum dicek" row');
await page.keyboard.press('Escape'); await wait(page);
ok(await page.locator('#legendPop').isHidden(), 'legend closes with Esc');

// hover linking
await page.hover(`.card[data-id="${TC}"]`); await wait(page, 200);
const hv = await page.evaluate(id => Peta.map.markerInfo(id).size[0], TC);
ok(hv > 36, `desktop: hovering a card enlarges its pin (${hv})`);
await page.mouse.move(700, 880);

// detail: RSD Idaman (d02)
await page.click(`.card[data-id="${RSD}"]`); await wait(page, 1200);
const d2 = await page.evaluate(id => ({ name: document.querySelector('.dname').textContent, back: document.getElementById('detailBack').offsetHeight > 0, pos: document.getElementById('detailPos').textContent,
  t1: document.querySelector('.today .t1')?.textContent, t2: document.querySelector('.today .t2')?.textContent, t3: document.querySelector('.today .t3')?.textContent,
  ctrl: document.getElementById('controls').offsetHeight, mapBack: document.getElementById('mapBack').offsetHeight,
  info: Peta.map.markerInfo(id), tags: [...document.querySelectorAll('.drow .tag')].map(t => t.textContent) }), RSD);
const d2b = await page.evaluate(() => { const r = document.querySelector('#detailBody .irow-bpjs'); return r && { chip: r.querySelector('.tag.bpjs')?.textContent, text: r.textContent, head: document.querySelector('.drow .tag.bpjs')?.textContent,
  announced: [...document.querySelectorAll('#detailBody .tag.bpjs')].filter(t => t.getAttribute('role') === 'img' && !t.closest('[aria-hidden="true"]') && t.getAttribute('aria-hidden') !== 'true').length }; });
ok(d2b && d2b.announced === 1, `detail: BPJS status announced once (header chip; the row copy is aria-hidden) (${d2b && d2b.announced})`);
ok(d2b && d2b.chip === 'BPJS · perlu rujukan' && d2b.head === d2b.chip && d2b.text.includes(byId[RSD].bpjs_info.catatan_display), `detail: BPJS chip in the header + visible BPJS row with catatan_display (${d2b && d2b.chip})`);
ok(d2b && !/catatan_internal/.test(d2b.text), 'detail BPJS row shows no internal note');
ok(d2.name === byId[RSD].name && d2.back && /^\d+ dari \d+$/.test(d2.pos) && d2.mapBack === 0 && d2.ctrl === 0, `desktop detail: "‹ Daftar" + "${d2.pos}", no map-back, search hidden`);
ok(d2.t1 === 'Hari ini, Sabtu · Poli sudah tutup' && d2.t2 === '07.45–11.00 WITA' && d2.t3 === 'IGD rumah sakit buka 24 jam', `today box "${d2.t1}" / "${d2.t2}" / "${d2.t3}"`);
ok(d2.info.zIndexOffset === 5000 && !d2.info.inCluster && d2.info.onMap && Math.round(d2.info.size[0]) === 47, `selected pin: 1.3×, zIndexOffset 5000, outside the cluster (${JSON.stringify(d2.info)})`);
ok(await page.locator('.teduh-ground').count() === 1, 'selected pin has a ground shadow');
await page.click('.wk'); await wait(page, 200);
const wk = await page.$$eval('#weekList > div', rs => rs.map(r => ({ t: r.textContent, now: r.classList.contains('now') })));
ok(wk.length === 7 && wk.filter(w => w.now).length === 1 && /Sabtu · hari ini/.test(wk.find(w => w.now).t) && /Tutup/.test(wk[6].t), 'Jadwal expands to 7 rows, today highlighted, Minggu "Tutup"');
ok(await page.locator('#detailBody .seclabel').first().textContent() === 'Layanan', 'LAYANAN section label');
await page.click('#detailBack'); await wait(page);
ok(await page.evaluate(() => document.body.dataset.mode) === 'list' && await page.evaluate(id => Peta.map.markerInfo(id).zIndexOffset, RSD) !== 5000, 'back to list deselects the pin');

// detail: TraitCare (verified)
await page.click(`.card[data-id="${TC}"]`); await wait(page, 1000);
const tc = await page.evaluate(() => ({ st: document.querySelector('#detailBody .st.ok')?.textContent, acts: [...document.querySelectorAll('.acts .act')].map(a => a.textContent.trim()),
  pri: document.querySelectorAll('.acts .act.pri').length, addr: [...document.querySelectorAll('.irow')].map(r => r.textContent).find(t => /Pandu/.test(t)), notice: !!document.querySelector('.notice'),
  rute: document.querySelector('.acts a[href*="destination="]')?.getAttribute('href') || '' }));
ok(tc.st === `Terverifikasi · ${dicek(byId[TC]._d.checked)}` && !tc.notice, 'TraitCare: "Terverifikasi · dicek Okt 2026", no notice');
ok(tc.acts.join('|') === 'Rute' && tc.pri === 1, `TraitCare actions ${tc.acts.join(' / ')} (no Telepon/WhatsApp: no owner-published number yet, consent policy)`);
ok(/destination=-3\./.test(tc.rute), 'Rute uses real lat,lng');
ok(/Jl\. Pandu, Banjarbaru/.test(tc.addr) && /Kelurahan berbeda antar sumber \(Guntung Manggis \/ Guntung Paikat\)/.test(tc.addr), 'TraitCare address: clean line + Indonesian conflict sub-line');
await page.click('#detailBack'); await wait(page);

// detail: Sagraha (unchecked, 2 numbers)
await page.click(`.card[data-id="${SG}"]`); await wait(page, 1000);
const sg = await page.evaluate(() => ({ nc: document.querySelector('#detailBody .ncchip')?.textContent, ok: !!document.querySelector('#detailBody .st.ok'),
  notice: document.querySelector('.notice')?.textContent || '', acts: [...document.querySelectorAll('.acts .act')].map(a => a.textContent.trim()), t1: document.querySelector('.today .t1')?.textContent }));
const sgb = await page.evaluate(() => { const h = document.querySelector('.drow .tag.bpjs'), nc = document.querySelector('#detailBody .ncchip'), r = document.querySelector('#detailBody .irow-bpjs');
  return { text: h?.textContent, aria: h?.getAttribute('aria-label'), bg: h ? getComputedStyle(h).backgroundColor : '', ncbg: nc ? getComputedStyle(nc).backgroundColor : 'x', row: r?.textContent || '' }; });
ok(sgb.text === 'BPJS belum diketahui' && sgb.aria === 'Status BPJS belum diketahui' && sgb.bg === sgb.ncbg && sgb.row.includes(byId[SG].bpjs_info.catatan_display), `detail (unknown BPJS): grey "BPJS belum diketahui" chip, same fill as "Belum dicek", note row (${sgb.text})`);
ok(!/tidak (terima|menerima) bpjs|tanpa bpjs/i.test(sgb.text + sgb.aria), 'detail (unknown BPJS): never worded as "tidak"');
ok(sg.nc === 'Belum dicek' && !sg.ok && /Info dari sumber publik, mohon konfirmasi via telepon\./.test(sg.notice), 'Sagraha: grey chip + notice "Info dari sumber publik, mohon konfirmasi via telepon."');
ok(sg.acts.join('|') === 'Rute', `Sagraha actions ${sg.acts.join(' / ')} (numbers removed: no owner-published source)`);
ok(sg.t1 === 'Hari ini, Sabtu · Sudah tutup', `Sagraha today "${sg.t1}"`);
await page.click('#detailBack'); await wait(page);

// detail: Birru Care (phone + WhatsApp, both from the owner's site)
const BC = 'birru-care-banjarbaru';
await page.click(`.card[data-id="${BC}"]`); await wait(page, 1000);
const bcare = await page.evaluate(() => ({ acts: [...document.querySelectorAll('.acts .act')].map(a => a.textContent.trim()), pri: document.querySelectorAll('.acts .act.pri').length,
  tel: document.querySelector('.acts a[href^="tel:"]')?.getAttribute('href') }));
ok(bcare.acts.slice(0, 2).join('|') === 'Telepon|WhatsApp' && bcare.pri === 1 && bcare.tel === 'tel:+6285342881997', `Birru Care actions ${bcare.acts.join(' / ')} (Telepon filled, ${bcare.tel})`);
await page.click('#detailBack'); await wait(page);

// phone chooser: no record has two conflicting owner-published numbers now, so inject example
// entries (not real numbers) into Sagraha in this page only.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const cp = await ctx.newPage();
  await cp.route('**/data/places.json', async r => {
    const body = JSON.parse(await (await r.fetch()).text());
    const sgp = body.places.find(x => x.id === SG);
    sgp._d.phones = [['Contoh A', '+620000000001'], ['Contoh B', '+620000000002']].map(([source, tel]) =>
      ({ label: 'phone', display: tel, tel, mobile: false, wa: false, conflict: true, source }));
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await cp.goto(base + 'index.html' + NOW); await cp.waitForSelector('body[data-ready="1"]'); await wait(cp, 500);
  await cp.click(`.card[data-id="${SG}"]`); await wait(cp, 1000);
  const ca = await cp.evaluate(() => [...document.querySelectorAll('.acts .act')].map(a => a.textContent.trim()));
  ok(ca[0] === 'Telepon · 2 nomor', `two conflicting numbers -> chooser button (${ca.join(' / ')})`);
  await cp.click('.acts [data-act="phones"]'); await wait(cp);
  const ph = await cp.$$eval('#phoneList .hl', hs => hs.map(h => h.textContent));
  ok(ph.length === 2 && ph.every(t => /Sumber: /.test(t)), `phone chooser lists 2 numbers with sources (${ph.join(' | ')})`);
  await cp.keyboard.press('Escape'); await wait(cp);
  ok(await cp.locator('#phoneModal').isHidden(), 'phone chooser closes with Esc');
  await ctx.close();
}

// unpinned detail
const un = approxOnly.find(p => p.approx_coords) || approxOnly[0];
await page.click(`.card[data-id="${un.id}"]`); await wait(page, 500);
const ud = await page.evaluate(() => ({ text: document.getElementById('detailBody').textContent, rute: document.querySelectorAll('.acts a[href*="/maps/dir/"]').length }));
ok(/Tanpa titik di peta/.test(ud.text) && ud.rute === 0, `unpinned detail (${un.id}): "Tanpa titik di peta", Rute hidden`);
const wa = await page.$$eval('#detailBody a[href^="https://wa.me/"]', as => as.map(a => a.href));
ok(wa.every(h => /^https:\/\/wa\.me\/62\d{8,13}$/.test(h)), 'WA links normalized');
await page.click('#detailBack'); await wait(page);

// filters (m04) + empty (m07)
await page.click('.chip[data-t="ok"]'); await page.click('.chip[data-t="today"]'); await page.click('.chip[data-group="tumbuh-kembang-anak"]'); await wait(page, 500);
const f4 = await page.evaluate(() => ({ h1: document.getElementById('sh1').textContent, h2: document.getElementById('sh2').textContent, clear: !document.getElementById('clearFilters').hidden,
  ids: [...document.querySelectorAll('.card')].map(c => c.dataset.id), shown: Peta.map.shownCount(), first: document.querySelector('#chips .chip[data-group]')?.dataset.group,
  pressed: [...document.querySelectorAll('#chips .chip[aria-pressed="true"]')].length }));
ok(f4.h1 === '3 layanan cocok' && f4.h2 === 'Terverifikasi · Buka hari ini · Tumbuh kembang' && f4.clear, `filter header "${f4.h1}" / "${f4.h2}" + Hapus filter`);
ok(f4.ids.length === 3 && f4.shown === 3 && f4.first === 'tumbuh-kembang-anak' && f4.pressed === 3, `filter list+map 3 results, active chip pinned first, aria-pressed (${f4.ids.join(', ')})`);
await page.click('#clearFilters'); await page.click('.chip[data-t="ok"]'); await page.click('.chip[data-group="psikologi"]'); await wait(page, 500);
const e7 = await page.evaluate(() => ({ h1: document.getElementById('sh1').textContent, text: document.getElementById('empty').textContent, btns: [...document.querySelectorAll('#empty .btn')].map(b => b.textContent), note: !document.getElementById('mapNote').hidden }));
ok(e7.h1 === '0 layanan cocok' && /Belum ada biro tes psikologi yang terverifikasi\. Ada 1 tempat yang belum dicek\./.test(e7.text), 'empty (filter): sentence with live unchecked count');
ok(e7.btns.join('|') === 'Hapus filter|Tampilkan 1 yang belum dicek' && /Tes IQ juga ada di tempat lain · cari “tes iq” \(\d+\)/.test(e7.text) && e7.note, 'empty (filter): two buttons, cross-suggestion, map chip');
await page.click('#empty [data-act="showun"]'); await wait(page);
ok(await page.locator('.card').count() === 1 && !(await page.locator('.chip[data-t="ok"]').getAttribute('aria-pressed') === 'true'), '"Tampilkan 1 yang belum dicek" drops the verified filter');
await page.click('#clearFilters'); await wait(page);

// "Terima BPJS" filter = ya + sebagian; unknown places are left out but never called "tidak"
await page.click('.chip[data-t="bpjs"]'); await wait(page, 500);
const fb = await page.evaluate(() => ({ h1: document.getElementById('sh1').textContent, h2: document.getElementById('sh2').textContent, ids: [...document.querySelectorAll('.card')].map(c => c.dataset.id),
  pressed: document.querySelector('.chip[data-t="bpjs"]').getAttribute('aria-pressed'), note: document.getElementById('bpjsNote').hidden ? '' : document.getElementById('bpjsNote').textContent, shown: Peta.map.shownCount() }));
const nUnk = bStat('belum_diketahui').length;
ok(fb.h1 === `${accepts.length} layanan cocok` && fb.h2 === 'Terima BPJS' && fb.pressed === 'true', `"Terima BPJS": header "${fb.h1}" / "${fb.h2}", aria-pressed`);
ok(fb.ids.length === accepts.length && accepts.every(p => fb.ids.includes(p.id)) && fb.shown === accepts.filter(p => p._d.pin).length, `"Terima BPJS" list+map = ya + sebagian (${fb.ids.length} cards, ${fb.shown} pins)`);
ok(fb.note.includes(`Status BPJS ${nUnk} tempat lain belum diketahui`) && !/tidak (terima|menerima) bpjs/i.test(fb.note), `filter note counts unknown places as unknown, not "tidak" ("${fb.note}")`);
await page.click('.chip[data-group="psikologi"]'); await wait(page, 500);
const eb = await page.evaluate(() => document.getElementById('empty').textContent);
ok(/Belum ada biro tes psikologi yang tercatat terima BPJS\./.test(eb) && !/tidak (terima|menerima) bpjs/i.test(eb), 'empty (BPJS filter): "…yang tercatat terima BPJS", never "tidak terima"');
await page.click('#clearFilters'); await wait(page, 400);
ok(await page.locator('.chip[data-t="bpjs"]').getAttribute('aria-pressed') === 'false' && await page.locator('.card').count() === data.length && await page.locator('#bpjsNote').isHidden(), 'Hapus filter clears "Terima BPJS"');
const tidakAll = await page.evaluate(() => [...document.querySelectorAll('[aria-label], .tag, #empty, #bpjsNote, #sh2')].map(e => (e.getAttribute('aria-label') || '') + ' ' + e.textContent).filter(t => /tidak (terima|menerima) bpjs/i.test(t)).length);
ok(tidakAll === 0 || bStat('tidak').length > 0, `no "tidak terima BPJS" text anywhere in the list (${tidakAll}; source-confirmed "tidak": ${bStat('tidak').length})`);

// detail gratis rows (SCHEMA v5): bersyarat shows syarat_display; perlu_cek_ulang shows a quiet note
for (const g of [...gStat('bersyarat'), ...gStat('ya')].slice(0, 6)) {
  await page.click(`.card[data-id="${g.id}"]`); await wait(page, 700);
  const gr = await page.evaluate(() => { const r = document.querySelector('#detailBody .irow-gratis'); return { head: document.querySelector('.drow .tag-gratis')?.textContent || null, row: r?.textContent || '', recheck: r?.querySelector('.recheck')?.textContent || null,
    recheckColor: r?.querySelector('.recheck') ? getComputedStyle(r.querySelector('.recheck')).color : '' }; });
  ok(gr.head === gLabel(g) && gr.row.includes(g.biaya_gratis.syarat_display) && (gr.recheck === 'perlu dicek ulang') === (g.biaya_gratis.perlu_cek_ulang === true),
    `detail ${g.id}: "${gr.head}" + syarat_display${gr.recheck ? ' + "perlu dicek ulang"' : ''}`);
  await page.click('#detailBack'); await wait(page, 400);
}
{ // Puspaga Provinsi regression: no gratis tag or row in the detail either, and no "gratis" claim in its BPJS note
  await page.click(`.card[data-id="${PUSPAGA}"]`); await wait(page, 700);
  const pg = await page.evaluate(() => ({ tag: document.querySelector('#detailBody .tag-gratis, .drow .tag-gratis')?.textContent || null, row: !!document.querySelector('#detailBody .irow-gratis'),
    text: document.querySelector('#detailBody')?.textContent || '' }));
  ok(pg.tag === null && !pg.row && !/(?<!tidak menyebut )gratis/i.test(pg.text), `detail ${PUSPAGA}: no gratis tag, no gratis row, no gratis claim` + (pg.tag || pg.row || /gratis/i.test(pg.text) ? ` [${JSON.stringify({tag: pg.tag, row: pg.row, m: (pg.text.match(/.{0,60}gratis.{0,40}/i) || [""])[0]})}]` : ""));
  await page.click('#detailBack'); await wait(page, 400);
}

// search (d03 empty + results)
await page.fill('#q', 'terapi wicara'); await wait(page, 500);
const sr = await page.evaluate(() => ({ h1: document.getElementById('sh1').textContent, marks: document.querySelectorAll('.card mark').length }));
ok(sr.h1 === '9 hasil' && sr.marks > 0, `search "terapi wicara": ${sr.h1}, matches highlighted (${sr.marks} marks)`);
await page.fill('#q', 'bahasa isyarat'); await wait(page, 500);
const e3 = await page.evaluate(() => ({ h1: document.getElementById('sh1').textContent, h2: document.getElementById('sh2').textContent, text: document.getElementById('empty').textContent,
  broader: [...document.querySelectorAll('#empty .bchip')].map(b => b.textContent), note: !document.getElementById('mapNote').hidden, back: getComputedStyle(document.getElementById('qBack')).display }));
ok(e3.h1 === '0 hasil' && e3.h2 === 'Semua kategori · nama, layanan, kelurahan' && /Tidak ada hasil untuk “bahasa isyarat”/.test(e3.text), 'empty (search): "0 hasil" header + message');
ok(e3.broader.length >= 2 && e3.broader.every(b => /· \d+$/.test(b)) && /Hapus pencarian/.test(e3.text) && e3.note && e3.back !== 'none', `empty (search): broader chips with live counts (${e3.broader.join(', ')}), map chip, ‹ back icon`);
await page.click('#empty .bchip'); await wait(page, 500);
ok(+/^(\d+)/.exec(await page.locator('#sh1').textContent())[1] > 0, 'broader chip runs that search');
await page.fill('#q', 'bpjs'); await wait(page, 400);
const nb = await page.locator('.card').count();
ok(nb === accepts.length, `search "bpjs" finds the places that take BPJS (${nb})`);
await page.fill('#q', 'jkn'); await wait(page, 400);
ok(await page.locator('.card').count() === accepts.length, 'search "jkn" finds the same places (SCHEMA v4 search_terms)');
await page.fill('#q', 'kis'); await wait(page, 400);
ok(await page.locator('.card').count() === accepts.length, 'search "kis" finds the same places (whole word only)');
await page.click('#qClear'); await wait(page, 400);

// emergency modal (m08) + focus trap
await page.click('#emgRow'); await wait(page);
const em = await page.evaluate(() => ({ title: document.getElementById('emgTitle').textContent, sub: document.getElementById('emgSub').textContent,
  names: [...document.querySelectorAll('#hotlines .hl .n')].map(n => n.textContent), big: [...document.querySelectorAll('#hotlines .hbtn.big')].map(b => b.getAttribute('href')),
  hrefs: [...document.querySelectorAll('#hotlines a')].map(a => a.getAttribute('href')), line: document.querySelector('.hline')?.textContent || '',
  qz: +getComputedStyle(document.getElementById('quickExit')).zIndex, mz: +getComputedStyle(document.getElementById('emgModal')).zIndex,
  top: (() => { const r = document.getElementById('quickExit').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('#quickExit') != null; })() }));
ok(em.title === 'Bantuan darurat' && /^Gratis · nomor resmi · dicek \w+ \d{4}$/.test(em.sub), `modal header "${em.title}" / "${em.sub}"`);
ok(/^112 /.test(em.names[0]) && /^SAPA 129/.test(em.names[1]) && /^Healing119/.test(em.names[2]) && em.big.length === 1 && em.big[0] === 'tel:112', `hotlines ordered 112 → SAPA 129 → Healing119, only 112 filled (${em.names.join(' | ')})`);
ok(em.hrefs.includes('tel:129') && em.hrefs.some(h => /^https:\/\/wa\.me\/62811/.test(h)) && em.hrefs.includes('tel:119') && /Ambulans PSC 119/.test(em.line) && /Polres/.test(em.line), 'SAPA call + WhatsApp, Healing119, PSC/Polres line');
ok(em.qz > em.mz && em.top, `Keluar cepat stays above the modal (z ${em.qz} > ${em.mz}) and clickable`);
const focusIn = [];
for (let i = 0; i < 9; i++) { await page.keyboard.press('Tab'); focusIn.push(await page.evaluate(() => !!document.activeElement.closest('#emgModal .modal-card'))); }
ok(focusIn.every(Boolean), 'emergency modal traps focus');
await page.keyboard.press('Escape'); await wait(page);
ok(await page.locator('#emgModal').isHidden() && await page.evaluate(() => document.activeElement.id) === 'emgRow', 'modal closes with Esc and returns focus to the Darurat row');

// privacy: no storage, no history writes
const priv = await page.evaluate(() => ({ writes: window.__writes, ls: localStorage.length, ss: sessionStorage.length, hash: location.hash, hl: history.length }));
ok(priv.writes.length === 0 && priv.ls === 0 && priv.ss === 0 && priv.hash === '', `no storage/history writes (${JSON.stringify(priv)})`);
ok(await page.locator('#liveCount[aria-live="polite"]').count() === 1, 'result count is announced (aria-live)');
ok(D.errors.length === 0, 'no JS errors on desktop' + (D.errors.length ? ': ' + D.errors.join(' | ') : ''));
await D.ctx.close();

// ================= mobile =================
const M = await open(base + 'index.html' + NOW, { width: 390, height: 844 }, true);
const mp = M.page;
const sheetH = () => mp.evaluate(() => Math.round(document.getElementById('sheet').getBoundingClientRect().height));
ok(await sheetH() === 288, `mobile: launches at peek 288px (${await sheetH()})`);
const mt = await mp.evaluate(() => {
  const r = s => document.querySelector(s).getBoundingClientRect();
  return { top: r('#toprow').top, search: r('#searchForm').top, searchH: r('#searchForm').height, chips: r('#chips .chipsin').top, chipH: r('#chips .chip').height,
    fab: r('#locateBtn'), leg: r('#legendBtn'), sheetTop: r('#sheet').top, attr: r('.leaflet-control-attribution'), emg: r('#emgRow'),
    h1: document.getElementById('sh1').textContent, h2: document.getElementById('sh2').textContent, sort: document.getElementById('sortLabel').textContent,
    first: document.querySelector('.card .cname').textContent, legendText: getComputedStyle(document.querySelector('#legendBtn .lb-t')).display };
});
ok(mt.top === 4 && mt.search === 52 && mt.searchH === 48 && mt.chips === 108 && mt.chipH === 36, `mobile: top row 4, search 52 (48 tall), chips 108 (36 tall) (${mt.top}/${mt.search}/${mt.chips})`);
ok(Math.round(mt.sheetTop - mt.fab.bottom) === 12 && Math.round(mt.fab.top - mt.leg.bottom) === 8 && 390 - mt.fab.right === 12 && mt.legendText === 'none', 'mobile: ⓘ and locate FABs in the right gutter, 12 above the sheet, 8 apart');
ok(Math.round(mt.sheetTop - mt.attr.bottom) === 4 && mt.attr.left < 50, 'mobile: attribution bottom-left, 4px above the sheet');
ok(mt.emg.bottom <= 844 && mt.emg.height >= 56, 'mobile: Darurat row pinned at the sheet bottom');
ok(mt.h1 === `${data.length} layanan` && mt.h2 === 'Banjarbaru & sekitar · buka hari ini dulu' && mt.sort === 'Urutkan', `mobile header "${mt.h1}" / "${mt.h2}" + Urutkan`);
ok(mt.first.startsWith('Ego Psychology'), 'mobile: Ego Psychology first');
// sheet: tap grab cycles; header tap → half
await mp.click('#grabBtn'); await wait(mp, 400);
ok(await sheetH() === Math.round(844 * 0.55), 'mobile: grab tap peek → half (55%)');
await mp.click('#grabBtn'); await wait(mp, 400);
const fullTop = await mp.evaluate(() => [document.getElementById('sheet').getBoundingClientRect().top, document.getElementById('chips').getBoundingClientRect().bottom]);
ok(Math.abs(fullTop[0] - fullTop[1]) < 2, `mobile: full list stops right below the chip row (${Math.round(fullTop[0])} / ${Math.round(fullTop[1])})`);
ok(await mp.locator('#grabBtn').getAttribute('aria-label') === 'Perkecil daftar', 'grab button label switches to "Perkecil daftar" at full');
await mp.click('#grabBtn'); await wait(mp, 400);
// drag the header down to peek
const sb = await mp.locator('#shead').boundingBox();
await mp.mouse.move(sb.x + 30, sb.y + 10); await mp.mouse.down(); await mp.mouse.move(sb.x + 30, sb.y + 200, { steps: 8 }); await mp.mouse.up(); await wait(mp, 400);
ok(await sheetH() === 288, 'mobile: dragging the header snaps back to peek');

// search mode (m03)
await mp.click('#q'); await mp.fill('#q', 'terapi wicara'); await wait(mp, 500);
const s3 = await mp.evaluate(() => ({ mode: document.body.dataset.search, chips: document.getElementById('chips').offsetHeight, extra: !document.getElementById('searchExtra').hidden,
  sug: [...document.querySelectorAll('#suggest [data-q]')].map(b => b.textContent), h1: document.getElementById('sh1').textContent, h2: document.getElementById('sh2').textContent,
  peta: !document.getElementById('toMap').hidden, state: document.getElementById('sheet').dataset.state, back: getComputedStyle(document.getElementById('qBack')).display,
  match: document.querySelector('.card .crow--match')?.textContent }));
ok(s3.mode === '1' && s3.chips === 0 && s3.extra && s3.back !== 'none' && s3.state === 'full', 'mobile search mode: ‹ back, chips hidden, suggestions shown, sheet full');
ok(s3.sug.join('|') === 'Tes IQ|Psikolog anak|Konseling', 'suggestions "Tes IQ · Psikolog anak · Konseling"');
ok(s3.h1 === '9 hasil untuk “terapi wicara”' && s3.h2 === 'Buka hari ini dulu · cari nama, layanan, kelurahan' && s3.peta, `search header "${s3.h1}" + Peta`);
ok(/terapi wicara/i.test(s3.match || ''), `match row shows why it matched ("${s3.match}")`);
await mp.press('#q', 'Enter'); await wait(mp, 400);
await mp.click('#q'); await wait(mp, 300);
const rec = await mp.evaluate(() => ({ items: [...document.querySelectorAll('#recent .schip-b')].map(b => b.textContent), note: document.querySelector('.sx-note').textContent, ls: localStorage.length + sessionStorage.length, w: window.__writes }));
ok(rec.items[0] === 'terapi wicara' && rec.note === 'hanya sesi ini' && rec.ls === 0 && rec.w.length === 0, 'recent searches: in memory only ("hanya sesi ini"), nothing stored');
await mp.click('#qBack'); await wait(mp, 400);
ok(await mp.evaluate(() => document.body.dataset.search) === '0' && await mp.inputValue('#q') === '', 'search ‹ back clears and leaves search mode');

// detail (m05): map-back only, pin visible above the sheet
await mp.click('#grabBtn'); await wait(mp, 400);
await mp.click(`.card[data-id="${TC}"]`); await wait(mp, 1500);
const vis = await mp.evaluate(() => {
  const pin = document.querySelector('.teduh-pin.is-selected')?.getBoundingClientRect();
  const sheet = document.getElementById('sheet').getBoundingClientRect();
  const top = document.getElementById('toprow').getBoundingClientRect();
  return pin && { pinTop: Math.round(pin.top), pinBottom: Math.round(pin.bottom), sheetTop: Math.round(sheet.top), topBottom: Math.round(top.bottom), mode: document.body.dataset.mode,
    mapBack: document.getElementById('mapBack').offsetHeight, dback: document.getElementById('detailBack').offsetHeight, state: document.getElementById('sheet').dataset.state };
});
ok(vis && vis.mode === 'detail' && vis.state === 'half' && vis.pinBottom < vis.sheetTop && vis.pinTop > vis.topBottom, `mobile detail at half, selected pin visible between top row and sheet ${JSON.stringify(vis)}`);
ok(vis && vis.mapBack === 40 && vis.dback === 0, 'mobile detail: only the map-back button (no "‹ Daftar")');
await mp.click('#mapBack'); await wait(mp, 400);
ok(await mp.evaluate(() => document.body.dataset.mode) === 'list' && await sheetH() === 288, 'mobile: map-back returns to the list at peek');
ok(M.bad.length === 0, 'mobile: no failed requests' + (M.bad.length ? ': ' + M.bad.join(' | ') : ''));
ok(M.errors.length === 0, 'no JS errors on mobile' + (M.errors.length ? ': ' + M.errors.join(' | ') : ''));
// touch targets
const small = await mp.evaluate(() => [...document.querySelectorAll('#toprow button, #toprow a, .chip, #locateBtn, #legendBtn, .card, #emgRow, #sortWrap')]
  .filter(e => e.offsetParent).map(e => { const r = e.getBoundingClientRect(); const a = getComputedStyle(e, '::after'); const ext = a.content !== 'none' ? 8 : 0; return { id: e.id || e.className, h: r.height + ext }; })
  .filter(x => x.h < 44));
ok(small.length === 0, `mobile hit areas ≥ 44px (${JSON.stringify(small)})`);
// quick exit (Esc ×3)
await mp.route('https://www.google.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
await mp.keyboard.press('Escape'); await mp.keyboard.press('Escape'); await mp.keyboard.press('Escape');
await wait(mp, 800);
ok(mp.url().startsWith('https://www.google.com/'), `Keluar cepat via Esc ×3 → ${mp.url()}`);
await M.ctx.close();
// ================= touch gestures on the sheet (real touch events via CDP, not mouse) =================
// The live bug (31 Oct 2026): `touch-action: pan-y` on the sheet let the browser own every vertical swipe,
// so it sent pointercancel on the first move and the sheet never followed the finger.
{
  const T = await open(base + 'index.html' + NOW, { width: 390, height: 844 }, true);
  const tp = T.page;
  const cdp = await T.ctx.newCDPSession(tp);
  await tp.evaluate(() => { window.__pc = 0; addEventListener('pointercancel', () => window.__pc++, true); });
  const S = () => tp.evaluate(() => { const s = document.getElementById('sheet'), b = s.querySelector('.view:not([hidden]) .sbody');
    return { mode: document.body.dataset.mode, state: s.dataset.state, top: Math.round(s.getBoundingClientRect().top), h: Math.round(s.getBoundingClientRect().height), scroll: b ? Math.round(b.scrollTop) : -1 }; });
  // slow swipe (< 0.5 px/ms, so it snaps to the nearest point, not a fling); returns the sheet top halfway through
  async function swipe(y0, y1, x = 195, ms = 800, steps = 20) {
    let mid = null;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
    for (let i = 1; i <= steps; i++) {
      await tp.waitForTimeout(ms / steps);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * i / steps }] });
      if (i === steps / 2) mid = (await S()).top;
    }
    await tp.waitForTimeout(50);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await wait(tp, 450);
    return mid;
  }
  const ta = await tp.evaluate(() => ({ sheet: getComputedStyle(document.getElementById('sheet')).touchAction, grab: getComputedStyle(document.getElementById('grabBtn')).touchAction }));
  ok(ta.sheet === 'none' && ta.grab === 'none', `touch: sheet and handle own vertical drags (touch-action ${JSON.stringify(ta)})`);
  let s0 = await S(), mid;
  mid = await swipe(s0.top + 8, s0.top - 176);
  let s1 = await S();
  ok(mid < s0.top - 60 && s1.state === 'half', `touch: dragging the handle up follows the finger (mid top ${mid} < ${s0.top}) and snaps peek → half (${s1.state})`);
  s0 = s1; mid = await swipe(s0.top + 30, s0.top - 200);
  s1 = await S();
  ok(mid < s0.top - 60 && s1.state === 'full', `touch: dragging the list header up: half → full (${s1.state}, top ${s1.top})`);
  const bodyY = s1.top + 360;
  await swipe(bodyY, bodyY - 250);
  s1 = await S();
  ok(s1.state === 'full' && s1.scroll > 100, `touch: at full the list scrolls with a swipe up (scrollTop ${s1.scroll}, ${s1.state})`);
  await swipe(bodyY - 100, bodyY + 50);
  let s2 = await S();
  ok(s2.state === 'full' && s2.scroll < s1.scroll, `touch: at full and scrolled, a swipe down scrolls the list back (${s1.scroll} → ${s2.scroll}), sheet stays full`);
  await tp.evaluate(() => { document.getElementById('listScroll').scrollTop = 0; }); await wait(tp, 100);
  await swipe(bodyY, bodyY + 220);
  s2 = await S();
  ok(s2.state !== 'full' && s2.top > s1.top + 100, `touch: at scrollTop 0, pulling the list down drags the sheet (full → ${s2.state})`);
  mid = await swipe(s2.top + 8, s2.top + 200);
  s2 = await S();
  ok(s2.state === 'peek' && s2.mode === 'list', `touch: dragging the handle down snaps to peek (${s2.state})`);
  await tp.tap('#grabBtn'); await wait(tp, 400); const g1 = (await S()).state;
  await tp.tap('#grabBtn'); await wait(tp, 400); const g2 = (await S()).state;
  await tp.tap('#grabBtn'); await wait(tp, 400); const g3 = (await S()).state;
  ok([g1, g2, g3].join('|') === 'half|full|half', `touch: tapping the handle cycles peek → half → full → half (${[g1, g2, g3].join(' → ')})`);
  // detail
  await tp.tap(`.card[data-id="${SG}"]`); await wait(tp, 1200);
  s0 = await S();
  ok(s0.mode === 'detail' && s0.state === 'half', `touch: detail opens at half (${s0.mode}/${s0.state})`);
  mid = await swipe(s0.top + 8, s0.top + 176);
  s1 = await S();
  ok(mid > s0.top + 60 && s1.mode === 'detail' && s1.state === 'peek', `touch: detail handle drag down follows the finger (mid ${mid}) and snaps half → peek (${s1.mode}/${s1.state})`);
  mid = await swipe(s1.top + 30, s1.top - 400, 195, 1000, 20);
  s1 = await S();
  ok(s1.mode === 'detail' && s1.state === 'full', `touch: detail header drag up to full (${s1.state}, top ${s1.top})`);
  const dy = s1.top + 300;
  await swipe(dy, dy + 250);
  s2 = await S();
  ok(s2.mode === 'detail' && s2.state !== 'full', `touch: detail at full + scrollTop 0, pulling the content down drags the sheet (${s2.state})`);
  if (s2.state === 'half') { await swipe(s2.top + 8, s2.top + 176); s2 = await S(); }
  ok(s2.mode === 'detail' && s2.state === 'peek', `touch: detail reaches peek (${s2.state})`);
  await swipe(s2.top + 8, s2.top + 160);
  s2 = await S();
  ok(s2.mode === 'list' && s2.state === 'peek', `touch: dragging down from peek in the detail closes it, back to the list at peek (${s2.mode}/${s2.state})`);
  await tp.tap(`.card[data-id="${SG}"]`); await wait(tp, 1200);
  await tp.tap('#mapBack'); await wait(tp, 500);
  s2 = await S();
  ok(s2.mode === 'list' && s2.state === 'peek', `touch: the map back button still closes the detail (${s2.mode}/${s2.state})`);
  ok(T.errors.length === 0, 'touch: no JS errors' + (T.errors.length ? ': ' + T.errors.join(' | ') : ''));
  await T.ctx.close();
}
// quick exit (one tap, history replaced)
{
  const Q = await open(base + 'index.html' + NOW, { width: 390, height: 844 }, true);
  await Q.page.route('https://www.google.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
  const hl = await Q.page.evaluate(() => history.length);
  await Q.page.click('#quickExit'); await wait(Q.page, 800);
  ok(Q.page.url().startsWith('https://www.google.com/') && await Q.page.evaluate(() => history.length) === hl, 'Keluar cepat: one tap, replaces the history entry');
  await Q.ctx.close();
}
// reduced motion
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, reducedMotion: 'reduce' });
  const p = await ctx.newPage(); await p.goto(base + 'index.html' + NOW); await p.waitForSelector('body[data-ready="1"]');
  ok(await p.evaluate(() => getComputedStyle(document.getElementById('sheet')).transitionDuration) === '0s', 'prefers-reduced-motion: sheet transition off');
  await ctx.close();
}

// ================= deep link + malformed hash =================
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  // a) a valid deep link still opens the place detail
  await p.goto(base + 'index.html' + NOW + '#' + RSD);
  await p.waitForSelector('body[data-ready="1"]');
  await wait(p, 500);
  const dl = await p.evaluate(() => ({ mode: document.body.dataset.mode, name: document.querySelector('.dname')?.textContent }));
  ok(dl.mode === 'detail' && dl.name === (byId[RSD].name_display || byId[RSD].name), `deep link #${RSD} opens the detail (${dl.mode} / ${dl.name})`);
  // b) a malformed %-escape in the hash must not turn the loaded page into the data-error state
  await p.goto(base + 'index.html' + NOW + '#%E0%A4%A');
  await p.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await wait(p, 300);
  const mh = await p.evaluate(() => ({ ready: document.body.dataset.ready, err: !document.getElementById('dataError').hidden, cards: document.querySelectorAll('.card').length }));
  ok(mh.ready === '1' && !mh.err && mh.cards === data.length && errs.length === 0, `malformed hash (#%E0%A4%A) still loads the list (${JSON.stringify(mh)})`);
  await ctx.close();
}

// ================= file:// fallback =================
const F = await open('file://' + path.join(root, 'index.html'), { width: 1280, height: 800 });
const fv = await F.page.evaluate(() => ({ via: window.__PETA_STATE__.via, pins: Peta.map.pinnedCount(), font: document.fonts.check('600 17px "Plus Jakarta Sans"'), img: [...document.querySelectorAll('.teduh-pin')].every(i => i.naturalWidth > 0) }));
ok(fv.via === 'file-fallback' && fv.pins === shouldPin.length && fv.font && fv.img, `file:// works via data.js fallback (${JSON.stringify(fv)})`);
await F.ctx.close();

ok(tileLog.length > 0 && tileSeen.length === tileLog.length, `no request reached a public tile server: ${tileSeen.length} tile-host requests, all ${tileLog.length} answered by the local stub`);
await browser.close();
console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL CHECKS PASSED');
process.exit(fails.length ? 1 : 0);
