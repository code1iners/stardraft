import type { BundleContext } from '../flow/bundle-context';
import { mentionLocationKey, type Mention, type MentionLocation } from '../detection/mention';
import type { Draft, DraftFailure, Regeneration, RunRecord } from '../drafts/draft';
import { compareAlarmIds } from '../flow/alarm-id';
import { flowTimeToEpochMs } from '../flow/flow-time';
import { isPostBody } from '../flow/mention-place';
import type { MyAnswer } from '../flow/mention-judgement';

/** 멘션 묶음의 상태. */
export type BundleStatus =
  /** 생성 중. 초안 실행이 대기열에 있거나 돌고 있다. */
  | 'generating'
  /** 준비됨. 초안이 있고 사용자 행동을 기다린다. */
  | 'ready'
  /** 저장소 대기. 초안 없이 저장소 매핑 필요나 저장소 확인 필요로 기다린다. 사유는 묶음의 `repoCheck`에 있다. */
  | 'repo-check-needed'
  /** 게시 중. 게시 취소 카운트다운(5초)이나 게시 요청 중이다. 게시 기록이 없으면 카운트다운 중이다. */
  | 'posting'
  /** 실패. 생성이 실패했다(시간 초과, 취소함, 빈 초안, 구조 실패 등). */
  | 'failed'
  /** 게시 실패. 게시 요청이 실패했다. 초안은 그대로 있고, 사유는 게시 기록에 있다. 편집해 다시 게시하거나 완료할 수 있다. */
  | 'post-failed'
  /** 게시됨. 이 PC가 게시했고 올라간 글의 ID가 게시 기록에 있다. 사용자가 완료할 때까지 남고, 다시 편집하거나 게시할 수 없다. */
  | 'posted'
  /** 완료함. 사용자가 [완료]를 눌렀다. 게시한 뒤 완료했으면 게시 기록에 올라간 글의 ID가 남아 있다. */
  | 'completed'
  /** 이미 답함. Flow에 내 답이 있어 자동으로 옮겨졌다. 초안이 있으면 편집본까지 그대로 둔다. */
  | 'already-answered'
  /** 원문 사라짐. 멘션이 모두 사라졌다(삭제, 내 표기 제거, 접근 불가, 머리 댓글 삭제). 초안이 있으면 그대로 둔다. */
  | 'source-gone'
  /** 담당 해제. 초안이 생기기 전에 내가 담당자에서 빠진 것을 확인해 생성을 멈췄다. 해제 사유는 배정 자료(`unassignedAt`)에 따로 둔다. */
  | 'unassigned';

/** 펼친 창의 목록 묶음 하나. 검토 대기·생성 중·실패·게시됨·처리됨이다. */
export type BundleListGroup = 'awaiting-review' | 'generating' | 'failed' | 'posted' | 'processed';

/** 멘션 묶음이 상태에 따라 펼친 창의 어느 목록 묶음에 드는지 돌려준다. */
export function listGroupOf(status: BundleStatus): BundleListGroup {
  switch (status) {
    case 'generating':
      return 'generating';
    case 'ready':
    case 'repo-check-needed':
    case 'posting':
      return 'awaiting-review';
    case 'failed':
    case 'post-failed':
      return 'failed';
    case 'posted':
      return 'posted';
    case 'completed':
    case 'already-answered':
    case 'source-gone':
    case 'unassigned':
      return 'processed';
  }
}

/** 처리됨 상태. 완료함·이미 답함·원문 사라짐·담당 해제다. */
export type ProcessedStatus = Extract<BundleStatus, 'completed' | 'already-answered' | 'source-gone' | 'unassigned'>;

/** 처리됨(완료함·이미 답함·원문 사라짐·담당 해제)인지 본다. 처리됨 묶음은 작은 창 대기열에 없고 되돌릴 수만 있다. 게시됨은 처리됨이 아니다. */
export function isProcessed(status: BundleStatus): status is ProcessedStatus {
  return listGroupOf(status) === 'processed';
}

/**
 * Flow에 내 답이 생겼거나 멘션이 사라져 자동으로 처리됨이 된 상태(이미 답함, 원문 사라짐)인지 본다. 되돌릴 때 그 까닭을 기록해 이후 판정에서 뺀다.
 * 담당 해제도 자동으로 옮겨지지만 뺄 답이나 사라진 멘션이 없고, 되돌리면 생성 직전에 담당 여부를 다시 확인하므로 넣지 않는다.
 */
