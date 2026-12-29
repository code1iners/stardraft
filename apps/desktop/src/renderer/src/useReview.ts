import { useEffect, useState } from 'react';
import type { AppEvent, BundleSnapshot, DiagnosisSnapshot, PostStopSnapshot } from '../../shared/ipc';
import { completedToastText } from './diagnosis-text';
import { completedBundleText, postStoppedAction } from './review-text';

/** 카운트다운의 남은 초를 다시 셀 간격(밀리초). 초가 바뀌는 때를 크게 놓치지 않을 만큼 짧다. */
const COUNTDOWN_TICK_MS = 250;

/** 창에서 고른 묶음. */
export interface Selection {
  /** 고른 묶음 ID. 고르지 않았으면 `null`이고 대기열 첫 묶음을 보인다. */
  id: number | null;
  /** 막 떠난 묶음과 떠날 때의 상태. 바뀐 상태가 오기 전에 그 묶음을 다시 고르지 않으려는 것이라, 상태가 바뀌면 지운다. */
  skip: Pick<BundleSnapshot, 'id' | 'status'> | null;
  /** 지난번에 보인 묶음과 그때 처리됨이었는지 여부. 보는 사이 처리됨으로 옮겨졌는지 가린다. 보인 묶음이 없으면 `null`. */
  shown: { id: number; processed: boolean } | null;
  /** 보는 사이 변화 감시로 이미 답함·원문 사라짐이 된 묶음 ID. 다른 묶음을 보거나 되돌리면 지운다. */
  moved: number | null;
}

/** 창에서 고른 묶음. */
export interface BundleSelection {
  /** 보이는 묶음. 고른 묶음이 없거나 사라졌으면 대기열 첫 묶음이다. 보일 묶음이 없으면 `null`. */
  selected: BundleSnapshot | null;
  /** 보이는 묶음이 보는 사이 변화 감시로 이미 답함·원문 사라짐이 되었는지 여부. 참이면 "Flow에 이미 내 답이 있습니다 · 되돌리기"를 띄운다. */
  movedWhileViewing: boolean;
  /** 묶음을 고른다. */
  select: (bundleId: number) => void;
  /** 막 떠난 묶음(`leaving`)을 두고 `nextId` 묶음으로 넘어간다. `nextId`가 `null`이면 고른 묶음을 풀고, 진단을 떠났으면 `leaving`이 `null`이다. */
  leave: (nextId: number | null, leaving: BundleSnapshot | null) => void;
}

/** 변화 감시가 묶음을 옮기는 처리됨 상태. 보던 묶음이 이 상태가 되면 화면을 넘기지 않는다. */
const AUTO_PROCESSED: readonly BundleSnapshot['status'][] = ['already-answered', 'source-gone'];

/** 완료한 뒤 넘어가도 검토할 것이 있는 상태. 준비됨과 저장소 확인 필요다. */
const REVIEWABLE: readonly BundleSnapshot['status'][] = ['ready', 'repo-check-needed'];

/** 완료한 뒤 검토할 것이 없을 때 게시됨보다 먼저 보일 상태. 실패와 게시 실패다. */
const FAILED: readonly BundleSnapshot['status'][] = ['failed', 'post-failed'];

/**
 * 창이 보일 묶음과 기억할 선택. 고른 묶음이 있으면 처리됨이 되어도 그 묶음을 보인다.
 * 게시 중인 묶음을 보고 있으면 고른 것으로 둬, 게시됨이 되어 대기열 뒤로 가도 그대로 보인다.
 * 지난번에 보던 묶음이 보는 사이 변화 감시로 이미 답함·원문 사라짐이 되었으면 다음 묶음으로 넘기지 않고 그 묶음을 고른 것으로 둔다.
 * 그 밖에 고른 묶음이 없거나 사라졌으면 대기열에서 막 떠난 묶음을 뺀 첫 묶음이다. 게시됨은 진단보다 뒤라, 완료하지 않은 진단이 있으면(`hasOpenDiagnosis`)
 * 게시됨으로 넘어가지 않는다. 보일 묶음이 없으면 `null`.
 * 선택이 그대로면 받은 선택을 그대로 돌려준다.
 */
