// Exportación de sesiones: .FIT (entreno estructurado para Garmin/Wahoo) y .ZWO (Zwift, MyWhoosh…).
import { zoneOf } from './workouts.js';

export async function shareFile(file) {
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; throw e; }
  }
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}

const slug = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '-').toLowerCase();

// ---------- ZWO ----------
export function toZWO(name, desc, blocks) {
  const x = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const f = p => (p / 100).toFixed(2);
  const steps = blocks.map((b, i) => {
    const d = Math.round(b.min * 60);
    if (b.to != null) {
      const tag = i === 0 ? 'Warmup' : i === blocks.length - 1 ? 'Cooldown' : 'Ramp';
      return `    <${tag} Duration="${d}" PowerLow="${f(b.pct)}" PowerHigh="${f(b.to)}"/>`;
    }
    return `    <SteadyState Duration="${d}" Power="${f(b.pct)}"><textevent timeoffset="0" message="${x(b.label)}"/></SteadyState>`;
  }).join('\n');
  return `<workout_file>\n  <author>MyBike</author>\n  <name>${x(name)}</name>\n  <description>${x(desc)}</description>\n  <sportType>bike</sportType>\n  <workout>\n${steps}\n  </workout>\n</workout_file>\n`;
}

// ---------- FIT ----------
const CRC_T = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];
function crc16(bytes, crc = 0) {
  for (const b of bytes) {
    let t = CRC_T[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ t ^ CRC_T[b & 0xF];
    t = CRC_T[crc & 0xF]; crc = (crc >> 4) & 0x0FFF; crc = crc ^ t ^ CRC_T[(b >> 4) & 0xF];
  }
  return crc;
}

// Tipos base FIT: [código, bytes]
const T = { enum: [0x00, 1], u16: [0x84, 2], u32: [0x86, 4], str: [0x07, 0] };

function writer() {
  const out = [];
  const put = (v, n) => { for (let i = 0; i < n; i++) out.push((v >>> (8 * i)) & 0xFF); };
  const str = (s, n) => { const e = new TextEncoder().encode(s).slice(0, n - 1); for (let i = 0; i < n; i++) out.push(i < e.length ? e[i] : 0); };
  return {
    out,
    // fields: [[nº campo, tipo, tamaño?]]
    def(local, global, fields) {
      out.push(0x40 | local, 0, 0); put(global, 2); out.push(fields.length);
      for (const [num, t, size] of fields) out.push(num, size ?? t[1], t[0]);
    },
    data(local, fields, values) {
      out.push(local);
      fields.forEach(([, t, size], i) => t === T.str ? str(values[i], size) : put(values[i], t[1]));
    }
  };
}

export function toFIT(name, blocks, profile) {
  const w = writer();
  const FIT_EPOCH = Date.UTC(1989, 11, 31) / 1000;

  const fileId = [[0, T.enum], [1, T.u16], [2, T.u16], [4, T.u32]];
  w.def(0, 0, fileId);
  w.data(0, fileId, [5, 255, 0, Math.floor(Date.now() / 1000 - FIT_EPOCH)]);   // tipo 5 = entreno

  const wkt = [[4, T.enum], [6, T.u16], [8, T.str, 24]];
  w.def(1, 26, wkt);
  w.data(1, wkt, [2, blocks.length, name]);                                     // deporte 2 = ciclismo

  const step = [[254, T.u16], [0, T.str, 16], [1, T.enum], [2, T.u32], [3, T.enum], [4, T.u32], [5, T.u32], [6, T.u32], [7, T.enum]];
  w.def(2, 27, step);
  blocks.forEach((b, i) => {
    const hi = Math.max(b.pct, b.to ?? b.pct), lo = Math.min(b.pct, b.to ?? b.pct);
    let type = 2, low = 0, high = 0;                                            // 2 = abierto (sin objetivo)
    if (profile.level === 3 && profile.ftp && hi < 150) {                       // 4 = potencia (W + 1000)
      type = 4; low = Math.round(lo * 0.97 * profile.ftp / 100) + 1000; high = Math.round(hi * 1.03 * profile.ftp / 100) + 1000;
    } else if (profile.level === 2 && profile.hrZones.length) {                 // 1 = pulso (ppm + 100)
      const z = profile.hrZones[Math.min(zoneOf(hi), 4)]; type = 1; low = z.min + 100; high = z.max + 100;
    }
    const intensity = i === 0 && b.to ? 2 : i === blocks.length - 1 && b.to ? 3 : /recup|suave|bajada/i.test(b.label) ? 1 : 0;
    w.data(2, step, [i, b.label, 0, Math.round(b.min * 60000), type, 0, low, high, intensity]);
  });

  const data = Uint8Array.from(w.out);
  const header = new Uint8Array(14), dv = new DataView(header.buffer);
  header[0] = 14; header[1] = 0x20; dv.setUint16(2, 2132, true); dv.setUint32(4, data.length, true);
  header.set([0x2E, 0x46, 0x49, 0x54], 8); dv.setUint16(12, crc16(header.slice(0, 12)), true);
  const crc = crc16(data, crc16(header));
  return new Uint8Array([...header, ...data, crc & 0xFF, crc >> 8]);
}

export function exportSession(fmt, s, w, blocks, profile) {
  const base = `${s.date}-${slug(w.name)}`;
  if (fmt === 'zwo') return shareFile(new File([toZWO(w.name, w.purpose, blocks)], `${base}.zwo`, { type: 'application/xml' }));
  return shareFile(new File([toFIT(w.name, blocks, profile)], `${base}.fit`, { type: 'application/octet-stream' }));
}