export function isAutoProcessed(status: BundleStatus): boolean {
  return status === 'already-answered' || status === 'source-gone';
}

/** 아직 볼 것이 남은 상태인지 본다. 게시됨도 처리됨도 아니다. */
export function isUnfinished(status: BundleStatus): boolean {
  return status !== 'posted' && !isProcessed(status);
}

/** 이 PC가 게시한 글이 있는지 본다. 게시됨이거나 게시한 뒤 완료한 묶음이다. */
export function hasPostedAnswer(bundle: Pick<MentionBundle, 'posting'>): boolean {
  return bundle.posting !== null && bundle.posting.postedId !== null;
}

/**
 * 준비된 뒤의 변화 감시 대상인지 본다. 사용자 행동을 기다리는 준비됨·실패·게시 실패·저장소 확인 필요다.
 * 생성 중 묶음은 생성이 끝난 뒤 첫 주기부터 보고, 게시 중 묶음은 게시가 다룬다.
 */
export function isWatched(status: BundleStatus): boolean {
  return status === 'ready' || status === 'failed' || status === 'post-failed' || status === 'repo-check-needed';
}

/** 초안을 내보낼 수 있는 상태. 만드는 중이거나 게시하는 중에는 내용이 덜 정해져 넘기지 않는다. */
const EXPORTABLE_STATUSES: ReadonlySet<BundleStatus> = new Set([
  'ready',
  'post-failed',
  'posted',
  'completed',
  'already-answered',
  'source-gone',
  'unassigned',
]);

/** 초안을 작업 지시서 파일로 내보낼 수 있는지 본다. 초안이 있어야 하고, 생성 중과 게시 중(카운트다운 포함)에는 할 수 없다. */
export function canExportBundle<T extends Pick<MentionBundle, 'status' | 'draft'>>(bundle: T): bundle is T & { draft: Draft } {
  return bundle.draft !== null && EXPORTABLE_STATUSES.has(bundle.status);
}

/** 저장소 선택 창으로 고른 구성으로 만들 수 있는 상태인지 본다. 준비됨(다른 저장소로 다시 만들기)과 저장소 확인 필요(저장소를 골라 만들기)다. */
export function canPickRepos(status: BundleStatus): boolean {
  return status === 'ready' || status === 'repo-check-needed';
}

/**
 * 저장소가 정해지지 않은 초안인지 본다. 초안은 있는데 사용자가 고른 저장소도 Flow 프로젝트의 저장소 매핑(`mapped`)도 없다.
 * 자동 선택으로 만든 기존 초안이나, 매핑으로 만든 뒤 매핑을 지운 초안이다. 이 초안은 검토와 게시는 되지만 다시 만들 저장소가 없다.
 */
export function isRepoUndetermined(bundle: Pick<MentionBundle, 'draft' | 'userRepos'>, mapped: boolean): boolean {
  return bundle.draft !== null && bundle.userRepos === null && !mapped;
}

/** 초안을 편집하고 받는 사람을 뺄 수 있는 상태인지 본다. 준비됨과 게시 실패다. */
export function canEditDraft(status: BundleStatus): boolean {
  return status === 'ready' || status === 'post-failed';
}

/** 초안을 다시 만들 수 있는 상태인지 본다(다시 만들기, 지시 덧붙이기, 요구 고치기). 준비됨이다. 게시 실패는 편집과 다시 게시만 한다. */
export function canRegenerate(status: BundleStatus): boolean {
  return status === 'ready';
}

/** [게시]나 [다시 게시]로 게시를 시작할 수 있는 상태인지 본다. 준비됨과 게시 실패다. 게시 중이면 이미 게시하고 있다. */
export function canPost(status: BundleStatus): boolean {
  return status === 'ready' || status === 'post-failed';
}

/**
 * 사용자가 초안·요구·지시 가운데 하나라도 손댔는지 본다. 편집본이 있거나, 요구를 고쳤거나, 지시를 덧붙였으면 손댄 것이다.
 * 받는 사람을 뺀 것은 손댐이 아니다. 받는 사람은 초안 텍스트 밖에 있어 다시 만들어도 덮어쓰지 않기 때문이다.
 */
export function isDraftTouched(bundle: Pick<MentionBundle, 'editedText' | 'fixedRequirement' | 'directives'>): boolean {
  return bundle.editedText !== null || bundle.fixedRequirement !== null || bundle.directives.length > 0;
}

