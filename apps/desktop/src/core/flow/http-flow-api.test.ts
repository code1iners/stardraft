import assignmentPost from './fixtures/assignment-post-2026-10-29.json';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../fakes/fake-clock';
import { FakeFlowServer, flowEnvelope } from '../fakes/fake-flow-server';
import { parseWorkerChange } from './worker-change';
import { HttpFlowApi } from './http-flow-api';
import assignmentComments from './fixtures/assignment-comments-2026-10-29.json';
import assignmentActivePost from './fixtures/assignment-active-post-2026-10-29.json';
import workerAlarms from './fixtures/worker-alarms-2026-10-29.json';

describe('Flow 어댑터: 실제 담당 변경 기록의 보존', () => {
  it('담당 변경 시스템 기록과 이후 본인 답글의 작성자·서버 시각을 별도로 보존한다', async () => {
    /** 2026-10-29 실응답에서 개인정보와 본문을 제거한 외부 응답 대역. */
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: assignmentComments });

    /** 기존 공개 댓글 조회 경계로 읽은 결과. */
    const result = await connect(server).listComments('id-7', null);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('실응답 댓글을 읽지 못했습니다.');
    expect(result.value.nextCursor).toBeNull();
    expect(result.value.comments).toEqual(expect.arrayContaining([
      expect.objectContaining({
        commentId: 'id-40',
        registerId: 'id-11',
        registeredDateTime: '20261029102448',
        systemCode: "S41^^'id-4', 'id-5'^^'id-4', 'id-5', 'id-1'",
      }),
      expect.objectContaining({
        commentId: 'id-37',
        systemCode: '',
        replies: expect.arrayContaining([
          expect.objectContaining({ replyId: 'id-38', registerId: 'id-1', registeredDateTime: '20261029105102', systemCode: '' }),
        ]),
      }),
    ]));
  });

  it('실응답에서 관측한 담당 변경 기록 두 형식의 이전·이후 이름을 읽고 다른 형식은 해석하지 않는다', () => {
    /** 실응답 댓글의 담당 변경 기록. 이름은 별칭으로 가렸다. */
    const changes = assignmentComments.response.data.comments.map((comment) => comment.systemCode).filter((code) => code?.startsWith('S41'));
    expect(changes.map((code) => parseWorkerChange(code!))).toEqual([
      { before: [], after: ['id-4', 'id-5'] },
      { before: ['id-4', 'id-5'], after: ['id-4', 'id-5', 'id-1'] },
    ]);
    expect(parseWorkerChange("S41^^'id-1'")).toBeNull();
    expect(parseWorkerChange("S41^^id-1^^'id-1'")).toBeNull();
    expect(parseWorkerChange("S45_2^^'id-1'^^'id-2'")).toBeNull();
  });
});

/** 가짜 Flow 서버에 키 하나로 붙인 Flow 어댑터. */
function connect(server: FakeFlowServer, apiKey = 'fake-key-1', clock = new FakeClock()): HttpFlowApi {
  return new HttpFlowApi({ apiKey, fetch: server.fetch, clock });
}

