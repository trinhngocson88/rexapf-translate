/**
 * Select tùy biến (combobox + listbox) thay cho <select> mặc định của trình duyệt.
 * - Tìm kiếm, nhóm mục, chip lọc, nút phụ trên mỗi dòng (vd ▶ nghe thử).
 * - Bàn phím: ↑ ↓ Home End Enter Esc Tab, gõ để tìm.
 * - Menu render ở <body> (position: fixed) nên không bị cắt bởi khung cuộn; tự lật lên khi thiếu chỗ.
 */
import { ICON, esc } from './icons.ts';

export interface SelectItem {
  value: string;
  label: string;
  sub?: string;
  /** phụ đề riêng khi hiển thị ở nút chọn (mặc định = sub) */
  triggerSub?: string;
  group?: string;
  /** HTML đứng đầu (cờ, avatar…) */
  lead?: string;
  /** chuỗi bổ sung để tìm kiếm */
  keywords?: string;
  /** dữ liệu tùy ý cho bộ lọc chip */
  tags?: string[];
}

export interface SelectChip {
  id: string;
  label: string;
  test: (item: SelectItem) => boolean;
}

export interface SelectOptions {
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  tall?: boolean;
  chips?: SelectChip[];
  footNote?: string;
  emptyText?: string;
  /** Nút phụ trên từng dòng; trả về HTML (vd nút ▶). Bấm vào phần tử [data-action] gọi onAction. */
  trailing?: (item: SelectItem) => string;
  onAction?: (action: string, item: SelectItem, el: HTMLElement) => void;
  onChange?: (value: string, item: SelectItem | undefined) => void;
  /** Số mục tối đa render (danh sách rất dài). */
  limit?: number;
  maxMenuHeight?: number;
}

let uid = 0;
let openInstance: Select | null = null;

export class Select {
  readonly root: HTMLDivElement;
  private trigger: HTMLButtonElement;
  private menu: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private searchEl: HTMLInputElement | null = null;
  private items: SelectItem[] = [];
  private visible: SelectItem[] = [];
  private _value = '';
  private query = '';
  private chip = '';
  private active = -1;
  private disabled = false;
  private readonly id = `rx-select-${++uid}`;

  private opts: SelectOptions;

