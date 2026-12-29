import { beforeEach, describe, expect, it, vi } from 'vitest';

const cap = vi.hoisted(() => ({ native: false, back: undefined as undefined | (() => void), minimize: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => cap.native } }));
vi.mock('@capacitor/app', () => ({
  App: { addListener: (_: string, fn: () => void) => (cap.back = fn), minimizeApp: cap.minimize },
}));

import { addDialog, startApp } from '../src/lib/platform';
import { startAutoUpdate } from '../src/lib/autoUpdate';
import { signIn } from '../src/google/auth';

const classes = new Set<string>();
let popover: { click: () => void } | null = null;

beforeEach(() => {
  cap.native = true;
  cap.back = undefined;
  cap.minimize.mockReset();
  classes.clear();
  popover = null;
  vi.stubGlobal('document', {
    documentElement: { classList: { add: (c: string) => classes.add(c) } },
    querySelector: () => popover,
  });
});

describe('안드로이드 앱', () => {
  it('웹에서는 아무것도 하지 않음', () => {
    cap.native = false;
    startApp();
    expect(cap.back).toBeUndefined();
    expect(classes.size).toBe(0);
  });

  it('뒤로가기: 나중에 열린 창부터 닫고, 없으면 최소화', () => {
    startApp();
    const closed: string[] = [];
    const open = (name: string) => {
      const off = addDialog(() => {
        closed.push(name);
        off();
      });
    };
    open('설정');
    open('편집');
    cap.back!();
    cap.back!();
    expect(closed).toEqual(['편집', '설정']);
    expect(cap.minimize).not.toHaveBeenCalled();
    cap.back!();
    expect(cap.minimize).toHaveBeenCalledOnce();
  });

  it('뒤로가기: 달력의 더 보기 창도 닫음', () => {
    startApp();
    popover = { click: vi.fn() };
    cap.back!();
    expect(popover.click).toHaveBeenCalledOnce();
    expect(cap.minimize).not.toHaveBeenCalled();
  });

  it('자동 업데이트는 웹에서만 동작', () => {
    const addEventListener = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: { addEventListener } });
    startAutoUpdate();
    expect(addEventListener).not.toHaveBeenCalled();
  });

  it('구글 로그인은 창을 띄우지 않고 안내', async () => {
    await expect(signIn('test-id')).rejects.toThrow('다음 단계');
  });
});
