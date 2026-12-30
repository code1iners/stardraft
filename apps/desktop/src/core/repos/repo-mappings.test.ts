import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../fakes/fake-clock';
import { FakeFlowApi } from '../fakes/fake-flow-api';
import { MemorySettingsStore } from '../fakes/memory-settings-store';
import { createLogger } from '../logging/logger';
import type { FlowConnection, FlowProject } from '../ports/flow-api';
import type { Settings } from '../ports/settings-store';
import { RepoMappings } from './repo-mappings';

/** 테스트마다 만드는 가짜 홈 폴더. */
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'stardraft-mapping-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/** 홈 아래에 폴더를 만든다. */
async function folder(relative: string): Promise<string> {
  const dir = join(home, relative);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** 가짜 참여 Flow 프로젝트. 실제 회사 데이터가 아니다. */
const PROJECT_A: FlowProject = { projectId: '101', title: '가짜 프로젝트 A', projectUrl: 'https://flow.example.test/p/101' };
const PROJECT_B: FlowProject = { projectId: '102', title: '가짜 프로젝트 B', projectUrl: null };

/** 설정과 가짜 Flow로 저장소 매핑을 만들고 저장된 매핑을 읽어 둔다. `flow`가 `null`이면 키가 없는 상태다. */
async function setup(settings: Partial<Settings> = {}, flow: FakeFlowApi | null = withProjects([PROJECT_A, PROJECT_B])) {
  const settingsStore = new MemorySettingsStore(settings);
  /** Flow가 키를 거부했다고 알린 횟수. */
  const rejected = { count: 0 };
  /** 지금 키로 부르는 Flow. */
  const connection: FlowConnection | null = flow && { api: flow, reportKeyRejected: () => (rejected.count += 1) };
  const mappings = new RepoMappings({ settingsStore, logger: createLogger([], new FakeClock()), connectFlow: () => connection });
  await mappings.load();
  return { settingsStore, mappings, rejected, flow };
}

/** 참여 프로젝트로 이 목록을 돌려주는 가짜 Flow. */
function withProjects(projects: FlowProject[]): FakeFlowApi {
  const flow = new FakeFlowApi();
  flow.respondToListParticipantProjects({ ok: true, value: projects });
  return flow;
}

describe('참여 Flow 프로젝트 목록', () => {
  it('GET /user/projects/participants로 받은 프로젝트를 고를 목록으로 보이고, 매핑에 이름과 주소를 붙인다', async () => {
    const api = await folder('api');
    const { mappings, flow } = await setup({ repoMappings: { '101': [api] } });

    await mappings.refresh();

    expect(flow?.requests).toEqual(['GET /user/projects/participants']);
    expect(mappings.state().projects).toEqual({ status: 'loaded', projects: [PROJECT_A, PROJECT_B] });
    expect(mappings.state().mappings).toEqual([
      {
        projectId: '101',
        title: '가짜 프로젝트 A',
        repos: [{ path: api, status: 'found' }],
        missing: false,
      },
    ]);
  });

  it('키가 없으면 부르지 않고 키가 없다고 보인다', async () => {
    const { mappings } = await setup({}, null);

    await mappings.refresh();

    expect(mappings.state().projects).toEqual({ status: 'failed', reason: 'no-key' });
  });

  it('Flow가 키를 거부하면 실패를 보이고 키 확인 필요를 알린다', async () => {
    const flow = new FakeFlowApi();
    flow.respondToListParticipantProjects({ ok: false, failure: { kind: 'unauthorized' } });
    const { mappings, rejected } = await setup({}, flow);

    await mappings.refresh();

    expect(mappings.state().projects).toEqual({ status: 'failed', reason: 'unauthorized' });
    expect(rejected.count).toBe(1);
  });

  it('앱을 켤 때 한 번 받아 두면 다시 조회하지 않고 프로젝트 이름과 주소를 안다', async () => {
    const { mappings, flow } = await setup();

    await mappings.loadProjectsAtStart();

    expect(mappings.state().projects).toEqual({ status: 'loaded', projects: [PROJECT_A, PROJECT_B] });
    expect(mappings.loadedProjectTitle('101')).toBe('가짜 프로젝트 A');
    // 켜는 사이 다른 일이 이미 받았으면 또 받지 않는다.
    await mappings.loadProjectsAtStart();
    expect(flow?.requests).toEqual(['GET /user/projects/participants']);
  });

  it('앱을 켤 때 다른 일이 목록을 받는 중이면 겹쳐 받지 않는다', async () => {
    const { mappings, flow } = await setup();

    await Promise.all([mappings.refresh(), mappings.loadProjectsAtStart()]);

    expect(flow?.requests).toEqual(['GET /user/projects/participants']);
    expect(mappings.state().projects.status).toBe('loaded');
  });

  it('앱을 켤 때 쓸 키가 없으면 목록 상태를 바꾸지 않고, 받지 못해도 던지지 않으며 나중에 다시 받을 수 있다', async () => {
    const { mappings: withoutKey } = await setup({}, null);
    await withoutKey.loadProjectsAtStart();
    expect(withoutKey.state().projects).toEqual({ status: 'idle' });

    const flow = new FakeFlowApi();
    flow.respondToListParticipantProjects({ ok: false, failure: { kind: 'network' } });
    const { mappings } = await setup({}, flow);
    await mappings.loadProjectsAtStart();
    expect(mappings.loadedProjectTitle('101')).toBeNull();

    flow.respondToListParticipantProjects({ ok: true, value: [PROJECT_A] });
    await mappings.refresh();
    expect(mappings.loadedProjectTitle('101')).toBe('가짜 프로젝트 A');
  });

  it('연결 실패는 실패 이유만 보이고 저장된 매핑은 그대로 보인다', async () => {
    const api = await folder('api');
    const flow = new FakeFlowApi();
    flow.respondToListParticipantProjects({ ok: false, failure: { kind: 'network' } });
    const { mappings } = await setup({ repoMappings: { '101': [api] } }, flow);

    await mappings.refresh();

    expect(mappings.state().projects).toEqual({ status: 'failed', reason: 'network' });
    expect(mappings.state().mappings).toEqual([
      { projectId: '101', title: null, repos: [{ path: api, status: 'found' }], missing: false },
    ]);
  });
});

describe('저장소 연결', () => {
  it('Flow 프로젝트 하나에 저장소를 여러 개 연결하고 projectId를 키로 절대 경로를 저장한다', async () => {
    const api = await folder('work/api');
    const web = await folder('work/web');
    const { settingsStore, mappings } = await setup();
    await mappings.refresh();

    await mappings.addRepos('101', [api, join(web, '..', 'web')]);
    await mappings.addRepos('101', [api]);

    expect(settingsStore.settings.repoMappings).toEqual({ '101': [api, web] });
    expect(mappings.state().mappings[0]?.repos).toEqual([
      { path: api, status: 'found' },
      { path: web, status: 'found' },
    ]);
  });

  it('git 저장소가 아닌 코드 폴더도 연결한다', async () => {
    const plain = await folder('plain-code');
    await writeFile(join(plain, 'main.ts'), '');
    const { settingsStore, mappings } = await setup();
    await mappings.refresh();

    await mappings.addRepos('102', [plain]);

    expect(settingsStore.settings.repoMappings).toEqual({ '102': [plain] });
  });

  it('참여 목록에도 저장된 매핑에도 없는 Flow 프로젝트에는 연결하지 않는다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup();
    await mappings.refresh();

    await mappings.addRepos('999', [api]);

    expect(settingsStore.settings.repoMappings).toEqual({});
  });

  it('저장소 하나를 지우고, 마지막 저장소를 지우면 매핑도 없앤다', async () => {
    const api = await folder('api');
    const web = await folder('web');
    const { settingsStore, mappings } = await setup({ repoMappings: { '101': [api, web], '102': [web] } });

    await mappings.removeRepo('101', api);
    expect(settingsStore.settings.repoMappings).toEqual({ '101': [web], '102': [web] });

    await mappings.removeRepo('101', web);
    expect(settingsStore.settings.repoMappings).toEqual({ '102': [web] });
  });

  it('매핑을 통째로 지운다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup({ repoMappings: { '101': [api], '102': [api] } });

    await mappings.removeMapping('101');

    expect(settingsStore.settings.repoMappings).toEqual({ '102': [api] });
    expect(mappings.state().mappings.map((mapping) => mapping.projectId)).toEqual(['102']);
  });

  it('네트워크·WSL 폴더는 연결하지 않고 받지 않은 폴더로 돌려준다. 로컬 폴더는 그대로 연결한다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup();
    await mappings.refresh();

    /** 받지 않은 폴더. */
    const rejected = await mappings.addRepos('101', ['\\\\server\\share\\code', api, '\\\\wsl$\\Ubuntu\\repo']);

    expect(rejected).toEqual([
      { path: '\\\\server\\share\\code', reason: 'network' },
      { path: '\\\\wsl$\\Ubuntu\\repo', reason: 'wsl' },
    ]);
    expect(settingsStore.settings.repoMappings).toEqual({ '101': [api] });
  });

  it('참여 목록에 없는 Flow 프로젝트는 받지 않지만, 그 프로젝트의 묶음이 매핑을 기다리는 중이면 매핑을 만든다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup({}, null);

    await mappings.addRepos('900002', [api]);
    expect(settingsStore.settings.repoMappings).toEqual({});

    await mappings.addRepos('900002', [api], true);
    expect(settingsStore.settings.repoMappings).toEqual({ '900002': [api] });
  });

  it('저장 직전에 설정을 다시 읽어 다른 칸의 변경을 덮지 않는다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup();
    await mappings.refresh();
    settingsStore.settings.extraInstructions = '가짜 지침';

    await mappings.addRepos('101', [api]);

    expect(settingsStore.settings.extraInstructions).toBe('가짜 지침');
  });
});

