import { useEffect, useState } from 'react';
import type { AppEvent, BundleSnapshot, PostStopSnapshot } from '../../shared/ipc';
import { ignoredText, postStoppedAction } from './review-text';

/** 카운트다운의 남은 초를 다시 셀 간격(밀리초). 초가 바뀌는 때를 크게 놓치지 않을 만큼 짧다. */
const COUNTDOWN_TICK_MS = 250;

/** 창에서 고른 묶음. */
export interface Selection {
  /** 고른 묶음 ID. 고르지 않았으면 `null`이고 대기열 첫 묶음을 보인다. */
  id: number | null;
  /** 막 떠난 묶음 ID. 처리됐다는 상태가 오기 전에 그 묶음을 다시 고르지 않는다. */
  skip: number | null;
  /** 지난번에 보인 묶음과 그때 처리됨이었는지 여부. 보는 사이 처리됨으로 옮겨졌는지 가린다. 보인 묶음이 없으면 `null`. */
  shown: { id: number; processed: boolean } | null;
  /** 보는 사이 변화 감시로 이미 답함·원문 사라짐이 된 묶음 ID. 다른 묶음을 보거나 되돌리면 지운다. */
  moved: number | null;
}

/** 창에서 고른 묶음과 대기열. */
export interface BundleSelection {
  /** 작은 창 대기열. 처리되지 않은 묶음이고 순서는 main이 정한다. */
  queue: BundleSnapshot[];
  /** 보이는 묶음. 고른 묶음이 없거나 사라졌으면 대기열 첫 묶음이다. 보일 묶음이 없으면 `null`. */
  selected: BundleSnapshot | null;
  /** 보이는 묶음이 보는 사이 변화 감시로 이미 답함·원문 사라짐이 되었는지 여부. 참이면 "Flow에 이미 내 답이 있습니다 · 되돌리기"를 띄운다. */
  movedWhileViewing: boolean;
  /** 묶음을 고른다. */
  select: (bundleId: number) => void;
  /** 게시하거나 무시한 묶음을 떠나 다음 준비된 묶음으로 넘어간다. 넘어갈 묶음은 `nextBundleAfter`가 고르고, 없으면 빈 화면이다. */
  leave: (bundleId: number) => void;
}

/** 변화 감시가 묶음을 옮기는 처리됨 상태. 보던 묶음이 이 상태가 되면 화면을 넘기지 않는다. */
const AUTO_PROCESSED: readonly BundleSnapshot['status'][] = ['already-answered', 'source-gone'];

/** 게시하거나 무시한 뒤 넘어가도 검토할 것이 있는 상태. 준비됨과 저장소 확인 필요다. */
const REVIEWABLE: readonly BundleSnapshot['status'][] = ['ready', 'repo-check-needed'];

/**
 * 게시하거나 무시한 묶음을 떠날 때 넘어갈 묶음. 대기열에서 떠나는 묶음 뒤의 첫 준비된 묶음(준비됨, 저장소 확인 필요)이고, 뒤에 없으면 앞에서 찾는다.
 * 준비된 묶음이 없으면 바로 뒤, 그것도 없으면 바로 앞 묶음이다. 넘어갈 묶음이 없으면 `null`.
 */
export function nextBundleAfter(queue: readonly BundleSnapshot[], bundleId: number): BundleSnapshot | null {
  /** 떠나는 묶음의 대기열 위치. */
  const index = queue.findIndex((bundle) => bundle.id === bundleId);
  /** 떠나는 묶음 뒤와 앞의 묶음. 뒤가 먼저다. */
  const others = index >= 0 ? [...queue.slice(index + 1), ...queue.slice(0, index)] : queue.filter((bundle) => bundle.id !== bundleId);
  /** 바로 뒤나 바로 앞 묶음. */
  const adjacent = index >= 0 ? (queue[index + 1] ?? queue[index - 1]) : others[0];
  return others.find((bundle) => REVIEWABLE.includes(bundle.status)) ?? adjacent ?? null;
}

/**
 * 창이 보일 묶음과 기억할 선택. 고른 묶음이 있으면 처리됨이 되어도 그 묶음을 보인다.
 * 지난번에 보던 묶음이 보는 사이 변화 감시로 이미 답함·원문 사라짐이 되었으면 다음 묶음으로 넘기지 않고 그 묶음을 고른 것으로 둔다.
 * 그 밖에 고른 묶음이 없거나 사라졌으면 대기열에서 막 떠난 묶음을 뺀 첫 묶음이다. 보일 묶음이 없으면 `null`.
 * 선택이 그대로면 받은 선택을 그대로 돌려준다.
 */
