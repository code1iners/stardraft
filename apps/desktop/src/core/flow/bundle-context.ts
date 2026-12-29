import { activeMentions, type MentionBundle } from '../bundles/mention-bundle';
import { mentionLocationOf, type MentionLocation } from '../detection/mention';
import type { FlowApi, FlowApiFailure, FlowApiResult, FlowComment, FlowImage, FlowPost, FlowRemarkAuthorship, FlowReply } from '../ports/flow-api';
import { compareAlarmIds } from './alarm-id';
import { readableFlowTime } from './flow-time';
import { myAnswersAmong, type MyAnswer } from './mention-judgement';
import { taskAnswers, taskRemarks } from './task-remarks';
import { hasMentionMarkupFor, namedMentionText, postBodyMentions } from './mention-markup';
import { isPostBody, mentionPlaceOf } from './mention-place';
import { walkPages } from './pages';
import { isSameFlowUser } from './user-id';

/** 맥락 문서의 길이 상한(글자 수). 넘치면 정한 순서대로 빼고, 절대 빼지 않는 것만으로 넘치면 그대로 둔다. */
export const CONTEXT_CHAR_LIMIT = 30_000;
/** 댓글 스레드 묶음에서 길이 상한을 넘을 때 게시물 본문을 남기는 길이(글자 수). */
const TRUNCATED_BODY_CHARS = 10_000;
/** 맥락에 담는 다른 댓글 수. 시스템 댓글은 세지 않는다. */
const OTHER_COMMENT_LIMIT = 20;
/** 다른 댓글마다 담는 대댓글 수. 댓글과 함께 받은 처음 10개다. */
const OTHER_REPLY_LIMIT = 10;

/**
 * 첨부가 붙은 글에 Flow가 붙이는 `systemCode`. 이미지(`S13`), 파일(`S14`), 둘 다(`S20`)다.
 * `S13`만 실제 응답에서 보았고 나머지는 Flow의 공개 클라이언트 코드에서 추정했으므로, 이 코드만으로 사람 글이라고 보지 않는다.
 */
const ATTACHMENT_CODES: ReadonlySet<string> = new Set(['S13', 'S14', 'S20']);

/** 맥락의 글 하나가 갖는 값. 게시물 본문, 댓글, 대댓글이 함께 갖는다. 쓴 사람의 사용자 ID는 받는 사람에만 쓰고 맥락 문서와 화면에는 넣지 않는다. */
export interface ContextWriting {
  /** 담당 업무 본문의 답변 대상 표시. 직접 멘션 표기와 구별한다. */
  assignment?: boolean;
  /** 쓴 사람의 사용자 ID(`registerId`). Flow가 주지 않았으면 빈 문자열이다. 받는 사람이 생기기 전에 저장한 맥락에는 이 값이 없다. */
  authorId?: string;
  /** 쓴 사람 이름. 비어 있을 수 있다. */
  authorName: string;
  /** 쓴 시각. Flow 형식(`yyyyMMddHHmmss`) 그대로다. 없으면 빈 문자열. */
  registeredDateTime: string;
  /** 글. 멘션 표기가 그대로 들어 있다. 에이전트에게 넘길 때 이름 표기로 바꾼다. */
  contents: string;
  /** 첨부 파일 이름. 댓글과 대댓글은 이미지인 첨부의 이름도 들고, 게시물 본문의 이미지는 들지 않는다. */
  attachments: string[];
  /** 글에 붙은 이미지. 없으면 이 값이 없다. 맥락 문서와 화면에는 넣지 않고, 이것만 달라진 글은 수정된 글이 아니다. */
  images?: FlowImage[];
  /** 묶음의 멘션인지 여부. 게시물 본문은 본문 묶음이면 참이다. */
  mention: boolean;
}

/** 맥락의 게시물. 본문은 TEXT 컴포넌트의 글을 줄바꿈으로 이은 것이다. */
export interface ContextPost extends ContextWriting {
  /** 게시물 제목. 비어 있을 수 있다. */
  title: string;
}

/** 맥락의 댓글이나 대댓글 하나. 시스템 댓글은 맥락에 넣지 않는다. */
export interface ContextRemark extends ContextWriting {
  /** 댓글이면 `commentId`, 대댓글이면 `replyId`. */
  id: string;
}