/**
 * 저장소 대기(`repo-check-needed`)의 사유. 저장소 매핑 필요(`unmapped`)와 저장소 확인 필요(`missing-folders`)가 지금의 두 상태다.
 * 자동 선택 때 쓰던 옛 사유(후보 없음, 확신 없음, 코드와 무관함)는 없다. 저장된 옛 사유는 읽을 때 저장소 매핑 필요로 보고, 앱을 켤 때 한 번 다시 판정해 맞는 상태로 옮긴다.
 */
export type RepoCheck =
  /** 저장소 매핑 필요. 매핑도 사용자가 고른 저장소도 없어 기다린다. 그 Flow 프로젝트에 매핑이 저장되면 저절로 생성 중이 된다. */
  | { kind: 'unmapped' }
  /** 저장소 확인 필요. 정해 둔 저장소(매핑이나 사용자가 고른 구성)에 연결된 폴더 가운데 없는 것이 있다. 화면 사유는 "연결된 저장소 폴더를 찾을 수 없음"이다. */
  | {
      kind: 'missing-folders';
      /** 찾을 수 없는 폴더의 절대 경로. */
      paths: string[];
    };

/** 저장소 대기 묶음을 프로젝트와 사유(저장소 매핑 필요, 저장소 확인 필요)별로 묶는 키. 바닥 줄 글의 건수를 센다. */
export function repoWaitKey(bundle: Pick<MentionBundle, 'projectId' | 'repoCheck'>): string {
  return `${bundle.projectId}\u0000${bundle.repoCheck?.kind === 'missing-folders' ? 'missing-folders' : 'unmapped'}`;
}

/** 묶음에 든 멘션. */
export interface BundledMention extends Mention {
  /**
   * 내가 Flow에서 이 멘션보다 나중에 답해 묶음에서 빠졌는지 여부.
   * 빠진 멘션도 기록에는 남지만 묶음의 대기열 순서와 받는 사람에는 들지 않는다.
   */
  answered: boolean;
  /**
   * Flow에서 사라져(지워짐, 수정되어 내 표기가 빠짐, 볼 수 없음) 묶음에서 빠졌는지 여부. 준비된 뒤의 변화 감시가 정한다.
   * 빠진 멘션도 기록에는 남지만 묶음의 대기열 순서와 받는 사람에는 들지 않는다.
   */
  gone: boolean;
  /** 원문 사라짐에서 되돌릴 때 사라진 것으로 기록해, 이후 사라짐 판정에서 빼는 멘션인지 여부. 참이면 `gone`은 늘 거짓이다. */
  goneExcluded: boolean;
}

/** 묶음에 기록한 내 답. "이미 답함" 판정을 뒷받침한 답이다. */
export interface RecordedAnswer extends MyAnswer {
  /** 묶음을 되돌릴 때 기록해, 이후 "이미 답함" 판정에서 빼는 답인지 여부. 같은 답으로 다시 처리됨이 되지 않게 한다. */
  excluded: boolean;
}

/** 게시 실패의 사유. 상세 머리에 쉬운 말 한 줄로 보인다. */
export type PostFailureReason =
  /** `403`. 이 글에 댓글을 쓸 권한이 없다. */
  | 'forbidden'
  /** `404`, `412`. 게시물이나 머리 댓글이 지워졌다. */
  | 'gone'
  /** `400`, `422`와 그 밖의 거절. Flow가 글을 받지 않았다(길이 등). */
  | 'rejected'
  /** `429`가 `Retry-After`만큼 기다려 다시 보낸 뒤에도 왔다. */
  | 'rate-limited'
  /** 응답이 없거나 `5xx`였고, 그 자리를 다시 조회해도 게시 본문과 같은 내 글이 없었다. */
  | 'no-response'
  /** 게시 요청의 응답을 받기 전에 앱이 꺼졌고, 다시 켠 뒤 그 자리를 조회해도 게시 본문과 같은 내 글이 없었다. */
  | 'app-quit';

/**
 * 게시 기록. 게시 요청을 보내기 직전에 게시 본문과 보낸 시각을 먼저 적고, 성공하면 올라간 글의 ID를, 실패하면 사유를 더한다.
 * 결과(`postedId`, `failure`)가 모두 없는 기록은 요청을 보냈지만 올라갔는지 아직 모르는 것이다.
 */
