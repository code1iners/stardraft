import { describe, expect, it } from 'vitest';
import type { BundledMention, MentionBundle } from '../bundles/mention-bundle';
import { FAKE_ME, FakeFlowApi } from '../fakes/fake-flow-api';
import {
  CONTEXT_CHAR_LIMIT,
  collectBundleContext,
  contextDocument,
  omittedItemCount,
  type BundleContext,
  type ContextComment,
  type ContextRemark,
} from './bundle-context';

/** 지금 시각. 2026-10-20 09:00:00 한국 표준시. */
const NOW = Date.UTC(2026, 9, 20, 0, 0, 0);
/** 나(키 소유자)의 사용자 ID. */
const ME = FAKE_ME.userId;
/** 송신자. 실제 사람이 아니다. */
const SENDER = 'sender@example.test';
/** 멘션이 온 게시물. */
const POST_ID = '90000011';
/** 나를 지목한 표기. */
const MY_MARKUP = `@[테스트 사용자](${ME})`;

/** 묶음에 든 멘션. 기본은 08:50에 온 본문 멘션이다. */
function mention(overrides: Partial<BundledMention> = {}): BundledMention {
  return {
    postId: POST_ID,
    remarkId: '-1',
    replyId: '-1',
    projectId: '900001',
    alarmId: '101',
    senderId: SENDER,
    senderName: '보낸 사람',
    registeredDateTime: '20261020085000',
    detectedAt: NOW,
    text: '',
    answered: false,
    gone: false,
    goneExcluded: false,
    ...overrides,
  };
}

/** 맥락을 모을 묶음 자리와 멘션. */
function bundle(remarkId: string, mentions: BundledMention[]): Pick<MentionBundle, 'postId' | 'remarkId' | 'mentions'> {
  return { postId: POST_ID, remarkId, mentions };
}

/** `n`부터 `count`개의 댓글 ID. 오래된 것부터다. */
function ids(from: number, count: number): string[] {
  return Array.from({ length: count }, (_, index) => String(900000100 + from + index));
}

/** 분 단위로 나아가는 Flow 시각. `minute`은 2026-10-20 08:00부터 센 분이다. */
function at(minute: number): string {
  return `20261020${String(8 + Math.floor(minute / 60)).padStart(2, '0')}${String(minute % 60).padStart(2, '0')}00`;
}

describe('맥락 수집: 본문 묶음', () => {
  it('게시물 제목과 TEXT 컴포넌트의 본문, 첨부 파일 이름을 담고, 다른 댓글은 시스템 댓글을 빼고 세어 최근 20개를 대댓글 처음 10개와 함께 담는다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({
      postId: POST_ID,
      title: '재시도 정책',
      registerId: SENDER,
      registerName: '보낸 사람',
      registeredDateTime: '20261020085000',
      textComponents: [
        { contents: `${MY_MARKUP} 재시도는 몇 번인가요?`, mentions: [ME] },
        { contents: '둘째 문단', mentions: [] },
      ],
      attachments: ['설계서.pdf'],
    });
    // 오래된 댓글 3개, 시스템 댓글 2개, 최근 댓글 20개 순서로 단다. 시스템 댓글은 맥락에도 20개에도 들지 않는다.
    for (const [index, commentId] of ids(0, 3).entries()) {
      flow.addComment(POST_ID, { commentId, contents: `오래된 댓글 ${index}`, registerName: '동료', registeredDateTime: at(index) });
    }
    flow.addComment(POST_ID, { commentId: '900000200', contents: '제목 변경', systemCode: 'A00^^', registeredDateTime: at(5) });
    for (const [index, commentId] of ids(10, 20).entries()) {
      flow.addComment(POST_ID, { commentId, contents: `최근 댓글 ${index}`, registerName: '동료', registeredDateTime: at(10 + index) });
    }
    flow.addComment(POST_ID, { commentId: '900000201', contents: '상태 변경', systemCode: 'S13', registeredDateTime: at(40) });
    // 마지막 사람 댓글에는 대댓글 12개(하나는 시스템 댓글)와 첨부가 있다.
    const lastId = ids(10, 20).at(-1)!;
    for (let index = 0; index < 12; index += 1) {
      flow.addReply(POST_ID, lastId, {
        replyId: String(9000100 + index),
        contents: `대댓글 ${index}`,
        registerId: 'colleague@example.test',
        registerName: '동료',
        registeredDateTime: at(41 + index),
        systemCode: index === 0 ? 'A00^^' : '',
        attachments: index === 1 ? ['로그.txt'] : [],
      });
    }

    const result = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { context } = result;
    expect(context.fetchedAt).toBe(NOW);
    expect(context.post).toEqual({
      title: '재시도 정책',
      authorId: SENDER,
      authorName: '보낸 사람',
      registeredDateTime: '20261020085000',
      contents: `${MY_MARKUP} 재시도는 몇 번인가요?\n둘째 문단`,
      attachments: ['설계서.pdf'],
      mention: true,
    });
    expect(context.targetThread).toBeNull();
    expect(context.otherComments.map((comment) => comment.contents)).toEqual(Array.from({ length: 20 }, (_, index) => `최근 댓글 ${index}`));
    /** 대댓글이 있는 마지막 댓글. */
    const last = context.otherComments.at(-1)!;
    // 댓글과 함께 받은 처음 10개 가운데 시스템 댓글을 뺀 9개다. 대댓글 목록 API는 부르지 않는다.
    expect(last.replies.map((reply) => reply.contents)).toEqual(Array.from({ length: 9 }, (_, index) => `대댓글 ${index + 1}`));
    expect(last.replies[0]).toEqual({
      id: '9000101',
      authorId: 'colleague@example.test',
      authorName: '동료',
      registeredDateTime: at(42),
      contents: '대댓글 1',
      attachments: ['로그.txt'],
      mention: false,
    });
    expect(flow.requests.filter((request) => request.includes('/replies/'))).toEqual([]);
  });
});