export function resolveSelection(
  bundles: readonly BundleSnapshot[],
  selection: Selection,
): { selected: BundleSnapshot | null; movedWhileViewing: boolean; selection: Selection } {
  /** 지난번에 보인 묶음의 지금 모습. */
  const previous = selection.shown ? bundles.find((bundle) => bundle.id === selection.shown?.id) : undefined;
  /** 보는 사이 변화 감시로 처리됨이 된 묶음. 처리되지 않은 채 보이다가 옮겨졌거나, 그렇게 옮겨진 뒤 계속 보고 있다. */
  const moved =
    previous && AUTO_PROCESSED.includes(previous.status) && (selection.moved === previous.id || selection.shown?.processed === false) ? previous : undefined;
  /** 보일 묶음. */
  const selected =
    bundles.find((bundle) => bundle.id === selection.id) ??
    moved ??
    bundles.find((bundle) => bundle.group !== 'processed' && bundle.id !== selection.skip) ??
    null;
  /** 옮겨진 묶음을 계속 보는지 여부. */
  const viewingMoved = moved !== undefined && selected?.id === moved.id;
  /** 다음 선택. 옮겨진 묶음은 고른 것으로 두어, 되돌린 뒤에도 그 묶음에 남는다. */
  const next: Selection = {
    id: viewingMoved ? moved.id : selection.id,
    skip: selection.skip,
    shown: selected && { id: selected.id, processed: selected.group === 'processed' },
    moved: viewingMoved ? moved.id : null,
  };
  /** 선택이 바뀌었는지 여부. */
  const changed =
    next.id !== selection.id ||
    next.moved !== selection.moved ||
    next.shown?.id !== selection.shown?.id ||
    next.shown?.processed !== selection.shown?.processed;
  return { selected, movedWhileViewing: viewingMoved, selection: changed ? next : selection };
}

/**
 * 창에서 고른 묶음. 묶음 상태는 main의 스냅숏에서 읽고, 무엇을 보고 있는지만 창이 기억한다.
 * 창을 열 때 주소에 실린 묶음을 먼저 고르고, OS 알림을 눌러 main이 묶음을 보내면 그 묶음으로 바꾼다.
 */
export function useBundleSelection(bundles: readonly BundleSnapshot[], initialBundleId: number | null): BundleSelection {
  /** 고른 묶음. */
  const [selection, setSelection] = useState<Selection>({ id: initialBundleId, skip: null, shown: null, moved: null });

  useEffect(function followRequestedBundle() {
    return window.stardraft.onEvent((event) => {
      if (event.type === 'review-bundle-requested') setSelection((current) => ({ ...current, id: event.bundleId, skip: null, moved: null }));
    });
  }, []);

  /** 작은 창 대기열. */
  const queue = bundles.filter((bundle) => bundle.group !== 'processed');
  /** 보이는 묶음과 기억할 선택. */
  const resolved = resolveSelection(bundles, selection);
  // 보인 묶음을 기억해 다음 스냅숏에서 보는 사이 옮겨졌는지 가린다. 이전 렌더의 값에서 다음 값을 정하는 것이라 렌더 중에 바꾼다.
  if (resolved.selection !== selection) setSelection(resolved.selection);

  return {
    queue,
    selected: resolved.selected,
    movedWhileViewing: resolved.movedWhileViewing,
    select: (bundleId) => setSelection((current) => ({ ...current, id: bundleId, skip: null, moved: null })),
    leave: (bundleId) => {
      setSelection((current) => ({ ...current, id: nextBundleAfter(queue, bundleId)?.id ?? null, skip: bundleId, moved: null }));
    },
  };
}

/** 게시 실패 토스트 하나. 같은 묶음이 거듭 실패하면 토스트도 따로 뜬다. */
export interface FailedToastState {
  /** 토스트를 가려내는 번호. */
  key: number;
  /** 게시하지 못한 묶음 ID. */
  bundleId: number;
}

/** 게시를 누를 때의 확인으로 멈춘 게시의 토스트 하나. */
export interface StoppedToastState {
  /** 토스트를 가려내는 번호. */
  key: number;
  /** 게시를 멈춘 묶음 ID. */
  bundleId: number;
  /** 멈춘 까닭. */
  stop: PostStopSnapshot;
}

/** 진단 보고서 내보내기 토스트 하나. 내보냈거나 내보내지 못한 결과를 알린다. */
export interface ExportToastState {
  /** 토스트를 가려내는 번호. */
  key: number;
  /** 내보낸(또는 내보내지 못한) 진단 ID. [파일 위치 보기]가 이 진단의 파일을 연다. */
  diagnosisId: number;
  /** 내보낸 파일 이름. 내보내지 못했으면 `null`. */
  fileName: string | null;
  /** 새로 만들지 않고 이미 내보낸 파일을 보여 줬는지 여부. */
  existing: boolean;
}

