import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REGENERATION_TEXT_MAX_LENGTH,
  type AppEvent,
  type AppSnapshot,
  type BundleSnapshot,
  type DiagnosisSnapshot,
  type ManualCheckRowSnapshot,
  type ManualCheckSnapshot,
  type PostStopSnapshot,
  type ReviewSnapshot,
} from '../../shared/ipc';
import { BundleSections, DiscardEditConfirm, DirectiveForm, RequirementEditor, ThreadList, ToastStack } from './BundleDetail';
import { DiagnosisFooter, DiagnosisHead, DiagnosisTabPanel, EvidenceItems, ExportedPath, ReadyFooterView, RediagnosisForm, RediagnosisNotice } from './DiagnosisDetail';
import { DraftsSection } from './DraftsSection';
import { ManualCheckModal } from './ManualCheck';
import { PopoverContent, queueKeyTarget } from './PopoverView';
import { PopoverMenu, menuKeyAction } from './PopoverMenu';
import { ReviewContent } from './ReviewView';
import { completedToastText } from './diagnosis-text';
import { completedBundleText } from './review-text';
import { exportToastOf, itemAfter, queueItems, resolveSelection, useReviewActions, type ReviewActions } from './useReview';
import { UNSUPPORTED_REPRODUCTION } from './reproduction-fixtures';

/** 창마다 처음 영역 펼침 상태. */
const SECTIONS: ReviewSnapshot['sections'] = {
  compact: { original: true, requirement: true, draft: true, evidence: false, repository: false, progress: true },
  expanded: { original: true, requirement: true, draft: true, evidence: true, repository: true, progress: true },
};

/** 진단 바닥 줄의 [완료]와 [되돌리기]를 보지 않는 시험에 넘기는 값. */
const NO_FINISH = { onComplete: () => {}, onRestore: () => {} };

/** 상세 영역의 [게시]를 보지 않는 시험에 넘기는 값. */
const NO_POST = { regeneratePane: { pane: null, open: () => {}, close: () => {} }, onPost: () => {} };

/** 가짜 멘션 묶음. 실제 사람이나 글이 아니다. 기본은 멘션 두 건이 든 저장소 확인 필요 댓글 스레드 묶음이다. */
function bundle(id: number, overrides: Partial<BundleSnapshot> = {}): BundleSnapshot {
  return {
    id,
    status: 'repo-check-needed',
    group: 'awaiting-review',
    place: 'thread',
    projectTitle: '가짜 프로젝트',
    postTitle: `가짜 게시물 ${id}`,
    mentions: [
      {
        senderName: '보낸 사람',
        place: 'comment',
        at: Date.UTC(2026, 9, 19, 23, 50),
        text: [
          { text: '@테스트 사용자', mention: true },
          { text: ' 첫 질문입니다', mention: false },
        ],
        edited: false,
      },
      {
        senderName: '다른 사람',
        place: 'reply',
        at: Date.UTC(2026, 9, 19, 23, 51),
        text: [{ text: '둘째 질문입니다', mention: false }],
        edited: false,
      },
    ],
    senderNames: ['보낸 사람', '다른 사람'],
    newMentionCount: 0,
    directives: [],
    lastMentionAt: Date.UTC(2026, 9, 19, 23, 51),
    processedAt: null,
    canRestore: false,
    canOpenInFlow: true,
    thread: [],
    draft: null,
    run: null,
    generation: null,
    failure: null,
    repoCheck: null,
    posting: null,
    postFailure: null,
    quitDuringCountdown: false,
    changes: { newWritingCount: 0, edited: false, goneMentionCount: 0 },
    manual: false,
    canExport: false,
    exporting: false,
    ...overrides,
  };
}

/** 이미 답함 묶음. */
const ANSWERED = bundle(3, {
  status: 'already-answered',
  group: 'processed',
  place: 'post',
  senderNames: ['세번째 사람'],
  mentions: [{ senderName: '세번째 사람', place: 'post', at: Date.UTC(2026, 9, 19, 23, 40), text: [{ text: '본문 질문', mention: false }], edited: false }],
  processedAt: Date.UTC(2026, 9, 20, 0, 0),
  canRestore: true,
});

/** 가짜 앱 상태 스냅숏. 감지를 시작한 뒤다. */
function snapshot(bundles: BundleSnapshot[], overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    appName: 'Stardraft',
    version: '0.0.0-test',
    platform: 'darwin',
    flowAccount: { account: null, keyCheck: { status: 'idle' } },
    sentry: { connected: false, organizations: [], tokenCheck: { status: 'idle' }, tokenProblem: null },
    sentryProjects: { reproductionSupported: false, projects: [], candidates: { status: 'idle' } },
    reproduction: UNSUPPORTED_REPRODUCTION,
    globalProblem: null,
    agentConnections: [
      {
        agent: 'claude-code',
        progress: { status: 'connected' },
        cliFound: true,
        details: {
          cliPath: null,
          cliCommand: 'claude',
          updateCommand: 'claude update',
          version: null,
          requiredVersion: '0.0.0',
          authMethod: null,
          pathSource: null,
          searchedDirs: [],
          errorOutput: null,
        },
      },
    ],
    agentPreferences: { connectedAgents: [], defaultAgent: null, models: {} },
    repoMappings: { mappings: [], waiting: [], projects: { status: 'idle' } },
    onboarding: {
      detectionStarted: true,
      requirements: { agent: 'done' },
      ready: true,
      hasDetectionTarget: true,
      flowConnected: true,
      sentryConnected: false,
      start: { status: 'idle' },
    },
    launchAtLogin: true,
    editor: { choice: null, installed: [], picker: null },
    review: { bundles, diagnoses: [], sections: SECTIONS, repoPicker: null },
    unsentDirectives: { bundle: {}, diagnosis: {} },
    manualCheck: { canOpen: true, sheet: null },
    draftSettings: { extraInstructions: '', defaultSecretPatterns: ['.env'], extraSecretPatterns: [] },
    parallelWork: { count: 1, running: 0 },
    reportFolder: { path: '/가짜/문서/Stardraft/Reports/Sentry', isDefault: true },
    draftFolder: { path: '/가짜/문서/Stardraft/Reports/Flow', isDefault: true },
    update: { status: { kind: 'idle' }, justUpdated: null, restartConfirm: null, dismissedBanners: [] },
    ...overrides,
  };
}

/** 화면을 그린 HTML에서 태그를 지운 글자. 공백은 하나로 줄인다. */
function textOf(element: React.ReactElement): string {
  return renderToStaticMarkup(element)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
}

describe('작은 창: 멘션 묶음', () => {
  it('대기열 첫 묶음을 대기열 위치, 상태 태그, ⋯ 메뉴와 함께 보이고, 원문 영역에 묶인 멘션 전부를 시간순으로 보인다', () => {
    const text = textOf(<PopoverContent snapshot={snapshot([bundle(1), bundle(2), ANSWERED])} />);

    expect(text).toContain('1 / 2');
    expect(text).toContain('저장소 확인 필요');
    expect(text).not.toContain('펼쳐 보기');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([bundle(1)])} />)).toContain('aria-label="메뉴 열기"');
    expect(text).toContain('원문');
    expect(text).toContain('멘션 2건');
    expect(text.indexOf('@테스트 사용자 첫 질문입니다')).toBeLessThan(text.indexOf('둘째 질문입니다'));
    expect(text).toContain('가짜 게시물 1');
    expect(text).toContain('Flow에서 열기');
    expect(text).toContain('완료');
    expect(text).not.toContain('무시');
    expect(text).not.toContain('가짜 게시물 2');
    expect(text).not.toContain('검토할 항목이 없습니다');
  });

  it('저장소 영역은 처음에 접혀 있고, 펼침 상태를 따른다', () => {
    /** 저장소 영역에만 보이는 저장소 경로. */
    const path = '/fake/work/billing-api';
    /** 원문을 접고 저장소를 편 영역 펼침 상태. */
    const open = { ...SECTIONS, compact: { ...SECTIONS.compact, original: false, repository: true } };

    expect(textOf(<PopoverContent snapshot={snapshot([READY])} />)).not.toContain(path);
    expect(textOf(<PopoverContent snapshot={snapshot([READY], { review: { bundles: [READY], diagnoses: [], sections: open, repoPicker: null } })} />)).toContain(path);
    expect(textOf(<PopoverContent snapshot={snapshot([READY], { review: { bundles: [READY], diagnoses: [], sections: open, repoPicker: null } })} />)).not.toContain('첫 질문입니다');
  });

  it('맥락을 조회한 묶음은 원문 영역에 "스레드 보기"를 두고, 맥락이 없으면 두지 않는다', () => {
    /** 본문, 멘션인 머리 댓글, 앞선 대댓글이 든 스레드. */
    const thread: BundleSnapshot['thread'] = [
      { authorName: '글쓴이', place: 'post', at: null, text: [{ text: '게시물 본문', mention: false }], attachments: [], mention: false, change: null },
      { authorName: '보낸 사람', place: 'comment', at: null, text: [{ text: '첫 질문입니다', mention: false }], attachments: [], mention: true, change: null },
    ];

    expect(textOf(<PopoverContent snapshot={snapshot([bundle(1, { thread })])} />)).toContain('스레드 보기');
    expect(textOf(<PopoverContent snapshot={snapshot([bundle(1, { thread })])} />)).not.toContain('게시물 본문');
    expect(textOf(<PopoverContent snapshot={snapshot([bundle(1)])} />)).not.toContain('스레드 보기');
  });

  it('스레드 보기는 앞선 글과 멘션을 시간순으로 보이고, 멘션과 첨부 파일 이름을 표시한다', () => {
    const text = textOf(
      <ThreadList
        entries={[
          { authorName: '글쓴이', place: 'post', at: null, text: [{ text: '게시물 본문', mention: false }], attachments: ['설계서.pdf'], mention: false, change: null },
          {
            authorName: '보낸 사람',
            place: 'comment',
            at: Date.UTC(2026, 9, 19, 23, 50),
            text: [{ text: '@테스트 사용자', mention: true }, { text: ' 질문', mention: false }],
            attachments: [],
            mention: true,
            change: null,
          },
          { authorName: '', place: 'reply', at: null, text: [{ text: '앞선 대댓글', mention: false }], attachments: [], mention: false, change: null },
        ]}
      />,
    );

    expect(text.indexOf('게시물 본문')).toBeLessThan(text.indexOf('@테스트 사용자 질문'));
    expect(text.indexOf('@테스트 사용자 질문')).toBeLessThan(text.indexOf('앞선 대댓글'));
    expect(text).toContain('첨부 있음(설계서.pdf)');
    expect(text).toContain('보낸 사람 댓글');
    expect(text).toContain('멘션');
    expect(text).toContain('이름 없음 대댓글');
  });

  it('합쳐진 새 멘션이 있으면 "새 멘션 N건"을 보인다', () => {
    expect(textOf(<PopoverContent snapshot={snapshot([bundle(1, { newMentionCount: 1 })])} />)).toContain('새 멘션 1건');
  });

  it('알림을 눌러 연 묶음을 먼저 보인다. 처리됨 묶음이면 대기열 위치 대신 "처리한 묶음"과 [되돌리기]를 보인다', () => {
    const text = textOf(<PopoverContent snapshot={snapshot([bundle(1), ANSWERED])} initialBundleId={3} />);

    expect(text).toContain('처리한 묶음');
    expect(text).toContain('이미 답함');
    expect(text).toContain('본문 질문');
    expect(text).toContain('되돌리기');
  });

  it('열 주소가 없으면 "Flow에서 열기"를 보이지 않는다', () => {
    expect(textOf(<PopoverContent snapshot={snapshot([bundle(1, { canOpenInFlow: false })])} />)).not.toContain('Flow에서 열기');
  });

  it('처리되지 않은 묶음이 없으면 빈 화면을 보이고, 머리에 ⋯ 메뉴와 설정 아이콘을 둔다', () => {
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([ANSWERED])} />);

    expect(textOf(<PopoverContent snapshot={snapshot([ANSWERED])} />)).toContain('검토할 항목이 없습니다.');
    expect(html).toContain('aria-label="메뉴 열기"');
    expect(html).toContain('aria-label="설정 열기"');
    expect(html).not.toContain('>펼쳐 보기<');
  });
});

describe('작은 창 ⋯ 메뉴', () => {
  /** 열린 메뉴를 그린 HTML. */
  function openMenu(manualCheck: ManualCheckSnapshot, canExpand = true): string {
    return renderToStaticMarkup(<PopoverMenu manualCheck={manualCheck} canExpand={canExpand} onExpand={() => {}} defaultOpen />);
  }

  /** 메뉴 항목 버튼 태그와 이름. */
  function itemsOf(html: string): { tag: string; label: string }[] {
    return [...html.matchAll(/<button([^>]*role="menuitem"[^>]*)>([^<]*)<\/button>/g)].map((match) => ({ tag: match[1] ?? '', label: match[2] ?? '' }));
  }

  it('닫혀 있으면 항목 없이 열림 상태가 거짓인 트리거만 보인다', () => {
    const html = renderToStaticMarkup(<PopoverMenu manualCheck={{ canOpen: true, sheet: null }} canExpand onExpand={() => {}} />);

    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="menu"');
  });

  it('열면 "최근 멘션 확인"과 "펼쳐 보기"가 이 순서로 있고 둘 다 쓸 수 있다', () => {
    const items = itemsOf(openMenu({ canOpen: true, sheet: null }));

    expect(items.map((item) => item.label)).toEqual(['최근 멘션 확인', '펼쳐 보기']);
    expect(items.every((item) => !item.tag.includes('disabled'))).toBe(true);
  });

  it('감지를 시작하지 않았거나 키가 없어 열 수 없으면 "최근 멘션 확인"이 막히고 까닭이 보이며, "펼쳐 보기"는 그대로 쓸 수 있다', () => {
    const html = openMenu({ canOpen: false, sheet: null });
    const [check, expand] = itemsOf(html);

    expect(check?.tag).toContain('disabled');
    expect(expand?.tag).not.toContain('disabled');
    expect(textOf(<div dangerouslySetInnerHTML={{ __html: html }} />)).toContain('멘션 감지를 시작하고 Flow 키를 쓸 수 있을 때 열 수 있습니다.');
  });

  it('펼칠 묶음이 없으면 "펼쳐 보기" 항목을 두지 않는다', () => {
    expect(itemsOf(openMenu({ canOpen: true, sheet: null }, false)).map((item) => item.label)).toEqual(['최근 멘션 확인']);
  });

  it('키보드: ↓↑는 쓸 수 있는 항목만 돌고 끝에서 이어지며, Home·End는 처음과 끝으로 간다', () => {
    expect(menuKeyAction('ArrowDown', -1, [true, true])).toEqual({ kind: 'focus', index: 0 });
    expect(menuKeyAction('ArrowDown', 0, [true, true])).toEqual({ kind: 'focus', index: 1 });
    expect(menuKeyAction('ArrowDown', 1, [true, true])).toEqual({ kind: 'focus', index: 0 });
    expect(menuKeyAction('ArrowUp', 0, [true, true])).toEqual({ kind: 'focus', index: 1 });
    expect(menuKeyAction('ArrowDown', -1, [false, true])).toEqual({ kind: 'focus', index: 1 });
    expect(menuKeyAction('Home', 1, [true, true])).toEqual({ kind: 'focus', index: 0 });
    expect(menuKeyAction('End', 0, [true, true])).toEqual({ kind: 'focus', index: 1 });
  });

  it('키보드: Esc는 트리거로 포커스를 돌려주며 닫고, Tab은 포커스를 두고 닫으며, 다른 키는 무시한다', () => {
    expect(menuKeyAction('Escape', 0, [true, true])).toEqual({ kind: 'close', restoreFocus: true });
    expect(menuKeyAction('Tab', 0, [true, true])).toEqual({ kind: 'close', restoreFocus: false });
    expect(menuKeyAction('a', 0, [true, true])).toBeNull();
    expect(menuKeyAction('ArrowDown', -1, [false, false])).toBeNull();
  });
});

describe('작은 창 대기열 ← → 이동', () => {
  /** 초안 둘 뒤에 진단 하나가 선 대기열. */
  const QUEUE = [
    { kind: 'draft', id: 10 },
    { kind: 'draft', id: 11 },
    { kind: 'diagnosis', id: 3 },
  ] as const;
  /** 함께 누른 키 없이 화살표만 누른 상태. */
  const press = (key: string, overrides: Partial<Parameters<typeof queueKeyTarget>[0]> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, typing: false, ...overrides });

  it('←는 앞 항목, →는 다음 항목이고, 초안 뒤의 진단으로도 넘어간다', () => {
    expect(queueKeyTarget(press('ArrowLeft'), QUEUE, { kind: 'draft', id: 11 })).toEqual({ kind: 'draft', id: 10 });
    expect(queueKeyTarget(press('ArrowRight'), QUEUE, { kind: 'draft', id: 11 })).toEqual({ kind: 'diagnosis', id: 3 });
    expect(queueKeyTarget(press('ArrowLeft'), QUEUE, { kind: 'diagnosis', id: 3 })).toEqual({ kind: 'draft', id: 11 });
  });

  it('처음과 끝에서는 반대쪽으로 넘어가지 않고 멈춘다', () => {
    expect(queueKeyTarget(press('ArrowLeft'), QUEUE, { kind: 'draft', id: 10 })).toBeUndefined();
    expect(queueKeyTarget(press('ArrowRight'), QUEUE, { kind: 'diagnosis', id: 3 })).toBeUndefined();
  });

  it('처리한 묶음이나 완료한 진단처럼 대기열 밖 항목을 보고 있으면 넘기지 않는다', () => {
    expect(queueKeyTarget(press('ArrowRight'), QUEUE, { kind: 'draft', id: 99 })).toBeUndefined();
    expect(queueKeyTarget(press('ArrowLeft'), QUEUE, { kind: 'diagnosis', id: 99 })).toBeUndefined();
  });

  it('Cmd·Ctrl·Alt·Shift와 함께 누르거나 글을 입력하는 중이면 넘기지 않는다', () => {
    const middle = { kind: 'draft', id: 11 } as const;
    for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'] as const) {
      expect(queueKeyTarget(press('ArrowRight', { [modifier]: true }), QUEUE, middle)).toBeUndefined();
    }
    expect(queueKeyTarget(press('ArrowRight', { typing: true }), QUEUE, middle)).toBeUndefined();
  });

  it('화살표가 아닌 키는 무시한다', () => {
    expect(queueKeyTarget(press('ArrowDown'), QUEUE, { kind: 'draft', id: 11 })).toBeUndefined();
    expect(queueKeyTarget(press('Enter'), QUEUE, { kind: 'draft', id: 11 })).toBeUndefined();
  });
});

describe('작은 창: 앱 내 업데이트', () => {
  /** 업데이트 화면 상태. 주지 않은 것은 업데이트 직후도 아니고 확인 화면도 없다. */
  const updateState = (overrides: Partial<NonNullable<AppSnapshot['update']>>): AppSnapshot['update'] => ({
    status: { kind: 'idle' },
    justUpdated: null,
    restartConfirm: null,
    dismissedBanners: [],
    ...overrides,
  });

  it('설치 준비됨이면 맨 위 띠에 "새 버전 0.2.0이 준비됐습니다"와 [다시 시작] [변경 내역]을 묶음 위에 보인다', () => {
    const html = renderToStaticMarkup(
      <PopoverContent snapshot={snapshot([bundle(1)], { update: updateState({ status: { kind: 'ready', version: '0.2.0' } }) })} />,
    );
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

    expect(html).toContain('class="update-banner"');
    expect(text).toContain('새 버전 0.2.0이 준비됐습니다 다시 시작 변경 내역');
    expect(text.indexOf('새 버전 0.2.0이 준비됐습니다')).toBeLessThan(text.indexOf('1 / 1'));
  });

  it('띠 자리는 하나라 전역 문제가 있으면 전역 문제 띠만 보이고 업데이트 띠는 미룬다', () => {
    const html = renderToStaticMarkup(
      <PopoverContent
        snapshot={snapshot([bundle(1)], {
          globalProblem: { cause: 'flow-key', reason: 'rejected' },
          update: updateState({ status: { kind: 'ready', version: '0.2.0' } }),
        })}
      />,
    );

    expect(html).toContain('Flow가 키를 거부했습니다.');
    expect(html).not.toContain('새 버전 0.2.0이 준비됐습니다');
  });

  it('서명 검증 실패 띠를 닫았으면 띠를 보이지 않는다', () => {
    const text = textOf(
      <PopoverContent
        snapshot={snapshot([bundle(1)], {
          update: updateState({ status: { kind: 'signature-failed', version: '0.2.0' }, dismissedBanners: ['signature-failed:0.2.0'] }),
        })}
      />,
    );

    expect(text).not.toContain('서명이 맞지 않아');
  });

  it('macOS 다시 시작 확인 화면은 제목, 키체인 안내, "항상 허용"을 강조한 예시 화면, [다시 시작] [나중에]를 묶음 대신 보인다', () => {
    const html = renderToStaticMarkup(
      <PopoverContent
        snapshot={snapshot([bundle(1)], {
          update: updateState({ status: { kind: 'ready', version: '0.2.0' }, restartConfirm: '0.2.0' }),
        })}
      />,
    );
    const text = html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

    expect(text).toContain('0.2.0으로 다시 시작합니다');
    expect(text).toContain(
      "다시 켜지면 macOS가 'Stardraft Safe Storage' 사용을 묻습니다. Mac 로그인 암호를 넣고 '항상 허용'을 누르세요.",
    );
    expect(text).toContain("관리자 권한을 주는 창이 아닙니다. '허용'만 누르면 다음에 또 묻습니다.");
    expect(text).toContain('예시 화면 · 실제 창이 아닙니다');
    expect(html).toContain('class="example-frame"');
    expect(html).toMatch(/class="keychain-btn emphasized"[^>]*>항상 허용</);
    expect(text).toMatch(/다시 시작 나중에\s*$/);
    expect(text).not.toContain('새 버전 0.2.0이 준비됐습니다');
    expect(text).not.toContain('1 / 1');
    expect(text).not.toContain('다시 보지 않기');
  });
});

describe('펼친 창', () => {
  it('목록을 종류(초안)로 묶어 개수를 보이고, 행에 송신자·상태 태그를 보이며, 끝낸 항목이 있으면 맨 아래에 보관 안내를 한 줄 둔다', () => {
    const text = textOf(<ReviewContent snapshot={snapshot([bundle(1), bundle(2), ANSWERED])} />);

    expect(text).toContain('초안 3');
    // 상태별 묶음 머리는 없고 상태는 줄의 태그로만 보인다.
    expect(text).not.toContain('검토 대기');
    expect(text).not.toContain('처리됨 1');
    expect(text).toContain('보낸 사람, 다른 사람');
    expect(text).toContain('세번째 사람');
    expect(text).toContain('이미 답함');
    expect(text).toContain('끝낸 항목은 7일이 지나면 목록에서 사라집니다.');
    expect(text).not.toContain('처리한 지 7일이 지나면');
    expect(text).toContain('접어 보기');
  });

  it('끝낸 항목이 없으면 보관 안내를 보이지 않는다', () => {
    expect(textOf(<ReviewContent snapshot={snapshot([bundle(1), bundle(2)])} />)).not.toContain('끝낸 항목은');
  });

  it('보관 안내는 목록의 마지막 요소다', () => {
    /** 목록 마크업. */
    const markup = renderToStaticMarkup(<ReviewContent snapshot={snapshot([ANSWERED, bundle(1)])} />);
    /** 목록(`aside`)의 마지막 자식. */
    const list = markup.slice(markup.indexOf('<aside'), markup.indexOf('</aside>'));

    expect(list.lastIndexOf('list-note')).toBeGreaterThan(list.lastIndexOf('list-row'));
  });

  it('상세는 고른 묶음의 원문을 처음부터 펼쳐 보이고, 저장소 대기 묶음에는 이유 상자 대신 노란 바닥 줄이 있다', () => {
    const text = textOf(<ReviewContent snapshot={snapshot([bundle(1), bundle(2)])} initialBundleId={2} />);

    expect(text).toContain('가짜 게시물 2');
    expect(text).toContain('멘션 2건');
    expect(text).not.toContain('아직 이 묶음에 쓸 저장소를 정하지 않았습니다.');
    expect(text).toContain('이 프로젝트에 연결한 저장소가 없습니다.');
    expect(text).toContain('Flow에서 열기');
  });

  it('묶음이 하나도 없으면 빈 목록 안내를 보인다', () => {
    expect(textOf(<ReviewContent snapshot={snapshot([])} />)).toContain('검토할 항목이 없습니다.');
  });
});