  constructor(host: HTMLElement, opts: SelectOptions = {}) {
    this.opts = opts;
    this.root = document.createElement('div');
    this.root.className = `select${opts.tall ? ' tall' : ''}`;
    this.trigger = document.createElement('button');
    this.trigger.type = 'button';
    this.trigger.className = 'select-trigger';
    this.trigger.setAttribute('role', 'combobox');
    this.trigger.setAttribute('aria-haspopup', 'listbox');
    this.trigger.setAttribute('aria-expanded', 'false');
    this.trigger.setAttribute('aria-controls', `${this.id}-list`);
    if (host.id) this.trigger.id = host.id;
    const lbl = host.getAttribute('aria-label');
    if (lbl) this.trigger.setAttribute('aria-label', lbl);
    this.root.appendChild(this.trigger);
    host.replaceWith(this.root);
    this.chip = opts.chips?.[0]?.id ?? '';

    this.trigger.addEventListener('click', () => (this.menu ? this.close() : this.open()));
    this.trigger.addEventListener('keydown', (e) => {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        this.open();
      } else if (e.key.length === 1 && opts.searchable && !e.metaKey && !e.ctrlKey) {
        this.open();
        this.query = '';
      }
    });
    this.renderTrigger();
  }

  get value() {
    return this._value;
  }
  set value(v: string) {
    this._value = v;
    this.renderTrigger();
  }
  get selected(): SelectItem | undefined {
    return this.items.find((i) => i.value === this._value);
  }

  setItems(items: SelectItem[], value = this._value) {
    this.items = items;
    this._value = items.some((i) => i.value === value) ? value : (items[0]?.value ?? '');
    this.renderTrigger();
    if (this.menu) this.renderList();
  }

  setDisabled(d: boolean) {
    this.disabled = d;
    this.trigger.disabled = d;
  }

  /** Cập nhật lại nút phụ của các dòng (vd trạng thái đang phát). */
  refresh() {
    if (this.menu) this.renderList(false);
  }

  private renderTrigger() {
    const it = this.selected;
    const label = it ? esc(it.label) : esc(this.opts.placeholder ?? 'Chọn…');
    const st = it?.triggerSub ?? it?.sub;
    const sub = st && this.opts.tall ? `<small>${esc(st)}</small>` : '';
    this.trigger.innerHTML = `${it?.lead ?? ''}<span class="txt"><b>${label}</b>${sub}</span>${ICON.chev}`;
    this.trigger.title = it ? `${it.label}${it.sub ? ` — ${it.sub}` : ''}` : '';
  }

  open() {
    if (this.disabled || this.menu) return;
    openInstance?.close(false);
    openInstance = this;
    this.query = '';
    const m = document.createElement('div');
    m.className = 'menu';
    m.id = `${this.id}-menu`;
    let html = '';
    if (this.opts.searchable) {
      html += `<div class="search">${ICON.search}<input type="text" autocomplete="off" spellcheck="false" placeholder="${esc(
        this.opts.searchPlaceholder ?? 'Tìm…',
      )}" aria-label="${esc(this.opts.searchPlaceholder ?? 'Tìm')}"><span class="kbd">↑↓ Enter</span></div>`;
    }
    if (this.opts.chips?.length) {
      html += `<div class="chips" role="toolbar">${this.opts.chips
        .map((c) => `<button type="button" class="chip" data-chip="${esc(c.id)}" aria-pressed="${c.id === this.chip}">${esc(c.label)}</button>`)
        .join('')}</div>`;
    }
    html += `<div class="list" role="listbox" id="${this.id}-list" tabindex="-1"></div>`;
    if (this.opts.footNote) html += `<div class="foot-note">${esc(this.opts.footNote)}</div>`;
    m.innerHTML = html;
    document.body.appendChild(m);
    this.menu = m;
    this.listEl = m.querySelector('.list');
    this.searchEl = m.querySelector('.search input');
    this.root.classList.add('open');
    this.trigger.setAttribute('aria-expanded', 'true');

    this.searchEl?.addEventListener('input', () => {
      this.query = this.searchEl!.value;
      this.renderList();
    });
    m.addEventListener('keydown', (e) => this.onKey(e));
    m.addEventListener('mousedown', (e) => {
      // giữ focus trong ô tìm kiếm khi bấm vào menu
      if (!(e.target as HTMLElement).closest('input')) e.preventDefault();
    });
    m.addEventListener('click', (e) => this.onClick(e));
    m.addEventListener('mousemove', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.item');
      if (row) this.setActive(Number(row.dataset.idx), false);
    });

    this.renderList();
    this.position();
    const sel = this.visible.findIndex((i) => i.value === this._value);
    this.setActive(sel >= 0 ? sel : 0, true);
    (this.searchEl ?? this.listEl)?.focus();
    window.addEventListener('resize', this.onWin);
    window.addEventListener('scroll', this.onScroll, true);
    document.addEventListener('mousedown', this.onDoc, true);
  }

  close(focus = true) {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = this.listEl = this.searchEl = null;
    this.root.classList.remove('open');
    this.trigger.setAttribute('aria-expanded', 'false');
    this.trigger.removeAttribute('aria-activedescendant');
    window.removeEventListener('resize', this.onWin);
    window.removeEventListener('scroll', this.onScroll, true);
    document.removeEventListener('mousedown', this.onDoc, true);
    if (openInstance === this) openInstance = null;
    if (focus) this.trigger.focus();
  }

  private onWin = () => this.position();
  private onScroll = (e: Event) => {
    if (this.menu && e.target instanceof Node && this.menu.contains(e.target)) return;
    this.position();
  };
  private onDoc = (e: MouseEvent) => {
    const t = e.target as Node;
    if (this.menu?.contains(t) || this.root.contains(t)) return;
    this.close(false);
  };

  private position() {
    if (!this.menu) return;
    const r = this.trigger.getBoundingClientRect();
    const vh = window.innerHeight;
    const gap = 6;
    const margin = 8;
    const below = vh - r.bottom - gap - margin;
    const above = r.top - gap - margin;
    const want = Math.min(this.opts.maxMenuHeight ?? 380, this.menu.scrollHeight + 2);
    const placeBelow = below >= Math.min(want, 220) || below >= above;
    const h = Math.max(120, Math.min(want, placeBelow ? below : above));
    const width = Math.max(r.width, 240);
    const left = Math.min(r.left, window.innerWidth - width - margin);
    Object.assign(this.menu.style, {
      left: `${Math.max(margin, left)}px`,
      width: `${width}px`,
      maxHeight: `${h}px`,
      top: placeBelow ? `${r.bottom + gap}px` : 'auto',
      bottom: placeBelow ? 'auto' : `${vh - r.top + gap}px`,
    });
  }

  private filtered(): SelectItem[] {
    const q = norm(this.query.trim());
    const chip = this.opts.chips?.find((c) => c.id === this.chip);
    return this.items.filter((i) => {
      if (chip && !chip.test(i)) return false;
      if (!q) return true;
      return norm(`${i.label} ${i.sub ?? ''} ${i.keywords ?? ''}`).includes(q);
    });
  }

  private renderList(resetActive = true) {
    if (!this.listEl) return;
    const all = this.filtered();
    const limit = this.opts.limit ?? 400;
    this.visible = all.slice(0, limit);
    if (!this.visible.length) {
      this.listEl.innerHTML = `<div class="empty">${esc(this.opts.emptyText ?? 'Không có kết quả')}</div>`;
      this.active = -1;
      return;
    }
    let html = '';
    let lastGroup: string | undefined;
    this.visible.forEach((it, idx) => {
      if (it.group && it.group !== lastGroup) {
        html += `<div class="grp" role="presentation">${esc(it.group)}</div>`;
        lastGroup = it.group;
      }
      const sel = it.value === this._value;
      html += `<div class="item" role="option" id="${this.id}-o${idx}" data-idx="${idx}" aria-selected="${sel}">${it.lead ?? ''}<div class="t"><b>${esc(
        it.label,
      )}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</div>${this.opts.trailing?.(it) ?? ''}${sel ? ICON.check.replace('<svg', '<svg class="check"') : ''}</div>`;
    });
    if (all.length > limit) html += `<div class="empty">Còn ${all.length - limit} mục — gõ để thu hẹp kết quả</div>`;
    const keepScroll = this.listEl.scrollTop;
    this.listEl.innerHTML = html;
    if (resetActive) {
      const sel = this.visible.findIndex((i) => i.value === this._value);
      this.setActive(this.query ? 0 : Math.max(0, sel), true);
    } else {
      this.listEl.scrollTop = keepScroll;
      this.setActive(this.active, false);
    }
    this.position();
  }

  private setActive(idx: number, scroll: boolean) {
    if (!this.listEl || !this.visible.length) return;
    idx = Math.max(0, Math.min(this.visible.length - 1, idx));
    this.listEl.querySelector('.item.active')?.classList.remove('active');
    const row = this.listEl.querySelector<HTMLElement>(`[data-idx="${idx}"]`);
    row?.classList.add('active');
    this.active = idx;
    if (row) {
      this.trigger.setAttribute('aria-activedescendant', row.id);
      this.searchEl?.setAttribute('aria-activedescendant', row.id);
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    }
  }

  private choose(idx: number) {
    const it = this.visible[idx];
    if (!it) return;
    const changed = it.value !== this._value;
    this._value = it.value;
    this.renderTrigger();
    this.close();
    if (changed) this.opts.onChange?.(it.value, it);
  }

  private onClick(e: MouseEvent) {
    const t = e.target as HTMLElement;
    const chip = t.closest<HTMLElement>('[data-chip]');
    if (chip) {
      this.chip = chip.dataset.chip!;
      this.menu?.querySelectorAll('[data-chip]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      this.renderList();
      return;
    }
    const row = t.closest<HTMLElement>('.item');
    if (!row) return;
    const it = this.visible[Number(row.dataset.idx)];
    const act = t.closest<HTMLElement>('[data-action]');
    if (act && it) {
      e.stopPropagation();
      this.opts.onAction?.(act.dataset.action!, it, act);
      return;
    }
    this.choose(Number(row.dataset.idx));
  }

  private onKey(e: KeyboardEvent) {
    const page = 8;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.setActive(this.active + 1, true);
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.setActive(this.active - 1, true);
        break;
      case 'PageDown':
        e.preventDefault();
        this.setActive(this.active + page, true);
        break;
      case 'PageUp':
        e.preventDefault();
        this.setActive(this.active - page, true);
        break;
      case 'Home':
        if (!this.searchEl) {
          e.preventDefault();
          this.setActive(0, true);
        }
        break;
      case 'End':
        if (!this.searchEl) {
          e.preventDefault();
          this.setActive(this.visible.length - 1, true);
        }
        break;
      case 'Enter':
        e.preventDefault();
        if (this.active >= 0) this.choose(this.active);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        this.close();
        break;
      case 'Tab':
        this.close(false);
        break;
    }
  }
}

