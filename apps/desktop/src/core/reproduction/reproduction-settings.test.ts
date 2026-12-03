import { describe, expect, it } from 'vitest';
import { exited, FakeProcessRunner } from '../fakes/fake-process-runner';
import { FakeClock } from '../fakes/fake-clock';
import { MemorySettingsStore } from '../fakes/memory-settings-store';
import { createLogger, type LogSink } from '../logging/logger';
import type { Settings } from '../ports/settings-store';
import { ReproductionSettings } from './reproduction-settings';

/** 테스트용 가짜 비밀 값. 설정 파일과 로그에 나오면 안 된다. */
const SECRET = 'FAKE-SECRET-VALUE-9f3a';

/** 가짜 Claude Code 설정 파일. */
const CLAUDE_CONFIG = {
  mcpServers: {
    playwright: { command: 'npx', args: ['@playwright/mcp'], env: { TOKEN: SECRET } },
    'my-sim': { command: 'sim-mcp' },
  },
};

/** 가짜 `codex mcp list --json` 출력. */
const CODEX_LIST = JSON.stringify([
  { name: 'codex-web', enabled: true, transport: { type: 'stdio', command: 'web-mcp', env: { KEY: SECRET } } },
]);

/** 재현 설정을 만들고 저장된 설정을 읽어 둔다. */
async function setup(options: { settings?: Partial<Settings>; platform?: NodeJS.Platform; codex?: boolean; mapped?: string[]; claudeError?: boolean } = {}) {
  const settingsStore = new MemorySettingsStore(options.settings);
  const runner = new FakeProcessRunner();
  runner.respond('/fake/bin/codex', ['mcp', 'list', '--json', '-c', 'features.plugins=false'], exited(0, CODEX_LIST));
  /** 로그에 쓰인 줄. */
  const logLines: string[] = [];
  const sink: LogSink = { write: (line) => logLines.push(line) };
  const settings = new ReproductionSettings({
    settingsStore,
    logger: createLogger([sink], new FakeClock()),
    platform: options.platform ?? 'darwin',
    mappedRepoPaths: () => options.mapped ?? ['/fake/work/web-app', '/fake/work/api', '/fake/work/web-app'],
    readClaudeConfig: async () => {
      if (options.claudeError) throw new SyntaxError(`Unexpected token in JSON: "${SECRET}" is not valid JSON`);
      return CLAUDE_CONFIG;
    },
    runner,
    codexLaunch: () => (options.codex === false ? null : { cliPath: '/fake/bin/codex', env: { PATH: '/fake/bin' } }),
    cwd: '/fake/app-data',
  });
  await settings.load();
  /** 상태가 바뀐 횟수. */
  const changes = { count: 0 };
  settings.onChange(() => (changes.count += 1));
  return { settings, settingsStore, runner, logLines, changes };
}

describe('Windows', () => {
  it('재현을 지원하지 않아 서버 목록이 없고 어떤 설정도 저장되지 않는다', async () => {
    const { settings, settingsStore, runner } = await setup({ platform: 'win32' });

    await settings.refreshServers();
    await settings.setToolMode('manual');

    expect(settings.state()).toMatchObject({ supported: false, tools: { servers: [], status: 'idle' } });
    expect(settingsStore.settings.reproductionTools.mode).toBe('auto');
    expect(runner.requests).toEqual([]);
  });
});