/** 맥락의 댓글 하나와 그 대댓글. */
export interface ContextComment extends ContextRemark {
  /** 대댓글. 오래된 것부터다. 대상 댓글 스레드면 전부, 다른 댓글이면 처음 10개 가운데 시스템 댓글을 뺀 것이다. */
  replies: ContextRemark[];
}

/**
 * 멘션 묶음의 맥락. 초안을 만들 때마다 Flow에서 새로 조회하고, 조회한 내용을 묶음에 비교 기준으로 저장한다.
 * 게시물 제목과 본문, 대상 댓글 스레드 전부, 다른 댓글 최근 20개(댓글마다 대댓글 처음 10개)로 이뤄진다.
 */
export interface BundleContext {
  /** 조회한 시각(Unix epoch 밀리초). */
  fetchedAt: number;
  /** 게시물 제목과 본문. */
  post: ContextPost;
  /** 대상 댓글 스레드. 머리 댓글부터 대댓글까지 전부다. 본문 묶음이면 `null`. */
  targetThread: ContextComment | null;
  /** 대상 댓글 스레드가 아닌 댓글 가운데 최근 20개. 오래된 것부터다. 본문 묶음이면 본문 아래의 댓글이 모두 여기에 든다. */
  otherComments: ContextComment[];
  /** 첨부가 붙은 댓글을 거르지 않고 모았다는 표시. 첨부가 붙은 댓글을 시스템 댓글로 보고 빼던 때 저장한 맥락에는 없다. */
  includesAttachmentRemarks?: true;
  /** 글의 이미지를 함께 담았다는 표시. 이미지 정보를 저장하기 전의 맥락에는 없어, 이미지가 있었는지 알 수 없다. */
  includesImages?: true;
}

/** 맥락을 모으지 못한 이유. Flow API 실패이거나, 대상 댓글 스레드의 머리 댓글이 목록에 없다. */
export type BundleContextFailure =
  | FlowApiFailure
  | { kind: 'thread-gone' }
  /** 담당 업무의 댓글을 쪽 수 상한까지 받아도 끝나지 않았다. 내 답이 없다고 단정하지 않는다. */
  | { kind: 'remarks-incomplete' };

/**
 * 맥락을 모으지 못한 이유가 원문이 사라진 것인지 본다. 글이 지워졌거나(`404`), 볼 권한이 없거나(`403`),
 * 머리 댓글이 지워졌으면(목록에 없음, 대댓글 목록의 `412` `NOT_EXISTS_ERROR`) 참이다.
 */
export function isSourceGone(failure: BundleContextFailure): boolean {
  return failure.kind === 'thread-gone' || (failure.kind === 'http' && (failure.status === 403 || failure.status === 404 || failure.status === 412));
}

/**
 * 멘션이 일어난 글을 맥락에서 찾는다. 본문 멘션이면 게시물, 댓글 멘션이면 대상 댓글 스레드의 머리 댓글, 대댓글 멘션이면 그 대댓글이다.
 * 맥락에 없으면(지워진 대댓글 등) `null`.
 */
export function mentionWritingOf(context: BundleContext, mention: MentionLocation): ContextWriting | null {
  switch (mentionPlaceOf(mention)) {
    case 'post':
      return context.post;
    case 'comment':
      return context.targetThread?.id === mention.remarkId ? context.targetThread : null;
    case 'reply':
      return context.targetThread?.replies.find((reply) => reply.id === mention.replyId) ?? null;
    case null:
      return null;
  }
}

