// Prueba de punta a punta de MyBike con servicios simulados (Strava, Gemini, BRouter, OpenRouteService…).
// Uso: npm test  (o node tests/e2e.cjs). Sale con error si algo falla. VERBOSE=1 enseña lo que ve en cada paso.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] ?? 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
const hav = (a, b) => { const R = 6371, r = d => d * Math.PI / 180; const dl = r(b[1] - a[1]), dn = r(b[0] - a[0]);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a[1])) * Math.cos(r(b[1])) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
function line(points) {
  const c = [];
  for (let i = 0; i < points.length - 1; i++) {
    const n = Math.max(2, Math.ceil(hav(points[i], points[i + 1]) / 0.15));
    for (let k = 0; k < n; k++) { const t = k / n; const lon = points[i][0] + (points[i + 1][0] - points[i][0]) * t, lat = points[i][1] + (points[i + 1][1] - points[i][1]) * t;
      c.push([+lon.toFixed(5), +lat.toFixed(5), Math.round(40 + 25 * Math.sin(c.length / 60))]); }
  }
  c.push([...points.at(-1), 40]);
  let km = 0; for (let i = 1; i < c.length; i++) km += hav(c[i - 1], c[i]);
  return { c, km };
}
const ago = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const out = { errors: [], log: [] };
const L = (...a) => { out.log.push(a.join(' ')); if (process.env.VERBOSE) console.log(...a); };
const expect = (ok, what) => { if (!ok) throw new Error('esperaba: ' + what); };
const EXPECTED = /Failed to load resource|Failed to fetch|ERR_FAILED|ERR_NAME|net::/;