describe('재현 도구 권한', () => {
  it('기본은 자동이고 서버 목록은 아직 읽지 않았다', async () => {
    const { settings } = await setup();

    expect(settings.state().tools).toEqual({ mode: 'auto', status: 'idle', servers: [], codexListFailed: false });
  });

  it('탭을 열면 Claude Code는 설정 파일에서, Codex는 목록 명령에서 읽어 Claude Code 줄이 먼저 나온다', async () => {
    const { settings, runner } = await setup();

    await settings.refreshServers();

    const { tools } = settings.state();
    expect(tools.status).toBe('loaded');
    expect(tools.servers.map((server) => [server.agent, server.name, server.enabled])).toEqual([
      ['claude-code', 'playwright', false],
      ['claude-code', 'my-sim', false],
      ['codex', 'codex-web', false],
    ]);
    expect(runner.requests.map((request) => [request.command, request.args, request.cwd])).toEqual([
      ['/fake/bin/codex', ['mcp', 'list', '--json', '-c', 'features.plugins=false'], '/fake/app-data'],
    ]);
  });

  it('Codex를 찾지 못했으면 목록 명령을 돌리지 않고 Claude Code 서버만 보인다', async () => {
    const { settings, runner } = await setup({ codex: false });

    await settings.refreshServers();

    expect(settings.state().tools.servers.map((server) => server.agent)).toEqual(['claude-code', 'claude-code']);
    expect(settings.state().tools.codexListFailed).toBe(false);
    expect(runner.requests).toEqual([]);
  });

  it('Codex 목록 명령이 실패해도 Claude Code 목록은 보이고 실패를 알린다. 로그에는 출력 내용이 없다', async () => {
    const { settings, runner, logLines } = await setup();
    runner.respond('/fake/bin/codex', ['mcp', 'list', '--json', '-c', 'features.plugins=false'], exited(1, `{"env":"${SECRET}"}`, SECRET));

    await settings.refreshServers();

    expect(settings.state().tools.codexListFailed).toBe(true);
    expect(settings.state().tools.servers).toHaveLength(2);
    expect(logLines.join('')).not.toContain(SECRET);
  });

  it('Claude Code 설정 파일이 깨져 읽지 못해도 오류 원문(파일 내용 조각)은 로그에 남지 않는다', async () => {
    const { settings, logLines } = await setup({ claudeError: true });

    await settings.refreshServers();

    expect(settings.state().tools.servers.map((server) => server.agent)).toEqual(['codex']);
    expect(logLines.join('')).toContain('reproduction.claude-config-unreadable');
    expect(logLines.join('')).not.toContain(SECRET);
  });

  it('직접 선택에서 켠 서버는 에이전트별 이름만 설정에 저장된다. 서버 정의의 값은 설정 파일과 로그에 없다', async () => {
    const { settings, settingsStore, logLines } = await setup();
    await settings.refreshServers();

    await settings.setToolMode('manual');
    await settings.setServerEnabled('claude-code', 'playwright', true);
    await settings.setServerEnabled('codex', 'codex-web', true);

    expect(settingsStore.settings.reproductionTools).toEqual({
      mode: 'manual',
      enabledServers: { 'claude-code': ['playwright'], codex: ['codex-web'] },
    });
    expect(JSON.stringify(settingsStore.settings)).not.toContain(SECRET);
    expect(logLines.join('')).not.toContain(SECRET);
    expect(JSON.stringify(settings.state())).not.toContain(SECRET);
  });

  it('같은 이름이어도 에이전트마다 따로 켠다', async () => {
    const { settings, runner } = await setup();
    runner.respond(
      '/fake/bin/codex',
      ['mcp', 'list', '--json', '-c', 'features.plugins=false'],
      exited(0, JSON.stringify([{ name: 'playwright', enabled: true, transport: { type: 'stdio', command: 'x' } }])),
    );
    await settings.refreshServers();

    await settings.setServerEnabled('claude-code', 'playwright', true);

    expect(settings.state().tools.servers.filter((server) => server.name === 'playwright').map((server) => server.enabled)).toEqual([true, false]);
  });

  it('새로 등록된 서버는 꺼진 채로 나타난다', async () => {
    const { settings } = await setup({
      settings: { reproductionTools: { mode: 'manual', enabledServers: { 'claude-code': ['playwright'] } } },
    });

    await settings.refreshServers();

    expect(settings.state().tools.servers.map((server) => [server.name, server.enabled])).toEqual([
      ['playwright', true],
      ['my-sim', false],
      ['codex-web', false],
    ]);
  });

  it('목록에 없는 서버는 켜지 못하지만, 목록에서 사라진 저장된 이름은 끌 수 있다', async () => {
    const { settings, settingsStore } = await setup({
      settings: { reproductionTools: { mode: 'manual', enabledServers: { 'claude-code': ['gone'] } } },
    });
    await settings.refreshServers();

    await settings.setServerEnabled('claude-code', 'never-registered', true);
    expect(settingsStore.settings.reproductionTools.enabledServers).toEqual({ 'claude-code': ['gone'] });

    await settings.setServerEnabled('claude-code', 'gone', false);
    expect(settingsStore.settings.reproductionTools.enabledServers).toEqual({});
  });

  it('자동으로 되돌려도 켜 둔 서버 이름은 남는다', async () => {
    const { settings, settingsStore } = await setup();
    await settings.refreshServers();
    await settings.setToolMode('manual');
    await settings.setServerEnabled('claude-code', 'my-sim', true);

    await settings.setToolMode('auto');

    expect(settingsStore.settings.reproductionTools).toEqual({ mode: 'auto', enabledServers: { 'claude-code': ['my-sim'] } });
  });

  it('조회가 겹치면 늦게 시작한 조회의 결과만 쓴다', async () => {
    const { settings, runner } = await setup();
    /** 첫 조회의 Codex 명령을 붙잡아 둘 해제 함수. */
    let release: (() => void) | undefined;
    runner.respond(
      '/fake/bin/codex',
      ['mcp', 'list', '--json', '-c', 'features.plugins=false'],
      () =>
        new Promise((resolve) => {
          release = () => resolve(exited(0, JSON.stringify([{ name: 'stale', enabled: true, transport: { type: 'stdio', command: 'x' } }])));
        }),
    );
    const first = settings.refreshServers();
    runner.respond('/fake/bin/codex', ['mcp', 'list', '--json', '-c', 'features.plugins=false'], exited(0, CODEX_LIST));
    await settings.refreshServers();

    release?.();
    await first;

    expect(settings.state().tools.servers.map((server) => server.name)).not.toContain('stale');
  });
});