/**
 * 맥락을 모은 결과. 같은 조회에서 찾은 묶음 자리의 내 답도 함께 돌려준다. 초안을 만들기 직전과 준비된 뒤의 "이미 답함" 판정에 쓴다.
 * 내 답은 본문 묶음이면 게시물에 쓴 내 댓글, 댓글 스레드 묶음이면 그 스레드의 내 대댓글이다. 시스템 댓글은 들지 않는다.
 * `goneMentions`는 묶음의 멘션 가운데 지금 Flow에서 사라진 것(글이 지워짐, 수정되어 나를 지목하지 않음)이다. 준비된 뒤의 변화 감시가 쓴다.
 * `assigned`는 담당 업무 묶음의 지금 내 담당 여부다. 업무가 없거나 담당자를 읽을 수 없으면 해제로 단정하지 않고 `null`이다.
 * `myMentions`는 묶음 자리에서 지금 나를 지목한 글의 멘션 위치다. 아직 알림이 오지 않은 글도 든다. 본문 묶음이면 게시물 본문,
 * 댓글 스레드 묶음이면 머리 댓글과 대댓글이다. 게시를 누를 때의 확인이 이 PC가 게시할 글이 답한 범위로 쓴다.
 */
export type BundleContextResult =
  | {
      ok: true;
      context: BundleContext;
      myAnswers: MyAnswer[];
      goneMentions: MentionLocation[];
      myMentions: MentionLocation[];
      /** 담당 업무 묶음이면 같은 조회에서 확인한 지금 내 담당 여부. 담당 업무가 아니거나 업무·담당자를 읽을 수 없으면 `null`이다. */
      assigned: boolean | null;
    }
  | { ok: false; failure: BundleContextFailure };

/** 맥락을 모을 묶음. 자리와 멘션만 본다. */
export type ContextTarget = Pick<MentionBundle, 'postId' | 'remarkId' | 'mentions' | 'assignment'>;

/**
 * 묶음의 맥락을 Flow에서 새로 조회해 모은다. 게시물, 댓글 전부, 대상 댓글 스레드의 대댓글 전부를 받는다.
 * 시스템 댓글은 맥락에 넣지 않고 다른 댓글 20개를 셀 때도 세지 않는다. 첨부가 붙은 댓글은 `systemCode`가 있어도 사람 글이라 넣는다.
 * 대상 댓글 스레드는 댓글과 함께 받은 처음 10개 뒤에 대댓글이 더 있으면 대댓글 목록 API로 끝까지 넘긴다.
 * `myIds`(내 사용자 ID들)로 같은 조회에서 묶음 자리의 내 답도 찾는다.
 */