describe('Flow 어댑터: 키 소유자의 구성원 정보 조회', () => {
  it('x-flow-api-key 헤더로 GET https://api.flow.team/user/employees/me를 부르고 이름·소속·이메일을 돌려준다(캐시·쿠키·리디렉트 없이)', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        userId: 'me@example.test',
        fullname: '테스트 사용자',
        divisionName: '테스트 팀',
        email: 'me@example.test',
      }),
    });

    const result = await connect(server).getMe();

    expect(result).toEqual({
      ok: true,
      value: { userId: 'me@example.test', name: '테스트 사용자', division: '테스트 팀', email: 'me@example.test' },
    });
    expect(server.requests).toEqual([
      {
        method: 'GET',
        url: 'https://api.flow.team/user/employees/me',
        apiKey: 'fake-key-1',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        contentType: null,
        body: null,
      },
    ]);
  });

  it('구성원 정보가 data 바로 아래 객체에 들어 있어도 읽는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        employee: { userId: 'me@example.test', fullname: '테스트 사용자', divisionName: '테스트 팀', email: 'me@example.test' },
      }),
    });

    await expect(connect(server).getMe()).resolves.toEqual({
      ok: true,
      value: { userId: 'me@example.test', name: '테스트 사용자', division: '테스트 팀', email: 'me@example.test' },
    });
  });

  it('이름이나 이메일이 비어 있으면 사용자 ID로 대신하고, 소속은 빈 채로 둔다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ userId: 'me@example.test', fullname: '', email: null }) });

    await expect(connect(server).getMe()).resolves.toEqual({
      ok: true,
      value: { userId: 'me@example.test', name: 'me@example.test', division: '', email: 'me@example.test' },
    });
  });

  it('401이면 키가 거부됐다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 401, body: { response: { success: false, code: 401, message: 'error' } } });

    await expect(connect(server).getMe()).resolves.toEqual({ ok: false, failure: { kind: 'unauthorized' } });
  });

  it('429면 한도에 걸렸다고 돌려주고, Retry-After의 초나 날짜를 기다릴 시간(밀리초)으로 바꾼다', async () => {
    const server = new FakeFlowServer();
    /** 2026-10-20 09:00:00 UTC. */
    const clock = new FakeClock(Date.UTC(2026, 9, 20, 9, 0, 0));
    server.replyNext(
      { status: 429, headers: { 'retry-after': '3' } },
      { status: 429, headers: { 'retry-after': 'Tue, 20 Oct 2026 09:00:45 GMT' } },
      { status: 429 },
    );
    /** 같은 키로 붙인 어댑터. */
    const flow = connect(server, 'fake-key-1', clock);

    await expect(flow.getMe()).resolves.toEqual({ ok: false, failure: { kind: 'rate-limited', retryAfterMs: 3_000 } });
    await expect(flow.getMe()).resolves.toEqual({ ok: false, failure: { kind: 'rate-limited', retryAfterMs: 45_000 } });
    await expect(flow.getMe()).resolves.toEqual({ ok: false, failure: { kind: 'rate-limited', retryAfterMs: null } });
  });

  it('연결이 끊겨 응답을 받지 못하면 연결 실패로 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ network: 'error' });

    await expect(connect(server).getMe()).resolves.toEqual({ ok: false, failure: { kind: 'network' } });
  });

  it('제한 시간(20초) 안에 응답이 오지 않으면 요청을 끊고 연결 실패로 돌려준다', async () => {
    const server = new FakeFlowServer();
    const clock = new FakeClock();
    server.replyNext({ network: 'hang' });
    /** 아직 끝나지 않은 요청. */
    const pending = connect(server, 'fake-key-1', clock).getMe();

    clock.advance(20_000);

    await expect(pending).resolves.toEqual({ ok: false, failure: { kind: 'network' } });
  });

  it('그 밖의 응답 코드는 코드를 담아 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 503 });

    await expect(connect(server).getMe()).resolves.toEqual({ ok: false, failure: { kind: 'http', status: 503 } });
  });

  it('성공 응답이라도 JSON이 아니거나 봉투나 사용자 ID가 없으면 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext(
      { status: 200, body: undefined },
      { status: 200, body: { userId: 'me@example.test' } },
      { status: 200, body: flowEnvelope({ fullname: '테스트 사용자' }) },
      { status: 200, body: flowEnvelope({ userId: '   ' }) },
    );
    /** 같은 키로 붙인 어댑터. */
    const flow = connect(server);

    for (let call = 0; call < 4; call += 1) {
      await expect(flow.getMe()).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
    }
  });

  it('헤더에 실을 수 없는 글자(공백, 줄바꿈, 한글)가 든 키는 보내지 않고 키가 거부됐다고 돌려준다', async () => {
    const server = new FakeFlowServer();

    for (const apiKey of ['fake key', 'fake-key\n', '가짜키', '']) {
      await expect(connect(server, apiKey).getMe()).resolves.toEqual({ ok: false, failure: { kind: 'unauthorized' } });
    }
    expect(server.requests).toEqual([]);
  });
});