describe('맥락 수집: 댓글 스레드 묶음', () => {
  /** 머리 댓글(멘션)에 대댓글 25개가 달린 댓글 스레드와, 그 앞뒤의 다른 댓글. 대댓글 목록 한 쪽은 7개다. */
  function threadFlow() {
    const flow = new FakeFlowApi();
    flow.replyPageSize = 7;
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    flow.addComment(POST_ID, { commentId: '900000101', contents: '앞선 다른 댓글', registeredDateTime: at(1) });
    flow.addComment(POST_ID, { commentId: '900000102', contents: `${MY_MARKUP} 왜 실패하나요?`, registerId: SENDER, registerName: '보낸 사람', registeredDateTime: at(2) });
    flow.addComment(POST_ID, { commentId: '900000103', contents: '뒤의 다른 댓글', registeredDateTime: at(3) });
    for (let index = 0; index < 25; index += 1) {
      flow.addReply(POST_ID, '900000102', {
        replyId: String(9000200 + index),
        contents: index === 20 ? `${MY_MARKUP} 다시 확인 부탁` : `대댓글 ${index}`,
        registeredDateTime: at(4 + index),
        systemCode: index === 3 ? 'A00^^' : '',
      });
    }
    return flow;
  }

  it('머리 댓글부터 대댓글까지 전부를 대댓글 목록 API로 끝까지 넘겨 담고, 묶음의 멘션을 표시한다. 다른 댓글에는 대상 댓글 스레드가 없다', async () => {
    const flow = threadFlow();
    /** 머리 댓글 멘션과 스물한째 대댓글 멘션. */
    const mentions = [
      mention({ remarkId: '900000102', alarmId: '101', registeredDateTime: at(2) }),
      mention({ remarkId: '900000102', replyId: '9000220', alarmId: '102', registeredDateTime: at(24) }),
    ];

    const result = await collectBundleContext(flow, bundle('900000102', mentions), NOW, [ME]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const thread = result.context.targetThread!;
    expect(thread).toMatchObject({ id: '900000102', authorId: SENDER, authorName: '보낸 사람', mention: true });
    // 시스템 대댓글 하나를 뺀 24개다.
    expect(thread.replies).toHaveLength(24);
    expect(thread.replies.filter((reply) => reply.mention).map((reply) => reply.id)).toEqual(['9000220']);
    expect(result.context.post.mention).toBe(false);
    expect(result.context.otherComments.map((comment) => comment.id)).toEqual(['900000101', '900000103']);
    expect(flow.requests.filter((request) => request.includes('/replies/'))).toEqual([
      `GET /user/comments/${POST_ID}/replies/900000102`,
      `GET /user/comments/${POST_ID}/replies/900000102?cursor=7`,
      `GET /user/comments/${POST_ID}/replies/900000102?cursor=14`,
      `GET /user/comments/${POST_ID}/replies/900000102?cursor=21`,
    ]);
  });

  it('"이미 답함"으로 빠진 멘션은 멘션으로 표시하지 않는다', async () => {
    const flow = threadFlow();
    const mentions = [
      mention({ remarkId: '900000102', alarmId: '101', registeredDateTime: at(2), answered: true }),
      mention({ remarkId: '900000102', replyId: '9000220', alarmId: '102', registeredDateTime: at(24) }),
    ];

    const result = await collectBundleContext(flow, bundle('900000102', mentions), NOW, [ME]);

    expect(result.ok && result.context.targetThread?.mention).toBe(false);
  });

  it('머리 댓글이 사람 글이어도 첨부 때문에 systemCode(S13)가 붙어 오면 대상 댓글 스레드를 찾는다. 다른 시스템 댓글은 그대로 뺀다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    flow.addComment(POST_ID, { commentId: '900000101', contents: '다른 댓글', registeredDateTime: at(1) });
    // 실제 Flow는 첨부가 있는 사람 글에도 systemCode를 붙여 보낸다. 본문과 첨부가 있으니 사람 글이다.
    flow.addComment(POST_ID, {
      commentId: '900000102',
      contents: `${MY_MARKUP} 로그를 확인해 주세요`,
      registerId: SENDER,
      registerName: '보낸 사람',
      registeredDateTime: at(2),
      systemCode: 'S13',
      attachments: ['로그.png'],
    });
    flow.addComment(POST_ID, { commentId: '900000103', contents: '업무 상태를 바꿨습니다.', systemCode: 'S45_2^^대기^^진행', registeredDateTime: at(3) });

    const result = await collectBundleContext(flow, bundle('900000102', [mention({ remarkId: '900000102' })]), NOW, [ME]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.context.targetThread).toMatchObject({ id: '900000102', authorId: SENDER, mention: true });
    expect(result.context.otherComments.map((comment) => comment.id)).toEqual(['900000101']);
  });

  it('멘션이 일어난 대댓글이 사람 글이어도 첨부 때문에 systemCode(S13)가 붙어 오면 사라진 멘션으로 보지 않고 맥락에 넣는다. 다른 시스템 대댓글은 그대로 뺀다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    flow.addComment(POST_ID, { commentId: '900000102', contents: '로그인이 안 됩니다', registerId: SENDER, registerName: '보낸 사람', registeredDateTime: at(1) });
    flow.addReply(POST_ID, '900000102', {
      replyId: '9000201',
      contents: `${MY_MARKUP} 캡처를 확인해 주세요`,
      registerId: SENDER,
      registerName: '보낸 사람',
      registeredDateTime: at(2),
      systemCode: 'S13',
      attachments: ['캡처.png'],
    });
    flow.addReply(POST_ID, '900000102', { replyId: '9000202', contents: '업무 상태를 바꿨습니다.', systemCode: 'S45_2^^대기^^진행', registeredDateTime: at(3) });

    const result = await collectBundleContext(flow, bundle('900000102', [mention({ remarkId: '900000102', replyId: '9000201' })]), NOW, [ME]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.goneMentions).toEqual([]);
    expect(result.myMentions).toEqual([{ postId: POST_ID, remarkId: '900000102', replyId: '9000201' }]);
    expect(result.context.targetThread?.replies).toMatchObject([{ id: '9000201', authorId: SENDER, mention: true, attachments: ['캡처.png'] }]);
  });

  it('머리 댓글이 목록에 없으면 대상 댓글 스레드가 사라졌다고, 조회가 실패하면 그 실패를 돌려준다', async () => {
    const flow = threadFlow();
    await expect(collectBundleContext(flow, bundle('900000999', [mention({ remarkId: '900000999' })]), NOW, [ME])).resolves.toEqual({
      ok: false,
      failure: { kind: 'thread-gone' },
    });

    flow.failOn(`GET /user/comments/${POST_ID}/replies/900000102`, { kind: 'network' }, 1);
    await expect(collectBundleContext(flow, bundle('900000102', [mention({ remarkId: '900000102' })]), NOW, [ME])).resolves.toEqual({
      ok: false,
      failure: { kind: 'network' },
    });

    await expect(collectBundleContext(new FakeFlowApi(), bundle('-1', [mention()]), NOW, [ME])).resolves.toEqual({
      ok: false,
      failure: { kind: 'http', status: 404 },
    });
  });
});