export async function collectBundleContext(api: FlowApi, bundle: ContextTarget, now: number, myIds: readonly string[]): Promise<BundleContextResult> {
  /** 본문 묶음인지 여부. */
  const postBody = isPostBody(bundle);

  /** 게시물. */
  const post = await api.getPost(bundle.postId);
  if (!post.ok) return post;

  /** 게시물의 댓글 전부. 시스템 댓글을 거르기 전이다. 링크가 가리킨 머리 댓글을 찾는 데 쓴다. */
  const allComments: FlowComment[] = [];
  /** 게시물의 댓글 전부. 시스템 댓글은 뺐다. */
  const comments: FlowComment[] = [];
  /** 댓글을 넘긴 결과. */
  const walk = await walkPages(
    (cursor) => api.listComments(bundle.postId, cursor),
    (page) => {
      allComments.push(...page.comments);
      comments.push(...page.comments.filter(isHumanRemark));
      return true;
    },
  );
  if (!walk.ok) return walk;
  comments.sort(compareRemarks((comment) => comment.commentId));

  /** 대상 댓글 스레드. */
  let targetThread: ContextComment | null = null;
  /** 묶음 자리의 내 답. 본문 묶음이면 게시물에 쓴 내 댓글이고, 담당 업무면 모든 스레드의 내 대댓글도 든다. */
  let myAnswers = myAnswersAmong(comments, myIds);
  if (bundle.assignment) {
    // 시스템 기록 스레드의 답글도 들도록 댓글을 걸러내기 전의 전체 기록으로 다시 본다.
    /** 업무의 댓글·대댓글 전부. */
    const remarks = await taskRemarks(api, bundle.postId);
    if (!remarks.ok) return remarks;
    if (!remarks.value.complete) return { ok: false, failure: { kind: 'remarks-incomplete' } };
    myAnswers = taskAnswers(remarks.value, myIds);
  }
  /** 멘션이 일어난 글이 지금도 나를 지목하는지 보는 함수. 본문 묶음이면 게시물 본문이다. */
  let stillMentions = (mention: MentionLocation): boolean =>
    mentionPlaceOf(mention) === 'post' && myIds.some((id) => postBodyMentions(post.value.textComponents, id));
  /** 묶음 자리에서 지금 나를 지목한 글의 멘션 위치. 본문 묶음이면 게시물 본문이다. */
  let myMentions: MentionLocation[] = [{ postId: bundle.postId, remarkId: '-1', replyId: '-1' }].filter((location) => postBody && stillMentions(location));
  if (!postBody) {
    /**
     * 대상 댓글 스레드의 머리 댓글. 멘션이 일어난 자리라 `systemCode`가 무엇이든 사람 글로 보고, 거르기 전 전체 목록에서 찾는다.
     * 그래서 여기서 못 찾았다면 Flow 목록에 정말 없는 것이다.
     */
    const head = allComments.find((comment) => comment.commentId === bundle.remarkId);
    if (!head) return { ok: false, failure: { kind: 'thread-gone' } };
    /** 머리 댓글의 대댓글 전부. */
    const replies = head.replyHasNext ? await allReplies(api, bundle.postId, head.commentId) : { ok: true as const, value: head.replies };
    if (!replies.ok) return replies;
    /** 묶음의 멘션이 일어난 대댓글 ID. */
    const mentionedReplyIds = new Set(bundle.mentions.filter((mention) => mentionPlaceOf(mention) === 'reply').map((mention) => mention.replyId));
    /**
     * 사람이 쓴 대댓글. 오래된 것부터다. 머리 댓글처럼 멘션이 일어난 대댓글은 `systemCode`가 무엇이든 사람 글로 둔다.
     */
    const humanReplies = replies.value
      .filter((reply) => isHumanRemark(reply) || mentionedReplyIds.has(reply.replyId))
      .sort(compareRemarks((reply) => reply.replyId));
    targetThread = { ...remarkOf(head.commentId, head), replies: humanReplies.map((reply) => remarkOf(reply.replyId, reply)) };
    myAnswers = myAnswersAmong(humanReplies, myIds);
    stillMentions = (mention) => {
      switch (mentionPlaceOf(mention)) {
        case 'comment':
          return mention.remarkId === head.commentId && mentionsAnyOf(head.contents, myIds);
        case 'reply': {
          /** 멘션이 일어난 대댓글. 지워졌으면 없다. */
          const reply = humanReplies.find((item) => item.replyId === mention.replyId);
          return reply !== undefined && mentionsAnyOf(reply.contents, myIds);
        }
        default:
          return false;
      }
    };
    myMentions = [
      ...(mentionsAnyOf(head.contents, myIds) ? [{ postId: bundle.postId, remarkId: head.commentId, replyId: '-1' }] : []),
      ...humanReplies
        .filter((reply) => mentionsAnyOf(reply.contents, myIds))
        .map((reply) => ({ postId: bundle.postId, remarkId: head.commentId, replyId: reply.replyId })),
    ];
  }

  /** 멘션 표시를 하기 전의 맥락. */
  const context: BundleContext = {
    fetchedAt: now,
    post: contextPostOf(post.value),
    targetThread,
    otherComments: comments
      .filter((comment) => postBody || comment.commentId !== bundle.remarkId)
      .slice(-OTHER_COMMENT_LIMIT)
      .map((comment) => ({
        ...remarkOf(comment.commentId, comment),
        replies: comment.replies
          .slice(0, OTHER_REPLY_LIMIT)
          .filter(isHumanRemark)
          .map((reply) => remarkOf(reply.replyId, reply)),
      })),
    includesAttachmentRemarks: true,
    includesImages: true,
  };
  return {
    ok: true,
    context: markContextMentions(context, bundle),
    myAnswers,
    goneMentions: bundle.mentions.filter((mention) => !stillMentions(mention)).map(mentionLocationOf),
    myMentions,
    assigned: bundle.assignment ? isAssignedTo(post.value, bundle.assignment.taskId, myIds) : null,
  };
}