describe('Flow 어댑터: 참여 Flow 프로젝트 목록 조회', () => {
  it('GET /user/projects/participants를 부르고 projectId·title·projectUrl을 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        projects: [
          { projectId: '101', title: '가짜 프로젝트 A', projectUrl: 'https://flow.example.test/p/101' },
          { projectId: 102, title: ' 가짜 프로젝트 B ', projectUrl: null },
        ],
      }),
    });

    const result = await connect(server).listParticipantProjects();

    expect(result).toEqual({
      ok: true,
      value: [
        { projectId: '101', title: '가짜 프로젝트 A', projectUrl: 'https://flow.example.test/p/101' },
        { projectId: '102', title: '가짜 프로젝트 B', projectUrl: null },
      ],
    });
    expect(server.requests.map(({ method, url, apiKey }) => ({ method, url, apiKey }))).toEqual([
      { method: 'GET', url: 'https://api.flow.team/user/projects/participants', apiKey: 'fake-key-1' },
    ]);
  });

  it('data가 배열 자체여도 읽고, projectId가 없는 항목은 건너뛴다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope([{ projectId: '7', title: '' }, { title: 'ID 없음' }]),
    });

    await expect(connect(server).listParticipantProjects()).resolves.toEqual({
      ok: true,
      value: [{ projectId: '7', title: '', projectUrl: null }],
    });
  });

  it('hasNext가 참이면 lastCursor를 cursor로 넘겨 다음 쪽을 이어 받는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext(
      {
        status: 200,
        body: flowEnvelope({ hasNext: true, lastCursor: 55, projects: [{ projectId: '1', title: '하나', projectUrl: '' }] }),
      },
      { status: 200, body: flowEnvelope({ hasNext: false, lastCursor: 56, projects: [{ projectId: '2', title: '둘' }] }) },
    );

    const result = await connect(server).listParticipantProjects();

    expect(result).toEqual({
      ok: true,
      value: [
        { projectId: '1', title: '하나', projectUrl: null },
        { projectId: '2', title: '둘', projectUrl: null },
      ],
    });
    expect(server.requests.map((request) => request.url)).toEqual([
      'https://api.flow.team/user/projects/participants',
      'https://api.flow.team/user/projects/participants?cursor=55',
    ]);
  });

  it('다음 쪽에서 실패하면 그 실패를 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ hasNext: true, lastCursor: 1, projects: [] }) }, { status: 401 });

    await expect(connect(server).listParticipantProjects()).resolves.toEqual({ ok: false, failure: { kind: 'unauthorized' } });
  });

  it('관련 없는 빈 배열이 앞에 있어도 projectId가 든 배열을 읽는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ tags: [], projects: [{ projectId: '5', title: '다섯' }] }) });

    await expect(connect(server).listParticipantProjects()).resolves.toEqual({
      ok: true,
      value: [{ projectId: '5', title: '다섯', projectUrl: null }],
    });
  });

  it('빈 배열이 여럿이라 어느 것이 목록인지 알 수 없으면 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ tags: [], projects: [] }) });

    await expect(connect(server).listParticipantProjects()).resolves.toEqual({
      ok: false,
      failure: { kind: 'unexpected-response' },
    });
  });

  it('프로젝트 목록을 찾을 수 없는 응답은 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ message: '목록 없음' }) });

    await expect(connect(server).listParticipantProjects()).resolves.toEqual({
      ok: false,
      failure: { kind: 'unexpected-response' },
    });
  });

  it('가짜 서버는 키 소유자의 참여 프로젝트로 답한다', async () => {
    const server = new FakeFlowServer();
    server.addAccount('fake-key-1', { userId: 'me@example.test', name: '나', division: '', email: 'me@example.test' });
    server.setProjects('fake-key-1', [{ projectId: '9', title: '가짜', projectUrl: 'https://flow.example.test/p/9' }]);

    await expect(connect(server).listParticipantProjects()).resolves.toEqual({
      ok: true,
      value: [{ projectId: '9', title: '가짜', projectUrl: 'https://flow.example.test/p/9' }],
    });
  });
});

describe('Flow 어댑터: 멘션 알림 목록 조회', () => {
  it('readYn 없이 GET /user/alarms?filters=MENTION&size=20을 부르고, 알림의 멘션 위치와 송신자·수신자·시각을 문자열로 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        alarms: {
          hasNext: false,
          lastCursor: '',
          alarms: [
            {
              alarmId: '9000000002',
              alarmType: null,
              mentionYn: 'Y',
              readYn: 'Y',
              projectId: 900001,
              postId: '90000011',
              remarkId: '900000021',
              replyId: '-1',
              receiverId: 'me@example.test',
              registerId: 'sender@example.test',
              registerName: ' 보낸 사람 ',
              registeredDateTime: '20261019093000',
            },
          ],
        },
      }),
    });

    const result = await connect(server).listMentionAlarms(null);

    expect(result).toEqual({
      ok: true,
      value: {
        alarms: [
          {
            alarmId: '9000000002',
            projectId: '900001',
            postId: '90000011',
            remarkId: '900000021',
            replyId: '-1',
            receiverId: 'me@example.test',
            registerId: 'sender@example.test',
            registerName: '보낸 사람',
            registeredDateTime: '20261019093000',
          },
        ],
        nextCursor: null,
      },
    });
    expect(server.requests.map((request) => [request.method, request.url])).toEqual([
      ['GET', 'https://api.flow.team/user/alarms?filters=MENTION&size=20'],
    ]);
  });

  it('cursor를 주면 그 쪽을 받고, hasNext가 참이면 lastCursor를 다음 커서로 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ alarms: { hasNext: true, lastCursor: 40, alarms: [] } }) });

    const result = await connect(server).listMentionAlarms('20');

    expect(result).toEqual({ ok: true, value: { alarms: [], nextCursor: '40' } });
    expect(server.requests[0]?.url).toBe('https://api.flow.team/user/alarms?filters=MENTION&size=20&cursor=20');
  });

  it('alarmId가 없는 항목은 건너뛰고, 알림 배열을 찾을 수 없는 응답은 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext(
      { status: 200, body: flowEnvelope({ alarms: { hasNext: false, alarms: [{ postId: '1' }, { alarmId: 7 }] } }) },
      { status: 200, body: flowEnvelope({ hasNext: false }) },
    );
    const api = connect(server);

    await expect(api.listMentionAlarms(null)).resolves.toMatchObject({ ok: true, value: { alarms: [{ alarmId: '7' }] } });
    await expect(api.listMentionAlarms(null)).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
  });

  it('401이면 키가 거부됐다고 돌려준다', async () => {
    const server = new FakeFlowServer();

    await expect(connect(server).listMentionAlarms(null)).resolves.toEqual({ ok: false, failure: { kind: 'unauthorized' } });
  });
});

