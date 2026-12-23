import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readLoginShell } from './cli-discovery';
import { cmdShimCommandLine, NodeProcessRunner } from './node-process-runner';

/** 테스트마다 만드는 임시 홈 폴더. 셸의 rc 파일을 여기에 둔다. */
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stardraft-shell-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** 실제 프로세스를 띄우는 실행기. */
const runner = new NodeProcessRunner();

/** 1분 동안 살아 있는 손자를 띄우고 그 PID를 한 줄로 알린 뒤 기다리는 node 스크립트. */
const SPAWN_GRANDCHILD = 'const child = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" }); console.log(child.pid); setTimeout(() => {}, 60000);';

/** 셸 테스트는 POSIX에서만 돈다. */
const isPosix = process.platform !== 'win32';

/** 홈 폴더 아래 `fakebin/claude` 실행 파일을 만들고 경로를 돌려준다. */
function installFakeCli(): string {
  /** CLI를 둘 폴더. */
  const dir = join(home, 'fakebin');
  mkdirSync(dir, { recursive: true });
  /** 만든 CLI 경로. */
  const cliPath = join(dir, 'claude');
  writeFileSync(cliPath, '#!/bin/sh\necho fake\n');
  chmodSync(cliPath, 0o755);
  return cliPath;
}

/** 앱이 받은 것처럼 최소한의 환경 변수. GUI 앱은 셸의 PATH를 물려받지 못한다. */
function guiEnv(extra: Record<string, string> = {}): Record<string, string> {
  return { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...extra };
}