/** 게시물의 그 업무에 내가 지금 담당자로 있는지 본다. 업무가 없거나 담당자 목록이 누락됐으면 알 수 없어 `null`이다. 빈 목록은 해제로 본다. */
function isAssignedTo(post: FlowPost, taskId: string, myIds: readonly string[]): boolean | null {
  /** 묶음의 업무. 업무 ID로 찾고 게시물 ID와 같다고 보지 않는다. */
  const task = post.tasks?.find((item) => item.taskId === taskId);
  if (!task || task.workerIds === null) return null;
  return task.workerIds.some((id) => myIds.some((myId) => isSameFlowUser(id, myId)));
}

/** 댓글이나 대댓글에 사용자 ID들 가운데 하나를 가리키는 멘션 표기가 있는지 본다. */
function mentionsAnyOf(contents: string, userIds: readonly string[]): boolean {
  return userIds.some((id) => hasMentionMarkupFor(contents, id));
}

/** 조회한 게시물의 제목과 본문. 멘션 표시는 `markContextMentions`가 한다. */
export function contextPostOf(post: FlowPost): ContextPost {
  return {
    title: post.title,
    authorId: post.registerId,
    authorName: post.registerName,
    registeredDateTime: post.registeredDateTime,
    contents: post.textComponents.map(({ contents }) => contents).join('\n'),
    attachments: [...post.attachments],
    ...imagesOf(post),
    mention: false,
  };
}

/**
 * 맥락의 글마다 묶음에 남은 멘션인지 다시 표시한 사본. 본문 묶음이면 게시물 본문, 댓글 스레드 묶음이면 대상 댓글 스레드의 멘션 글이다.
 * 초안을 만들기 직전에 "이미 답함"으로 빠진 멘션은 표시하지 않으려고 판정 뒤에 다시 부른다. 다른 댓글은 멘션이 아니다.
 */
export function markContextMentions(context: BundleContext, bundle: ContextTarget): BundleContext {
  /** 묶음에 남은 멘션. */
  const active = activeMentions(bundle);
  /** 묶음의 대댓글 멘션 ID. */
  const mentionedReplies = new Set(active.filter((mention) => mentionPlaceOf(mention) === 'reply').map((mention) => mention.replyId));
  /** 대상 댓글 스레드. */
  const thread = context.targetThread;
  return {
    ...context,
    post: { ...context.post, mention: isPostBody(bundle), ...(bundle.assignment ? { assignment: true } : {}) },
    targetThread: thread && {
      ...thread,
      mention: active.some((mention) => mentionPlaceOf(mention) === 'comment'),
      replies: thread.replies.map((reply) => ({ ...reply, mention: mentionedReplies.has(reply.id) })),
    },
  };
}

/** 대댓글 목록 API로 댓글 하나의 대댓글을 처음부터 끝까지 받는다. */
async function allReplies(api: FlowApi, postId: string, commentId: string): Promise<FlowApiResult<FlowReply[]>> {
  /** 받은 대댓글. */
  const replies: FlowReply[] = [];
  /** 쪽을 넘긴 결과. */
  const walk = await walkPages(
    (cursor) => api.listReplies(postId, commentId, cursor),
    (page) => {
      replies.push(...page.replies);
      return true;
    },
  );
  return walk.ok ? { ok: true, value: replies } : walk;
}

/**
 * 사람이 쓴 글인지 본다. 시스템 댓글(제목 변경, 업무 상태 변경 등)은 행동한 사람 명의로 와서 사람의 글과 섞이므로 뺀다.
 * 첨부 코드가 붙은 글은 첨부가 실제로 있을 때만 사람 글로 본다. "이미 답함" 판정(`myAnswersAmong`)은 이 규칙을 쓰지 않는다.
 */
function isHumanRemark(remark: FlowComment | FlowReply): boolean {
  return remark.systemCode === '' || (ATTACHMENT_CODES.has(remark.systemCode) && remark.attachments.length > 0);
}

/** 댓글이나 대댓글을 맥락의 글로 바꾼다. 멘션 표시는 `markContextMentions`가 한다. */
function remarkOf(id: string, remark: FlowRemarkAuthorship & { contents: string; attachments: string[]; images?: FlowImage[] }): ContextRemark {
  return {
    id,
    authorId: remark.registerId,
    authorName: remark.registerName,
    registeredDateTime: remark.registeredDateTime,
    contents: remark.contents,
    attachments: [...remark.attachments],
    ...imagesOf(remark),
    mention: false,
  };
}