/** 쓴 사람·시각·시스템 댓글 종류·첨부가 없는 대댓글의 나머지 값. */
const NO_AUTHORSHIP = { registerId: '', registerName: '', registeredDateTime: '', systemCode: '', attachments: [] };

/** 게시물 본문 `content`의 JSON 문자열. 실호출에서 본 컴포넌트 모양(`COMPS`·`COMP_TYPE`·`COMP_DETAIL`)을 따른다. */
function postContent(...components: unknown[]): string {
  return JSON.stringify({ COMPS: components });
}

describe('Flow 어댑터: 게시물 조회', () => {
  it('GET /user/posts/{postId}를 부르고, 본문 JSON의 TEXT 컴포넌트에서 CONTENTS와 MENTIONS를 꺼낸다(이미지 등은 건너뜀)', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        projectId: '900001',
        postId: '90000011',
        title: '가짜 제목',
        contentJsonYn: 'Y',
        content: postContent(
          {
            COMP_TYPE: 'TEXT',
            COMP_DETAIL: { CONTENTS: '@[테스트 사용자](me@example.test) 확인 부탁', MENTIONS: ['me@example.test'], HASHTAGS: [] },
          },
          { COMP_TYPE: 'IMAGE', COMP_DETAIL: { FILE_NM: 'fake.png' } },
          { COMP_TYPE: 'TEXT', COMP_DETAIL: { CONTENTS: '둘째 문단' } },
        ),
        outContent: '테스트 사용자 확인 부탁',
        connectUrl: 'https://fake.flow.test/post/90000011',
      }),
    });

    const result = await connect(server).getPost('90000011');

    expect(result).toEqual({
      ok: true,
      value: {
        postId: '90000011',
        title: '가짜 제목',
        connectUrl: 'https://fake.flow.test/post/90000011',
        registerId: '',
        registerName: '',
        registeredDateTime: '',
        textComponents: [
          { contents: '@[테스트 사용자](me@example.test) 확인 부탁', mentions: ['me@example.test'] },
          { contents: '둘째 문단', mentions: [] },
        ],
        attachments: [],
        images: [{ name: 'fake.png', url: '' }],
      },
    });
    expect(server.requests.map(({ method, url }) => [method, url])).toEqual([['GET', 'https://api.flow.team/user/posts/90000011']]);
  });

  it('본문이 JSON이 아니면(contentJsonYn이 Y가 아님) 본문 전체를 글 조각 하나로 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({ postId: 5, contentJsonYn: 'N', content: '@[테스트 사용자](me@example.test) 평문 본문' }),
    });

    await expect(connect(server).getPost('5')).resolves.toEqual({
      ok: true,
      value: {
        postId: '5',
        title: '',
        connectUrl: null,
        registerId: '',
        registerName: '',
        registeredDateTime: '',
        textComponents: [{ contents: '@[테스트 사용자](me@example.test) 평문 본문', mentions: [] }],
        attachments: [],
      },
    });
  });

  it('본문이 JSON이라면서 읽을 수 없으면 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext(
      { status: 200, body: flowEnvelope({ postId: '5', contentJsonYn: 'Y', content: '{깨진 JSON' }) },
      { status: 200, body: flowEnvelope({ postId: '5', contentJsonYn: 'Y', content: JSON.stringify({ NOT_COMPS: [] }) }) },
    );
    const api = connect(server);

    await expect(api.getPost('5')).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
    await expect(api.getPost('5')).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
  });

  it('지워졌거나(404) 권한이 없으면(403) 응답 코드를 담아 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 404 }, { status: 403 });
    const api = connect(server);

    await expect(api.getPost('5')).resolves.toEqual({ ok: false, failure: { kind: 'http', status: 404 } });
    await expect(api.getPost('5')).resolves.toEqual({ ok: false, failure: { kind: 'http', status: 403 } });
  });

  it('ID는 경로에 넣을 수 있게 인코딩한다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 404 });

    await connect(server).getPost('a/b');

    expect(server.requests[0]?.url).toBe('https://api.flow.team/user/posts/a%2Fb');
  });
});