export function resolveSelection(
  bundles: readonly BundleSnapshot[],
  selection: Selection,
  hasOpenDiagnosis = false,
): { selected: BundleSnapshot | null; movedWhileViewing: boolean; selection: Selection } {
  /** 지난번에 보인 묶음의 지금 모습. */
  const previous = selection.shown ? bundles.find((bundle) => bundle.id === selection.shown?.id) : undefined;
  /** 보는 사이 변화 감시로 처리됨이 된 묶음. 처리되지 않은 채 보이다가 옮겨졌거나, 그렇게 옮겨진 뒤 계속 보고 있다. */
  const moved =
    previous && AUTO_PROCESSED.includes(previous.status) && (selection.moved === previous.id || selection.shown?.processed === false) ? previous : undefined;
  /** 막 떠났고 바뀐 상태가 아직 오지 않은 묶음. */
  const leaving = selection.skip && bundles.some(({ id, status }) => id === selection.skip?.id && status === selection.skip.status) ? selection.skip : null;
  /** 고른 묶음이 없을 때 보일 수 있는 묶음. 막 떠난 묶음과 처리됨 묶음은 뺀다. */
  const candidates = bundles.filter(({ id, group }) => group !== 'processed' && id !== leaving?.id);
  /** 보일 묶음. */
  const selected =
    bundles.find((bundle) => bundle.id === selection.id) ??
    moved ??
    candidates.find((bundle) => bundle.group !== 'posted') ??
    (hasOpenDiagnosis ? undefined : candidates[0]) ??
    null;
  /** 옮겨진 묶음을 계속 보는지 여부. */
  const viewingMoved = moved !== undefined && selected?.id === moved.id;
  /** 다음 선택. 옮겨진 묶음은 고른 것으로 두어, 되돌린 뒤에도 그 묶음에 남는다. */
  const next: Selection = {
    id: viewingMoved || selected?.status === 'posting' ? selected!.id : selection.id,
    skip: leaving,
    shown: selected && { id: selected.id, processed: selected.group === 'processed' },
    moved: viewingMoved ? moved.id : null,
  };
  /** 선택이 바뀌었는지 여부. */
  const changed =
    next.id !== selection.id ||
    next.skip !== selection.skip ||
    next.moved !== selection.moved ||
    next.shown?.id !== selection.shown?.id ||
    next.shown?.processed !== selection.shown?.processed;
  return { selected, movedWhileViewing: viewingMoved, selection: changed ? next : selection };
}

/**
 * 창에서 고른 묶음. 묶음 상태는 main의 스냅숏에서 읽고, 무엇을 보고 있는지만 창이 기억한다.
 * 창을 열 때 주소에 실린 묶음을 먼저 고르고, OS 알림을 눌러 main이 묶음을 보내면 그 묶음으로 바꾼다.
 * `hasOpenDiagnosis`는 완료하지 않은 진단이 있는지다.
 */
export function useBundleSelection(bundles: readonly BundleSnapshot[], initialBundleId: number | null, hasOpenDiagnosis: boolean): BundleSelection {
  /** 고른 묶음. */
  const [selection, setSelection] = useState<Selection>({ id: initialBundleId, skip: null, shown: null, moved: null });

  useEffect(function followRequestedBundle() {
    return window.stardraft.onEvent((event) => {
      if (event.type === 'review-bundle-requested') setSelection((current) => ({ ...current, id: event.bundleId, skip: null, moved: null }));
    });
  }, []);

  /** 보이는 묶음과 기억할 선택. */
  const resolved = resolveSelection(bundles, selection, hasOpenDiagnosis);
  // 보인 묶음을 기억해 다음 스냅숏에서 보는 사이 옮겨졌는지 가린다. 이전 렌더의 값에서 다음 값을 정하는 것이라 렌더 중에 바꾼다.
  if (resolved.selection !== selection) setSelection(resolved.selection);

  return {
    selected: resolved.selected,
    movedWhileViewing: resolved.movedWhileViewing,
    select: (bundleId) => setSelection((current) => ({ ...current, id: bundleId, skip: null, moved: null })),
    leave: (nextId, leaving) => setSelection({ id: nextId, skip: leaving && { id: leaving.id, status: leaving.status }, shown: null, moved: null }),
  };
}