/** 맥락의 글에 둘 이미지. 이미지가 있을 때만 `images`를 둔다. */
function imagesOf({ images }: { images?: FlowImage[] }): { images?: FlowImage[] } {
  return images ? { images: images.map((image) => ({ ...image })) } : {};
}

/** 글을 쓴 시각, 같으면 ID 크기로 비교하는 함수. 시각이 없는 글은 ID로만 비교한다. 맥락의 댓글과 대댓글이 이 순서다. */
export function compareRemarks<T extends Pick<FlowRemarkAuthorship, 'registeredDateTime'>>(idOf: (remark: T) => string): (a: T, b: T) => number {
  return (a, b) => {
    if (a.registeredDateTime && b.registeredDateTime && a.registeredDateTime !== b.registeredDateTime) {
      return a.registeredDateTime < b.registeredDateTime ? -1 : 1;
    }
    return compareAlarmIds(idOf(a), idOf(b));
  };
}

/** 맥락 문서에서 길이 상한 때문에 뺀 것. */
export interface ContextOmissions {
  /** 뺀 다른 댓글의 대댓글 수. 그 댓글까지 뺐어도 센다. */
  otherReplies: number;
  /** 뺀 다른 댓글 수. */
  otherComments: number;
  /** 댓글 스레드 묶음에서 게시물 본문을 앞 10,000자만 남기고 잘랐는지 여부. */
  postBodyTruncated: boolean;
  /** 뺀 대상 댓글 스레드의 대댓글 수. 멘션이 아닌 대댓글만 뺀다. */
  threadReplies: number;
}

/** 에이전트에게 넘길 맥락 문서. */
export interface ContextDocument {
  /** 문서. 멘션 표기는 이름 표기(`@이름`)이고 Flow 사용자 ID가 없다. */
  text: string;
  /** 길이 상한 때문에 뺀 것. */
  omissions: ContextOmissions;
}

/** 뺀 항목 수. 실행 기록에 남긴다. 본문을 자른 것은 한 항목으로 센다. */
export function omittedItemCount(omissions: ContextOmissions): number {
  return omissions.otherReplies + omissions.otherComments + omissions.threadReplies + (omissions.postBodyTruncated ? 1 : 0);
}

/** 길이 상한에 맞춰 남긴 맥락. 맥락 문서와 내보낸 작업 지시서가 같은 범위를 싣도록 함께 쓴다. */
export interface FittedContext {
  /** 게시물. 문서에 실을 본문은 `postBody`다. */
  post: ContextPost;
  /** 문서에 실을 게시물 본문. 멘션 표기를 이름으로 바꿨고, 잘랐으면 앞 10,000자다. */
  postBody: string;
  /** 게시물 본문의 뒷부분을 잘랐는지 여부. */
  postBodyTruncated: boolean;
  /** 대상 댓글 스레드. 본문 묶음이면 `null`. */
  targetThread: FittedComment | null;
  /** 앞에서부터(오래된 것부터) 뺀 다른 댓글 수. */
  omittedOtherComments: number;
  /** 남긴 다른 댓글. 오래된 것부터다. */
  otherComments: FittedComment[];
}

/** 남긴 댓글 하나와 그 대댓글. */
export interface FittedComment {
  /** 댓글. */
  comment: ContextRemark;
  /** 대댓글 자리. 이어서 뺀 대댓글은 그 자리에 뺀 수 하나로 남는다. */
  replies: FittedReply[];
}

/** 대댓글 자리 하나. */
export type FittedReply =
  | {
      /** 남긴 대댓글. */
      kind: 'reply';
      /** 대댓글. */
      reply: ContextRemark;
    }
  | {
      /** 이어서 뺀 대댓글. */
      kind: 'omitted';
      /** 뺀 대댓글 수. */
      count: number;
    };

/** 길이 상한 때문에 뺀 자리에 넣는 표시. */
export const OMISSION_TEXT = {
  /** 게시물 본문의 뒷부분. */
  postBody: '[본문 뒷부분 생략]',
  /** 다른 댓글. */
  otherComments: (count: number) => `[다른 댓글 ${count}개 생략]`,
  /** 대댓글. */
  replies: (count: number) => `[대댓글 ${count}개 생략]`,
} as const;