describe('프로세스 실행기', () => {
  it('넘긴 환경 변수만 자식에게 주고 출력과 종료 코드를 돌려준다', async () => {
    // 부모에만 있는 변수가 자식에게 새지 않는지 함께 본다.
    vi.stubEnv('STARDRAFT_TEST_PARENT_ONLY', 'leaked');
    const result = await runner.run({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(process.env.ONLY_THIS + (process.env.STARDRAFT_TEST_PARENT_ONLY ?? "")); process.stderr.write("err"); process.exitCode = 3;'],
      env: { ONLY_THIS: 'value' },
      cwd: home,
      timeoutMs: 5_000,
    });
    vi.unstubAllEnvs();

    expect(result).toEqual({ kind: 'exited', exitCode: 3, stdout: 'value', stderr: 'err' });
  });

  it('파일이 없으면 띄우지 못했다고 돌려준다', async () => {
    const result = await runner.run({ command: join(home, 'missing'), args: [], env: {}, cwd: home, timeoutMs: 5_000 });

    expect(result.kind).toBe('spawn-failed');
  });

  it.skipIf(!isPosix)('제한 시간을 넘기면 자식 프로세스까지 끝내고 시간 초과로 돌려준다', async () => {
    // 다른 프로세스와 겹치지 않는 sleep 시간으로 남은 프로세스를 찾는다.
    const marker = '41.2345';
    const started = Date.now();
    const result = await runner.run({
      command: '/bin/sh',
      args: ['-c', `echo started; sleep ${marker}; echo never`],
      env: { PATH: '/usr/bin:/bin' },
      cwd: home,
      timeoutMs: 300,
    });

    expect(result).toEqual({ kind: 'timed-out', stdout: 'started\n', stderr: '' });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(pgrep(`sleep ${marker}`)).toBe(false);
  });

  it('표준 입력을 넘기고, 표준 출력을 줄 단위로 넘겨준다', async () => {
    /** 받은 줄. */
    const lines: string[] = [];

    const result = await runner.run({
      command: process.execPath,
      args: ['-e', 'const lines = require("fs").readFileSync(0, "utf8").trimEnd().split("\\n"); process.stdout.write(lines.map((line) => `got:${line}\\r\\n`).join("") + "tail");'],
      env: {},
      cwd: home,
      timeoutMs: 5_000,
      stdin: '첫 줄\n둘째 줄\n',
      onStdoutLine: (line) => lines.push(line),
    });

    expect(result).toMatchObject({ kind: 'exited', exitCode: 0 });
    // 줄 끝의 \r을 떼고, 줄바꿈 없이 끝난 마지막 조각도 한 줄로 넘긴다.
    expect(lines).toEqual(['got:첫 줄', 'got:둘째 줄', 'tail']);
  });

  it('표준 출력 길이 상한을 넘어도 모든 줄을 넘겨준다', async () => {
    /** 받은 줄 수. */
    let count = 0;
    /** 마지막으로 받은 줄. */
    let last = '';

    await runner.run({
      command: process.execPath,
      // 100바이트 줄 2,000개(약 200KB)는 출력 상한(64KB)을 넘는다.
      args: ['-e', 'for (let i = 0; i < 2000; i += 1) console.log(String(i).padStart(99, "0")); console.log("last-line");'],
      env: {},
      cwd: home,
      timeoutMs: 10_000,
      onStdoutLine: (line) => {
        count += 1;
        last = line;
      },
    });

    expect(count).toBe(2_001);
    expect(last).toBe('last-line');
  });

  it.skipIf(!isPosix)('중단 신호가 오면 자식 프로세스까지 끝내고 중단으로 돌려준다', async () => {
    const marker = '43.2109';
    const controller = new AbortController();
    const started = Date.now();
    const running = runner.run({
      command: '/bin/sh',
      args: ['-c', `echo started; sleep ${marker}; echo never`],
      env: { PATH: '/usr/bin:/bin' },
      cwd: home,
      timeoutMs: 10_000,
      signal: controller.signal,
      onStdoutLine: (line) => {
        if (line === 'started') controller.abort();
      },
    });

    const result = await running;

    expect(result).toEqual({ kind: 'aborted', stdout: 'started\n', stderr: '' });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(pgrep(`sleep ${marker}`)).toBe(false);
  });

  it.skipIf(!isPosix)('자손까지 끝내게 하면, 중단할 때 자식이 띄운 다른 프로세스 그룹(셸 명령, MCP 서버)까지 끝낸다', async () => {
    // 자기 프로세스 그룹을 따로 만드는 자손(재현 중 에이전트가 띄운 dev 서버 등)을 흉내 낸다. 자식의 그룹만 끝내면 남는다.
    /** 남은 자손을 찾을 표지. 다른 프로세스와 겹치지 않는 sleep 시간이다. */
    const marker = 'sleep 61.2345';
    /** 자손을 띄우는 가짜 CLI. */
    const script = join(home, 'spawns-group.sh');
    writeFileSync(script, `#!/bin/sh\n/usr/bin/perl -e 'setpgrp(0,0); exec("sleep","61.2345")' &\nsleep 0.3\necho started\nwait\n`);
    chmodSync(script, 0o755);
    const controller = new AbortController();

    try {
      const result = await runner.run({
        command: script,
        args: [],
        env: guiEnv(),
        cwd: home,
        timeoutMs: 10_000,
        signal: controller.signal,
        killDescendants: true,
        onStdoutLine: (line) => {
          if (line === 'started') controller.abort();
        },
      });

      expect(result.kind).toBe('aborted');
      expect(await stopsRunningWithin(marker, 2_000)).toBe(true);
    } finally {
      // 실패해도 다음 테스트에 남지 않게 치운다.
      spawnSync('pkill', ['-f', marker], { stdio: 'ignore' });
    }
  });

  it('이미 중단된 신호를 받으면 띄우지 않는다', async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await runner.run({
      command: join(home, 'never-spawned'),
      args: [],
      env: {},
      cwd: home,
      timeoutMs: 5_000,
      signal: controller.signal,
    });

    expect(result).toEqual({ kind: 'aborted', stdout: '', stderr: '' });
  });
});