describe('맥락 수집: 첨부가 붙은 댓글', () => {
  it.each(['S13', 'S14', 'S20'])('systemCode가 %s이고 첨부가 있으면 대상 댓글 스레드, 다른 댓글, 다른 댓글의 대댓글에 쓴 시각 순서로 넣는다', async (systemCode) => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    // 응답 순서와 쓴 시각 순서를 어긋나게 둔다.
    flow.addComment(POST_ID, { commentId: '900000101', contents: '나중 댓글', registeredDateTime: at(9) });
    flow.addComment(POST_ID, { commentId: '900000102', contents: '이 화면이요', registerId: SENDER, registerName: '보낸 사람', registeredDateTime: at(3), systemCode, attachments: ['화면.png'] });
    flow.addReply(POST_ID, '900000101', { replyId: '9000101', contents: '', registeredDateTime: at(10), systemCode, attachments: ['로그.txt'] });
    flow.addComment(POST_ID, { commentId: '900000103', contents: `${MY_MARKUP} 질문`, registerId: SENDER, registeredDateTime: at(4) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000301', contents: '나중 대댓글', registeredDateTime: at(6) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000302', contents: '여기서 멈춰요', registeredDateTime: at(5), systemCode, attachments: ['멈춤.png', '기록.zip'] });

    const result = await collectBundleContext(flow, bundle('900000103', [mention({ remarkId: '900000103' })]), NOW, [ME]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.context.targetThread?.replies).toMatchObject([
      { id: '9000302', contents: '여기서 멈춰요', attachments: ['멈춤.png', '기록.zip'], mention: false },
      { id: '9000301' },
    ]);
    expect(result.context.otherComments).toMatchObject([
      { id: '900000102', authorName: '보낸 사람', contents: '이 화면이요', attachments: ['화면.png'], replies: [] },
      { id: '900000101', replies: [{ id: '9000101', attachments: ['로그.txt'] }] },
    ]);
  });

  it('첨부가 없는 S13·S14·S20과, 첨부가 있어도 다른 코드인 시스템 댓글은 뺀다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    flow.addComment(POST_ID, { commentId: '900000101', contents: `${MY_MARKUP} 질문`, registerId: SENDER, registeredDateTime: at(1) });
    flow.addComment(POST_ID, { commentId: '900000102', contents: '다른 댓글', registeredDateTime: at(2) });
    /** 빠져야 할 글의 코드와 첨부. */
    const dropped = [
      { systemCode: 'S13' },
      { systemCode: 'S14' },
      { systemCode: 'S20' },
      { systemCode: 'S45_2^^대기^^진행', attachments: ['화면.png'] },
      { systemCode: 'S13^^인자', attachments: ['화면.png'] },
      { systemCode: 'A00^^', attachments: ['화면.png'] },
    ];
    for (const [index, remark] of dropped.entries()) {
      flow.addComment(POST_ID, { commentId: `90000020${index}`, contents: '시스템 댓글', registeredDateTime: at(3 + index), ...remark });
      flow.addReply(POST_ID, '900000101', { replyId: `900020${index}`, contents: '시스템 대댓글', registeredDateTime: at(3 + index), ...remark });
      flow.addReply(POST_ID, '900000102', { replyId: `900030${index}`, contents: '시스템 대댓글', registeredDateTime: at(3 + index), ...remark });
    }

    const result = await collectBundleContext(flow, bundle('900000101', [mention({ remarkId: '900000101' })]), NOW, [ME]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.context.targetThread?.replies).toEqual([]);
    expect(result.context.otherComments).toMatchObject([{ id: '900000102', replies: [] }]);
  });

  it('다른 댓글 최근 20개와 맥락 문서의 길이 상한에 함께 센다. 문서에는 글과 첨부 이름이 있다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: `${MY_MARKUP} 본문`, mentions: [ME] }] });
    // 21개 가운데 가장 오래된 것과 가장 최근 것이 첨부 댓글이다.
    for (const [index, commentId] of ids(0, 21).entries()) {
      flow.addComment(POST_ID, {
        commentId,
        contents: `댓글 ${index}번`,
        registerName: '동료',
        registeredDateTime: at(index),
        ...(index === 0 || index === 20 ? { systemCode: 'S13', attachments: [`화면${index}.png`] } : {}),
      });
    }

    /** 21개일 때의 결과. */
    const counted = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);

    expect(counted.ok).toBe(true);
    if (!counted.ok) return;
    expect(counted.context.otherComments.map((comment) => comment.id)).toEqual(ids(1, 20));
    expect(contextDocument(counted.context).text).toContain('댓글 20번\n');
    expect(contextDocument(counted.context).text).toContain('화면20.png');

    flow.addComment(POST_ID, { commentId: '900000300', contents: filler('긴 첨부 댓글', CONTEXT_CHAR_LIMIT), registeredDateTime: at(30), systemCode: 'S14', attachments: ['기록.zip'] });
    /** 첨부 댓글 하나로 상한을 넘겼을 때의 결과. */
    const long = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);
    expect(long.ok && contextDocument(long.context).omissions.otherComments).toBe(20);
  });

  it('첨부가 붙은 내 댓글과 대댓글은 맥락에 들어가도 내 답으로 세지 않는다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    flow.addComment(POST_ID, { commentId: '900000101', contents: `${MY_MARKUP} 질문`, registerId: SENDER, registeredDateTime: at(1) });
    flow.addReply(POST_ID, '900000101', { replyId: '9000101', contents: '제 화면', registerId: ME, registeredDateTime: at(2), systemCode: 'S13', attachments: ['내화면.png'] });
    flow.addComment(POST_ID, { commentId: '900000102', contents: '제 화면', registerId: ME, registeredDateTime: at(3), systemCode: 'S13', attachments: ['내화면.png'] });

    /** 본문 묶음의 결과. */
    const post = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);
    /** 댓글 스레드 묶음의 결과. */
    const thread = await collectBundleContext(flow, bundle('900000101', [mention({ remarkId: '900000101' })]), NOW, [ME]);

    expect(post.ok && post.context.otherComments.map((comment) => comment.id)).toEqual(['900000101', '900000102']);
    expect(post.ok && post.myAnswers).toEqual([]);
    expect(thread.ok && thread.context.targetThread?.replies.map((reply) => reply.id)).toEqual(['9000101']);
    expect(thread.ok && thread.myAnswers).toEqual([]);
  });
});