/**
 * 맥락을 에이전트에게 넘길 한 문서로 쓴다. 멘션 표기 `@[이름](ID)`는 `@이름`으로 바꾸고 첨부는 파일 이름만 쓴다.
 * 길이 상한을 넘으면 `fitContext`가 뺀 자리에 생략 표시를 넣는다.
 */
export function contextDocument(context: BundleContext): ContextDocument {
  /** 상한에 맞춰 남긴 맥락과 뺀 것. */
  const { fitted, omissions } = fitContext(context);
  return { text: writeDocument(fitted), omissions };
}

/**
 * 맥락을 맥락 문서의 길이 상한에 맞춘다.
 * 30,000자를 넘으면 다른 댓글의 대댓글(오래된 댓글부터) → 다른 댓글(오래된 것부터) → 게시물 본문(댓글 스레드 묶음에서만 앞 10,000자)
 * → 대상 댓글 스레드의 멘션이 아닌 대댓글(오래된 것부터) 순서로, 상한 안에 들어올 때까지 하나씩 뺀다.
 * 게시물 제목, 묶음의 멘션 전부(본문 묶음이면 본문 전체), 머리 댓글은 빼지 않는다. 그것만으로 넘치면 그대로 둔다.
 */
export function fitContext(context: BundleContext): { fitted: FittedContext; omissions: ContextOmissions } {
  /** 지금까지 뺀 것. 하나씩 늘려 가며 다시 쓴다. */
  const cut: Cut = { otherRepliesOf: new Set(), otherComments: 0, postBodyTruncated: false, threadReplies: new Set() };
  /** 지금 뺀 것으로 쓴 문서가 상한 안인지 본다. */
  const fits = () => charCount(writeDocument(applyCut(context, cut))) <= CONTEXT_CHAR_LIMIT;

  // 단계마다 하나씩 빼고 다시 재서, 꼭 필요한 만큼만 뺀다.
  /** 빼는 일을 차례로 늘어놓은 것. 하나를 한 뒤에 들어오면 멈춘다. */
  const steps: (() => void)[] = [
    ...context.otherComments.flatMap((comment, index) => (comment.replies.length > 0 ? [() => cut.otherRepliesOf.add(index)] : [])),
    ...context.otherComments.map((_, index) => () => {
      cut.otherComments = index + 1;
    }),
    ...(!context.post.mention && charCount(namedMentionText(context.post.contents)) > TRUNCATED_BODY_CHARS ? [() => (cut.postBodyTruncated = true)] : []),
    ...(context.targetThread?.replies ?? []).flatMap((reply, index) => (reply.mention ? [] : [() => cut.threadReplies.add(index)])),
  ];
  for (const step of steps) {
    if (fits()) break;
    step();
  }

  return {
    fitted: applyCut(context, cut),
    omissions: {
      otherReplies: [...cut.otherRepliesOf].reduce((sum, index) => sum + (context.otherComments[index]?.replies.length ?? 0), 0),
      otherComments: cut.otherComments,
      postBodyTruncated: cut.postBodyTruncated,
      threadReplies: cut.threadReplies.size,
    },
  };
}

/** 맥락에서 뺄 것. */
interface Cut {
  /** 대댓글을 뺀 다른 댓글의 위치. */
  otherRepliesOf: Set<number>;
  /** 앞에서부터(오래된 것부터) 뺀 다른 댓글 수. */
  otherComments: number;
  /** 게시물 본문을 잘랐는지 여부. */
  postBodyTruncated: boolean;
  /** 뺀 대상 댓글 스레드 대댓글의 위치. */
  threadReplies: Set<number>;
}