function norm(s: string) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd');
}

/** Segmented control: các <button data-value> trong một .seg[role=radiogroup]. */
export class Segmented {
  private buttons: HTMLButtonElement[];
  private _value = '';
  readonly el: HTMLElement;
  private onChange?: (v: string) => void;
  constructor(el: HTMLElement, onChange?: (v: string) => void) {
    this.el = el;
    this.onChange = onChange;
    el.setAttribute('role', 'radiogroup');
    this.buttons = [...el.querySelectorAll<HTMLButtonElement>('button[data-value]')];
    for (const b of this.buttons) {
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => this.set(b.dataset.value!, true));
      b.addEventListener('keydown', (e) => {
        const i = this.buttons.indexOf(b);
        const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const nb = this.buttons[(i + d + this.buttons.length) % this.buttons.length]!;
        nb.focus();
        this.set(nb.dataset.value!, true);
      });
    }
  }
  get value() {
    return this._value;
  }
  set(v: string, fire = false) {
    const changed = v !== this._value;
    this._value = v;
    for (const b of this.buttons) {
      const on = b.dataset.value === v;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    if (fire && changed) this.onChange?.(v);
  }
}

/** Gắn hiển thị giá trị + tô phần đã kéo cho input[type=range].slider */
export function bindSlider(input: HTMLInputElement, out: HTMLElement | null, fmt: (v: number) => string) {
  const paint = () => {
    const min = Number(input.min || 0);
    const max = Number(input.max || 100);
    const p = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--p', `${p}%`);
    if (out) out.textContent = fmt(Number(input.value));
  };
  input.addEventListener('input', paint);
  paint();
  return paint;
}