describe('Flow 어댑터: 댓글·대댓글 조회', () => {
  it('GET /user/comments/{postId}?replyYn=Y로 댓글과 처음 대댓글을 받고, 대댓글이 더 있는지(replyHasNext)를 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        hasNext: true,
        lastCursor: 6,
        comments: [
          {
            projectId: '900001',
            postId: '90000011',
            commentId: '900000021',
            contents: '@[테스트 사용자](me@example.test) 질문',
            registerId: 'sender@example.test',
            registeredDateTime: '20261020085900',
            systemCode: '',
            replies: [
              {
                replyId: 9000081,
                parentCommentId: '900000021',
                contents: '대댓글',
                registerId: 'me@example.test',
                registeredDateTime: 20261020090100,
                systemCode: null,
              },
            ],
            replyHasNext: true,
          },
          { commentId: 900000022, contents: '시스템 댓글', registerId: 'me@example.test', systemCode: 'A00^^', replies: [], replyHasNext: false },
          { contents: 'ID 없음' },
        ],
      }),
    });

    const result = await connect(server).listComments('90000011', null);

    expect(result).toEqual({
      ok: true,
      value: {
        comments: [
          {
            commentId: '900000021',
            contents: '@[테스트 사용자](me@example.test) 질문',
            registerId: 'sender@example.test',
            registerName: '',
            registeredDateTime: '20261020085900',
            systemCode: '',
            attachments: [],
            replies: [
              {
                replyId: '9000081',
                contents: '대댓글',
                registerId: 'me@example.test',
                registerName: '',
                registeredDateTime: '20261020090100',
                systemCode: '',
                attachments: [],
              },
            ],
            replyHasNext: true,
          },
          {
            commentId: '900000022',
            contents: '시스템 댓글',
            registerId: 'me@example.test',
            registerName: '',
            registeredDateTime: '',
            systemCode: 'A00^^',
            attachments: [],
            replies: [],
            replyHasNext: false,
          },
        ],
        nextCursor: '6',
      },
    });
    expect(server.requests.map(({ method, url }) => [method, url])).toEqual([
      ['GET', 'https://api.flow.team/user/comments/90000011?replyYn=Y'],
    ]);
  });

  it('cursor를 주면 그 쪽을 받고, hasNext가 거짓이면 다음 커서가 없다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ hasNext: false, lastCursor: 0, comments: [] }) });

    await expect(connect(server).listComments('90000011', '6')).resolves.toEqual({ ok: true, value: { comments: [], nextCursor: null } });
    expect(server.requests[0]?.url).toBe('https://api.flow.team/user/comments/90000011?replyYn=Y&cursor=6');
  });

  it('댓글 배열이 없는 응답은 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ hasNext: false }) });

    await expect(connect(server).listComments('1', null)).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
  });

  it('GET /user/comments/{postId}/replies/{commentId}로 대댓글 한 쪽을 받고, 다음 쪽 커서를 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        hasNext: true,
        lastCursor: 20,
        replies: [
          {
            replyId: '9000090',
            parentCommentId: '900000021',
            contents: '열한째 대댓글',
            registerId: 'me@example.test',
            registeredDateTime: '20261020090500',
            systemCode: '',
          },
          { replyId: 9000091, contents: '@[테스트 사용자](me@example.test) 열두째' },
        ],
      }),
    });

    const result = await connect(server).listReplies('90000011', '900000021', '10');

    expect(result).toEqual({
      ok: true,
      value: {
        replies: [
          {
            replyId: '9000090',
            contents: '열한째 대댓글',
            registerId: 'me@example.test',
            registerName: '',
            registeredDateTime: '20261020090500',
            systemCode: '',
            attachments: [],
          },
          {
            replyId: '9000091',
            contents: '@[테스트 사용자](me@example.test) 열두째',
            registerId: '',
            registerName: '',
            registeredDateTime: '',
            systemCode: '',
            attachments: [],
          },
        ],
        nextCursor: '20',
      },
    });
    expect(server.requests.map(({ method, url }) => [method, url])).toEqual([
      ['GET', 'https://api.flow.team/user/comments/90000011/replies/900000021?cursor=10'],
    ]);
  });

  it('대댓글 목록이 다른 이름의 배열로 와도 replyId가 든 배열을 읽는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ hasNext: false, items: [{ replyId: '1', contents: '하나' }] }) });

    await expect(connect(server).listReplies('9', '8', null)).resolves.toEqual({
      ok: true,
      value: { replies: [{ replyId: '1', contents: '하나', ...NO_AUTHORSHIP }], nextCursor: null },
    });
    expect(server.requests[0]?.url).toBe('https://api.flow.team/user/comments/9/replies/8');
  });

  it('대댓글 목록이 알림 목록처럼 한 겹 더 감싸여 와도 읽고, 그 안의 커서를 쓴다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({ replies: { hasNext: true, lastCursor: 30, replies: [{ replyId: '1', contents: '하나' }] } }),
    });

    await expect(connect(server).listReplies('9', '8', '20')).resolves.toEqual({
      ok: true,
      value: { replies: [{ replyId: '1', contents: '하나', ...NO_AUTHORSHIP }], nextCursor: '30' },
    });
  });
});