describe('이 Flow 프로젝트에 연결', () => {
  it('지금 구성으로 저장소 매핑을 덮어쓴다. 기존 매핑에 더하지 않고, 고른 순서대로 저장하며 다른 매핑은 그대로 둔다', async () => {
    const [api, web, batch] = [await folder('api'), await folder('web'), await folder('batch')];
    const { settingsStore, mappings } = await setup({ repoMappings: { '101': [api, web], '102': [api] } });

    await mappings.replaceRepos('101', [batch, web]);

    expect(settingsStore.settings.repoMappings).toEqual({ '101': [batch, web], '102': [api] });
    expect(mappings.state().mappings.find((mapping) => mapping.projectId === '101')?.repos).toEqual([
      { path: batch, status: 'found' },
      { path: web, status: 'found' },
    ]);
  });

  it('매핑이 없던 Flow 프로젝트에는 새로 만든다. 참여 목록을 받지 못했어도 멘션이 온 프로젝트라 받는다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup({}, null);

    await mappings.replaceRepos('103', [api, api]);

    expect(settingsStore.settings.repoMappings).toEqual({ '103': [api] });
  });

  it('빈 구성으로는 매핑을 지우지 않는다', async () => {
    const api = await folder('api');
    const { settingsStore, mappings } = await setup({ repoMappings: { '101': [api] } });

    await mappings.replaceRepos('101', []);

    expect(settingsStore.settings.repoMappings).toEqual({ '101': [api] });
  });

  it('구성이 저장소 매핑과 같은지 본다. 순서까지 같아야 같은 구성이다', async () => {
    const [api, web] = [await folder('api'), await folder('web')];
    const { mappings } = await setup({ repoMappings: { '101': [api, web] } });

    expect(mappings.matchOf('101', [api, web])).toBe('same');
    expect(mappings.matchOf('101', [web, api])).toBe('different');
    expect(mappings.matchOf('101', [api])).toBe('different');
    expect(mappings.matchOf('102', [api])).toBe('unmapped');
  });
});

