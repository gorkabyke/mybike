// Utilidades de interfaz compartidas: pintar pantallas y barra de pestañas.
export const root = document.getElementById('app');
export const nav = { go: () => {} };

const TABS = [['today', 'Hoy', 'M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8'],
  ['plan', 'Plan', 'M4 5h16v15H4zM4 9h16M9 3v4M15 3v4'],
  ['progress', 'Progreso', 'M4 20V10M10 20V4M16 20v-7M22 20H2'],
  ['coach', 'Ajustar', 'M4 5h16v11H9l-5 4zM8 10h8M8 13h5'],
  ['profile', 'Perfil', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 4-6 8-6s8 2 8 6']];

export function show(html, onClick, tab) {
  root.innerHTML = html + (tab ? `<nav class="tabbar">${TABS.map(([k, t, d]) =>
    `<button data-tab="${k}" class="${k === tab ? 'on' : ''}"><svg viewBox="0 0 24 24"><path d="${d}"/></svg>${t}</button>`).join('')}</nav>` : '');
  root.classList.toggle('with-tabs', !!tab);
  root.onclick = e => {
    const t = e.target.closest('[data-tab]');
    if (t) return nav.go(t.dataset.tab);
    onClick?.(e);
  };
  root.oninput = null;
  window.scrollTo(0, 0);
}

export const fmtDate = (d, o = { day: 'numeric', month: 'long', year: 'numeric' }) =>
  new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('es-ES', o);
export const todayISO = () => { const t = new Date(); return new Date(t.getTime() - t.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
export const hm = min => min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60}′` : ''}` : `${min}′`;