/** 초안이 준비된 묶음. 문장 하나는 근거가 있고 하나는 없다. */
const READY = bundle(4, {
  status: 'ready',
  group: 'awaiting-review',
  draft: {
    requirement: { text: '실제 서비스에서 재시도를 몇 번 하는지 알고 싶다.', summary: '재시도 횟수' },
    paragraphs: [
      {
        sentences: [
          { text: '실제 서비스에서는 다섯 번까지 다시 시도합니다.', evidence: [1], developerTerms: [] },
          { text: '테스트 환경은 세 번으로 보입니다.', evidence: [], developerTerms: [] },
        ],
      },
      { sentences: [{ text: '설정을 바꾸면 다음 배포부터 적용됩니다.', evidence: [1, 2], developerTerms: [] }] },
    ],
    evidence: [
      {
        id: 1,
        explanation: '운영 설정에서 다시 시도하는 횟수를 5로 정해 둡니다.',
        repositoryName: 'billing-api',
        path: 'src/main/resources/application-prod.yml',
        startLine: 88,
        endLine: 88,
        located: true,
        developerTerms: [],
      },
      {
        id: 2,
        explanation: '배포할 때 설정을 새로 읽습니다.',
        repositoryName: 'billing-api',
        path: 'deploy/run.sh',
        startLine: 10,
        endLine: 14,
        located: true,
        developerTerms: [],
      },
    ],
    repositories: [
      { name: 'billing-api', path: '/fake/work/billing-api' },
      { name: 'billing-web', path: '/fake/work/billing-web' },
    ],
    mapping: 'unmapped',
    editorText: '실제 서비스에서는 다섯 번까지 다시 시도합니다. 테스트 환경은 세 번으로 보입니다.\n\n설정을 바꾸면 다음 배포부터 적용됩니다.',
    edited: false,
    canEdit: true,
    canRegenerate: true,
    repoUndetermined: false,
    recipients: [{ name: '보낸 사람' }, { name: '다른 사람' }],
    postBodyPrefixLength: 59,
    canPost: true,
  },
  run: { kind: 'draft', agent: 'claude-code', durationMs: 134_000, contextOmitted: true },
});

/** 실행 중인 생성 중 묶음. */
const GENERATING = bundle(5, {
  status: 'generating',
  group: 'generating',
  generation: { status: 'running', step: '파일 읽는 중: RetryConfig.kt', filesRead: 2 },
});

/** 시간 초과로 실패한 묶음. */
const FAILED = bundle(6, {
  status: 'failed',
  group: 'failed',
  failure: { reason: 'timed-out', detail: null, lastStep: '검색 중: retry', runKind: 'draft' },
  run: { kind: 'draft', agent: 'claude-code', durationMs: 600_000, contextOmitted: false },
});
/** 게시됨 묶음. 초안은 그대로 있지만 고치거나 다시 만들거나 게시할 수 없다. */
const POSTED: BundleSnapshot = {
  ...READY,
  id: 12,
  status: 'posted',
  group: 'posted',
  draft: { ...READY.draft!, canEdit: false, canRegenerate: false, canPost: false },
};

describe('작은 창: 초안 실행', () => {
  it('준비됨 묶음은 원문 → 에이전트가 이해한 요구 → 문장마다 근거 번호가 붙은 초안 순으로 보이고, 근거 없는 문장에는 "근거 없음"을, 머리에 실행 줄을 보인다', () => {
    const text = textOf(<PopoverContent snapshot={snapshot([READY])} />);

    expect(text).toContain('준비됨');
    expect(text).toContain('Claude Code · 2분 14초 · 맥락 일부 생략');
    expect(text.indexOf('원문')).toBeLessThan(text.indexOf('에이전트가 이해한 요구'));
    expect(text.indexOf('에이전트가 이해한 요구')).toBeLessThan(text.indexOf('실제 서비스에서 재시도를 몇 번 하는지 알고 싶다.'));
    expect(text.indexOf('실제 서비스에서 재시도를 몇 번 하는지 알고 싶다.')).toBeLessThan(text.indexOf('초안'));
    expect(text).toContain('실제 서비스에서는 다섯 번까지 다시 시도합니다. ①');
    expect(text).toContain('테스트 환경은 세 번으로 보입니다. 근거 없음');
    expect(text).toContain('설정을 바꾸면 다음 배포부터 적용됩니다. ① ②');
    expect(text).toContain('근거 2개');
    // 근거와 저장소는 처음에 접혀 있다.
    expect(text).not.toContain('운영 설정에서 다시 시도하는 횟수를 5로 정해 둡니다.');
    expect(text).not.toContain('/fake/work/billing-web');
  });

  it('근거를 펼치면 근거마다 자연어 설명과 "저장소 · 파일 · 줄" 위치를, 저장소를 펼치면 쓴 저장소를 보인다', () => {
    /** 근거와 저장소를 편 작은 창. */
    const sections = { ...SECTIONS, compact: { ...SECTIONS.compact, evidence: true, repository: true } };
    const text = textOf(<PopoverContent snapshot={snapshot([READY], { review: { bundles: [READY], diagnoses: [], sections, repoPicker: null } })} />);

    expect(text).toContain('① 운영 설정에서 다시 시도하는 횟수를 5로 정해 둡니다.');
    expect(text).toContain('billing-api · application-prod.yml · 88번째 줄');
    expect(text).toContain('② 배포할 때 설정을 새로 읽습니다.');
    expect(text).toContain('billing-api · run.sh · 10–14번째 줄');
    expect(text).toContain('billing-web');
    expect(text).toContain('/fake/work/billing-web');
  });

  it('위치를 찾을 수 없는 근거는 지우지 않고 "위치를 찾을 수 없음"으로 보이며, 그 근거를 단 문장의 번호는 그대로다', () => {
    /** 둘째 근거의 위치를 찾지 못한 묶음. */
    const unlocated = bundle(10, {
      ...READY,
      draft: { ...READY.draft!, evidence: [READY.draft!.evidence[0]!, { ...READY.draft!.evidence[1]!, located: false }] },
    });
    /** 근거를 편 작은 창. */
    const sections = { ...SECTIONS, compact: { ...SECTIONS.compact, evidence: true } };
    const text = textOf(<PopoverContent snapshot={snapshot([unlocated], { review: { bundles: [unlocated], diagnoses: [], sections, repoPicker: null } })} />);

    expect(text).toContain('설정을 바꾸면 다음 배포부터 적용됩니다. ① ②');
    expect(text).toContain('billing-api · application-prod.yml · 88번째 줄');
    expect(text).toContain('② 배포할 때 설정을 새로 읽습니다.');
    expect(text).toContain('위치를 찾을 수 없음');
    expect(text).not.toContain('run.sh');
  });

  it('생성 중 묶음은 진행 단계 한 줄과 읽은 파일 수, [취소]를 보이고 [완료]는 두지 않는다. 기다리는 묶음은 차례를 기다린다고 보인다', () => {
    const text = textOf(<PopoverContent snapshot={snapshot([GENERATING])} />);
    const waiting = textOf(<PopoverContent snapshot={snapshot([bundle(7, { status: 'generating', group: 'generating', generation: { status: 'waiting' } })])} />);

    expect(text).toContain('생성 중');
    expect(text).toContain('파일 읽는 중: RetryConfig.kt');
    expect(text).toContain('읽은 파일 2개');
    expect(text).toContain('취소');
    expect(text).not.toContain('완료');
    expect(text).not.toContain('에이전트가 이해한 요구');
    expect(waiting).toContain('차례를 기다리는 중');
  });

  it('실패 묶음은 오류와 마지막 단계, [다시 시도]와 [완료]를 보인다', () => {
    const text = textOf(<PopoverContent snapshot={snapshot([FAILED])} />);
    const withDetail = textOf(
      <PopoverContent
        snapshot={snapshot([bundle(8, { status: 'failed', group: 'failed', failure: { reason: 'agent-error', detail: 'Claude usage limit reached.', lastStep: null, runKind: 'draft' } })])}
      />,
    );

    expect(text).toContain('실패');
    expect(text).toContain('에이전트가 10분 안에 끝내지 못해 멈췄습니다.');
    expect(text).toContain('마지막 단계: 검색 중: retry');
    expect(text).toContain('Claude Code · 10분');
    expect(text).toContain('다시 시도');
    expect(text).toContain('완료');
    expect(withDetail).toContain('Claude usage limit reached.');
    expect(withDetail).not.toContain('마지막 단계');
  });

  it.each([
    ['모델 과부하', 'overloaded', '모델이 바빠서 답하지 못했습니다.'],
    ['네트워크 오류', 'network', '모델 서버에 연결하지 못했습니다.'],
  ] as const)('일시적 실패(%s)로 실패한 묶음은 자동으로 한 번 더 시도한 뒤라는 것을 함께 보인다', (_label, reason, sentence) => {
    const text = textOf(
      <PopoverContent snapshot={snapshot([bundle(12, { status: 'failed', group: 'failed', failure: { reason, detail: null, lastStep: '초안 쓰는 중', runKind: 'draft' } })])} />,
    );

    expect(text).toContain(`${sentence} 두 번 시도했습니다.`);
  });

  it('비밀 파일을 근거로 들어 실패한 묶음은 그 사유를 보이고 초안을 보이지 않는다', () => {
    const text = textOf(
      <PopoverContent snapshot={snapshot([bundle(11, { status: 'failed', group: 'failed', failure: { reason: 'secret-evidence', detail: null, lastStep: '초안 쓰는 중', runKind: 'draft' } })])} />,
    );

    expect(text).toContain('비밀 파일을 근거로 듦');
    expect(text).not.toContain('에이전트가 이해한 요구');
    expect(text).toContain('다시 시도');
  });

  it('폴더가 없어 저장소 확인 필요가 된 묶음은 저장소 영역 없이 노란 바닥 줄에 찾을 수 없는 폴더를 보인다', () => {
    /** 폴더가 사라진 묶음. */
    const missing = bundle(9, { repoCheck: { kind: 'missing-folders', paths: ['/fake/work/gone'], chosenByUser: false, waitingCount: 1 } });
    /** 저장소를 편 작은 창. */
    const sections = { ...SECTIONS, compact: { ...SECTIONS.compact, repository: true } };
    const text = textOf(<PopoverContent snapshot={snapshot([missing], { review: { bundles: [missing], diagnoses: [], sections, repoPicker: null } })} />);

    expect(text).toContain('연결한 저장소 폴더를 찾을 수 없습니다. /fake/work/gone 폴더가 돌아오거나 매핑을 고치면 이어 갑니다.');
    expect(text).not.toContain('연결된 저장소 폴더를 찾을 수 없음');
    expect(text).not.toContain('아직 이 묶음에 쓸 저장소를 정하지 않았습니다.');
  });
});

describe('저장소 확인 필요와 자동 선택', () => {
  /** 저장소 영역을 편 작은 창의 영역 펼침 상태. */
  const repositoryOpen = { ...SECTIONS, compact: { ...SECTIONS.compact, repository: true } };

  /** 저장소 영역을 편 작은 창에 묶음 하나를 그린 마크업. */
  function popoverMarkup(item: BundleSnapshot): string {
    return renderToStaticMarkup(<PopoverContent snapshot={snapshot([item], { review: { bundles: [item], diagnoses: [], sections: repositoryOpen, repoPicker: null } })} />);
  }

  /** 저장소 영역을 편 작은 창에 묶음 하나를 그린 글자. 마크업이 바꾼 따옴표는 되돌린다. */
  function popoverText(item: BundleSnapshot): string {
    return popoverMarkup(item).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replaceAll('&quot;', '"');
  }

  it('매핑도 고른 저장소도 없어 기다리는 묶음은 "저장소 매핑 필요" 태그와 바닥 줄 글을, 폴더가 없어 멈춘 묶음은 "저장소 확인 필요" 태그와 그 글을 보인다', () => {
    /** 저장소 매핑 필요 묶음. 같은 프로젝트에서 3건이 기다린다. */
    const unmapped = bundle(30, { repoCheck: { kind: 'unmapped', waitingCount: 3 } });
    /** 폴더가 없어 멈춘 묶음. */
    const missing = bundle(31, { repoCheck: { kind: 'missing-folders', paths: ['/fake/work/gone'], chosenByUser: false, waitingCount: 1 } });

    expect(popoverText(unmapped)).toContain('저장소 매핑 필요');
    expect(popoverText(unmapped)).not.toContain('저장소 확인 필요');
    expect(popoverText(unmapped)).toContain('이 프로젝트에 연결한 저장소가 없습니다. 매핑하면 기다리는 멘션 3건의 초안을 만듭니다.');
    expect(popoverText(unmapped)).toContain('저장소를 골라 만들기');
    expect(popoverText(missing)).toContain('저장소 확인 필요');
    expect(popoverText(missing)).toContain('연결한 저장소 폴더를 찾을 수 없습니다.');
  });

  it('노란 바닥 줄은 왼쪽에 안내 글, 오른쪽에 [저장소를 골라 만들기] · 주 버튼 · [완료]다. 주 버튼은 매핑이 없으면 [저장소 매핑하기], 폴더가 없으면 [매핑 고치기]다', () => {
    /** 저장소 매핑 필요 묶음. */
    const unmapped = bundle(30, { repoCheck: { kind: 'unmapped', waitingCount: 1 } });
    /** 폴더가 없어 멈춘 묶음. */
    const missing = bundle(31, { repoCheck: { kind: 'missing-folders', paths: ['/fake/work/gone'], chosenByUser: false, waitingCount: 1 } });

    for (const [item, main] of [
      [unmapped, '저장소 매핑하기'],
      [missing, '매핑 고치기'],
    ] as const) {
      /** 바닥 줄 마크업. */
      const foot = popoverMarkup(item).slice(popoverMarkup(item).indexOf('<footer'));
      expect(foot).toContain('review-foot warn compact');
      expect(foot).toMatch(/<button[^>]*>저장소를 골라 만들기<\/button>/);
      expect(foot).toMatch(/<button type="button" class="btn">완료<\/button><\/div><\/footer>/);
      expect(foot).toMatch(new RegExp(`<button[^>]*class="btn primary"[^>]*>${main}</button>`));
      expect(foot.indexOf('repo-wait-text')).toBeLessThan(foot.indexOf('저장소를 골라 만들기'));
      expect(foot.indexOf(main)).toBeLessThan(foot.indexOf('>완료<'));
    }
    // 펼친 창은 한 줄 배치 클래스를 쓴다.
    expect(renderToStaticMarkup(<ReviewContent snapshot={snapshot([unmapped])} />)).toContain('review-foot warn expanded');
  });

  it('저장소가 정해지지 않은 초안은 알림 줄에 까닭을 알리고, 다시 만들기와 지시를 덧붙여 다시 만들기를 끄며 다른 저장소로 다시 만들기는 둔다. 게시와 완료는 된다', () => {
    /** 저장소가 정해지지 않은 초안. */
    const undetermined = bundle(32, { ...READY, id: 32, draft: { ...READY.draft!, repoUndetermined: true, canRegenerate: false } });
    /** 마크업. */
    const markup = popoverMarkup(undetermined);
    /** 글자. */
    const text = popoverText(undetermined);

    expect(text).toContain('이 초안에 쓸 저장소가 정해지지 않아 다시 만들 수 없습니다. 프로젝트에 저장소를 매핑하거나 "다른 저장소로 다시 만들기"를 쓰세요.');
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>다시 만들기<\/button>/);
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>지시를 덧붙여 다시 만들기<\/button>/);
    expect(markup).not.toMatch(/<button[^>]*disabled[^>]*>다른 저장소로 다시 만들기<\/button>/);
    expect(markup).toMatch(/<button[^>]*>다른 저장소로 다시 만들기<\/button>/);
    expect(markup).toMatch(/<button[^>]*>완료<\/button>/);
    expect(markup).not.toMatch(/<button[^>]*disabled[^>]*>게시<\/button>/);
    // 알림 줄에 [저장소 매핑하기]가 있고, 저장소 구역에는 "정해진 저장소가 없습니다."만 있다.
    expect(markup).toMatch(/<button[^>]*>저장소 매핑하기<\/button>/);
    expect(text).toContain('정해진 저장소가 없습니다.');
    expect(text).not.toContain('/fake/work/billing-api');
    expect(markup).not.toMatch(/<button[^>]*>이 Flow 프로젝트에 연결<\/button>/);
    // 매핑이 있는 초안에는 이 안내가 없다.
    expect(popoverText(bundle(33, { ...READY, id: 33 }))).not.toContain('저장소가 정해지지 않아');
    expect(popoverText(bundle(33, { ...READY, id: 33 }))).not.toContain('정해진 저장소가 없습니다.');
    expect(popoverMarkup(bundle(33, { ...READY, id: 33 }))).not.toMatch(/<button[^>]*>저장소 매핑하기<\/button>/);
  });

  it('자동 선택으로 만든 옛 초안은 저장소 영역에 쓴 저장소만 보이고 자동으로 고른 이유와 작업 폴더 안내는 없다', () => {
    /** 저장된 자동 선택 값이 있던 옛 초안을 읽은 묶음. 화면은 그 값을 받지 않는다. */
    const old = bundle(16, { ...READY, id: 16 });
    /** 펼친 창에 그린 글자. */
    const text = textOf(<ReviewContent snapshot={snapshot([old])} initialBundleId={old.id} />);

    expect(text).toContain('/fake/work/billing-web');
    expect(text).not.toContain('자동으로 고른 이유');
    expect(text).not.toContain('작업 폴더');
  });

  it('과거의 저장소 선택 실행이 시간 초과로 실패한 묶음도 일반 시간 초과 문장으로 읽히고, 실행 줄에는 "저장소 선택(폐지됨)"이 붙는다', () => {
    /** 선택 실행이 시간 초과로 실패한 옛 묶음. */
    const failed = bundle(19, {
      ...FAILED,
      id: 19,
      failure: { reason: 'timed-out', detail: null, lastStep: '파일 읽는 중: README.md', runKind: 'selection' },
      run: { kind: 'selection', agent: 'claude-code', durationMs: 300_000, contextOmitted: false },
    });
    /** 글자. */
    const text = textOf(<PopoverContent snapshot={snapshot([failed])} />);

    expect(text).not.toContain('5분 안에 저장소를 고르지 못해');
    expect(text).toContain('저장소 선택(폐지됨) · Claude Code · 5분');
    expect(text).toContain('마지막 단계: 파일 읽는 중: README.md');
  });
});

describe('펼친 창: 초안 실행', () => {
  it('목록 행에 요구 요약을 보이고, 생성 중·실패 묶음도 같은 초안 묶음에 태그로 보인다. 상세는 원문 → 요구 → 저장소 → 초안 → 근거 순이고 머리에 실행 줄이 있다', () => {
    const text = textOf(<ReviewContent snapshot={snapshot([READY, GENERATING, FAILED])} initialBundleId={4} />);

    expect(text).toContain('초안 3');
    expect(text).toContain('생성 중');
    expect(text).toContain('실패');
    expect(text).toContain('재시도 횟수');
    expect(text).toContain('Claude Code · 2분 14초 · 맥락 일부 생략');
    /** 상세 영역의 머리 순서. */
    const order = ['에이전트가 이해한 요구', '저장소', '초안', '근거 2개'].map((title) => text.indexOf(title, text.indexOf('원문')));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toContain('billing-api · application-prod.yml · 88번째 줄');
  });
});

describe('저장소 영역의 연결 버튼과 저장소 선택 창', () => {
  /** 저장소 영역을 편 작은 창의 영역 펼침 상태. */
  const repositoryOpen = { ...SECTIONS, compact: { ...SECTIONS.compact, repository: true } };

  /** 저장소 영역을 편 작은 창에 묶음 하나와 저장소 선택 창을 그린 마크업. */
  function popoverMarkup(item: BundleSnapshot, repoPicker: ReviewSnapshot['repoPicker'] = null): string {
    return renderToStaticMarkup(<PopoverContent snapshot={snapshot([item], { review: { bundles: [item], diagnoses: [], sections: repositoryOpen, repoPicker } })} />);
  }

  /** 마크업의 글자. */
  function textIn(markup: string): string {
    return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  }

  /** 초안이 준비된 묶음. 저장소 매핑과 견준 결과만 바꾼다. */
  function readyWith(mapping: 'unmapped' | 'same' | 'different'): BundleSnapshot {
    return { ...READY, draft: { ...READY.draft!, mapping } };
  }

  it('준비됨 묶음의 저장소 영역에 연결 버튼을 둔다. 매핑이 없으면 "이 Flow 프로젝트에 연결", 다른 구성의 매핑이 있으면 "매핑을 이 구성으로 바꾸기"다', () => {
    expect(popoverMarkup(readyWith('unmapped'))).toMatch(/<button[^>]*>이 Flow 프로젝트에 연결<\/button>/);
    expect(popoverMarkup(readyWith('different'))).toMatch(/<button[^>]*>매핑을 이 구성으로 바꾸기<\/button>/);
    // 이미 이 구성이 매핑이면 누를 일이 없어 꺼 두고 그렇다고 알린다.
    /** 같은 구성의 마크업. */
    const same = popoverMarkup(readyWith('same'));
    expect(same).toMatch(/<button[^>]*disabled[^>]*>매핑을 이 구성으로 바꾸기<\/button>/);
    expect(textIn(same)).toContain('이 Flow 프로젝트의 저장소 매핑이 이 구성입니다.');
  });

  it('준비됨 묶음의 바닥 줄 재생성 메뉴에 "다른 저장소로 다시 만들기"가 있다. 게시 확인 대화상자("앞으로도 이 저장소로?")는 없다', () => {
    /** 글자. */
    const text = textIn(popoverMarkup(readyWith('unmapped')));

    expect(text).toContain('다시 만들기');
    expect(text).toContain('다른 저장소로 다시 만들기');
    expect(text).not.toContain('앞으로도');
  });

  it('저장소 선택 창은 후보를 무리별로 체크 상자와 함께 보이고, "폴더 직접 고르기"·연결 버튼·만들기 버튼을 둔다', () => {
    /** 열린 저장소 선택 창. */
    const picker = {
      bundleId: READY.id,
      choices: [
        { name: 'billing-api', path: '/fake/work/billing-api', group: 'current' as const, checked: true },
        { name: 'tool', path: '/fake/other/tool', group: 'mapping' as const, checked: true },
        { name: 'extra', path: '/fake/elsewhere/extra', group: 'added' as const, checked: true },
      ],
      mapping: 'different' as const,
    };
    /** 마크업. */
    const markup = popoverMarkup(readyWith('unmapped'), picker);
    /** 글자. */
    const text = textIn(markup);

    expect(text).toContain('저장소 고르기');
    expect(text).toContain('지금 쓰는 저장소 billing-api /fake/work/billing-api');
    expect(text).not.toContain('작업 폴더에서 찾은 저장소');
    expect(text).toContain('다른 매핑에 쓰인 저장소 tool /fake/other/tool');
    expect(text).toContain('직접 고른 폴더 extra /fake/elsewhere/extra');
    expect(markup.match(/type="checkbox" checked=""/g)).toHaveLength(3);
    expect(text).toContain('폴더 직접 고르기');
    expect(markup).toMatch(/<button[^>]*>매핑을 이 구성으로 바꾸기<\/button>/);
    expect(markup).toMatch(/<button[^>]*>이 저장소로 다시 만들기<\/button>/);
    expect(text).toContain('3개 고름');
  });

  it('저장소 매핑 필요 묶음의 선택 창은 "이 저장소로 만들기"이고, 고른 것이 없으면 만들기와 연결을 끈다', () => {
    /** 저장소 매핑 필요 묶음. */
    const check = bundle(21, { repoCheck: { kind: 'unmapped', waitingCount: 1 } });
    /** 아무것도 고르지 않은 창. */
    const markup = popoverMarkup(check, {
      bundleId: 21,
      choices: [{ name: 'billing-api', path: '/fake/work/billing-api', group: 'mapping', checked: false }],
      mapping: 'unmapped',
    });

    expect(markup).toMatch(/<button[^>]*disabled[^>]*>이 저장소로 만들기<\/button>/);
    expect(markup).toMatch(/<button[^>]*disabled[^>]*>이 Flow 프로젝트에 연결<\/button>/);
  });
});

