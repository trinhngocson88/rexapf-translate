/** Lớp phủ trên player: phụ đề dịch + nhãn trạng thái nhỏ. Dùng Shadow DOM để tránh CSS của YouTube. */
import type { DubState } from '../shared/types.ts';
import { LOGO } from './ui/icons.ts';

const CSS = `
:host { all: initial; }
.wrap { position: absolute; inset: 0; pointer-events: none; z-index: 60; font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.sub { position: absolute; left: 50%; bottom: 13%; transform: translateX(-50%) translateY(4px); max-width: 80%;
  background: rgba(17,17,19,.80); color: #fff; padding: 7px 16px; border-radius: 10px; text-align: center;
  font-size: clamp(14px, 2.1vw, 26px); font-weight: 500; line-height: 1.35; transition: opacity .2s, transform .2s; opacity: 0;
  box-shadow: 0 4px 18px rgba(0,0,0,.25); }
.sub.on { opacity: 1; transform: translateX(-50%); }
.badge { position: absolute; top: 12px; left: 12px; display: flex; align-items: center; gap: 8px;
  background: rgba(17,17,19,.72); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); color: #fff;
  font-size: 12px; font-weight: 500; padding: 4px 12px 4px 4px; border-radius: 999px; transition: opacity .3s; }
.logo { width: 22px; height: 22px; border-radius: 7px; background: #e53935; color: #fff; display: grid; place-items: center; flex: none; }
.logo svg { width: 14px; height: 14px; }
.eq { display: flex; gap: 2px; align-items: flex-end; height: 12px; }
.eq i { width: 3px; border-radius: 2px; background: #e53935; animation: eq 1s ease-in-out infinite; }
.eq i:nth-child(2) { animation-delay: -.3s; } .eq i:nth-child(3) { animation-delay: -.6s; }
@keyframes eq { 0%,100% { height: 4px; } 50% { height: 12px; } }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #a1a1aa; flex: none; }
.dot.loading { background: #f59e0b; animation: pulse 1.2s infinite; }
.dot.error { background: #ef5350; }
@keyframes pulse { 50% { opacity: .35; } }
.badge.ready .dot, .badge:not(.ready) .eq { display: none; }
.badge.hide { opacity: 0; }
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
    root.innerHTML = `<style>${CSS}</style><div class="wrap"><div class="badge hide"><span class="logo">${LOGO}</span><span class="label"></span><span class="dot"></span><span class="eq"><i></i><i></i><i></i></span></div><div class="sub"></div></div>`;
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
    this.label.textContent = message;
    this.badge.classList.toggle('ready', state === 'ready');
    this.badge.classList.toggle('hide', state === 'idle' || state === 'disabled');
    // Tự ẩn nhãn sau vài giây khi đã ổn định.
    clearTimeout(this.badgeTimer);
    if (state === 'ready' && !message.startsWith('Đang dịch') && !message.startsWith('Lỗi')) {
      this.badgeTimer = window.setTimeout(() => this.badge.classList.add('hide'), 4000);
    }
  }
}
