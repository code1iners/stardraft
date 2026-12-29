import { describe, expect, it } from 'vitest';
import {
  AGENT_MODEL_MAX_LENGTH,
  DRAFT_TEXT_MAX_LENGTH,
  EDITOR_COMMAND_MAX_LENGTH,
  EXTRA_INSTRUCTIONS_MAX_LENGTH,
  FLOW_API_KEY_MAX_LENGTH,
  FLOW_PROJECT_ID_MAX_LENGTH,
  parseAppCommand,
  RECIPIENT_NAME_MAX_LENGTH,
  SENTRY_TOKEN_MAX_LENGTH,
  REGENERATION_TEXT_MAX_LENGTH,
  SECRET_PATTERN_MAX_LENGTH,
  UPDATE_BANNER_MAX_LENGTH,
  REPO_FOLDER_PATH_MAX_LENGTH,
} from './ipc';

describe('렌더러가 보낸 명령 검사', () => {
  it('설정 열기 명령을 칸과 함께 받는다', () => {
    expect(parseAppCommand({ type: 'open-settings', section: 'agent' })).toEqual({
      type: 'open-settings',
      section: 'agent',
    });
  });

  it('칸이 없는 설정 열기 명령을 받는다', () => {
    expect(parseAppCommand({ type: 'open-settings' })).toEqual({ type: 'open-settings' });
  });

  it('데이터 폴더와 로그 폴더 열기 명령을 받는다', () => {
    expect(parseAppCommand({ type: 'open-folder', folder: 'data' })).toEqual({ type: 'open-folder', folder: 'data' });
    expect(parseAppCommand({ type: 'open-folder', folder: 'logs' })).toEqual({ type: 'open-folder', folder: 'logs' });
  });

  it('정해진 폴더가 아니면 폴더 열기 명령을 거부한다', () => {
    expect(parseAppCommand({ type: 'open-folder', folder: '/etc' })).toBeNull();
    expect(parseAppCommand({ type: 'open-folder' })).toBeNull();
  });

  it('키 확인 명령은 붙여 넣은 키를 그대로 받는다', () => {
    expect(parseAppCommand({ type: 'check-flow-key', apiKey: ' fake-key-1\n' })).toEqual({
      type: 'check-flow-key',
      apiKey: ' fake-key-1\n',
    });
  });

  it('키가 비었거나 문자열이 아니거나 너무 길면 키 확인 명령을 거부한다', () => {
    expect(parseAppCommand({ type: 'check-flow-key', apiKey: '' })).toBeNull();
    expect(parseAppCommand({ type: 'check-flow-key', apiKey: ' \n ' })).toBeNull();
    expect(parseAppCommand({ type: 'check-flow-key', apiKey: 42 })).toBeNull();
    expect(parseAppCommand({ type: 'check-flow-key' })).toBeNull();
    expect(parseAppCommand({ type: 'check-flow-key', apiKey: 'k'.repeat(FLOW_API_KEY_MAX_LENGTH + 1) })).toBeNull();
  });

  it('토큰 확인 명령은 붙여 넣은 토큰을 그대로 받고, 비었거나 문자열이 아니거나 너무 길면 거부한다', () => {
    expect(parseAppCommand({ type: 'check-sentry-token', token: ' fake-token-1\n' })).toEqual({
      type: 'check-sentry-token',
      token: ' fake-token-1\n',
    });
    expect(parseAppCommand({ type: 'check-sentry-token', token: '' })).toBeNull();
    expect(parseAppCommand({ type: 'check-sentry-token', token: ' \n ' })).toBeNull();
    expect(parseAppCommand({ type: 'check-sentry-token', token: 42 })).toBeNull();
    expect(parseAppCommand({ type: 'check-sentry-token' })).toBeNull();
    expect(parseAppCommand({ type: 'check-sentry-token', token: 't'.repeat(SENTRY_TOKEN_MAX_LENGTH + 1) })).toBeNull();
  });

  it('토큰 확인 그만두기와 Sentry 연결 끊기 명령을 받는다', () => {
    expect(parseAppCommand({ type: 'cancel-sentry-token-check' })).toEqual({ type: 'cancel-sentry-token-check' });
    expect(parseAppCommand({ type: 'disconnect-sentry' })).toEqual({ type: 'disconnect-sentry' });
  });

  it('Sentry 프로젝트 등록·편집 명령은 환경(없으면 null)과 하나 이상의 아는 레벨과 저장소(없으면 null), 재현 허용(참·거짓)을 받는다', () => {
    /** 맞는 명령의 나머지 값. */
    const ok = { projectId: '11', environment: 'production', levels: ['fatal', 'error'], repoPath: '/fake/work/web', reproductionEnabled: true };

    expect(parseAppCommand({ type: 'register-sentry-project', ...ok })).toEqual({ type: 'register-sentry-project', ...ok });
    expect(parseAppCommand({ type: 'update-sentry-project', ...ok, environment: null, repoPath: null })).toEqual({
      type: 'update-sentry-project',
      ...ok,
      environment: null,
      repoPath: null,
    });
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, projectId: '' })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, projectId: 11 })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, environment: '' })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, environment: 'e'.repeat(65) })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, levels: [] })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, levels: ['error', 'critical'] })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, repoPath: '' })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, repoPath: undefined })).toBeNull();
    expect(parseAppCommand({ type: 'register-sentry-project', ...ok, reproductionEnabled: undefined })).toBeNull();
    expect(parseAppCommand({ type: 'update-sentry-project', ...ok, reproductionEnabled: 'yes' })).toBeNull();
  });

  it('Sentry 프로젝트 등록 해제와 저장소 고르기 명령은 프로젝트 ID를 받고, 목록·폴더 고르기 명령은 값 없이 받는다', () => {
    expect(parseAppCommand({ type: 'unregister-sentry-project', projectId: '11' })).toEqual({ type: 'unregister-sentry-project', projectId: '11' });
    expect(parseAppCommand({ type: 'pick-sentry-project-repo', projectId: '11' })).toEqual({ type: 'pick-sentry-project-repo', projectId: '11' });
    expect(parseAppCommand({ type: 'unregister-sentry-project', projectId: '' })).toBeNull();
    expect(parseAppCommand({ type: 'pick-sentry-project-repo' })).toBeNull();
    for (const type of ['refresh-sentry-projects', 'load-sentry-candidates', 'pick-sentry-draft-folder']) {
      expect(parseAppCommand({ type })).toEqual({ type });
    }
  });

  it('다른 계정으로 바꾸기 확인과 키 확인 그만두기 명령을 받는다', () => {
    expect(parseAppCommand({ type: 'confirm-flow-account-switch' })).toEqual({ type: 'confirm-flow-account-switch' });
    expect(parseAppCommand({ type: 'cancel-flow-key-check' })).toEqual({ type: 'cancel-flow-key-check' });
  });

  it('에이전트 확인 명령은 앱이 아는 에이전트만 받고, 렌더러가 실은 경로나 명령은 버린다', () => {
    expect(parseAppCommand({ type: 'check-agents' })).toEqual({ type: 'check-agents' });
    expect(parseAppCommand({ type: 'check-agent', agent: 'codex' })).toEqual({ type: 'check-agent', agent: 'codex' });
    expect(parseAppCommand({ type: 'rediscover-agent', agent: 'claude-code' })).toEqual({ type: 'rediscover-agent', agent: 'claude-code' });
    expect(parseAppCommand({ type: 'pick-agent-cli', agent: 'codex', path: '/tmp/evil' })).toEqual({ type: 'pick-agent-cli', agent: 'codex' });
    expect(parseAppCommand({ type: 'copy-agent-fix-command', agent: 'claude-code', text: 'rm -rf ~' })).toEqual({
      type: 'copy-agent-fix-command',
      agent: 'claude-code',
    });
    for (const type of ['check-agent', 'rediscover-agent', 'pick-agent-cli', 'copy-agent-fix-command']) {
      expect(parseAppCommand({ type })).toBeNull();
      expect(parseAppCommand({ type, agent: 'gemini' })).toBeNull();
    }
  });

  it('기본 에이전트 고르기 명령은 앱이 아는 에이전트만 받는다', () => {
    expect(parseAppCommand({ type: 'set-default-agent', agent: 'codex' })).toEqual({ type: 'set-default-agent', agent: 'codex' });
    expect(parseAppCommand({ type: 'set-default-agent', agent: 'gemini' })).toBeNull();
    expect(parseAppCommand({ type: 'set-default-agent' })).toBeNull();
  });

  it('모델 고르기 명령은 모델 이름이나 기본 모델(null)을 받는다', () => {
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'claude-code', model: 'opus' })).toEqual({
      type: 'set-agent-model',
      agent: 'claude-code',
      model: 'opus',
    });
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'claude-code', model: null })).toEqual({
      type: 'set-agent-model',
      agent: 'claude-code',
      model: null,
    });
  });

  it('모델 이름이 비었거나 문자열이 아니거나 너무 길면 모델 고르기 명령을 거부한다', () => {
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'claude-code', model: '' })).toBeNull();
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'claude-code', model: 3 })).toBeNull();
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'claude-code' })).toBeNull();
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'unknown', model: 'opus' })).toBeNull();
    expect(parseAppCommand({ type: 'set-agent-model', agent: 'claude-code', model: 'm'.repeat(AGENT_MODEL_MAX_LENGTH + 1) })).toBeNull();
  });

  it('폐지된 작업 폴더 명령은 받지 않는다', () => {
    expect(parseAppCommand({ type: 'pick-work-folders' })).toBeNull();
    expect(parseAppCommand({ type: 'refresh-work-folders' })).toBeNull();
    expect(parseAppCommand({ type: 'add-suggested-work-folder', path: '/Users/me/workspace' })).toBeNull();
    expect(parseAppCommand({ type: 'remove-work-folder', path: '/Users/me/workspace' })).toBeNull();
  });

  it('경로가 너무 길면 저장소 매핑 명령을 거부한다', () => {
    expect(parseAppCommand({ type: 'remove-mapping-repo', projectId: '101', path: '/'.repeat(REPO_FOLDER_PATH_MAX_LENGTH + 1) })).toBeNull();
  });

  it('저장소 매핑 명령은 Flow 프로젝트 ID를 받고, 폴더 고르기에서 렌더러가 실은 경로는 버린다', () => {
    expect(parseAppCommand({ type: 'refresh-repo-mappings' })).toEqual({ type: 'refresh-repo-mappings' });
    expect(parseAppCommand({ type: 'pick-mapping-repos', projectId: '101', paths: ['/tmp/evil'] })).toEqual({
      type: 'pick-mapping-repos',
      projectId: '101',
    });
    expect(parseAppCommand({ type: 'remove-repo-mapping', projectId: '101' })).toEqual({ type: 'remove-repo-mapping', projectId: '101' });
    expect(parseAppCommand({ type: 'remove-mapping-repo', projectId: '101', path: '/Users/me/api' })).toEqual({
      type: 'remove-mapping-repo',
      projectId: '101',
      path: '/Users/me/api',
    });
  });

  it('Flow 프로젝트 ID나 경로가 비었거나 문자열이 아니거나 너무 길면 저장소 매핑 명령을 거부한다', () => {
    expect(parseAppCommand({ type: 'pick-mapping-repos', projectId: '' })).toBeNull();
    expect(parseAppCommand({ type: 'pick-mapping-repos', projectId: 101 })).toBeNull();
    expect(parseAppCommand({ type: 'remove-repo-mapping', projectId: '1'.repeat(FLOW_PROJECT_ID_MAX_LENGTH + 1) })).toBeNull();
    expect(parseAppCommand({ type: 'remove-mapping-repo', projectId: '101' })).toBeNull();
    expect(parseAppCommand({ type: 'remove-mapping-repo', projectId: '101', path: '' })).toBeNull();
  });

  it('감지 시작 명령을 받는다', () => {
    expect(parseAppCommand({ type: 'start-detection' })).toEqual({ type: 'start-detection' });
  });

  it('로그인 시 자동 시작 명령은 참·거짓만 받는다', () => {
    expect(parseAppCommand({ type: 'set-launch-at-login', enabled: false })).toEqual({ type: 'set-launch-at-login', enabled: false });
    expect(parseAppCommand({ type: 'set-launch-at-login', enabled: 'yes' })).toBeNull();
    expect(parseAppCommand({ type: 'set-launch-at-login' })).toBeNull();
    expect(parseAppCommand({ type: 'set-parallel-work-count', count: 3 })).toEqual({ type: 'set-parallel-work-count', count: 3 });
    for (const count of [0, 6, 2.5, '3', null]) expect(parseAppCommand({ type: 'set-parallel-work-count', count })).toBeNull();
  });

  it('묶음 완료·되돌리기·생성 취소·다시 시도·Flow에서 열기·저장소 매핑 열기 명령은 묶음 ID(양의 정수)를 받는다', () => {
    for (const type of ['complete-bundle', 'restore-bundle', 'cancel-generation', 'retry-bundle', 'open-bundle-in-flow', 'open-repo-mapping'] as const) {
      expect(parseAppCommand({ type, bundleId: 3 })).toEqual({ type, bundleId: 3 });
      expect(parseAppCommand({ type, bundleId: 0 })).toBeNull();
      expect(parseAppCommand({ type, bundleId: 1.5 })).toBeNull();
      expect(parseAppCommand({ type, bundleId: '3' })).toBeNull();
      expect(parseAppCommand({ type })).toBeNull();
    }
  });

  it('진단의 Sentry 저장소 매핑 열기 명령은 진단 ID(양의 정수)를 받는다', () => {
    expect(parseAppCommand({ type: 'open-sentry-repo-mapping', diagnosisId: 4 })).toEqual({ type: 'open-sentry-repo-mapping', diagnosisId: 4 });
    for (const diagnosisId of [0, 1.5, '4', null]) expect(parseAppCommand({ type: 'open-sentry-repo-mapping', diagnosisId })).toBeNull();
  });

  it('보고서 폴더 명령은 인자가 없고, 다른 갈래의 값은 받지 않는다', () => {
    expect(parseAppCommand({ type: 'pick-report-folder' })).toEqual({ type: 'pick-report-folder' });
    expect(parseAppCommand({ type: 'open-report-folder', path: '/아무데나' })).toEqual({ type: 'open-report-folder' });
  });

  it('초안 폴더 명령은 인자가 없고, 경로를 받지 않는다', () => {
    expect(parseAppCommand({ type: 'pick-draft-folder', path: '/아무데나' })).toEqual({ type: 'pick-draft-folder' });
    expect(parseAppCommand({ type: 'open-draft-folder', path: '/아무데나' })).toEqual({ type: 'open-draft-folder' });
  });

  it('내보낸 파일 열기 명령은 진단 ID(양의 정수)만 받고 경로는 받지 않는다', () => {
    expect(parseAppCommand({ type: 'open-diagnosis-export', diagnosisId: 7, path: '/etc/passwd' })).toEqual({ type: 'open-diagnosis-export', diagnosisId: 7 });
    for (const diagnosisId of [0, -1, 2.5, '7', undefined]) expect(parseAppCommand({ type: 'open-diagnosis-export', diagnosisId })).toBeNull();
  });

  it('초안 내보내기와 내보낸 파일 보이기 명령은 묶음 ID(양의 정수)만 받고 경로는 받지 않는다', () => {
    for (const type of ['export-bundle', 'open-bundle-export'] as const) {
      expect(parseAppCommand({ type, bundleId: 3, path: '/etc/passwd' })).toEqual({ type, bundleId: 3 });
      for (const bundleId of [0, -1, 1.5, '3', undefined]) expect(parseAppCommand({ type, bundleId })).toBeNull();
    }
  });

  it('진단의 취소·다시 시도·재현 없이 다시 시도·연장 답·완료·되돌리기 명령은 진단 ID(양의 정수)를 받는다', () => {
    for (const type of ['cancel-diagnosis', 'retry-diagnosis', 'retry-diagnosis-without-reproduction', 'continue-diagnosis', 'stop-diagnosis', 'complete-diagnosis', 'restore-diagnosis', 'export-diagnosis'] as const) {
      expect(parseAppCommand({ type, diagnosisId: 7 })).toEqual({ type, diagnosisId: 7 });
      for (const diagnosisId of [0, -1, 2.5, '7', undefined]) expect(parseAppCommand({ type, diagnosisId })).toBeNull();
    }
  });

  it('[다시 진단] 명령은 진단 ID를, 지시를 덧붙인 [다시 진단] 명령은 진단 ID와 지시 글, 재현도 다시 하기를 받는다', () => {
    expect(parseAppCommand({ type: 'rediagnose', diagnosisId: 7, directive: '무시됨' })).toEqual({ type: 'rediagnose', diagnosisId: 7 });
    for (const diagnosisId of [0, -1, 2.5, '7', undefined]) expect(parseAppCommand({ type: 'rediagnose', diagnosisId })).toBeNull();
    expect(parseAppCommand({ type: 'rediagnose-with-directive', diagnosisId: 7, directive: '캐시를 먼저 의심해 줘', reproduce: false })).toEqual({
      type: 'rediagnose-with-directive',
      diagnosisId: 7,
      directive: '캐시를 먼저 의심해 줘',
      reproduce: false,
    });
    for (const diagnosisId of [0, 2.5, '7', undefined]) expect(parseAppCommand({ type: 'rediagnose-with-directive', diagnosisId, directive: '지시', reproduce: true })).toBeNull();
    for (const directive of [undefined, 3, null, 'x'.repeat(100_000)]) expect(parseAppCommand({ type: 'rediagnose-with-directive', diagnosisId: 7, directive, reproduce: true })).toBeNull();
    for (const reproduce of [undefined, 'true', 1]) expect(parseAppCommand({ type: 'rediagnose-with-directive', diagnosisId: 7, directive: '지시', reproduce })).toBeNull();
  });

  it('진단의 [Sentry에서 열기] 명령은 진단 ID만 받고, 주소는 렌더러가 싣지 못한다', () => {
    expect(parseAppCommand({ type: 'open-diagnosis-in-sentry', diagnosisId: 7, url: 'https://evil.example' })).toEqual({ type: 'open-diagnosis-in-sentry', diagnosisId: 7 });
    for (const diagnosisId of [0, -1, 2.5, '7', undefined]) expect(parseAppCommand({ type: 'open-diagnosis-in-sentry', diagnosisId })).toBeNull();
  });

  it('진단 근거의 [에디터에서 열기] 명령은 진단 ID와 근거 위치(0 이상의 정수)만 받고, 렌더러가 실은 경로는 버린다', () => {
    expect(parseAppCommand({ type: 'open-diagnosis-evidence-in-editor', diagnosisId: 7, evidenceIndex: 0, path: '/etc/passwd' })).toEqual({
      type: 'open-diagnosis-evidence-in-editor',
      diagnosisId: 7,
      evidenceIndex: 0,
    });
    expect(parseAppCommand({ type: 'open-diagnosis-evidence-in-editor', diagnosisId: 0, evidenceIndex: 0 })).toBeNull();
    for (const evidenceIndex of [-1, 1.5, '0', undefined]) expect(parseAppCommand({ type: 'open-diagnosis-evidence-in-editor', diagnosisId: 7, evidenceIndex })).toBeNull();
  });

  it('펼치기와 접기 명령은 진단 ID를 함께 실을 수 있고, 잘못된 진단 ID는 받지 않는다', () => {
    expect(parseAppCommand({ type: 'expand-review', bundleId: null, diagnosisId: 4 })).toEqual({ type: 'expand-review', bundleId: null, diagnosisId: 4 });
    expect(parseAppCommand({ type: 'collapse-review', bundleId: 3, diagnosisId: 4 })).toEqual({ type: 'collapse-review', bundleId: 3, diagnosisId: 4 });
    expect(parseAppCommand({ type: 'collapse-review', bundleId: null, diagnosisId: null })).toEqual({ type: 'collapse-review', bundleId: null });
    for (const diagnosisId of [0, -2, 1.5, '4']) expect(parseAppCommand({ type: 'expand-review', bundleId: null, diagnosisId })).toBeNull();
  });

  it('[게시]와 게시 취소 명령은 묶음 ID만 받고, 렌더러가 실은 게시 본문은 버린다', () => {
    for (const type of ['post-bundle', 'cancel-posting'] as const) {
      expect(parseAppCommand({ type, bundleId: 3, body: '렌더러가 만든 본문' })).toEqual({ type, bundleId: 3 });
      expect(parseAppCommand({ type, bundleId: 0 })).toBeNull();
      expect(parseAppCommand({ type })).toBeNull();
    }
  });

  it('묶음 저장소 연결과 저장소 선택 창 열기 명령은 묶음 ID를, 후보 체크 명령은 경로와 참·거짓을 받고, 나머지 선택 창 명령은 값 없이 받는다', () => {
    for (const type of ['link-bundle-repos', 'open-repo-picker'] as const) {
      expect(parseAppCommand({ type, bundleId: 3 })).toEqual({ type, bundleId: 3 });
      expect(parseAppCommand({ type, bundleId: 0 })).toBeNull();
    }
    expect(parseAppCommand({ type: 'set-repo-picker-checked', path: '/fake/work/api', checked: true })).toEqual({
      type: 'set-repo-picker-checked',
      path: '/fake/work/api',
      checked: true,
    });
    expect(parseAppCommand({ type: 'set-repo-picker-checked', path: '', checked: true })).toBeNull();
    expect(parseAppCommand({ type: 'set-repo-picker-checked', path: '/fake/work/api' })).toBeNull();
    for (const type of ['pick-repo-picker-folders', 'link-repo-picker', 'generate-with-repo-picker', 'close-repo-picker'] as const) {
      expect(parseAppCommand({ type, paths: ['/etc'] })).toEqual({ type });
    }
  });

  it('초안 편집 명령은 묶음 ID와 편집기 텍스트를 받는다. 빈 텍스트와 게시 본문 상한을 넘는 텍스트도 받고, 너무 길면 거부한다', () => {
    expect(parseAppCommand({ type: 'edit-draft', bundleId: 3, text: '고친 초안\n\n둘째 문단' })).toEqual({
      type: 'edit-draft',
      bundleId: 3,
      text: '고친 초안\n\n둘째 문단',
    });
    expect(parseAppCommand({ type: 'edit-draft', bundleId: 3, text: '' })).toEqual({ type: 'edit-draft', bundleId: 3, text: '' });
    expect(parseAppCommand({ type: 'edit-draft', bundleId: 3, text: '가'.repeat(4_120) })).not.toBeNull();
    expect(parseAppCommand({ type: 'edit-draft', bundleId: 3, text: '가'.repeat(DRAFT_TEXT_MAX_LENGTH + 1) })).toBeNull();
    expect(parseAppCommand({ type: 'edit-draft', bundleId: 3 })).toBeNull();
    expect(parseAppCommand({ type: 'edit-draft', bundleId: 0, text: '초안' })).toBeNull();
  });

  it('원래 초안으로 되돌리기 명령은 묶음 ID를, 받는 사람 빼기 명령은 묶음 ID와 받는 사람의 위치·이름을 받는다', () => {
    expect(parseAppCommand({ type: 'revert-draft-edit', bundleId: 3 })).toEqual({ type: 'revert-draft-edit', bundleId: 3 });
    expect(parseAppCommand({ type: 'revert-draft-edit', bundleId: 0 })).toBeNull();
    expect(parseAppCommand({ type: 'remove-recipient', bundleId: 3, index: 1, name: '이영희' })).toEqual({
      type: 'remove-recipient',
      bundleId: 3,
      index: 1,
      name: '이영희',
    });
    expect(parseAppCommand({ type: 'remove-recipient', bundleId: 3, index: 0, name: '' })).toEqual({ type: 'remove-recipient', bundleId: 3, index: 0, name: '' });
    expect(parseAppCommand({ type: 'remove-recipient', bundleId: 3, index: -1, name: '이영희' })).toBeNull();
    expect(parseAppCommand({ type: 'remove-recipient', bundleId: 3, index: 1.5, name: '이영희' })).toBeNull();
    expect(parseAppCommand({ type: 'remove-recipient', bundleId: 3, index: 1 })).toBeNull();
    expect(parseAppCommand({ type: 'remove-recipient', bundleId: 3, index: 1, name: '가'.repeat(RECIPIENT_NAME_MAX_LENGTH + 1) })).toBeNull();
  });

  it('다시 만들기 명령은 묶음 ID를, 지시를 덧붙여 다시 만들기와 요구 고치기 명령은 묶음 ID와 비어 있지 않은 글을 받는다', () => {
    expect(parseAppCommand({ type: 'regenerate-bundle', bundleId: 3 })).toEqual({ type: 'regenerate-bundle', bundleId: 3 });
    expect(parseAppCommand({ type: 'regenerate-bundle', bundleId: 0 })).toBeNull();
    expect(parseAppCommand({ type: 'regenerate-with-directive', bundleId: 3, directive: '더 짧게' })).toEqual({
      type: 'regenerate-with-directive',
      bundleId: 3,
      directive: '더 짧게',
    });
    expect(parseAppCommand({ type: 'fix-requirement', bundleId: 3, requirement: '횟수만 알고 싶다.' })).toEqual({
      type: 'fix-requirement',
      bundleId: 3,
      requirement: '횟수만 알고 싶다.',
    });
    expect(parseAppCommand({ type: 'regenerate-with-directive', bundleId: 3, directive: '가'.repeat(REGENERATION_TEXT_MAX_LENGTH) })).not.toBeNull();
    for (const [field, type] of [
      ['directive', 'regenerate-with-directive'],
      ['requirement', 'fix-requirement'],
    ] as const) {
      expect(parseAppCommand({ type, bundleId: 3, [field]: '   ' })).toBeNull();
      expect(parseAppCommand({ type, bundleId: 3, [field]: '가'.repeat(REGENERATION_TEXT_MAX_LENGTH + 1) })).toBeNull();
      expect(parseAppCommand({ type, bundleId: 3 })).toBeNull();
      expect(parseAppCommand({ type, bundleId: -1, [field]: '글' })).toBeNull();
    }
  });

  it('쓰던 지시를 기억하는 명령은 묶음이나 진단의 ID와 상한 안의 글을 받고, 빈 글도 받는다', () => {
    /** 온전한 명령. */
    const command = { type: 'keep-unsent-directive', target: 'bundle', id: 3, text: '더 짧게' };
    expect(parseAppCommand(command)).toEqual(command);
    expect(parseAppCommand({ ...command, target: 'diagnosis', text: '' })).toEqual({ ...command, target: 'diagnosis', text: '' });
    expect(parseAppCommand({ ...command, target: 'other' })).toBeNull();
    expect(parseAppCommand({ ...command, id: 0 })).toBeNull();
    expect(parseAppCommand({ ...command, text: '가'.repeat(REGENERATION_TEXT_MAX_LENGTH + 1) })).toBeNull();
  });

  it('펼쳐 보기·접어 보기 명령은 보고 있던 묶음 ID나 null을 받는다', () => {
    expect(parseAppCommand({ type: 'expand-review', bundleId: 3 })).toEqual({ type: 'expand-review', bundleId: 3 });
    expect(parseAppCommand({ type: 'collapse-review', bundleId: null })).toEqual({ type: 'collapse-review', bundleId: null });
    expect(parseAppCommand({ type: 'expand-review' })).toBeNull();
    expect(parseAppCommand({ type: 'collapse-review', bundleId: -1 })).toBeNull();
  });

  it('영역 펼침 명령은 창과 영역 이름, 참·거짓을 받는다', () => {
    expect(parseAppCommand({ type: 'set-review-section', window: 'compact', section: 'repository', open: true })).toEqual({
      type: 'set-review-section',
      window: 'compact',
      section: 'repository',
      open: true,
    });
    expect(parseAppCommand({ type: 'set-review-section', window: 'settings', section: 'repository', open: true })).toBeNull();
    for (const section of ['requirement', 'draft', 'evidence', 'progress'] as const) {
      expect(parseAppCommand({ type: 'set-review-section', window: 'expanded', section, open: false })).toEqual({
        type: 'set-review-section',
        window: 'expanded',
        section,
        open: false,
      });
    }
    expect(parseAppCommand({ type: 'set-review-section', window: 'expanded', section: 'code', open: true })).toBeNull();
    expect(parseAppCommand({ type: 'set-review-section', window: 'expanded', section: 'original', open: 'yes' })).toBeNull();
  });

  it('에디터에서 열기 명령은 묶음 ID와 근거 위치만 받고, 렌더러가 실은 파일 경로는 버린다', () => {
    expect(parseAppCommand({ type: 'open-evidence-in-editor', bundleId: 3, evidenceIndex: 0, path: '/etc/passwd' })).toEqual({
      type: 'open-evidence-in-editor',
      bundleId: 3,
      evidenceIndex: 0,
    });
    expect(parseAppCommand({ type: 'open-evidence-in-editor', bundleId: 3, evidenceIndex: -1 })).toBeNull();
    expect(parseAppCommand({ type: 'open-evidence-in-editor', bundleId: 3, evidenceIndex: 0.5 })).toBeNull();
  });

  it('에디터 고르기와 고르기 창 닫기 명령을 받는다', () => {
    expect(parseAppCommand({ type: 'choose-editor', appId: 'jetbrains:WebStorm' })).toEqual({ type: 'choose-editor', appId: 'jetbrains:WebStorm' });
    expect(parseAppCommand({ type: 'choose-editor', appId: '' })).toBeNull();
    expect(parseAppCommand({ type: 'close-editor-picker' })).toEqual({ type: 'close-editor-picker' });
  });

  it('에디터 설정 명령은 찾은 에디터, 직접 지정한 명령, 다시 고르기(null)를 받고 다른 필드는 버린다', () => {
    expect(parseAppCommand({ type: 'set-editor', choice: { kind: 'app', appId: 'vscode', extra: 1 } })).toEqual({ type: 'set-editor', choice: { kind: 'app', appId: 'vscode' } });
    expect(parseAppCommand({ type: 'set-editor', choice: { kind: 'command', command: 'subl {file}:{line}' } })).toEqual({
      type: 'set-editor',
      choice: { kind: 'command', command: 'subl {file}:{line}' },
    });
    expect(parseAppCommand({ type: 'set-editor', choice: null })).toEqual({ type: 'set-editor', choice: null });
    expect(parseAppCommand({ type: 'set-editor', choice: { kind: 'command', command: ' ' } })).toBeNull();
    expect(parseAppCommand({ type: 'set-editor', choice: { kind: 'command', command: 'x'.repeat(EDITOR_COMMAND_MAX_LENGTH + 1) } })).toBeNull();
    expect(parseAppCommand({ type: 'set-editor', choice: { kind: 'shell', command: 'rm' } })).toBeNull();
  });

  it('최근 멘션 확인 명령은 아는 창, 숫자 알림 ID, 묶음 ID만 받는다', () => {
    expect(parseAppCommand({ type: 'open-manual-check', window: 'popover', extra: 1 })).toEqual({ type: 'open-manual-check', window: 'popover' });
    expect(parseAppCommand({ type: 'open-manual-check', window: 'settings' })).toEqual({ type: 'open-manual-check', window: 'settings' });
    expect(parseAppCommand({ type: 'open-manual-check', window: 'expanded' })).toBeNull();
    expect(parseAppCommand({ type: 'close-manual-check' })).toEqual({ type: 'close-manual-check' });
    expect(parseAppCommand({ type: 'select-manual-check-tab', tab: 'assignments', extra: 1 })).toEqual({ type: 'select-manual-check-tab', tab: 'assignments' });
    expect(parseAppCommand({ type: 'select-manual-check-tab', tab: 'mentions' })).toEqual({ type: 'select-manual-check-tab', tab: 'mentions' });
    expect(parseAppCommand({ type: 'select-manual-check-tab', tab: 'other' })).toBeNull();
    expect(parseAppCommand({ type: 'reload-manual-check' })).toEqual({ type: 'reload-manual-check' });
    expect(parseAppCommand({ type: 'load-more-manual-check' })).toEqual({ type: 'load-more-manual-check' });
    expect(parseAppCommand({ type: 'pick-manual-check', alarmId: '1234567890', extra: 1 })).toEqual({ type: 'pick-manual-check', alarmId: '1234567890' });
    expect(parseAppCommand({ type: 'pick-manual-check', alarmId: '12a' })).toBeNull();
    expect(parseAppCommand({ type: 'pick-manual-check', alarmId: 12 })).toBeNull();
  });

  it('추가 지침은 빈 글도 받되 상한까지만, 비밀 파일 패턴은 비어 있지 않고 상한 안인 글만 받는다. 알림 시험은 값 없이 받는다', () => {
    expect(parseAppCommand({ type: 'set-extra-instructions', text: '맺음말을 붙입니다.\n호칭은 님.', extra: 1 })).toEqual({
      type: 'set-extra-instructions',
      text: '맺음말을 붙입니다.\n호칭은 님.',
    });
    expect(parseAppCommand({ type: 'set-extra-instructions', text: '' })).toEqual({ type: 'set-extra-instructions', text: '' });
    expect(parseAppCommand({ type: 'set-extra-instructions', text: 'x'.repeat(EXTRA_INSTRUCTIONS_MAX_LENGTH + 1) })).toBeNull();
    expect(parseAppCommand({ type: 'set-extra-instructions', text: 3 })).toBeNull();
    expect(parseAppCommand({ type: 'add-secret-pattern', pattern: ' *.vault.yml ' })).toEqual({ type: 'add-secret-pattern', pattern: ' *.vault.yml ' });
    expect(parseAppCommand({ type: 'add-secret-pattern', pattern: '  ' })).toBeNull();
    expect(parseAppCommand({ type: 'add-secret-pattern', pattern: 'x'.repeat(SECRET_PATTERN_MAX_LENGTH + 1) })).toBeNull();
    expect(parseAppCommand({ type: 'add-secret-pattern', pattern: ['*.env'] })).toBeNull();
    expect(parseAppCommand({ type: 'test-notification', title: '가짜' })).toEqual({ type: 'test-notification' });
  });

  it('업데이트 [지금 확인]과 [다시 시도] 명령은 값 없이 받고, [사이트에서 받기]는 정해진 사이트 섹션만 받으며 렌더러가 실은 주소는 버린다', () => {
    expect(parseAppCommand({ type: 'check-for-update' })).toEqual({ type: 'check-for-update' });
    expect(parseAppCommand({ type: 'retry-update', version: '0.2.0' })).toEqual({ type: 'retry-update' });
    expect(parseAppCommand({ type: 'open-site', section: 'update', url: 'https://example.test/' })).toEqual({ type: 'open-site', section: 'update' });
    expect(parseAppCommand({ type: 'open-site', section: 'https://example.test/' })).toBeNull();
    expect(parseAppCommand({ type: 'open-site' })).toBeNull();
    expect(parseAppCommand({ type: 'open-site', section: 'changelog' })).toEqual({ type: 'open-site', section: 'changelog' });
  });

  it('다시 시작 명령들은 값 없이 받고, 띠 닫기는 상태와 버전으로 된 띠 이름만 받는다', () => {
    for (const type of [
      'restart-to-update',
      'confirm-update-restart',
      'cancel-update-restart-confirm',
      'restart-update-now',
      'cancel-update-restart',
      'retry-update-install',
    ] as const) {
      expect(parseAppCommand({ type, version: '0.2.0' })).toEqual({ type });
    }
    expect(parseAppCommand({ type: 'dismiss-update-banner', banner: 'signature-failed:0.2.0' })).toEqual({
      type: 'dismiss-update-banner',
      banner: 'signature-failed:0.2.0',
    });
    expect(parseAppCommand({ type: 'dismiss-update-banner', banner: 'x'.repeat(UPDATE_BANNER_MAX_LENGTH + 1) })).toBeNull();
    expect(parseAppCommand({ type: 'dismiss-update-banner', banner: '<script>' })).toBeNull();
    expect(parseAppCommand({ type: 'dismiss-update-banner' })).toBeNull();
  });

  it('재현 명령은 아는 방식, 아는 에이전트와 비지 않은 서버 이름만 받는다. 저장소별 재현 허용과 환경 파일 명령은 없다', () => {
    expect(parseAppCommand({ type: 'refresh-reproduction-servers' })).toEqual({ type: 'refresh-reproduction-servers' });
    for (const type of ['refresh-reproduction-repos', 'set-reproduction-enabled', 'pick-reproduction-env-file', 'pick-reproduction-env-file-draft']) {
      expect(parseAppCommand({ type, repoPath: '/fake/web', enabled: true, envFile: '/fake/dev.env' })).toBeNull();
    }

    expect(parseAppCommand({ type: 'set-reproduction-tool-mode', mode: 'manual' })).toEqual({ type: 'set-reproduction-tool-mode', mode: 'manual' });
    expect(parseAppCommand({ type: 'set-reproduction-tool-mode', mode: 'everything' })).toBeNull();

    expect(parseAppCommand({ type: 'set-reproduction-server-enabled', agent: 'codex', name: 'playwright', enabled: true, env: { A: 'b' } })).toEqual({
      type: 'set-reproduction-server-enabled',
      agent: 'codex',
      name: 'playwright',
      enabled: true,
    });
    expect(parseAppCommand({ type: 'set-reproduction-server-enabled', agent: 'gemini', name: 'x', enabled: true })).toBeNull();
    expect(parseAppCommand({ type: 'set-reproduction-server-enabled', agent: 'codex', name: '', enabled: true })).toBeNull();
    expect(parseAppCommand({ type: 'set-reproduction-server-enabled', agent: 'codex', name: 'x'.repeat(201), enabled: true })).toBeNull();
  });

  it('모르는 칸, 모르는 명령, 객체가 아닌 값은 거부한다', () => {
    expect(parseAppCommand({ type: 'open-settings', section: '../../etc' })).toBeNull();
    expect(parseAppCommand({ type: 'run-shell', command: 'rm -rf /' })).toBeNull();
    expect(parseAppCommand('open-settings')).toBeNull();
    expect(parseAppCommand(null)).toBeNull();
  });
});
