import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SentryCandidatesSnapshot, SentryProjectSnapshot } from '../../shared/ipc';
import { ReproductionGroup, SentryProjectModal } from './SentryProjectModal';
import { folderName, projectFilterSummary, projectStatus, reproductionAfterRepoChange, withRepoPath, type ReproductionDraft } from './sentry-project-text';

/** 등록할 수 있는 프로젝트 목록. `웹`은 `production`이 있고 `배치`는 없다. */
const LOADED: SentryCandidatesSnapshot = {
  status: 'loaded',
  incomplete: false,
  projects: [
    { projectId: '11', organizationName: '조직 A', projectName: '웹', environments: ['development', 'production'] },
    { projectId: '12', organizationName: '조직 A', projectName: '배치', environments: ['staging'] },
  ],
};

/** 등록한 프로젝트. */
const REGISTERED: SentryProjectSnapshot = {
  projectId: '11',
  organizationName: '조직 A',
  projectName: '웹',
  environment: 'production',
  levels: ['fatal', 'error'],
  repo: { path: '/fake/work/web-app', status: 'found' },
  access: 'ok',
  waitingCount: 0,
  reproductionEnabled: false,
};

/** 모달을 그린 마크업. */
function markup(props: Partial<Parameters<typeof SentryProjectModal>[0]> = {}): string {
  return renderToStaticMarkup(
    <SentryProjectModal editing={null} registeredIds={new Set()} candidates={LOADED} reproductionSupported onClose={() => {}} {...props} />,
  );
}