export interface PostingRecord {
  /** 게시 본문. Flow에 보낸 문자열 그대로다. */
  body: string;
  /** 게시 요청을 보낸 시각(Unix epoch 밀리초). 요청을 보내기 직전에 적는다. */
  sentAt: number;
  /** 올라간 글의 ID. 본문 묶음이면 새 댓글의 `commentId`, 댓글 스레드 묶음이면 대댓글의 `replyId`다. 결과를 받기 전이면 `null`. */
  postedId: string | null;
  /** 게시 실패의 사유. 게시 실패가 아니면 `null`. */
  failure: PostFailureReason | null;
  /**
   * 이 글이 답한 멘션 위치. 게시를 누를 때 조회한 내용에 있던 묶음의 멘션이다. 그 조회가 실패했거나 늦어 결과 없이 게시했으면
   * 게시 요청을 보낼 때 묶음에 남은 멘션이다. 이 PC가 게시한 글은 이 멘션에만 답한 것으로 보고 "이미 답함"을 판정한다.
   */
  answeredMentions: MentionLocation[];
}

/** 응답이 없어 그 자리를 다시 조회해 정하는 게시가, 같은 글을 찾지 못했을 때의 게시 실패 사유. 응답 없음이나 앱 종료다. */
export type UnconfirmedPostReason = Extract<PostFailureReason, 'no-response' | 'app-quit'>;

/** 게시 요청을 보내기 전의 게시 중 묶음인지 본다. 카운트다운 중이거나, 카운트다운이 끝나 게시를 누를 때의 확인을 기다리는 중이다. */
export function isBeforePostRequest(bundle: Pick<MentionBundle, 'status' | 'posting'>): boolean {
  return bundle.status === 'posting' && bundle.posting === null;
}

/**
 * 게시하지 않은 초안이 있는지 본다. 비밀 파일 패턴을 추가하면 이 초안의 근거를 다시 검사한다.
 * 게시한 글이 있는 묶음(게시됨, 게시한 뒤 완료함)과 게시 요청을 이미 보낸 게시 중은 빼고, 처리됨이어도 되돌려 게시할 수 있는 초안은 넣는다.
 */
export function hasUnpostedDraft(bundle: Pick<MentionBundle, 'draft' | 'status' | 'posting'>): boolean {
  if (bundle.draft === null || hasPostedAnswer(bundle)) return false;
  return bundle.status !== 'posting' || isBeforePostRequest(bundle);
}

/** 게시 요청을 보냈지만 올라갔는지 아직 모르는 게시 중 묶음인지 본다. 보내기 전 기록은 있고 결과(올라간 글의 ID, 실패 사유)가 없다. */
export function isPostOutcomePending<T extends Pick<MentionBundle, 'status' | 'posting'>>(bundle: T): bundle is T & { posting: PostingRecord } {
  return bundle.status === 'posting' && bundle.posting !== null && bundle.posting.postedId === null && bundle.posting.failure === null;
}

/** 게시를 누를 때의 확인이 게시를 멈춘 까닭. 창은 이것으로 "게시하지 않았습니다: …" 토스트를 띄운다. */
export type PostStop =
  /** Flow에 이미 내 답이 있어 "이미 답함"으로 옮겼다. */
  | { kind: 'already-answered' }
  /** 멘션이 모두 사라져 "원문 사라짐"으로 옮겼다. */
  | { kind: 'source-gone' }
  /** 내가 담당자에서 빠진 것을 확인해, 초안을 둔 채 준비됨으로 돌려 게시를 막았다. */
  | { kind: 'unassigned' }
  /**
   * [게시]를 누를 때 화면에 없던 변화가 있어 준비됨으로 돌렸다. 확인이 끝나기 전에 합쳐진 새 멘션 수,
   * 화면에 보이던 내용 뒤에 새로 생긴 글 수(나를 멘션한 글 포함), 원문 수정 여부, 새로 사라진 멘션 수다.
   */
  | { kind: 'changed'; newMentionCount: number; newWritingCount: number; edited: boolean; goneMentionCount: number }
  /** 카운트다운 중에 비밀 파일 패턴을 추가했더니 초안의 근거가 그 패턴에 맞아, 결과를 버리고 "비밀 파일을 근거로 듦" 실패로 옮겼다. */
  | { kind: 'secret-evidence' };

/** 이 PC가 게시한 글마다 그 글이 답한 멘션 위치(`mentionLocationKey`). 글의 ID(`commentId`·`replyId`)로 찾는다. */
export type PostedAnswerRanges = ReadonlyMap<string, ReadonlySet<string>>;