describe('프로세스 실행기: 손자까지 끝내기', () => {
  it('중단 신호가 오면 자식이 띄운 손자까지 끝난다', async () => {
    const controller = new AbortController();
    /** 손자의 PID. */
    let grandchild = 0;

    const result = await runner.run({
      command: process.execPath,
      args: ['-e', SPAWN_GRANDCHILD],
      env: {},
      cwd: home,
      timeoutMs: 20_000,
      signal: controller.signal,
      onStdoutLine: (line) => {
        grandchild = Number(line);
        controller.abort();
      },
    });

    expect(result.kind).toBe('aborted');
    expect(grandchild).toBeGreaterThan(0);
    expect(await exitsWithin(grandchild, 5_000)).toBe(true);
  }, 30_000);

  it('제한 시간을 넘기면 자식이 띄운 손자까지 끝난다', async () => {
    /** 손자의 PID. */
    let grandchild = 0;

    const result = await runner.run({
      command: process.execPath,
      args: ['-e', SPAWN_GRANDCHILD],
      env: {},
      cwd: home,
      // 느린 기기에서도 손자가 뜰 만큼 둔다.
      timeoutMs: 3_000,
      onStdoutLine: (line) => (grandchild = Number(line)),
    });

    expect(result.kind).toBe('timed-out');
    expect(grandchild).toBeGreaterThan(0);
    expect(await exitsWithin(grandchild, 5_000)).toBe(true);
  }, 30_000);
});

describe.runIf(process.platform === 'win32')('프로세스 실행기: Windows의 npm 래퍼(.cmd)', () => {
  /** npm이 전역 설치 폴더에 만드는 것과 같은 모양의 래퍼와, 그 래퍼가 띄울 `script`를 만들고 래퍼 경로를 돌려준다. */
  function installCmdShim(script: string): string {
    /** 설치 폴더. 사용자 이름에 한글과 공백이 든 PC를 흉내 낸다. */
    const dir = join(home, '가짜 사용자', 'npm');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cli.js'), script);
    /** 래퍼 경로. */
    const shim = join(dir, 'claude.cmd');
    writeFileSync(
      shim,
      [
        '@ECHO off',
        'GOTO start',
        ':find_dp0',
        'SET dp0=%~dp0',
        'EXIT /b',
        ':start',
        'SETLOCAL',
        'CALL :find_dp0',
        '',
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ') ELSE (',
        '  SET "_prog=node"',
        '  SET PATHEXT=%PATHEXT:;.JS;=;%',
        ')',
        '',
        'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\cli.js" %*',
        '',
      ].join('\r\n'),
    );
    return shim;
  }

  /** 앱이 받은 환경. 래퍼가 PATH에서 node를 찾는다. */
  const appEnv = () => Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));

  it('JSON, 공백, 한글, cmd 특수 문자가 든 인수와 표준 입력을 CLI가 그대로 받는다', async () => {
    const shim = installCmdShim('process.stdout.write(JSON.stringify({ args: process.argv.slice(2), stdin: require("fs").readFileSync(0, "utf8") })); process.exitCode = 3;');
    /** CLI에 넘길 인수. */
    const args = [
      '-p',
      '--json-schema',
      '{"type":"object","properties":{"ok":{"type":"boolean"}}}',
      '--settings',
      '{"permissions":{"deny":["Read(//**/.env)","Read(//**/*.pem)"]}}',
      'C:\\Users\\가짜 사용자\\repo',
      'C:\\trailing slash\\',
      'a&b|c<d>e^f',
      '%PATH%',
      '!x! "따옴표" \\"',
    ];

    const result = await runner.run({ command: shim, args, env: appEnv(), cwd: home, timeoutMs: 20_000, stdin: '첫 줄\n둘째 줄\n' });

    expect(result).toMatchObject({ kind: 'exited', exitCode: 3 });
    expect(JSON.parse(result.kind === 'exited' ? result.stdout : '')).toEqual({ args, stdin: '첫 줄\n둘째 줄\n' });
  }, 30_000);

  it('중단 신호가 오면 cmd.exe가 띄운 CLI와 그 자식까지 끝난다', async () => {
    const shim = installCmdShim(`console.log(process.pid);${SPAWN_GRANDCHILD}`);
    const controller = new AbortController();
    /** CLI와 CLI가 띄운 자식의 PID. */
    const pids: number[] = [];

    const result = await runner.run({
      command: shim,
      args: ['-p'],
      env: appEnv(),
      cwd: home,
      timeoutMs: 20_000,
      signal: controller.signal,
      onStdoutLine: (line) => {
        pids.push(Number(line));
        if (pids.length === 2) controller.abort();
      },
    });

    expect(result.kind).toBe('aborted');
    expect(pids).toHaveLength(2);
    for (const pid of pids) expect(await exitsWithin(pid, 5_000)).toBe(true);
  }, 30_000);
});

