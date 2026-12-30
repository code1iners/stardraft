import { contextPostOf, isSourceGone, markContextMentions, type BundleContext, type BundleContextResult } from '../flow/bundle-context';
import { mentionLocationKey, mentionLocationOf, type Mention, type MentionLocation } from '../detection/mention';
import { isPostBody } from '../flow/mention-place';
import type { ContextFailureReason, Draft, DraftFailure, Regeneration, RegenerationPath, RunRecord } from '../drafts/draft';
import { findSecretEvidence } from '../drafts/draft-check';
import { flowTimeToEpochMs } from '../flow/flow-time';
import type { MyAnswer, PlaceLookup } from '../flow/mention-judgement';
import type { Logger } from '../logging/logger';
import type { Clock } from '../ports/clock';
import type { AppNotification, Notifier } from '../ports/notifier';
import type { AccountSwitchResult, StateStore } from '../ports/state-store';
import type { FlowEmployee } from '../ports/flow-api';
import { bundleRecipients, draftEditorText, isPostable, postableBody } from '../drafts/post-body';
import { isSameFlowUser } from '../flow/user-id';
import { missingFolders, type RepoResolution } from '../repos/repo-mappings';
import { SerialQueue } from '../serial-queue';
import type { RecentAssignment } from '../manual-check/recent-assignments';
import type { RecentMention } from '../manual-check/recent-mentions';
import { unseenChanges } from './bundle-changes';
import { ACCOUNT_RETENTION_MS, isExpired, minimalRecordOf } from './retention';
import {
  activeMentions,
  answeredSinceAssignment,
  bundlePlaceKey,
  canEditDraft,
  canPickRepos,
  canRegenerate,
  compareBundles,
  compareMentions,
  hasPostedAnswer,
  hasUnpostedDraft,
  isBeforePostRequest,
  isProcessed,
  isUnfinished,
  isAutoProcessed,
  isDraftTouched,
  isRepoUndetermined,
  isUnassignedBlocked,
  isWatched,
  judgeAnswered,
  listGroupOf,
  mentionSetKey,
  type BundledMention,
  type BundleExport,
  type BundleStatus,
  type MentionBundle,
  type MinimalRecord,
  type PostedAnswerRanges,
  type PostFailureReason,
  type PostStop,
  type RecordedAnswer,
  type TaskAssignment,
  type RepoCheck,
  type UnsavedBundle,
  withAssigneeCheck,
} from './mention-bundle';

/** 멘션 묶음에 필요한 포트. */
export interface MentionBundlesOptions {
  /** 묶음을 두는 상태 저장소. */
  stateStore: StateStore;
  /** 초안 준비됨과 저장소 대기(저장소 매핑 필요, 저장소 확인 필요)를 알릴 OS 알림. */
  notifier: Notifier;
  /** 묶음을 만들고 처리한 시각을 읽는 시계. */
  clock: Clock;
  /** 진단 로그. ID와 개수만 남긴다. */
  logger: Logger;
  /** 지금 키로 묶음 자리의 내 답을 Flow에서 조회한다. 쓸 키가 없거나 조회하지 못하면 `null`. 이미 답함에서 되돌릴 때 쓴다. */
  findMyAnswers: (place: Pick<MentionBundle, 'postId' | 'remarkId' | 'assignment'>) => Promise<MyAnswer[] | null>;
  /** 지금 키로 묶음의 맥락과 묶음 자리의 내 답을 Flow에서 새로 조회한다. 쓸 키가 없으면 `null`. */
  collectContext: (bundle: MentionBundle) => Promise<BundleContextResult | null>;
  /** Flow 프로젝트의 저장소 매핑을 지금 폴더 상태로 확인한다. 초안 없는 묶음을 생성 중으로 올릴지 정하고, 초안 실행 직전에 다시 확인한다. */
  resolveRepos: (projectId: string) => Promise<RepoResolution>;
  /** 저장소 대기 알림 본문에 넣을 프로젝트 이름. 모르거나 없으면 "이 프로젝트"로 쓴다. */
  projectTitleOf?: (projectId: string) => string | null;
}

/**
 * 생성을 시작할 때 읽을 저장소를 확인한 결과. 사용자가 저장소 선택 창에서 고른 구성이 있으면 그 구성(`user`)을,
 * 없으면 저장소 매핑을 보고 매핑의 폴더가 모두 있으면 그 저장소(`mapped`)를 읽는다. 자동 선택은 없다.
 */
export type RunRepos = Extract<RepoResolution, { kind: 'mapped' }> | { kind: 'user'; repos: string[] };

/**
 * 묶음의 읽을 저장소를 지금 폴더 상태로 확인한 결과. 읽을 수 있으면 `RunRepos`이고, 아니면 저장소 대기의 두 상태다.
 * `unmapped`는 매핑도 고른 저장소도 없음(저장소 매핑 필요), `missing-folders`는 정해 둔 저장소의 폴더가 없음(저장소 확인 필요)이다.
 */
export type BundleRepoResolution = RunRepos | Exclude<RepoResolution, { kind: 'mapped' }>;

/** 최근 멘션 확인에서 고른 항목의 결과. 새로 만든 수동 요청 묶음이나, 그 위치에 이미 있어 대신 연 묶음의 ID다. */
export type ManualRequestResult = { kind: 'created' | 'existing'; bundleId: number };

/** 최근 멘션 확인 목록의 한 줄이 가리키는 위치의 기존 기록. 묶음(상태 포함), 최소 기록만 남음, 없음이다. */
export type ManualPlace = { kind: 'bundle'; bundleId: number; status: BundleStatus } | { kind: 'record' } | { kind: 'none' };

/** 준비됨 묶음을 다시 만드는 사용자 행동. 다시 만들기, 지시를 덧붙여 다시 만들기, 요구 고치기다. */
export type RegenerationRequest =
  | { path: 'again' }
  /** 덧붙일 지시. 앞뒤 공백을 떼고 비어 있으면 받지 않는다. */
  | { path: 'directive'; directive: string }
  /** 고친 요구. 앞뒤 공백을 떼고 비어 있으면 받지 않는다. */
  | { path: 'requirement'; requirement: string };

/** 초안 실행 직전 준비의 결과. */
export type RunPreparation =
  /** 맥락을 새로 조회해 비교 기준으로 저장했다. 묶음은 이미 답한 멘션을 뺀 지금 상태다. */
  | { kind: 'prepared'; bundle: MentionBundle; context: BundleContext }
  /** Flow에 이미 내 답이 있어 초안 없이 처리됨의 "이미 답함"으로 옮겼다. */
  | { kind: 'answered' }
  /** 내가 담당자에서 빠진 것을 확인해 초안 없이 처리됨의 "담당 해제"로 옮겼다. */
  | { kind: 'unassigned' }
  /** 쓸 키가 없거나 Flow가 키를 거부해(`401`) 맥락을 조회하지 못했다. 묶음의 실패가 아니라 "키 확인 필요"를 풀 일이다. */
  | { kind: 'key-unusable' }
  /**
   * 지금 Flow에 닿지 못했다(네트워크 오류, 요청 한도 `429`). 묶음의 실패가 아니라 잠시 뒤 다시 조회할 일이다.
   * `retryAfterMs`는 요청 한도일 때 Flow가 알려 준 기다릴 시간이고, 모르면 `null`.
   */
  | { kind: 'flow-unreachable'; retryAfterMs: number | null }
  /** 맥락을 조회하지 못했다. */
  | { kind: 'unavailable'; reason: ContextFailureReason }
  /** 묶음이 없거나 더는 생성 중이 아니다. */
  | { kind: 'skipped' };

/**
 * 게시를 누를 때의 확인 결과.
 * - `passed`: 조회했고 멈출 까닭이 없다. 그대로 게시한다.
 * - `unchecked`: 조회하지 못했다(쓸 키 없음, 네트워크 오류, `5xx`, `429`, `401`, 예외). 이 확인은 안전망이라 그대로 게시한다.
 * - `stopped`: 게시를 멈추고 묶음을 옮겼다. 멈춤 알림(`onPostStopped`)이 함께 간다.
 * - `skipped`: 묶음이 더는 이 확인을 기다리는 게시 중이 아니다(취소, 새 멘션이 합쳐져 멈춤, 늦어서 결과 없이 게시함).
 */
export type PostCheckOutcome = 'passed' | 'unchecked' | 'stopped' | 'skipped';

/** 게시 중 묶음의 게시를 누를 때의 확인. 메모리에만 두어, 앱이 꺼져 카운트다운이 끊기면 함께 버린다. */
interface PostCheck {
  /** 확인이 끝났는지 여부. 끝난 뒤 들어온 멘션은 합치지 않고 새 묶음이 된다. */
  finished: boolean;
  /** 조회한 내용에 있던 묶음의 멘션 위치. 이 PC가 게시한 글이 답한 범위로 저장한다. 조회하지 못했으면 `null`. */
  answeredMentions: MentionLocation[] | null;
}

/**
 * 멘션 묶음. 감지한 멘션을 묶음 자리(`postId`, `remarkId`)로 묶고, 초안 실행의 결과와 완료·되돌리기를 저장한다.
 * 작은 창 대기열, 펼친 창 목록, 트레이 표시, OS 알림이 이 상태를 따른다. 초안 실행은 초안 대기열이 돌리고 결과를 여기에 맡긴다.
 * 묶음을 바꾸는 일은 감지, 초안 대기열, 사용자 행동이 서로 끼어들지 않게 맡긴 순서대로 하나씩 한다.
 */
export class MentionBundles {
  /** 저장한 묶음 전부. 저장소와 같은 내용을 들고 있다. */
  private bundles: MentionBundle[] = [];
  /** 처리됨 목록에서 빠진 묶음의 최소 기록 전부. 저장소와 같은 내용을 들고 있다. */
  private minimalRecords: MinimalRecord[] = [];
  /** 묶음을 바꾸는 일을 하나씩 하는 줄. */
  private readonly lane = new SerialQueue();
  /** 묶음이 바뀔 때 부를 함수. */
  private readonly listeners = new Set<() => void>();
  /** 묶음마다 마지막으로 시작한 맥락 조회의 번호. 늦게 끝난 옛 조회가 새 조회의 결과를 덮지 않게 한다. */
  private readonly contextRequests = new Map<number, number>();
  /** 다음 맥락 조회의 번호. */
  private nextContextRequest = 1;
  /** 카운트다운 중인 게시 중 묶음마다 게시를 누를 때의 확인. 게시 요청을 보내거나 게시를 멈추면 지운다. */
  private readonly postChecks = new Map<number, PostCheck>();
  /** 게시를 누를 때의 확인이 게시를 멈출 때 부를 함수. */
  private readonly stopListeners = new Set<(bundleId: number, stop: PostStop) => void>();

  constructor(private readonly options: MentionBundlesOptions) {}

  /** 움직이는 계정의 저장한 묶음을 읽는다. 앱을 시작할 때 부른다. */
  load(): Promise<void> {
    return this.lane.run(async () => {
      this.bundles = await this.options.stateStore.listBundles();
      this.minimalRecords = await this.options.stateStore.listMinimalRecords();
      this.emit();
    });
  }

  /**
   * 다른 Flow 계정으로 바꾼다. 지금 계정의 기록은 지우지 않고 보관하며(떠날 때의 비밀 파일 패턴 `secretPatterns`와 함께),
   * 새 계정의 보관한 기록을 읽어 그 계정의 묶음만 보인다. 마지막으로 쓴 지 30일이 지난 계정은 먼저 지우므로, 그 계정이면 처음 넣는 계정처럼 시작한다.
   * 묶음을 바꾸는 다른 일과 끼어들지 않게 같은 줄에서 한다. 이 앞에 맡긴 일은 지금 계정에, 뒤에 맡긴 일은 새 계정에 한다.
   */
  switchAccount(account: FlowEmployee, secretPatterns: readonly string[]): Promise<AccountSwitchResult> {
    return this.lane.run(async () => {
      /** 바꾸는 시각. 떠나는 계정이 마지막으로 쓴 시각이 된다. */
      const now = this.options.clock.now();
      await this.deleteAccountsUnusedSince(now);
      /** 바꾼 결과. */
      const result = await this.options.stateStore.switchAccount(account, { now, secretPatterns });
      this.bundles = await this.options.stateStore.listBundles();
      this.minimalRecords = await this.options.stateStore.listMinimalRecords();
      // 떠난 계정의 게시를 누를 때의 확인과 맥락 조회는 버린다. 늦게 끝나도 새 계정의 묶음을 덮지 않는다.
      this.postChecks.clear();
      this.contextRequests.clear();
      this.options.logger.info('bundle.account-switched', { returning: result.returning, bundleCount: this.bundles.length });
      this.emit();
      return result;
    });
  }

  /** 마지막으로 쓴 지 30일이 지난 보관 계정의 기록 전체를 지운다. 보관 정리가 하루에 한 번, 계정을 바꾸기 전에 부른다. 지운 계정 수를 돌려준다. */
  deleteUnusedAccounts(): Promise<number> {
    /** 정리를 부른 시각. */
    const now = this.options.clock.now();
    return this.lane.run(() => this.deleteAccountsUnusedSince(now));
  }

  /** 줄 안에서 30일이 지난 보관 계정을 지운다. 사용자에게 알리지 않는다. */
  private async deleteAccountsUnusedSince(now: number): Promise<number> {
    /** 지운 계정 수. */
    const deleted = await this.options.stateStore.deleteAccountsUnusedBefore(now - ACCOUNT_RETENTION_MS);
    if (deleted > 0) this.options.logger.info('bundle.unused-accounts-deleted', { count: deleted });
    return deleted;
  }

  /**
   * 앱을 다시 켤 때 앱이 꺼지며 끊긴 묶음을 정리한다. 앱을 시작할 때 저장한 묶음을 읽은 뒤 한 번 부른다. 보관해 둔 계정으로 돌아왔을 때도 부른다.
   * 카운트다운 중이던 게시 중 묶음(보내기 전 기록이 없음)은 게시하지 않고 준비됨으로 돌리고 "앱이 꺼져서 게시하지 않았습니다"를 띄운다.
   * 게시를 누를 때 조회한 내용은 메모리에만 있어 이미 버려졌다.
   */
  recoverAfterRestart(): Promise<void> {
    return this.lane.run(async () => {
      /** 카운트다운 중이었다가 게시하지 않고 준비됨으로 돌린 묶음. */
      const returnedToReady = this.bundles
        .filter(isBeforePostRequest)
        .map((bundle): MentionBundle => ({ ...bundle, status: 'ready', quitDuringCountdown: true }));
      for (const bundle of returnedToReady) {
        await this.options.stateStore.saveBundle(bundle);
        this.bundles = this.bundles.map((item) => (item.id === bundle.id ? bundle : item));
        this.options.logger.info('bundle.posting-stopped-by-quit', { bundleId: bundle.id });
      }

      if (returnedToReady.length > 0) this.emit();
    });
  }