/** 검토 화면이 다루는 항목 하나. 초안(멘션 묶음)이거나 진단이다. 작은 창 대기열의 칸과 되돌릴 대상을 가리킨다. */
export interface QueueItem {
  /** 종류. */
  kind: 'draft' | 'diagnosis';
  /** 그 종류 안의 ID. */
  id: number;
}

/** 작은 창 대기열. 아직 볼 것이 남은 묶음, 완료하지 않은 진단(감지한 순서), 게시됨 묶음(게시한 순서)이 차례로 선다. */
export function queueItems(bundles: readonly BundleSnapshot[], diagnoses: readonly DiagnosisSnapshot[]): QueueItem[] {
  /** 묶음의 칸. */
  const draftItem = ({ id }: BundleSnapshot): QueueItem => ({ kind: 'draft', id });
  return [
    ...bundles.filter((bundle) => bundle.group !== 'posted' && bundle.group !== 'processed').map(draftItem),
    ...diagnoses.filter((diagnosis) => diagnosis.status !== 'completed').map((diagnosis): QueueItem => ({ kind: 'diagnosis', id: diagnosis.id })),
    ...bundles.filter((bundle) => bundle.group === 'posted').map(draftItem),
  ];
}

/**
 * 완료해 떠난 칸에서 넘어갈 칸. 떠나는 칸 뒤의 첫 검토할 칸(준비됨, 저장소 대기)이고, 뒤에 없으면 앞에서 찾는다.
 * 검토할 칸이 없으면 같은 순서로 찾은 실패나 게시 실패 칸, 그것도 없으면 게시됨 칸이다. 생성 중처럼 그 밖의 칸만 남았으면 바로 뒤, 그것도 없으면 바로 앞이다.
 * 넘어갈 칸이 없으면 `null`.
 */
export function itemAfter(bundles: readonly BundleSnapshot[], diagnoses: readonly DiagnosisSnapshot[], leaving: QueueItem): QueueItem | null {
  /** 대기열. */
  const items = queueItems(bundles, diagnoses);
  /** 떠나는 칸의 대기열 위치. 대기열에 없으면 -1이고 처음부터 찾는다. */
  const index = items.findIndex((item) => item.kind === leaving.kind && item.id === leaving.id);
  /** 떠나는 칸의 뒤와 앞. 뒤가 먼저다. */
  const others = [...items.slice(index + 1), ...items.slice(0, Math.max(index, 0))];
  /** 칸에 든 묶음이나 진단의 상태. */
  const statusOf = ({ kind, id }: QueueItem) => (kind === 'draft' ? bundles : diagnoses).find((item) => item.id === id)?.status;
  return (
    others.find((item) => REVIEWABLE.some((status) => status === statusOf(item))) ??
    others.find((item) => FAILED.some((status) => status === statusOf(item))) ??
    others.find((item) => statusOf(item) === 'posted') ??
    items[index + 1] ??
    items[index - 1] ??
    null
  );
}

/** 창에서 고른 초안이나 진단과 대기열. */
export interface ReviewSelection {
  /** 작은 창 대기열. */
  items: QueueItem[];
  /** 보이는 묶음. 진단을 보이는 동안과 보일 것이 없을 때는 `null`. */
  bundle: BundleSnapshot | null;
  /** 보이는 진단. 묶음을 보이는 동안과 보일 것이 없을 때는 `null`. */
  diagnosis: DiagnosisSnapshot | null;
  /** 보이는 묶음이 보는 사이 변화 감시로 처리됨이 되었는지 여부. */
  movedWhileViewing: boolean;
  /** 묶음을 고른다. 진단 선택은 풀어 그 묶음이 보이게 한다. */
  selectBundle: (bundleId: number) => void;
  /** 진단을 고른다. */
  selectDiagnosis: (diagnosisId: number) => void;
  /** 완료한 칸을 떠난다. 넘어갈 칸은 `itemAfter`가 고르고, 없으면 빈 화면이다. */
  leave: (item: QueueItem) => void;
}

