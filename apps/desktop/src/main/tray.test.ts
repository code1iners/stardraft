import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 실제 작업 표시줄 없이 구독과 표시 동작을 관찰한다. */
const mock = await vi.hoisted(async () => {
  /** 운영체제 이벤트를 흉내 낼 발행기. */
  const { EventEmitter } = await import('node:events');
  class FakeTray extends EventEmitter {
    setImage = vi.fn();
    setToolTip = vi.fn();
    setTitle = vi.fn();
    setIgnoreDoubleClickEvents = vi.fn();
    destroy = vi.fn();
    getBounds = vi.fn();
    popUpContextMenu = vi.fn();
  }
  return { FakeTray, theme: Object.assign(new EventEmitter(), { shouldUseDarkColorsForSystemIntegratedUI: false }), power: new EventEmitter(), reduced: false, trays: [] as FakeTray[] };
});
vi.mock('electron', () => ({
  app: { name: 'Stardraft' },
  Menu: { buildFromTemplate: vi.fn(items => items) },
  Tray: class extends mock.FakeTray { constructor() { super(); mock.trays.push(this); } },
  nativeTheme: mock.theme,
  powerMonitor: mock.power,
  systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: mock.reduced }) },
}));
vi.mock('./tray-images', () => ({ TrayImages: class { get(kind: string, frame: number, dark: boolean) { return `${kind}:${frame}:${dark}`; } } }));
import { AppTray } from './tray';

beforeEach(() => { vi.useFakeTimers(); mock.trays.length = 0; mock.reduced = false; mock.theme.shouldUseDarkColorsForSystemIntegratedUI = false; });
afterEach(() => { mock.theme.removeAllListeners(); mock.power.removeAllListeners(); vi.useRealTimers(); });

describe('트레이 연결', () => {
  it('창 열기·수 변경은 상태를 지우지 않고 테마 변경은 같은 프레임을 다시 칠한다', () => {
    /** 사용자 동작은 상태를 읽는 쪽과 분리한다. */
    const togglePopover = vi.fn();
    const tray = new AppTray({ togglePopover, openPopover: vi.fn(), openSettings: vi.fn(), checkNow: vi.fn(), quit: vi.fn() });
    const native = mock.trays[0]!;
    tray.show({ indicator: { kind: 'review', count: 3 }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft · 검토 대기 3건');
    vi.advanceTimersByTime(750);
    native.emit('click');
    expect(togglePopover).toHaveBeenCalledTimes(1);
    tray.show({ indicator: { kind: 'review', count: 12 }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft · 검토 대기 12건');
    mock.theme.shouldUseDarkColorsForSystemIntegratedUI = true;
    mock.theme.emit('updated');
    expect(native.setImage).toHaveBeenLastCalledWith('review:15:true');
    mock.power.emit('suspend');
    expect(vi.getTimerCount()).toBe(0);
    mock.power.emit('resume');
    expect(native.setImage).toHaveBeenLastCalledWith('review:0:true');
    tray.show({ indicator: { kind: 'problem', reason: 'failure' }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft · 실패 있음');
    expect(vi.getTimerCount()).toBe(0);
    tray.show({ indicator: { kind: 'idle', generating: true, diagnosing: false }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft · 초안 생성 중');
    tray.show({ indicator: { kind: 'idle', generating: false, diagnosing: true }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft · 오류 진단 중');
    tray.show({ indicator: { kind: 'idle', generating: true, diagnosing: true }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft · 초안 생성 중 · 오류 진단 중');
    tray.show({ indicator: { kind: 'idle', generating: false, diagnosing: false }, problem: null, canCheckNow: true });
    expect(native.setToolTip).toHaveBeenLastCalledWith('Stardraft');
    tray.show({ indicator: { kind: 'review', count: 1 }, problem: null, canCheckNow: true });
    tray.destroy();
    tray.destroy();
    expect(native.destroy).toHaveBeenCalledTimes(1);
    expect(mock.theme.listenerCount('updated')).toBe(0);
    expect(mock.power.listenerCount('resume')).toBe(0);
    expect(mock.power.listenerCount('suspend')).toBe(0);
    native.setImage.mockClear();
    native.setToolTip.mockClear();
    tray.show({ indicator: { kind: 'review', count: 99 }, problem: null, canCheckNow: true });
    mock.theme.emit('updated');
    vi.advanceTimersByTime(5000);
    expect(native.setImage).not.toHaveBeenCalled();
    expect(native.setToolTip).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('오른쪽 클릭 메뉴는 알림 조회를 "알림 확인"으로 보이고 업데이트 항목은 두지 않는다', () => {
    /** 메뉴 "알림 확인"이 부를 동작. */
    const checkNow = vi.fn();
    const tray = new AppTray({ togglePopover: vi.fn(), openPopover: vi.fn(), openSettings: vi.fn(), checkNow, quit: vi.fn() });
    const native = mock.trays[0]!;
    tray.show({ indicator: { kind: 'idle', generating: false, diagnosing: false }, problem: null, canCheckNow: true });
    native.emit('right-click');
    /** 띄운 메뉴 항목. `Menu.buildFromTemplate`을 흉내 내 템플릿을 그대로 받는다. */
    const items = native.popUpContextMenu.mock.calls[0]![0] as { label?: string; type?: string; click?: () => void }[];
    expect(items.map((item) => item.label ?? item.type)).toEqual(['창 열기', '알림 확인', '설정', 'separator', '종료']);
    items[1]!.click!();
    expect(checkNow).toHaveBeenCalledTimes(1);
    tray.destroy();
  });

  it('전역 문제가 있으면 맨 위 항목을 "이름: 행동"으로 보이고 누르면 그 칸의 설정을 연다', () => {
    /** 전역 문제 항목이 부를 동작. */
    const openSettings = vi.fn();
    const tray = new AppTray({ togglePopover: vi.fn(), openPopover: vi.fn(), openSettings, checkNow: vi.fn(), quit: vi.fn() });
    const native = mock.trays[0]!;
    tray.show({
      indicator: { kind: 'problem', reason: 'setup-needed' },
      problem: { title: '설정 필요', message: '', actionLabel: '키 입력', actionSection: 'flow-account' },
      canCheckNow: false,
    });
    native.emit('right-click');
    /** 띄운 메뉴 항목. */
    const items = native.popUpContextMenu.mock.calls[0]![0] as { label?: string; click?: () => void }[];
    expect(items[0]!.label).toBe('설정 필요: 키 입력');
    items[0]!.click!();
    expect(openSettings).toHaveBeenCalledWith('flow-account');
    tray.destroy();
  });
});