describe('초안 편집기와 받는 사람', () => {
  /** 초안을 편집한 묶음. */
  function edited(text: string): BundleSnapshot {
    return { ...READY, draft: { ...READY.draft!, editorText: text, edited: true } };
  }

  it('초안 머리 바로 아래에 받는 사람 줄을 두고 사람마다 ×로 뺄 수 있게 하며, 그 아래 편집기에 근거 번호가 붙은 초안과 받는 사람 표기를 포함한 글자 수를 보인다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />);
    const text = textOf(<PopoverContent snapshot={snapshot([READY])} />);

    expect(text).toContain('받는 사람 @보낸 사람 × @다른 사람 ×');
    expect(html).toContain('aria-label="보낸 사람 빼기"');
    expect(html).toContain('aria-label="다른 사람 빼기"');
    expect(text.indexOf('받는 사람 @보낸 사람')).toBeLessThan(text.indexOf('실제 서비스에서는 다섯 번까지 다시 시도합니다. ①'));
    // 받는 사람 표기 59자와 편집기 텍스트 69자.
    expect(text).toContain('글자 수 129 / 4,000');
    expect(text).not.toContain('원래 초안으로 되돌리기');
    // 받는 사람을 더하는 기능은 없다.
    expect(text).not.toContain('받는 사람 추가');
  });

  it('편집한 초안은 근거 번호 없이 편집본을 편집기에 보이고 "원래 초안으로 되돌리기"를 둔다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([edited('재시도는 다섯 번입니다.\n\n테스트 환경은 다릅니다.')])} />);
    const text = textOf(<PopoverContent snapshot={snapshot([edited('재시도는 다섯 번입니다.\n\n테스트 환경은 다릅니다.')])} />);

    expect(html).toContain('<textarea');
    expect(html).toContain('재시도는 다섯 번입니다.\n\n테스트 환경은 다릅니다.');
    expect(text).not.toContain('①');
    expect(text).not.toContain('근거 없음');
    expect(text).toContain('원래 초안으로 되돌리기');
  });

  it('게시 본문이 4,000자를 넘으면 편집기 아래에 Flow 댓글 길이 제한 안내를 보인다. 앞뒤 공백은 세지 않는다', () => {
    // 받는 사람 표기 59자와 편집기 텍스트 4,061자를 더하면 4,120자다.
    const over = textOf(<PopoverContent snapshot={snapshot([edited(`  ${'가'.repeat(4_061)}\n`)])} />);
    const fits = textOf(<PopoverContent snapshot={snapshot([edited('가'.repeat(3_941))])} />);

    expect(over).toContain('Flow 댓글 길이 제한을 넘었습니다 (4,120 / 4,000)');
    expect(fits).toContain('글자 수 4,000 / 4,000');
    expect(fits).not.toContain('Flow 댓글 길이 제한을 넘었습니다');
  });

  it('받는 사람을 모두 빼면 멘션 없이 올린다고 보이고, 글자 수는 편집기 텍스트만 센다', () => {
    /** 받는 사람이 없는 묶음. */
    const none = { ...READY, draft: { ...READY.draft!, recipients: [], postBodyPrefixLength: 0 } };
    const text = textOf(<PopoverContent snapshot={snapshot([none])} />);

    expect(text).toContain('받는 사람 없음 · 멘션 없이 올립니다');
    expect(text).toContain('글자 수 70 / 4,000');
  });

  it('고칠 수 없는 묶음(처리됨)의 초안은 받는 사람을 뺄 수 없고 되돌리기도 없으며, 편집본은 글로만 보인다', () => {
    /** 편집한 뒤 완료한 묶음. */
    const completed: BundleSnapshot = {
      ...edited('고친 초안입니다.'),
      status: 'completed',
      group: 'processed',
      canRestore: true,
      processedAt: Date.UTC(2026, 9, 20, 0, 0),
      draft: { ...edited('고친 초안입니다.').draft!, canEdit: false },
    };
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<ReviewContent snapshot={snapshot([completed])} initialBundleId={4} />);

    expect(html).toContain('고친 초안입니다.');
    expect(html).not.toContain('<textarea');
    expect(html).not.toContain('빼기"');
    expect(html).not.toContain('원래 초안으로 되돌리기');
  });
});

describe('재생성', () => {
  /** 그린 HTML에서 태그를 지운 글자. 공백은 하나로 줄인다. */
  function textIn(markup: string): string {
    return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  }

  /** 초안을 편집한 준비됨 묶음. */
  const EDITED: BundleSnapshot = { ...READY, draft: { ...READY.draft!, editorText: '고친 초안입니다.', edited: true } };

  it('준비됨 묶음의 바닥 줄 재생성 메뉴에 다시 만들기, 지시를 덧붙여 다시 만들기, 다른 저장소로 다시 만들기가 이 순서로 있다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />);
    /** 메뉴 항목. */
    const items = [...html.matchAll(/<button[^>]*role="menuitem"[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);

    expect(items).toEqual(['다시 만들기', '지시를 덧붙여 다시 만들기', '다른 저장소로 다시 만들기']);
  });

  it('준비됨 묶음은 "에이전트가 이해한 요구" 제목 옆에 요구를 고치는 망치 버튼을 두고, 고칠 수 없는 묶음에는 두지 않는다', () => {
    /** 처리됨 묶음. */
    const completed: BundleSnapshot = { ...READY, status: 'completed', group: 'processed', canRestore: true, draft: { ...READY.draft!, canEdit: false, canRegenerate: false } };

    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />)).toContain('aria-label="요구 고치기"');
    expect(renderToStaticMarkup(<ReviewContent snapshot={snapshot([completed])} initialBundleId={4} />)).not.toContain('aria-label="요구 고치기"');
  });

  it('손댄 준비됨 묶음에 새 멘션이 합쳐졌으면 "새 멘션 1건"과 [다시 만들기]를, 저장소 확인 필요 묶음에는 "새 멘션 1건"만 보인다', () => {
    /** 새 멘션이 합쳐진 준비됨 묶음의 알림 줄. */
    const ready = renderToStaticMarkup(<PopoverContent snapshot={snapshot([{ ...EDITED, newMentionCount: 1 }])} />);
    /** 새 멘션이 합쳐진 저장소 확인 필요 묶음의 알림 줄. */
    const check = renderToStaticMarkup(<PopoverContent snapshot={snapshot([bundle(1, { newMentionCount: 1 })])} />);

    expect(ready).toMatch(/<div class="notice-line"[^>]*><span>새 멘션 1건<\/span><button[^>]*>다시 만들기<\/button><\/div>/);
    expect(check).toContain('<div class="notice-line"><span>새 멘션 1건</span></div>');
  });

  it('편집한 초안이 있으면 다시 만들기 전에 편집본을 버릴지 묻는다', () => {
    const text = textOf(<DiscardEditConfirm onConfirm={() => {}} onCancel={() => {}} />);

    expect(text).toContain('편집한 초안을 버리고 다시 만들까요?');
    expect(text).toContain('취소');
    expect(text).toContain('버리고 다시 만들기');
  });

  it('지시를 덧붙이는 칸은 앞서 덧붙인 지시를 함께 넘긴다고 보이고, 편집한 초안이 있으면 버린다고 알린다. 빈 지시로는 다시 만들 수 없다', () => {
    /** 처음 지시를 덧붙이는 칸. */
    const first = renderToStaticMarkup(<DirectiveForm bundleId={4} directives={[]} edited={false} onClose={() => {}} />);
    // main이 받지 않는 길이를 쓰면 보낸 글이 사라지므로 칸에서 막는다.
    expect(first).toContain(`maxLength="${REGENERATION_TEXT_MAX_LENGTH}"`);
    /** 지시를 덧붙인 적이 있고 초안을 편집한 묶음의 칸. */
    const again = renderToStaticMarkup(<DirectiveForm bundleId={4} directives={['더 짧게', '존댓말로']} edited onClose={() => {}} />);

    expect(textIn(first)).toContain('덧붙일 지시');
    expect(first).toMatch(/<button[^>]*disabled[^>]*>지시를 덧붙여 다시 만들기<\/button>/);
    expect(textIn(first)).not.toContain('앞서 덧붙인 지시');
    expect(textIn(again)).toContain('앞서 덧붙인 지시도 함께 넘깁니다');
    expect(textIn(again)).toContain('더 짧게');
    expect(textIn(again)).toContain('존댓말로');
    expect(textIn(again)).toContain('편집한 초안은 버리고 다시 만듭니다.');
    expect(textIn(again)).toContain('편집본을 버리고 다시 만들기');
  });

  it('요구를 고치는 칸은 지금 요구를 채워 두고 "이 요구로 다시 만들기"를 두며, 덧붙인 지시가 지워진다고 알린다', () => {
    /** 지시를 덧붙인 적이 있는 묶음의 요구 칸. */
    const html = renderToStaticMarkup(<RequirementEditor bundleId={4} requirement="재시도 횟수를 알고 싶다." directiveCount={2} edited={false} onClose={() => {}} />);
    expect(html).toContain(`maxLength="${REGENERATION_TEXT_MAX_LENGTH}"`);
    /** 초안을 편집한 묶음의 요구 칸. */
    const edited = renderToStaticMarkup(<RequirementEditor bundleId={4} requirement="재시도 횟수를 알고 싶다." directiveCount={0} edited onClose={() => {}} />);

    expect(html).toMatch(/<textarea[^>]*>재시도 횟수를 알고 싶다.<\/textarea>/);
    expect(textIn(html)).toContain('이 요구로 다시 만들기');
    expect(textIn(html)).toContain('덧붙인 지시 2개는 지워집니다.');
    expect(textIn(edited)).toContain('편집한 초안은 버리고 다시 만듭니다.');
    expect(textIn(edited)).toContain('편집본을 버리고 이 요구로 다시 만들기');
    expect(textIn(edited)).not.toContain('덧붙인 지시');
  });
});

describe('근거와 에디터에서 열기', () => {
  /** 근거를 편 작은 창. */
  const evidenceOpen = { ...SECTIONS, compact: { ...SECTIONS.compact, evidence: true } };

  it('초안의 근거 번호는 근거를 펼쳐 보는 버튼이다. 근거 없는 문장은 "근거 없음"이다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />);

    expect(html).toContain('aria-label="근거 ① 보기"');
    expect(html).toContain('aria-label="근거 ② 보기"');
    expect(textOf(<PopoverContent snapshot={snapshot([READY])} />)).toContain('테스트 환경은 세 번으로 보입니다. 근거 없음');
  });

  it('위치를 찾은 근거마다 "에디터에서 열기"를 두고, 위치를 찾을 수 없는 근거는 끈다', () => {
    /** 둘째 근거의 위치를 찾지 못한 묶음. */
    const unlocated = bundle(10, {
      ...READY,
      draft: { ...READY.draft!, evidence: [READY.draft!.evidence[0]!, { ...READY.draft!.evidence[1]!, located: false }] },
    });
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([unlocated], { review: { bundles: [unlocated], diagnoses: [], sections: evidenceOpen, repoPicker: null } })} />);

    expect(html.match(/에디터에서 열기/g)).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>에디터에서 열기<\/button>/);
  });

  it('문체 검사에 걸린 초안 문장과 근거 설명 옆에 "개발자 용어가 있을 수 있음"을 작게 보인다', () => {
    /** 첫 문장과 첫 근거 설명이 걸린 묶음. */
    const flagged = bundle(11, {
      ...READY,
      draft: {
        ...READY.draft!,
        paragraphs: [{ sentences: [{ text: 'retryCount로 정합니다.', evidence: [1], developerTerms: ['retryCount'] }] }],
        evidence: [{ ...READY.draft!.evidence[0]!, explanation: 'application-prod.yml에서 정합니다.', developerTerms: ['application-prod.yml'] }],
      },
    });
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([flagged], { review: { bundles: [flagged], diagnoses: [], sections: evidenceOpen, repoPicker: null } })} />);

    expect(html.match(/개발자 용어가 있을 수 있음/g)).toHaveLength(2);
    expect(html).toContain('title="retryCount"');
    expect(html).toContain('title="application-prod.yml"');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY], { review: { bundles: [READY], diagnoses: [], sections: evidenceOpen, repoPicker: null } })} />)).not.toContain(
      '개발자 용어가 있을 수 있음',
    );
  });

  it('처음 열 때는 찾은 에디터를 고르는 창을 작은 창과 펼친 창에 띄운다', () => {
    /** 에디터 고르기 창이 열린 상태. */
    const editor = {
      choice: null,
      installed: [
        { appId: 'vscode', name: 'VS Code' },
        { appId: 'jetbrains:IntelliJ IDEA', name: 'IntelliJ IDEA' },
      ],
      picker: {
        editors: [
          { appId: 'vscode', name: 'VS Code' },
          { appId: 'jetbrains:IntelliJ IDEA', name: 'IntelliJ IDEA' },
        ],
      },
    };

    for (const text of [
      textOf(<PopoverContent snapshot={snapshot([READY], { editor })} />),
      textOf(<ReviewContent snapshot={snapshot([READY], { editor })} initialBundleId={READY.id} />),
    ]) {
      expect(text).toContain('근거를 열 에디터 고르기');
      expect(text).toContain('VS Code');
      expect(text).toContain('IntelliJ IDEA');
      expect(text).toContain('다음부터는 바로 열고');
    }
  });
});

describe('게시', () => {
  /** 화면을 그리는 시각. 카운트다운의 남은 초를 이 시각으로 센다. */
  const NOW = Date.UTC(2026, 9, 20, 0, 5);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** 그린 HTML에서 [게시] 버튼. 없으면 `undefined`. */
  function postButton(html: string): string | undefined {
    return html.match(/<button[^>]*>게시<\/button>/)?.[0];
  }

  /** 카운트다운 중인 게시 중 묶음. 그리는 시각에서 4.2초 뒤에 게시 요청을 보내므로 남은 초는 올림해 5초다. */
  function countingDown(): BundleSnapshot {
    return {
      ...READY,
      id: 8,
      status: 'posting',
      draft: { ...READY.draft!, canEdit: false, canRegenerate: false, canPost: false },
      posting: { phase: 'countdown', endsAt: NOW + 4_200 },
    };
  }

  /** 초안 아래 줄(고치기 링크와 글자 수가 있는 줄)의 마크업. 그 줄이 없으면 빈 문자열이다. */
  function draftFoot(html: string): string {
    return /<div class="draft-foot">[\s\S]*?<\/div>/.exec(html)?.[0] ?? '';
  }

  it('[게시]는 두 창 모두 초안 아래 줄의 오른쪽 끝에 파란색으로 있고, 바닥 줄에는 없다. 게시할 수 없는 초안이면 끈다', () => {
    /** 게시할 수 없는 묶음(빈 편집기 텍스트나 4,000자 초과). */
    const blocked: BundleSnapshot = { ...READY, draft: { ...READY.draft!, canPost: false } };

    for (const view of [<PopoverContent snapshot={snapshot([READY])} />, <ReviewContent snapshot={snapshot([READY])} />]) {
      /** 그린 HTML. */
      const html = renderToStaticMarkup(view);

      expect(draftFoot(html)).toMatch(/<button type="button" class="btn primary draft-post">게시<\/button><\/div>$/);
      expect(html.match(/>게시<\/button>/g)).toHaveLength(1);
      // 확인 창은 없다.
      expect(textOf(view)).not.toContain('게시할까요');
    }
    expect(postButton(renderToStaticMarkup(<PopoverContent snapshot={snapshot([blocked])} />))).toContain('disabled');
  });

  it('지시 입력이나 편집본을 버릴지 묻는 줄이 바닥 줄을 대신하는 동안 [게시]를 끈다', () => {
    /** 바닥 줄에 `kind` 칸을 연 채로 그린 상세 영역. */
    const sections = (item: BundleSnapshot, kind: 'directive' | 'again' | 'other-repos' | null) =>
      renderToStaticMarkup(
        <BundleSections
          bundle={item}
          windowKind="compact"
          sections={SECTIONS}
          movedWhileViewing={false}
          regeneratePane={{ pane: kind && { bundleId: READY.id, kind }, open: () => {}, close: () => {} }}
          onPost={() => {}}
        />,
      );

    for (const kind of ['directive', 'again', 'other-repos'] as const) expect(postButton(sections(READY, kind))).toContain('disabled');
    expect(postButton(sections(READY, null))).not.toContain('disabled');
    // 다시 만들 수 없게 되면 지시 입력이 닫히고 바닥 줄이 돌아오므로 [게시]도 켜진다.
    expect(postButton(sections({ ...READY, draft: { ...READY.draft!, canRegenerate: false } }, 'directive'))).not.toContain('disabled');
    // 다른 묶음에 연 칸은 이 묶음과 무관하다.
    expect(postButton(sections({ ...READY, id: 99 }, 'directive'))).not.toContain('disabled');
  });

  it('카운트다운 중인 게시 중 묶음은 "게시 중" 태그와, 바닥 줄에 남은 초와 [취소]만 둔다. [완료]·[게시]·재생성 메뉴는 없다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([countingDown()])} initialBundleId={8} />);
    const text = textOf(<PopoverContent snapshot={snapshot([countingDown()])} initialBundleId={8} />);

    expect(text).toContain('게시 중');
    expect(text).toContain('5초 뒤 게시합니다.');
    expect(text).toContain('취소');
    expect(text).not.toContain('완료');
    expect(postButton(html)).toBeUndefined();
    expect(text).not.toContain('다시 만들기 ▾');
    expect(html).not.toContain('<textarea');
  });

  it('게시 요청을 보낸 게시 중 묶음은 상세 머리에 "게시 결과 확인 중"을 보이고 [게시]를 끈 채로 두며, 취소할 수 없고 토스트도 띄우지 않는다. 펼친 창도 같다', () => {
    /** 게시 요청을 보낸 묶음. */
    const sending: BundleSnapshot = { ...countingDown(), posting: { phase: 'sending' } };

    for (const view of [<PopoverContent snapshot={snapshot([sending])} />, <ReviewContent snapshot={snapshot([sending])} />]) {
      /** 그린 HTML. */
      const html = renderToStaticMarkup(view);
      /** 상세 머리의 게시 상태 줄. */
      const line = html.match(/<p class="post-status-line[^"]*">([^<]*)<\/p>/)?.[1];

      expect(line).toBe('게시 결과 확인 중');
      expect(textOf(view).match(/게시 결과 확인 중/g)).toHaveLength(1);
      expect(postButton(html)).toContain('disabled');
      expect(textOf(view)).not.toContain('취소');
      expect(html).not.toContain('class="toast"');
    }
  });

  it('카운트다운 중에 앱이 꺼져 준비됨으로 돌아온 묶음은 상세 머리에 "앱이 꺼져서 게시하지 않았습니다"를 보이고 다시 [게시]할 수 있다. 펼친 창도 같다', () => {
    /** 다시 켤 때 준비됨으로 돌아온 묶음. */
    const returned: BundleSnapshot = { ...READY, quitDuringCountdown: true };

    for (const view of [<PopoverContent snapshot={snapshot([returned])} />, <ReviewContent snapshot={snapshot([returned])} />]) {
      expect(textOf(view)).toContain('앱이 꺼져서 게시하지 않았습니다');
      expect(postButton(renderToStaticMarkup(view))).not.toContain('disabled');
    }
    expect(textOf(<PopoverContent snapshot={snapshot([READY])} />)).not.toContain('앱이 꺼져서');
  });

  it('게시 중 묶음이 있으면 다른 묶음을 보고 있어도 창 아래에 카운트다운 토스트와 [취소]를 보인다. 펼친 창도 같다', () => {
    /** 게시 중 묶음과 다음 준비된 묶음. */
    const bundles = [countingDown(), { ...READY, id: 9 }];

    for (const text of [
      textOf(<PopoverContent snapshot={snapshot(bundles)} initialBundleId={9} />),
      textOf(<ReviewContent snapshot={snapshot(bundles)} initialBundleId={9} />),
    ]) {
      expect(text).toContain('5초 뒤 게시합니다: 보낸 사람, 다른 사람님 멘션 취소');
    }
  });

  it('카운트다운 토스트는 매초 바뀌는 글을 낭독에서 숨기고, 처음 남은 초로 고정한 안내만 읽힌다', () => {
    const html = renderToStaticMarkup(<ToastStack bundles={[countingDown()]} undoToast={null} failedToasts={[]} stoppedToasts={[]} exportToasts={[]} onUndo={() => {}} onCancelPost={() => {}} onStoppedAction={() => {}} onFailedView={() => {}} onDismiss={() => {}} />);

    expect(html).toContain('<span class="visually-hidden">5초 뒤 게시합니다: 보낸 사람, 다른 사람님 멘션. [취소]를 누르면 게시하지 않습니다.</span>');
    expect(html).toContain('<span aria-hidden="true">5초 뒤 게시합니다: 보낸 사람, 다른 사람님 멘션</span>');
  });

  it('펼친 창에서 게시 중 묶음과 게시됨 묶음은 같은 초안 묶음에 태그로 보이고, 게시됨 묶음에는 [되돌리기]가 없다', () => {
    /** 게시됨 묶음. */
    const posted: BundleSnapshot = { ...POSTED, id: 10 };
    const list = textOf(<ReviewContent snapshot={snapshot([countingDown(), posted])} initialBundleId={10} />);

    expect(list).toContain('초안 2');
    expect(list).toContain('게시 중');
    expect(list).toContain('게시됨');
    expect(list).not.toContain('되돌리기');
  });
});

describe('게시 실패', () => {
  /** 권한이 없어 게시하지 못한 묶음. 편집할 수 있고 다시 게시할 수 있지만 다시 만들 수는 없다. */
  const POST_FAILED: BundleSnapshot = {
    ...READY,
    id: 11,
    status: 'post-failed',
    group: 'failed',
    draft: { ...READY.draft!, canRegenerate: false },
    postFailure: 'forbidden',
  };

  /** 그린 HTML에서 [다시 게시] 버튼. 없으면 `undefined`. */
  function repostButton(html: string): string | undefined {
    return html.match(/<button[^>]*>다시 게시<\/button>/)?.[0];
  }

  it('작은 창은 "게시 실패" 태그와 상세 머리의 쉬운 말 사유, 초안 편집기, 초안 아래의 [다시 게시]와 바닥 줄의 [완료]를 보인다. 재생성 메뉴와 망치는 없다', () => {
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([POST_FAILED])} />);
    const text = textOf(<PopoverContent snapshot={snapshot([POST_FAILED])} />);

    expect(text).toContain('게시 실패');
    expect(text).toContain('이 글에 댓글을 쓸 권한이 없습니다');
    expect(text).toContain('완료');
    expect(repostButton(html)).toBeDefined();
    expect(repostButton(html)).not.toContain('disabled');
    expect(repostButton(html)).toContain('class="btn primary draft-post"');
    expect(html.indexOf(repostButton(html)!)).toBeLessThan(html.indexOf('<footer'));
    expect(text).not.toContain('다시 만들기 ▾');
    expect(html).not.toContain('요구 고치기');
    expect(text).toContain('실제 서비스에서는 다섯 번까지 다시 시도합니다.');
  });

  it('사유마다 쉬운 말 한 줄을 보이고, 게시할 수 없는 글로 고쳤으면 [다시 게시]를 끈다', () => {
    for (const [postFailure, line] of [
      ['gone', '글이나 댓글이 지워졌습니다'],
      ['rejected', 'Flow가 글을 받지 않았습니다(길이 등)'],
      ['rate-limited', 'Flow 요청 한도를 넘었습니다'],
      ['no-response', 'Flow가 응답하지 않았습니다'],
      ['app-quit', '앱이 꺼져서 게시하지 못했습니다'],
    ] as const) {
      expect(textOf(<ReviewContent snapshot={snapshot([{ ...POST_FAILED, postFailure }])} />)).toContain(line);
    }
    /** 4,000자를 넘게 고친 게시 실패 묶음. */
    const blocked: BundleSnapshot = { ...POST_FAILED, draft: { ...POST_FAILED.draft!, canPost: false } };
    expect(repostButton(renderToStaticMarkup(<PopoverContent snapshot={snapshot([blocked])} />))).toContain('disabled');
  });

  it('펼친 창에서는 같은 초안 묶음에 "게시 실패" 태그로 보인다', () => {
    const text = textOf(<ReviewContent snapshot={snapshot([POST_FAILED, READY])} initialBundleId={4} />);

    expect(text).toContain('초안 2');
    expect(text).toContain('게시 실패');
  });

  it('게시 실패 토스트는 "게시 실패: 송신자님 멘션" 한 줄과 [보기]·[닫기]다', () => {
    const text = textOf(<ToastStack bundles={[POST_FAILED]} undoToast={null} failedToasts={[{ key: 1, bundleId: 11 }]} stoppedToasts={[]} exportToasts={[]} onUndo={() => {}} onCancelPost={() => {}} onStoppedAction={() => {}} onFailedView={() => {}} onDismiss={() => {}} />);

    expect(text).toBe(' 게시 실패: 보낸 사람, 다른 사람님 멘션 보기 닫기 ');
  });

  it('게시 실패 토스트는 급한 오류라 role="alert"로 바로 읽힌다', () => {
    const html = renderToStaticMarkup(<ToastStack bundles={[POST_FAILED]} undoToast={null} failedToasts={[{ key: 1, bundleId: 11 }]} stoppedToasts={[]} exportToasts={[]} onUndo={() => {}} onCancelPost={() => {}} onStoppedAction={() => {}} onFailedView={() => {}} onDismiss={() => {}} />);

    expect(html).toMatch(/<div class="toast" role="alert"><span class="toast-line">게시 실패/);
  });
});