describe('Flow 어댑터: 글에 붙은 이미지', () => {
  it('게시물 본문의 IMAGE 컴포넌트에서 이름과 ATCH_URL을 문서 순서대로 읽고, FILE_DOWN_URL은 쓰지 않는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        postId: '90000011',
        contentJsonYn: 'Y',
        content: postContent(
          { COMP_TYPE: 'IMAGE', COMP_DETAIL: { ATCH_SRNO: '999999045', FILE_NM: '화면.png', ATCH_URL: 'https://flow.team/fake/atch-1', FILE_DOWN_URL: 'https://flow.team/fake/down-1' } },
          { COMP_TYPE: 'TEXT', COMP_DETAIL: { CONTENTS: '본문', MENTIONS: [] } },
          // 이름이 없거나 주소가 없어도 본문의 이미지라는 것은 알 수 있다.
          { COMP_TYPE: 'IMAGE', COMP_DETAIL: { ATCH_URL: 'https://flow.team/fake/atch-2' } },
          { COMP_TYPE: 'IMAGE', COMP_DETAIL: { FILE_NM: '주소 없음.jpg', FILE_DOWN_URL: 'https://flow.team/fake/down-3' } },
          { COMP_TYPE: 'IMAGE', COMP_DETAIL: {} },
        ),
        imageAttachments: [{ ORCP_FILE_NM: '화면.png', ATCH_URL: 'https://flow.team/fake/atch-1' }],
      }),
    });

    const result = await connect(server).getPost('90000011');

    expect(result).toMatchObject({
      ok: true,
      value: {
        attachments: [],
        images: [
          { id: '999999045', name: '화면.png', url: 'https://flow.team/fake/atch-1' },
          { name: '', url: 'https://flow.team/fake/atch-2' },
          { name: '주소 없음.jpg', url: '' },
        ],
      },
    });
  });

  it('댓글과 대댓글은 이름이 PNG·JPEG·GIF·WebP인 첨부의 이름과 attachUrl을 읽고, 첨부 이름에는 지금처럼 모두 남긴다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        hasNext: false,
        comments: [
          {
            commentId: '900000021',
            contents: '이 화면이요',
            systemCode: 'S20',
            attachments: [
              { attachId: '1', fileName: '화면.PNG', attachUrl: 'https://flow.team/fake/atch-1' },
              { attachId: '2', fileName: '오류.log', attachUrl: 'https://flow.team/fake/atch-2' },
              { attachId: '3', fileName: '벡터.svg', attachUrl: 'https://flow.team/fake/atch-3' },
              { attachId: 4, fileName: '사진.jpeg' },
            ],
            replies: [
              { replyId: '900000022', contents: '하나 더', attachments: [{ attachId: '5', fileName: '움짤.gif', attachUrl: 'https://flow.team/fake/atch-5' }] },
              { replyId: '900000023', contents: '로그만', attachments: [{ attachId: '6', fileName: '서버.log', attachUrl: 'https://flow.team/fake/atch-6' }] },
            ],
          },
        ],
      }),
    });

    const result = await connect(server).listComments('90000011', null);

    if (!result.ok) throw new Error('댓글을 읽지 못했습니다.');
    /** 읽은 댓글. */
    const [comment] = result.value.comments;
    expect(comment!.attachments).toEqual(['화면.PNG', '오류.log', '벡터.svg', '사진.jpeg']);
    expect(comment!.images).toEqual([
      { id: '1', name: '화면.PNG', url: 'https://flow.team/fake/atch-1' },
      { id: '4', name: '사진.jpeg', url: '' },
    ]);
    expect(comment!.replies[0]!.images).toEqual([{ id: '5', name: '움짤.gif', url: 'https://flow.team/fake/atch-5' }]);
    expect(comment!.replies[1]).not.toHaveProperty('images');
  });

  it('대댓글 목록 API의 대댓글에서도 이미지 첨부를 읽는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        replies: [{ replyId: '900000022', contents: '', attachments: [{ attachId: '1', fileName: '화면.webp', attachUrl: 'https://flow.team/fake/atch-1' }] }],
      }),
    });

    const result = await connect(server).listReplies('90000011', '900000021', null);

    expect(result).toMatchObject({ ok: true, value: { replies: [{ images: [{ id: '1', name: '화면.webp', url: 'https://flow.team/fake/atch-1' }] }] } });
  });
});

describe('Flow 어댑터: 맥락에 쓰는 작성자와 첨부', () => {
  it('게시물의 작성자 ID·이름·시각과 첨부 파일 이름을 읽고, 이미지 첨부와 IMAGE 컴포넌트는 첨부 이름에 넣지 않는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        postId: '90000011',
        title: '가짜 제목',
        registerId: 'sender@example.test',
        registerName: '보낸 사람',
        registeredDateTime: '20261020085000',
        contentJsonYn: 'Y',
        content: postContent(
          { COMP_TYPE: 'TEXT', COMP_DETAIL: { CONTENTS: '본문', MENTIONS: [] } },
          { COMP_TYPE: 'IMAGE', COMP_DETAIL: { FILE_NM: '화면.png' } },
          { COMP_TYPE: 'FILE', COMP_DETAIL: { FILE_NM: '설계서.pdf' } },
        ),
        attachments: [{ ORCP_FILE_NM: '설계서.pdf' }, { fileName: '로그.txt' }, { FILE_NM: '' }],
        imageAttachments: [{ ORCP_FILE_NM: '화면.png' }],
      }),
    });

    await expect(connect(server).getPost('90000011')).resolves.toEqual({
      ok: true,
      value: {
        postId: '90000011',
        title: '가짜 제목',
        connectUrl: null,
        registerId: 'sender@example.test',
        registerName: '보낸 사람',
        registeredDateTime: '20261020085000',
        textComponents: [{ contents: '본문', mentions: [] }],
        attachments: ['설계서.pdf', '로그.txt'],
        images: [{ name: '화면.png', url: '' }],
      },
    });
  });

  it('댓글과 대댓글의 작성자 이름과 첨부 파일 이름을 읽는다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({
      status: 200,
      body: flowEnvelope({
        hasNext: false,
        comments: [
          {
            commentId: '900000021',
            contents: '질문',
            registerId: 'sender@example.test',
            registerName: '보낸 사람',
            attachments: [{ attachId: '1', fileName: '오류.log' }],
            replies: [{ replyId: '9000081', contents: '대댓글', registerName: '다른 사람', attachments: [{ fileName: '표.xlsx' }] }],
            replyHasNext: false,
          },
        ],
      }),
    });

    /** 받은 댓글 한 쪽. */
    const result = await connect(server).listComments('90000011', null);

    expect(result.ok && result.value.comments[0]).toMatchObject({
      registerName: '보낸 사람',
      attachments: ['오류.log'],
      replies: [{ registerName: '다른 사람', attachments: ['표.xlsx'] }],
    });
  });
});

