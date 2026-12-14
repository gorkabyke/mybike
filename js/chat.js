// Chat sin IA: entiende frases habituales sobre disponibilidad semanal en castellano.
// Devuelve { week: 0 | 1, avail: [7 minutos] } | { week, reset: true } | null si no entiende.

const DAY_WORDS = [
  [/\blunes\b/, [0]], [/\bmartes\b/, [1]], [/\bmi[eé]rcoles\b/, [2]], [/\bjueves\b/, [3]],
  [/\bviernes\b/, [4]], [/\bs[aá]bados?\b/, [5]], [/\bdomingos?\b/, [6]],
  [/\b(fin de semana|finde)\b/, [5, 6]], [/\bentre semana\b/, [0, 1, 2, 3, 4]]
];
const NUM_WORDS = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7 };

const norm = t => ' ' + t.toLowerCase().replace(/[¿?¡!.;]/g, ' ').replace(/\s+/g, ' ') + ' ';

// Busca duraciones: "2 horas", "1h30", "hora y media", "90 min", "media hora", "2,5 h".
function durations(t) {
  const out = [];
  const re = /(\d+(?:[.,]\d+)?|un|una|dos|tres|cuatro|cinco)\s*(?:h(?=\d|\b)|horas?\b)(?:\s*(?:y\s*)?(media|\d+\s*(?:min(?:utos)?|')?))?|(\d+)\s*(?:min(?:utos)?|')|media hora|hora y media/g;
  let m;
  while ((m = re.exec(t))) {
    let min;
    if (m[0] === 'media hora') min = 30;
    else if (m[0] === 'hora y media') min = 90;
    else if (m[3]) min = +m[3];
    else {
      min = (NUM_WORDS[m[1]] ?? +m[1].replace(',', '.')) * 60;
      if (m[2] === 'media') min += 30; else if (m[2]) min += parseInt(m[2]);
    }
    out.push({ at: m.index, min: Math.round(min) });
  }
  return out;
}

function dayMentions(t) {
  const out = [];
  for (const [re, days] of DAY_WORDS) {
    const g = new RegExp(re.source, 'g'); let m;
    while ((m = g.exec(t))) out.push({ at: m.index, days });
  }
  return out.sort((x, y) => x.at - y.at);
}

// Elige n días repartidos a partir de la disponibilidad habitual (prioriza los de más tiempo y separados).
function pickDays(n, base, longDay) {
  const order = [0, 1, 2, 3, 4, 5, 6].filter(i => base[i] > 0).sort((x, y) => base[y] - base[x]);
  const pool = order.length >= n ? order : [0, 1, 2, 3, 4, 5, 6];
  const chosen = pool.includes(longDay) ? [longDay] : [];
  while (chosen.length < n) {
    const d = (x, y) => Math.min(Math.abs(x - y), 7 - Math.abs(x - y));
    const next = pool.filter(i => !chosen.includes(i))
      .sort((x, y) => (chosen.length ? Math.min(...chosen.map(c => d(y, c))) - Math.min(...chosen.map(c => d(x, c))) : 0) || base[y] - base[x])[0];
    if (next == null) break;
    chosen.push(next);
  }
  return chosen;
}

export function parse(text, base, longDay) {
  const t = norm(text);
  const ahead = t.match(/(?:dentro de|en) (\d|una|dos|tres) semanas?/);
  const week = ahead ? Math.min(3, NUM_WORDS[ahead[1]] ?? +ahead[1]) : /(semana que viene|pr[oó]xima semana|siguiente semana)/.test(t) ? 1 : 0;

  if (/(deshacer|restaura|vuelve a lo normal|como siempre|lo de siempre)/.test(t)) return { week, reset: true };
  if (/(no puedo (salir|entrenar|montar)?\s*(ning[uú]n d[ií]a|nada|esta semana|la semana)|ning[uú]n d[ií]a|semana (libre|sin entrenar)|no voy a poder (salir|entrenar))/.test(t)
      && !dayMentions(t).length) return { week, avail: Array(7).fill(0) };
  if (/no (puedo|podr[eé]|voy a poder) (salir|entrenar|montar)/.test(t) && !dayMentions(t).length && !durations(t).length && !/\bd[ií]as?\b/.test(t))
    return { week, avail: Array(7).fill(0) };

  const durs = durations(t);
  const mentions = dayMentions(t);
  const avail = [...base];

  // "N días (de X)": elige N días repartidos.
  const nd = t.match(/\b(\d|un|una|dos|tres|cuatro|cinco|seis|siete)\s+d[ií]as?\b/);
  if (nd && !mentions.length) {
    const n = NUM_WORDS[nd[1]] ?? +nd[1];
    const per = durs[0]?.min;
    const days = pickDays(n, base, longDay);
    return { week, avail: avail.map((m, i) => days.includes(i) ? (per ?? (m || 60)) : 0) };
  }
  if (!mentions.length) return null;

  // "No puedo el martes" → solo quita ese día.
  const negated = mentions.filter(m => /\bno (puedo|podr[eé]|voy)[^,]*$/.test(t.slice(Math.max(0, m.at - 30), m.at)) || /\bsin\s*$/.test(t.slice(Math.max(0, m.at - 6), m.at)));
  const positive = mentions.filter(m => !negated.includes(m));
  negated.forEach(m => m.days.forEach(d => { avail[d] = 0; }));

  if (positive.length) {
    // Cada grupo de días toma la duración que le sigue; si no hay, la anterior o la habitual.
    const set = {};
    let pending = [], di = 0;
    const events = [...positive.map(m => ({ ...m, kind: 'day' })), ...durs.map(d => ({ ...d, kind: 'dur' }))].sort((x, y) => x.at - y.at);
    let lastDur = null;
    for (const e of events) {
      if (e.kind === 'day') pending.push(...e.days);
      else { pending.forEach(d => { set[d] = e.min; }); if (!pending.length) di++; pending = []; lastDur = e.min; }
    }
    pending.forEach(d => { set[d] = lastDur ?? (base[d] || 60); });
    // Sin "también/además", lo dicho describe toda la semana: el resto de días, libres.
    const additive = /(tambi[eé]n|adem[aá]s|y luego|aparte)/.test(t);
    for (let i = 0; i < 7; i++) avail[i] = i in set ? set[i] : additive ? avail[i] : 0;
  }
  return { week, avail };
}

// Rangos de fechas: "del 19 al 5 de enero", "a partir del 19 hasta el 5 de enero", "desde el 3 de marzo hasta el 10".
// Devuelve { from, to, mode: 'off' | 'full', min? } o null. today: 'AAAA-MM-DD'.
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MON_RE = `(?:\\s+de\\s+(${MONTHS.join('|')}|setiembre))?`;
export function parseRange(text, today) {
  const t = norm(text);
  const re = new RegExp(`(?:del|desde el|desde|a partir del|a partir de el|entre el)\\s+(\\d{1,2})${MON_RE}\\s+(?:al|hasta el|hasta|y el)\\s+(\\d{1,2})${MON_RE}`);
  const m = t.match(re);
  if (!m) return null;
  const mon = w => w ? (w === 'setiembre' ? 8 : MONTHS.indexOf(w)) : null;
  const [ty, tm] = today.split('-').map(Number);
  const d1 = +m[1], d2 = +m[3];
  let m2 = mon(m[4]), m1 = mon(m[2]);
  if (m2 == null && m1 == null) { m1 = tm - 1; if (+today.slice(8) > d1 + 7) m1 = (m1 + 1) % 12; }
  if (m1 == null) m1 = d1 <= d2 ? m2 : (m2 + 11) % 12;
  if (m2 == null) m2 = d2 >= d1 ? m1 : (m1 + 1) % 12;
  // Año: la primera fecha que no quede más de una semana en el pasado.
  const mk = (y, mo, d) => new Date(Date.UTC(y, mo, d)).toISOString().slice(0, 10);
  let y1 = ty, from = mk(y1, m1, d1);
  if (from < mk(ty, tm - 1, +today.slice(8) - 7)) from = mk(++y1, m1, d1);
  let to = mk(y1, m2, d2); if (to < from) to = mk(y1 + 1, m2, d2);
  if (d1 > 31 || d2 > 31) return null;
  const off = /(no puedo|no podr[eé]|no voy a poder|viaje|sin bici|sin entrenar|fuera|boda|trabajo)/.test(t) && !/(plena|total|libre|m[aá]s tiempo|todos los d[ií]as|cuando quiera)/.test(t);
  const full = /(plena|total|libre|vacaciones|m[aá]s tiempo|todos los d[ií]as|cuando quiera|disponible|disponibilidad|puedo entrenar)/.test(t);
  if (!off && !full) return null;
  const dur = durations(t)[0]?.min;
  return { from, to, mode: off ? 'off' : 'full', ...(dur ? { min: dur } : {}) };
}