/** 멘션 묶음 자리. 같은 댓글 스레드(`remarkId`가 댓글)나 같은 게시물 본문(`remarkId`가 `"-1"`)이다. */
export type BundlePlace = Pick<MentionLocation, 'postId' | 'remarkId'>;

/** 담당 업무 초안의 감지 근거. 직접 멘션과 별도로 보존한다. */
export interface TaskAssignment {
  /** 계정별로 구별하는 업무 ID. */
  taskId: string;
  /** 업무 작성자. 기본 받는 사람이다. */
  authorId: string;
  /** 작성자 표시 이름. */
  authorName: string;
  /**
   * 배정 시점 근거의 서버 시각(Flow 형식). 생성 시 지정은 업무 작성 시각, 생성 후 지정은 나를 추가한 담당 변경 기록의 시각이다.
   * 이 시각보다 뒤에 쓴 내 글만 "이미 답함"의 근거다. 근거 없이 만든 예전 묶음에는 없고, 그때는 판정하지 않는다.
   */
  assignedAt?: string;
  /**
   * `assignedAt`이 배정 근거 없이 WORKER 알림 시각으로 대신한 추정인지 여부. 최근 멘션 확인에서 근거 없는 업무를 골라 만든 수동 요청 묶음만 참이고,
   * 상세가 배정 시각을 "추정"으로 보인다. 근거 시각이면 두지 않는다.
   */
  assignedAtEstimated?: boolean;
  /**
   * 내가 이 업무의 담당자에서 빠진 것을 확인한 시각(PC 시각, Unix epoch 밀리초). 묶음 상태와 따로 둔다.
   * 다시 담당자로 확인되면 지운다. 조회하지 못했거나 담당자를 읽을 수 없으면 바꾸지 않아, 한 번 확인한 해제는 다시 담당으로 확인될 때까지 게시를 막는다.
   * Flow 시각인 `assignedAt`과 달리 해제 시각은 Flow가 주지 않아 확인한 PC 시각을 쓴다.
   */
  unassignedAt?: number;
}

/**
 * 담당 해제로 생성과 게시를 막는 묶음인지 본다. 내가 담당자에서 빠진 것이 확인됐고, 묶음에 남은 직접 멘션이 없다.
 * 본문 멘션과 합친 묶음은 직접 멘션이 남아 있으면 멘션 답변으로 계속 유효하다.
 */
export function isUnassignedBlocked(bundle: Pick<MentionBundle, 'assignment' | 'mentions'>): boolean {
  return bundle.assignment?.unassignedAt !== undefined && activeMentions(bundle).length === 0;
}

/**
 * Flow에서 확인한 지금 담당 여부(`assigned`)를 배정 자료에 반영한다. 빠졌으면 처음 확인한 시각을 남기고, 다시 담당이면 지운다.
 * 담당 업무가 아니거나 담당 여부를 알 수 없으면(`null`) 그대로 둔다. 조회 실패를 담당 해제로 기록하지 않기 위해서다.
 */
export function withAssigneeCheck(assignment: TaskAssignment | undefined, assigned: boolean | null, now: number): TaskAssignment | undefined {
  if (!assignment || assigned === null) return assignment;
  if (assigned) {
    /** 해제 기록을 지운 배정 자료. */
    const reassigned = { ...assignment };
    delete reassigned.unassignedAt;
    return reassigned;
  }
  return { ...assignment, unassignedAt: assignment.unassignedAt ?? now };
}

/**
 * 멘션 묶음. 같은 댓글 스레드나 같은 게시물 본문에서 온, 아직 처리하지 않은 멘션의 모음이다.
 * 초안·상태·트레이 검토 수·대기열 위치는 모두 묶음 단위다.
 */