describe('Flow 어댑터: 게시(댓글·대댓글 쓰기)', () => {
  it('본문 묶음의 게시는 POST /user/comments/{postId}에 게시 본문을 contents JSON으로 보내고, 만든 댓글의 commentId를 돌려준다(캐시·쿠키·리디렉트 없이)', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ projectId: '900001', postId: '90000011', commentId: 900000031 }) });

    /** 게시 본문. 받는 사람 표기와 줄바꿈이 그대로 들어 있다. */
    const body = '@[보낸 사람](sender@example.test) 재시도는 5번입니다.\n\n간격은 2초입니다.';
    const result = await connect(server).createComment('90000011', body);

    expect(result).toEqual({ ok: true, value: { commentId: '900000031' } });
    expect(server.requests).toEqual([
      {
        method: 'POST',
        url: 'https://api.flow.team/user/comments/90000011',
        apiKey: 'fake-key-1',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        contentType: 'application/json',
        body: JSON.stringify({ contents: body }),
      },
    ]);
  });

  it('댓글 스레드 묶음의 게시는 POST /user/comments/{postId}/replies/{remarkId}로 보내고, 부모 댓글과 만든 대댓글의 ID를 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.replyNext({ status: 200, body: flowEnvelope({ projectId: '900001', postId: '90000011', commentId: '700', replyId: '9000081' }) });

    const result = await connect(server).createReply('90000011', '700', '답입니다.');

    expect(result).toEqual({ ok: true, value: { commentId: '700', replyId: '9000081' } });
    expect(server.requests.map(({ method, url, body }) => [method, url, body])).toEqual([
      ['POST', 'https://api.flow.team/user/comments/90000011/replies/700', JSON.stringify({ contents: '답입니다.' })],
    ]);
  });

  it('실패 응답은 응답 코드대로 돌려주고, 만든 글의 ID가 없는 성공 응답은 응답 모양이 다르다고 돌려준다', async () => {
    const server = new FakeFlowServer();
    server.addAccount('fake-key-1', { userId: 'me@example.test', name: '테스트 사용자', division: '', email: 'me@example.test' });
    server.replyNext(
      { status: 403, body: { response: { success: false, code: 403, message: 'error', error: { code: 'FORBIDDEN_ERROR', message: '' } } } },
      { status: 401 },
      { status: 200, body: flowEnvelope({ projectId: '900001', postId: '90000011' }) },
      { status: 200, body: flowEnvelope({ projectId: '900001', postId: '90000011', commentId: '700' }) },
    );
    /** 가짜 서버에 붙인 Flow 어댑터. */
    const api = connect(server);

    await expect(api.createComment('90000011', '답')).resolves.toEqual({ ok: false, failure: { kind: 'http', status: 403 } });
    await expect(api.createComment('90000011', '답')).resolves.toEqual({ ok: false, failure: { kind: 'unauthorized' } });
    await expect(api.createComment('90000011', '답')).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
    await expect(api.createReply('90000011', '700', '답')).resolves.toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
  });
});

it('담당 업무 목록의 잘못된 다음 쪽 정보를 완료한 조회로 해석하지 않는다', async () => {
  /** 성공 봉투지만 다음 커서가 빠진 응답. */
  const server = new FakeFlowServer();
  server.replyNext({ status: 200, body: flowEnvelope({ alarms: { alarms: [], hasNext: true } }) });
  expect(await connect(server).listWorkerAlarms(null)).toEqual({ ok: false, failure: { kind: 'unexpected-response' } });
});