describe('맥락 수집: 같은 조회에서 찾는 내 답', () => {
  it('본문 묶음이면 게시물에 쓴 내 댓글을, 댓글 스레드 묶음이면 그 스레드의 내 대댓글을 돌려준다. 시스템 댓글과 다른 사람의 글은 내 답이 아니다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: '본문', mentions: [] }] });
    flow.addComment(POST_ID, { commentId: '900000101', contents: '내 댓글', registerId: ME, registeredDateTime: at(10) });
    flow.addComment(POST_ID, { commentId: '900000102', contents: '상태 변경', registerId: ME, systemCode: 'S13', registeredDateTime: at(11) });
    flow.addComment(POST_ID, { commentId: '900000103', contents: `${MY_MARKUP} 질문`, registerId: SENDER, registeredDateTime: at(12) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000301', contents: '내 대댓글', registerId: ME, registeredDateTime: at(13) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000302', contents: '동료 대댓글', registerId: SENDER, registeredDateTime: at(14) });

    /** 본문 묶음의 결과. */
    const post = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);
    /** 댓글 스레드 묶음의 결과. */
    const thread = await collectBundleContext(flow, bundle('900000103', [mention({ remarkId: '900000103' })]), NOW, [ME]);

    expect(post.ok && post.myAnswers).toEqual([{ answerId: '900000101', registeredDateTime: at(10) }]);
    expect(thread.ok && thread.myAnswers).toEqual([{ answerId: '9000301', registeredDateTime: at(13) }]);
  });
});