  /**
   * 지금까지 맡은 묶음 바꾸기(편집기 내용 저장, 게시 결과 기록 등)가 모두 끝나기를 기다린다.
   * 앱을 끝낼 때 `state.db`를 닫기 전에 불러, 마지막으로 친 편집기 내용을 잃지 않게 한다.
   */
  whenIdle(): Promise<void> {
    return this.lane.run(async () => {});
  }

  /** 묶음 전부. 작은 창 대기열 순서(가장 오래된 미처리 멘션 순)이고, 그 뒤에 게시됨 묶음이 게시한 순서로, 처리됨 묶음이 최근에 처리한 것부터 온다. */
  state(): MentionBundle[] {
    return [...this.bundles].sort(compareBundles).map((bundle) => structuredClone(bundle));
  }

  /** 묶음 하나. 없으면 `null`. */
  get(bundleId: number): MentionBundle | null {
    /** 찾은 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    return bundle ? structuredClone(bundle) : null;
  }

  /** 이 상태인 묶음의 ID. 작은 창 대기열 순서다. 초안 대기열이 생성 중 묶음을 찾고, 트레이가 실패와 생성 중을 표시할 때 쓴다. */
  idsWithStatus(status: BundleStatus): number[] {
    return this.bundles
      .filter((bundle) => bundle.status === status)
      .sort(compareBundles)
      .map((bundle) => bundle.id);
  }

  /** 트레이 검토 수. 준비됨 묶음은 건마다, 저장소 대기(저장소 매핑 필요, 저장소 확인 필요)는 프로젝트마다 1로 센다. */
  reviewCount(): number {
    /** 저장소 대기 묶음이 있는 프로젝트. */
    const waitingProjects = new Set(this.bundles.filter(isRepoWaiting).map((bundle) => bundle.projectId));
    return this.bundles.filter((bundle) => bundle.status === 'ready').length + waitingProjects.size;
  }

  /** 이 PC가 게시해 기록한 글의 ID(`commentId`, `replyId`) 전부. 처리됨 목록에서 빠져 최소 기록만 남은 글도 넣는다. */
  postedIds(): Set<string> {
    return new Set(this.postedRanges().keys());
  }

  /** 실패나 게시 실패 묶음이 있는지 본다. 트레이 문제 아이콘의 대상이다. */
  hasFailure(): boolean {
    return this.bundles.some((bundle) => listGroupOf(bundle.status) === 'failed');
  }

  /** 묶음이 바뀔 때마다 `listener`를 부른다. 돌려준 함수를 부르면 그만 부른다. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 게시를 누를 때의 확인이 게시를 멈출 때마다 `listener`를 그 묶음 ID와 까닭으로 부른다. 묶음 변경을 알린 뒤에 부른다. 돌려준 함수를 부르면 그만 부른다. */
  onPostStopped(listener: (bundleId: number, stop: PostStop) => void): () => void {
    this.stopListeners.add(listener);
    return () => {
      this.stopListeners.delete(listener);
    };
  }

  /**
   * 확정된 담당 업무를 별도 감지 사유로 기존 대기열에 넣는다. `answers`는 같은 조회에서 찾은 업무의 내 글이다.
   * 배정 시점보다 뒤의 내 글이 있으면 생성하지 않고 처리됨의 "이미 답함"으로 같은 업무 처리 기록에 남긴다.
   * 같은 본문의 멘션 묶음이 이미 있으면 상태와 상관없이 그 묶음에 배정 자료만 더하고 새 초안을 만들지 않는다.
   * 그 멘션 묶음이 처리됨 목록에서 빠져 최소 기록만 남았어도 이미 처리한 본문이므로 새 묶음을 만들지 않는다.
   */
  async addAssignment(post: import('../ports/flow-api').FlowPost, projectId: string, accountId: string,
    { taskId, assignedAt }: Required<Pick<TaskAssignment, 'taskId' | 'assignedAt'>>, answers: readonly MyAnswer[]): Promise<void> {
    /** 기존 저장소 매핑 정책. */
    const resolutions = await this.resolveProjects([projectId]);
    /** 저장소 확인을 기다리는 새 묶음은 원문도 바로 조회한다. */
    const created = await this.lane.run(async () => {
      /** 업무 본문 자리. 게시물 ID로 정하고 업무 ID와 같다고 보지 않는다. */
      const place = bundlePlaceKey({ postId: post.postId, remarkId: '-1' });
      /** 같은 본문의 기존 묶음. */
      const sameBodyBundle = this.latestBundleAt(place);
      if (sameBodyBundle) {
        // 상태는 그대로 둔다. 생성 직전 판정과 게시 흐름이 배정 자료까지 보고 이어 간다.
        /** 배정 자료를 더한 기존 묶음. */
        const merged: MentionBundle = { ...structuredClone(sameBodyBundle), answers: mergeAnswers(sameBodyBundle.answers, answers),
          assignment: { taskId, authorId: post.registerId, authorName: post.registerName, assignedAt } };
        /** 처리 기록과 함께 저장한 묶음. 이미 기록한 업무면 `null`. */
        const saved = await this.options.stateStore.addAssignmentBundle(merged, accountId);
        if (!saved) return;
        this.bundles = this.bundles.map((item) => (item.id === saved.id ? saved : item));
        this.options.logger.info('bundle.assignment-merged', { bundleId: saved.id, status: saved.status });
        this.emit();
        return;
      }
      /** 같은 본문의 멘션을 처리하고 최소 기록만 남은 묶음. */
      const archived = this.minimalRecords.find((record) => bundlePlaceKey(record) === place && record.mentions.length > 0);
      if (archived) {
        this.options.logger.info('bundle.assignment-already-processed', { bundleId: archived.bundleId });
        return;
      }
      /** 직접 멘션 없이 업무 본문을 대상으로 하는 묶음. */
      const bundle = newBundle({ postId: post.postId, remarkId: '-1', projectId }, this.options.clock.now(), resolutions.get(projectId));
      bundle.assignment = { taskId, authorId: post.registerId, authorName: post.registerName, assignedAt };
      bundle.answers = mergeAnswers([], answers);
      if (answeredSinceAssignment(bundle.assignment, bundle.answers)) {
        bundle.status = 'already-answered';
        bundle.repoCheck = null;
        bundle.processedAt = this.options.clock.now();
        // 맥락을 따로 조회하지 않으므로, 처리됨 원문 칸에 보일 업무 본문을 감지 때 받은 상세로 남긴다. 댓글은 넣지 않는다.
        bundle.context = markContextMentions({ fetchedAt: bundle.processedAt, post: contextPostOf(post), targetThread: null, otherComments: [] }, bundle);
      }
      bundle.postTitle = post.title;
      bundle.connectUrl = post.connectUrl;
      /** 최초 처리 기록과 묶음은 함께 저장하므로 재시작해도 중복되지 않는다. */
      const saved = await this.options.stateStore.addAssignmentBundle(bundle, accountId);
      if (!saved) return;
      this.bundles.push(saved);
      this.emit();
      return saved;
    });
    if (created && isRepoWaiting(created)) this.announceRepoWait([created]);
    if (created && showsContextWithoutDraft(created)) await this.refreshContexts([created.id]);
  }

  /**
   * 판정을 통과한 멘션을 묶음에 넣고 기준점을 옮긴다. 둘은 함께 저장한다.
   * 같은 자리에 아직 볼 것이 남은 묶음이 있으면 합치고, 없거나 게시됨·처리됨뿐이면 새 묶음을 만든다.
   * 새 묶음은 저장소 매핑의 폴더가 모두 있으면 생성 중, 매핑이 없으면 저장소 매핑 필요, 매핑된 폴더가 없으면 저장소 확인 필요로 올린다.
   * 자리마다 `lookups`의 내 답으로 "이미 답함"을 판정하고, 모든 멘션이 빠진 묶음은 초안 없이 이미 답함으로 둔다.
   * 새로 저장소 확인 필요가 된 묶음이 있으면 OS 알림을 하나 띄운다.
   */
  async addDetected(mentions: readonly Mention[], lookups: ReadonlyMap<string, PlaceLookup>, baselineAlarmId: string, accountId: string): Promise<void> {
    /** 멘션이 온 Flow 프로젝트마다 저장소 매핑을 확인한 결과. 새 묶음의 상태를 정한다. */
    const resolutions = await this.resolveProjects(mentions.map((mention) => mention.projectId));
    /** 멘션을 넣어 초안 없이 기다리게 된 묶음. 원문 영역에 보일 맥락을 새로 조회한다. */
    const changed = await this.lane.run(async (): Promise<number[]> => {
      // 조회하는 사이에 다른 계정으로 바뀌었으면, 떠난 계정의 감지 결과를 새 계정의 기록에 넣지 않는다.
      /** 지금 움직이는 계정. */
      const current = await this.options.stateStore.getAccount();
      if (!current || !isSameFlowUser(current.userId, accountId)) {
        this.options.logger.info('bundle.detection-dropped-after-account-switch', { mentionCount: mentions.length });
        return [];
      }
      /** 지금 시각. */
      const now = this.options.clock.now();
      /** 이번에 바뀌는 묶음과 새로 넣은 멘션. 자리마다 하나다. */
      const touched = new Map<string, { bundle: UnsavedBundle; added: Set<string> }>();
      /**
       * 이미 묶음이나 최소 기록에 든 멘션 위치. 같은 위치는 한 묶음에만 넣고, 최소 기록의 위치는 다시 감지하지 않는다.
       */
      const known = new Set([...this.bundles, ...this.minimalRecords].flatMap((item) => item.mentions.map(mentionLocationKey)));
      /**
       * 담당 업무 묶음을 처리하고 최소 기록만 남은 본문 자리. 멘션 없이 남은 본문 자리 기록은 담당 업무 묶음에서만 생긴다.
       * 같은 본문의 멘션은 이미 처리한 요청이라 새 묶음을 만들지 않는다.
       */
      const archivedAssignments = new Set(this.minimalRecords.filter((record) => isPostBody(record) && record.mentions.length === 0).map(bundlePlaceKey));

      for (const mention of [...mentions].sort(compareMentions)) {
        /** 멘션 위치. */
        const location = mentionLocationKey(mention);
        /** 묶음 자리. */
        const place = bundlePlaceKey(mention);
        if (known.has(location) || archivedAssignments.has(place)) continue;
        known.add(location);

        /** 이 자리에서 이번에 바뀌는 묶음. */
        let entry = touched.get(place);
        if (!entry) {
          /** 이 자리의 아직 볼 것이 남은 묶음. 없으면 같은 본문의 담당 업무 묶음이다. 게시됨이나 처리됨이어도 이미 답한 본문이라 새 묶음을 만들지 않는다. */
          const open = this.openBundleAt(place) ?? this.assignmentBundleAt(place);
          entry = { bundle: open ? structuredClone(open) : newBundle(mention, now, resolutions.get(mention.projectId)), added: new Set() };
          touched.set(place, entry);
        }
        entry.bundle.mentions.push({ ...mention, answered: false, gone: false, goneExcluded: false });
        entry.added.add(location);
      }

      /** 이 PC가 게시한 글마다 그 글이 답한 멘션 위치. */
      const ranges = this.postedRanges();
      /** 이번에 바뀌는 묶음과 새로 넣은 멘션. `updated`와 같은 순서다. */
      const entries = [...touched.values()];
      /** 저장할 묶음. 자리마다 조회한 결과로 "이미 답함"을 판정한다. */
      const updated = [...touched].map(([place, { bundle, added }]) => {
        /** 그 묶음 Flow 프로젝트에 저장소 매핑이 있는지 여부. */
        const resolution = resolutions.get(bundle.projectId);
        return applyDetection(bundle, added, lookups.get(place), now, ranges, resolution ? resolution.kind !== 'unmapped' : true);
      });
      /** 저장한 묶음. */
      const saved = await this.options.stateStore.saveDetectedBundles(updated, baselineAlarmId);
      if (saved.length === 0) return [];

      /** 새로 만든 묶음의 ID. 저장소는 준 순서대로 돌려주므로, ID 없이 넘긴 자리의 묶음이다. */
      const createdIds = new Set(saved.filter((_, index) => updated[index]?.id === null).map((bundle) => bundle.id));
      /** 게시를 누를 때의 확인이 끝나기 전에 새 멘션이 합쳐져 게시를 멈춘 묶음과 그 까닭. */
      const stopped = saved.flatMap((bundle, index): [number, PostStop][] => {
        /** 합치기 전의 묶음. */
        const before = this.bundles.find((item) => item.id === bundle.id);
        if (before?.status !== 'posting' || bundle.status === 'posting') return [];
        if (bundle.status === 'already-answered') return [[bundle.id, { kind: 'already-answered' }]];
        /** 이번에 넣은 멘션 위치. 저장소는 준 순서대로 돌려준다. */
        const added = entries[index]!.added;
        /** 이번에 합쳐 묶음에 남은 새 멘션 수. */
        const merged = activeMentions(bundle).filter((mention) => added.has(mentionLocationKey(mention))).length;
        return [[bundle.id, { kind: 'changed', newMentionCount: merged, newWritingCount: 0, edited: false, goneMentionCount: 0 }]];
      });
      for (const [bundleId] of stopped) this.postChecks.delete(bundleId);
      this.bundles = [...this.bundles.filter((bundle) => !saved.some((item) => item.id === bundle.id)), ...saved];
      for (const bundle of saved) {
        this.options.logger.info(createdIds.has(bundle.id) ? 'bundle.created' : 'bundle.merged', {
          bundleId: bundle.id,
          status: bundle.status,
          mentionCount: activeMentions(bundle).length,
          answeredCount: bundle.mentions.length - activeMentions(bundle).length,
        });
      }
      this.emit();
      for (const [bundleId, stop] of stopped) {
        this.options.logger.info('bundle.post-stopped', { bundleId, reason: 'new-mention' });
        this.emitStopped(bundleId, stop);
      }

      /** 새로 저장소 대기가 된 묶음. 생성 중 묶음은 초안이 준비될 때 알린다. */
      this.announceRepoWait(saved.filter((bundle) => createdIds.has(bundle.id) && isRepoWaiting(bundle)));
      return saved.filter(showsContextWithoutDraft).map((bundle) => bundle.id);
    });
    // 초안 없이 기다리는 묶음은 원문 영역의 "스레드 보기"에 보일 맥락을 새로 조회한다.
    // 생성 중 묶음은 초안 실행 직전에, 준비됨 묶음은 다시 만들 때 조회한다. 준비됨 묶음의 맥락은 초안을 만들 때 넘긴 비교 기준이라 덮지 않는다.
    await this.refreshContexts(changed);
  }

  /**
   * 묶음들의 맥락을 Flow에서 새로 조회해 저장한다. 감지 때 받은 내용은 쓰지 않는다.
   * 조회하지 못한 묶음은 전에 저장한 맥락을 그대로 두고, 그사이 생성 중이 되었거나 초안이 생긴 묶음은 바꾸지 않는다.
   * 같은 묶음을 거듭 조회하면 마지막으로 시작한 조회의 결과만 저장한다. 조회한 묶음들은 한 번에 저장해 듣는 쪽에 한 번 알린다.
   */
  async refreshContexts(bundleIds: readonly number[]): Promise<void> {
    /** 묶음마다 조회한 결과. 저장할 것만 남는다. */
    const fetched = await Promise.all(bundleIds.map((bundleId) => this.fetchContext(bundleId)));
    /** 묶음 ID마다 저장할 맥락. */
    const contexts = new Map(fetched.filter((item) => item !== null).map(({ bundleId, context }) => [bundleId, context]));
    if (contexts.size === 0) return;

    await this.lane.run(async () => {
      /** 맥락을 바꾼 묶음. */
      const next = this.bundles
        .filter((bundle) => contexts.has(bundle.id) && showsContextWithoutDraft(bundle))
        .map((bundle) => ({ ...bundle, context: contexts.get(bundle.id)! }));
      for (const bundle of next) {
        await this.options.stateStore.saveBundle(bundle);
        this.bundles = this.bundles.map((item) => (item.id === bundle.id ? bundle : item));
        this.options.logger.info('bundle.context-saved', { bundleId: bundle.id });
      }
      if (next.length > 0) this.emit();
    });
  }

  /** 묶음 하나의 맥락을 조회한다. 조회하지 못했거나, 그 사이 같은 묶음의 조회가 새로 시작됐으면 `null`. */
  private async fetchContext(bundleId: number): Promise<{ bundleId: number; context: BundleContext } | null> {
    /** 조회할 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    if (!bundle) return null;
    /** 이 조회의 번호. */
    const request = this.startContextRequest(bundleId);

    /** 조회한 결과. 쓸 키가 없거나 조회 중 예외가 나면 `null`. */
    const result = await this.options.collectContext(structuredClone(bundle)).catch(() => null);
    if (this.contextRequests.get(bundleId) !== request) return null;
    this.contextRequests.delete(bundleId);
    if (!result?.ok) {
      this.options.logger.warn('bundle.context-failed', { bundleId, reason: result ? result.failure.kind : 'no-key' });
      return null;
    }
    return { bundleId, context: result.context };
  }

  /** 묶음의 새 맥락 조회 번호를 받는다. 앞서 시작한 같은 묶음의 조회는 결과를 버리게 된다. */
  private startContextRequest(bundleId: number): number {
    /** 이 조회의 번호. */
    const request = this.nextContextRequest++;
    this.contextRequests.set(bundleId, request);
    return request;
  }

  /**
   * 준비된 뒤의 변화 감시. 사용자 행동을 기다리는 묶음(준비됨, 실패, 게시 실패, 저장소 확인 필요)마다 Flow 내용을 대기열 순서로 다시 조회한다.
   * 생성 중인 담당 업무 묶음도 조회해 담당 여부만 반영한다. 담당 해제를 확인하면 처리됨의 "담당 해제"로 옮겨 초안 대기열이 실행을 끊게 한다.
   * 알림 폴링이 끝날 때마다 부른다. 검토 화면을 열 때는 부르지 않는다.
   * 쓸 키가 없거나 Flow에 닿지 못하면(키 거부, 연결 실패, 요청 한도) 다른 묶음도 같으므로 이번 감시를 멈춘다.
   */
  async watchWaiting(): Promise<void> {
    /** 감시할 묶음. 대기열 순서다. */
    const ids = this.bundles
      .filter((bundle) => isWatchTarget(bundle))
      .sort(compareBundles)
      .map((bundle) => bundle.id);
    for (const bundleId of ids) {
      if ((await this.watch(bundleId)) === 'stop') break;
    }
  }

  /**
   * 묶음 하나의 Flow 내용을 다시 조회해 반영한다. 다른 묶음의 감시를 멈춰야 하면 `stop`이다.
   * 게시물이 지워졌거나(`404`) 볼 수 없거나(`403`) 머리 댓글이 지워졌으면(목록에 없음, 대댓글 목록의 `412`) 멘션이 모두 사라진 것으로 본다.
   * 서버 오류나 모르는 응답은 그 묶음만 이번 감시에서 건너뛴다. 네트워크 오류, `5xx`, `429`는 사라진 것으로 보지 않는다.
   */
  private async watch(bundleId: number): Promise<'continue' | 'stop'> {
    /** 감시할 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    if (!bundle || !isWatchTarget(bundle)) return 'continue';
    /** 이 조회의 번호. 늦게 끝난 옛 조회가 이 결과를 덮지 않게 한다. */
    const request = this.startContextRequest(bundleId);
    /** 조회한 결과. 쓸 키가 없으면 `null`. */
    let result: BundleContextResult | null;
    try {
      result = await this.options.collectContext(structuredClone(bundle));
    } catch {
      // 예외 문구에 Flow 글이 섞일 수 있어 로그에는 남기지 않는다.
      this.options.logger.warn('bundle.watch-failed', { bundleId, reason: 'crashed' });
      return 'continue';
    }
    if (this.contextRequests.get(bundleId) !== request) return 'continue';
    this.contextRequests.delete(bundleId);
    if (result === null) return 'stop';

    /** 반영할 관찰. */
    const observed = observationOf(result);
    if (!observed) {
      if (result.ok) return 'continue';
      /** 조회하지 못한 까닭. */
      const failure = result.failure;
      this.options.logger.warn('bundle.watch-failed', { bundleId, reason: failure.kind, status: failure.kind === 'http' ? failure.status : null });
      return failure.kind === 'unauthorized' || failure.kind === 'network' || failure.kind === 'rate-limited' ? 'stop' : 'continue';
    }

    if (isGeneratingAssignment(bundle)) {
      if (result.ok) await this.applyGeneratingAssignee(bundleId, result.assigned);
      return 'continue';
    }

    await this.lane.run(async () => {
      /** 지금 묶음. 조회하는 사이에 바뀌었을 수 있다. */
      const latest = this.bundles.find((item) => item.id === bundleId);
      if (!latest || !isWatched(latest.status)) return;
      /** 관찰을 반영한 묶음. */
      const next = applyWatch(latest, observed, this.options.clock.now(), this.postedRanges());
      if (sameIgnoringFetchTime(next, latest)) return;

      await this.options.stateStore.saveBundle(next);
      this.bundles = this.bundles.map((item) => (item.id === bundleId ? next : item));
      this.options.logger.info(next.status === latest.status ? 'bundle.watched' : `bundle.${next.status}-after-ready`, {
        bundleId,
        status: next.status,
        goneCount: next.mentions.filter((mention) => mention.gone).length,
      });
      this.emit();
    });
    return 'continue';
  }

  /**
   * 생성 중인 담당 업무 묶음에 조회한 담당 여부를 반영한다. 담당 해제로 막히면 초안 없이 처리됨의 "담당 해제"로 옮긴다.
   * 초안 대기열은 묶음이 생성 중이 아니게 되면 실행을 끊고, 늦게 끝난 실행의 결과는 생성 중이 아닌 묶음에 저장하지 않는다.
   * 맥락은 초안 실행 직전에 조회한 비교 기준이라 덮지 않는다.
   */
  private async applyGeneratingAssignee(bundleId: number, assigned: boolean | null): Promise<void> {
    await this.change(bundleId, 'bundle.assignee-watched', (latest) => {
      if (!isGeneratingAssignment(latest)) return null;
      /** 담당 여부를 반영한 배정 자료. */
      const assignment = withAssigneeCheck(latest.assignment, assigned, this.options.clock.now());
      if (!assignment || JSON.stringify(assignment) === JSON.stringify(latest.assignment)) return null;
      /** 반영한 묶음. */
      const next: MentionBundle = { ...latest, assignment };
      return isUnassignedBlocked(next) ? { ...next, status: 'unassigned', processedAt: this.options.clock.now() } : next;
    });
  }

  /**
   * 초안 실행 직전에 맥락을 Flow에서 새로 조회해 비교 기준으로 저장하고, 같은 조회에서 찾은 내 답으로 "이미 답함"을 다시 판정한다(감지 때와 같은 규칙).
   * 내가 마지막으로 답한 글보다 앞선 멘션은 묶음에서 빼고, 모두 빠지면 초안 없이 처리됨의 "이미 답함"으로 옮긴다.
   * 같은 조회에서 확인한 담당 여부로, 담당 해제로 막힌 담당 업무 묶음은 실행하지 않고 처리됨의 "담당 해제"로 옮긴다. 이미 답함이 앞선다.
   * 쓸 키가 없거나 Flow가 키를 거부했거나 지금 Flow에 닿지 못하면(네트워크 오류, 요청 한도) 묶음을 바꾸지 않고 그렇게 알린다.
   * 생성 중이 아닌 묶음은 바꾸지 않는다.
   * 수동 요청 묶음도 "이미 답함"을 판정하지 않는다. 대신 지금 있는 내 답을 판정에서 빼기로 기록해, 준비된 뒤의 변화 감시와 게시 직전 확인은 이 뒤의 새 답만 본다.
   */
  async prepareRun(bundleId: number): Promise<RunPreparation> {
    /** 준비할 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    if (!bundle || bundle.status !== 'generating') return { kind: 'skipped' };
    // 앞서 시작한 화면용 조회가 늦게 끝나도 이 조회의 맥락을 덮지 않게 번호를 받는다.
    this.startContextRequest(bundleId);
    /** 조회한 결과. 쓸 키가 없으면 `null`. */
    let result: BundleContextResult | null;
    try {
      result = await this.options.collectContext(structuredClone(bundle));
    } catch {
      // 예외 문구에 Flow 글이 섞일 수 있어 로그에는 남기지 않는다.
      this.options.logger.warn('bundle.context-failed', { bundleId, reason: 'crashed' });
      return { kind: 'unavailable', reason: 'flow-unavailable' };
    }
    if (result === null || (!result.ok && result.failure.kind === 'unauthorized')) {
      this.options.logger.warn('bundle.context-failed', { bundleId, reason: result ? 'unauthorized' : 'no-key' });
      return { kind: 'key-unusable' };
    }
    if (!result.ok) {
      /** 조회하지 못한 까닭. */
      const failure = result.failure;
      this.options.logger.warn('bundle.context-failed', { bundleId, reason: failure.kind });
      // 네트워크 오류와 요청 한도는 이 글이 아니라 Flow에 닿는 길의 문제다. 서버 오류는 그 글에서만 생길 수 있어 묶음 실패로 둔다.
      if (failure.kind === 'network') return { kind: 'flow-unreachable', retryAfterMs: null };
      if (failure.kind === 'rate-limited') return { kind: 'flow-unreachable', retryAfterMs: failure.retryAfterMs };
      return { kind: 'unavailable', reason: isSourceGone(failure) ? 'source-gone' : 'flow-unavailable' };
    }

    // 조회하는 사이에 새 멘션이 합쳐졌을 수 있으므로 줄에 들어가 지금 값으로 판정한다.
    return this.lane.run(async (): Promise<RunPreparation> => {
      /** 지금 묶음. */
      const latest = this.bundles.find((item) => item.id === bundleId);
      if (!latest || latest.status !== 'generating') return { kind: 'skipped' };
      // 수동 요청 묶음은 사용자가 답을 알고도 고른 것이라 지금 있는 답을 모두 빼기로 기록한다.
      /**
       * 새로 찾은 내 답을 더한 기록. 수동 요청 묶음은 빼기로 기록한다.
       * 이 PC가 게시한 글은 판정할 때 그 글이 답한 범위로만 센다.
       */
      const answers = latest.manual ? excludeAnswers(latest.answers, result.myAnswers) : mergeAnswers(latest.answers, result.myAnswers);
      /** 다시 판정한 멘션. */
      const mentions = judgeAnswered(latest.mentions, answers, this.postedRanges());
      /** 모든 멘션이 빠졌는지 여부. 수동 요청 묶음은 판정하지 않는다. */
      const answered =
        !latest.manual &&
        (latest.assignment ? answeredSinceAssignment(latest.assignment, answers) : activeMentions({ mentions }).length === 0);
      /** 같은 조회의 담당 여부를 반영한 배정 자료. */
      const assignment = withAssigneeCheck(latest.assignment, result.assigned, this.options.clock.now());
      /** 담당 해제로 실행하지 않는지 여부. 이미 답했으면 이미 답함이 앞선다. */
      const unassigned = !answered && isUnassignedBlocked({ ...(assignment ? { assignment } : {}), mentions });
      /** 맥락과 판정을 반영한 묶음. 맥락의 멘션 표시는 묶음에 남은 멘션으로 다시 한다. */
      const next: MentionBundle = {
        ...latest,
        ...(assignment ? { assignment } : {}),
        answers,
        mentions,
        context: markContextMentions(result.context, { ...latest, mentions }),
        // 비교 기준이 새로 바뀌므로 옛 기준과 견주던 감시 내용은 버린다.
        watchedContext: null,
        ...(answered ? { status: 'already-answered' as const, processedAt: this.options.clock.now() } : {}),
        ...(unassigned ? { status: 'unassigned' as const, processedAt: this.options.clock.now() } : {}),
      };
      await this.options.stateStore.saveBundle(next);
      this.bundles = this.bundles.map((item) => (item.id === bundleId ? next : item));
      this.options.logger.info(answered ? 'bundle.answered-before-run' : unassigned ? 'bundle.unassigned-before-run' : 'bundle.context-saved', {
        bundleId,
        answeredCount: mentions.length - activeMentions(next).length,
      });
      this.emit();
      if (answered) return { kind: 'answered' };
      if (unassigned) return { kind: 'unassigned' };
      return { kind: 'prepared', bundle: structuredClone(next), context: structuredClone(next.context!) };
    });
  }

  /**
   * 생성을 시작할 때 읽을 저장소를 지금 폴더 상태로 다시 확인한다. 기다리는 사이에 매핑이 생겼거나 지워졌거나 폴더가 사라졌을 수 있다.
   * 사용자가 고른 구성이 있으면 저장소 매핑 대신 그 구성을 본다. 폴더가 모두 있으면 읽을 저장소를 돌려준다.
   * 매핑도 고른 구성도 없으면 선택 실행 없이 저장소 매핑 필요로, 읽을 폴더가 하나라도 없으면 저장소 확인 필요로 생성 중 묶음을 올리고
   * OS 알림을 띄운 뒤 `null`을 돌려준다.
   */
  async reposForRun(bundleId: number): Promise<RunRepos | null> {
    /** 실행할 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    if (!bundle || bundle.status !== 'generating') return null;
    /** 읽을 저장소를 확인한 결과. */
    const resolution = await this.resolutionOf(bundle);
    if (resolution.kind === 'mapped' || resolution.kind === 'user') return resolution;

    /** 저장소 대기가 된 묶음. 그사이 생성 중이 아니게 되었으면 `null`. */
    const changed = await this.change(bundleId, 'bundle.repo-check-needed', (latest) =>
      latest.status === 'generating' ? { ...latest, ...statusWithoutDraft(resolution) } : null,
    );
    if (changed) {
      this.announceRepoWait([changed]);
      // 초안 실행 직전에 조회하지 못했으므로, 원문 영역에 보일 맥락을 지금 조회한다.
      await this.refreshContexts([bundleId]);
    }
    return null;
  }

  /**
   * 저장소 대기(저장소 매핑 필요, 저장소 확인 필요) 묶음을 지금 매핑과 폴더 상태로 다시 판정한다.
   * 읽을 저장소가 생겼으면 생성 중으로 올려 `auto` 칸(수동 요청 묶음은 `user` 칸)의 대기열 순서대로 서게 하고, 합쳐져 있던 새 멘션은 이번 초안에 든다.
   * 아직 읽을 수 없으면 사유만 지금 상태로 맞춘다. 옛 사유(후보 없음, 확신 없음, 코드와 무관함, 사유 없음)로 멈춰 있던 묶음은 이때 두 상태로 옮긴다.
   * 매핑을 저장했을 때, 폴더가 돌아왔을 때, 앱을 켜거나 절전에서 깰 때 부른다. 생성 중으로 올린 묶음 수를 돌려준다.
   */
  async resumeRepoWaiting(): Promise<number> {
    /** 다시 판정할 묶음. 초안 없이 기다리는 저장소 대기 묶음이다. 처음 보인 순서(대기열 순서)로 올려 `auto` 칸에 그 순서로 선다. */
    const waiting = this.bundles.filter(isRepoWaiting).sort(compareBundles);
    if (waiting.length === 0) return 0;
    /** 묶음마다 확인한 결과. 확인하다 예외가 나면 그 묶음은 지금 상태 그대로 둔다(일시 오류로 매핑 없음으로 잘못 옮기지 않는다). */
    const resolutions = new Map(
      await Promise.all(waiting.map(async (bundle): Promise<[number, BundleRepoResolution | null]> => [bundle.id, await this.resolutionOf(bundle).catch(() => null)])),
    );
    /** 생성 중으로 올린 묶음 수. */
    let resumed = 0;
    for (const { id } of waiting) {
      /** 지금 확인한 결과. */
      const resolution = resolutions.get(id);
      if (!resolution) continue;
      await this.change(id, 'bundle.repo-wait-rechecked', (latest) => {
        if (!isRepoWaiting(latest)) return null;
        /** 다시 판정한 묶음. */
        const next: MentionBundle = { ...latest, ...statusWithoutDraft(resolution), ...(resolution.kind === 'mapped' || resolution.kind === 'user' ? { newMentionCount: 0 } : {}) };
        if (next.status === latest.status && JSON.stringify(next.repoCheck) === JSON.stringify(latest.repoCheck)) return null;
        if (next.status === 'generating') resumed += 1;
        return next;
      });
    }
    return resumed;
  }

  /**
   * 방금 저장소 대기가 된 묶음을 프로젝트 단위로 OS 알림에 띄운다. 프로젝트마다 한 번이다.
   * 같은 프로젝트에 이미 저장소 대기로 기다리는 묶음이 있으면 풀리기 전이므로 알리지 않고 목록의 수만 늘어난다.
   * 그 묶음이 모두 풀린 뒤 다시 대기가 되면 다시 알린다. 알림을 누르면 새로 대기가 된 묶음 가운데 대기열 순서로 첫 건을 연다.
   * 묶음은 이미 `this.bundles`에 들어 있어야 한다.
   */
  private announceRepoWait(waiting: readonly MentionBundle[]): void {
    /** 프로젝트별로 모은 새 대기 묶음. */
    const groups = new Map<string, MentionBundle[]>();
    for (const bundle of waiting) groups.set(bundle.projectId, [...(groups.get(bundle.projectId) ?? []), bundle]);
    for (const [projectId, group] of groups) {
      /** 이번 묶음 말고 이미 같은 프로젝트에서 기다리는 묶음. 있으면 이미 알렸다. */
      const alreadyWaiting = this.bundles.some((bundle) => isRepoWaiting(bundle) && bundle.projectId === projectId && !group.some((item) => item.id === bundle.id));
      if (alreadyWaiting) continue;
      /** 알림이 열 첫 건. */
      const first = [...group].sort(compareBundles)[0]!;
      this.options.notifier.notify(repoWaitNotification(first, this.options.projectTitleOf?.(projectId) ?? null));
    }
  }

  /**
   * 저장소 매핑이 없어 기다리는 묶음(저장소 매핑 필요)을 Flow 프로젝트별로 센다. 대기 건수가 많은 순이고, 같으면 프로젝트 ID 순이다.
   * 설정 "저장소" 칸 맨 위에 "저장소 매핑 없음 · n건 대기"로 보인다.
   */
  waitingForMapping(): { projectId: string; count: number }[] {
    /** 프로젝트별 대기 건수. */
    const counts = new Map<string, number>();
    for (const bundle of this.bundles) {
      if (isRepoWaiting(bundle) && bundle.repoCheck?.kind === 'unmapped') counts.set(bundle.projectId, (counts.get(bundle.projectId) ?? 0) + 1);
    }
    return [...counts].map(([projectId, count]) => ({ projectId, count })).sort((a, b) => b.count - a.count || a.projectId.localeCompare(b.projectId));
  }

  /** 정해 둔 저장소의 폴더가 없어 기다리는 묶음(저장소 확인 필요)이 있는지 본다. 폴더가 돌아오는지 60초마다 다시 확인할 대상이다. */
  hasMissingFolderWaiting(): boolean {
    return this.bundles.some((bundle) => isRepoWaiting(bundle) && bundle.repoCheck?.kind === 'missing-folders');
  }

  /**
   * 앱을 켤 때 한 번, 자동 선택 때문에 멈췄던 묶음을 저장소 매핑 기준으로 다시 판정한다. 저장된 자동 선택 값은 읽지 않고 지우지도 않는다.
   * - 초안 없이 생성 중이던 묶음 가운데 매핑도 고른 저장소도 없는 것은 저장소 매핑 필요가 된다. 자동 선택 결과는 이어 쓰지 않는다.
   * - 선택 실행이 실패한 실패 묶음은 매핑이 있으면 생성 중(대기열), 폴더가 없으면 저장소 확인 필요, 매핑이 없으면 저장소 매핑 필요가 된다.
   * - 옛 사유로 멈춰 있던 저장소 대기 묶음도 같은 기준으로 옮긴다(`resumeRepoWaiting`).
   * 다시 판정한 묶음은 새 상태가 되어 이 조건에 들지 않으므로, 몇 번 불러도 같은 묶음을 두 번 옮기지 않는다. 알림은 띄우지 않는다.
   * 오래 멈춰 있던 묶음이 한꺼번에 생성 중이 될 수 있다.
   */
  async reconcileRepoStates(): Promise<void> {
    /** 다시 판정할 묶음. 초안이 없고, 생성 중이거나 선택 실행이 실패했다. */
    const candidates = this.bundles.filter(isLegacySelectionStalled);
    for (const { id } of candidates) {
      /** 지금 묶음. */
      const bundle = this.bundles.find((item) => item.id === id);
      if (!bundle || !isLegacySelectionStalled(bundle)) continue;
      /** 지금 확인한 결과. 확인하다 예외가 나면 그 묶음은 이번에 건드리지 않는다. */
      const resolution = await this.resolutionOf(bundle).catch(() => null);
      if (!resolution) continue;
      await this.change(id, 'bundle.repo-state-reconciled', (latest) => {
        if (!isLegacySelectionStalled(latest)) return null;
        // 생성 중이던 묶음은 읽을 저장소가 있으면 그대로 대기열에 두고, 실패 묶음은 다시 시도와 같게 생성 중으로 올린다.
        if (resolution.kind === 'mapped' || resolution.kind === 'user') return latest.status === 'failed' ? { ...latest, ...retried } : null;
        return { ...latest, ...statusWithoutDraft(resolution), failure: null };
      });
    }
    await this.resumeRepoWaiting();
  }

  /** 묶음이 읽을 저장소를 지금 폴더 상태로 확인한다. 사용자가 고른 구성이 있으면 저장소 매핑보다 먼저 본다. */
  private async resolutionOf(bundle: Pick<MentionBundle, 'projectId' | 'userRepos'>): Promise<BundleRepoResolution> {
    return bundle.userRepos ? resolveUserRepos(bundle.userRepos) : this.options.resolveRepos(bundle.projectId);
  }

  /**
   * 생성 중 묶음을 초안 없이 저장소 확인 필요로 옮기고 실행 기록을 더한 뒤 OS 알림을 띄운다. 자동 선택으로 저장소를 정하지 못했을 때 쓴다.
   * `mentionSet`은 생성을 시작할 때의 멘션 위치다. 그 뒤 새 멘션이 합쳐졌으면 처음부터 다시 만들 묶음이므로 옮기지 않는다.
   * 옮겼으면 참이고, 생성 중이 아니거나 멘션이 바뀌었으면 거짓이다.
   */
  async markRepoCheckNeeded(bundleId: number, repoCheck: RepoCheck, runs: readonly RunRecord[], mentionSet: string): Promise<boolean> {
    /** 저장소 확인 필요가 된 묶음. */
    const changed = await this.finishGeneration(bundleId, 'bundle.repo-check-needed', runs, mentionSet, () => ({
      status: 'repo-check-needed',
      repoCheck: structuredClone(repoCheck),
    }));
    if (changed) this.announceRepoWait([changed]);
    return changed !== null;
  }

  /**
   * 생성 중 묶음에 초안 실행이 만든 초안과 실행 기록을 담아 준비됨으로 옮기고 OS 알림을 띄운다.
   * `mentionSet`은 실행을 시작할 때의 멘션 위치(`mentionSetKey`)다. 그 뒤 새 멘션이 합쳐졌으면 새 멘션이 빠진 초안이므로 저장하지 않는다.
   * 저장했으면 참이고, 생성 중이 아니거나 멘션이 바뀌었으면 거짓이다.
   */
  async saveDraft(bundleId: number, draft: Draft, runs: readonly RunRecord[], mentionSet: string): Promise<boolean> {
    /** 준비됨이 된 묶음. */
    const changed = await this.finishGeneration(bundleId, 'bundle.draft-ready', runs, mentionSet, () => ({
      status: 'ready',
      draft: structuredClone(draft),
      editedText: null,
      failure: null,
      regeneration: null,
    }));
    if (changed) this.options.notifier.notify(draftReadyNotification(changed));
    return changed !== null;
  }

  /**
   * 생성 중 묶음을 실패로 옮기고 실행 기록을 더한다. 실패 화면에 사유와 마지막 단계가 보인다.
   * `mentionSet`을 주면 실행을 시작한 뒤 새 멘션이 합쳐졌을 때 실패로 두지 않는다(처음부터 다시 만들 묶음이다). [취소]처럼 언제나 실패로 둘 때는 `null`이다.
   * 실패로 두었으면 참이고, 아니면 거짓이다.
   */
  async markFailed(bundleId: number, failure: DraftFailure, runs: readonly RunRecord[], mentionSet: string | null): Promise<boolean> {
    /** 실패가 된 묶음. */
    const changed = await this.finishGeneration(bundleId, 'bundle.generation-failed', runs, mentionSet, () => ({
      status: 'failed',
      failure: { ...failure },
    }));
    return changed !== null;
  }

  /** 상태는 그대로 두고 실행 기록만 더한다. 묶음이 바뀌어 멈춘 실행을 남길 때 쓴다. */
  async addRuns(bundleId: number, runs: readonly RunRecord[]): Promise<void> {
    if (runs.length === 0) return;
    await this.change(bundleId, 'bundle.runs-recorded', (bundle) => ({ ...bundle, runs: [...bundle.runs, ...structuredClone(runs)] }));
  }

  /**
   * 생성 중 묶음의 생성을 끝낸다. 실행 기록을 더하고 `update`가 돌려준 값으로 상태를 바꾼다.
   * `mentionSet`을 주면 실행을 시작할 때의 멘션 위치와 지금이 같을 때만 바꾼다. 바꿨으면 바꾼 묶음, 바꾸지 않았으면 `null`.
   */
  private finishGeneration(
    bundleId: number,
    event: string,
    runs: readonly RunRecord[],
    mentionSet: string | null,
    update: () => Pick<MentionBundle, 'status'> & Partial<MentionBundle>,
  ): Promise<MentionBundle | null> {
    return this.change(bundleId, event, (bundle) => {
      if (bundle.status !== 'generating') return null;
      if (mentionSet !== null && mentionSetKey(bundle) !== mentionSet) return null;
      return { ...bundle, ...update(), runs: [...bundle.runs, ...structuredClone(runs)] };
    });
  }

  /** 실패 묶음을 [다시 시도]한다. 생성 중으로 돌아가 초안 대기열에 들어가고, 합쳐진 새 멘션도 이번 초안에 들어간다. */
  async retry(bundleId: number): Promise<void> {
    await this.change(bundleId, 'bundle.retried', (bundle) =>
      bundle.status === 'failed' ? { ...bundle, ...retried } : null,
    );
  }

  /**
   * 준비됨이나 저장소 확인 필요 묶음을 저장소 선택 창에서 고른 구성으로 다시 만든다. 생성 중으로 올라 초안 대기열에 들어간다.
   * 직전 초안과 비교 기준, 저장소 확인 필요 사유는 지운다. 재생성 입력은 처음 입력에 읽을 저장소만 바뀐 것이라 직전 결과를 남겨 둘 까닭이 없다.
   * 저장소를 바꾸면 그때까지의 지시와 고친 요구도 지운다.
   * 고른 구성은 묶음에만 두고 저장소 매핑으로 저장하지 않는다. 구성이 비었거나 그 밖의 상태거나 담당 해제로 막혔으면 아무것도 하지 않는다.
   */
  async regenerateWithRepos(bundleId: number, repos: readonly string[]): Promise<void> {
    if (repos.length === 0) return;
    await this.change(bundleId, 'bundle.regenerated-with-repos', (bundle) =>
      canPickRepos(bundle.status) && !isUnassignedBlocked(bundle)
        ? {
            ...bundle,
            ...clearedForRegeneration,
            userRepos: [...repos],
            repoCheck: null,
            directives: [],
            fixedRequirement: null,
            regeneration: null,
          }
        : null,
    );
  }

  /**
   * 준비됨 묶음을 다시 만든다. 다시 만들기, 지시를 덧붙여 다시 만들기, 요구 고치기다. 매번 새 실행이고 생성 중으로 올라 초안 대기열에 들어간다.
   * 직전 초안·편집본과 비교 기준은 바로 지운다. 지시를 덧붙이면 직전 결과를 재생성에 남겨 다음 초안 실행에 넘긴다.
   * 요구를 고치면 그때까지의 지시를 지운다. 받는 사람에서 뺀 사람은 초안 텍스트 밖이라 그대로 둔다.
   * 고친 요구는 한 문장이라 줄바꿈을 공백으로 잇는다. 준비됨이 아니거나 덧붙일 지시나 고친 요구가 비어 있으면 아무것도 하지 않는다.
   * 담당 해제로 막힌 묶음도 다시 만들지 않는다. 다시 만들면 초안과 편집본을 지우고, 생성 직전 확인이 곧 실행을 멈추기 때문이다.
   * 저장소가 정해지지 않은 초안(고른 저장소도 매핑도 없음)도 다시 만들지 않는다. 다른 저장소로 다시 만들려면 `regenerateWithRepos`를 쓴다.
   */
  async regenerate(bundleId: number, request: RegenerationRequest): Promise<void> {
    /** 경로에 따라 바꿀 지시와 고친 요구. 덧붙일 지시나 고친 요구가 비었으면 `null`. */
    const inputs = regenerationInputsOf(request);
    if (!inputs) return;
    /** 다시 만들 묶음. */
    const target = this.bundles.find((item) => item.id === bundleId);
    /** 그 묶음 Flow 프로젝트에 저장소 매핑이 있는지 여부. 조회하다 예외가 나면 없는 것으로 본다. */
    const mapped = target ? await this.options.resolveRepos(target.projectId).then((resolution) => resolution.kind !== 'unmapped', () => false) : false;
    await this.change(bundleId, `bundle.regenerated-${request.path}`, (bundle) => {
      // 저장소가 정해지지 않은 초안은 다시 만들 저장소가 없어 다시 만들지 않는다. 초안을 버리지 않는다.
      if (!bundle.draft || !canRegenerate(bundle.status) || isUnassignedBlocked(bundle) || isRepoUndetermined(bundle, mapped)) return null;
      return { ...bundle, ...regenerationOf(bundle, request.path), ...inputs(bundle.directives) };
    });
  }

  /**
   * 준비됨 묶음의 초안을 편집기에서 고친 텍스트를 편집본으로 저장한다. 원래 초안에서 만든 편집기 텍스트와 같아지면 편집본을 지운다.
   * 초안이 없거나 준비됨이 아니면 아무것도 하지 않는다.
   */
  async editDraft(bundleId: number, text: string): Promise<void> {
    await this.change(bundleId, 'bundle.draft-edited', (bundle) => {
      if (!bundle.draft || !canEditDraft(bundle.status)) return null;
      /** 저장할 편집본. */
      const editedText = text === draftEditorText(bundle.draft) ? null : text;
      return editedText === bundle.editedText ? null : { ...bundle, editedText };
    });
  }

  /**
   * 초안을 내보낸 기록을 남긴다. 상태와 처리한 시각은 바꾸지 않는다. `draftCreatedAt`은 내보낸 초안을 만든 시각이다.
   * 내보내는 사이 다시 만들어 그 초안이 없어졌으면 기록하지 않는다. 이미 만든 파일은 그대로 남는다.
   */
  async recordExport(bundleId: number, draftCreatedAt: number, exported: BundleExport): Promise<void> {
    await this.change(bundleId, 'bundle.export-recorded', (bundle) =>
      bundle.draft?.createdAt === draftCreatedAt ? { ...bundle, lastExport: exported } : null,
    );
  }

  /** "원래 초안으로 되돌리기". 준비됨 묶음의 편집본을 버려, 편집기 텍스트가 원래 초안으로 돌아가고 근거 번호가 다시 보인다. */
  async revertDraftEdit(bundleId: number): Promise<void> {
    await this.change(bundleId, 'bundle.draft-reverted', (bundle) =>
      bundle.editedText !== null && canEditDraft(bundle.status) ? { ...bundle, editedText: null } : null,
    );
  }

  /**
   * 준비됨 묶음의 받는 사람에서 한 사람을 뺀다. 더하는 기능은 없다. `index`는 화면에 보인 받는 사람 목록의 위치, `name`은 그 사람의 이름이다.
   * 화면은 사용자 ID를 모르므로 지금 목록에서 찾고, 그사이 목록이 바뀌어 그 자리의 이름이 다르면 다른 사람을 빼지 않게 아무것도 하지 않는다.
   */
  async removeRecipient(bundleId: number, index: number, name: string): Promise<void> {
    await this.change(bundleId, 'bundle.recipient-removed', (bundle) => {
      if (!canEditDraft(bundle.status)) return null;
      /** 뺄 사람. */
      const recipient = bundleRecipients(bundle)[index];
      if (!recipient || recipient.name !== name) return null;
      return { ...bundle, removedRecipients: [...bundle.removedRecipients, recipient.id] };
    });
  }

  /**
   * 준비됨이나 게시 실패 묶음의 게시를 시작해 게시 중(카운트다운)으로 둔다. 게시 중 묶음은 검토 대기에 남지만 트레이 검토 수에서는 빠진다.
   * 게시 실패의 직전 게시 기록은 지운다. 준비됨·게시 실패가 아니거나 게시할 수 없는 글(빈 편집기 텍스트, 상한을 넘는 게시 본문)이면 바꾸지 않는다. 시작했으면 참이다.
   */
  async startPosting(bundleId: number): Promise<boolean> {
    /** 게시 중이 된 묶음. */
    const changed = await this.change(bundleId, 'bundle.posting-started', (bundle) =>
      isPostable(bundle) ? { ...bundle, status: 'posting', posting: null, quitDuringCountdown: false } : null,
      // 게시 중이 되는 줄 안에서 확인을 함께 둬야, 바로 뒤에 들어온 멘션도 확인이 끝나기 전의 멘션으로 합쳐진다.
      () => this.postChecks.set(bundleId, { finished: false, answeredMentions: null }),
    );
    return changed !== null;
  }

  /**
   * 게시를 누를 때의 확인. 게시 중(카운트다운) 묶음의 Flow 내용을 다시 조회해 화면에 보이던 내용과 견준다.
   * 판정은 준비된 뒤의 변화 감시와 같은 규칙이다.
   * - 남은 멘션이 모두 내 답으로 빠지면 "이미 답함", 모두 사라지면 "원문 사라짐"으로 옮긴다. 표기만 빠지고 게시할 자리가 남아 있어도 같다.
   * - 담당 업무에서 내가 빠진 것을 확인하면(직접 멘션이 남은 합친 묶음 제외) 준비됨으로 돌려 게시를 막는다. 담당 여부를 알 수 없으면 해제로 보지 않는다.
   *   이 확인과 게시 요청 사이에 Flow에서 담당자가 바뀌면 막지 못한다. 확인이 늦어 결과 없이 게시하거나(`endPostCheck`) 조회하지 못해도
   *   그대로 게시하므로, 그때의 해제도 막지 못한다. 확인은 게시 직전의 안전망이지 원자적인 보장이 아니다.
   * - [게시]를 누를 때 화면에 없던 새 글(나를 멘션한 글 포함), 원문 수정, 새로 사라진 멘션이 있으면 준비됨으로 돌리고 알림 줄을 붙인다.
   * - 이미 알림 줄에 떠 있던 변화뿐이면 그대로 게시하게 두고, 조회한 내용에 있던 멘션을 이 PC가 게시할 글이 답한 범위로 둔다.
   * - 조회하지 못하면 그대로 게시하게 둔다. 이 확인은 게시를 막는 관문이 아니라 안전망이다.
   * 멈추면 묶음 변경을 알린 뒤 `onPostStopped`로 까닭을 알린다. 이 확인이 끝나기 전에 늦어서 결과 없이 게시했으면(`endPostCheck`) 결과를 버린다.
   */
  async checkBeforePost(bundleId: number): Promise<PostCheckOutcome> {
    /** 확인할 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    /** 이 묶음의 확인. 조회하는 사이에 취소하고 다시 눌렀으면 다른 확인이 된다. */
    const check = this.postChecks.get(bundleId);
    if (!bundle || bundle.status !== 'posting' || !check || check.finished) return 'skipped';

    /** 조회한 결과. 쓸 키가 없거나 조회 중 예외가 나면 `null`. */
    const result = await this.options.collectContext(structuredClone(bundle)).catch(() => null);
    /** 반영할 관찰. 조회하지 못했으면 `null`. */
    const observed = result ? observationOf(result) : null;

    return this.lane.run(async (): Promise<PostCheckOutcome> => {
      /** 지금 묶음. */
      const latest = this.bundles.find((item) => item.id === bundleId);
      if (!latest || latest.status !== 'posting' || latest.posting !== null || this.postChecks.get(bundleId) !== check || check.finished) return 'skipped';
      check.finished = true;
      if (!observed) {
        this.options.logger.warn('bundle.post-check-unavailable', { bundleId, reason: result ? (result.ok ? 'unknown' : result.failure.kind) : 'no-key' });
        return 'unchecked';
      }

      /** 조회한 내용을 반영한 묶음. 아직 게시 중이다. */
      const checkedBundle = applyWatch(latest, observed, this.options.clock.now(), this.postedRanges());
      /** 누를 때 화면에 없던 변화. */
      const unseen = unseenChanges(latest, checkedBundle);
      /** 게시를 멈춘 까닭. 멈추지 않으면 `null`. */
      let stop: PostStop | null = null;
      if (checkedBundle.status === 'already-answered' || checkedBundle.status === 'source-gone') stop = { kind: checkedBundle.status };
      else if (isUnassignedBlocked(checkedBundle)) stop = { kind: 'unassigned' };
      else if (unseen.newWritings.length > 0 || unseen.editedWritings.length > 0 || unseen.goneMentions > 0) {
        stop = {
          kind: 'changed',
          newMentionCount: 0,
          newWritingCount: unseen.newWritings.length,
          edited: unseen.editedWritings.length > 0,
          goneMentionCount: unseen.goneMentions,
        };
      }
      if (!stop) {
        // 알림 줄에 새 글로 떠 있던, 아직 알림이 오지 않은 나를 멘션한 글도 사용자가 보고 누른 것이라 범위에 넣는다.
        check.answeredMentions = uniqueLocations([...activeMentions(checkedBundle).map(mentionLocationOf), ...(result?.ok ? result.myMentions : [])]);
        this.options.logger.info('bundle.post-check-passed', { bundleId });
        return 'passed';
      }

      /** 게시를 멈춘 묶음. 화면에 없던 변화면 준비됨으로 돌려 알림 줄을 붙이고, 담당 해제면 초안을 둔 채 준비됨으로 돌려 게시를 막는다. */
      const next: MentionBundle = stop.kind === 'changed' || stop.kind === 'unassigned' ? { ...checkedBundle, status: 'ready' } : checkedBundle;
      await this.options.stateStore.saveBundle(next);
      this.bundles = this.bundles.map((item) => (item.id === bundleId ? next : item));
      this.postChecks.delete(bundleId);
      this.options.logger.info('bundle.post-stopped', { bundleId, status: next.status, reason: stop.kind });
      this.emit();
      this.emitStopped(bundleId, stop);
      return 'stopped';
    });
  }

  /**
   * 카운트다운이 끝난 뒤에도 게시를 누를 때의 확인이 끝나지 않아 결과 없이 게시한다. 늦게 끝난 확인의 결과는 버리고,
   * 이 뒤에 들어온 멘션은 확인이 끝난 뒤의 멘션으로 보아 합치지 않는다.
   */
  endPostCheck(bundleId: number): void {
    /** 끝낼 확인. */
    const check = this.postChecks.get(bundleId);
    if (check) check.finished = true;
  }

  /**
   * 카운트다운 중인 게시를 취소해 준비됨으로 돌린다. 초안·편집본·받는 사람은 그대로다. 게시를 누를 때의 확인은 버린다.
   * 게시 요청을 이미 보냈으면(게시 기록이 있음) 취소하지 않는다. 취소했으면 참이다.
   */
  async cancelPosting(bundleId: number): Promise<boolean> {
    /** 준비됨으로 돌아간 묶음. */
    const changed = await this.change(
      bundleId,
      'bundle.posting-cancelled',
      (bundle) => (bundle.status === 'posting' && bundle.posting === null ? { ...bundle, status: 'ready' } : null),
      () => this.postChecks.delete(bundleId),
    );
    return changed !== null;
  }

  /**
   * 카운트다운이 끝난 묶음의 게시 요청을 보내기 직전에, "게시 요청 보냄"과 게시 본문을 게시 기록으로 먼저 저장한다.
   * 저장했으면 보낼 게시 본문을 돌려준다. 그사이 취소했거나 이미 보냈으면 `null`이다.
   * 게시할 수 없는 글이 되었으면 보내지 않고 준비됨으로 돌린 뒤 `null`이다.
   */
  async recordPostRequest(bundleId: number): Promise<string | null> {
    /** 게시를 누를 때 조회한 내용에 있던 멘션. 조회하지 못했으면 `null`. */
    const checkedMentions = this.postChecks.get(bundleId)?.answeredMentions ?? null;
    /** 게시 기록을 저장한 묶음. */
    const changed = await this.change(
      bundleId,
      'bundle.post-requested',
      (bundle) => {
        if (bundle.status !== 'posting' || bundle.posting !== null) return null;
        /** 보낼 게시 본문. 게시 중에는 초안과 받는 사람을 바꿀 수 없어 [게시]를 누를 때와 같다. */
        const body = postableBody(bundle);
        if (body === null) return { ...bundle, status: 'ready' };
        // 조회하지 못했으면, 확인이 끝나기 전의 새 멘션은 게시를 멈추므로 지금 남은 멘션이 곧 [게시]를 누를 때 본 멘션이다.
        /** 이 글이 답한 멘션 위치. */
        const answeredMentions = checkedMentions ? structuredClone(checkedMentions) : activeMentions(bundle).map(mentionLocationOf);
        return { ...bundle, posting: { body, sentAt: this.options.clock.now(), postedId: null, failure: null, answeredMentions } };
      },
      () => this.postChecks.delete(bundleId),
    );
    return changed?.posting?.body ?? null;
  }

  /** 게시 요청이 성공했다. 올라간 글의 ID(`commentId`나 `replyId`)를 게시 기록에 더하고 게시됨으로 둔다. 처리한 시각은 완료할 때 적는다. */
  async markPosted(bundleId: number, postedId: string): Promise<void> {
    await this.change(bundleId, 'bundle.posted', (bundle) =>
      bundle.status === 'posting' && bundle.posting
        ? { ...bundle, status: 'posted', posting: { ...bundle.posting, postedId } }
        : null,
    );
  }

  /**
   * 게시 요청을 보낸 게시 중 묶음을 게시 실패로 둔다. 게시 기록(보낸 게시 본문)에 사유를 더하고, 초안·편집본·받는 사람은 그대로 둔다.
   * 게시 실패로 두었으면 참이다. 게시 요청을 보낸 게시 중이 아니면 바꾸지 않고 거짓이다.
   */
  async markPostFailed(bundleId: number, failure: PostFailureReason): Promise<boolean> {
    /** 게시 실패가 된 묶음. */
    const changed = await this.change(bundleId, 'bundle.post-failed', (bundle) =>
      bundle.status === 'posting' && bundle.posting && bundle.posting.postedId === null
        ? { ...bundle, status: 'post-failed', posting: { ...bundle.posting, failure } }
        : null,
    );
    return changed !== null;
  }

  /** 게시하지 못한 게시 중 묶음을 준비됨으로 돌린다. 게시 기록은 지우고 초안·편집본·받는 사람은 그대로 둔다. */
  async returnToReady(bundleId: number): Promise<void> {
    await this.change(
      bundleId,
      'bundle.posting-returned',
      (bundle) => (bundle.status === 'posting' ? { ...bundle, status: 'ready', posting: null } : null),
      () => this.postChecks.delete(bundleId),
    );
  }

  /**
   * 묶음을 완료한다. 처리됨의 "완료함"이 되고, 7일 안에 되돌릴 수 있다. 이미 처리됨이거나 생성 중·게시 중이면 아무것도 하지 않는다.
   * Flow에는 아무 요청도 보내지 않는다.
   */
  async complete(bundleId: number): Promise<void> {
    await this.change(bundleId, 'bundle.completed', (bundle) => {
      if (isProcessed(bundle.status) || bundle.status === 'generating' || bundle.status === 'posting') return null;
      return { ...bundle, status: 'completed', processedAt: this.options.clock.now() };
    });
  }

  /**
   * 완료함, 이미 답함, 원문 사라짐, 담당 해제에서 되돌린다. 게시한 뒤 완료했으면 그대로 게시됨이 된다. 그 밖에는 초안이 있으면 그대로 준비됨이 되고, 없으면 새로 만들도록 생성 중으로 올린다.
   * 초안이 없는데 정해 둔 저장소의 폴더가 사라졌으면 저장소 확인 필요로, 매핑도 고른 저장소도 없으면 저장소 매핑 필요로 돌아간다.
   * 이미 답함·원문 사라짐에서 되돌리면 그때 있던 내 답과 사라진 멘션을 기록해 이후 판정에서 뺀다. 내 답은 Flow에서 새로 조회한다.
   * 같은 답이나 같은 사라짐으로 다시 처리됨이 되지 않게 하려는 것이고, 그래서 빠졌던 멘션도 다시 든다. 조회하지 못하면 판정 때 기록한 답만 뺀다.
   * 완료함에서 되돌리면 답을 빼지 않아, 이미 답한 앞선 멘션은 빠진 채로 둔다.
   */
  async restore(bundleId: number): Promise<void> {
    /** 되돌릴 묶음. */
    const bundle = this.bundles.find((item) => item.id === bundleId);
    if (!bundle || !isProcessed(bundle.status)) return;
    // 7일이 지났으면 아직 정리하지 않았어도 되돌리지 않고 지금 정리해 목록에서 뺀다.
    if (isExpired(bundle, this.options.clock.now())) {
      await this.archiveExpired();
      return;
    }
    /** 지금 Flow에 있는 내 답. 자동으로 옮겨진 묶음이 아니거나 조회하지 못하면 `null`. */
    const current = isAutoProcessed(bundle.status) ? await this.options.findMyAnswers(bundle).catch(() => null) : null;
    /** 초안이 없을 때 돌아갈 상태를 정할 읽을 저장소. 고른 구성이 있으면 그 구성, 없으면 저장소 매핑이다. */
    const resolution = await this.resolutionOf(bundle);

    // 조회하는 사이에 상태가 바뀌었을 수 있으므로 줄에 들어가 지금 값으로 다시 본다.
    /** 되돌린 묶음. */
    const restored = await this.change(bundleId, 'bundle.restored', (latest) => {
      if (!isProcessed(latest.status) || isExpired(latest, this.options.clock.now())) return null;
      // 게시한 뒤 완료한 묶음은 이미 끝난 답변이라 다시 판정하지 않고 게시됨으로 돌린다.
      if (latest.status === 'completed' && hasPostedAnswer(latest)) return { ...latest, status: 'posted', processedAt: null };
      /** 판정에서 뺄 것을 기록하는지 여부. */
      const recording = isAutoProcessed(latest.status);
      /** 되돌린 뒤의 내 답 기록. */
      const answers = recording ? excludeAnswers(latest.answers, current ?? []) : latest.answers;
      /** 되돌린 뒤의 멘션. 사라진 멘션은 사라짐 판정에서 빼기로 기록하고 다시 든다. */
      const mentions = judgeAnswered(recording ? latest.mentions.map(excludeGone) : latest.mentions, answers, this.postedRanges());
      /** 처리됨에서 벗어난 묶음. 카운트다운 중에 앱이 꺼졌다는 표시는 처리한 때 이미 본 것이라 지운다. */
      const reopened = { ...latest, processedAt: null, answers, mentions, quitDuringCountdown: false };
      // 초안이 있으면 그대로 준비됨이다. 합쳐진 뒤 다시 만들지 않은 새 멘션 표시도 그대로 둔다.
      if (latest.draft) return { ...reopened, status: 'ready' };
      return { ...reopened, ...statusWithoutDraft(resolution), failure: null, newMentionCount: 0 };
    });
    // 초안 없이 기다리게 되면 원문 영역에 보일 맥락을 새로 조회한다. 생성 중이면 초안 실행 직전에 조회한다.
    if (restored && showsContextWithoutDraft(restored)) await this.refreshContexts([bundleId]);
  }

  /**
   * 비밀 파일 패턴을 추가한 뒤 게시하지 않은 초안의 근거 경로를 `secretPatterns`(기본 목록과 추가 패턴 전부)로 다시 검사한다.
   * 근거가 패턴에 맞으면 결과(초안과 편집본)를 버린다. 사용자 행동을 기다리던 묶음(준비됨, 게시 실패, 카운트다운 중인 게시 중)은
   * "비밀 파일을 근거로 듦" 실패로 옮기고, 카운트다운 중이었으면 게시를 멈췄다고 알린다. 처리됨 묶음은 상태를 그대로 두고 초안만 버려,
   * 되돌리면 새로 만든다. 다시 만들지는 않는다. 결과를 버린 묶음의 ID를 돌려준다.
   */
  async discardSecretEvidenceDrafts(secretPatterns: readonly string[]): Promise<number[]> {
    // 실행을 끊기에는 늦어 옛 패턴으로 검사한 초안을 저장하는 중일 수 있으므로, 맡은 묶음 바꾸기가 끝난 뒤에 검사할 초안을 고른다.
    await this.whenIdle();
    /** 결과를 버린 묶음의 ID. */
    const discarded: number[] = [];
    for (const candidate of this.bundles.filter(hasUnpostedDraft)) {
      /** 검사할 초안. */
      const draft = candidate.draft!;
      /** 비밀 파일 패턴에 맞는 근거. 파일을 보는 동안 줄을 막지 않게 줄 밖에서 찾는다. */
      const secret = await findSecretEvidence(draft, secretPatterns);
      if (!secret) continue;
      /** 카운트다운 중이던 게시를 멈췄는지 여부. */
      let postStopped = false;
      /** 결과를 버린 묶음. */
      const changed = await this.change(
        candidate.id,
        'bundle.secret-evidence-discarded',
        (bundle) => {
          // 검사하는 사이에 다시 만들었거나 게시 요청을 보냈으면 검사한 초안이 아니므로 그대로 둔다.
          if (!hasUnpostedDraft(bundle) || bundle.draft?.createdAt !== draft.createdAt) return null;
          if (isProcessed(bundle.status)) return { ...bundle, draft: null, editedText: null };
          postStopped = bundle.status === 'posting';
          return {
            ...bundle,
            status: 'failed',
            draft: null,
            editedText: null,
            posting: null,
            quitDuringCountdown: false,
            failure: { reason: 'secret-evidence', detail: null, lastStep: null, runKind: null },
          };
        },
        () => this.postChecks.delete(candidate.id),
      );
      if (!changed) continue;
      discarded.push(changed.id);
      if (postStopped) this.emitStopped(changed.id, { kind: 'secret-evidence' });
    }
    return discarded;
  }

  /**
   * 최근 멘션 확인 목록의 줄 태그를 정할 때 쓴다. 멘션 위치에 묶음이 있으면 가장 최근 묶음을, 최소 기록만 있으면 `record`를, 없으면 `none`을 돌려준다.
   * `requestMention`이 기존 기록을 찾는 기준과 같다.
   */
  manualPlaceOf(mention: MentionLocation): ManualPlace {
    /** 찾을 멘션 위치. */
    const location = mentionLocationKey(mention);
    /** 그 위치를 든 가장 최근 실제 묶음. */
    const existing = this.bundles
      .filter((bundle) => bundle.mentions.some((item) => mentionLocationKey(item) === location))
      .sort((a, b) => b.id - a.id)[0];
    if (existing) return { kind: 'bundle', bundleId: existing.id, status: existing.status };
    return this.minimalRecords.some((item) => item.mentions.some((recorded) => mentionLocationKey(recorded) === location)) ? { kind: 'record' } : { kind: 'none' };
  }

  /**
   * 최근 멘션 확인 목록의 담당 업무 줄 태그를 정할 때 쓴다. 업무의 묶음 자리는 게시물 본문이므로, 본문 자리에 묶음이 있으면 가장 최근 묶음을,
   * 최소 기록만 있으면 `record`를, 없으면 `none`을 돌려준다. 본문 멘션 묶음도 같은 자리라 넣는다.
   */
  assignmentPlaceOf(postId: string): ManualPlace {
    /** 업무 본문 자리. */
    const place = bundlePlaceKey({ postId, remarkId: '-1' });
    /** 그 자리의 가장 최근 실제 묶음. */
    const existing = this.latestBundleAt(place);
    if (existing) return { kind: 'bundle', bundleId: existing.id, status: existing.status };
    return this.minimalRecords.some((record) => bundlePlaceKey(record) === place) ? { kind: 'record' } : { kind: 'none' };
  }

  /**
   * 최근 멘션 확인에서 고른 멘션으로 게시할 수 있는 수동 요청 묶음을 만든다. 멘션 위치로 기존 기록을 찾는다.
   * - 그 위치를 든 묶음이 있으면(처리되지 않았거나 처리한 지 7일 안) 새로 만들지 않고 그 묶음을 돌려준다.
   * - 최소 기록만 남았으면 그 최소 기록을 지우고 새 묶음을 만든다. 기록이 없으면 새 묶음을 만든다.
   * 새 묶음은 일반 묶음처럼 저장소 매핑을 확인해 생성 중이나 저장소 확인 필요로 올라오고, 만들 때 "이미 답함"을 판정하지 않는다.
   * 감지 기준점은 옮기지 않고 묶음과 그 멘션 위치(처리 기록)만 함께 저장하므로, 이후 같은 위치의 알림은 감지가 버린다.
   */
  async requestMention({ mention, postTitle, connectUrl }: RecentMention): Promise<ManualRequestResult> {
    /** 고른 멘션 위치. */
    const location = mentionLocationKey(mention);
    return this.addManual(mention, {
      existing: () => this.bundles
        .filter((bundle) => bundle.mentions.some((item) => mentionLocationKey(item) === location))
        .sort((a, b) => b.id - a.id)[0],
      replaces: (record) => record.mentions.some((recorded) => mentionLocationKey(recorded) === location),
      contents: { postTitle, connectUrl, mentions: [{ ...mention, answered: false, gone: false, goneExcluded: false }] },
    });
  }

  /**
   * 최근 멘션 확인에서 고른 담당 업무로 게시할 수 있는 수동 요청 묶음을 만든다. 업무의 묶음 자리인 게시물 본문으로 기존 기록을 찾는다(`assignmentPlaceOf`와 같은 기준).
   * - 본문 자리에 묶음이 있으면(본문 멘션 묶음 포함, 처리되지 않았거나 처리한 지 7일 안. 게시됨도 넣는다) 새로 만들지 않고 그 묶음을 돌려준다.
   * - 업무 묶음의 최소 기록만 남았으면 그 최소 기록을 지우고 새 묶음을 만든다. 기록이 없으면 새 묶음을 만든다.
   *   같은 본문에서 처리한 본문 멘션의 최소 기록은 그 멘션 줄의 기록이라 남긴다. 멘션 위치를 다시 감지하지 않고 멘션 줄이 "처리됨"으로 남게 한다.
   * 새 묶음은 업무 작성자를 기본 받는 사람으로 둔 담당 업무 묶음이고, 배정 시각이 추정이면 그 사실을 배정 자료에 남긴다. 만들 때 "이미 답함"을 판정하지 않는다.
   * 담당 업무 감지 상태(기준점, 초기 업무 목록, 후보)는 바꾸지 않고 묶음과 업무 처리 기록만 함께 저장하므로, 이후 같은 업무를 자동 감지가 또 만들지 않는다.
   */
  async requestAssignment({ alarm, post, taskId, assignedAt, assignedAtEstimated }: RecentAssignment): Promise<ManualRequestResult> {
    /** 업무 본문 자리. */
    const place = bundlePlaceKey({ postId: post.postId, remarkId: '-1' });
    return this.addManual({ postId: post.postId, remarkId: '-1', projectId: alarm.projectId }, {
      existing: () => this.latestBundleAt(place),
      replaces: (record) => bundlePlaceKey(record) === place && record.mentions.length === 0,
      contents: {
        postTitle: post.title,
        connectUrl: post.connectUrl,
        assignment: { taskId, authorId: post.registerId, authorName: post.registerName, assignedAt, ...(assignedAtEstimated ? { assignedAtEstimated: true } : {}) },
      },
    });
  }

  /**
   * 최근 멘션 확인에서 고른 항목으로 수동 요청 묶음을 만든다. `existing`이 찾은 묶음이 있으면 새로 만들지 않고 그 묶음을 돌려준다.
   * 없으면 `replaces`에 맞는 최소 기록을 지우고, `origin`의 자리와 프로젝트에 `contents`를 채운 새 묶음을 함께 저장한다.
   * 새 묶음은 일반 묶음처럼 저장소 매핑을 확인해 생성 중이나 저장소 확인 필요로 올라온다.
   */
  private async addManual(
    origin: Pick<Mention, 'postId' | 'remarkId' | 'projectId'>,
    { existing, replaces, contents }: {
      existing: () => MentionBundle | undefined;
      replaces: (record: MinimalRecord) => boolean;
      contents: Pick<MentionBundle, 'postTitle' | 'connectUrl'> & Partial<Pick<MentionBundle, 'mentions' | 'assignment'>>;
    },
  ): Promise<ManualRequestResult> {
    // 7일이 지난 처리됨 묶음은 되돌릴 수 없으므로 먼저 정리해 최소 기록으로 다룬다.
    await this.archiveExpired();
    /** 초안 없는 묶음이 갈 상태를 정할 저장소 매핑. */
    const resolution = (await this.resolveProjects([origin.projectId])).get(origin.projectId);
    /** 만들거나 찾은 묶음. */
    const outcome = await this.lane.run(async (): Promise<{ kind: ManualRequestResult['kind']; bundle: MentionBundle }> => {
      /** 그 항목의 기존 묶음. */
      const found = existing();
      if (found) return { kind: 'existing', bundle: found };

      /** 새 묶음과 함께 지울 그 항목의 최소 기록 ID. */
      const replacedRecordIds = new Set(this.minimalRecords.filter(replaces).map((record) => record.bundleId));
      /** 저장할 수동 요청 묶음. */
      const bundle: UnsavedBundle = { ...newBundle(origin, this.options.clock.now(), resolution), ...contents, manual: true };
      /** 저장한 묶음. */
      const saved = await this.options.stateStore.addManualBundle(bundle, [...replacedRecordIds]);
      this.minimalRecords = this.minimalRecords.filter((record) => !replacedRecordIds.has(record.bundleId));
      this.bundles = [...this.bundles, saved];
      this.options.logger.info('bundle.manual-created', { bundleId: saved.id, status: saved.status, replacedRecords: [...replacedRecordIds].join(',') || null });
      this.emit();
      return { kind: 'created', bundle: saved };
    });
    if (outcome.kind === 'created') {
      if (isRepoWaiting(outcome.bundle)) this.announceRepoWait([outcome.bundle]);
      if (showsContextWithoutDraft(outcome.bundle)) await this.refreshContexts([outcome.bundle.id]);
    }
    return { kind: outcome.kind, bundleId: outcome.bundle.id };
  }

  /**
   * 처리한 지 7일이 된 처리됨 묶음을 목록에서 뺀다. 전체 기록을 지우고 최소 기록만 남긴다. 게시됨은 완료하기 전에는 빼지 않는다. 뺀 묶음 수를 돌려준다.
   * 보관 정리가 앱을 켤 때와 하루에 한 번 부르고, 7일이 지난 묶음을 되돌리려 할 때도 부른다.
   */
  archiveExpired(): Promise<number> {
    // 줄에서 앞선 일을 기다리는 동안 시각이 지나도, 정리를 부른 때를 기준으로 7일을 잰다.
    /** 정리를 부른 시각. */
    const now = this.options.clock.now();
    return this.lane.run(async () => {
      // 보관 중인 계정의 처리한 묶음도 시계대로 정리한다. 화면에 보이지 않으므로 알리지 않는다.
      /** 보관 중인 계정에서 목록에서 뺄 묶음. */
      const storedExpired = (await this.options.stateStore.listStoredBundles()).filter((bundle) => isExpired(bundle, now));
      if (storedExpired.length > 0) {
        await this.options.stateStore.archiveBundles(storedExpired.map(minimalRecordOf));
        this.options.logger.info('bundle.stored-account-archived', { count: storedExpired.length });
      }

      /** 목록에서 뺄 묶음. */
      const expired = this.bundles.filter((bundle) => isExpired(bundle, now));
      if (expired.length === 0) return 0;

      /** 남길 최소 기록. */
      const records = expired.map(minimalRecordOf);
      await this.options.stateStore.archiveBundles(records);
      /** 뺀 묶음 ID. */
      const ids = new Set(expired.map((bundle) => bundle.id));
      this.bundles = this.bundles.filter((bundle) => !ids.has(bundle.id));
      this.minimalRecords = [...this.minimalRecords, ...records];
      this.options.logger.info('bundle.archived', { count: records.length });
      this.emit();
      return records.length;
    });
  }

  /**
   * 묶음 하나를 `update`로 바꿔 저장한다. `update`가 `null`을 돌려주면 바꾸지 않는다. 바꾼 묶음을 돌려주고, 바꾸지 않았거나 없는 묶음이면 `null`.
   * `onSaved`는 바꿔 저장했을 때 같은 줄 안에서 듣는 쪽에 알리기 전에 한다. 메모리에만 두는 값을 저장한 묶음과 함께 바꿀 때 쓴다.
   */
  private change(
    bundleId: number,
    event: string,
    update: (bundle: MentionBundle) => MentionBundle | null,
    onSaved?: () => void,
  ): Promise<MentionBundle | null> {
    return this.lane.run(async () => {
      /** 바꿀 묶음. */
      const bundle = this.bundles.find((item) => item.id === bundleId);
      /** 바꾼 묶음. */
      const next = bundle ? update(structuredClone(bundle)) : null;
      if (!next) return null;

      await this.options.stateStore.saveBundle(next);
      this.bundles = this.bundles.map((item) => (item.id === bundleId ? next : item));
      onSaved?.();
      this.options.logger.info(event, { bundleId, status: next.status });
      this.emit();
      return structuredClone(next);
    });
  }

  /** 듣는 쪽에 게시를 멈췄다고 알린다. */
  private emitStopped(bundleId: number, stop: PostStop): void {
    for (const listener of this.stopListeners) listener(bundleId, structuredClone(stop));
  }

  /**
   * 이 PC가 게시한 글마다 그 글이 답한 멘션 위치. 이 PC가 게시한 글은 게시를 누를 때 조회한 내용에 있던 멘션에만 답한 것으로 보기 때문이다.
   * 그래야 게시 중에 들어와 새 묶음이 된 멘션이 그 글 때문에 바로 "이미 답함"으로 숨지 않는다. 다른 PC나 Flow 화면에서 쓴 내 답은 시각으로 판정한다.
   */
  private postedRanges(): PostedAnswerRanges {
    /** 묶음과 최소 기록마다 게시한 글과 그 글이 답한 범위. */
    const posted = [
      ...this.bundles.map((bundle) => bundle.posting),
      ...this.minimalRecords.map((record) => record.posted),
    ];
    return new Map(
      posted.flatMap((item): [string, Set<string>][] =>
        item?.postedId ? [[item.postedId, new Set(item.answeredMentions.map(mentionLocationKey))]] : [],
      ),
    );
  }

  /** Flow 프로젝트마다 저장소 매핑을 한 번씩 확인한다. 확인하다 예외가 나면 매핑이 없는 것으로 본다. */
  private async resolveProjects(projectIds: readonly string[]): Promise<Map<string, RepoResolution>> {
    /** 확인할 Flow 프로젝트. 같은 프로젝트는 한 번만 확인한다. */
    const unique = [...new Set(projectIds)];
    /** 프로젝트마다 확인한 결과. */
    const resolved = await Promise.all(
      unique.map(async (projectId): Promise<[string, RepoResolution]> => [
        projectId,
        await this.options.resolveRepos(projectId).catch((): RepoResolution => ({ kind: 'unmapped' })),
      ]),
    );
    return new Map(resolved);
  }

  /**
   * 자리의 새 멘션을 합칠 묶음. 게시됨도 처리됨도 아닌 실제 묶음이고, 되돌린 묶음과 새 묶음이 함께 있으면 가장 최근에 만든 묶음이다.
   * 게시 중 묶음에는 게시를 누를 때의 확인이 끝나기 전에만 합친다(합치면 게시를 멈춘다). 확인이 끝난 뒤에는 게시를 그대로 진행하고 새 멘션은 새 묶음이 된다.
   */
  private openBundleAt(place: string): MentionBundle | undefined {
    return this.bundles
      .filter(
        (bundle) =>
          isUnfinished(bundle.status) &&
          (bundle.status !== 'posting' || this.isCheckingPost(bundle)) &&
          bundlePlaceKey(bundle) === place,
      )
      .sort((a, b) => b.id - a.id)[0];
  }

  /** 이 자리의 가장 최근 실제 묶음. 게시됨·처리됨과 게시 중도 넣는다. 본문 자리의 멘션과 담당자 지정을 한 묶음으로 합칠 때 쓴다. */
  private latestBundleAt(place: string): MentionBundle | undefined {
    return this.bundles.filter((bundle) => bundlePlaceKey(bundle) === place).sort((a, b) => b.id - a.id)[0];
  }

  /** 이 자리의 담당 업무 묶음. 게시됨·처리됨과 게시 중도 넣는다. */
  private assignmentBundleAt(place: string): MentionBundle | undefined {
    /** 이 자리의 가장 최근 실제 묶음. */
    const latest = this.latestBundleAt(place);
    return latest?.assignment ? latest : undefined;
  }

  /** 게시 중 묶음이 아직 게시 요청을 보내지 않았고 게시를 누를 때의 확인이 끝나지 않았는지 본다. */
  private isCheckingPost(bundle: MentionBundle): boolean {
    return bundle.status === 'posting' && bundle.posting === null && this.postChecks.get(bundle.id)?.finished === false;
  }

  /** 듣는 쪽에 묶음이 바뀌었다고 알린다. */
  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** 변화 감시가 조회할 묶음인지 본다. 사용자 행동을 기다리는 묶음과, 담당 여부만 보는 생성 중 담당 업무 묶음이다. */
function isWatchTarget(bundle: MentionBundle): boolean {
  return isWatched(bundle.status) || isGeneratingAssignment(bundle);
}

/** 담당 여부를 감시하는 생성 중 담당 업무 묶음인지 본다. */
function isGeneratingAssignment(bundle: MentionBundle): boolean {
  return bundle.status === 'generating' && bundle.assignment !== undefined;
}

/** 멘션 하나로 시작하는 새 묶음. 저장소 매핑을 확인한 결과로 생성 중이나 저장소 확인 필요로 올라온다. */
function newBundle(mention: Pick<Mention, 'postId' | 'remarkId' | 'projectId'>, now: number, resolution: RepoResolution | undefined): UnsavedBundle {
  return {
    id: null,
    postId: mention.postId,
    remarkId: mention.remarkId,
    projectId: mention.projectId,
    ...statusWithoutDraft(resolution ?? { kind: 'unmapped' }),
    postTitle: '',
    connectUrl: null,
    mentions: [],
    answers: [],
    newMentionCount: 0,
    createdAt: now,
    processedAt: null,
    context: null,
    watchedContext: null,
    userRepos: null,
    draft: null,
    editedText: null,
    removedRecipients: [],
    directives: [],
    fixedRequirement: null,
    regeneration: null,
    failure: null,
    runs: [],
    posting: null,
    quitDuringCountdown: false,
    manual: false,
    lastExport: null,
  };
}

/** 실패 묶음을 다시 시도할 때 바꿀 것. 생성 중으로 올라 초안 대기열에 들어가고, 합쳐진 새 멘션도 이번 초안에 들어간다. */
const retried = { status: 'generating', failure: null, newMentionCount: 0 } as const satisfies Partial<MentionBundle>;

/**
 * 다시 만들 때 바로 지우는 것. 직전 초안과 편집본, 비교 기준(초안을 만들 때 넘긴 맥락)과 그것과 견주던 감시 내용,
 * 그 초안을 카운트다운 중에 앱이 꺼져 게시하지 않았다는 표시다. 생성 중으로 올라 초안 대기열에 들어간다.
 */
const clearedForRegeneration = {
  status: 'generating',
  draft: null,
  editedText: null,
  context: null,
  watchedContext: null,
  failure: null,
  newMentionCount: 0,
  quitDuringCountdown: false,
} as const satisfies Partial<MentionBundle>;

/**
 * 준비됨 묶음을 `path` 경로로 다시 만들 때 바꿀 것. 직전 초안과 비교 기준을 지우고 다음 초안 실행에 넘길 재생성을 남긴다.
 * 지시를 덧붙이면 직전 결과를 남긴다.
 */
function regenerationOf(bundle: Pick<MentionBundle, 'draft'>, path: RegenerationPath): Pick<MentionBundle, 'regeneration'> & typeof clearedForRegeneration {
  /** 직전 초안. */
  const draft = bundle.draft!;
  /** 재생성. */
  const regeneration: Regeneration = {
    path,
    previous: path === 'directive' ? structuredClone({ requirement: draft.requirement, paragraphs: draft.paragraphs, evidence: draft.evidence }) : null,
    // 자동 선택의 결과는 이어 쓰지 않는다. 저장된 값은 읽지 않는다.
    autoSelected: null,
  };
  return { ...clearedForRegeneration, regeneration };
}

/**
 * 재생성 경로에 따라 묶음의 지시와 고친 요구를 어떻게 바꿀지 정한다. 지금까지의 지시를 받아 바꿀 값을 돌려주는 함수다.
 * 다시 만들기는 지시를 두고 고친 요구를 지운다. 지시를 덧붙이면 끝에 더하고, 요구를 고치면 지시를 비운다.
 * 고친 요구는 한 문장이라 줄바꿈을 공백으로 잇는다. 앞뒤 공백을 뗀 지시나 고친 요구가 비었으면 `null`.
 */
function regenerationInputsOf(
  request: RegenerationRequest,
): ((directives: readonly string[]) => Pick<MentionBundle, 'directives' | 'fixedRequirement'>) | null {
  switch (request.path) {
    case 'again':
      return (directives) => ({ directives: [...directives], fixedRequirement: null });
    case 'directive': {
      /** 덧붙일 지시. */
      const directive = request.directive.trim();
      return directive === '' ? null : (directives) => ({ directives: [...directives, directive], fixedRequirement: null });
    }
    case 'requirement': {
      /** 고친 요구. */
      const requirement = request.requirement.trim().replace(/\s*\n\s*/g, ' ');
      return requirement === '' ? null : () => ({ directives: [], fixedRequirement: requirement });
    }
  }
}

/** 사용자가 고른 구성의 폴더가 지금 모두 있는지 본다. 매핑과 같은 모양으로 돌려준다. */
async function resolveUserRepos(repos: readonly string[]): Promise<RunRepos | Extract<RepoResolution, { kind: 'missing-folders' }>> {
  /** 없는 폴더. */
  const missing = await missingFolders(repos);
  return missing.length > 0 ? { kind: 'missing-folders', paths: missing } : { kind: 'user', repos: [...repos] };
}

/**
 * 초안이 없는 묶음이 읽을 저장소 확인 결과에 따라 갈 상태. 읽을 저장소가 있으면 초안을 만들러 생성 중으로 간다.
 * 매핑도 고른 저장소도 없으면 선택 실행 없이 저장소 매핑 필요, 정해 둔 폴더가 사라졌으면 "연결된 저장소 폴더를 찾을 수 없음" 사유로 저장소 확인 필요다.
 */
function statusWithoutDraft(resolution: BundleRepoResolution): Pick<MentionBundle, 'status' | 'repoCheck'> {
  switch (resolution.kind) {
    case 'mapped':
    case 'user':
      return { status: 'generating', repoCheck: null };
    case 'unmapped':
      return { status: 'repo-check-needed', repoCheck: { kind: 'unmapped' } };
    case 'missing-folders':
      return { status: 'repo-check-needed', repoCheck: { kind: 'missing-folders', paths: [...resolution.paths] } };
  }
}

/** 초안 없이 저장소 대기(저장소 매핑 필요, 저장소 확인 필요)로 기다리는 묶음인지 본다. 읽을 저장소가 생기면 다시 만들 대상이다. */
function isRepoWaiting(bundle: MentionBundle): boolean {
  return bundle.draft === null && bundle.status === 'repo-check-needed';
}

/** 자동 선택 때문에 멈췄을 수 있는 묶음인지 본다. 초안이 없고 생성 중이거나, 선택 실행이 실패해 실패가 된 묶음이다. */
function isLegacySelectionStalled(bundle: MentionBundle): boolean {
  if (bundle.draft !== null) return false;
  return bundle.status === 'generating' || (bundle.status === 'failed' && bundle.failure?.runKind === 'selection');
}

/**
 * 원문 영역에 보일 맥락을 감지·되돌리기 때 새로 조회하는 묶음인지 본다. 초안 없이 기다리는 저장소 확인 필요와 실패 묶음이다.
 * 생성 중 묶음은 초안 실행 직전에 조회하고, 준비됨 묶음의 맥락은 초안을 만들 때 넘긴 비교 기준이라 덮지 않는다.
 */
function showsContextWithoutDraft(bundle: MentionBundle): boolean {
  return bundle.draft === null && (bundle.status === 'repo-check-needed' || bundle.status === 'failed');
}

/**
 * 멘션을 넣은 묶음에 자리를 조회한 결과를 반영한다. 게시물 제목·주소와 내 답을 바꾸고 "이미 답함"을 다시 판정한다.
 * 기존 묶음에 합친 멘션 가운데 묶음에 남은 것이 있으면 그 송신자를 받는 사람에 다시 더하고, 묶음 상태에 따라 처리한다.
 * - 생성 중: 처음부터 다시 만드는 초안에 들어가므로 "새 멘션"으로 세지 않는다.
 * - 준비됨(초안·요구·지시를 손대지 않음): 합치고 자동으로 다시 만든다(다시 만들기). 저장소가 정해지지 않은 초안은 합치고 "새 멘션"만 센다.
 * - 실패: 합치고 자동으로 다시 시도한다. 재생성 중에 실패했으면 같은 재생성 입력으로 다시 만든다.
 * - 그 밖(손댄 준비됨, 저장소 확인 필요): 합치기만 하고 "새 멘션"을 센다.
 * - 게시 중(게시를 누를 때의 확인이 끝나기 전): 게시를 멈추고 준비됨 규칙으로 합친다.
 * 모든 멘션이 빠지면 이미 답함으로 옮긴다.
 */
function applyDetection(
  bundle: UnsavedBundle,
  added: ReadonlySet<string>,
  lookup: PlaceLookup | undefined,
  now: number,
  postedRanges: PostedAnswerRanges,
  mapped: boolean,
): UnsavedBundle {
  /** 반영한 묶음. */
  let next: UnsavedBundle = { ...bundle };
  if (lookup?.post) {
    next.postTitle = lookup.post.title || next.postTitle;
    next.connectUrl = lookup.post.connectUrl ?? next.connectUrl;
  }
  // 내 답을 조회하지 못했으면 이미 아는 답으로 판정한다. 모르는 답 때문에 멘션을 건너뛰지 않는다.
  if (lookup?.myAnswers) next.answers = mergeAnswers(next.answers, lookup.myAnswers);
  next.mentions = judgeAnswered(next.mentions, next.answers, postedRanges);

  /** 이번에 넣은 멘션 가운데 묶음에 남은 것. 담당 업무 묶음에 합친 본문 멘션은 이미 답할 대상인 본문이라 새 요청으로 세지 않는다. */
  const addedActive = next.assignment ? [] : next.mentions.filter((mention) => !mention.answered && added.has(mentionLocationKey(mention)));
  // 뺄 때는 이 새 요청이 없었으므로, 새 멘션의 송신자는 전에 받는 사람에서 뺐더라도 다시 더한다.
  next.removedRecipients = next.removedRecipients.filter((id) => !addedActive.some((mention) => isSameFlowUser(mention.senderId, id)));
  if (bundle.id !== null && addedActive.length > 0) next = { ...next, ...mergedNewMentions(next, addedActive.length, mapped) };
  if (!next.assignment && activeMentions(next).length === 0) {
    next.status = 'already-answered';
    next.processedAt = now;
  }
  return next;
}

/** 변화 감시가 묶음 자리를 다시 조회해 본 것. */
type WatchObservation =
  /**
   * 맥락과 묶음 자리의 내 답을 조회했다. 이 PC가 게시한 글도 들어 있고, 판정할 때 그 글이 답한 범위로만 센다.
   * `goneMentions`는 사라진 멘션의 위치(`mentionLocationKey`)다.
   */
  | { kind: 'found'; context: BundleContext; myAnswers: MyAnswer[]; goneMentions: ReadonlySet<string>; assigned: boolean | null }
  /** 게시물이나 머리 댓글이 지워졌거나 볼 수 없어, 묶음의 멘션이 모두 사라졌다. */
  | { kind: 'gone' };

/**
 * 묶음 자리를 다시 조회한 결과를 반영할 관찰로 바꾼다. 게시물이 지워졌거나(`404`) 볼 수 없거나(`403`) 머리 댓글이 지워졌으면 멘션이 모두 사라진 것이다.
 * 네트워크 오류, `5xx`, `429`, `401`처럼 사라졌는지 알 수 없는 실패면 `null`.
 */
function observationOf(result: BundleContextResult): WatchObservation | null {
  if (result.ok) {
    return {
      kind: 'found',
      context: result.context,
      myAnswers: result.myAnswers,
      goneMentions: new Set(result.goneMentions.map(mentionLocationKey)),
      assigned: result.assigned,
    };
  }
  return isSourceGone(result.failure) ? { kind: 'gone' } : null;
}

/**
 * 준비된 뒤의 변화 감시가 본 것을 묶음에 반영한다.
 * - 새로 찾은 내 답으로 "이미 답함"을 다시 판정한다(감지 때와 같은 규칙).
 * - 사라진 멘션은 묶음에서 뺀다. 되돌릴 때 사라진 것으로 기록한 멘션은 다시 빼지 않는다.
 * - 남아 있던 멘션이 모두 빠지면 처리됨으로 옮기고 초안은 편집본까지 그대로 둔다. 하나라도 내 답으로 빠졌으면 "이미 답함", 아니면 "원문 사라짐"이다.
 * - 초안이 있으면 조회한 맥락을 비교 기준과 견줄 감시 내용으로 둔다.
 * - 담당 업무면 같은 조회의 담당 여부를 배정 자료에 반영한다. 담당 해제로 막혀도 초안이 있으면 상태와 편집본을 그대로 두고 게시만 막는다.
 *   초안이 없는 묶음(실패, 저장소 확인 필요)은 처리됨의 "담당 해제"로 옮긴다.
 */
function applyWatch(bundle: MentionBundle, observed: WatchObservation, now: number, postedRanges: PostedAnswerRanges): MentionBundle {
  /** 새로 찾은 내 답을 더한 기록. 수동 요청 묶음은 만들기 전에 쓴 답을 판정에서 뺀다. */
  const answers = observed.kind === 'found' ? mergeAnswers(bundle.answers, observed.myAnswers, bundle.manual ? bundle.createdAt : null) : bundle.answers;
  /** 다시 판정한 멘션. */
  const mentions = judgeAnswered(bundle.mentions, answers, postedRanges).map((mention) => ({
    ...mention,
    gone: !mention.goneExcluded && (observed.kind === 'gone' || observed.goneMentions.has(mentionLocationKey(mention))),
  }));
  /** 담당 여부를 반영한 배정 자료. 게시물이 사라졌으면 담당 여부를 알 수 없다. */
  const assignment = withAssigneeCheck(bundle.assignment, observed.kind === 'found' ? observed.assigned : null, now);
  /** 반영한 묶음. */
  let next: MentionBundle = { ...bundle, ...(assignment ? { assignment } : {}), answers, mentions };
  // 초안이 없는 묶음은 비교 기준이 없으므로 이미 답함과 원문 사라짐만 판정하고 조회한 내용은 두지 않는다.
  if (observed.kind === 'found' && bundle.draft) next = { ...next, watchedContext: markContextMentions(observed.context, next) };

  /** 감시하기 전에 묶음에 남아 있던 멘션의 위치. */
  const wasActive = new Set(activeMentions(bundle).map(mentionLocationKey));
  if (!next.assignment && wasActive.size > 0 && activeMentions(next).length === 0) {
    /** 이번에 내 답으로 빠진 멘션이 있는지 여부. */
    const answered = mentions.some((mention) => mention.answered && wasActive.has(mentionLocationKey(mention)));
    next = { ...next, status: answered ? 'already-answered' : 'source-gone', processedAt: now };
  }
  if (!next.draft && !isProcessed(next.status) && isUnassignedBlocked(next)) next = { ...next, status: 'unassigned', processedAt: now };
  return next;
}

/** 두 묶음이 감시 내용을 조회한 시각 말고는 같은지 본다. 변화 감시가 바뀐 것 없이 매번 저장하고 알리지 않게 한다. */
function sameIgnoringFetchTime(a: MentionBundle, b: MentionBundle): boolean {
  /** 조회 시각을 지운 묶음의 JSON. */
  const comparable = (bundle: MentionBundle) => JSON.stringify({ ...bundle, watchedContext: bundle.watchedContext && { ...bundle.watchedContext, fetchedAt: 0 } });
  return comparable(a) === comparable(b);
}

/**
 * 기존 묶음에 묶음에 남는 새 멘션 `count`건을 합칠 때 상태에 따라 바꿀 것. 생성 중 묶음은 대기열이 처음부터 다시 만들므로 바꾸지 않는다.
 * 손대지 않은 준비됨은 다시 만들기로, 실패는 다시 시도로 생성 중에 올리고, 그 밖에는 "새 멘션"만 센다.
 * 게시를 누를 때의 확인이 끝나기 전의 게시 중 묶음은 게시를 멈추고 준비됨으로 보아 합친다.
 */
function mergedNewMentions(bundle: UnsavedBundle, count: number, mapped: boolean): Partial<MentionBundle> {
  switch (bundle.status) {
    case 'generating':
      return {};
    case 'posting':
      // 게시를 누를 때의 확인이 끝나기 전에 온 멘션이다. 게시를 멈추고 준비됨 규칙으로 합친다.
      return { status: 'ready', ...mergedNewMentions({ ...bundle, status: 'ready' }, count, mapped) };
    case 'ready':
      // 저장소가 정해지지 않은 초안은 다시 만들 저장소가 없어 저절로 다시 만들지 않는다.
      if (bundle.draft && !isDraftTouched(bundle) && !isRepoUndetermined(bundle, mapped)) return regenerationOf(bundle, 'again');
      break;
    case 'failed':
      return retried;
    default:
      break;
  }
  return { newMentionCount: bundle.newMentionCount + count };
}

/** 새로 조회한 내 답으로 기록을 바꾼다. 되돌릴 때 빼기로 기록한 답은 그대로 남기고, Flow에서 지워진 답은 뺀다. */
function mergeAnswers(recorded: readonly RecordedAnswer[], fetched: readonly MyAnswer[], manualCreatedAt: number | null = null): RecordedAnswer[] {
  /** 빼기로 기록한 답. */
  const excluded = recorded.filter((answer) => answer.excluded);
  /** 빼기로 기록한 답의 ID. */
  const excludedIds = new Set(excluded.map((answer) => answer.answerId));
  return [
    ...excluded,
    ...fetched.filter((answer) => !excludedIds.has(answer.answerId)).map((answer) => ({ ...answer, excluded: isBeforeManualCreation(answer, manualCreatedAt) })),
  ];
}

/**
 * 수동 요청 묶음을 만들기 전에 쓴 답인지 본다. 초안 실행 전에 변화 감시가 먼저 돌아도, 사용자가 알고 고른 옛 답으로 "이미 답함"이 되지 않게 한다.
 * 시각을 읽을 수 없으면 만들기 전의 답으로 보아 묶음을 지키는 쪽으로 판정한다. `manualCreatedAt`이 `null`이면 일반 묶음이라 빼지 않는다.
 */
function isBeforeManualCreation(answer: MyAnswer, manualCreatedAt: number | null): boolean {
  if (manualCreatedAt === null) return false;
  /** 답을 쓴 시각. */
  const at = flowTimeToEpochMs(answer.registeredDateTime);
  return at === null || at <= manualCreatedAt;
}

/** 같은 멘션 위치를 한 번씩만 남긴다. 처음 나온 순서다. */
function uniqueLocations(locations: readonly MentionLocation[]): MentionLocation[] {
  /** 이미 넣은 위치. */
  const seen = new Set<string>();
  return locations.filter((location) => {
    /** 멘션 위치. */
    const key = mentionLocationKey(location);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 사라진 멘션을 사라짐 판정에서 빼기로 기록한다. 기록한 멘션은 다시 묶음에 든다. */
function excludeGone(mention: BundledMention): BundledMention {
  return mention.gone ? { ...mention, gone: false, goneExcluded: true } : mention;
}

/** 기록한 답과 지금 Flow에 있는 답을 모두 빼기로 기록한다. */
function excludeAnswers(recorded: readonly RecordedAnswer[], current: readonly MyAnswer[]): RecordedAnswer[] {
  /** 이미 기록한 답의 ID. */
  const recordedIds = new Set(recorded.map((answer) => answer.answerId));
  return [
    ...recorded.map((answer) => ({ ...answer, excluded: true })),
    ...current.filter((answer) => !recordedIds.has(answer.answerId)).map((answer) => ({ ...answer, excluded: true })),
  ];
}

/** 묶음에서 답할 멘션(가장 최근 멘션)의 송신자 이름. 모르면 빈 문자열. */
function latestSenderName(bundle: MentionBundle): string {
  return activeMentions(bundle).at(-1)?.senderName ?? '';
}

/**
 * 프로젝트가 저장소 대기가 될 때의 OS 알림. 프로젝트 이름만 넣고 송신자와 글 본문은 넣지 않는다. 누르면 `first`를 연다.
 * 문구는 멘션 묶음과 담당 업무 초안에 같다.
 */
function repoWaitNotification(first: MentionBundle, projectTitle: string | null): AppNotification {
  /** 본문에 쓸 프로젝트 이름. */
  const project = projectTitle || '이 프로젝트';
  /** 알림이 가리키는 첫 건. */
  const target = { kind: 'draft', id: first.id } as const;
  if (first.repoCheck?.kind === 'missing-folders') {
    return {
      title: '저장소 확인 필요',
      body: `${project}에 연결한 저장소 폴더를 찾을 수 없습니다. 폴더가 돌아오거나 매핑을 고치면 이어 갑니다.`,
      target,
    };
  }
  return { title: '저장소 매핑 필요', body: `${project}에 연결한 저장소가 없습니다. 매핑하면 기다리는 초안을 만듭니다.`, target };
}

/** 초안이 준비된 묶음의 OS 알림. 송신자 이름만 넣고 Flow 글 본문과 초안은 넣지 않는다. 누르면 그 묶음을 연다. */
function draftReadyNotification(bundle: MentionBundle): AppNotification {
  /** 답할 멘션의 송신자 이름. */
  const sender = latestSenderName(bundle);
  return {
    title: '초안 준비됨',
    body: bundle.assignment ? '담당 업무 초안이 준비됐습니다.' : sender ? `${sender}님 멘션에 답할 초안이 준비됐습니다.` : '나를 지목한 멘션에 답할 초안이 준비됐습니다.',
    target: { kind: 'draft', id: bundle.id },
  };
}