/** 맥락에서 `cut`을 뺀다. */
function applyCut({ post, targetThread, otherComments }: BundleContext, cut: Cut): FittedContext {
  // 표기를 바꾼 뒤에 자른다. 원문을 자르면 자른 자리에 걸린 표기가 바뀌지 않아 사용자 ID 일부가 남는다.
  /** 이름 표기로 바꾼 게시물 본문. */
  const named = namedMentionText(post.contents);
  return {
    post,
    postBody: cut.postBodyTruncated ? [...named].slice(0, TRUNCATED_BODY_CHARS).join('') : named,
    postBodyTruncated: cut.postBodyTruncated,
    targetThread: targetThread && fittedComment(targetThread, cut.threadReplies),
    omittedOtherComments: cut.otherComments,
    otherComments: otherComments.flatMap((comment, index) =>
      index < cut.otherComments ? [] : [fittedComment(comment, cut.otherRepliesOf.has(index) ? new Set(comment.replies.keys()) : new Set())],
    ),
  };
}

/** 댓글 하나에서 `dropped` 위치의 대댓글을 뺀다. 이어서 뺀 대댓글은 뺀 수 하나로 모은다. */
function fittedComment(comment: ContextComment, dropped: ReadonlySet<number>): FittedComment {
  /** 대댓글 자리. */
  const replies: FittedComment['replies'] = [];
  comment.replies.forEach((reply, index) => {
    if (!dropped.has(index)) {
      replies.push({ kind: 'reply', reply });
      return;
    }
    /** 바로 앞 자리. */
    const last = replies.at(-1);
    if (last?.kind === 'omitted') last.count += 1;
    else replies.push({ kind: 'omitted', count: 1 });
  });
  return { comment, replies };
}

/** 남긴 맥락으로 문서를 쓴다. */
function writeDocument({ post, postBody, postBodyTruncated, targetThread, omittedOtherComments, otherComments }: FittedContext): string {
  /** 문서의 줄. */
  const lines = ['# 게시물', `제목: ${post.title}`, `작성: ${byline(post)}`, ...attachmentLines(post.attachments, ''), '', ...postBody.split('\n')];
  if (postBodyTruncated) lines.push(OMISSION_TEXT.postBody);
  if (targetThread) lines.push('', '# 대상 댓글 스레드', ...commentLines(targetThread));
  if (omittedOtherComments > 0 || otherComments.length > 0) {
    lines.push('', '# 다른 댓글');
    if (omittedOtherComments > 0) lines.push(OMISSION_TEXT.otherComments(omittedOtherComments));
    for (const comment of otherComments) lines.push(...commentLines(comment));
  }
  return lines.join('\n');
}

/** 댓글 하나와 그 대댓글의 줄. 대댓글을 뺀 자리에는 생략 표시를 넣는다. */
function commentLines({ comment, replies }: FittedComment): string[] {
  return [
    ...remarkLines(comment, ''),
    ...replies.flatMap((item) => (item.kind === 'reply' ? remarkLines(item.reply, '  ') : [`  ${OMISSION_TEXT.replies(item.count)}`])),
  ];
}

/** 댓글이나 대댓글 하나의 줄. 머리 줄 아래에 글과 첨부를 두 칸 들여 쓴다. */
function remarkLines(remark: ContextRemark, indent: string): string[] {
  return [
    `${indent}- ${byline(remark)}`,
    ...namedMentionText(remark.contents)
      .split('\n')
      .map((line) => `${indent}  ${line}`),
    ...attachmentLines(remark.attachments, `${indent}  `),
  ];
}

/** 쓴 사람·시각 줄. 묶음의 멘션이면 "[멘션]"을 붙인다. */
export function byline({ authorName, registeredDateTime, mention, assignment }: ContextWriting): string {
  /** 읽을 수 있게 바꾼 시각. */
  const time = readableFlowTime(registeredDateTime);
  return `${authorName || '이름 없음'}${time ? ` · ${time}` : ''}${assignment ? ' [담당 업무]' : mention ? ' [멘션]' : ''}`;
}

/** 첨부 줄. 파일 이름만 쓴다. 첨부가 없으면 줄이 없다. */
export function attachmentLines(attachments: readonly string[], indent: string): string[] {
  return attachments.length > 0 ? [`${indent}첨부 있음(${attachments.join(', ')})`] : [];
}

/** 글자 수. 이모지처럼 두 단위로 된 글자도 한 글자로 센다. */
function charCount(text: string): number {
  return [...text].length;
}