describe('맥락 수집: 묶음 자리에서 나를 지목한 글', () => {
  it('본문 묶음이면 본문이 나를 지목할 때 본문 멘션 위치를, 댓글 스레드 묶음이면 나를 지목한 머리 댓글과 대댓글의 위치를 돌려준다. 묶음에 아직 없는 글도 든다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '오류 문의', textComponents: [{ contents: `${MY_MARKUP} 본문`, mentions: [ME] }] });
    flow.addComment(POST_ID, { commentId: '900000103', contents: `${MY_MARKUP} 질문`, registerId: SENDER, registeredDateTime: at(12) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000301', contents: '멘션 없는 대댓글', registerId: SENDER, registeredDateTime: at(13) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000302', contents: `${MY_MARKUP} 하나 더`, registerId: SENDER, registeredDateTime: at(14) });
    flow.addReply(POST_ID, '900000103', { replyId: '9000303', contents: `${MY_MARKUP} 이 화면이요`, registerId: SENDER, registeredDateTime: at(15), systemCode: 'S13', attachments: ['화면.png'] });

    /** 본문 묶음의 결과. */
    const post = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);
    /** 댓글 스레드 묶음의 결과. 묶음에는 머리 댓글 멘션만 있다. */
    const thread = await collectBundleContext(flow, bundle('900000103', [mention({ remarkId: '900000103' })]), NOW, [ME]);

    expect(post.ok && post.myMentions).toEqual([{ postId: POST_ID, remarkId: '-1', replyId: '-1' }]);
    expect(thread.ok && thread.myMentions).toEqual([
      { postId: POST_ID, remarkId: '900000103', replyId: '-1' },
      { postId: POST_ID, remarkId: '900000103', replyId: '9000302' },
      { postId: POST_ID, remarkId: '900000103', replyId: '9000303' },
    ]);

    flow.editPost(POST_ID, [{ contents: '본문', mentions: [] }]);
    /** 본문의 표기를 지운 뒤의 결과. */
    const edited = await collectBundleContext(flow, bundle('-1', [mention()]), NOW, [ME]);
    expect(edited.ok && edited.myMentions).toEqual([]);
  });
});

/** 맥락의 글 하나. 기본은 멘션이 아닌 짧은 글이다. */
function remark(id: string, contents: string, overrides: Partial<ContextRemark> = {}): ContextRemark {
  return { id, authorId: 'colleague@example.test', authorName: '동료', registeredDateTime: '20261020081000', contents, attachments: [], mention: false, ...overrides };
}

/** 맥락의 댓글 하나. */
function comment(id: string, contents: string, replies: ContextRemark[] = [], overrides: Partial<ContextRemark> = {}): ContextComment {
  return { ...remark(id, contents, overrides), replies };
}

/** 맥락. 기본은 짧은 본문의 본문 묶음이다. */
function context(overrides: Partial<BundleContext> = {}): BundleContext {
  return {
    fetchedAt: NOW,
    post: {
      title: '재시도 정책',
      authorId: SENDER,
      authorName: '보낸 사람',
      registeredDateTime: '20261020085000',
      contents: '본문',
      attachments: [],
      mention: true,
    },
    targetThread: null,
    otherComments: [],
    ...overrides,
  };
}

/** `count`자짜리 글. 어느 글인지 알아보게 `label`로 시작한다. */
function filler(label: string, count: number): string {
  return `${label}:`.padEnd(count, '가');
}

