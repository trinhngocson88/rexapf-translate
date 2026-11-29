/** Lớp phủ trên player: phụ đề dịch + nhãn trạng thái nhỏ. Dùng Shadow DOM để tránh CSS của YouTube. */
import type { DubState } from '../shared/types.ts';

const CSS = `
:host { all: initial; }
.wrap { position: absolute; inset: 0; pointer-events: none; z-index: 60; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.sub { position: absolute; left: 50%; bottom: 13%; transform: translateX(-50%); max-width: 80%;
  background: rgba(8,8,8,.78); color: #fff; padding: 6px 12px; border-radius: 6px; text-align: center;
  font-size: clamp(14px, 2.1vw, 26px); line-height: 1.35; transition: opacity .2s; opacity: 0; }
.sub.on { opacity: 1; }
.badge { position: absolute; top: 12px; left: 12px; display: flex; align-items: center; gap: 6px;
  background: rgba(0,0,0,.6); color: #fff; font-size: 12px; padding: 4px 9px; border-radius: 999px; opacity: .85; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #999; }
.dot.ready { background: #e53935; box-shadow: 0 0 6px #e53935; }
.dot.loading { background: #ffb300; }
.dot.error { background: #757575; }
.badge.hide { display: none; }
`;

export class Overlay {
  private host: HTMLDivElement;
  private sub: HTMLDivElement;
  private badge: HTMLDivElement;
  private dot: HTMLSpanElement;
  private label: HTMLSpanElement;
  private hideTimer = 0;
  private visible = true;
  private badgeTimer = 0;

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'rexapf-vietsub-overlay';
    const root = this.host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="wrap"><div class="badge hide"><span class="dot"></span><span class="label"></span></div><div class="sub"></div></div>`;
    this.sub = root.querySelector('.sub')!;
    this.badge = root.querySelector('.badge')!;
    this.dot = root.querySelector('.dot')!;
    this.label = root.querySelector('.label')!;
  }

  mount() {
    const player = document.getElementById('movie_player');
    if (player && this.host.parentElement !== player) player.appendChild(this.host);
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (!v) this.sub.classList.remove('on');
  }

  setText(text: string, delayMs = 0) {
    clearTimeout(this.hideTimer);
    if (!text) {
      this.hideTimer = window.setTimeout(() => this.sub.classList.remove('on'), delayMs);
      return;
    }
    if (!this.visible) return;
    this.sub.textContent = text;
    this.sub.classList.add('on');
  }

  setBadge(state: DubState, message: string) {
    this.dot.className = `dot ${state === 'ready' ? 'ready' : state === 'loading' ? 'loading' : 'error'}`;
    this.label.textContent = `VietSub · ${message}`;
    this.badge.classList.toggle('hide', state === 'idle' || state === 'disabled');
    // Tự ẩn nhãn sau vài giây khi đã ổn định.
    clearTimeout(this.badgeTimer);
    if (state === 'ready' && !message.startsWith('Đang dịch') && !message.startsWith('Lỗi')) {
      this.badgeTimer = window.setTimeout(() => this.badge.classList.add('hide'), 4000);
    }
  }
}