export interface MentionBundle extends BundlePlace {
  /** 담당 업무 초안이면 배정 자료. 기존 멘션 묶음에는 없다. */
  assignment?: TaskAssignment;
  /** 묶음 ID. 저장할 때 정해지고 다시 쓰지 않는다. */
  id: number;
  /** 멘션이 온 Flow 프로젝트 ID. */
  projectId: string;
  /** 상태. */
  status: BundleStatus;
  /** 게시물 제목. 모르면 빈 문자열. */
  postTitle: string;
  /** "Flow에서 열기" 주소(게시물의 `connectUrl`). 모르면 `null`. */
  connectUrl: string | null;
  /** 묶음에 든 멘션. 알림 시각 순서다. */
  mentions: BundledMention[];
  /** 묶음 자리에서 찾은 내 답 가운데 멘션보다 나중에 쓴 것과, 되돌릴 때 기록한 것. */
  answers: RecordedAnswer[];
  /**
   * 지금 초안이나 상태를 만든 뒤에 합쳐진 새 멘션 수. 작은 창에 "새 멘션 1건"으로 보인다.
   * 생성 중 묶음에 합친 멘션은 이번 초안에 들어가므로 세지 않는다.
   */
  newMentionCount: number;
  /** 묶음을 만든 시각(Unix epoch 밀리초). */
  createdAt: number;
  /** 처리한 시각(Unix epoch 밀리초). 처리됨이 아니면 `null`. */
  processedAt: number | null;
  /**
   * 마지막으로 Flow에서 조회한 맥락. 초안을 만들 때 넘긴 Flow 내용이라, 준비된 뒤의 변화 감시가 이것과 비교한다(비교 기준).
   * 원문 영역의 "스레드 보기"도 이것을 보인다. 아직 조회하지 못했으면 `null`.
   */
  context: BundleContext | null;
  /**
   * 준비된 뒤의 변화 감시가 마지막으로 조회한 맥락. 초안이 있는 묶음만 두고, 비교 기준(`context`)과 견주어 초안을 만든 뒤의 새 글과 수정된 원문을 가린다.
   * 원문 영역은 이것을 지금 내용으로 보인다. 아직 감시하지 않았거나 비교 기준이 바뀌었으면 `null`.
   */
  watchedContext: BundleContext | null;
  /** 저장소 대기의 사유. 저장소 대기가 아니거나 사유가 남지 않은 옛 묶음이면 `null`. */
  repoCheck: RepoCheck | null;
  /**
   * 사용자가 저장소 선택 창에서 고른 구성(절대 경로). 첫 저장소가 초안 실행의 cwd가 된다.
   * 있으면 저장소 매핑 대신 이 구성으로 초안 실행만 돌린다. 저장소 매핑은 아니고, 고른 적이 없으면 `null`.
   */
  userRepos: string[] | null;
  /** 초안 실행이 만든 초안(원래 초안). 아직 없으면 `null`. */
  draft: Draft | null;
  /**
   * 편집본. 사용자가 편집기에서 고친 텍스트다. 고치지 않았거나 원래 초안과 같아졌으면 `null`이고, 그때 편집기 텍스트는 원래 초안에서 만든다.
   * 초안이 바뀌거나 지워지면 함께 지운다.
   */
  editedText: string | null;
  /** 사용자가 받는 사람에서 ×로 뺀 사람의 Flow 사용자 ID. 뺀 순서다. */
  removedRecipients: string[];
  /** 이 묶음에 지금까지 덧붙인 지시. 덧붙인 순서다. 요구를 고치거나 저장소를 바꾸면 비운다. */
  directives: string[];
  /** 사용자가 고친 요구. 요구 고치기로 다시 만드는 중이거나 그렇게 만든 초안이면 그 요구이고, 다른 재생성을 하면 지운다. 고친 적이 없으면 `null`. */
  fixedRequirement: string | null;
  /** 생성 중 묶음을 다시 만드는 재생성. 처음 만드는 묶음이거나 저장소 선택 창으로 다시 만들면 `null`. */
  regeneration: Regeneration | null;
  /** 생성이 실패한 까닭. 실패가 아니면 `null`. */
  failure: DraftFailure | null;
  /** 실행 기록. 실행한 순서다. */
  runs: RunRecord[];
  /** 게시 기록. 게시 요청을 보내기 전이거나(카운트다운 중 포함) 게시하지 않았으면 `null`. */
  posting: PostingRecord | null;
  /**
   * 카운트다운 중에 앱이 꺼져, 다시 켤 때 게시하지 않고 준비됨으로 돌렸는지 여부. 참이면 상세 머리에 "앱이 꺼져서 게시하지 않았습니다"를 보인다.
   * 다시 [게시]하거나, 다시 만들거나, 처리됨에서 되돌리면 지운다.
   */
  quitDuringCountdown: boolean;
  /**
   * 최근 멘션 확인에서 사용자가 골라 만든 수동 요청 묶음인지 여부. 게시할 수 있는 실제 묶음이고 감지 기준점을 옮기지 않는다.
   * 초안 실행 직전에 "이미 답함"을 판정하지 않으며, 대기열에서는 사용자 행동 자리에 든다.
   */
  manual: boolean;
  /** 마지막으로 내보낸 기록. 다시 만들거나 완료해도 남고, 최소 기록에는 옮기지 않는다. 내보낸 적이 없으면 `null`. */
  lastExport: BundleExport | null;
}