describe('맥락 문서', () => {
  it('제목·본문·첨부·대상 댓글 스레드·다른 댓글을 한 문서로 쓰고, @[이름](ID) 표기를 이름 표기로 바꿔 Flow 사용자 ID를 넣지 않는다', () => {
    const document = contextDocument(
      context({
        post: {
          title: '오류 문의',
          authorId: SENDER,
          authorName: '보낸 사람',
          registeredDateTime: '20261020080000',
          contents: `배포 뒤 오류가 납니다.\n@[다른 동료](other@example.test) 참고`,
          attachments: ['오류.log', '설계서.pdf'],
          mention: false,
        },
        targetThread: comment(
          '900000102',
          `${MY_MARKUP} 왜 실패하나요?`,
          [
            remark('9000201', '저도 봤습니다.', { registeredDateTime: '20261020082000' }),
            remark('9000202', `${MY_MARKUP} 확인 부탁\n급합니다`, {
              authorName: '보낸 사람',
              registeredDateTime: '20261020083000',
              mention: true,
              attachments: ['화면 녹화.mov'],
            }),
          ],
          { authorName: '보낸 사람', registeredDateTime: '20261020081500', mention: true },
        ),
        otherComments: [comment('900000101', '다른 이야기', [remark('9000101', '대댓글', { authorName: '' })])],
      }),
    );

    expect(document.text).toBe(
      [
        '# 게시물',
        '제목: 오류 문의',
        '작성: 보낸 사람 · 2026-10-20 08:00',
        '첨부 있음(오류.log, 설계서.pdf)',
        '',
        '배포 뒤 오류가 납니다.',
        '@다른 동료 참고',
        '',
        '# 대상 댓글 스레드',
        '- 보낸 사람 · 2026-10-20 08:15 [멘션]',
        '  @테스트 사용자 왜 실패하나요?',
        '  - 동료 · 2026-10-20 08:20',
        '    저도 봤습니다.',
        '  - 보낸 사람 · 2026-10-20 08:30 [멘션]',
        '    @테스트 사용자 확인 부탁',
        '    급합니다',
        '    첨부 있음(화면 녹화.mov)',
        '',
        '# 다른 댓글',
        '- 동료 · 2026-10-20 08:10',
        '  다른 이야기',
        '  - 이름 없음 · 2026-10-20 08:10',
        '    대댓글',
      ].join('\n'),
    );
    expect(document.text).not.toContain('@example.test');
    expect(document.omissions).toEqual({ otherReplies: 0, otherComments: 0, postBodyTruncated: false, threadReplies: 0 });
    expect(omittedItemCount(document.omissions)).toBe(0);
  });

  it('30,000자를 넘으면 먼저 다른 댓글의 대댓글을 오래된 댓글부터 빼고, 뺀 자리에 생략 표시를 넣는다', () => {
    /** 대댓글 3개(각 600자)가 달린 다른 댓글 20개. 대댓글만 36,000자다. */
    const others = Array.from({ length: 20 }, (_, index) =>
      comment(`c${index}`, `댓글 ${index}`, [0, 1, 2].map((reply) => remark(`r${index}-${reply}`, filler(`대댓글 ${index}-${reply}`, 600)))),
    );

    const document = contextDocument(context({ otherComments: others }));

    expect([...document.text].length).toBeLessThanOrEqual(CONTEXT_CHAR_LIMIT);
    /** 대댓글을 뺀 댓글 수. */
    const dropped = document.omissions.otherReplies / 3;
    expect(dropped).toBeGreaterThan(0);
    expect(document.omissions).toMatchObject({ otherComments: 0, postBodyTruncated: false, threadReplies: 0 });
    // 오래된 댓글의 대댓글부터 빠지고, 최근 댓글의 대댓글은 남는다.
    expect(document.text).not.toContain(`대댓글 ${dropped - 1}-0:`);
    expect(document.text).toContain(`대댓글 ${dropped}-0:`);
    expect(document.text.split('[대댓글 3개 생략]')).toHaveLength(dropped + 1);
    // 댓글 자체는 모두 남는다.
    for (let index = 0; index < 20; index += 1) expect(document.text).toContain(`댓글 ${index}\n`);
    expect(omittedItemCount(document.omissions)).toBe(dropped * 3);
  });

  it('대댓글을 모두 빼도 넘치면 다른 댓글을 오래된 것부터 빼고 "[다른 댓글 N개 생략]"을 넣는다', () => {
    /** 대댓글 1개가 달린 2,000자 댓글 20개. */
    const others = Array.from({ length: 20 }, (_, index) => comment(`c${index}`, filler(`댓글 ${index}`, 2_000), [remark(`r${index}`, '짧은 대댓글')]));

    const document = contextDocument(context({ otherComments: others }));

    expect([...document.text].length).toBeLessThanOrEqual(CONTEXT_CHAR_LIMIT);
    const { otherComments } = document.omissions;
    expect(otherComments).toBeGreaterThan(0);
    expect(document.omissions).toMatchObject({ otherReplies: 20, postBodyTruncated: false, threadReplies: 0 });
    expect(document.text).toContain(`# 다른 댓글\n[다른 댓글 ${otherComments}개 생략]\n`);
    expect(document.text).not.toContain(`댓글 ${otherComments - 1}:`);
    expect(document.text).toContain(`댓글 ${otherComments}:`);
    expect(document.text).not.toContain('짧은 대댓글');
  });

  it('그래도 넘치면 댓글 스레드 묶음에서만 게시물 본문을 앞 10,000자만 남기고 자른다', () => {
    /** 35,000자 본문. */
    const body = filler('본문', 35_000);
    const thread = comment('900000102', `${MY_MARKUP} 질문`, [], { mention: true });

    const document = contextDocument(
      context({ post: { ...context().post, contents: body, mention: false }, targetThread: thread, otherComments: [comment('c0', '다른 댓글')] }),
    );

    expect(document.omissions).toEqual({ otherReplies: 0, otherComments: 1, postBodyTruncated: true, threadReplies: 0 });
    expect(document.text).toContain(`${body.slice(0, 10_000)}\n[본문 뒷부분 생략]\n`);
    expect(document.text).not.toContain(body.slice(0, 10_001));
    expect(document.text).toContain('@테스트 사용자 질문');
    expect(omittedItemCount(document.omissions)).toBe(2);
  });

  it('본문을 자를 때는 멘션 표기를 이름 표기로 바꾼 뒤 잘라, 자른 자리에 걸린 표기에서도 사용자 ID가 들어가지 않는다', () => {
    /** 9,990자 뒤에 표기가 오는 35,000자 본문. 원문 그대로 자르면 10,000자 경계가 표기 한가운데에 걸린다. */
    const body = `${filler('본문', 9_990)}@[다른 동료](other@example.test)${filler('뒷부분', 25_000)}`;
    const thread = comment('900000102', `${MY_MARKUP} 질문`, [], { mention: true });

    const document = contextDocument(context({ post: { ...context().post, contents: body, mention: false }, targetThread: thread }));

    expect(document.omissions.postBodyTruncated).toBe(true);
    expect(document.text).not.toContain('example.test');
    // 바꾼 본문의 앞 10,000자는 9,990자, "@다른 동료" 6자, 뒷부분의 첫 4자다.
    expect(document.text).toContain(`${filler('본문', 9_990)}@다른 동료뒷부분:\n[본문 뒷부분 생략]`);
  });

  it('본문 묶음의 본문은 자르지 않고, 절대 빼지 않는 것만으로 넘치면 그대로 넘긴다', () => {
    /** 35,000자 본문. */
    const body = filler('본문', 35_000);

    const document = contextDocument(context({ post: { ...context().post, contents: body }, otherComments: [comment('c0', '다른 댓글')] }));

    expect(document.text).toContain(body);
    expect([...document.text].length).toBeGreaterThan(CONTEXT_CHAR_LIMIT);
    expect(document.omissions).toEqual({ otherReplies: 0, otherComments: 1, postBodyTruncated: false, threadReplies: 0 });
  });

  it('마지막으로 대상 댓글 스레드의 멘션이 아닌 대댓글을 오래된 것부터 빼고, 머리 댓글과 멘션은 남긴다', () => {
    /** 1,000자 대댓글 40개. 스물째는 멘션이다. */
    const replies = Array.from({ length: 40 }, (_, index) =>
      remark(`r${index}`, filler(`대댓글 ${index}`, 1_000), { mention: index === 20, authorName: index === 20 ? '보낸 사람' : '동료' }),
    );
    const thread = comment('900000102', filler('머리 댓글', 1_000), replies, { mention: false });

    const document = contextDocument(context({ post: { ...context().post, mention: false }, targetThread: thread }));

    expect([...document.text].length).toBeLessThanOrEqual(CONTEXT_CHAR_LIMIT);
    const { threadReplies } = document.omissions;
    expect(threadReplies).toBeGreaterThan(0);
    expect(document.text).toContain('머리 댓글:');
    expect(document.text).toContain('대댓글 20:');
    expect(document.text).toContain('대댓글 39:');
    // 멘션(스물째)보다 앞선 대댓글부터 빠진다. 멘션을 건너뛰고 이어 빼면 생략 표시가 멘션 앞뒤로 나뉜다.
    expect(document.text).not.toContain('대댓글 0:');
    if (threadReplies < 20) {
      expect(document.text).toContain(`  [대댓글 ${threadReplies}개 생략]\n  - 동료`);
    } else {
      expect(document.text).toContain('  [대댓글 20개 생략]\n  - 보낸 사람');
    }
  });
});

