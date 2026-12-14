// Pruebas rápidas de las partes sin navegador (node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WORKOUTS, buildSession, metrics } from '../js/workouts.js';
import { detectClimbs, detectFlats, speedAt } from '../js/climbs.js';
import { sessionSpec, placeSession } from '../js/session.js';

// Ruta sintética: 12 km ondulados (±4 %), 30 km llanos y 18 km ondulados (±5 %).
const route = () => { const c = []; let e = 100;
  for (let i = 0; i <= 600; i++) { const x = i * 0.1, g = x < 12 ? (Math.floor(x / 2) % 2 ? -4 : 4) : x < 42 ? 0 : (Math.floor(x / 2) % 2 ? -5 : 5);
    e += g; c.push([2 + x / 83, 41.5, e]); } return c; };
const prof = { ftp: 250, answers: { weight: 72 } };

test('todas las sesiones duran lo pedido y tienen IF razonable', () => {
  for (const id of Object.keys(WORKOUTS)) {
    const m = metrics(buildSession(id, 90));
    assert.ok(m.min > 0 && m.min <= 90, `${id} dura ${m.min}`);
    assert.ok(m.IF > 0.4 && m.IF < 1.2, `${id} IF ${m.IF}`);
  }
});

test('subidas y llanos de la ruta', () => {
  const c = route();
  assert.ok(detectFlats(c)[0].km > 25, 'llano largo');
  assert.ok(detectClimbs(c).length >= 3, 'subidas');
  assert.ok(speedAt(250, 0) > speedAt(250, 5), 'más lento subiendo');
});

test('cada entreno pide su ruta', () => {
  const rec = sessionSpec({ id: 'rec', min: 60 }, prof), z2 = sessionSpec({ id: 'z2', min: 120 }, prof), thr = sessionSpec({ id: 'thr', min: 75 }, prof);
  assert.equal(rec.pref, 'any'); assert.equal(thr.pref, 'flat'); assert.equal(sessionSpec({ id: 'climb', min: 90 }, prof).pref, 'climb');
  assert.ok(rec.maxUp < z2.maxUp, 'recuperación más llana que Z2');
  assert.ok(rec.flatKm < thr.flatKm && thr.flatKm < z2.flatKm, 'km según duración y ritmo');
});

test('las series se llevan al llano alargando la aproximación', () => {
  for (const id of ['tempo', 'thr', 'vo2']) {
    const p = placeSession(route(), sessionSpec({ id, min: 90 }, prof));
    assert.ok(p.fit >= 0.9, `${id}: ${p.fit} de las series en llano`);
    assert.ok(p.approach > 0, `${id}: aproximación`);
    const first = p.segs.find(s => s.work);
    assert.ok(first.startKm >= 11, `${id}: la primera serie empieza en el llano (km ${first.startKm})`);
    assert.equal(p.short, 0, `${id}: la sesión cabe`);
  }
});

test('series de subida repetidas en el puerto', () => {
  const p = placeSession(route(), sessionSpec({ id: 'climb', min: 90 }, prof), () => false, { from: 420, to: 440 });
  const s = p.segs.find(x => x.repeats);
  assert.ok(s && s.n === 5, 'bloque de series en la subida');
  assert.ok(p.fit < 1, 'avisa si la subida es corta');
});

test('las series en ciudad no cuentan como buen terreno', () => {
  const p = placeSession(route(), sessionSpec({ id: 'thr', min: 75 }, prof), () => true);
  assert.equal(p.fit, 0);
});