/** 묶음의 초안을 작업 지시서 파일로 내보낸 기록. */
export interface BundleExport {
  /** 내보낸 마크다운 파일의 절대 경로. 렌더러와 로그에 넘기지 않는다. */
  path: string;
  /** 내보낸 시각(Unix epoch 밀리초). */
  at: number;
  /** 파일에 담은 자료의 지문. 지금 자료의 지문과 같으면 새로 만들지 않고 이 파일을 보인다. */
  fingerprint: string;
}

/**
 * 최소 기록. 처리됨 목록에서 빠진 묶음의 ID와 상태만 남긴 것이다. 송신자 이름과 글 내용은 넣지 않는다.
 * 같은 멘션 위치에서 다시 온 알림을 막고, 이 PC가 게시한 글이 답한 범위로 "이미 답함"을 판정하는 데 쓴다. 계정이 바뀔 때까지 남는다.
 */
export interface MinimalRecord extends BundlePlace {
  /** 빠지기 전 묶음의 ID. */
  bundleId: number;
  /** 묶음에 있던 멘션 위치 전부. 이미 답함으로 빠지거나 사라진 멘션도 넣는다. */
  mentions: MentionLocation[];
  /** 마지막 상태. */
  status: ProcessedStatus;
  /** 처리한 시각(Unix epoch 밀리초). */
  processedAt: number;
  /** 이 PC가 게시한 글. 게시하지 않고 처리했으면 `null`. */
  posted: PostedAnswer | null;
}

/** 이 PC가 게시한 글과 그 글이 답한 범위. */
export interface PostedAnswer {
  /** 올라간 글의 ID(`commentId`·`replyId`). */
  postedId: string;
  /** 그 글이 답한 멘션 위치. 게시 기록의 `answeredMentions`와 같다. */
  answeredMentions: MentionLocation[];
}

/** 아직 저장하지 않아 ID가 없을 수 있는 묶음. 새 묶음은 저장할 때 ID를 받는다. */
export type UnsavedBundle = Omit<MentionBundle, 'id'> & { id: number | null };

/** 묶음 자리를 한 문자열로 나타낸다. 같은 자리를 가려낼 때 쓴다. */
export function bundlePlaceKey({ postId, remarkId }: BundlePlace): string {
  return JSON.stringify([postId, remarkId]);
}

/**
 * 묶음에 든 멘션 위치 전부를 한 문자열로 나타낸다. 이미 답함으로 빠진 멘션도 넣어, 판정이 바뀌어도 같은 값이다.
 * 초안 실행을 시작한 뒤 새 멘션이 합쳐졌는지 가려낼 때 쓴다.
 * 본문 멘션은 넣지 않는다. 본문 자리에는 그 하나뿐이라 새 요청이 아니고, 담당 업무 묶음에 늦게 합쳐져도 같은 본문에 답하는 실행을 다시 하지 않는다.
 */
export function mentionSetKey(bundle: Pick<MentionBundle, 'mentions'>): string {
  return bundle.mentions.filter((mention) => !isPostBody(mention)).map(mentionLocationKey).sort().join('\n');
}

/** 두 멘션을 알림 시각, 같으면 `alarmId` 크기로 비교한다. */
export function compareMentions(a: Mention, b: Mention): number {
  if (a.registeredDateTime !== b.registeredDateTime) return a.registeredDateTime < b.registeredDateTime ? -1 : 1;
  return compareAlarmIds(a.alarmId, b.alarmId);
}

/** 묶음에 남은 멘션. "이미 답함"으로 빠진 멘션과 사라진 멘션을 뺀 것이다. */
export function activeMentions(bundle: Pick<MentionBundle, 'mentions'>): BundledMention[] {
  return bundle.mentions.filter((mention) => !mention.answered && !mention.gone);
}

/**
 * 묶음의 멘션마다 "이미 답함"을 다시 판정한다. 되돌릴 때 기록한 답은 세지 않는다.
 * 이 PC가 게시한 글(`postedRanges`에 있는 답)은 그 글이 답한 범위의 멘션에만 답한 것으로 보고 시각은 보지 않는다.
 * 그 밖의 답은 그 멘션보다 나중에 썼으면 답한 것이다. 시각은 Flow 시각끼리 비교하고(PC 시계는 쓰지 않음), 읽을 수 없거나 같은 초면 답하지 않은 것으로 본다.
 * 잘못 건너뛰면 멘션을 놓치지만, 잘못 만든 묶음은 한 번 완료하면 끝나기 때문이다.
 */