/** 무시 토스트. 되돌리기로 살릴 묶음과 문구다. */
export interface IgnoreToastState {
  /** 무시한 묶음 ID. */
  bundleId: number;
  /** 토스트 문구. */
  text: string;
}

/** 닫을 수 있는 토스트의 종류. */
export type ToastKind = 'ignore' | 'failed' | 'stopped' | 'export';

/** 묶음에 하는 행동과 무시 토스트. */
export interface BundleActions {
  /** 보이는 무시 토스트. 없으면 `null`. */
  toast: IgnoreToastState | null;
  /** 보이는 게시 실패 토스트. 띄운 순서다. */
  failedToasts: FailedToastState[];
  /** 보이는 멈춘 게시 토스트. 띄운 순서다. */
  stoppedToasts: StoppedToastState[];
  /** 보이는 보고서 내보내기 토스트. 띄운 순서다. */
  exportToasts: ExportToastState[];
  /** 멈춘 게시 토스트의 [되돌리기]나 [보기]를 눌렀다. 토스트를 닫고 그 묶음을 되돌리거나 보인다. */
  followStopped: (toast: StoppedToastState) => void;
  /** 게시 실패 토스트의 [보기]를 눌렀다. 토스트를 닫고 그 묶음을 보인다. */
  viewFailed: (toast: FailedToastState) => void;
  /** 토스트의 [닫기]를 눌렀다. 무시 토스트는 `key`를 쓰지 않는다. */
  dismissToast: (kind: ToastKind, key: number) => void;
  /** 묶음을 무시하고 다음 묶음으로 넘어가며, 되돌릴 수 있는 토스트를 띄운다. */
  ignore: (bundle: BundleSnapshot) => void;
  /** 처리됨 묶음을 되돌리고 그 묶음을 보인다. */
  restore: (bundleId: number) => void;
  /** 생성 중 묶음의 초안 실행을 취소한다. 묶음은 "취소함" 실패가 되어 그대로 보인다. */
  cancel: (bundleId: number) => void;
  /** 실패 묶음을 다시 시도한다. 묶음은 생성 중이 되어 그대로 보인다. */
  retry: (bundleId: number) => void;
  /** [게시]·[다시 게시]. 5초 카운트다운을 시작하고 다음 준비된 묶음으로 넘어간다. 카운트다운은 게시 토스트에 보인다. */
  post: (bundle: BundleSnapshot) => void;
  /** 카운트다운 중인 게시를 취소하고 그 묶음을 보인다. */
  cancelPost: (bundleId: number) => void;
}

/**
 * 작은 창과 펼친 창이 같이 쓰는 [무시]·[되돌리기]·[취소]·[다시 시도]·[게시]. 묶음 상태는 main이 바꾸고, 창은 보이는 묶음과 토스트만 바꾼다.
 * 생성 취소와 다시 시도는 묶음이 대기열에 남으므로 보고 있는 묶음을 바꾸지 않는다. 게시하거나 무시하면 다음 준비된 묶음으로 넘어간다.
 */
export function useBundleActions({ select, leave }: Pick<BundleSelection, 'select' | 'leave'>): BundleActions {
  /** 무시 토스트. */
  const [toast, setToast] = useIgnoreToast();
  /** 게시 실패 토스트. */
  const [failedToasts, dismissFailed] = useEventToasts(failedToastOf);
  /** 멈춘 게시 토스트. */
  const [stoppedToasts, dismissStopped] = useEventToasts(stoppedToastOf);
  /** 보고서 내보내기 토스트. */
  const [exportToasts, dismissExport] = useEventToasts(exportToastOf);
  /** 처리됨 묶음을 되돌리고 그 묶음을 보인다. */
  const restore = (bundleId: number) => {
    setToast(null);
    select(bundleId);
    void window.stardraft.send({ type: 'restore-bundle', bundleId });
  };

  return {
    toast,
    failedToasts,
    stoppedToasts,
    exportToasts,
    followStopped: (stopped) => {
      dismissStopped(stopped.key);
      if (postStoppedAction(stopped.stop) === 'restore') restore(stopped.bundleId);
      else select(stopped.bundleId);
    },
    viewFailed: (failed) => {
      dismissFailed(failed.key);
      select(failed.bundleId);
    },
    dismissToast: (kind, key) => {
      if (kind === 'ignore') setToast(null);
      else if (kind === 'failed') dismissFailed(key);
      else if (kind === 'stopped') dismissStopped(key);
      else dismissExport(key);
    },
    ignore: (bundle) => {
      leave(bundle.id);
      setToast({ bundleId: bundle.id, text: ignoredText(bundle) });
      void window.stardraft.send({ type: 'ignore-bundle', bundleId: bundle.id });
    },
    restore,
    cancel: (bundleId) => {
      void window.stardraft.send({ type: 'cancel-generation', bundleId });
    },
    retry: (bundleId) => {
      void window.stardraft.send({ type: 'retry-bundle', bundleId });
    },
    post: (bundle) => {
      leave(bundle.id);
      void window.stardraft.send({ type: 'post-bundle', bundleId: bundle.id });
    },
    cancelPost: (bundleId) => {
      select(bundleId);
      void window.stardraft.send({ type: 'cancel-posting', bundleId });
    },
  };
}

