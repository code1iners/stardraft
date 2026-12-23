import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA_VERSION } from '../ports/settings-store';
import { FileSettingsStore } from './file-settings-store';

/** 테스트마다 만드는 임시 데이터 폴더. */
let dataDir: string;
/** 임시 데이터 폴더의 `settings.json`. */
let settingsPath: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'stardraft-settings-'));
  settingsPath = join(dataDir, 'settings.json');
});

afterEach(() => {
  allowWrites(dataDir);
  rmSync(dataDir, { recursive: true, force: true });
});

/** Windows의 "모든 사용자" 그룹(SID). 이름은 OS 언어마다 달라 SID로 적는다. */
const EVERYONE = '*S-1-1-0';

/** 폴더에 새 파일을 만들지 못하게 한다. Windows는 폴더의 권한 비트를 무시하므로 접근 제어 목록으로 막는다. */
function denyWrites(dir: string): void {
  if (process.platform === 'win32') execFileSync('icacls', [dir, '/deny', `${EVERYONE}:(WD)`], { stdio: 'ignore' });
  else chmodSync(dir, 0o555);
}

/** `denyWrites`로 막은 것을 푼다. 막지 않았으면 그대로다. */
function allowWrites(dir: string): void {
  if (process.platform === 'win32') execFileSync('icacls', [dir, '/remove:d', EVERYONE], { stdio: 'ignore' });
  else chmodSync(dir, 0o755);
}

/** 테스트 대상 설정 저장소. */
function createStore(appVersion = '0.1.0'): FileSettingsStore {
  return new FileSettingsStore(settingsPath, appVersion);
}

describe('설정 파일 저장소', () => {
  it('설정 파일이 없으면 기본 설정을 돌려준다', async () => {
    await expect(createStore().load()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it('저장한 설정을 다시 켠 앱이 그대로 읽는다', async () => {
    const settings = { ...DEFAULT_SETTINGS, workFolders: ['/fake/workspace'], launchAtLogin: true };

    await createStore().save(settings);

    await expect(createStore().load()).resolves.toEqual(settings);
  });

  it('파일에는 형식 버전과 저장한 앱 버전이 남고, 임시 파일은 남지 않는다', async () => {
    await createStore('0.3.1').save(DEFAULT_SETTINGS);

    /** 저장된 파일 내용. */
    const saved = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    expect(saved).toMatchObject({ schemaVersion: SETTINGS_SCHEMA_VERSION, appVersion: '0.3.1' });
    expect(readdirSync(dataDir)).toEqual(['settings.json']);
  });

  it('임시 파일을 쓰지 못하면 저장이 실패하고 원래 파일은 그대로다', async () => {
    await createStore().save({ ...DEFAULT_SETTINGS, extraInstructions: '원래 지침' });
    /** 실패 전 파일 내용. */
    const before = readFileSync(settingsPath, 'utf8');
    denyWrites(dataDir);

    await expect(createStore().save({ ...DEFAULT_SETTINGS, extraInstructions: '새 지침' })).rejects.toThrow();

    expect(readFileSync(settingsPath, 'utf8')).toBe(before);
    expect(readdirSync(dataDir)).toEqual(['settings.json']);
  });

  it('잇달아 바꾼 설정은 마지막 것이 남는다', async () => {
    const store = createStore();

    await Promise.all(
      Array.from({ length: 20 }, (_, index) => store.save({ ...DEFAULT_SETTINGS, extraInstructions: `지침 ${index}` })),
    );

    await expect(createStore().load()).resolves.toMatchObject({ extraInstructions: '지침 19' });
    expect(readdirSync(dataDir)).toEqual(['settings.json']);
  });

  it('같은 형식 버전에서 빠진 필드는 기본값으로 채운다', async () => {
    writeFileSync(settingsPath, JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, extraInstructions: '가짜 지침' }));

    await expect(createStore().load()).resolves.toEqual({ ...DEFAULT_SETTINGS, extraInstructions: '가짜 지침' });
  });

  it('재현 키가 없던 옛 파일은 재현 도구 권한 자동으로 읽는다', async () => {
    writeFileSync(settingsPath, JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, extraInstructions: '가짜 지침' }));

    const settings = await createStore().load();

    expect(DEFAULT_SETTINGS).not.toHaveProperty('reproductionRepos');
    expect(settings.reproductionTools).toEqual({ mode: 'auto', enabledServers: {} });
  });

  it('옛 작업 폴더 키는 설정에 없고, 파일에는 그대로 남으며 형식 버전도 그대로다', async () => {
    writeFileSync(settingsPath, JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, workFolders: ['/fake/code'], extraInstructions: '가짜 지침' }));
    const store = createStore();

    /** 읽은 설정. */
    const loaded = await store.load();
    await store.save({ ...loaded, launchAtLogin: true });

    expect(DEFAULT_SETTINGS).not.toHaveProperty('workFolders');
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toMatchObject({ schemaVersion: SETTINGS_SCHEMA_VERSION, workFolders: ['/fake/code'], launchAtLogin: true });
  });
});
