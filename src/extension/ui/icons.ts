/** Bộ icon SVG nội tuyến (stroke 1.8–2, lưới 24) + logo RexAPF. */
const P = (d: string, extra = '') =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;

/** Logo RexAPF (4 cánh xoay quanh tâm) — lấy từ rexapf-boot.svg. */
export const REX_PETAL = 'M 83 10 Q 83 6 88 6 H 103 Q 108 6 108 11 V 28 C 108 48 100 60 87 72 L 69 89 C 54 75 41 72 20 72 C 58 54 82 36 83 10 Z';
export const LOGO = `<svg viewBox="0 0 200 200" aria-hidden="true"><g fill="currentColor">${[0, 90, 180, 270]
  .map((r) => `<path d="${REX_PETAL}" transform="rotate(${r} 100 100)"/>`)
  .join('')}</g></svg>`;

export const ICON = {
  chev: P('<path d="M6 9l6 6 6-6"/>', ' class="chev"').replace('stroke-width="1.8"', 'stroke-width="2"'),
  check: P('<path d="M5 12.5l4.5 4.5L19 7.5"/>').replace('stroke-width="1.8"', 'stroke-width="2.4"'),
  search: P('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>'),
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  gear: P('<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>'),
  refresh: P('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
  reload: P('<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.7L4 15.5M4 20v-4.5h4.5"/>'),
  wave: P('<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>'),
  chrome: P('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5h8.2M9 13.8 4.9 6.7M15 13.8l-4.1 7.1"/>'),
  globe: P('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z"/>'),
  mic: P('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'),
  key: P('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l2 2M15 8l2 2"/>'),
  sliders: P('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
  info: P('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  eye: P('<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
  ai: P('<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>'),
  server: P('<rect x="3.5" y="4" width="17" height="7" rx="2"/><rect x="3.5" y="13" width="17" height="7" rx="2"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>'),
  ext: P('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>'),
  plug: P('<path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5V21"/>'),
} as const;

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Chữ cái đầu cho avatar giọng: "Ban Mai" → "BM", "Hải Đăng" → "HĐ". */
export function initials(name: string): string {
  const w = name.replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  const pick = w.length === 1 ? [w[0]!] : [w[0]!, w[w.length - 1]!];
  return pick.map((x) => x[0]!.toUpperCase()).join('').slice(0, 2);
}

/** Điền icon vào mọi phần tử có data-icon / data-logo. */
export function hydrateIcons(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    const name = el.dataset.icon as keyof typeof ICON;
    if (ICON[name]) el.insertAdjacentHTML('afterbegin', ICON[name]);
  }
  for (const el of root.querySelectorAll<HTMLElement>('[data-logo]')) el.innerHTML = LOGO;
}