describe('담당 업무의 지금 담당 여부', () => {
  /** 담당 업무 묶음. */
  const target = { postId: POST_ID, remarkId: '-1', mentions: [],
    assignment: { taskId: 'task-1', authorId: SENDER, authorName: '작성자', assignedAt: '20261020090100' } };

  it.each([
    ['나를 포함', [{ taskId: 'task-1', workerIds: ['co@example.test', ME], completion: 'active' as const }], true],
    ['다른 담당자만 남음', [{ taskId: 'task-1', workerIds: ['co@example.test'], completion: 'active' as const }], false],
    ['빈 담당자 목록', [{ taskId: 'task-1', workerIds: [], completion: 'active' as const }], false],
    ['담당자 누락', [{ taskId: 'task-1', workerIds: null, completion: 'active' as const }], null],
    ['업무를 찾지 못함', [{ taskId: 'other-task', workerIds: [], completion: 'active' as const }], null],
    ['업무 자료 없음', undefined, null],
  ])('%s', async (_, tasks, expected) => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, textComponents: [{ contents: '본문', mentions: [] }], ...(tasks ? { tasks } : {}) });
    /** 조회 결과. */
    const result = await collectBundleContext(flow, target, NOW, [ME]);
    expect(result).toMatchObject({ ok: true, assigned: expected });
  });

  it('담당 업무가 아니면 담당 여부를 보지 않는다', async () => {
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, textComponents: [{ contents: `${MY_MARKUP} 본문`, mentions: [ME] }], tasks: [{ taskId: 'task-1', workerIds: [], completion: 'active' }] });
    /** 조회 결과. */
    const result = await collectBundleContext(flow, bundle('-1', []), NOW, [ME]);
    expect(result).toMatchObject({ ok: true, assigned: null });
  });
});