describe('게시를 누를 때의 확인으로 멈춘 게시', () => {
  /** 멈춘 묶음 하나를 토스트 자리에 그린 글. */
  function stoppedText(stop: PostStopSnapshot): string {
    return textOf(
      <ToastStack
        bundles={[READY]}
        undoToast={null}
        failedToasts={[]}
        stoppedToasts={[{ key: 1, bundleId: READY.id, stop }]}
        exportToasts={[]}
        onUndo={() => {}}
        onCancelPost={() => {}}
        onStoppedAction={() => {}} onFailedView={() => {}} onDismiss={() => {}}
      />,
    );
  }

  it('이미 답함으로 멈추면 "게시하지 않았습니다: Flow에 이미 내 답이 있음"과 [되돌리기]를 보인다', () => {
    expect(stoppedText({ kind: 'already-answered' })).toBe(' 게시하지 않았습니다: Flow에 이미 내 답이 있음 되돌리기 닫기 ');
  });

  it('원문 사라짐으로 멈추면 "게시하지 않았습니다: Flow에서 멘션이 사라짐"과 [되돌리기]를 보인다', () => {
    expect(stoppedText({ kind: 'source-gone' })).toBe(' 게시하지 않았습니다: Flow에서 멘션이 사라짐 되돌리기 닫기 ');
  });

  it('카운트다운 중에 추가한 비밀 파일 패턴에 초안의 근거가 맞아 멈추면 "게시하지 않았습니다: 비밀 파일을 근거로 든 초안"과 [보기]를 보인다', () => {
    expect(stoppedText({ kind: 'secret-evidence' })).toBe(' 게시하지 않았습니다: 비밀 파일을 근거로 든 초안 보기 닫기 ');
  });

  it('화면에 없던 변화로 멈추면 "게시하지 않았습니다: 새 글 1건"과 [보기]를 보이고, 변화가 여럿이면 알림 줄처럼 잇는다', () => {
    expect(stoppedText({ kind: 'changed', newMentionCount: 0, newWritingCount: 1, edited: false, goneMentionCount: 0 })).toBe(' 게시하지 않았습니다: 새 글 1건 보기 닫기 ');
    expect(stoppedText({ kind: 'changed', newMentionCount: 1, newWritingCount: 2, edited: true, goneMentionCount: 1 })).toBe(
      ' 게시하지 않았습니다: 새 멘션 1건 · 새 글 2건 · 원문 수정됨 · 멘션 1건 사라짐 보기 닫기 ',
    );
  });
});

describe('완료한 뒤 넘어갈 항목', () => {
  /** 준비됨, 생성 중, 저장소 확인 필요, 실패, 게시 중 묶음이 섞인 대기열. */
  const queue = [{ ...READY, id: 1 }, GENERATING, bundle(2), FAILED, { ...READY, id: 3, status: 'posting' as const }, { ...READY, id: 4 }];
  /** 초안을 떠날 때 넘어갈 칸. 진단은 없다. */
  const afterDraft = (bundles: BundleSnapshot[], id: number) => itemAfter(bundles, [], { kind: 'draft', id });

  it('떠나는 묶음 뒤에서 검토할 수 있는 다음 묶음(준비됨, 저장소 확인 필요)으로 넘어가고, 뒤에 없으면 앞에서 찾는다', () => {
    expect(afterDraft(queue, 1)).toEqual({ kind: 'draft', id: 2 });
    expect(afterDraft(queue, 2)).toEqual({ kind: 'draft', id: 4 });
    expect(afterDraft(queue, 4)).toEqual({ kind: 'draft', id: 1 });
  });

  it('검토할 수 있는 묶음이 없으면 남은 게시됨으로 넘어간다', () => {
    expect(afterDraft([{ ...READY, id: 1 }, GENERATING, POSTED, { ...POSTED, id: 13 }], 1)).toEqual({ kind: 'draft', id: 12 });
    // 게시됨을 완료해도 검토할 묶음이 먼저다.
    expect(afterDraft([{ ...READY, id: 1 }, POSTED, { ...POSTED, id: 13 }], 12)).toEqual({ kind: 'draft', id: 1 });
    expect(afterDraft([POSTED, { ...POSTED, id: 13 }], 13)).toEqual({ kind: 'draft', id: 12 });
  });

  it('검토할 항목이 없으면 게시됨보다 실패와 게시 실패로 먼저 넘어가고, 뒤에 없으면 앞에서 찾는다', () => {
    /** 게시 실패 묶음. */
    const postFailed: BundleSnapshot = { ...READY, id: 20, status: 'post-failed', group: 'failed' };

    expect(afterDraft([{ ...READY, id: 1 }, postFailed, POSTED], 1)).toEqual({ kind: 'draft', id: 20 });
    expect(afterDraft([{ ...READY, id: 1 }, GENERATING, FAILED, POSTED], 1)).toEqual({ kind: 'draft', id: FAILED.id });
    expect(afterDraft([postFailed, { ...READY, id: 1 }, POSTED], 1)).toEqual({ kind: 'draft', id: 20 });
    // 검토할 항목이 남아 있으면 실패를 건너뛴다.
    expect(afterDraft([{ ...READY, id: 1 }, postFailed, { ...READY, id: 3 }, POSTED], 1)).toEqual({ kind: 'draft', id: 3 });
  });

  it('검토할 묶음도 게시됨도 없으면 바로 뒤, 그것도 없으면 바로 앞 묶음이고, 떠나는 묶음과 처리됨뿐이면 없다', () => {
    expect(afterDraft([{ ...READY, id: 1 }, GENERATING], 1)).toEqual({ kind: 'draft', id: GENERATING.id });
    expect(afterDraft([FAILED, { ...READY, id: 1 }], 1)).toEqual({ kind: 'draft', id: FAILED.id });
    expect(afterDraft([{ ...READY, id: 1 }, ANSWERED], 1)).toBeNull();
  });
});

describe('게시됨과 완료함', () => {
  /** 게시한 뒤 완료한 묶음. */
  const COMPLETED: BundleSnapshot = { ...POSTED, id: 14, status: 'completed', group: 'processed', canRestore: true, processedAt: Date.UTC(2026, 9, 20, 0, 5) };
  /** 목록 맨 아래의 보관 안내. */
  const RETENTION = '끝낸 항목은 7일이 지나면 목록에서 사라집니다.';
  /** 고른 것도 떠난 것도 없는 선택. */
  const NOTHING = { id: null, skip: null, shown: null, moved: null };

  /** 창의 바닥 줄에 보이는 글. */
  function footerOf(view: Parameters<typeof renderToStaticMarkup>[0]): string {
    /** 바닥 줄 마크업. */
    const footer = /<footer class="review-foot[\s\S]*?<\/footer>/.exec(renderToStaticMarkup(view))?.[0] ?? '';
    return footer.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  it('게시됨은 두 창 모두 바닥 줄에 [완료]만 있고, 편집·받는 사람 빼기·다시 만들기·게시가 없다', () => {
    for (const view of [<PopoverContent snapshot={snapshot([POSTED])} />, <ReviewContent snapshot={snapshot([POSTED])} />]) {
      /** 그린 HTML. */
      const html = renderToStaticMarkup(view);

      expect(textOf(view)).toContain('게시됨');
      expect(footerOf(view)).toBe('완료');
      expect(html).not.toContain('<textarea');
      expect(html).not.toContain('빼기"');
      expect(html).not.toContain('요구 고치기');
      expect(html).not.toMatch(/<button[^>]*>게시<\/button>/);
    }
  });

  it('바닥 줄은 두 창 모두 [완료]가 오른쪽 끝이고, 게시됨의 [완료]와 실패의 [다시 시도]만 파란색이다', () => {
    /** 바닥 줄 버튼의 이름. 파란 주 버튼은 앞에 `*`를 붙인다. 펼쳐야 보이는 메뉴 항목은 뺀다. */
    const footButtons = (view: Parameters<typeof renderToStaticMarkup>[0]) =>
      [...(/<footer class="review-foot[\s\S]*?<\/footer>/.exec(renderToStaticMarkup(view))?.[0] ?? '').replace(/<div[^>]*role="menu"[\s\S]*?<\/div>/g, '').matchAll(/<(button|summary)([^>]*)>([^<]*)</g)].map(
        ([, , attributes, label]) => `${attributes!.includes('primary') ? '*' : ''}${label}`,
      );

    for (const [item, expected] of [
      [READY, ['다시 만들기 ▾', '완료']],
      [{ ...READY, status: 'post-failed', group: 'failed', postFailure: 'forbidden' }, ['완료']],
      [POSTED, ['*완료']],
      [FAILED, ['*다시 시도', '완료']],
    ] as const) {
      expect(footButtons(<PopoverContent snapshot={snapshot([item as BundleSnapshot])} />)).toEqual(expected);
      expect(footButtons(<ReviewContent snapshot={snapshot([item as BundleSnapshot])} />)).toEqual(expected);
    }
  });

  it('[게시]는 게시 명령만 보내고 그 묶음을 떠나지 않는다', () => {
    /** 일어난 일의 순서. */
    const calls: unknown[] = [];
    vi.stubGlobal('window', { stardraft: { send: (command: unknown) => calls.push(command) } });
    try {
      /** 창이 쓰는 행동. */
      let actions: ReviewActions | null = null;
      /** 훅이 돌려준 행동을 꺼내는 화면. */
      const Capture = () => {
        actions = useReviewActions({ selectBundle: () => {}, selectDiagnosis: () => {}, leave: (item) => calls.push(['leave', item]) });
        return null;
      };
      renderToStaticMarkup(<Capture />);
      actions!.post(READY);
      expect(calls).toEqual([{ type: 'post-bundle', bundleId: READY.id }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('게시 중인 묶음을 보고 있던 창은, 고르지 않고 보던 것이어도 게시됨이 되어 대기열 뒤로 간 그 묶음에 머문다', () => {
    /** 다른 준비됨 묶음. */
    const other: BundleSnapshot = { ...READY, id: 1 };
    // [게시]를 누른 창, 다른 창, 카운트다운 중에 다시 연 창 모두 고른 것 없이 첫 묶음을 보고 있을 수 있다.
    const sending = resolveSelection([{ ...READY, status: 'posting' }, other], NOTHING);
    expect(sending.selected?.id).toBe(READY.id);
    expect(resolveSelection([other, { ...READY, status: 'posted', group: 'posted' }], sending.selection).selected?.id).toBe(READY.id);
  });

  it('완료함은 "완료했습니다. 7일이 지나면 지워집니다."와 [되돌리기]를 보인다', () => {
    for (const view of [<PopoverContent snapshot={snapshot([COMPLETED])} initialBundleId={14} />, <ReviewContent snapshot={snapshot([COMPLETED])} initialBundleId={14} />]) {
      expect(textOf(view)).toContain('완료함');
      expect(footerOf(view)).toBe('완료했습니다. 7일이 지나면 지워집니다. 되돌리기');
    }
  });

  it('게시됨만 있으면 목록에 7일 안내가 없고, 완료함이 있으면 있다', () => {
    expect(textOf(<ReviewContent snapshot={snapshot([READY, POSTED])} />)).not.toContain(RETENTION);
    expect(textOf(<ReviewContent snapshot={snapshot([READY, COMPLETED])} />)).toContain(RETENTION);
  });

  it('담당에서 빠진 업무라도 이미 게시했으면 게시할 수 없다는 줄을 보이지 않는다', () => {
    /** 게시한 뒤 담당에서 빠진 업무 묶음. */
    const unassigned: BundleSnapshot = { ...POSTED, assignment: { text: [], blockedByUnassignment: true } };

    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([unassigned])} />)).not.toContain('post-status-line');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([{ ...unassigned, status: 'ready', group: 'awaiting-review' }])} />)).toContain('post-status-line');
  });

  it('창을 막 열면 볼 것이 남은 묶음이 먼저고, 없으면 게시됨을 보인다. 완료하지 않은 진단이 있으면 게시됨을 고르지 않는다', () => {
    expect(resolveSelection([FAILED, POSTED], NOTHING).selected?.id).toBe(FAILED.id);
    expect(resolveSelection([POSTED, { ...POSTED, id: 13 }], NOTHING).selected?.id).toBe(12);
    expect(resolveSelection([POSTED], NOTHING, true).selected).toBeNull();
    expect(resolveSelection([COMPLETED], NOTHING).selected).toBeNull();
  });

  it('막 떠난 묶음은 상태가 바뀌어 올 때까지만 다시 고르지 않는다', () => {
    /** 마지막 준비됨 묶음을 막 떠난 선택. */
    const left = { ...NOTHING, skip: { id: READY.id, status: READY.status } };
    expect(resolveSelection([READY], left).selected).toBeNull();

    /** 완료됐다는 상태가 온 뒤의 선택. */
    const settled = resolveSelection([{ ...READY, status: 'completed', group: 'processed' }], left);
    expect([settled.selected, settled.selection.skip]).toEqual([null, null]);
    // 다른 창에서 되돌리면 다시 보인다.
    expect(resolveSelection([READY], settled.selection).selected?.id).toBe(READY.id);
    // 마지막 묶음을 게시했으면 게시됨으로 다시 보인다.
    expect(resolveSelection([{ ...READY, status: 'posted', group: 'posted' }], left).selected?.id).toBe(READY.id);
  });

  it('[완료]는 그 묶음을 떠나며 완료 명령을 보내고, 누구의 멘션인지 적은 되돌리기 토스트를 띄운다', () => {
    /** 일어난 일의 순서. */
    const calls: unknown[] = [];
    vi.stubGlobal('window', { stardraft: { send: (command: unknown) => calls.push(command) } });
    try {
      /** 창이 쓰는 행동. */
      let actions: ReviewActions | null = null;
      /** 훅이 돌려준 행동을 꺼내는 화면. */
      const Capture = () => {
        actions = useReviewActions({ selectBundle: () => {}, selectDiagnosis: () => {}, leave: (item) => calls.push(['leave', item]) });
        return null;
      };
      renderToStaticMarkup(<Capture />);
      actions!.complete(POSTED);
      expect(calls).toEqual([['leave', { kind: 'draft', id: 12 }], { type: 'complete-bundle', bundleId: 12 }]);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(completedBundleText(READY)).toBe('완료했습니다: 보낸 사람, 다른 사람님 멘션');
    expect(completedBundleText({ ...READY, assignment: { text: [], blockedByUnassignment: false } })).toBe('완료했습니다: 담당 업무 초안');
  });
});

describe('준비된 뒤의 변화', () => {
  /** 변화가 있는 준비됨 묶음. */
  const changed = (changes: BundleSnapshot['changes'], overrides: Partial<BundleSnapshot> = {}): BundleSnapshot => ({ ...READY, changes, ...overrides });

  it('변화가 있으면 초안 위 알림 줄에 "초안을 만든 뒤 새 글 2건 · 원문 수정됨 · 멘션 1건 사라짐"과 [다시 만들기]를 보인다', () => {
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([changed({ newWritingCount: 2, edited: true, goneMentionCount: 1 })])} />);

    expect(html).toMatch(/<div class="notice-line"[^>]*><span>초안을 만든 뒤 새 글 2건 · 원문 수정됨 · 멘션 1건 사라짐<\/span><button[^>]*>다시 만들기<\/button><\/div>/);
  });

  it('새 멘션과 변화가 함께 있으면 한 줄에 잇고, 변화가 없으면 알림 줄이 없다', () => {
    const both = renderToStaticMarkup(
      <PopoverContent snapshot={snapshot([changed({ newWritingCount: 1, edited: false, goneMentionCount: 0 }, { newMentionCount: 1 })])} />,
    );

    expect(both).toMatch(/<span>새 멘션 1건 · 초안을 만든 뒤 새 글 1건<\/span>/);
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />)).not.toContain('notice-line');
  });

  it('초안이 없는 묶음은 초안 위가 아니므로 변화를 알림 줄에 띄우지 않고, 새 멘션만 알린다', () => {
    /** 멘션 하나가 사라진 저장소 확인 필요 묶음. */
    const gone = bundle(1, { changes: { newWritingCount: 0, edited: false, goneMentionCount: 1 } });

    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([gone])} />)).not.toContain('notice-line');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([{ ...gone, newMentionCount: 1 }])} />)).toContain(
      '<div class="notice-line"><span>새 멘션 1건</span></div>',
    );
  });

  it('보던 묶음이 이미 답함으로 옮겨진 직후에는 초안을 그대로 보이고 "Flow에 이미 내 답이 있습니다 · 되돌리기"를 띄운다. 나중에 처리됨 목록에서 열면 띄우지 않는다', () => {
    /** 이미 답함으로 옮겨진 묶음. 초안은 그대로다. */
    const answered: BundleSnapshot = {
      ...READY,
      status: 'already-answered',
      group: 'processed',
      canRestore: true,
      draft: { ...READY.draft!, canEdit: false, canRegenerate: false, canPost: false },
    };
    const justMoved = renderToStaticMarkup(<BundleSections {...NO_POST} bundle={answered} windowKind="compact" sections={SECTIONS} movedWhileViewing />);
    const later = renderToStaticMarkup(<BundleSections {...NO_POST} bundle={answered} windowKind="compact" sections={SECTIONS} movedWhileViewing={false} />);

    expect(justMoved).toMatch(/<div class="notice-line"[^>]*><span>Flow에 이미 내 답이 있습니다<\/span><button[^>]*>되돌리기<\/button><\/div>/);
    expect(justMoved).toContain('실제 서비스에서는 다섯 번까지 다시 시도합니다.');
    expect(later).not.toContain('Flow에 이미 내 답이 있습니다');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([answered])} initialBundleId={4} />)).toContain('<span class="tag done">이미 답함</span>');
  });

  it('원문 사라짐 묶음은 상태 태그, 처리됨 안내, [되돌리기]를 보인다', () => {
    /** 원문 사라짐 묶음. */
    const gone: BundleSnapshot = { ...READY, status: 'source-gone', group: 'processed', canRestore: true };
    const text = textOf(<PopoverContent snapshot={snapshot([gone])} initialBundleId={4} />);

    expect(text).toContain('원문 사라짐');
    expect(text).toContain('Flow에서 멘션이 모두 사라져 처리했습니다.');
    expect(text).toContain('되돌리기');
  });

  it('원문 영역은 수정된 멘션에 "수정됨"을 붙이고, 새로 달린 글을 멘션 뒤에 "새 글"로 보인다', () => {
    /** 머리 댓글이 수정되고 새 대댓글이 달린 묶음. */
    const item = bundle(1, {
      mentions: [{ ...bundle(1).mentions[0]!, edited: true }],
      thread: [
        { authorName: '보낸 사람', place: 'comment', at: null, text: [{ text: '첫 질문입니다', mention: false }], attachments: [], mention: true, change: 'edited' },
        { authorName: '동료', place: 'reply', at: null, text: [{ text: '운영 환경 얘기예요', mention: false }], attachments: [], mention: false, change: 'new' },
      ],
    });
    const text = textOf(<PopoverContent snapshot={snapshot([item])} />);

    expect(text).toMatch(/보낸 사람 댓글 .*수정됨/);
    expect(text.indexOf('첫 질문입니다')).toBeLessThan(text.indexOf('운영 환경 얘기예요'));
    expect(text).toMatch(/동료 대댓글 새 글 운영 환경 얘기예요/);
  });

  it('스레드 보기는 새로 달린 글과 수정된 글에 태그를 붙인다', () => {
    const text = textOf(
      <ThreadList
        entries={[
          { authorName: '글쓴이', place: 'post', at: null, text: [{ text: '게시물 본문', mention: false }], attachments: [], mention: false, change: 'edited' },
          { authorName: '동료', place: 'reply', at: null, text: [{ text: '새 대댓글', mention: false }], attachments: [], mention: false, change: 'new' },
        ]}
      />,
    );

    expect(text).toMatch(/글쓴이 본문 수정됨 게시물 본문/);
    expect(text).toMatch(/동료 대댓글 새 글 새 대댓글/);
  });

  it('보던 묶음이 변화 감시로 이미 답함이 되면 다음 묶음으로 넘기지 않고 그 묶음을 계속 보이며, 되돌려도 그 묶음에 남는다', () => {
    /** 처음 연 창. 고른 묶음 없이 대기열 첫 묶음을 본다. */
    const first = resolveSelection([READY, bundle(5)], { id: null, skip: null, shown: null, moved: null });
    expect([first.selected?.id, first.movedWhileViewing]).toEqual([4, false]);

    /** 보던 묶음이 이미 답함으로 옮겨진 뒤의 묶음. */
    const moved: BundleSnapshot = { ...READY, status: 'already-answered', group: 'processed', canRestore: true };
    const second = resolveSelection([bundle(5), moved], first.selection);
    expect([second.selected?.id, second.movedWhileViewing]).toEqual([4, true]);
    const third = resolveSelection([bundle(5), moved], second.selection);
    expect([third.selected?.id, third.movedWhileViewing]).toEqual([4, true]);

    /** 되돌린 뒤. */
    const restored = resolveSelection([READY, bundle(5)], third.selection);
    expect([restored.selected?.id, restored.movedWhileViewing]).toEqual([4, false]);
  });

  it('원문 사라짐으로 옮겨져도 그 묶음을 계속 보인다', () => {
    const first = resolveSelection([READY, bundle(5)], { id: null, skip: null, shown: null, moved: null });
    /** 보던 묶음이 원문 사라짐으로 옮겨진 뒤의 묶음. */
    const gone: BundleSnapshot = { ...READY, status: 'source-gone', group: 'processed', canRestore: true };

    expect(resolveSelection([bundle(5), gone], first.selection).selected?.id).toBe(4);
  });

  it('보던 묶음이 그대로면 고르지 않고 보던 창은 예전처럼 대기열 첫 묶음을 따라가고, 처리됨 목록에서 연 묶음은 옮겨진 직후로 보지 않는다', () => {
    const first = resolveSelection([READY, bundle(5)], { id: null, skip: null, shown: null, moved: null });
    // 더 오래된 멘션의 새 묶음이 대기열 앞에 들어왔다.
    expect(resolveSelection([bundle(6), READY, bundle(5)], first.selection).selected?.id).toBe(6);

    /** 처리됨 목록에서 연 이미 답함 묶음. */
    const answered: BundleSnapshot = { ...READY, status: 'already-answered', group: 'processed', canRestore: true };
    expect(resolveSelection([bundle(5), answered], { id: 4, skip: null, shown: null, moved: null }).movedWhileViewing).toBe(false);
  });
});

describe('시험 폐지', () => {
  it('준비된 묶음은 [게시]를 두고 "시험" 표시·안내·[시험 끝내기]는 어느 창에도 없다. 재생성 메뉴와 [완료]는 그대로다', () => {
    /** 작은 창 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />);
    /** 펼친 창 HTML. */
    const expanded = renderToStaticMarkup(<ReviewContent snapshot={snapshot([READY])} initialBundleId={READY.id} />);

    expect(html).toMatch(/<button[^>]*>게시<\/button>/);
    expect(textOf(<PopoverContent snapshot={snapshot([READY])} />)).toContain('다시 만들기 ▾');
    expect(textOf(<PopoverContent snapshot={snapshot([READY])} />)).toContain('완료');
    for (const rendered of [html, expanded]) {
      expect(rendered).not.toContain('tag trial');
      expect(rendered).not.toContain('시험 끝내기');
      expect(rendered).not.toContain('Flow에는 아무것도 올라가지 않습니다');
    }
  });
});