/**
 * 작은 창과 펼친 창이 같이 쓰는 선택. 묶음과 진단 가운데 하나를 보인다. 고른 진단이 없거나 목록에서 빠졌으면 묶음을 보인다.
 * 고른 것이 아무것도 없으면 대기열 순서대로 볼 것이 남은 첫 묶음, 완료하지 않은 첫 진단, 첫 게시됨 묶음을 보인다. 창이 떠 있는 동안 OS 알림을 눌러 main이 진단이나 묶음을 보내면 그 대상으로 바꾼다.
 */
export function useReviewSelection(
  bundles: readonly BundleSnapshot[],
  diagnoses: readonly DiagnosisSnapshot[],
  initialBundleId: number | null,
  initialDiagnosisId: number | null,
): ReviewSelection {
  /** 완료하지 않은 첫 진단. */
  const firstOpenDiagnosis = diagnoses.find((item) => item.status !== 'completed');
  /** 고른 묶음. */
  const bundleSelection = useBundleSelection(bundles, initialBundleId, firstOpenDiagnosis !== undefined);
  /** 고른 진단 ID. 묶음을 고르면 `null`이다. */
  const [diagnosisId, setDiagnosisId] = useState<number | null>(initialDiagnosisId);

  useEffect(function followRequestedTarget() {
    return window.stardraft.onEvent((event) => {
      if (event.type === 'review-diagnosis-requested') setDiagnosisId(event.diagnosisId);
      if (event.type === 'review-bundle-requested') setDiagnosisId(null);
    });
  }, []);

  /** 보이는 진단. */
  const diagnosis = diagnoses.find((item) => item.id === diagnosisId) ?? (bundleSelection.selected === null ? firstOpenDiagnosis : undefined) ?? null;
  /** 묶음을 고른다. */
  const selectBundle = (bundleId: number) => {
    setDiagnosisId(null);
    bundleSelection.select(bundleId);
  };

  return {
    items: queueItems(bundles, diagnoses),
    bundle: diagnosis === null ? bundleSelection.selected : null,
    diagnosis,
    movedWhileViewing: bundleSelection.movedWhileViewing,
    selectBundle,
    selectDiagnosis: setDiagnosisId,
    leave: (item) => {
      /** 넘어갈 칸. */
      const next = itemAfter(bundles, diagnoses, item);
      /** 떠나는 묶음. 진단을 떠나면 `null`. */
      const leaving = item.kind === 'draft' ? (bundles.find((bundle) => bundle.id === item.id) ?? null) : null;
      setDiagnosisId(next?.kind === 'diagnosis' ? next.id : null);
      // 진단이나 빈 화면으로 넘어가면 묶음 선택을 풀어, 앞서 골라 둔 처리됨 묶음이 다시 보이지 않게 한다.
      bundleSelection.leave(next?.kind === 'draft' ? next.id : null, leaving);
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

/** 내보내기 토스트 하나. 초안이나 진단을 내보냈거나 내보내지 못한 결과를 알린다. */
export interface ExportToastState {
  /** 토스트를 가려내는 번호. */
  key: number;
  /** 내보낸(또는 내보내지 못한) 초안이나 진단. [파일 위치 보기]가 이 항목의 파일을 연다. */
  target: QueueItem;
  /** 내보낸 파일 이름. 내보내지 못했으면 `null`. */
  fileName: string | null;
  /** 새로 만들지 않고 이미 내보낸 파일을 보여 줬는지 여부. */
  existing: boolean;
  /** 담지 못한 이미지 수. 이미지를 받지 않는 진단은 0이다. */
  missingImages: number;
}

/** 되돌리기 토스트. 완료한 묶음이나 진단을 되돌리기로 살릴 수 있게 알린다. */
export interface UndoToastState {
  /** 되돌릴 묶음이나 진단. */
  target: QueueItem;
  /** 토스트 문구. */
  text: string;
}

/** 닫을 수 있는 토스트의 종류. */
export type ToastKind = 'undo' | 'failed' | 'stopped' | 'export';

/** 묶음과 진단에 하는 행동과 토스트. */
export interface ReviewActions {
  /** 보이는 되돌리기 토스트. 없으면 `null`. */
  undoToast: UndoToastState | null;
  /** 보이는 게시 실패 토스트. 띄운 순서다. */
  failedToasts: FailedToastState[];
  /** 보이는 멈춘 게시 토스트. 띄운 순서다. */
  stoppedToasts: StoppedToastState[];
  /** 보이는 내보내기 토스트. 띄운 순서다. */
  exportToasts: ExportToastState[];
  /** 멈춘 게시 토스트의 [되돌리기]나 [보기]를 눌렀다. 토스트를 닫고 그 묶음을 되돌리거나 보인다. */
  followStopped: (toast: StoppedToastState) => void;
  /** 게시 실패 토스트의 [보기]를 눌렀다. 토스트를 닫고 그 묶음을 보인다. */
  viewFailed: (toast: FailedToastState) => void;
  /** 토스트의 [닫기]를 눌렀다. 되돌리기 토스트는 `key`를 쓰지 않는다. */
  dismissToast: (kind: ToastKind, key: number) => void;
  /** 묶음을 완료하고 다음 검토할 칸으로 넘어가며, 되돌릴 수 있는 토스트를 띄운다. */
  complete: (bundle: BundleSnapshot) => void;
  /** 처리됨 묶음을 되돌리고 그 묶음을 보인다. */
  restore: (bundleId: number) => void;
  /** 생성 중 묶음의 초안 실행을 취소한다. 묶음은 "취소함" 실패가 되어 그대로 보인다. */
  cancel: (bundleId: number) => void;
  /** 실패 묶음을 다시 시도한다. 묶음은 생성 중이 되어 그대로 보인다. */
  retry: (bundleId: number) => void;
  /** [게시]·[다시 게시]. 5초 카운트다운을 시작하고 그 묶음에 머문다. */
  post: (bundle: BundleSnapshot) => void;
  /** 카운트다운 중인 게시를 취소하고 그 묶음을 보인다. */
  cancelPost: (bundleId: number) => void;
  /** 진단을 완료하고 다음 검토할 칸으로 넘어가며, 되돌릴 수 있는 토스트를 띄운다. */
  completeDiagnosis: (diagnosis: DiagnosisSnapshot) => void;
  /** 완료한 진단을 되돌리고 그 진단을 보인다. */
  restoreDiagnosis: (diagnosisId: number) => void;
  /** 되돌리기 토스트의 [되돌리기]를 눌렀다. 토스트를 닫고 그 묶음이나 진단을 되돌린다. */
  undo: (toast: UndoToastState) => void;
}

/**
 * 작은 창과 펼친 창이 같이 쓰는 초안의 [완료]·[되돌리기]·[취소]·[다시 시도]·[게시]와 진단의 [완료]·[되돌리기]. 상태는 main이 바꾸고, 창은 보이는 것과 토스트만 바꾼다.
 * 생성 취소와 다시 시도는 묶음이 대기열에 남으므로 보고 있는 묶음을 바꾸지 않는다. 완료하면 다음 검토할 칸으로 넘어간다. 게시하면 그 묶음에 머물러(`resolveSelection`), 카운트다운·게시 중·게시됨이 같은 화면에서 바뀐다.
 */
export function useReviewActions({
  selectBundle,
  selectDiagnosis,
  leave,
}: Pick<ReviewSelection, 'selectBundle' | 'selectDiagnosis' | 'leave'>): ReviewActions {
  /** 되돌리기 토스트. */
  const [undoToast, setUndoToast] = useUndoToast();
  /** 게시 실패 토스트. */
  const [failedToasts, dismissFailed] = useEventToasts(failedToastOf);
  /** 멈춘 게시 토스트. */
  const [stoppedToasts, dismissStopped] = useEventToasts(stoppedToastOf);
  /** 내보내기 토스트. */
  const [exportToasts, dismissExport] = useEventToasts(exportToastOf);
  /** 처리됨 묶음을 되돌리고 그 묶음을 보인다. */
  const restore = (bundleId: number) => {
    setUndoToast(null);
    selectBundle(bundleId);
    void window.stardraft.send({ type: 'restore-bundle', bundleId });
  };
  /** 완료한 진단을 되돌리고 그 진단을 보인다. */
  const restoreDiagnosis = (diagnosisId: number) => {
    setUndoToast(null);
    selectDiagnosis(diagnosisId);
    void window.stardraft.send({ type: 'restore-diagnosis', diagnosisId });
  };

  return {
    undoToast,
    failedToasts,
    stoppedToasts,
    exportToasts,
    followStopped: (stopped) => {
      dismissStopped(stopped.key);
      if (postStoppedAction(stopped.stop) === 'restore') restore(stopped.bundleId);
      else selectBundle(stopped.bundleId);
    },
    viewFailed: (failed) => {
      dismissFailed(failed.key);
      selectBundle(failed.bundleId);
    },
    dismissToast: (kind, key) => {
      if (kind === 'undo') setUndoToast(null);
      else if (kind === 'failed') dismissFailed(key);
      else if (kind === 'stopped') dismissStopped(key);
      else dismissExport(key);
    },
    complete: (bundle) => {
      /** 완료하는 칸. */
      const target: QueueItem = { kind: 'draft', id: bundle.id };
      leave(target);
      setUndoToast({ target, text: completedBundleText(bundle) });
      void window.stardraft.send({ type: 'complete-bundle', bundleId: bundle.id });
    },
    restore,
    cancel: (bundleId) => {
      void window.stardraft.send({ type: 'cancel-generation', bundleId });
    },
    retry: (bundleId) => {
      void window.stardraft.send({ type: 'retry-bundle', bundleId });
    },
    post: (bundle) => {
      void window.stardraft.send({ type: 'post-bundle', bundleId: bundle.id });
    },
    cancelPost: (bundleId) => {
      selectBundle(bundleId);
      void window.stardraft.send({ type: 'cancel-posting', bundleId });
    },
    completeDiagnosis: (diagnosis) => {
      /** 완료하는 칸. */
      const target: QueueItem = { kind: 'diagnosis', id: diagnosis.id };
      leave(target);
      setUndoToast({ target, text: completedToastText(diagnosis) });
      void window.stardraft.send({ type: 'complete-diagnosis', diagnosisId: diagnosis.id });
    },
    restoreDiagnosis,
    undo: ({ target }) => (target.kind === 'draft' ? restore(target.id) : restoreDiagnosis(target.id)),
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

/** main 알림에서 내보내기 토스트의 값을 꺼낸다. 내보내기 결과 알림이 아니면 `null`. */
export function exportToastOf(event: AppEvent): Omit<ExportToastState, 'key'> | null {
  switch (event.type) {
    case 'bundle-exported':
      return { target: { kind: 'draft', id: event.bundleId }, fileName: event.fileName, existing: event.existing, missingImages: event.missingImages };
    case 'bundle-export-failed':
      return { target: { kind: 'draft', id: event.bundleId }, fileName: null, existing: false, missingImages: 0 };
    case 'diagnosis-exported':
      return { target: { kind: 'diagnosis', id: event.diagnosisId }, fileName: event.fileName, existing: event.existing, missingImages: 0 };
    case 'diagnosis-export-failed':
      return { target: { kind: 'diagnosis', id: event.diagnosisId }, fileName: null, existing: false, missingImages: 0 };
    default:
      return null;
  }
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

/** 되돌리기 토스트. [되돌리기]가 있으므로 저절로 사라지지 않고, [닫기]를 누르거나 다른 묶음이나 진단을 완료해 바뀔 때까지 남는다. */
function useUndoToast(): [UndoToastState | null, (toast: UndoToastState | null) => void] {
  return useState<UndoToastState | null>(null);
}