describe('프로세스 실행기: 열어 둔 표준 입력', () => {
  it('`onStdin`이 있으면 처음 내용을 쓴 뒤에도 입력을 닫지 않고, 실행 중에 쓴 줄을 자식이 받는다. 입력을 닫으면 자식이 끝난다', async () => {
    /** 줄을 받을 때마다 `got:`을 붙여 되돌리는 자식. 입력이 닫히면 끝난다. */
    const echo = 'let buf="";process.stdin.setEncoding("utf8");process.stdin.on("data",c=>{buf+=c;let i;while((i=buf.indexOf("\\n"))>=0){process.stdout.write("got:"+buf.slice(0,i)+"\\n");buf=buf.slice(i+1)}});process.stdin.on("end",()=>process.exit(0));';
    /** 받은 줄. */
    const lines: string[] = [];
    const result = await runner.run({
      command: process.execPath,
      args: ['-e', echo],
      env: {},
      cwd: home,
      timeoutMs: 10_000,
      stdin: 'first\n',
      onStdin: (input) => {
        // 자식이 처음 줄에 답한 뒤에 두 번째 줄을 보내고, 두 번째 답이 오면 입력을 닫는다.
        const timer = setInterval(() => {
          if (lines.length === 1 && input.write('second\n')) lines.push('(sent)');
          if (lines.includes('got:second')) {
            clearInterval(timer);
            input.end();
          }
        }, 20);
      },
      onStdoutLine: (line) => lines.push(line),
    });

    expect(result.kind).toBe('exited');
    expect(lines).toEqual(['got:first', '(sent)', 'got:second']);
  });

  it('프로세스가 끝난 뒤에 쓰면 쓰지 않고 거짓이다', async () => {
    /** 입력. */
    let late: { write: (text: string) => boolean } | null = null;
    await runner.run({ command: process.execPath, args: ['-e', ''], env: {}, cwd: home, timeoutMs: 5_000, onStdin: (input) => (late = input) });

    expect(late).not.toBeNull();
    expect(late!.write('늦은 줄\n')).toBe(false);
  });
});

describe('Windows npm 래퍼(.cmd)의 명령줄', () => {
  it('인수마다 따옴표로 감싸고, 래퍼가 cmd로 한 번 더 해석해도 JSON과 공백·한글 경로가 그대로 가게 특수 문자를 두 번 막는다', () => {
    const line = cmdShimCommandLine('C:\\Users\\fake\\AppData\\Roaming\\npm\\claude.cmd', [
      '-p',
      '{"type":"object"}',
      'C:\\Users\\가짜 사용자\\repo',
      'C:\\trailing\\',
    ]);

    expect(line).toBe(
      [
        '"C:\\Users\\fake\\AppData\\Roaming\\npm\\claude.cmd"',
        '^^^"-p^^^"',
        '^^^"{\\^^^"type\\^^^":\\^^^"object\\^^^"}^^^"',
        '^^^"C:\\Users\\가짜^^^ 사용자\\repo^^^"',
        '^^^"C:\\trailing\\\\^^^"',
      ].join(' '),
    );
  });

  it('cmd가 변수나 명령 연결로 읽을 문자(%, &, |, <, >)를 막는다', () => {
    expect(cmdShimCommandLine('C:\\npm\\claude.cmd', ['a&b|c<d>e%PATH%'])).toBe(
      '"C:\\npm\\claude.cmd" ^^^"a^^^&b^^^|c^^^<d^^^>e^^^%PATH^^^%^^^"',
    );
  });
});