/** 카운트다운이 `endsAt`(Unix epoch 밀리초)까지 남은 초. 올림해서 세고 0 아래로 내려가지 않는다. 카운트다운 중이 아니면(`null`) `null`이다. */
export function useSecondsLeft(endsAt: number | null): number | null {
  /** 지금 시각. 카운트다운 동안 주기적으로 다시 읽는다. */
  const [now, setNow] = useState(() => Date.now());

  useEffect(
    function tickCountdown() {
      if (endsAt === null) return;
      /** 지금 시각을 다시 읽는 예약. */
      const timer = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
      return () => clearInterval(timer);
    },
    [endsAt],
  );

  return endsAt === null ? null : Math.max(0, Math.ceil((endsAt - now) / 1_000));
}

/** main 알림에서 게시 실패 토스트의 값을 꺼낸다. 게시 실패 알림이 아니면 `null`. */
function failedToastOf(event: AppEvent): Omit<FailedToastState, 'key'> | null {
  return event.type === 'post-failed' ? { bundleId: event.bundleId } : null;
}

/** main 알림에서 멈춘 게시 토스트의 값을 꺼낸다. 멈춘 게시 알림이 아니면 `null`. */
function stoppedToastOf(event: AppEvent): Omit<StoppedToastState, 'key'> | null {
  return event.type === 'post-stopped' ? { bundleId: event.bundleId, stop: event.stop } : null;
}

/** main 알림에서 보고서 내보내기 토스트의 값을 꺼낸다. 내보내기 결과 알림이 아니면 `null`. */
export function exportToastOf(event: AppEvent): Omit<ExportToastState, 'key'> | null {
  if (event.type === 'diagnosis-exported') return { diagnosisId: event.diagnosisId, fileName: event.fileName, existing: event.existing };
  return event.type === 'diagnosis-export-failed' ? { diagnosisId: event.diagnosisId, fileName: null, existing: false } : null;
}

/**
 * main 알림을 따르는 토스트(게시 실패, 멈춘 게시). `pick`이 값을 꺼낸 알림마다 하나씩 띄우고, 오류를 알리거나 행동 버튼이 있으므로 저절로 사라지지 않고 [닫기]나 행동 버튼을 누르면 사라진다.
 * 묶음 상태가 아니라 알림을 따르므로 그 순간에 한 번만 뜨고, 창을 다시 열어도 다시 뜨지 않는다. `pick`은 모듈 수준의 함수여야 한다.
 */
function useEventToasts<T extends object>(pick: (event: AppEvent) => T | null): [(T & { key: number })[], (key: number) => void] {
  /** 보이는 토스트. */
  const [toasts, setToasts] = useState<(T & { key: number })[]>([]);

  useEffect(
    function showEventToasts() {
      /** 다음 토스트 번호. */
      let nextKey = 1;
      /** 알림 구독을 푼다. */
      const unsubscribe = window.stardraft.onEvent((event) => {
        /** 알림에서 꺼낸 값. */
        const value = pick(event);
        if (!value) return;
        /** 띄울 토스트. */
        const toast = { ...value, key: nextKey++ };
        setToasts((current) => [...current, toast]);
      });
      return unsubscribe;
    },
    [pick],
  );

  return [toasts, (key) => setToasts((current) => current.filter((item) => item.key !== key))];
}

/** 무시 토스트. [되돌리기]가 있으므로 저절로 사라지지 않고, [닫기]를 누르거나 다른 묶음을 무시해 바뀔 때까지 남는다. */
function useIgnoreToast(): [IgnoreToastState | null, (toast: IgnoreToastState | null) => void] {
  return useState<IgnoreToastState | null>(null);
}