describe('맥락 수집: 글에 붙은 이미지', () => {
  /** 본문, 머리 댓글, 대댓글, 다른 댓글과 그 대댓글에 이미지가 붙은 게시물. `images`가 거짓이면 이미지 정보만 뺀 같은 글이다. */
  function flowWith(images: boolean): FakeFlowApi {
    /** 이름과 주소가 있는 이미지. */
    const image = (name: string) => (images ? { images: [{ name, url: `https://flow.team/fake/${name}` }] } : {});
    const flow = new FakeFlowApi();
    flow.addPost({ postId: POST_ID, title: '화면 문의', textComponents: [{ contents: '본문', mentions: [] }], ...image('본문.png') });
    flow.addComment(POST_ID, {
      commentId: '900000102',
      contents: `${MY_MARKUP} 이 화면처럼 바꿔 주세요.`,
      registeredDateTime: at(2),
      systemCode: 'S13',
      attachments: ['머리.png'],
      ...image('머리.png'),
    });
    flow.addReply(POST_ID, '900000102', { replyId: '9000101', contents: '여기요', registeredDateTime: at(3), attachments: ['대댓글.png'], ...image('대댓글.png') });
    flow.addComment(POST_ID, {
      commentId: '900000103',
      contents: '다른 댓글',
      registeredDateTime: at(4),
      replies: [{ replyId: '9000102', contents: '다른 대댓글', registeredDateTime: at(5), attachments: ['다른.png'], ...image('다른.png') }],
    });
    return flow;
  }

  /** 머리 댓글의 댓글 스레드 묶음으로 맥락을 모은다. */
  async function collect(flow: FakeFlowApi): Promise<BundleContext> {
    const result = await collectBundleContext(flow, bundle('900000102', [mention({ remarkId: '900000102' })]), NOW, [ME]);
    if (!result.ok) throw new Error('맥락을 모으지 못했습니다.');
    return result.context;
  }

  it('게시물 본문, 댓글, 대댓글의 이미지를 글마다 담고 이미지 정보를 담았다는 표시를 남긴다', async () => {
    const context = await collect(flowWith(true));

    expect(context.includesImages).toBe(true);
    expect(context.post.images).toEqual([{ name: '본문.png', url: 'https://flow.team/fake/본문.png' }]);
    expect(context.targetThread!.images).toEqual([{ name: '머리.png', url: 'https://flow.team/fake/머리.png' }]);
    expect(context.targetThread!.replies[0]!.images).toEqual([{ name: '대댓글.png', url: 'https://flow.team/fake/대댓글.png' }]);
    expect(context.otherComments[0]!.replies[0]!.images).toEqual([{ name: '다른.png', url: 'https://flow.team/fake/다른.png' }]);
    expect(context.otherComments[0]).not.toHaveProperty('images');
  });

  it('초안 실행에 넘기는 맥락 문서는 이미지 목록이 있어도 없을 때와 같다', async () => {
    /** 이미지가 있는 맥락의 문서. */
    const withImages = contextDocument(await collect(flowWith(true)));
    /** 이미지 정보만 뺀 맥락의 문서. */
    const without = contextDocument(await collect(flowWith(false)));

    expect(withImages).toEqual(without);
    expect(withImages.text).toContain('첨부 있음(머리.png)');
    expect(withImages.text).not.toContain('flow.team');
    expect(withImages.text).not.toContain('본문.png');
  });
});