describe('최근 멘션 확인', () => {
  /** 확인 창의 가짜 줄. 둘째는 이미 답한 멘션, 셋째는 이미 묶음이 있는 멘션, 넷째는 최소 기록만 남은 멘션이다. */
  const ROWS: ManualCheckRowSnapshot[] = [
    { kind: 'mention', alarmId: '104', senderName: '보낸 사람', projectTitle: '가짜 프로젝트', firstLine: '@테스트 사용자 배포 언제 되나요?', at: Date.UTC(2026, 9, 18, 2, 0), tags: [], missReasons: [] },
    { kind: 'mention', alarmId: '103', senderName: '다른 사람', projectTitle: null, firstLine: '@테스트 사용자 확인 부탁드립니다', at: Date.UTC(2026, 9, 10, 2, 0), tags: [{ kind: 'answered' }], missReasons: [] },
    { kind: 'mention', alarmId: '102', senderName: '세 번째', projectTitle: '가짜 프로젝트', firstLine: '이미 묶음이 있는 멘션', at: Date.UTC(2026, 9, 9, 2, 0), tags: [{ kind: 'bundle', bundleId: 7, status: 'posted' }], missReasons: [] },
    { kind: 'mention', alarmId: '101', senderName: '네 번째', projectTitle: '가짜 프로젝트', firstLine: '최소 기록만 남은 멘션', at: Date.UTC(2026, 9, 8, 2, 0), tags: [{ kind: 'archived' }], missReasons: [] },
  ];
  /** 이어 불러올 수 있는 확인 창. */
  const LOADED: NonNullable<ManualCheckSnapshot['sheet']> = { window: 'popover', tab: 'mentions', status: 'loaded', rows: ROWS, hasMore: true, loadingMore: false, moreFailure: null };
  /** 담당 업무 탭의 가짜 줄. 첫째는 감지에서 빠진 이유가 둘이고 이미 답했으며, 둘째는 이유가 없다. */
  const ASSIGNMENT_ROWS: ManualCheckRowSnapshot[] = [
    {
      kind: 'assignment',
      alarmId: '301',
      senderName: '업무 작성자',
      projectTitle: '백오피스',
      firstLine: '쿠폰 만료 처리 오류 수정',
      at: Date.UTC(2026, 9, 18, 9, 0),
      tags: [{ kind: 'answered' }, { kind: 'bundle', bundleId: 9, status: 'ready' }],
      missReasons: ['pre-feature-task', 'no-evidence'],
    },
    { kind: 'assignment', alarmId: '302', senderName: '다른 작성자', projectTitle: '백오피스', firstLine: '정산 화면 수정', at: Date.UTC(2026, 9, 17, 9, 0), tags: [{ kind: 'archived' }], missReasons: [] },
  ];
  /** 담당 업무 탭을 보는 모달. */
  const ASSIGNMENTS: NonNullable<ManualCheckSnapshot['sheet']> = { ...LOADED, tab: 'assignments', rows: ASSIGNMENT_ROWS, hasMore: false };

  /** 그린 HTML에서 [최근 멘션 확인] 버튼. */
  function checkButton(html: string): string | undefined {
    return html.match(/<button[^>]*>최근 멘션 확인<\/button>/)?.[0];
  }

  /** 확인 창를 그린 글자. */
  function sheetText(sheet: NonNullable<ManualCheckSnapshot['sheet']>): string {
    return textOf(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet } })} />);
  }

  it('빈 화면의 [최근 멘션 확인]은 쓸 수 있을 때만 켜고, "시험" 문구는 없다', () => {
    /** 빈 화면 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([])} />);
    expect(checkButton(html)).not.toContain('disabled');
    expect(html).not.toContain('최근 멘션으로 시험');
    expect(checkButton(renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: false, sheet: null } })} />))).toContain('disabled');
  });

  it('빈 화면에서 막힌 [최근 멘션 확인]은 이유를 툴팁이 아니라 본문 문구로 보이고, 쓸 수 있으면 문구가 없다', () => {
    /** 막힌 빈 화면 HTML. */
    const blocked = renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: false, sheet: null } })} />);
    expect(textOf(<div dangerouslySetInnerHTML={{ __html: blocked }} />)).toContain('멘션 감지를 시작하고 Flow 키를 쓸 수 있을 때 열 수 있습니다.');
    expect(checkButton(blocked)).not.toContain('title=');
    expect(textOf(<PopoverContent snapshot={snapshot([])} />)).not.toContain('열 수 있습니다.');
  });

  it('설정 "초안" 칸에 [최근 멘션 확인]을 두고, 쓸 수 없으면 끄고 그 까닭을 보인다', () => {
    /** 감지를 시작한 스냅숏. */
    const started = snapshot([]);
    expect(checkButton(renderToStaticMarkup(<DraftsSection snapshot={started} />))).not.toContain('disabled');
    /** 감지 전. */
    const before = snapshot([], { onboarding: { ...started.onboarding, detectionStarted: false }, manualCheck: { canOpen: false, sheet: null } });
    expect(checkButton(renderToStaticMarkup(<DraftsSection snapshot={before} />))).toContain('disabled');
    expect(textOf(<DraftsSection snapshot={before} />)).toContain('멘션 감지를 시작하고 Flow 키를 쓸 수 있을 때 열 수 있습니다.');
    expect(checkButton(renderToStaticMarkup(<DraftsSection snapshot={before} />))).not.toContain('title=');
    // 감지는 시작했지만 키를 쓸 수 없다.
    /** 키 문제. */
    const noKey = snapshot([], { manualCheck: { canOpen: false, sheet: null } });
    expect(checkButton(renderToStaticMarkup(<DraftsSection snapshot={noKey} />))).toContain('disabled');
    expect(textOf(<DraftsSection snapshot={noKey} />)).toContain('멘션 감지를 시작하고 Flow 키를 쓸 수 있을 때 열 수 있습니다.');
  });

  it('모달은 연 창에만 뜨고, 설정 창에서 연 모달은 설정 칸에 뜬다', () => {
    expect(sheetText(LOADED)).toContain('확인할 항목 고르기');
    expect(textOf(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: { ...LOADED, window: 'settings' } } })} />)).not.toContain('확인할 항목 고르기');
    expect(textOf(<DraftsSection snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: { ...LOADED, window: 'settings' } } })} />)).toContain('확인할 항목 고르기');
  });

  it('줄은 보낸 사람·Flow 프로젝트·첫 줄·시각과 상태 태그를 보이고 모두 고를 수 있다. 안내 문구가 있다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: LOADED } })} />);
    /** 그린 글자. */
    const text = sheetText(LOADED);

    expect(text).toContain('게시 전에는 Flow에 아무것도 올라가지 않습니다');
    expect(text).toContain('보낸 사람');
    expect(text).toContain('가짜 프로젝트');
    expect(text).toContain('@테스트 사용자 배포 언제 되나요?');
    expect(text).toContain('Flow 프로젝트 이름 모름');
    expect(text.match(/답함/g)).toHaveLength(1);
    expect(text).toContain('이미 묶음 있음 게시됨');
    expect(text.match(/처리됨/g)).toHaveLength(1);
    expect(html.match(/class="manual-check-choice"/g)).toHaveLength(4);
    expect(html).not.toMatch(/class="manual-check-choice"[^>]*disabled/);
  });

  it('[더 보기]는 더 있을 때만 보이고, 이어 불러오는 중에는 눌 수 없다. 끝이면 "더 이상 없음"을 보인다', () => {
    expect(sheetText(LOADED)).toContain('더 보기');
    expect(sheetText(LOADED)).not.toContain('더 이상 없음');
    expect(sheetText({ ...LOADED, hasMore: false })).not.toContain('더 보기');
    expect(sheetText({ ...LOADED, hasMore: false })).toContain('더 이상 없음');
    /** 이어 불러오는 중. */
    const loadingMore = renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: { ...LOADED, loadingMore: true } } })} />);
    expect(loadingMore.match(/<button[^>]*>더 보기<\/button>/)?.[0]).toContain('disabled');
    expect(textOf(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: { ...LOADED, loadingMore: true } } })} />)).toContain('더 불러오는 중입니다.');
    expect(sheetText({ ...LOADED, moreFailure: 'rate-limited' })).toContain('Flow 요청이 많습니다');
  });

  it('불러오는 중, 불러오지 못한 까닭 네 가지, 멘션 없음을 보인다. 실패하면 [다시 불러오기]가 있다', () => {
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'loading' })).toContain('최근 멘션을 불러오는 중입니다.');
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'loading' })).not.toContain('다시 불러오기');
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'failed', reason: 'no-key' })).toContain('Flow 개인 API 키가 없어');
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'failed', reason: 'unauthorized' })).toContain('Flow가 키를 받지 않아');
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'failed', reason: 'network' })).toContain('Flow에 연결하지 못했습니다');
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'failed', reason: 'rate-limited' })).toContain('Flow 요청이 많습니다');
    expect(sheetText({ window: 'popover', tab: 'mentions', status: 'failed', reason: 'network' })).toContain('다시 불러오기');
    expect(sheetText({ ...LOADED, rows: [], hasMore: false })).toContain('확인할 수 있는 최근 멘션이 없습니다.');
  });

  it('Esc와 [닫기]는 모달을 닫는 명령을 보내고, 줄을 고르면 그 알림으로 고르는 명령을 보낸다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 모달이 그린 요소. 훅을 쓰지 않아 함수로 직접 부른다. */
      const element = ManualCheckModal({ sheet: LOADED });
      /** 요소 트리에서 조건에 맞는 요소를 모두 찾는다. */
      const find = (node: unknown, match: (props: Record<string, unknown>) => boolean): Record<string, unknown>[] => {
        if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
        if (typeof node !== 'object' || node === null || !('props' in node)) return [];
        /** 요소의 속성. */
        const props = (node as { props: Record<string, unknown> }).props;
        return [...(match(props) ? [props] : []), ...find(props.children, match)];
      };

      /** Esc를 받으면 `onClose`를 부르는 모달 틀. */
      const [dialog] = find(element, (props) => props.labelledBy === 'manual-check-title');
      expect(send).not.toHaveBeenCalled();
      (dialog!.onClose as () => void)();
      expect(send).toHaveBeenLastCalledWith({ type: 'close-manual-check' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('모달 위쪽에 "멘션 | 담당 업무" 탭이 있고 멘션 탭이 기본으로 선택된다. 탭마다 안내 문구가 다르다', () => {
    /** 멘션 탭을 그린 HTML. */
    const mentions = renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: LOADED } })} />);
    expect(mentions).toMatch(/<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*>멘션<\/button>/);
    expect(mentions).toMatch(/<button[^>]*role="tab"[^>]*aria-selected="false"[^>]*>담당 업무<\/button>/);
    expect(sheetText(LOADED)).not.toContain('알림이 오기 전에 배정된 업무');
    /** 담당 업무 탭을 그린 HTML. */
    const assignments = renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: ASSIGNMENTS } })} />);
    expect(assignments).toMatch(/<button[^>]*role="tab"[^>]*aria-selected="true"[^>]*>담당 업무<\/button>/);
    // 알림이 없는 업무는 나오지 않는 한계를 안내한다.
    expect(sheetText(ASSIGNMENTS)).toContain('알림이 오기 전에 배정된 업무나 알림이 없는 업무는 목록에 없습니다');
    expect(sheetText(ASSIGNMENTS)).toContain('게시 전에는 Flow에 아무것도 올라가지 않습니다');
  });

  it('담당 업무 줄은 작성자·프로젝트·업무 제목·시각과 상태 태그, 감지에서 빠진 이유 태그를 보이고 모두 고를 수 있다', () => {
    /** 그린 HTML. */
    const html = renderToStaticMarkup(<PopoverContent snapshot={snapshot([], { manualCheck: { canOpen: true, sheet: ASSIGNMENTS } })} />);
    /** 그린 글자. */
    const text = sheetText(ASSIGNMENTS);

    expect(text).toContain('업무 작성자');
    expect(text).toContain('백오피스');
    expect(text).toContain('쿠폰 만료 처리 오류 수정');
    expect(text).toContain('기능 시작 전 업무');
    expect(text).toContain('배정 근거 없음');
    expect(text).not.toContain('기능 시작 전 배정');
    expect(text).not.toContain('자기 작성 업무');
    expect(text.match(/답함/g)).toHaveLength(1);
    expect(text).toContain('이미 묶음 있음 준비됨');
    expect(text.match(/처리됨/g)).toHaveLength(1);
    // 빠진 이유는 경고색 태그로 보인다.
    expect(html).toContain('<span class="tag warn">기능 시작 전 업무</span>');
    expect(html.match(/class="manual-check-choice"/g)).toHaveLength(2);
    expect(html).not.toMatch(/class="manual-check-choice"[^>]*disabled/);
    // 멘션 줄에는 빠진 이유 태그가 없다.
    expect(sheetText(LOADED)).not.toContain('기능 시작 전');
  });

  it('감지에서 빠진 이유 네 가지가 각자 태그로 보인다', () => {
    /** 이유 네 가지를 모두 가진 줄. */
    const row: ManualCheckRowSnapshot = { ...ASSIGNMENT_ROWS[1]!, tags: [], missReasons: ['pre-feature-task', 'pre-feature-assignment', 'self-authored', 'no-evidence'] };
    /** 그린 글자. */
    const text = sheetText({ ...ASSIGNMENTS, rows: [row] });
    for (const label of ['기능 시작 전 업무', '기능 시작 전 배정', '자기 작성 업무', '배정 근거 없음']) expect(text).toContain(label);
  });

  it('담당 업무 탭은 자기 불러오는 중·실패 문구와 [다시 불러오기], 목록 없음 문구, [더 보기]를 가진다', () => {
    expect(sheetText({ window: 'popover', tab: 'assignments', status: 'loading' })).toContain('담당 업무를 불러오는 중입니다.');
    expect(sheetText({ window: 'popover', tab: 'assignments', status: 'loading' })).not.toContain('다시 불러오기');
    /** 실패한 담당 업무 탭. */
    const failed = (reason: 'no-key' | 'unauthorized' | 'network' | 'rate-limited' | 'unexpected') => sheetText({ window: 'popover', tab: 'assignments', status: 'failed', reason });
    expect(failed('no-key')).toContain('Flow 개인 API 키가 없어 담당 업무를 불러오지 못했습니다.');
    expect(failed('unauthorized')).toContain('Flow가 키를 받지 않아 담당 업무를 불러오지 못했습니다.');
    expect(failed('network')).toContain('Flow에 연결하지 못했습니다');
    expect(failed('rate-limited')).toContain('Flow 요청이 많습니다');
    expect(failed('unexpected')).toContain('담당 업무를 불러오지 못했습니다.');
    expect(failed('network')).toContain('다시 불러오기');
    // 실패해도 탭은 그대로 보여 다른 탭으로 옮길 수 있다.
    expect(failed('network')).toContain('멘션');
    expect(sheetText({ ...ASSIGNMENTS, rows: [], hasMore: false })).toContain('고를 수 있는 담당 업무가 없습니다.');
    expect(sheetText({ ...ASSIGNMENTS, hasMore: true })).toContain('더 보기');
    expect(sheetText(ASSIGNMENTS)).toContain('더 이상 없음');
    expect(sheetText({ ...ASSIGNMENTS, hasMore: true, moreFailure: 'rate-limited' })).toContain('Flow 요청이 많습니다');
  });

  it('탭을 누르면 탭 전환 명령을 보내고, 이미 보는 탭은 보내지 않는다. 줄을 고르면 그 알림으로 고르는 명령을 보낸다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 요소 트리에서 조건에 맞는 요소의 속성을 모두 찾는다. */
      const find = (node: unknown, match: (props: Record<string, unknown>) => boolean): Record<string, unknown>[] => {
        if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
        if (typeof node !== 'object' || node === null || !('props' in node)) return [];
        /** 요소의 속성. */
        const props = (node as { props: Record<string, unknown> }).props;
        return [...(match(props) ? [props] : []), ...find(props.children, match)];
      };
      /** 멘션 탭을 보는 모달이 그린 요소. */
      const element = ManualCheckModal({ sheet: LOADED });
      /** 탭 단추. */
      const tabs = find(element, (props) => props.role === 'tab');
      expect(tabs).toHaveLength(2);
      (tabs[0]!.onClick as () => void)();
      expect(send).not.toHaveBeenCalled();
      (tabs[1]!.onClick as () => void)();
      expect(send).toHaveBeenLastCalledWith({ type: 'select-manual-check-tab', tab: 'assignments' });

      /** 담당 업무 탭을 보는 모달이 그린 요소의 탭 단추. */
      const assignmentTabs = find(ManualCheckModal({ sheet: ASSIGNMENTS }), (props) => props.role === 'tab');
      (assignmentTabs[0]!.onClick as () => void)();
      expect(send).toHaveBeenLastCalledWith({ type: 'select-manual-check-tab', tab: 'mentions' });
      (assignmentTabs[1]!.onClick as () => void)();
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('배정 시각이 추정인 담당 업무 묶음은 상세에서 "추정"으로 표시하고, 근거 시각이나 멘션 묶음에는 표시하지 않는다', () => {
    /** 추정 배정 시각을 가진 담당 업무 묶음. */
    const estimated: BundleSnapshot = { ...READY, id: 21, assignment: { text: [], assignedAt: Date.UTC(2026, 9, 20, 0, 1), assignedAtEstimated: true } };
    /** 근거 시각을 가진 담당 업무 묶음. */
    const evidenced: BundleSnapshot = { ...READY, id: 22, assignment: { text: [], assignedAt: Date.UTC(2026, 9, 20, 0, 1) } };
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([estimated])} />)).toContain('<span class="tag manual">추정</span>');
    expect(textOf(<PopoverContent snapshot={snapshot([estimated])} />)).toContain('배정 시각');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([evidenced])} />)).not.toContain('추정');
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />)).not.toContain('배정 시각');
  });

  it('수동 요청 묶음은 상세 머리에 "수동 요청" 태그를 보이고, 자동 감지 묶음에는 붙이지 않는다', () => {
    /** 수동 요청 묶음. */
    const manual: BundleSnapshot = { ...READY, id: 12, manual: true };
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([manual])} />)).toContain('<span class="tag manual">수동 요청</span>');
    expect(renderToStaticMarkup(<ReviewContent snapshot={snapshot([manual, READY])} initialBundleId={12} />).match(/<span class="tag manual">수동 요청<\/span>/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<PopoverContent snapshot={snapshot([READY])} />)).not.toContain('수동 요청');
  });
});

it('담당 업무 초안의 출처와 업무 본문을 기존 검토 화면에 표시한다', () => {
  /** 직접 멘션이 없는 담당 업무 초안. */
  const item = bundle(91, { ...READY, id: 91, mentions: [], assignment: { text: [{ text: '업무 본문 요청', mention: false }] }, senderNames: ['업무 작성자'] });
  /** 펼친 검토 화면. */
  const html = renderToStaticMarkup(<ReviewContent snapshot={snapshot([item])} initialBundleId={91} />);
  expect(html).toContain('담당 업무 초안');
  expect(html).toContain('업무 본문 요청');
  expect(html).not.toContain('멘션 0건');
});

it('담당 업무 게시 카운트다운을 직접 멘션으로 표시하지 않는다', () => {
  /** 받는 사람을 제거한 담당 업무 게시 대기. */
  const item = bundle(91, { ...READY, id: 91, assignment: { text: [] }, mentions: [], status: 'posting',
    posting: { phase: 'countdown', endsAt: Date.now() + 5000 }, draft: { ...READY.draft!, recipients: [], canEdit: false, canPost: false } });
  /** 실제 검토 화면의 카운트다운 문구. */
  const text = textOf(<ReviewContent snapshot={snapshot([item])} initialBundleId={91} />);
  expect(text).toContain('뒤 게시합니다: 담당 업무 초안');
  expect(text).not.toContain('님 멘션');
});

it('배정 후 이미 답한 담당 업무를 처리됨에서 담당 업무의 이미 답함으로 표시한다', () => {
  /** 초안 없이 처리한 담당 업무. */
  const item = bundle(92, { ...READY, id: 92, mentions: [], assignment: { text: [{ text: '업무 본문 요청', mention: false }] }, senderNames: ['업무 작성자'],
    status: 'already-answered', group: 'processed', canRestore: true, draft: null });
  /** 펼친 검토 화면의 글. */
  const text = textOf(<ReviewContent snapshot={snapshot([item])} initialBundleId={92} />);
  expect(text).toContain('이미 답함');
  expect(text).toContain('배정 이후 Flow에 내 답이 있어 초안 없이 처리했습니다.');
  expect(text).toContain('되돌리기');
});

it('본문 멘션과 합쳐진 담당 업무 초안은 검토 대상 하나로 두 감지 사유를 보이고 본문을 한 번만 보인다', () => {
  /** 같은 본문의 멘션과 담당자 지정을 합친 초안. */
  const item = bundle(93, { ...READY, id: 93, place: 'post', assignment: { text: [{ text: '업무 본문 요청', mention: false }] }, senderNames: ['업무 작성자'],
    mentions: [{ senderName: '업무 작성자', place: 'post', at: 0, text: [{ text: '업무 본문 요청', mention: false }], edited: false }] });
  /** 펼친 검토 화면의 글. */
  const text = textOf(<ReviewContent snapshot={snapshot([item])} initialBundleId={93} />);
  expect(text).toContain('담당 업무 초안 · 본문 멘션');
  expect(text.split('업무 본문 요청')).toHaveLength(2);
  /** 작은 창의 글. */
  const popover = textOf(<PopoverContent snapshot={snapshot([item])} />);
  expect(popover).toContain('담당 업무 초안 · 본문 멘션');
});

it('검토 중 담당자에서 제외된 담당 업무 초안은 초안을 보이되 제외 사유와 게시 불가를 상세 머리에 보이고 다시 만들기를 두지 않는다', () => {
  /** 담당 해제로 게시를 막은 준비된 초안. */
  const item = bundle(94, { ...READY, id: 94, mentions: [], assignment: { text: [{ text: '업무 본문 요청', mention: false }], blockedByUnassignment: true },
    senderNames: ['업무 작성자'], changes: { newWritingCount: 1, edited: false, goneMentionCount: 0 },
    draft: { ...READY.draft!, canPost: false, canRegenerate: false } });
  for (const view of [<PopoverContent snapshot={snapshot([item])} />, <ReviewContent snapshot={snapshot([item])} initialBundleId={94} />]) {
    /** 화면의 글. */
    const text = textOf(view);
    expect(text).toContain('담당자에서 제외되어 게시할 수 없습니다');
    expect(text).not.toContain('다시 만들기');
    expect(renderToStaticMarkup(view).match(/<button[^>]*>게시<\/button>/)?.[0]).toContain('disabled');
  }
});

it('게시 실패한 담당 업무 초안도 담당자에서 제외되면 [다시 게시]가 꺼진 까닭으로 제외 사유를 보인다', () => {
  /** 게시 실패 뒤 담당 해제로 막힌 초안. */
  const item = bundle(96, { ...READY, id: 96, mentions: [], assignment: { text: [], blockedByUnassignment: true }, senderNames: ['업무 작성자'],
    status: 'post-failed', group: 'failed', postFailure: 'no-response', draft: { ...READY.draft!, canPost: false, canRegenerate: false } });
  /** 펼친 검토 화면의 글. */
  const text = textOf(<ReviewContent snapshot={snapshot([item])} initialBundleId={96} />);
  expect(text).toContain('담당자에서 제외되어 게시할 수 없습니다');
});

it('생성 중 담당자에서 제외된 담당 업무는 처리됨의 담당 해제로 보이고 되돌릴 수 있다', () => {
  /** 초안 없이 멈춘 담당 업무. */
  const item = bundle(95, { ...READY, id: 95, mentions: [], assignment: { text: [{ text: '업무 본문 요청', mention: false }], blockedByUnassignment: true },
    senderNames: ['업무 작성자'], status: 'unassigned', group: 'processed', canRestore: true, draft: null });
  /** 펼친 검토 화면의 글. */
  const text = textOf(<ReviewContent snapshot={snapshot([item])} initialBundleId={95} />);
  expect(text).toContain('담당 해제');
  expect(text).toContain('담당자에서 제외되어 초안을 만들지 않았습니다.');
  expect(text).toContain('되돌리기');
});