export function judgeAnswered(
  mentions: readonly BundledMention[],
  answers: readonly RecordedAnswer[],
  postedRanges: PostedAnswerRanges,
): BundledMention[] {
  /** 세는 답. */
  const counted = answers.filter((answer) => !answer.excluded);
  /** 시각으로 판정하는 답 가운데 가장 나중에 쓴 시각. */
  let latestAnswerAt: number | null = null;
  for (const answer of counted) {
    if (postedRanges.has(answer.answerId)) continue;
    /** 답을 쓴 시각. */
    const at = flowTimeToEpochMs(answer.registeredDateTime);
    if (at !== null && (latestAnswerAt === null || at > latestAnswerAt)) latestAnswerAt = at;
  }

  return [...mentions].sort(compareMentions).map((mention) => {
    /** 멘션 위치. */
    const location = mentionLocationKey(mention);
    /** 멘션 시각. */
    const at = flowTimeToEpochMs(mention.registeredDateTime);
    /** 이 PC가 게시한 글이 답한 범위에 드는지 여부. */
    const inPostedRange = counted.some((answer) => postedRanges.get(answer.answerId)?.has(location) === true);
    return { ...mention, answered: inPostedRange || (latestAnswerAt !== null && at !== null && latestAnswerAt > at) };
  });
}

/** 담당 업무 묶음에 배정 시점보다 뒤에 쓴 내 답이 있는지 본다. 되돌릴 때 뺀 답과 배정 시점 근거가 없는 묶음은 세지 않는다. */
export function answeredSinceAssignment(assignment: TaskAssignment | undefined, answers: readonly RecordedAnswer[]): boolean {
  /** 배정 시점. */
  const assignedAt = assignment?.assignedAt ? flowTimeToEpochMs(assignment.assignedAt) : null;
  if (assignedAt === null) return false;
  return answers.some((answer) => {
    /** 답을 쓴 시각. */
    const at = flowTimeToEpochMs(answer.registeredDateTime);
    return !answer.excluded && at !== null && at > assignedAt;
  });
}

/**
 * 작은 창 대기열 순서로 비교한다. 아직 볼 것이 남은 묶음이 먼저 오고, 가장 오래된 미처리 멘션 순이다.
 * 게시됨 묶음은 그 뒤에 게시한 순서로, 처리됨 묶음은 맨 뒤에 최근에 처리한 것부터 온다.
 */
export function compareBundles(a: MentionBundle, b: MentionBundle): number {
  /** 대기열의 단계. */
  const [aStage, bStage] = [queueStage(a), queueStage(b)];
  if (aStage !== bStage) return QUEUE_STAGES.indexOf(aStage) - QUEUE_STAGES.indexOf(bStage);
  if (aStage === 'posted') return (a.posting?.sentAt ?? 0) - (b.posting?.sentAt ?? 0) || a.id - b.id;
  if (aStage === 'processed') return (b.processedAt ?? 0) - (a.processedAt ?? 0) || b.id - a.id;

  /** 묶음마다 가장 오래된 미처리 멘션. 남은 멘션이 없으면 첫 멘션이다. */
  const [aFirst, bFirst] = [oldestMention(a), oldestMention(b)];
  if (aFirst && bFirst) return compareMentions(aFirst, bFirst) || a.id - b.id;
  return a.id - b.id;
}

/** 대기열의 단계. 앞에 오는 것부터다. 아직 볼 것이 남은 묶음, 게시됨, 처리됨이다. */
const QUEUE_STAGES = ['unfinished', 'posted', 'processed'] as const;

/** 묶음이 드는 대기열의 단계. */
function queueStage({ status }: MentionBundle): (typeof QUEUE_STAGES)[number] {
  if (isUnfinished(status)) return 'unfinished';
  return status === 'posted' ? 'posted' : 'processed';
}

/** 묶음에서 가장 오래된 미처리 멘션. 남은 멘션이 없으면 첫 멘션이다. */
function oldestMention(bundle: MentionBundle): BundledMention | undefined {
  /** 묶음에 남은 멘션. */
  const active = activeMentions(bundle);
  return [...(active.length > 0 ? active : bundle.mentions)].sort(compareMentions)[0];
}