/** 마크업에서 태그를 지운 글자. */
function textOf(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

describe('Sentry 프로젝트 추가 모달', () => {
  it('화면 가운데 모달에 조직의 프로젝트를 고르는 상자와 환경·레벨·저장소가 있고, 등록 해제는 없다', () => {
    const html = markup();

    expect(html).toContain('modal-backdrop');
    expect(textOf(html)).toContain('진단할 프로젝트 추가');
    expect(textOf(html)).toContain('조직 A / 웹');
    expect(textOf(html)).toContain('조직 A / 배치');
    expect(textOf(html)).toContain('저장소 · 선택');
    expect(textOf(html)).toContain('지정 안 함');
    expect(textOf(html)).not.toContain('등록 해제');
  });

  it('레벨 기본값은 error와 fatal이고 나머지는 꺼져 있다', () => {
    const html = markup();

    expect(html).toMatch(/<input type="checkbox" checked=""\/>fatal/);
    expect(html).toMatch(/<input type="checkbox" checked=""\/>error/);
    expect(html).toMatch(/<input type="checkbox"\/>warning/);
    expect(html).toMatch(/<input type="checkbox"\/>debug/);
  });

  it('이미 등록한 프로젝트는 고르는 목록에서 뺀다', () => {
    const text = textOf(markup({ registeredIds: new Set(['11']) }));

    expect(text).not.toContain('조직 A / 웹');
    expect(text).toContain('조직 A / 배치');
  });

  it('프로젝트를 고르기 전에는 [등록]을 누를 수 없다', () => {
    expect(markup()).toMatch(/<button[^>]*disabled[^>]*>등록</);
  });

  it('프로젝트 목록을 받는 동안과 받지 못했을 때를 알린다', () => {
    expect(textOf(markup({ candidates: { status: 'loading' } }))).toContain('프로젝트를 불러오는 중…');
    /** 받지 못한 상태의 글자. */
    const failed = textOf(markup({ candidates: { status: 'failed', reason: 'network' } }));
    expect(failed).toContain('연결할 수 없어 프로젝트 목록을 불러오지 못했습니다.');
    expect(failed).toContain('다시 불러오기');
  });

  it('토큰 확인 필요로 목록을 못 받으면 다시 불러오기 대신 토큰을 먼저 확인하라고 알린다', () => {
    const text = textOf(markup({ candidates: { status: 'failed', reason: 'no-token' } }));

    expect(text).toContain('토큰을 다시 확인해야');
    expect(text).not.toContain('다시 불러오기');
  });
});

describe('Sentry 프로젝트 편집 모달', () => {
  it('프로젝트는 고치지 못하고, 지금 필터와 저장소가 채워져 있으며, [등록 해제]가 있다', () => {
    const html = markup({ editing: REGISTERED, registeredIds: new Set(['11']) });
    const text = textOf(html);

    expect(text).toContain('진단할 프로젝트 편집');
    expect(text).toContain('조직 A / 웹');
    expect(html).not.toContain('aria-label="프로젝트"');
    expect(text).toContain('/fake/work/web-app');
    expect(text).toContain('등록 해제');
    expect(text).toContain('저장');
    expect(html).toMatch(/<option value="production" selected=""/);
  });

  it('받아 둔 목록에 없는 환경으로 필터가 걸려 있어도 그 환경이 선택지에 남는다', () => {
    const html = markup({ editing: { ...REGISTERED, environment: 'qa' }, candidates: { status: 'idle' } });

    expect(html).toMatch(/<option value="qa" selected=""/);
  });

  it('고를 환경을 받지 못했으면 까닭과 [다시 불러오기]를 환경 칸에 보인다', () => {
    /** 받지 못한 상태의 편집 창 글자. */
    const failed = textOf(markup({ editing: REGISTERED, candidates: { status: 'failed', reason: 'network' } }));

    expect(failed).toMatch(/환경 모든 환경 production 연결할 수 없어 프로젝트 목록을 불러오지 못했습니다\. 인터넷 연결을 확인해 주세요\. 다시 불러오기 레벨/);
    // 이 프로젝트의 조직만 받지 못한 때도 알리고, 이 프로젝트가 목록에 있으면 알리지 않는다.
    expect(textOf(markup({ editing: REGISTERED, candidates: { ...LOADED, projects: [], incomplete: true } }))).toMatch(
      /환경 모든 환경 production 일부 조직의 프로젝트 목록은 불러오지 못했습니다\. 다시 불러오기 레벨/,
    );
    expect(textOf(markup({ editing: REGISTERED, candidates: { ...LOADED, incomplete: true } }))).not.toContain('다시 불러오기');
  });
});

describe('Sentry 프로젝트 모달: 재현 묶음', () => {
  /** 재현 묶음의 글자. 없으면 `null`. */
  const reproductionGroup = (html: string) => html.match(/<fieldset class="[^"]*reproduction-group[^"]*"[^>]*>(.*?)<\/fieldset>/)?.[1] ?? null;

  it('편집 창은 저장소가 있으면 도움말과 "재현 허용" 체크 상자를 보이고, 꺼져 있으면 안내 상자는 없다', () => {
    const html = markup({ editing: REGISTERED });
    const group = reproductionGroup(html);

    expect(group).not.toBeNull();
    expect(textOf(group!)).toContain('재현');
    expect(textOf(group!)).toContain('켜면 이 프로젝트의 오류를 내 PC에서 직접 따라 해 봅니다.');
    expect(group).toMatch(/<input type="checkbox"\/>재현 허용/);
    expect(textOf(group!)).not.toContain('켜면 허용되는 일');
  });

  it('이미 켠 프로젝트의 편집 창은 체크되고 안내 상자가 펼쳐진 채로 열린다. 확인 모달은 따로 뜨지 않는다', () => {
    const html = markup({ editing: { ...REGISTERED, reproductionEnabled: true } });
    const group = reproductionGroup(html)!;
    const text = textOf(group);

    expect(group).toMatch(/<input type="checkbox" checked=""\/>재현 허용/);
    expect(text).toContain('켜면 허용되는 일');
    expect(text).toContain('저장소 사본 안에서 명령을 돌리고 파일을 고칩니다. 원본은 건드리지 않습니다.');
    expect(text).toContain('인터넷에 연결합니다.');
    expect(text).toContain('에이전트에 등록해 둔 도구(MCP)를 씁니다.');
    expect(group).toContain('<p class="danger-text">저장소의 .env 파일을 그대로 씁니다. 운영 키가 들어 있다면 켜지 마세요.</p>');
    expect(group).toMatch(/<p class="muted small">\.env 파일의 값과 MCP 인증 값은 에이전트에게 노출될 수 있습니다\. 막을 방법이 없어서 켜기 전에 알려 드립니다\.<\/p>/);
    expect(text).not.toContain('실행');
    expect(html.match(/modal-backdrop/g)).toHaveLength(1);
  });

  it('저장소가 없는 프로젝트의 편집 창에는 재현 묶음이 없다', () => {
    expect(reproductionGroup(markup({ editing: { ...REGISTERED, repo: null } }))).toBeNull();
  });

  it('추가 창은 저장소를 고르기 전에 재현 묶음이 없다', () => {
    expect(reproductionGroup(markup())).toBeNull();
    expect(textOf(markup())).not.toContain('재현 허용');
  });

  it('재현을 지원하지 않는 OS(Windows)에서는 저장소가 있어도 재현 묶음이 없다', () => {
    const html = markup({ editing: { ...REGISTERED, reproductionEnabled: true }, reproductionSupported: false });

    expect(reproductionGroup(html)).toBeNull();
    expect(textOf(html)).not.toContain('재현');
  });
});

describe('Sentry 프로젝트 모달: 저장소를 바꾸면 재현 허용 체크가 풀린다', () => {
  /** 재현 묶음의 글자. */
  const groupText = (props: Partial<Parameters<typeof ReproductionGroup>[0]> = {}) =>
    textOf(renderToStaticMarkup(<ReproductionGroup enabled={false} offByRepoChange={false} disabled={false} onChange={() => {}} {...props} />));

  /** 재현을 켜 둔 프로젝트의 편집 창이 열렸을 때의 값. */
  const ON = { repoPath: '/fake/work/web-app', reproductionEnabled: true };
  /** 재현이 꺼져 있던 프로젝트의 편집 창이 열렸을 때의 값. */
  const OFF = { repoPath: '/fake/work/web-app', reproductionEnabled: false };

  it('체크가 풀린 체크 상자 아래에 이유가 한 줄 보이고, 다시 체크하면 이유가 사라지고 안내 상자가 펼쳐진다', () => {
    const off = groupText({ enabled: false, offByRepoChange: true });
    expect(off).toContain('저장소를 바꿔서 재현 허용을 껐습니다. 새 저장소에서도 재현하려면 다시 켜 주세요.');
    expect(off).not.toContain('켜면 허용되는 일');

    const again = groupText({ enabled: true, offByRepoChange: false });
    expect(again).not.toContain('저장소를 바꿔서');
    expect(again).toContain('켜면 허용되는 일');
  });

  it('이유가 없으면 문구를 보이지 않는다', () => {
    expect(groupText({ enabled: false })).not.toContain('저장소를 바꿔서');
  });

  it('켜 둔 프로젝트의 저장소를 다른 폴더로 바꾸면 체크가 풀리고, 지우는 것도 같다', () => {
    expect(reproductionAfterRepoChange(ON, true, '/fake/work/web-app', '/fake/work/other')).toBe(false);
    expect(reproductionAfterRepoChange(ON, true, '/fake/work/web-app', null)).toBe(false);
  });

  it('같은 폴더를 다시 고르면 체크가 그대로다. 바꾼 뒤 다시 체크했으면 그 폴더를 또 골라도 유지된다', () => {
    expect(reproductionAfterRepoChange(ON, true, '/fake/work/web-app', '/fake/work/web-app')).toBe(true);
    expect(reproductionAfterRepoChange(ON, true, '/fake/work/other', '/fake/work/other')).toBe(true);
  });

  it('원래 저장소로 되돌리면 처음 체크 상태로 돌아간다', () => {
    expect(reproductionAfterRepoChange(ON, false, '/fake/work/other', '/fake/work/web-app')).toBe(true);
    expect(reproductionAfterRepoChange(OFF, false, '/fake/work/other', '/fake/work/web-app')).toBe(false);
  });

  it('꺼져 있던 프로젝트는 저장소를 바꿔도 체크가 꺼진 채이고 이유도 보이지 않는다', () => {
    expect(reproductionAfterRepoChange(OFF, false, '/fake/work/web-app', '/fake/work/other')).toBe(false);
    expect(withRepoPath({ ...OFF, offByRepoChange: false }, OFF, '/fake/work/other')).toEqual({ repoPath: '/fake/work/other', reproductionEnabled: false, offByRepoChange: false });
  });

  it('추가 창은 저장소를 바꿔도 체크를 건드리지 않는다', () => {
    expect(reproductionAfterRepoChange(null, true, '/fake/work/a', '/fake/work/b')).toBe(true);
    expect(withRepoPath({ repoPath: '/fake/work/a', reproductionEnabled: true, offByRepoChange: false }, null, '/fake/work/b')).toMatchObject({ reproductionEnabled: true, offByRepoChange: false });
  });

  it('켜 두었던 프로젝트의 저장소가 바뀌어 체크가 풀리면 이유가 남고, 다른 폴더로 또 바꿔도 유지되며, 원래 저장소로 돌아오면 사라진다', () => {
    /** 열었을 때의 창 값. */
    const opened: ReproductionDraft = { ...ON, offByRepoChange: false };
    const changed = withRepoPath(opened, ON, '/fake/work/other');
    expect(changed).toEqual({ repoPath: '/fake/work/other', reproductionEnabled: false, offByRepoChange: true });

    expect(withRepoPath(changed, ON, '/fake/work/third').offByRepoChange).toBe(true);
    expect(withRepoPath(changed, ON, '/fake/work/web-app')).toEqual({ ...ON, offByRepoChange: false });
  });

  it('사용자가 체크를 직접 풀어 둔 상태에서 저장소를 바꾸면 저장소 때문에 껐다는 이유는 붙지 않는다', () => {
    /** 켜 두었다가 사용자가 직접 체크를 푼 창 값. */
    const unchecked: ReproductionDraft = { ...ON, reproductionEnabled: false, offByRepoChange: false };

    expect(withRepoPath(unchecked, ON, '/fake/work/other').offByRepoChange).toBe(false);
  });
});

describe('Sentry 프로젝트 문구', () => {
  it('저장소 이름은 경로의 마지막 폴더이고 Windows 경로도 읽는다', () => {
    expect(folderName('/fake/work/web-app')).toBe('web-app');
    expect(folderName('C:\\fake\\work\\web-app\\')).toBe('web-app');
  });

  it('줄의 상태는 토큰 문제가 먼저, 접근 불가가 그다음, 매핑 없음이 그다음이다', () => {
    expect(projectStatus(REGISTERED, true)).toBe('token-problem');
    expect(projectStatus({ ...REGISTERED, access: 'inaccessible' }, false)).toBe('inaccessible');
    expect(projectStatus({ ...REGISTERED, repo: null }, false)).toBe('unmapped');
    expect(projectStatus(REGISTERED, false)).toBe('watching');
  });

  it('모든 환경이면 "모든 환경"으로 적는다', () => {
    expect(projectFilterSummary({ ...REGISTERED, environment: null, repo: null })).toBe('모든 환경 · fatal, error · 저장소 없음');
  });
});