it('실제 상세 응답 구조에서 업무 ID와 담당자, 완료 범주를 읽고 누락은 미확인으로 유지한다', async () => {
  /** 관측한 TASK_COLUMN_REC 구조의 값만 가린 응답. */
  const server = new FakeFlowServer();
  server.replyNext({ status: 200, body: flowEnvelope({ postId: 'post-id', content: '본문', tasks: [
    { TASK_SRNO: 'task-id', WORKER_REC: [{ WORKER_ID: 'me@example.test' }, { WORKER_ID: 'other@example.test' }],
      STTS: '0', PROGRESS: '100', TASK_COLUMN_REC: [{ DEFAULT_COLUMN_TYPE: 'STATUS', COLUMN_DATA_REC: [{ OPTION_CATEGORY: '2' }] },
        { DEFAULT_COLUMN_TYPE: 'WORKER_ID', COLUMN_DATA_REC: [{ CUSTOM_COLUMN_DATA: 'me@example.test', USER_NM: '테스트 사용자' },
          { CUSTOM_COLUMN_DATA: 'other@example.test', USER_NM: '다른 사람' }] }] },
    { TASK_SRNO: 'missing-workers' },
    { TASK_SRNO: 'empty-workers', WORKER_REC: [] },
  ] }) });
  expect(await connect(server).getPost('post-id')).toMatchObject({ ok: true, value: { postId: 'post-id', tasks: [
    { taskId: 'task-id', workerIds: ['me@example.test', 'other@example.test'], completion: 'completed',
      workerNames: [{ userId: 'me@example.test', name: '테스트 사용자' }, { userId: 'other@example.test', name: '다른 사람' }] },
    { taskId: 'missing-workers', workerIds: null, completion: 'unknown' },
    { taskId: 'empty-workers', workerIds: [], completion: 'unknown' },
  ] } });
});


it('마스킹한 실제 상세 응답을 담당 업무 구조로 읽는다', async () => {
  /** 2026-10-29 읽기 전용 실응답의 최소 투영본. */
  const server = new FakeFlowServer();
  server.replyNext({ status: 200, body: flowEnvelope(assignmentPost) });
  expect(await connect(server).getPost(assignmentPost.postId)).toMatchObject({ ok: true, value: {
    postId: assignmentPost.postId,
    tasks: [{ taskId: 'id-23', workerIds: ['id-4', 'id-5', 'id-1'], completion: 'completed',
      workerNames: ['id-4', 'id-5', 'id-1'].map((userId) => ({ userId, name: '[redacted]' })) }],
  } });
});

describe('Flow 어댑터: 마스킹한 실응답의 최근 담당 업무 조회', () => {
  it('실제 WORKER 알림 첫 쪽의 숫자 커서를 다음 쪽 커서로 읽고, 같은 게시물의 알림 여럿을 Flow가 준 순서대로 돌려준다(읽음 상태는 보내지 않음)', async () => {
    const server = new FakeFlowServer();
    // 2026-10-29 실응답 첫 쪽에서 사례 게시물의 알림만 남긴 투영본이다. 투영본에 없던 projectId만 별칭으로 채웠다.
    server.replyNext({ status: 200, body: workerAlarms }, { status: 200, body: workerAlarms });
    const api = connect(server);

    /** 첫 쪽. */
    const first = await api.listWorkerAlarms(null);
    await api.listWorkerAlarms('20');

    expect(first).toMatchObject({ ok: true, value: { nextCursor: '20' } });
    expect(first.ok && first.value.alarms.map(({ alarmId, postId, remarkId, replyId, registeredDateTime }) => [alarmId, postId, remarkId, replyId, registeredDateTime])).toEqual([
      ['id-13', 'id-14', 'id-15', '-1', '20261029122120'],
      ['id-16', 'id-14', 'id-17', 'id-18', '20261029122115'],
      ['id-19', 'id-14', 'id-17', '-1', '20261029120234'],
      ['id-21', 'id-14', 'id-22', 'id-23', '20261029105140'],
      ['id-24', 'id-14', 'id-25', '-1', '20261029102448'],
    ]);
    expect(server.requests.map((request) => request.url)).toEqual([
      'https://api.flow.team/user/alarms?filters=WORKER&size=20',
      'https://api.flow.team/user/alarms?filters=WORKER&size=20&cursor=20',
    ]);
  });

  it('내가 유일한 담당자인 요청 상태 업무의 실제 상세를 업무 ID·담당자·요청 상태와 작성자·시각으로 읽는다', async () => {
    const server = new FakeFlowServer();
    // 2026-10-29 사례 C 상세의 투영본이다. 상태 범주(`0`)와 담당자를 기존 상세 사례의 컬럼 구조로 옮겼다.
    server.replyNext({ status: 200, body: flowEnvelope(assignmentActivePost) });

    expect(await connect(server).getPost(assignmentActivePost.postId)).toMatchObject({ ok: true, value: {
      postId: 'id-5',
      registerId: 'id-6',
      registeredDateTime: '20261028151848',
      editedDateTime: '20261028151907',
      tasks: [{ taskId: 'id-18', workerIds: ['id-1'], completion: 'active', workerNames: [{ userId: 'id-1', name: '[redacted]' }] }],
    } });
  });
});