(async () => {
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const BASE = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-ES', timezoneId: 'Europe/Madrid', acceptDownloads: true });
  const page = await ctx.newPage(); page.setDefaultTimeout(5000);
  page.on('pageerror', e => { out.errors.push('pageerror: ' + e.message); L('!! pageerror', e.message); });
  page.on('console', m => { if (m.type() === 'error' && !EXPECTED.test(m.text())) { out.errors.push('console: ' + m.text()); L('!! console', m.text()); } });
  page.on('dialog', d => { L('   [dialog]', d.message().slice(0, 150)); d.accept(); });

  let gem = { mode: 'ok' };
  global.setGem = g => { gem = g; };
  await ctx.route(/tiles\.openfreemap\.org/, r => r.abort());
  await ctx.route(/nominatim/, r => r.fulfill({ json: [{ lon: '2.1734', lat: '41.3851' }] }));
  await ctx.route(/overpass-api/, r => r.fulfill({ json: { elements: [] } }));
  await ctx.route(/api\.heigit\.org/, async r => {
    const b = JSON.parse(r.request().postData()); const { c, km } = line(b.coordinates);
    r.fulfill({ json: { features: [{ geometry: { coordinates: c }, properties: { summary: { distance: km * 1000 }, ascent: 300, extras: { waytype: { values: [[0, c.length - 1, 2]] } } } }] } });
  });
  await ctx.route(/brouter\.de/, async r => {
    const u = new URL(r.request().url()); const pts = u.searchParams.get('lonlats').split('|').map(p => p.split(',').map(Number));
    const { c, km } = line(pts);
    r.fulfill({ json: { features: [{ geometry: { coordinates: c }, properties: { 'track-length': String(km * 1000), 'filtered ascend': '300', messages: [['Longitude', 'Latitude', 'Distance', 'WayTags']] } }] } });
  });
  await ctx.route(/strava\.com\/oauth\/token/, r => r.fulfill({ json: { access_token: 'a', refresh_token: 'r', expires_at: Date.now() / 1000 + 3600, athlete: { firstname: 'Gorka' } } }));
  await ctx.route(/strava\.com\/api/, r => {
    const u = r.request().url();
    if (/streams/.test(u)) return r.fulfill({ json: { time: { data: Array.from({ length: 3600 }, (_, i) => i) }, watts: { data: Array.from({ length: 3600 }, (_, i) => 180 + (i % 600 < 300 ? 60 : 0)) }, heartrate: { data: Array.from({ length: 3600 }, () => 140) } } });
    if (/athlete\/activities/.test(u)) {
      if (/page=1/.test(u)) return r.fulfill({ json: [{ id: 111, name: 'Vuelta <Garraf> & café', sport_type: 'Ride', start_date: ago(2) + 'T08:00:00Z', start_date_local: ago(2) + 'T09:00:00Z', moving_time: 3600, distance: 30000, total_elevation_gain: 300, average_watts: 200, device_watts: true, map: { summary_polyline: '' } }] });
      return r.fulfill({ json: [] });
    }
    r.fulfill({ status: 404, body: '' });
  });
  await ctx.route(/generativelanguage/, async r => {
    const u = r.request().url();
    if (/models\?/.test(u)) return r.fulfill({ json: { models: [{ name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] } });
    gem.calls = (gem.calls ?? 0) + 1; gem.last = JSON.parse(r.request().postData());
    if (gem.mode === 'slow') { await new Promise(ok => setTimeout(ok, 60000)).catch(() => {}); return r.fulfill({ json: {} }).catch(() => {}); }
    if (gem.mode === '503') return r.fulfill({ status: 503, body: '{"error":{"message":"overloaded"}}' });
    if (gem.mode === '429') return r.fulfill({ status: 429, body: '{}' });
    if (gem.mode === 'badkey') return r.fulfill({ status: 400, body: '{"error":{"message":"API key not valid. Please pass a valid API key."}}' });
    const json = gem.json ?? { reply: 'Hoy toca **tempo** porque estás en base.', actions: [] };
    r.fulfill({ json: { candidates: [{ content: { parts: [{ text: typeof json === 'string' ? json : JSON.stringify(json) }] } }] } });
  });

  const txt = async () => (await page.locator('#app').innerText()).replace(/\s+/g, ' ');
  const click = async (sel, opts) => { const m = sel.match(/^\[data-tab=(\w+)\]$/); if (m) { await page.evaluate(t => import('./js/ui.js').then(u => u.nav.go(t)), m[1]); await page.waitForTimeout(400); return; } await page.locator(sel).first().click(opts); await page.waitForTimeout(250); };
  const step = async (name, fn) => { try { L('== ' + name); await fn(); console.log('  ok', name); } catch (e) { out.errors.push(`${name}: ${e.message.split('\n')[0]}`); console.log('  FALLA', name, '·', e.message.split('\n')[0]); } };
  global.page = page; global.txt = txt; global.click = click;

  await page.goto(BASE); await page.waitForTimeout(800);
  await step('bienvenida', async () => { L((await txt()).slice(0, 120)); await click('[data-start]'); });
  await step('onboarding', async () => {
    const fill = async (k, v) => { await page.fill(`[data-k="${k}"]`, String(v)); };
    const chip = async (k, v) => click(`[data-k="${k}"][data-v="${v}"]`);
    const next = () => click('[data-next]');
    await next(); L('  sin datos →', (await page.locator('.err').innerText()));
    await fill('age', 35); await chip('sex', 'm'); await fill('weight', 72); await next();
    await chip('years', '5+'); await fill('hours', 8); await fill('longKm', 120); await next();
    await chip('bikes', 'road'); await click('[data-k="powerMeter"]'); await click('[data-k="hrMonitor"]'); await chip('device', 'garmin'); await next();
    await fill('ftp', 250); await fill('hrRest', 50); await next();
    await chip('goal', 'event'); await fill('eventName', 'Quebrantahuesos'); await fill('eventDate', '2027-06-19'); await fill('eventKm', 200); await fill('eventElev', 3500); await next();
    for (const [d, m] of [[1, 90], [3, 90], [5, 240], [6, 120]]) await page.fill(`[data-k="avail"][data-d="${d}"]`, String(m));
    await chip('longDay', 'S'); await next();
    await fill('baseZone', 'Barcelona'); await chip('surface', 'asphalt'); await next();
    await next();
    await chip('planStyle', 'flexible'); await chip('feedback', 'detailed'); await next();
    await page.waitForTimeout(800);
  });
  await step('hoy', async () => { const t = await txt(); L(t.slice(0, 600)); expect(/HOY/i.test(t) && /Semana 1 de/.test(t), 'pantalla Hoy con el plan'); });
  await step('chequeo', async () => {
    if (await page.locator('[data-checkin-open]').count()) { await click('[data-checkin-open]'); }
    await page.fill('[name=ckhr]', '58'); await click('[data-ck="sleep"][data-v]'); await click('[data-checkin-save]'); const t = await txt(); L(t.slice(0, 300)); expect(/FC 58/.test(t), 'chequeo guardado');
  });
  await step('plan semana', async () => { await click('[data-tab=plan]'); const t = await txt(); L(t.slice(0, 500)); expect(/Semana/.test(t) && /TSS/.test(t), 'semana del plan'); });
  await step('detalle sesión', async () => { await click('[data-session]'); L((await txt()).slice(0, 400)); });
  await step('exportar fit/zwo', async () => {
    for (const k of ['fit', 'zwo']) { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 4000 }), click(`[data-exp="${k}"]`)]); L('  descarga', d.suggestedFilename()); expect(d.suggestedFilename().endsWith('.' + k), 'archivo .' + k); }
  });
  await step('mover sesión', async () => { const chips = page.locator('[data-move]'); const n = await chips.count(); await chips.nth(n - 1).click(); await page.waitForTimeout(400); L((await txt()).slice(0, 200)); });
  await step('mes', async () => { await click('[data-tab=plan]'); await click('[data-month]'); L((await txt()).slice(0, 300)); await click('[data-ym]:last-of-type'); });
  await step('semana siguiente', async () => { await click('[data-tab=plan]'); await click('.weeknav [data-week]:last-child'); L((await txt()).slice(0, 300)); });
  await step('registrar manual', async () => {
    await click('[data-tab=progress]'); await click('[data-log]'); await page.fill('[name=min]', '75'); await click('[data-rpe="7"]'); await click('[data-sleep="ok"]'); await page.fill('[name=notes]', 'Bien <b>'); await click('[data-save]');
    L((await txt()).slice(0, 300)); await click('[data-save]'); L((await txt()).slice(0, 400));
  });
  await step('ajustar sin IA', async () => {
    await click('[data-tab=coach]');
    for (const q of ['Estoy cansado', 'Esta semana solo puedo el martes 2 horas', 'Me voy de viaje del 20 al 23', 'asdf', 'Deshacer los cambios de esta semana']) {
      await page.fill('form.composer [name=q]', q); await click('form.composer button'); await page.waitForTimeout(500);
      const a = (await page.locator('.bubble.bot').last().innerText()).replace(/\s+/g, ' '); L('  >', q, '→', a.slice(0, 200)); expect(a.length > 10, 'respuesta del chat a ' + q);
    }
  });
  await step('cambios del plan', async () => { await click('[data-history]'); L((await txt()).slice(0, 400)); await click('[data-back]'); });
  await step('ajuste manual', async () => { await click('[data-manual]'); await page.fill('.daymins [data-d="2"]', '60'); await click('[data-save]'); L((await page.locator('.bubble.bot').last().innerText()).replace(/\s+/g, ' ').slice(0, 300)); });
  await step('IA: guardar clave y responder', async () => {
    await page.fill('[name=aikey]', 'AIzaTEST'); await click('[data-aikey]');
    gem.json = { reply: 'Mueve la sesión.', actions: [{ type: 'rest', dates: ['2026-12-17'], summary: 'Descanso el jueves.' }] };
    await page.fill('form.composer [name=q]', 'El jueves descanso'); await click('form.composer button'); await page.waitForTimeout(1500);
    const a = (await page.locator('.bubble.bot').last().innerText()).replace(/\s+/g, ' '); L('  →', a.slice(0, 300));
    expect(/Mueve la sesión/.test(a), 'respuesta de la IA'); expect(gem.last.generationConfig?.thinkingConfig?.thinkingLevel === 'low', 'Gemini 3.x pensando poco');
    const roles = gem.last.contents.map(c => c.role); expect(roles[0] === 'user' && roles.every((r, i) => !i || r !== roles[i - 1]), 'turnos alternos');
  });
  await step('IA: 503', async () => { gem.mode = '503'; gem.calls = 0; await page.fill('form.composer [name=q]', '¿Cómo voy?'); await click('form.composer button'); await page.waitForTimeout(4000);
    L('  llamadas', gem.calls, '→', (await page.locator('.bubble.bot').last().innerText()).replace(/\s+/g, ' ').slice(0, 300)); });
  await step('IA: lenta', async () => { gem.mode = 'slow'; const t0 = Date.now(); await page.fill('form.composer [name=q]', '¿Qué hago hoy?'); await click('form.composer button');
    await page.waitForFunction(() => !document.querySelector('.bubble.bot.muted') || !/Pensando/.test(document.querySelector('.msgs').lastElementChild.textContent), null, { timeout: 70000 });
    const a = (await page.locator('.bubble.bot').last().innerText()).replace(/\s+/g, ' '); L('  tardó', Math.round((Date.now() - t0) / 1000), 's →', a.slice(0, 300)); expect(!/No te he entendido/.test(a), 'aviso claro si la IA no responde'); });
  await step('IA: resumen semanal', async () => { gem.mode = 'ok'; gem.json = undefined; await click('[data-weekly]'); await page.waitForTimeout(1500); L((await txt()).slice(0, 400)); await click('[data-back]'); });
  await step('IA: clave mala', async () => { gem.mode = 'badkey'; await page.fill('form.composer [name=q]', 'hola'); await click('form.composer button'); await page.waitForTimeout(1500);
    L('  →', (await page.locator('.bubble.bot').last().innerText()).replace(/\s+/g, ' ').slice(0, 300)); gem.mode = 'ok'; });
  await step('progreso', async () => { await click('[data-tab=progress]'); L((await txt()).slice(0, 500)); });
  await step('perfil', async () => { await click('[data-tab=profile]'); L((await txt()).slice(0, 500)); });
  await step('editar perfil paso', async () => { await click('[data-go=edit]'); await click('[data-step="3"]'); await page.fill('[data-k=ftp]', '260'); await click('[data-next]'); await page.waitForTimeout(500); L((await txt()).slice(0, 200)); });
  await step('copia exportar', async () => { await click('[data-go=backup]'); const [d] = await Promise.all([page.waitForEvent('download', { timeout: 4000 }), click('[data-export]')]); global.backupPath = await d.path(); const cp = path.join(os.tmpdir(), 'mybike-copia.json'); fs.copyFileSync(global.backupPath, cp); global.backupPath = cp; L('  copia', d.suggestedFilename()); });
  await step('strava', async () => {
    await click('[data-home]'); await click('[data-go=strava]'); await page.fill('[name=cid]', '123'); await page.fill('[name=sec]', 'abc'); await page.fill('[name=code]', 'XYZ'); await click('[data-code]'); await page.waitForTimeout(2500); L((await txt()).slice(0, 300));
  });
  await step('progreso tras strava', async () => { await click('[data-tab=progress]'); const t = await txt(); L(t.slice(0, 700)); expect(t.includes('Vuelta <Garraf> & café'), 'nombre de Strava con símbolos'); });
  await step('sensaciones tras strava', async () => {
    await click('[data-tab=today]'); let t = await txt(); expect(/¿Qué tal fue tu salida/.test(t), 'pregunta de sensaciones en Hoy');
    await click('[data-arpe="6"]'); t = await txt(); expect(!/¿Qué tal fue tu salida/.test(t), 'pregunta respondida');
    const a = await page.evaluate(async () => (await (await import('./js/store.js')).get('activities')).find(x => x.source === 'strava'));
    expect(a.rpe === 6, 'RPE guardado'); });
  await step('rutas hoy', async () => {
    await click('[data-tab=today]'); await click('[data-route]'); await page.waitForTimeout(500); L((await txt()).slice(0, 300));
    await click('[data-gen]'); await page.waitForFunction(() => document.querySelector('.rdetail')?.innerHTML || /No |error/i.test(document.querySelector('.msg')?.textContent), null, { timeout: 60000 });
    L((await txt()).slice(0, 900));
  });
  await step('rutas guardar y favoritas', async () => { await click('[data-save]'); await click('[data-favs]'); await click('[data-fav]'); L((await txt()).slice(-400));
    const [d] = await Promise.all([page.waitForEvent('download', { timeout: 4000 }), click('[data-gpx]')]); L('  gpx', d.suggestedFilename()); });
  for (const id of ['thr', 'climb', 'long_tempo', 'z2', 'rec']) await step('rutas sesión ' + id, async () => {
    await page.evaluate(async id => { const { routesScreen } = await import('./js/routes.js'); const p = await (await import('./js/store.js')).get('profile');
      routesScreen(p, { id, min: 120, date: '2026-12-15' }, () => {}); }, id);
    await page.waitForTimeout(600); await click('[data-gen]');
    await page.waitForFunction(() => document.querySelector('.rdetail')?.innerHTML || /No |error/i.test(document.querySelector('.msg')?.textContent), null, { timeout: 60000 });
    L('  ', (await page.locator('.routes > p.muted').first().innerText()).slice(0, 160)); L('  msg:', await page.locator('.msg').innerText()); L('  ', (await page.locator('.rlist').innerText()).replace(/\s+/g, ' ').slice(0, 300));
    const det = (await page.locator('.rdetail').innerText().catch(() => '')).replace(/\s+/g, ' '), m = await page.locator('.msg').innerText();
    L('  det:', det.slice(0, 700));
    if (['thr', 'long_tempo', 'z2'].includes(id)) expect(/Tu sesión en esta ruta/.test(det) && (id === 'z2' || /Serie 1/.test(det)), 'sesión colocada en la ruta');
    else expect(det || /Probar con \d+ km/.test(m), 'ruta o propuesta de más km');
  });
  await step('restaurar copia', async () => {
    await page.evaluate(() => { location.hash = ''; }); await click('[data-tab=profile]').catch(() => {}); await page.goto(BASE); await page.waitForTimeout(800);
    await click('[data-tab=profile]'); await click('[data-go=backup]'); await page.setInputFiles('input[type=file]', global.backupPath); await page.waitForTimeout(1000); const t = await txt(); L(t.slice(0, 200)); expect(/HOY/i.test(t), 'copia restaurada');
  });
  await step('regenerar plan', async () => { await click('[data-tab=plan]'); await click('[data-regen]'); await page.waitForTimeout(500); L((await txt()).slice(0, 200)); });

  await browser.close(); server.close();
  console.log(out.errors.length ? `\n${out.errors.length} fallos:\n - ${out.errors.join('\n - ')}` : '\nTodo bien.');
  process.exit(out.errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