describe('사라진 폴더', () => {
  it('연결된 폴더 중 하나라도 없으면 그 저장소와 매핑을 폴더를 찾을 수 없음으로 보인다', async () => {
    const api = await folder('api');
    const gone = join(home, 'gone');
    const { mappings } = await setup({ repoMappings: { '101': [api, gone] } });

    await mappings.refresh();

    expect(mappings.state().mappings[0]).toEqual(
      expect.objectContaining({
        repos: [
          { path: api, status: 'found' },
          { path: gone, status: 'missing' },
        ],
        missing: true,
      }),
    );
  });

  it('폴더 대신 파일이 있으면 없는 것으로 본다', async () => {
    const file = join(home, 'not-a-folder');
    await writeFile(file, '');
    const { mappings } = await setup({ repoMappings: { '101': [file] } });

    await mappings.refresh();

    expect(mappings.state().mappings[0]?.missing).toBe(true);
  });

  it('다시 훑으면 지워진 폴더를 찾을 수 없음으로 바꾼다', async () => {
    const api = await folder('api');
    const { mappings } = await setup({ repoMappings: { '101': [api] } });
    await mappings.refresh();
    expect(mappings.state().mappings[0]?.missing).toBe(false);

    await rm(api, { recursive: true });
    await mappings.refresh();

    expect(mappings.state().mappings[0]?.repos).toEqual([{ path: api, status: 'missing' }]);
  });
});

describe('초안 실행에 쓸 저장소', () => {
  it('저장소 매핑의 폴더가 모두 있으면 연결한 순서대로 돌려주고, 하나라도 없으면 없는 폴더를, 매핑이 없으면 매핑 없음을 돌려준다', async () => {
    const api = await folder('api');
    const web = await folder('web');
    const gone = join(home, 'gone');
    const { mappings } = await setup({ repoMappings: { '101': [web, api], '102': [api, gone] } }, null);

    await expect(mappings.resolve('101')).resolves.toEqual({ kind: 'mapped', repos: [web, api] });
    await expect(mappings.resolve('102')).resolves.toEqual({ kind: 'missing-folders', paths: [gone] });
    await expect(mappings.resolve('103')).resolves.toEqual({ kind: 'unmapped' });
  });

  it('Flow 프로젝트 이름은 참여 목록에서 찾고, 목록을 아직 받지 않았으면 받아서 찾는다. 받지 못하면 모른다', async () => {
    const { mappings, flow } = await setup();

    await expect(mappings.projectTitle('102')).resolves.toBe('가짜 프로젝트 B');
    await expect(mappings.projectTitle('101')).resolves.toBe('가짜 프로젝트 A');
    expect(flow?.requests).toEqual(['GET /user/projects/participants']);
    await expect(mappings.projectTitle('999')).resolves.toBeNull();

    const { mappings: withoutKey } = await setup({}, null);
    await expect(withoutKey.projectTitle('101')).resolves.toBeNull();
  });
});

describe('저장된 매핑 읽기', () => {
  it('형식이 맞지 않는 값은 건너뛴다', async () => {
    const api = await folder('api');
    const broken = { '101': [api, 3, ''], '102': 'not-a-list', '103': [] } as unknown as Settings['repoMappings'];
    const { mappings } = await setup({ repoMappings: broken }, null);

    expect(mappings.state().mappings).toEqual([
      { projectId: '101', title: null, repos: [{ path: api, status: 'checking' }], missing: false },
    ]);
  });
});