describe('로그인 셸에서 PATH 읽기', () => {
  it.skipIf(!existsSync('/bin/zsh'))('zsh: rc 파일의 출력과 섞여도 command -v와 PATH를 읽는다', async () => {
    const cliPath = installFakeCli();
    writeFileSync(join(home, '.zshrc'), 'echo "zshrc에서 찍은 인사"\nexport PATH="$HOME/fakebin:$PATH"\n');

    const read = await readLoginShell({ runner, shell: '/bin/zsh', env: guiEnv({ ZDOTDIR: home }), cwd: home, commandName: 'claude' });

    expect(read).toMatchObject({ kind: 'read', commandPath: cliPath });
    expect(read.kind === 'read' && read.path.split(':')).toContain(join(home, 'fakebin'));
  });

  it.skipIf(!existsSync('/bin/zsh'))('zsh: 별칭이면 경로를 받지 않고 PATH만 읽는다', async () => {
    installFakeCli();
    writeFileSync(join(home, '.zshrc'), 'export PATH="$HOME/fakebin:$PATH"\nalias claude="claude --verbose"\n');

    const read = await readLoginShell({ runner, shell: '/bin/zsh', env: guiEnv({ ZDOTDIR: home }), cwd: home, commandName: 'claude' });

    expect(read).toMatchObject({ kind: 'read', commandPath: null });
  });

  it.skipIf(!existsSync('/bin/bash'))('bash: 로그인 셸의 .bash_profile에서 바꾼 PATH를 읽는다', async () => {
    const cliPath = installFakeCli();
    writeFileSync(join(home, '.bash_profile'), 'echo "bash_profile 인사"\nexport PATH="$HOME/fakebin:$PATH"\n');

    const read = await readLoginShell({ runner, shell: '/bin/bash', env: guiEnv(), cwd: home, commandName: 'claude' });

    expect(read).toMatchObject({ kind: 'read', commandPath: cliPath });
  });

  it.skipIf(!existsSync('/bin/zsh'))(
    'zsh: rc 파일이 멈추면 5초 제한으로 끝낸다',
    async () => {
      writeFileSync(join(home, '.zshrc'), 'sleep 37.4321\n');
      const started = Date.now();

      const read = await readLoginShell({ runner, shell: '/bin/zsh', env: guiEnv({ ZDOTDIR: home }), cwd: home, commandName: 'claude' });

      expect(read).toEqual({ kind: 'timed-out' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(5_000);
      expect(Date.now() - started).toBeLessThan(6_500);
      expect(pgrep('sleep 37.4321')).toBe(false);
    },
    10_000,
  );
});

/** 명령줄에 `pattern`이 든 프로세스가 남아 있는지 본다. */
function pgrep(pattern: string): boolean {
  try {
    execFileSync('pgrep', ['-f', pattern], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** `timeoutMs` 안에 프로세스가 끝나는지 본다. 끝나지 않았으면 다음 테스트에 남지 않게 치운다. */
async function exitsWithin(pid: number, timeoutMs: number): Promise<boolean> {
  /** 기다림을 그만둘 시각. */
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      process.kill(pid, 'SIGKILL');
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/** 프로세스가 살아 있는지 본다. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `timeoutMs` 안에 명령줄에 `pattern`이 든 프로세스가 사라지는지 본다. */
async function stopsRunningWithin(pattern: string, timeoutMs: number): Promise<boolean> {
  /** 기다림을 그만둘 시각. */
  const deadline = Date.now() + timeoutMs;
  while (isRunning(pattern)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/** 명령줄에 `pattern`이 든 프로세스가 돌고 있는지 본다. */
function isRunning(pattern: string): boolean {
  try {
    execFileSync('pgrep', ['-f', pattern], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