describe('펼친 창: 진단', () => {
  /** 감지 시각. 2026-11-26 09:50(이 PC 시간대와 무관하게 같은 날로 보이도록 시각 글자는 따로 비교하지 않는다). */
  const DETECTED_AT = new Date(2026, 10, 26, 9, 50).getTime();
  /** 화면을 그리는 기본 시각. 감지한 날 오후라서 감지 시각이 시각만 보인다. 어느 날에 돌려도 같은 결과가 나오도록 시계를 고정한다. */
  const SAME_DAY_NOW = new Date(2026, 10, 26, 15, 0).getTime();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(SAME_DAY_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** 가짜 진단. 실제 오류가 아니다. 기본은 저장소 매핑 필요다. */
  function diagnosis(id: number, overrides: Partial<DiagnosisSnapshot> = {}): DiagnosisSnapshot {
    return {
      id,
      projectId: '11',
      origin: 'new',
      title: `시험 오류 ${id}`,
      detectedAt: DETECTED_AT,
      status: 'repo-check-needed',
      repoWait: { kind: 'unmapped', waitingCount: 2 },
      progress: null,
      report: null,
      failure: null,
      canRetryWithoutReproduction: false,
      rediagnosing: false,
      directives: [],
      rediagnosisFailure: null,
      completedAt: null,
      canExport: false,
      exporting: false,
      canRestore: false,
      lastExportedPath: null,
      canOpenInSentry: true,
      attachments: [],
      reproductionAllowed: false,
      issue: {
        shortId: `WEB-${id}`,
        culprit: 'app/checkout',
        level: 'error',
        environment: 'production',
        firstSeen: DETECTED_AT,
        lastSeen: null,
        count: 3,
        userCount: 1,
        platform: 'javascript',
        organizationName: '가짜 조직',
        projectName: '가짜 프로젝트',
      },
      ...overrides,
    };
  }

  /** 진단을 넣은 스냅숏. */
  function withDiagnoses(diagnoses: DiagnosisSnapshot[], bundles: BundleSnapshot[] = []): AppSnapshot {
    return snapshot(bundles, { review: { bundles, diagnoses, sections: SECTIONS, repoPicker: null } });
  }

  it('목록은 `진단 n` 묶음이 `초안 n` 위에 오고, 진단 줄에 오류 제목·감지 시각·`프로젝트 · 자리`·상태 태그가 보인다', () => {
    const text = textOf(
      <ReviewContent
        snapshot={withDiagnoses([diagnosis(1), diagnosis(2, { status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 1 } })], [bundle(7)])}
        initialDiagnosisId={1}
      />,
    );

    expect(text).toMatch(/진단 2 시험 오류 1 \S+ \S+ 가짜 프로젝트 · app\/checkout 저장소 매핑 필요 시험 오류 2 \S+ \S+ 가짜 프로젝트 · app\/checkout 대기 초안 1 /);
  });

  it('감지한 날이 지나면 목록의 감지 시각에 날짜가 붙는다', () => {
    vi.setSystemTime(new Date(2026, 10, 28, 9, 0).getTime());
    const text = textOf(<ReviewContent snapshot={withDiagnoses([diagnosis(1)])} initialDiagnosisId={1} />);

    expect(text).toMatch(/진단 1 시험 오류 1 11월 26일 \S+ \S+ 가짜 프로젝트 · app\/checkout/);
  });

  it('저장소 매핑 필요 진단의 상세는 `오류 정보`와 노란 바닥 줄(진단용 글, 주 버튼 하나, 치우는 버튼 없음)이다', () => {
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([diagnosis(1)])} initialDiagnosisId={1} />);
    const text = textOf(<ReviewContent snapshot={withDiagnoses([diagnosis(1)])} initialDiagnosisId={1} />);

    expect(text).toContain('가짜 프로젝트 · 신규 ·');
    expect(text).toContain('오류 정보 난 자리 app/checkout 발생 수 3회 · 사용자 1명 짧은 ID WEB-1 조직 / 프로젝트 가짜 조직 / 가짜 프로젝트 환경 production 레벨 error');
    expect(text).toContain('이 프로젝트에 연결한 저장소가 없습니다. 매핑하면 기다리는 오류 2건을 진단합니다.');
    /** 바닥 줄. */
    const footer = /<footer class="review-foot warn expanded">[\s\S]*<\/footer>/.exec(markup)?.[0] ?? '';
    expect(footer.match(/<button/g)).toHaveLength(1);
    expect(footer).toMatch(/<button[^>]*class="btn primary"[^>]*>저장소 매핑하기<\/button>/);
    expect(footer).not.toContain('무시');
  });

  it('저장소 확인 필요 진단은 찾을 수 없는 폴더와 [매핑 고치기]를 보인다', () => {
    const missing = diagnosis(1, { repoWait: { kind: 'missing-folder', path: '/fake/gone', waitingCount: 1 } });
    const text = textOf(<ReviewContent snapshot={withDiagnoses([missing])} initialDiagnosisId={1} />);

    expect(text).toContain('저장소 확인 필요');
    expect(text).toContain('연결한 저장소 폴더를 찾을 수 없습니다. /fake/gone 폴더가 돌아오거나 매핑을 고치면 이어 갑니다. 매핑 고치기');
  });

  it('대기 진단은 `대기` 태그와 기다린다는 바닥 줄을 보이고 노란 바닥 줄은 없다', () => {
    const markup = renderToStaticMarkup(
      <ReviewContent snapshot={withDiagnoses([diagnosis(1, { status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 2 } })])} initialDiagnosisId={1} />,
    );

    expect(markup).toContain('<span class="tag generating">대기</span>');
    expect(markup).toContain('차례를 기다리는 중입니다.');
    expect(markup).not.toContain('review-foot warn');
  });

  /** 가짜 보고서. 읽기 전용 진단이라 재현은 불가(허용 안 됨)다. */
  const REPORT: NonNullable<DiagnosisSnapshot['report']> = {
    summary: '빈 주문 목록에서 첫 항목을 읽어 오류가 납니다.',
    reproduction: { result: 'impossible', impossibleReason: 'not-allowed', method: '', steps: [] },
    cause: { text: '빈 배열을 확인하지 않습니다. [근거 1]', confidence: 'medium' },
    improvements: ['빈 목록을 먼저 확인합니다.'],
    openQuestions: ['빈 목록이 언제 오는지 모릅니다.'],
    evidence: [{ id: 1, explanation: '첫 항목을 읽는 자리', repository: '/fake/web', path: 'src/order.ts', startLine: 4, endLine: 6, located: true }],
    event: { release: 'web@1.2.0', firstRelease: 'web@1.0.0', lastRelease: null, sourceMaps: 'applied', missingData: [], stackHead: [] },
    run: {
      repository: '/fake/web',
      headCommit: 'a'.repeat(40),
      uncommittedChanges: false,
      agent: 'claude-code',
      cliVersion: '2.1.300',
      reproductionAllowed: false,
      durationMs: 134_000,
      createdAt: DETECTED_AT,
      mcpServers: null,
    },
    priorDiagnosis: null,
    omittedAttachments: 0,
  };

  it('대기 진단의 상세는 `진행`에 "앞에 n개가 있습니다."를 보이고 바닥 줄에 [취소]가 있다', () => {
    const markup = renderToStaticMarkup(
      <ReviewContent snapshot={withDiagnoses([diagnosis(1, { status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 2 } })])} initialDiagnosisId={1} />,
    );
    const text = textOf(
      <ReviewContent snapshot={withDiagnoses([diagnosis(1, { status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 2 } })])} initialDiagnosisId={1} />,
    );

    expect(text).toContain('진행 앞에 2개가 있습니다. 오류 정보');
    expect(markup).toMatch(/<footer class="review-foot"><span class="small muted">차례를 기다리는 중입니다.<\/span><span class="spacer"><\/span><button[^>]*>취소<\/button><\/footer>/);
  });

  it('진행 중 진단은 `진단 중` 태그와 단계·읽은 파일 수, "진단하는 중입니다 · n분 지남"과 [취소]를 보인다', () => {
    /** 3분 전에 시작한 진단. */
    const running = diagnosis(1, {
      status: 'running',
      repoWait: null,
      progress: { status: 'running', step: '파일 읽는 중: order.ts', filesRead: 4, startedAt: Date.now() - 3 * 60_000 - 5_000 },
    });
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([running])} initialDiagnosisId={1} />);
    const text = textOf(<ReviewContent snapshot={withDiagnoses([running])} initialDiagnosisId={1} />);

    expect(markup).toContain('<span class="tag generating">진단 중</span>');
    expect(text).toContain('진행 파일 읽는 중: order.ts 읽은 파일 4개');
    expect(text).toContain('진단하는 중입니다 · 3분 지남 취소');
  });

  describe('시간 연장 묻기', () => {
    /** 재현하는 진단이 연장을 묻거나 마무리를 기다리는 중인 진단. */
    const extending = (extension: { phase: 'asking' | 'wrapping-up'; canSteer: boolean }, overrides: Partial<DiagnosisSnapshot> = {}) =>
      diagnosis(1, {
        status: 'running',
        repoWait: null,
        progress: { status: 'running', step: '재현 중', filesRead: 4, startedAt: Date.now() - 16 * 60_000, extension },
        ...overrides,
      });
    /** 그린 HTML에서 태그를 지운 글자. 공백은 하나로 줄인다. */
    const flat = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

    it('묻는 동안 목록 태그에 노란 `확인 필요`가 `진단 중` 앞에 붙고, 묻지 않는 진행 중과 마무리 기다림에는 붙지 않는다', () => {
      /** 목록의 태그 줄. */
      const tags = (item: DiagnosisSnapshot) => /<span class="tag[^"]*">[^<]*<\/span>(<span class="tag[^"]*">[^<]*<\/span>)*/.exec(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([item])} initialDiagnosisId={1} />))?.[0];

      expect(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([extending({ phase: 'asking', canSteer: true })])} initialDiagnosisId={1} />)).toContain(
        '<span class="tag warn">확인 필요</span><span class="tag generating">진단 중</span>',
      );
      expect(tags(extending({ phase: 'wrapping-up', canSteer: true }))).not.toContain('확인 필요');
      const plain = diagnosis(1, { status: 'running', repoWait: null, progress: { status: 'running', step: '재현 중', filesRead: 0, startedAt: Date.now() } });
      expect(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([plain])} initialDiagnosisId={1} />)).not.toContain('확인 필요');
    });

    it('묻는 동안 노란 바닥 줄에 글과 [멈추기] · 주 버튼 [계속 진행]이 보인다. 전달이 되는 에이전트는 답이 없으면 보고서를 마무리한다', () => {
      const markup = renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={extending({ phase: 'asking', canSteer: true })} />);

      expect(markup).toContain('review-foot warn expanded');
      expect(markup).toContain('<strong>5분 뒤 멈춥니다. 계속할까요?</strong>');
      expect(flat(markup)).toContain('5분 뒤 멈춥니다. 계속할까요? 계속하면 10분을 더 씁니다. 답이 없으면 지금까지 알아낸 것으로 보고서를 마무리합니다. 멈추기 계속 진행');
      expect(markup).toMatch(/<button[^>]*class="btn"[^>]*>멈추기<\/button><button[^>]*class="btn primary"[^>]*>계속 진행<\/button>/);
    });

    it('전달이 안 되는 에이전트는 글의 둘째 문장이 "멈추거나 답이 없으면 보고서 없이 끝납니다."다', () => {
      const text = flat(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={extending({ phase: 'asking', canSteer: false })} />));

      expect(text).toContain('계속하면 10분을 더 씁니다. 멈추거나 답이 없으면 보고서 없이 끝납니다.');
      expect(text).not.toContain('마무리합니다');
    });

    it('작은 창의 노란 바닥 줄은 글을 윗줄에, 버튼을 아랫줄에 둔다', () => {
      const markup = renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={extending({ phase: 'asking', canSteer: true })} windowKind="compact" />);

      expect(markup).toContain('review-foot warn compact');
      expect(flat(renderToStaticMarkup(<PopoverContent snapshot={withDiagnoses([extending({ phase: 'asking', canSteer: true })])} initialDiagnosisId={1} />))).toContain('계속 진행');
    });

    it('마무리를 기다리는 동안 바닥 줄은 "보고서를 마무리하는 중입니다. 5분 안에 끝납니다."와 [취소]다', () => {
      const markup = renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={extending({ phase: 'wrapping-up', canSteer: true })} />);

      expect(markup).toMatch(/<footer class="review-foot"><span class="small muted">보고서를 마무리하는 중입니다. 5분 안에 끝납니다.<\/span><span class="spacer"><\/span><button[^>]*>취소<\/button><\/footer>/);
      expect(markup).not.toContain('warn');
    });

    it('다시 진단하는 중에도 묻는 줄이 먼저 보이고, 묻지 않을 때는 다시 진단 글이 보인다', () => {
      /** 다시 진단하는 중에 연장을 묻는 진단. */
      const rediagnosing = extending({ phase: 'asking', canSteer: true }, { rediagnosing: true });

      expect(flat(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={rediagnosing} />))).toContain('5분 뒤 멈춥니다');
      expect(flat(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={{ ...rediagnosing, progress: { status: 'running', step: '재현 중', filesRead: 0, startedAt: Date.now() } }} />))).toContain('다시 진단하는 중입니다.');
    });

    it('[멈추기]와 [계속 진행]은 그 진단의 명령을 보낸다', () => {
      /** main으로 보낸 명령. */
      const send = vi.fn();
      vi.stubGlobal('window', { stardraft: { send } });
      try {
        for (const button of pressables(DiagnosisFooter({ ...NO_FINISH, diagnosis: extending({ phase: 'asking', canSteer: true }) }))) (button.onClick as () => void)();

        expect(send.mock.calls.map(([command]) => command)).toEqual([
          { type: 'stop-diagnosis', diagnosisId: 1 },
          { type: 'continue-diagnosis', diagnosisId: 1 },
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('시간 초과로 실패한 재현하던 진단에만 [재현 없이 다시 시도]가 주 버튼 [다시 시도] 앞에 보이고 그 명령을 보낸다', () => {
      /** 시간 초과로 실패한 진단. */
      const failed = (canRetryWithoutReproduction: boolean) =>
        diagnosis(2, { status: 'failed', repoWait: null, failure: { reason: 'timed-out', detail: null, lastStep: '재현 중' }, canRetryWithoutReproduction });

      expect(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={failed(true)} />)).toMatch(
        /<footer class="review-foot"><span class="spacer"><\/span><button[^>]*class="btn"[^>]*>재현 없이 다시 시도<\/button><button[^>]*class="btn primary"[^>]*>다시 시도<\/button><button[^>]*class="btn"[^>]*>완료<\/button><\/footer>/,
      );
      expect(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={failed(false)} />)).not.toContain('재현 없이 다시 시도');

      /** main으로 보낸 명령. */
      const send = vi.fn();
      vi.stubGlobal('window', { stardraft: { send } });
      try {
        for (const button of pressables(DiagnosisFooter({ ...NO_FINISH, diagnosis: failed(true) }))) (button.onClick as () => void)();

        expect(send.mock.calls.map(([command]) => command)).toEqual([
          { type: 'retry-diagnosis-without-reproduction', diagnosisId: 2 },
          { type: 'retry-diagnosis', diagnosisId: 2 },
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('진단 실패는 `진단 실패` 태그와 빨간 오류 상자(사유와 마지막 단계), 오른쪽에 주 버튼 [다시 시도]와 [완료]를 보인다', () => {
    /** 시간 초과로 실패한 진단. */
    const failed = diagnosis(1, { status: 'failed', repoWait: null, failure: { reason: 'timed-out', detail: null, lastStep: '오류 진단하는 중' } });
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([failed])} initialDiagnosisId={1} />);

    expect(markup).toContain('<span class="tag failed">진단 실패</span>');
    expect(markup).toContain('<div class="failure-box"><strong>에이전트가 정해진 시간 안에 끝내지 못해 멈췄습니다.</strong><p class="failure-detail">마지막 단계: 오류 진단하는 중</p></div>');
    expect(markup).toMatch(/<footer class="review-foot"><span class="spacer"><\/span><button[^>]*class="btn primary"[^>]*>다시 시도<\/button><button[^>]*class="btn"[^>]*>완료<\/button><\/footer>/);
  });

  it('진단 실패의 사유 문장은 초안 대신 진단을 가리키고, Sentry 조회 실패도 쉬운 말로 보인다', () => {
    /** 사유만 다른 진단 실패. */
    const failedWith = (reason: NonNullable<DiagnosisSnapshot['failure']>['reason']) =>
      textOf(
        <ReviewContent
          snapshot={withDiagnoses([diagnosis(1, { status: 'failed', repoWait: null, failure: { reason, detail: null, lastStep: null } })])}
          initialDiagnosisId={1}
        />,
      );

    expect(failedWith('cancelled')).toContain('취소함: 진단을 취소했습니다.');
    expect(failedWith('sentry-unavailable')).toContain('Sentry에서 오류 데이터를 가져오지 못했습니다.');
    expect(failedWith('secret-evidence')).toContain('비밀 파일을 근거로 듦');
  });

  it('진단 실패의 [다시 시도]와 대기의 [취소]는 그 진단의 명령을 보내고, 진단 실패의 [완료]는 완료를 알린다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 요소 트리에서 누를 수 있는 요소를 모두 찾는다. */
      const find = (node: unknown): Record<string, unknown>[] => {
        if (Array.isArray(node)) return node.flatMap((child) => find(child));
        if (typeof node !== 'object' || node === null || !('props' in node)) return [];
        /** 요소의 속성. */
        const props = (node as { props: Record<string, unknown> }).props;
        return [...(typeof props.onClick === 'function' ? [props] : []), ...find(props.children)];
      };
      /** [완료]를 알린 횟수. */
      const onComplete = vi.fn();
      for (const button of find(DiagnosisFooter({ ...NO_FINISH, onComplete, diagnosis: diagnosis(3, { status: 'failed', repoWait: null }) }))) (button.onClick as () => void)();
      for (const button of find(DiagnosisFooter({ ...NO_FINISH, diagnosis: diagnosis(4, { status: 'queued', repoWait: null }) }))) (button.onClick as () => void)();

      expect(send.mock.calls.map(([command]) => command)).toEqual([
        { type: 'retry-diagnosis', diagnosisId: 3 },
        { type: 'cancel-diagnosis', diagnosisId: 4 },
      ]);
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /**
   * 요소 트리에서 누를 수 있는 요소의 속성을 모두 찾는다. 함수 컴포넌트는 직접 불러 펼치고, 훅을 쓰는 컴포넌트는 렌더 밖에서 던지므로 펼치지 않고 지나간다.
   * DOM이 없는 시험이라 누르는 동작은 이렇게 찾은 `onClick`을 직접 부르는 것으로 대신한다.
   */
  const pressables = (node: unknown): Record<string, unknown>[] => {
    if (Array.isArray(node)) return node.flatMap((child) => pressables(child));
    if (typeof node !== 'object' || node === null || !('props' in node)) return [];
    /** 요소의 종류와 속성. */
    const { type, props } = node as { type: unknown; props: Record<string, unknown> };
    if (typeof type === 'function') {
      try {
        // 컴포넌트가 그린 결과에 자식도 들어 있으므로 결과만 따라간다.
        return pressables((type as (input: unknown) => unknown)(props));
      } catch {
        // 훅을 쓰는 컴포넌트는 렌더 밖에서 그릴 수 없다. 자식만 따라간다.
      }
    }
    return [...(typeof props.onClick === 'function' ? [props] : []), ...pressables(props.children)];
  };

  /** 보고서가 있는 준비됨 진단. */
  const readyDiagnosis = (id = 1, overrides: Partial<DiagnosisSnapshot> = {}) => diagnosis(id, { status: 'ready', repoWait: null, report: REPORT, canExport: true, ...overrides });

  it('보고서가 있으면 머리 아래에 `보고서` · `근거 n` · `첨부 n` · `정보` 탭이 있고 처음에는 보고서 탭이다', () => {
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([readyDiagnosis()])} initialDiagnosisId={1} />);

    /** 탭의 이름과 고른 여부. */
    const tabs = [...markup.matchAll(/<button[^>]*role="tab"[^>]*aria-selected="(true|false)"[^>]*>([^<]*)/g)].map((match) => `${match[2]}:${match[1]}`);
    expect(tabs).toEqual(['보고서:true', '근거 1:false', '첨부 0:false', '정보:false']);
    expect(markup).toContain('<span class="tag ready">준비됨</span>');
  });

  it('보고서가 없는 상태에는 탭이 없다', () => {
    for (const item of [
      diagnosis(1),
      diagnosis(1, { status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 1 } }),
      diagnosis(1, { status: 'failed', repoWait: null, failure: { reason: 'timed-out', detail: null, lastStep: null } }),
      diagnosis(1, { status: 'completed', repoWait: null, completedAt: DETECTED_AT }),
    ]) {
      expect(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([item])} initialDiagnosisId={1} />)).not.toContain('role="tab"');
    }
  });

  it('상세 머리에 오류 제목, `프로젝트 · 신규/재발 · 감지 시각`, [Sentry에서 열기], 에이전트와 걸린 시간, 상태 태그가 있다', () => {
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([readyDiagnosis(1, { origin: 'regression' })])} initialDiagnosisId={1} />);
    /** 상세 머리. */
    const head = /<header class="detail-head">[\s\S]*?<\/header>/.exec(markup)?.[0] ?? '';

    expect(head).toContain('<h2>시험 오류 1</h2>');
    expect(head).toContain('가짜 프로젝트 · 재발 ·');
    expect(head).toMatch(/<button[^>]*class="btn link"[^>]*>Sentry에서 열기<\/button>/);
    expect(head).toContain('<p class="run-line">Claude Code · 2분 14초</p>');
    expect(head).toContain('<span class="tag ready">준비됨</span>');
    expect(head).toContain('접어 보기');
  });

  it('열 주소가 없는 진단과 보고서가 없는 진단의 머리에는 [Sentry에서 열기]와 실행 줄이 없다', () => {
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([diagnosis(1, { canOpenInSentry: false })])} initialDiagnosisId={1} />);

    expect(markup).not.toContain('Sentry에서 열기');
    expect(markup).not.toContain('run-line');
  });

  it('[Sentry에서 열기]는 그 진단의 명령을 보낸다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 머리를 그린 요소 트리. */
      const head = DiagnosisHead({ diagnosis: readyDiagnosis(8), onCollapse: () => {} });
      /** 머리의 버튼. [Sentry에서 열기]와 [접어 보기]다. */
      const buttons = pressables(head);
      expect(buttons).toHaveLength(2);
      (buttons[0]!.onClick as () => void)();

      expect(send.mock.calls.map(([command]) => command)).toEqual([{ type: 'open-diagnosis-in-sentry', diagnosisId: 8 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('보고서 탭은 요약 → 재현(결과를 제목 옆에) → 원인(확신도를 제목 옆에) → 개선 방향 → 남은 의문 순서다', () => {
    const markup = renderToStaticMarkup(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="report" />);
    const text = markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

    /** 구역 이름의 순서. */
    const titles = [...markup.matchAll(/<h3 class="section-title">([^<]+)/g)].map((match) => match[1]);
    expect(titles).toEqual(['요약', '재현', '원인', '개선 방향', '남은 의문']);
    expect(text).toContain('요약 빈 주문 목록에서 첫 항목을 읽어 오류가 납니다.');
    expect(text).toContain('재현 · 불가(허용 안 됨) 이 프로젝트는 재현을 허용하지 않아 코드만 읽고 진단했습니다');
    expect(text).toContain('원인 · 확신도 중간 빈 배열을 확인하지 않습니다.');
    expect(text).toContain('개선 방향 빈 목록을 먼저 확인합니다.');
    expect(text).toContain('남은 의문 빈 목록이 언제 오는지 모릅니다.');
    // 근거·오류 정보·진단 정보는 다른 탭에 있다.
    expect(text).not.toContain('release(');
    expect(text).not.toContain('첫 항목을 읽는 자리');
  });

  it('원인 글의 `[근거 n]`은 Flow 초안처럼 원문자 번호가 되고, 있는 근거의 번호는 눌러서 근거를 볼 수 있다', () => {
    /** 근거 번호를 눌러 근거로 가는 보고서 탭. 번호를 누르는 함수를 넘긴다. */
    const markup = renderToStaticMarkup(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="report" onCite={() => {}} />);

    expect(markup).toContain('<p class="cause-text"><span>빈 배열을 확인하지 않습니다.</span><button type="button" class="cite" aria-label="근거 ① 보기">①</button></p>');
    expect(markup).not.toContain('[근거');
  });

  it('보고서에 없는 근거 번호는 누를 수 없는 표시로 남고, 여러 번호는 이어서 보인다', () => {
    /** 없는 번호 9와 있는 번호 1을 함께 가리키는 원인. */
    const report = { ...REPORT, cause: { text: '두 곳이 문제입니다. [근거 1] [근거 9]', confidence: 'high' as const } };
    const markup = renderToStaticMarkup(<DiagnosisTabPanel diagnosis={readyDiagnosis(1, { report })} report={report} tab="report" onCite={() => {}} />);

    expect(markup).toContain('aria-label="근거 ① 보기">①</button>');
    expect(markup).toContain('<span class="cite none" title="이 번호의 근거가 없습니다">⑨</span>');
  });

  it('재현 불가(허용 안 됨)의 재현 칸에 안내와 [프로젝트 설정 열기]가 있고, 누르면 Sentry 설정을 연다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      expect(renderToStaticMarkup(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="report" />)).toMatch(/<button[^>]*>프로젝트 설정 열기<\/button>/);

      /** 보고서 탭의 버튼. 근거 번호는 이 탭에서 누를 수 없으므로 [프로젝트 설정 열기] 하나다. */
      const buttons = pressables(DiagnosisTabPanel({ diagnosis: readyDiagnosis(), report: REPORT, tab: 'report' }));
      expect(buttons).toHaveLength(1);
      (buttons[0]!.onClick as () => void)();
      expect(send).toHaveBeenCalledWith({ type: 'open-settings', section: 'sentry' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('재현에 성공하거나 실패한 보고서에는 [프로젝트 설정 열기]가 없고 방법과 순서를 보인다', () => {
    /** 재현을 시도한 보고서. */
    const attempted = (result: 'success' | 'failure') => ({
      ...REPORT,
      reproduction: { result, impossibleReason: null, method: '주문 목록을 비우고 결제 화면을 열었습니다', steps: ['목록 비우기', '결제 열기'] },
    });
    for (const result of ['success', 'failure'] as const) {
      const report = attempted(result);
      const text = textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis(1, { report })} report={report} tab="report" />);

      expect(text).toContain(`재현 · ${result === 'success' ? '성공' : '실패'} 주문 목록을 비우고 결제 화면을 열었습니다`);
      expect(text).toContain('목록 비우기 결제 열기');
      expect(text).not.toContain('프로젝트 설정 열기');
      // 시도만 한 경우에만 "시도한 것"이라 이름 붙인다.
      expect(text.includes('시도한 것')).toBe(result === 'failure');
    }
  });

  it('근거 탭은 Flow 초안의 근거 목록과 같은 모양으로 번호, 설명, `저장소 · 파일 · 줄`, [에디터에서 열기]를 보인다', () => {
    const markup = renderToStaticMarkup(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="evidence" />);

    expect(markup).toContain('<ol class="evidence-list">');
    expect(markup).toContain('<span class="evidence-number">①</span> 첫 항목을 읽는 자리');
    expect(markup).toContain('<p class="evidence-location" title="src/order.ts">web · order.ts · 4–6번째 줄</p>');
    expect(markup).toMatch(/<button type="button" class="btn link sm">에디터에서 열기<\/button>/);
  });

  it('위치를 확인하지 못한 근거는 "위치를 찾을 수 없음"이고 에디터에서 열 수 없다', () => {
    /** 위치를 찾지 못한 근거 하나. */
    const report = { ...REPORT, evidence: [{ ...REPORT.evidence[0]!, located: false }] };
    const markup = renderToStaticMarkup(<DiagnosisTabPanel diagnosis={readyDiagnosis(1, { report })} report={report} tab="evidence" />);

    expect(markup).toContain('<p class="evidence-location not-found" title="src/order.ts">위치를 찾을 수 없음</p>');
    expect(markup).toMatch(/<button type="button" class="btn link sm" disabled="">에디터에서 열기<\/button>/);
  });

  it('근거가 없는 보고서의 근거 탭은 빈 상태 글을 보인다', () => {
    /** 근거가 없는 보고서. */
    const report = { ...REPORT, evidence: [] };

    expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis(1, { report })} report={report} tab="evidence" />)).toContain('근거가 없습니다.');
  });

  it('[에디터에서 열기]는 그 진단과 근거 위치를 보낸다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 근거 목록의 버튼. 근거마다 [에디터에서 열기] 하나다. */
      const buttons = pressables(EvidenceItems({ diagnosis: readyDiagnosis(6), report: REPORT, highlightedIndex: -1, highlightedRef: null }));
      expect(buttons).toHaveLength(1);
      (buttons[0]!.onClick as () => void)();

      expect(send).toHaveBeenCalledWith({ type: 'open-diagnosis-evidence-in-editor', diagnosisId: 6, evidenceIndex: 0 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('첨부 탭은 첨부가 없으면 빈 상태를, 있으면 파일 이름과 크기를 보인다', () => {
    expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="attachments" />)).toContain('첨부가 없습니다.');

    /** 첨부가 있는 진단. */
    const withFiles = readyDiagnosis(1, { attachments: [{ name: 'screen.png', sizeBytes: 2048 }, { name: 'run.log', sizeBytes: 12 }] });
    const text = textOf(<DiagnosisTabPanel diagnosis={withFiles} report={REPORT} tab="attachments" />);
    expect(text).toContain('screen.png 2.0KB run.log 12B');
    expect(text).not.toContain('첨부가 없습니다.');
    expect(text).not.toContain('생략');

    // 종류나 한도를 넘어 옮기지 않은 첨부가 있으면 그 수를 적는다.
    expect(textOf(<DiagnosisTabPanel diagnosis={withFiles} report={{ ...REPORT, omittedAttachments: 2 }} tab="attachments" />)).toContain('첨부 2개 생략');
    expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={{ ...REPORT, omittedAttachments: 1 }} tab="attachments" />)).toContain('첨부 1개 생략');
  });

  it('보고서 탭의 재현 칸에도 옮기지 않은 첨부 수를 "첨부 n개 생략"으로 적는다', () => {
    /** 재현에 성공했고 첨부 둘을 생략한 보고서. */
    const reproduced = { ...REPORT, reproduction: { result: 'success' as const, impossibleReason: null, method: '셸로 3번 중 3번', steps: ['pnpm test'] }, omittedAttachments: 2 };

    expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={reproduced} tab="report" />)).toContain('첨부 2개 생략');
    expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={{ ...reproduced, omittedAttachments: 0 }} tab="report" />)).not.toContain('생략');
  });

  it('정보 탭은 오류 정보와 진단 정보를 보인다', () => {
    const text = textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="info" />);

    expect(text).toContain('오류 정보 난 자리 app/checkout 발생 수 3회 · 사용자 1명 짧은 ID WEB-1 조직 / 프로젝트 가짜 조직 / 가짜 프로젝트');
    expect(text).toContain('플랫폼 javascript 신규·재발 신규 감지 시각 ');
    expect(text).toContain('release(이벤트 · 최초 · 최근) web@1.2.0 · web@1.0.0 · 없음 소스맵 적용됨 없는 데이터 없음');
    expect(text).toContain(`진단 정보 저장소 /fake/web HEAD ${'a'.repeat(40)} 커밋하지 않은 변경 없음 에이전트 Claude Code 2.1.300 재현 허용 허용 안 함 걸린 시간 2분 14초`);
    // 읽기 전용 진단에는 MCP 줄이 없다.
    expect(text).not.toContain('MCP');
  });

  it('재현하는 진단의 정보 탭은 실린 MCP 서버와 빠진 서버·까닭을 이름만 보인다', () => {
    /** MCP를 실은 재현 보고서. */
    const reproduced = {
      ...REPORT,
      run: { ...REPORT.run, reproductionAllowed: true, mcpServers: { loaded: ['playwright'], skipped: [{ name: 'docs', reason: 'connection-failed' as const }] } },
    };

    const text = textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={reproduced} tab="info" />);

    expect(text).toContain('실린 MCP 서버 playwright 빠진 MCP 서버 docs(연결 실패)');
  });

  it('검토 대기의 바닥 줄은 왼쪽 [내보내기], 오른쪽 [다시 진단 ▾]와 주 버튼 [완료]이고, 내보낸 적이 없어도 [완료]가 확인 없이 완료를 알린다', () => {
    expect(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={readyDiagnosis(9)} />)).toMatch(
      /<footer class="review-foot"><button[^>]*class="btn"[^>]*>내보내기<\/button><span class="spacer"><\/span><details class="menu"><summary class="btn">다시 진단 ▾<\/summary>.*<\/details><button[^>]*class="btn primary"[^>]*>완료<\/button><\/footer>/,
    );
    /** 부른 순서. */
    const calls: string[] = [];
    /** 메뉴 항목을 뺀 바닥 줄의 버튼. */
    const buttons = pressables(ReadyFooterView({ exporting: false, onExport: () => calls.push('export'), onRediagnose: () => calls.push('rediagnose'), onComplete: () => calls.push('complete') })).filter(
      (props) => props.role !== 'menuitem',
    );
    for (const button of buttons) (button.onClick as () => void)();

    expect(calls).toEqual(['export', 'complete']);
  });

  describe('다시 진단', () => {
    /** 앞서 덧붙인 지시가 쌓인 준비됨 진단. */
    const withDirectives = (overrides: Partial<DiagnosisSnapshot> = {}) => readyDiagnosis(9, { directives: ['더 짧게', '캐시를 먼저 의심해 줘'], ...overrides });

    it('[다시 진단 ▾]에는 다시 진단, 지시를 덧붙여 다시 진단이 이 순서로 있다', () => {
      /** 그린 HTML. */
      const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([readyDiagnosis()])} initialDiagnosisId={1} />);
      /** 메뉴 항목. */
      const items = [...markup.matchAll(/<button[^>]*role="menuitem"[^>]*>([^<]*)<\/button>/g)].map((match) => match[1]);

      expect(items).toEqual(['다시 진단', '지시를 덧붙여 다시 진단']);
    });

    it('"다시 진단"은 지시 없이 바로 다시 진단하고, "지시를 덧붙여 다시 진단"은 바닥 줄을 지시 입력으로 연다', () => {
      /** 고른 경로. */
      const picked: string[] = [];
      /** 평소 바닥 줄. */
      const footer = ReadyFooterView({ exporting: false, onExport: () => {}, onRediagnose: (choice) => picked.push(choice), onComplete: () => {} });
      /** 메뉴 항목의 누르기. 메뉴를 닫는 일은 DOM이 없어 건너뛴다. */
      const items = pressables(footer).filter((props) => props.role === 'menuitem');
      for (const item of items) (item.onClick as (event: unknown) => void)({ currentTarget: { closest: () => null } });

      expect(picked).toEqual(['again', 'directive']);
    });

    it('재현을 허용하지 않은 저장소의 지시 입력은 위에서 아래로 이름, 앞서 덧붙인 지시 안내와 목록, 입력 칸, 새 보고서 안내, [취소] · [다시 진단]이고 재현 체크는 없다', () => {
      /** 그린 HTML. */
      const markup = renderToStaticMarkup(
        <RediagnosisForm diagnosisId={9} directives={['더 짧게', '캐시를 먼저 의심해 줘']} reproductionAllowed={false} previousReproductionSucceeded={false} onClose={() => {}} />,
      );
      /** 글자만. */
      const text = textIn(markup);

      expect(text).toMatch(
        /^ 지시 앞서 덧붙인 지시도 함께 넘깁니다\. 더 짧게 캐시를 먼저 의심해 줘 0 \/ 2,000 새 보고서가 나오면 지금 보고서를 바꿉니다\. 남기려면 먼저 내보내세요\. 취소 다시 진단 $/,
      );
      expect(markup).toContain('<textarea');
      expect(markup).toContain(`maxLength="${REGENERATION_TEXT_MAX_LENGTH}"`);
      expect(markup.indexOf('<textarea')).toBeGreaterThan(markup.indexOf('캐시를 먼저 의심해 줘'));
      expect(markup).not.toContain('type="checkbox"');
      expect(text).not.toContain('재현도 다시 하기');
      // 빈 지시로는 보낼 수 없다.
      expect(markup).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>다시 진단<\/button>/);
    });

    it('앞서 덧붙인 지시가 없으면 그 안내와 목록을 보이지 않는다', () => {
      expect(
        textIn(renderToStaticMarkup(<RediagnosisForm diagnosisId={9} directives={[]} reproductionAllowed={false} previousReproductionSucceeded={false} onClose={() => {}} />)),
      ).not.toContain('앞서 덧붙인 지시');
    });

    it('재현을 허용한 저장소면 입력 칸과 새 보고서 안내 사이에 "재현도 다시 하기" 체크와 도움말이 있고, 앞선 재현이 성공이면 꺼진 채, 실패·불가면 켜진 채 열린다', () => {
      /** 앞선 재현이 성공한 지시 입력. */
      const succeeded = renderToStaticMarkup(<RediagnosisForm diagnosisId={9} directives={[]} reproductionAllowed previousReproductionSucceeded onClose={() => {}} />);
      /** 앞선 재현이 실패·불가인 지시 입력. */
      const failed = renderToStaticMarkup(<RediagnosisForm diagnosisId={9} directives={[]} reproductionAllowed previousReproductionSucceeded={false} onClose={() => {}} />);

      expect(textIn(succeeded)).toMatch(/^ 지시 0 \/ 2,000 재현도 다시 하기 끄면 앞선 재현 결과를 그대로 둡니다\. 새 보고서가 나오면 지금 보고서를 바꿉니다\. 남기려면 먼저 내보내세요\. 취소 다시 진단 $/);
      expect(succeeded.indexOf('type="checkbox"')).toBeGreaterThan(succeeded.indexOf('<textarea'));
      expect(succeeded).toMatch(/<input type="checkbox"(?![^>]*checked)[^>]*>/);
      expect(failed).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*>/);
    });

    it('바닥 줄은 지시 입력을 연 진단에서만 지시 입력으로 펼쳐진다', () => {
      /** 지시 입력을 연 진단 ID가 `openId`인 상태. */
      const pane = (openId: number | null) => ({ openId, open: () => {}, close: () => {} });
      /** 연 진단의 바닥 줄. */
      const open = renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={withDirectives()} directivePane={pane(9)} />);
      /** 다른 진단을 연 상태의 바닥 줄. */
      const other = renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={withDirectives()} directivePane={pane(2)} />);

      expect(open).toContain('<footer class="review-foot stacked">');
      expect(textIn(open)).toContain('앞서 덧붙인 지시도 함께 넘깁니다. 더 짧게 캐시를 먼저 의심해 줘');
      expect(other).not.toContain('stacked');
      expect(other).toContain('다시 진단 ▾');
    });

    it('다시 진단하는 동안은 `다시 진단 중` 태그와 앞선 보고서를 보이고, 바닥 줄은 안내와 [취소]뿐이라 내보내기와 완료를 할 수 없다', () => {
      /** 기다리는 다시 진단. */
      const waiting = readyDiagnosis(1, { status: 'queued', rediagnosing: true, progress: { status: 'waiting', ahead: 1 } });
      /** 도는 다시 진단. */
      const running = readyDiagnosis(2, { status: 'running', rediagnosing: true, progress: { status: 'running', step: '파일 읽는 중', filesRead: 2, startedAt: Date.now() } });
      for (const item of [waiting, running]) {
        /** 그린 HTML. */
        const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([item])} initialDiagnosisId={item.id} />);
        /** 바닥 줄. */
        const footer = /<footer class="review-foot">[\s\S]*<\/footer>/.exec(markup)?.[0] ?? '';

        expect(markup).toContain('<span class="tag generating">다시 진단 중</span>');
        expect(textIn(markup)).toContain('빈 주문 목록에서 첫 항목을 읽어 오류가 납니다.');
        expect(footer).toContain('다시 진단하는 중입니다. 끝나면 이 보고서를 바꿉니다.');
        expect(footer.match(/<button/g)).toHaveLength(1);
        expect(footer).toMatch(/<button[^>]*>취소<\/button>/);
        expect(footer).not.toMatch(/완료|내보내기|다시 진단 ▾/);
      }
    });

    it('다시 진단하지 못하고 돌아오면 보고서 위 알림 줄에 사유와 [지시를 덧붙여 다시 진단]이 보이고 태그는 준비됨이다', () => {
      /** 취소해 앞선 보고서로 돌아온 진단. */
      const returned = withDirectives({ rediagnosisFailure: { reason: 'cancelled', detail: null, lastStep: null } });
      /** 그린 HTML. */
      const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([returned])} initialDiagnosisId={9} />);

      expect(markup).toContain('<span class="tag ready">준비됨</span>');
      expect(markup).toMatch(
        /<div class="notice-line"><span>다시 진단하지 못했습니다: 취소함: 진단을 취소했습니다\. 앞선 보고서를 그대로 둡니다\.<\/span><button[^>]*>지시를 덧붙여 다시 진단<\/button><\/div>/,
      );
      // 알림 줄은 탭 위에 있다.
      expect(markup.indexOf('notice-line')).toBeLessThan(markup.indexOf('role="tablist"'));
      // 쌓인 지시는 남는다.
      expect(renderToStaticMarkup(<DiagnosisFooter {...NO_FINISH} diagnosis={returned} />)).toContain('다시 진단 ▾');
    });

    it('돌아오지 않은 진단에는 알림 줄이 없고, [지시를 덧붙여 다시 진단]은 쌓인 지시와 함께 지시 입력을 연다', () => {
      /** 지시 입력을 열라는 요청. */
      const opened: number[] = [];
      /** 돌아온 진단. */
      const returned = withDirectives({ rediagnosisFailure: { reason: 'timed-out', detail: null, lastStep: null } });
      /** 알림 줄. */
      const notice = RediagnosisNotice({ diagnosis: returned, directivePane: { openId: null, open: (id) => opened.push(id), close: () => {} } });
      for (const button of pressables(notice)) (button.onClick as () => void)();

      expect(opened).toEqual([9]);
      expect(renderToStaticMarkup(<RediagnosisNotice diagnosis={withDirectives()} />)).toBe('');
    });

    it('작은 창에서도 알림 줄이 보이고 바닥 줄은 [다시 진단 ▾]를 둔다', () => {
      /** 돌아온 진단. */
      const returned = withDirectives({ rediagnosisFailure: { reason: 'repository-unavailable', detail: null, lastStep: null } });
      /** 작은 창의 글. */
      const text = textIn(renderToStaticMarkup(<PopoverContent snapshot={withDiagnoses([returned])} initialDiagnosisId={9} />));

      expect(text).toContain('다시 진단하지 못했습니다: 연결한 저장소를 찾을 수 없습니다. 설정 &quot;저장소&quot;에서 저장소 매핑을 고쳐 주세요. 앞선 보고서를 그대로 둡니다. 지시를 덧붙여 다시 진단');
      expect(text).toContain('다시 진단 ▾');
    });

    it('정보 탭에 앞선 진단이 적힌다', () => {
      /** 완료한 뒤의 재발로 만든 보고서. */
      const report = { ...REPORT, priorDiagnosis: { kind: 'completed' as const, completedAt: new Date(2026, 10, 20, 15, 30).getTime(), exportPath: '/내보냄/old.md' } };
      /** 정보 탭의 글. */
      const text = textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis(1, { report })} report={report} tab="info" />);

      expect(text).toContain('없는 데이터 없음 앞선 진단 앞서 진단함(2026-11-20) 앞서 내보낸 파일 /내보냄/old.md');
      expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis()} report={REPORT} tab="info" />)).not.toContain('앞선 진단');
    });
  });

  /** 그린 HTML에서 태그를 지운 글자. 공백은 하나로 줄인다. */
  function textIn(markup: string): string {
    return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  }

  it('완료함의 기록에 마지막으로 내보낸 파일 경로가 보인다', () => {
    /** 완료한 진단의 상세 몸통. */
    const text = textOf(
      <ReviewContent
        snapshot={withDiagnoses([diagnosis(3, { status: 'completed', repoWait: null, completedAt: DETECTED_AT, lastExportedPath: '/가짜/보고서/2026-11-26-가짜-WEB-3.md' })])}
        initialDiagnosisId={3}
      />,
    );

    expect(text).toContain('마지막으로 내보낸 파일 /가짜/보고서/2026-11-26-가짜-WEB-3.md');
  });

  it('내보낸 적 없이 완료한 진단의 기록은 "내보낸 적 없음"이다', () => {
    const text = textOf(<ReviewContent snapshot={withDiagnoses([diagnosis(3, { status: 'completed', repoWait: null, completedAt: DETECTED_AT })])} initialDiagnosisId={3} />);

    expect(text).toContain('마지막으로 내보낸 파일 내보낸 적 없음');
  });

  it('완료함의 기록에서 내보낸 파일 경로는 누를 수 있는 글자 버튼이다', () => {
    /** 완료한 진단의 상세 몸통이 그린 HTML. */
    const markup = renderToStaticMarkup(
      <ReviewContent
        snapshot={withDiagnoses([diagnosis(3, { status: 'completed', repoWait: null, completedAt: DETECTED_AT, lastExportedPath: '/가짜/보고서/가짜-WEB-3.md' })])}
        initialDiagnosisId={3}
      />,
    );

    expect(markup).toMatch(/<button[^>]*type="button"[^>]*>\/가짜\/보고서\/가짜-WEB-3\.md<\/button>/);
  });

  it('내보낸 적 없이 완료한 진단의 기록에는 "내보낸 적 없음"만 있고 누를 수 없다', () => {
    /** 완료한 진단의 상세 몸통이 그린 HTML. */
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([diagnosis(3, { status: 'completed', repoWait: null, completedAt: DETECTED_AT })])} initialDiagnosisId={3} />);

    expect(markup).toContain('내보낸 적 없음');
    expect(markup).not.toMatch(/<button[^>]*>[^<]*내보낸 적 없음/);
  });

  it('완료함 기록의 경로를 누르면 그 진단 ID만 담은 파일 열기 명령이 나간다', () => {
    /** 보낸 명령을 받는 가짜. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 훅을 쓰지 않아 함수로 직접 부른 경로 요소. */
      const element = ExportedPath({ diagnosisId: 3, path: '/가짜/보고서/가짜-WEB-3.md' }) as { props: { onClick: () => void } };

      element.props.onClick();

      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({ type: 'open-diagnosis-export', diagnosisId: 3 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe('내보내기 토스트', () => {
    /** main의 내보내기 알림을 받은 토스트 자리에 그린 글. */
    const toastText = (event: AppEvent) =>
      textOf(<ToastStack bundles={[]} undoToast={null} failedToasts={[]} stoppedToasts={[]} exportToasts={[{ ...exportToastOf(event)!, key: 1 }]} onUndo={() => {}} onCancelPost={() => {}} onStoppedAction={() => {}} onFailedView={() => {}} onDismiss={() => {}} />);

    it('새로 내보내면 "내보냈습니다: 파일 이름"과 [파일 위치 보기]를 보이고 [폴더 열기]는 없다', () => {
      const text = toastText({ type: 'diagnosis-exported', diagnosisId: 1, fileName: '2026-11-26-가짜-WEB-1.md', existing: false });

      expect(text).toContain('내보냈습니다: 2026-11-26-가짜-WEB-1.md 파일 위치 보기');
      expect(text).not.toContain('이미');
      expect(text).not.toContain('폴더 열기');
    });

    it('기존 파일을 보여 줬으면 "이미 내보냈습니다: 파일 이름"만 보이고 단추는 없다', () => {
      const text = toastText({ type: 'diagnosis-exported', diagnosisId: 1, fileName: '2026-11-26-가짜-WEB-1.md', existing: true });

      expect(text).toContain('이미 내보냈습니다: 2026-11-26-가짜-WEB-1.md');
      expect(text).not.toContain('파일 위치 보기');
      expect(text).not.toContain('폴더 열기');
    });

    it('내보내지 못하면 단추 없이 실패를 알린다', () => {
      const text = toastText({ type: 'diagnosis-export-failed', diagnosisId: 1 });

      expect(text).toContain('내보내지 못했습니다');
      expect(text).not.toContain('파일 위치 보기');
      expect(text).not.toContain('폴더 열기');
    });
  });

  it('초안을 내보낸 토스트는 진단과 같은 글이고, [파일 위치 보기]는 그 묶음 ID만 담은 명령을 보낸다', () => {
    /** main의 내보내기 알림을 받은 토스트 자리. */
    const stack = (event: AppEvent) =>
      ToastStack({ bundles: [], undoToast: null, failedToasts: [], stoppedToasts: [], exportToasts: [{ ...exportToastOf(event)!, key: 1 }], onUndo: () => {}, onCancelPost: () => {}, onStoppedAction: () => {}, onFailedView: () => {}, onDismiss: () => {} });
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 새로 내보낸 토스트. */
      const created = stack({ type: 'bundle-exported', bundleId: 7, fileName: '2026-10-20-웹-문의.md', existing: false, missingImages: 0 });
      expect(textIn(renderToStaticMarkup(created))).toContain('내보냈습니다: 2026-10-20-웹-문의.md 파일 위치 보기 닫기');
      for (const button of pressables(created)) (button.onClick as () => void)();
      expect(send.mock.calls.map(([command]) => command)).toEqual([{ type: 'open-bundle-export', bundleId: 7 }]);

      expect(textIn(renderToStaticMarkup(stack({ type: 'bundle-exported', bundleId: 7, fileName: 'a.md', existing: true, missingImages: 0 })))).toContain('이미 내보냈습니다: a.md 닫기');
      expect(textIn(renderToStaticMarkup(stack({ type: 'bundle-exported', bundleId: 7, fileName: 'a.md', existing: false, missingImages: 2 })))).toContain(
        '내보냈습니다: a.md 이미지 2개는 담지 못했습니다. 파일 위치 보기 닫기',
      );
      expect(textIn(renderToStaticMarkup(created))).not.toContain('이미지');
      expect(textIn(renderToStaticMarkup(stack({ type: 'bundle-export-failed', bundleId: 7 })))).toContain('내보내지 못했습니다. 내보낼 폴더를 확인해 주세요. 닫기');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('토스트의 [파일 위치 보기]는 그 진단 ID만 담은 파일 열기 명령을 보낸다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 토스트 묶음이 그린 요소. 훅을 쓰지 않아 함수로 직접 부른다. */
      const element = ToastStack({ bundles: [], undoToast: null, failedToasts: [], stoppedToasts: [], exportToasts: [{ key: 1, target: { kind: 'diagnosis', id: 7 }, fileName: '가짜.md', existing: false, missingImages: 0 }], onUndo: () => {}, onCancelPost: () => {}, onStoppedAction: () => {}, onFailedView: () => {}, onDismiss: () => {} });
      /** 요소 트리에서 조건에 맞는 요소를 모두 찾는다. */
      const find = (node: unknown, match: (props: Record<string, unknown>) => boolean): Record<string, unknown>[] => {
        if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
        if (typeof node !== 'object' || node === null || !('props' in node)) return [];
        /** 요소의 속성. */
        const props = (node as { props: Record<string, unknown> }).props;
        return [...(match(props) ? [props] : []), ...find(props.children, match)];
      };

      /** [파일 위치 보기] 단추. */
      const [button] = find(element, (props) => props.children === '파일 위치 보기');
      (button!.onClick as () => void)();

      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith({ type: 'open-diagnosis-export', diagnosisId: 7 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('목록 줄의 둘째 줄은 보고서 요약이고, 보고서가 있으면 재현 태그가 상태 태그 앞에 붙는다', () => {
    /** 재현 결과만 다른 보고서. */
    const reportOf = (result: 'success' | 'failure' | 'impossible') => ({
      ...REPORT,
      reproduction: { result, impossibleReason: result === 'impossible' ? ('not-allowed' as const) : null, method: '', steps: [] },
    });
    const markup = renderToStaticMarkup(
      <ReviewContent
        snapshot={withDiagnoses([
          readyDiagnosis(1, { report: reportOf('success') }),
          readyDiagnosis(2, { report: reportOf('failure') }),
          readyDiagnosis(3, { report: reportOf('impossible') }),
          diagnosis(4, { status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 1 } }),
        ])}
        initialDiagnosisId={1}
      />,
    );

    expect(markup).toContain('<span class="tag success">재현 성공</span><span class="tag ready">준비됨</span>');
    expect(markup).toContain('<span class="tag warn">재현 실패</span><span class="tag ready">준비됨</span>');
    expect(markup).toContain('<span class="tag outline">재현 안 함</span><span class="tag ready">준비됨</span>');
    expect(markup).toContain('<span class="list-row-sub">빈 주문 목록에서 첫 항목을 읽어 오류가 납니다.</span>');
    // 보고서가 없는 줄에는 재현 태그가 없고 `프로젝트 · 자리`가 보인다.
    expect(markup).toContain('<span class="list-row-sub">가짜 프로젝트 · app/checkout</span><span class="list-row-tags"><span class="tag generating">대기</span></span>');
  });

  it('같은 오류 이슈의 진단이 둘이면 목록에 각각 한 줄이다', () => {
    /** 같은 오류 이슈의 앞선 보고서와 새 재발 진단. */
    const diagnoses = [readyDiagnosis(1), diagnosis(2, { origin: 'regression', status: 'queued', repoWait: null, progress: { status: 'waiting', ahead: 0 } })];
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses(diagnoses)} initialDiagnosisId={1} />);

    expect(markup.match(/class="list-row"/g)).toHaveLength(2);
    expect(textOf(<ReviewContent snapshot={withDiagnoses(diagnoses)} initialDiagnosisId={1} />)).toContain('진단 2');
  });

  it('완료함 진단이 있으면 목록 맨 아래에 7일 안내가 한 줄 뜨고, 없으면 뜨지 않는다', () => {
    /** 완료한 진단. */
    const completed = diagnosis(2, { status: 'completed', repoWait: null, completedAt: DETECTED_AT });
    const note = '끝낸 항목은 7일이 지나면 목록에서 사라집니다.';

    expect(textOf(<ReviewContent snapshot={withDiagnoses([readyDiagnosis(1), completed])} initialDiagnosisId={1} />)).toContain(note);
    expect(textOf(<ReviewContent snapshot={withDiagnoses([readyDiagnosis(1)])} initialDiagnosisId={1} />)).not.toContain(note);
  });

  it('보고서 없이 완료한 진단의 상세는 `기록`만 있고 보고서와 탭은 없다', () => {
    /** 완료한 진단. */
    const completed = diagnosis(1, { status: 'completed', repoWait: null, completedAt: DETECTED_AT });
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([completed])} initialDiagnosisId={1} />);

    expect(markup).toContain('<h3 class="section-title">기록</h3>');
    expect(markup).not.toContain('role="tab"');
    expect(markup).not.toContain('요약');
  });

  describe('작은 창', () => {
    /** 작은 창의 글. 진단과 초안을 함께 둔 대기열이다. */
    const compact = (diagnoses: DiagnosisSnapshot[], bundles: BundleSnapshot[] = [], initialDiagnosisId: number | null = null) =>
      renderToStaticMarkup(<PopoverContent snapshot={withDiagnoses(diagnoses, bundles)} initialDiagnosisId={initialDiagnosisId} />);

    it('진단이 초안과 같은 차례(`3 / 3`)에 들어가고 머리에 `진단` 태그가 붙는다. 위치가 바뀌면 화면 읽기 프로그램이 조용히 읽는다', () => {
      /** 초안 둘 뒤의 세 번째 칸(진단)을 연 작은 창. */
      const markup = compact([readyDiagnosis(1)], [bundle(7), bundle(8)], 1);
      /** 머리. */
      const head = /<header class="review-head">[\s\S]*?<\/header>/.exec(markup)?.[0] ?? '';

      expect(head).toContain('<span class="queue-pos" aria-live="polite">3 / 3</span>');
      expect(head).toContain('<span class="tag">진단</span><span class="tag ready">준비됨</span>');
    });

    it('진단 알림으로 열면 그 진단을, 묶음이 없고 진단만 있으면 첫 진단을 보인다', () => {
      expect(compact([readyDiagnosis(1), readyDiagnosis(2)], [], 2)).toContain('2 / 2');
      expect(compact([readyDiagnosis(1), readyDiagnosis(2)])).toContain('1 / 2');
      // 묶음이 있는데 고른 진단이 없으면 지금처럼 첫 묶음이 먼저다.
      expect(compact([readyDiagnosis(1)], [bundle(7)])).toContain('1 / 2');
      expect(textOf(<PopoverContent snapshot={withDiagnoses([readyDiagnosis(1)], [bundle(7)])} />)).toContain('가짜 게시물 7');
    });

    it('완료한 진단은 대기열 차례에 넣지 않고 "완료한 진단"으로 보인다', () => {
      /** 완료한 진단. */
      const completed = diagnosis(1, { status: 'completed', repoWait: null, completedAt: DETECTED_AT });
      const markup = compact([completed, readyDiagnosis(2)], [], 1);

      expect(markup).toContain('<span class="queue-pos" aria-live="polite">완료한 진단</span>');
      expect(compact([completed, readyDiagnosis(2)])).toContain('<span class="queue-pos" aria-live="polite">1 / 1</span>');
    });

    it('탭 대신 접는 구역이고, 요약·재현·원인·개선 방향은 펴고 근거·남은 의문·오류 정보·진단 정보는 접는다', () => {
      const markup = compact([readyDiagnosis(1)], [], 1);

      expect(markup).not.toContain('role="tab"');
      /** 구역 이름과 펼침. */
      const folds = [...markup.matchAll(/<button type="button" class="section-toggle" aria-expanded="(true|false)"><span class="section-chevron"[^>]*>[^<]*<\/span><span>([^<]*)<\/span>/g)].map(
        (match) => `${match[2]}:${match[1]}`,
      );
      expect(folds).toEqual(['요약:true', '재현:true', '원인:true', '개선 방향:true', '근거 1개:false', '남은 의문:false', '오류 정보:false', '진단 정보:false']);
      /** 펴 둔 구역의 내용만 보인다. */
      const text = markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      expect(text).toContain('빈 주문 목록에서 첫 항목을 읽어 오류가 납니다.');
      expect(text).not.toContain('첫 항목을 읽는 자리');
      expect(text).not.toContain('release(');
    });

    it('머리 정보(오류 제목, 프로젝트 · 신규/재발 · 감지 시각, [Sentry에서 열기], 실행 줄)와 [완료] 바닥 줄이 있다', () => {
      const markup = compact([readyDiagnosis(1)], [], 1);

      expect(markup).toContain('<strong>시험 오류 1</strong>');
      expect(markup).toContain('가짜 프로젝트 · 신규 ·');
      expect(markup).toContain('Sentry에서 열기');
      expect(markup).toContain('<p class="run-line">Claude Code · 2분 14초</p>');
      expect(markup).toMatch(/<button[^>]*class="btn primary"[^>]*>완료<\/button><\/footer>/);
    });

    it('저장소 대기 진단의 노란 바닥 줄은 작은 창 모양이고 진단 상세는 오류 정보만 둔다', () => {
      const markup = compact([diagnosis(1)], [], 1);

      expect(markup).toContain('<footer class="review-foot warn compact">');
      expect(markup).toContain('<span class="tag">진단</span><span class="tag warn">저장소 매핑 필요</span>');
      expect(markup).toContain('<h3 class="section-title">오류 정보</h3>');
    });
  });

  it('업데이트 전에 완료해 내용이 없는 진단은 `완료함` 태그와 `기록`만 보이고 바닥 줄은 안내뿐이다', () => {
    /** 업데이트 전에 완료한 진단. */
    const completed = diagnosis(1, { status: 'completed', repoWait: null, completedAt: DETECTED_AT });
    const markup = renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([completed])} initialDiagnosisId={1} />);
    const text = textIn(markup);

    expect(markup).toContain('<span class="tag done">완료함</span>');
    expect(text).toContain('기록 완료한 때');
    expect(text).not.toContain('오류 정보');
    expect(text).toContain('완료한 진단입니다. 보고서는 지웠습니다.');
    expect(markup).not.toMatch(/<footer[^>]*>[\s\S]*<button/);
  });

  it('보고서를 내보내는 동안 검토 대기와 완료함의 [내보내기]가 꺼진 채 "내보내는 중…"으로 보인다', () => {
    /** 꺼진 버튼으로 시작하는 바닥 줄. */
    const busy = /<footer class="review-foot"><button[^>]*class="btn"[^>]*disabled=""[^>]*>내보내는 중…<\/button>/;

    for (const status of ['ready', 'completed'] as const) {
      /** 내보내는 중인 진단. */
      const exporting = readyDiagnosis(1, { status, exporting: true, completedAt: status === 'completed' ? DETECTED_AT : null });
      expect(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([exporting])} initialDiagnosisId={1} />)).toMatch(busy);
      expect(renderToStaticMarkup(<PopoverContent snapshot={withDiagnoses([exporting])} initialDiagnosisId={1} />)).toMatch(busy);
    }
  });

  describe('완료한 진단', () => {
    /** 보고서가 남은 완료한 진단. */
    const completedReport = (id: number, overrides: Partial<DiagnosisSnapshot> = {}) =>
      readyDiagnosis(id, { status: 'completed', completedAt: DETECTED_AT, canExport: true, canRestore: true, ...overrides });

    it('보고서가 있으면 두 창 모두 바닥 줄이 왼쪽 [내보내기]와 7일 안내, 오른쪽 [되돌리기]다', () => {
      /** 기대하는 바닥 줄. */
      const footer =
        /<footer class="review-foot"><button[^>]*class="btn"[^>]*>내보내기<\/button><span class="small muted">완료했습니다\. 7일이 지나면 지워집니다\.<\/span><span class="spacer"><\/span><button[^>]*class="btn"[^>]*>되돌리기<\/button><\/footer>/;

      expect(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([completedReport(1)])} initialDiagnosisId={1} />)).toMatch(footer);
      expect(renderToStaticMarkup(<PopoverContent snapshot={withDiagnoses([completedReport(1)])} initialDiagnosisId={1} />)).toMatch(footer);
    });

    it('실패를 완료한 진단은 [내보내기]가 없고, 등록이 풀려 되돌릴 수 없으면 [되돌리기]도 없이 7일 안내만 보인다', () => {
      /** 실패를 완료한 진단의 바닥 줄 글. */
      const footerText = (canRestore: boolean) =>
        textOf(
          <DiagnosisFooter
            {...NO_FINISH}
            diagnosis={diagnosis(1, { status: 'completed', repoWait: null, completedAt: DETECTED_AT, failure: { reason: 'timed-out', detail: null, lastStep: null }, canRestore })}
          />,
        ).trim();

      expect(footerText(true)).toBe('완료했습니다. 7일이 지나면 지워집니다. 되돌리기');
      expect(footerText(false)).toBe('완료했습니다. 7일이 지나면 지워집니다.');
    });

    it('[내보내기]는 그 진단의 내보내기 명령을 보내고 [되돌리기]는 되돌리기를 알린다', () => {
      /** main으로 보낸 명령. */
      const send = vi.fn();
      vi.stubGlobal('window', { stardraft: { send } });
      try {
        /** [되돌리기]를 알린 횟수. */
        const onRestore = vi.fn();
        for (const button of pressables(DiagnosisFooter({ ...NO_FINISH, onRestore, diagnosis: completedReport(4) }))) (button.onClick as () => void)();

        expect(send.mock.calls.map(([command]) => command)).toEqual([{ type: 'export-diagnosis', diagnosisId: 4 }]);
        expect(onRestore).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('상세는 검토 대기와 같은 탭과 구역이고, `오류 정보`에 완료한 때와 마지막으로 내보낸 파일이 더 있다', () => {
      /** 완료한 진단. */
      const completed = completedReport(1, { lastExportedPath: '/가짜/보고서.md' });
      /** 화면에서 탭 이름이나 구역 이름을 읽는다. */
      const names = (markup: string, pattern: RegExp) => [...markup.matchAll(pattern)].map((match) => match[1]);
      /** 펼친 창의 탭 이름. */
      const tabs = (item: DiagnosisSnapshot) => names(renderToStaticMarkup(<ReviewContent snapshot={withDiagnoses([item])} initialDiagnosisId={1} />), /role="tab"[^>]*>([^<]*)</g);
      /** 작은 창의 접는 구역 이름. */
      const folds = (item: DiagnosisSnapshot) =>
        names(renderToStaticMarkup(<PopoverContent snapshot={withDiagnoses([item])} initialDiagnosisId={1} />), /<\/span><span>([^<]*)<\/span>/g);

      expect(tabs(completed)).toEqual(tabs(readyDiagnosis(1)));
      expect(tabs(completed)).toHaveLength(4);
      expect(folds(completed)).toEqual(folds(readyDiagnosis(1)));
      expect(folds(completed)).toContain('오류 정보');
      expect(textOf(<DiagnosisTabPanel diagnosis={completed} report={REPORT} tab="info" />)).toMatch(/오류 정보 .*완료한 때 \S+ \S+ 마지막으로 내보낸 파일 \/가짜\/보고서\.md 진단 정보/);
      expect(textOf(<DiagnosisTabPanel diagnosis={readyDiagnosis(1)} report={REPORT} tab="info" />)).not.toContain('완료한 때');
    });

    it('고른 것이 없으면 펼친 창도 완료한 진단을 저절로 보이지 않는다', () => {
      expect(textOf(<ReviewContent snapshot={withDiagnoses([completedReport(1), readyDiagnosis(2)])} />)).toContain('시험 오류 2 가짜 프로젝트 · 신규');
      expect(textOf(<ReviewContent snapshot={withDiagnoses([completedReport(1)])} />)).toContain('검토할 항목이 없습니다.');
    });
  });

  describe('진단을 완료한 뒤', () => {
    it('뒤의 첫 검토할 항목으로, 뒤에 없으면 앞의 검토할 항목으로 넘어간다. 대기 중이거나 실패한 진단은 건너뛴다', () => {
      /** 초안 하나와 진단 넷. */
      const bundles = [bundle(10)];
      const diagnoses = [
        readyDiagnosis(1),
        diagnosis(2, { status: 'queued', repoWait: null }),
        diagnosis(3, { status: 'failed', repoWait: null }),
        readyDiagnosis(4),
        readyDiagnosis(5, { status: 'completed', completedAt: DETECTED_AT }),
      ];

      expect(itemAfter(bundles, diagnoses, { kind: 'diagnosis', id: 1 })).toEqual({ kind: 'diagnosis', id: 4 });
      expect(itemAfter(bundles, diagnoses, { kind: 'diagnosis', id: 4 })).toEqual({ kind: 'draft', id: 10 });
      // 초안을 떠날 때도 같은 대기열을 본다.
      expect(itemAfter(bundles, diagnoses, { kind: 'draft', id: 10 })).toEqual({ kind: 'diagnosis', id: 1 });
      expect(itemAfter([], diagnoses, { kind: 'diagnosis', id: 4 })).toEqual({ kind: 'diagnosis', id: 1 });
    });

    it('대기열은 볼 것이 남은 초안, 진단, 게시됨 순서이고, 검토할 항목이 없으면 게시됨으로 넘어간다. 고른 것이 없는 창도 그 순서로 보인다', () => {
      /** 게시됨 묶음. */
      const posted = bundle(20, { status: 'posted', group: 'posted' });
      /** 만들고 있는 묶음과 처리됨 묶음을 함께 둔 묶음 배열. */
      const bundles = [bundle(10, { status: 'generating', group: 'generating' }), posted, bundle(30, { status: 'completed', group: 'processed' })];

      expect(queueItems(bundles, [readyDiagnosis(1), readyDiagnosis(2, { status: 'completed' })])).toEqual([
        { kind: 'draft', id: 10 },
        { kind: 'diagnosis', id: 1 },
        { kind: 'draft', id: 20 },
      ]);
      expect(itemAfter(bundles, [readyDiagnosis(1)], { kind: 'diagnosis', id: 1 })).toEqual({ kind: 'draft', id: 20 });
      expect(textOf(<PopoverContent snapshot={withDiagnoses([readyDiagnosis(1)], [posted])} />)).toContain('1 / 2 진단');
      expect(textOf(<PopoverContent snapshot={withDiagnoses([], [posted])} />)).toContain('1 / 1 게시됨');
    });

    it('검토할 항목이 없으면 게시됨보다 실패한 진단으로 먼저 넘어간다', () => {
      /** 게시됨 묶음. */
      const posted = bundle(20, { status: 'posted', group: 'posted' });
      /** 실패한 진단. */
      const failed = diagnosis(2, { status: 'failed', repoWait: null });

      expect(itemAfter([posted], [readyDiagnosis(1), failed], { kind: 'diagnosis', id: 1 })).toEqual({ kind: 'diagnosis', id: 2 });
      expect(itemAfter([bundle(10), posted], [failed], { kind: 'draft', id: 10 })).toEqual({ kind: 'diagnosis', id: 2 });
    });

    it('검토할 항목이 없으면 바로 뒤나 앞의 남은 항목으로 넘어가고, 완료한 진단과 처리됨 묶음만 남으면 넘어갈 항목이 없다', () => {
      /** 줄 서 있는 진단. */
      const queued = diagnosis(2, { status: 'queued', repoWait: null });

      expect(itemAfter([], [readyDiagnosis(1), queued], { kind: 'diagnosis', id: 1 })).toEqual({ kind: 'diagnosis', id: 2 });
      expect(itemAfter([], [queued, readyDiagnosis(3)], { kind: 'diagnosis', id: 3 })).toEqual({ kind: 'diagnosis', id: 2 });
      expect(itemAfter([bundle(10, { group: 'processed', status: 'completed' })], [readyDiagnosis(1), readyDiagnosis(2, { status: 'completed' })], { kind: 'diagnosis', id: 1 })).toBeNull();
    });

    it('완료하면 그 진단을 떠나며 완료 명령을 보내고, 되돌리면 그 진단을 보이며 되돌리기 명령을 보낸다', () => {
      /** 일어난 일의 순서. */
      const calls: unknown[] = [];
      vi.stubGlobal('window', { stardraft: { send: (command: unknown) => calls.push(command) } });
      try {
        /** 창이 쓰는 행동. */
        let actions: ReviewActions | null = null;
        /** 훅이 돌려준 행동을 꺼내는 화면. */
        const Capture = () => {
          actions = useReviewActions({
            selectBundle: (id) => calls.push(['select-bundle', id]),
            selectDiagnosis: (id) => calls.push(['select-diagnosis', id]),
            leave: (item) => calls.push(['leave', item]),
          });
          return null;
        };
        renderToStaticMarkup(<Capture />);

        actions!.completeDiagnosis(readyDiagnosis(7));
        actions!.undo({ target: { kind: 'diagnosis', id: 7 }, text: '' });
        actions!.undo({ target: { kind: 'draft', id: 10 }, text: '' });

        expect(calls).toEqual([
          ['leave', { kind: 'diagnosis', id: 7 }],
          { type: 'complete-diagnosis', diagnosisId: 7 },
          ['select-diagnosis', 7],
          { type: 'restore-diagnosis', diagnosisId: 7 },
          ['select-bundle', 10],
          { type: 'restore-bundle', bundleId: 10 },
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('토스트는 "완료했습니다: 오류 제목"과 [되돌리기] · [닫기]다. 제목이 없으면 짧은 ID를 적는다', () => {
      /** 부른 순서. */
      const calls: unknown[] = [];
      /** 보일 토스트. */
      const undoToast = { target: { kind: 'diagnosis' as const, id: 7 }, text: completedToastText(diagnosis(7)) };
      /** 토스트 자리. */
      const stack = ToastStack({
        bundles: [],
        undoToast,
        failedToasts: [],
        stoppedToasts: [],
        exportToasts: [],
        onUndo: (toast) => calls.push(toast),
        onCancelPost: () => {},
        onStoppedAction: () => {},
        onFailedView: () => {},
        onDismiss: (kind) => calls.push(kind),
      });

      expect(textIn(renderToStaticMarkup(stack)).trim()).toBe('완료했습니다: 시험 오류 7 되돌리기 닫기');
      for (const button of pressables(stack)) (button.onClick as () => void)();
      expect(calls).toEqual([undoToast, 'undo']);
      expect(completedToastText(diagnosis(7, { title: '' }))).toBe('완료했습니다: WEB-7');
    });
  });

  it('[저장소 매핑하기]는 그 진단의 Sentry 매핑 편집을 연다', () => {
    /** main으로 보낸 명령. */
    const send = vi.fn();
    vi.stubGlobal('window', { stardraft: { send } });
    try {
      /** 바닥 줄이 그린 요소. 훅을 쓰지 않아 함수로 직접 부른다. */
      const element = DiagnosisFooter({ ...NO_FINISH, diagnosis: diagnosis(5) });
      /** 요소 트리에서 누를 수 있는 요소를 모두 찾는다. */
      const find = (node: unknown): Record<string, unknown>[] => {
        if (Array.isArray(node)) return node.flatMap((child) => find(child));
        if (typeof node !== 'object' || node === null || !('props' in node)) return [];
        /** 요소의 속성. */
        const props = (node as { props: Record<string, unknown> }).props;
        return [...(typeof props.onClick === 'function' ? [props] : []), ...find(props.children)];
      };

      /** 바닥 줄의 버튼. */
      const buttons = find(element);
      expect(buttons).toHaveLength(1);
      (buttons[0]!.onClick as () => void)();
      expect(send).toHaveBeenCalledWith({ type: 'open-sentry-repo-mapping', diagnosisId: 5 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('초안의 [내보내기]', () => {
  /** 두 창이 그린 그 묶음의 바닥 줄. */
  const footers = (item: BundleSnapshot) =>
    [
      renderToStaticMarkup(<ReviewContent snapshot={snapshot([item])} initialBundleId={item.id} />),
      renderToStaticMarkup(<PopoverContent snapshot={snapshot([item])} initialBundleId={item.id} />),
    ].map((markup) => /<footer class="review-foot[^>]*>.*?<\/footer>/.exec(markup)?.[0] ?? '');
  /** 왼쪽 끝이 켜진 [내보내기]인 바닥 줄. */
  const exportFirst = /^<footer class="review-foot"><button type="button" class="btn">내보내기<\/button>/;

  it.each<[string, Partial<BundleSnapshot>, string]>([
    ['준비됨', { status: 'ready' }, '완료'],
    ['게시 실패', { status: 'post-failed', group: 'failed', postFailure: 'forbidden' }, '완료'],
    ['게시됨', { status: 'posted', group: 'posted' }, '완료'],
    ['완료함', { status: 'completed', group: 'processed', processedAt: 1, canRestore: true }, '되돌리기'],
    ['이미 답함', { status: 'already-answered', group: 'processed', processedAt: 1, canRestore: true }, '되돌리기'],
    ['원문 사라짐', { status: 'source-gone', group: 'processed', processedAt: 1, canRestore: true }, '되돌리기'],
  ])('%s에서 두 창 모두 바닥 줄 왼쪽 끝에 있고 오른쪽 끝은 그대로다', (_name, overrides, last) => {
    for (const footer of footers(bundle(1, { ...overrides, canExport: true }))) {
      expect(footer).toMatch(exportFirst);
      expect(footer).toMatch(new RegExp(`>${last}</button></footer>$`));
    }
  });

  it('내보내는 동안 꺼진 채 "내보내는 중…"으로 보인다', () => {
    for (const footer of footers(bundle(1, { status: 'ready', canExport: true, exporting: true }))) {
      expect(footer).toMatch(/^<footer class="review-foot"><button type="button" class="btn" disabled="">내보내는 중…<\/button>/);
    }
  });

  it('내보낼 수 없는 묶음의 바닥 줄에는 없다', () => {
    for (const overrides of [
      { status: 'generating', group: 'generating' },
      { status: 'posting', posting: { phase: 'sending' } },
      { status: 'failed', group: 'failed' },
      { status: 'completed', group: 'processed', processedAt: 1, canRestore: true },
    ] as const) {
      for (const footer of footers(bundle(1, overrides))) {
        expect(footer).not.toBe('');
        expect(footer).not.toContain('내보내');
      }
    }
  });
});
