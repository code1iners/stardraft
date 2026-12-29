import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../fakes/fake-clock';
import { MemorySettingsStore } from '../fakes/memory-settings-store';
import { RecordingNotifier } from '../fakes/recording-notifier';
import { createLogger } from '../logging/logger';
import type { SentryErrorIssue } from '../ports/sentry-api';
import type { SentryProjectRegistration } from '../ports/settings-store';
import { openStateDatabase, STATE_MIGRATIONS } from '../storage/state-database';
import { SqliteSentryStore } from '../storage/sqlite-sentry-store';
import { DiagnosisAttachmentFolders } from './diagnosis-attachments';
import { DiagnosisExports, DiagnosisReportFolder } from './diagnosis-exports';
import { SentryDiagnoses } from './sentry-diagnoses';
import { hasExportedCurrentReport, type DiagnosisReport } from './sentry-diagnosis';

/** 지금. */
const NOW = Date.UTC(2026, 10, 26, 12);

/** 시험이 만든 임시 폴더. */
const tempDirs: string[] = [];
/** 시험이 연 DB. */
const openDbs: { close(): void }[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 임시 폴더를 만든다. */
function makeDir(): string {
  /** 만든 폴더. */
  const dir = mkdtempSync(join(tmpdir(), 'diagnosis-exports-'));
  tempDirs.push(dir);
  return dir;
}

/** 등록한 프로젝트. */
const REGISTRATION: SentryProjectRegistration = {
  projectId: '11',
  organizationId: '1',
  organizationSlug: 'org-a',
  organizationName: '가짜 조직',
  projectSlug: 'web',
  projectName: '가짜 프로젝트',
  environment: null,
  levels: ['error'],
  registeredAt: new Date(NOW - 3_600_000).toISOString(),
  reproductionEnabled: false,
};

/** 목록에서 읽은 오류 이슈. */
function listed(id: string): SentryErrorIssue {
  return { id, shortId: `WEB-${id}`, title: `시험 오류 ${id}`, culprit: 'src/a.ts', level: 'error', firstSeen: NOW - 60_000, lastSeen: NOW, count: 1, userCount: 1, permalink: null, platform: 'javascript' };
}

/** `createdAt`만 다른 가짜 보고서. */
function report(createdAt = NOW): DiagnosisReport {
  return {
    summary: '요약',
    reproduction: { result: 'impossible', impossibleReason: 'not-allowed', method: '', steps: [] },
    cause: { text: '원인', confidence: 'low' },
    improvements: [],
    openQuestions: [],
    evidence: [],
    event: { eventId: 'e1', release: null, firstRelease: null, lastRelease: null, sourceMaps: 'unknown', missingData: [], stackHead: [] },
    run: { repository: '/fake/web', headCommit: null, uncommittedChanges: null, reproductionAllowed: false, agent: 'claude-code', cliVersion: null, durationMs: 1000, createdAt, mcpServers: null },
    priorDiagnosis: null,
    attachments: [],
    omittedAttachments: 0,
  };
}

/** 실제 SQLite 진단 목록과 임시 폴더로 내보내기를 만든다. */
async function setup(options: { revealFails?: boolean } = {}) {
  const clock = new FakeClock(NOW);
  /** 진단 로그에 남은 줄. */
  const logLines: string[] = [];
  const logger = createLogger([{ write: (line) => logLines.push(line) }], clock);
  /** 파일 관리자에서 보여 달라고 한 파일 경로. */
  const revealed: string[] = [];
  /** 앱 데이터와 보고서 폴더. */
  const [dataDir, reportDir] = [makeDir(), join(makeDir(), 'Reports')];
  const db = openStateDatabase(join(dataDir, 'state.db'), STATE_MIGRATIONS, '0.1.0');
  openDbs.push(db);
  const attachments = new DiagnosisAttachmentFolders(dataDir);
  const diagnoses = new SentryDiagnoses({
    store: new SqliteSentryStore(db),
    notifier: new RecordingNotifier(),
    logger,
    clock,
    resolveRepo: async () => ({ kind: 'mapped', path: '/fake/web' }),
    removeAttachments: (id) => attachments.remove(id),
  });
  await diagnoses.load();
  const settingsStore = new MemorySettingsStore();
  const folder = new DiagnosisReportFolder({ settingsStore, defaultFolder: reportDir, logger });
  await folder.load();
  const exports = new DiagnosisExports({
    diagnoses,
    folder,
    attachments,
    clock,
    logger,
    reveal: async (path) => {
      revealed.push(path);
      if (options.revealFails) throw new Error(`열 수 없음 ${path}`);
    },
  });

  /** 오류 이슈 하나를 감지해 검토 대기 보고서로 만든다. */
  async function ready(issueId = '101', createdAt = NOW): Promise<number> {
    await diagnoses.record({ registration: REGISTRATION, checkpoint: NOW, detectedAt: NOW, detected: [{ origin: 'new', issue: listed(issueId), eventId: null }] });
    /** 방금 만든 진단. */
    const created = diagnoses.list().filter((item) => item.issueId === issueId).at(-1)!;
    await diagnoses.saveReport(created.id, report(createdAt), []);
    return created.id;
  }

  /** 오류 이슈 하나를 감지해 보고서 없는 진단 실패로 만든다. */
  async function failed(issueId = '101'): Promise<number> {
    await diagnoses.record({ registration: REGISTRATION, checkpoint: NOW, detectedAt: NOW, detected: [{ origin: 'new', issue: listed(issueId), eventId: null }] });
    /** 방금 만든 진단. */
    const created = diagnoses.list().filter((item) => item.issueId === issueId).at(-1)!;
    await diagnoses.markFailed(created.id, { reason: 'timed-out', detail: null, lastStep: null, runKind: 'diagnosis' }, []);
    return created.id;
  }
  return { clock, diagnoses, attachments, folder, settingsStore, exports, reportDir, ready, failed, revealed, logLines };
}

describe('보고서 내보내기 흐름', () => {
  it('내보내면 설정 폴더에 파일이 생기고 내보낸 기록이 남지만 상태는 바뀌지 않는다', async () => {
    const { exports, diagnoses, reportDir, ready } = await setup();
    const id = await ready();

    const result = await exports.export(id);

    expect(result?.path.startsWith(reportDir)).toBe(true);
    expect(readdirSync(reportDir)).toHaveLength(1);
    expect(diagnoses.get(id)).toMatchObject({ status: 'ready', lastExport: { path: result?.path, at: NOW, reportCreatedAt: NOW } });
  });

  it('같은 보고서를 다시 내보내면 새 파일을 만들지 않고 기존 파일을 돌려준다', async () => {
    const { exports, ready, reportDir } = await setup();
    const id = await ready();

    const first = await exports.export(id);
    const second = await exports.export(id);

    expect(first?.existing).toBe(false);
    expect(second).toEqual({ ...first, existing: true });
    expect(readdirSync(reportDir)).toEqual([first!.fileName]);
  });

  it('같은 진단을 겹쳐 내보내도 하나씩 해서 파일은 하나다', async () => {
    const { exports, ready, reportDir } = await setup();
    const id = await ready();

    const [first, second] = await Promise.all([exports.export(id), exports.export(id)]);

    expect(second).toEqual({ ...first, existing: true });
    expect(readdirSync(reportDir)).toEqual([first!.fileName]);
  });

  it('기존 파일을 보여 줄 때 사용자가 고친 내용과 내보낸 기록은 그대로다', async () => {
    const { exports, clock, diagnoses, ready } = await setup();
    const id = await ready();
    const first = await exports.export(id);
    writeFileSync(first!.path, '사용자가 고친 내용');
    clock.advance(60_000);

    const second = await exports.export(id);

    expect(second?.existing).toBe(true);
    expect(readFileSync(first!.path, 'utf8')).toBe('사용자가 고친 내용');
    expect(diagnoses.get(id)?.lastExport).toEqual({ path: first!.path, at: NOW, reportCreatedAt: NOW });
  });

  it('마지막으로 내보낸 파일이 없으면 새로 만들고 내보낸 기록을 새로 남긴다', async () => {
    const { exports, clock, diagnoses, ready, reportDir } = await setup();
    const id = await ready();
    const first = await exports.export(id);
    rmSync(first!.path);
    clock.advance(60_000);

    const second = await exports.export(id);

    // 번호 없는 이름이 비었으므로 그 이름을 다시 쓴다.
    expect(second).toEqual({ ...first, existing: false });
    expect(readdirSync(reportDir)).toEqual([first!.fileName]);
    expect(diagnoses.get(id)?.lastExport?.at).toBe(NOW + 60_000);
  });

  it('다시 진단으로 보고서가 바뀌면 -2로 새 파일을 만들고 앞선 파일은 그대로 둔다', async () => {
    const { exports, diagnoses, ready, reportDir } = await setup();
    const id = await ready();
    const first = await exports.export(id);
    writeFileSync(first!.path, '앞선 보고서');
    await diagnoses.rediagnose(id, null);
    await diagnoses.saveReport(id, report(NOW + 1), []);

    const second = await exports.export(id);

    expect(second).toMatchObject({ fileName: first!.fileName.replace(/\.md$/, '-2.md'), existing: false });
    expect(readFileSync(first!.path, 'utf8')).toBe('앞선 보고서');
    expect(readdirSync(reportDir)).toHaveLength(2);
    // 그 뒤로는 새 보고서의 파일을 보여 준다.
    expect(await exports.export(id)).toEqual({ ...second, existing: true });
  });

  it('내보낼 폴더를 바꿔도 기존 파일이 있으면 예전 폴더의 파일을 돌려주고 새 폴더에는 만들지 않는다', async () => {
    const { exports, folder, ready } = await setup();
    const id = await ready();
    const first = await exports.export(id);
    /** 새로 고른 폴더. */
    const picked = makeDir();
    await folder.set(picked);

    const second = await exports.export(id);

    expect(second).toEqual({ ...first, existing: true });
    expect(readdirSync(picked)).toEqual([]);
  });

  it('첨부가 있는 보고서를 다시 내보내도 첨부 폴더가 늘거나 바뀌지 않는다', async () => {
    const { exports, attachments, ready, reportDir } = await setup();
    const id = await ready();
    mkdirSync(attachments.dirOf(id), { recursive: true });
    writeFileSync(join(attachments.dirOf(id), 'run.log'), '로그');
    const first = await exports.export(id);
    /** 내보낸 첨부 폴더의 이름. */
    const attachmentFolder = first!.fileName.replace(/\.md$/, '');
    writeFileSync(join(reportDir, attachmentFolder, 'run.log'), '사용자가 고친 로그');

    await exports.export(id);

    expect(readdirSync(reportDir).sort()).toEqual([attachmentFolder, first!.fileName].sort());
    expect(readFileSync(join(reportDir, attachmentFolder, 'run.log'), 'utf8')).toBe('사용자가 고친 로그');
  });

  it('첨부가 있으면 앱 데이터의 첨부 폴더에서 보고서 옆으로 복사한다', async () => {
    const { exports, attachments, ready, reportDir } = await setup();
    const id = await ready();
    // 첨부 폴더에 파일을 만든다.
    mkdirSync(attachments.dirOf(id), { recursive: true });
    writeFileSync(join(attachments.dirOf(id), 'run.log'), '로그');

    const result = await exports.export(id);

    expect(readdirSync(join(reportDir, result!.fileName.replace(/\.md$/, '')))).toEqual(['run.log']);
    // 앱 쪽 첨부는 완료 때까지 그대로 있다.
    expect(existsSync(join(attachments.dirOf(id), 'run.log'))).toBe(true);
  });

  it('보고서가 없는 진단(진단 실패, 실패를 완료한 진단)과 없는 진단은 내보내지 않는다', async () => {
    const { exports, diagnoses, failed, reportDir } = await setup();
    const id = await failed();
    expect(await exports.export(id)).toBeNull();
    await diagnoses.complete(id);

    expect(await exports.export(id)).toBeNull();
    expect(await exports.export(999)).toBeNull();
    expect(existsSync(reportDir)).toBe(false);
  });

  it('완료한 진단도 보고서가 있으면 첨부와 함께 내보내고 기록이 남지만, 완료 상태와 완료 시각은 그대로다', async () => {
    const { exports, diagnoses, attachments, ready, clock } = await setup();
    const id = await ready();
    mkdirSync(attachments.dirOf(id), { recursive: true });
    writeFileSync(join(attachments.dirOf(id), 'screen.png'), '가짜 화면');
    await diagnoses.complete(id);
    clock.advance(60_000);

    const result = await exports.export(id);

    expect(result?.existing).toBe(false);
    expect(readFileSync(result!.path, 'utf8')).toContain('시험 오류 101');
    expect(readdirSync(result!.path.replace(/\.md$/, ''))).toEqual(['screen.png']);
    expect(diagnoses.get(id)).toMatchObject({ status: 'completed', completedAt: NOW, lastExport: { path: result!.path, at: NOW + 60_000 } });
  });

  it('내보낸 뒤 완료하거나 되돌려도 같은 보고서면 기존 파일을 보인다', async () => {
    const { exports, diagnoses, ready, reportDir } = await setup();
    const id = await ready();
    const first = await exports.export(id);

    await diagnoses.complete(id);
    expect(await exports.export(id)).toEqual({ ...first, existing: true });
    await diagnoses.restore(id);
    expect(await exports.export(id)).toEqual({ ...first, existing: true });

    expect(readdirSync(reportDir)).toHaveLength(1);
  });

  it('폴더를 만들 수 없으면 실패하고 내보낸 기록을 남기지 않는다', async () => {
    const { exports, diagnoses, folder, ready, reportDir } = await setup();
    const id = await ready();
    // 보고서 폴더가 있어야 할 자리에 파일을 둔다.
    mkdirSync(join(reportDir, '..'), { recursive: true });
    writeFileSync(reportDir, '폴더가 아닙니다');

    await expect(exports.export(id)).rejects.toThrow();

    expect(folder.path()).toBe(reportDir);
    expect(diagnoses.get(id)?.lastExport).toBeNull();
  });
});

describe('내보낸 파일 보여 주기', () => {
  it('내보내면 방금 만든 파일을 파일 관리자에서 보여 달라고 한다', async () => {
    const { exports, ready, revealed } = await setup();
    const id = await ready();

    const result = await exports.export(id);

    expect(revealed).toEqual([result!.path]);
  });

  it('다시 내보내면 기존 파일을 같은 방식으로 보여 달라고 한다', async () => {
    const { exports, ready, revealed } = await setup();
    const id = await ready();
    const result = await exports.export(id);
    revealed.length = 0;

    await exports.export(id);

    expect(revealed).toEqual([result!.path]);
  });

  it('내보내지 못하면 파일 관리자를 열지 않는다', async () => {
    const { exports, ready, reportDir, revealed } = await setup();
    const id = await ready();
    // 보고서 폴더가 있어야 할 자리에 파일을 둔다.
    writeFileSync(reportDir, '폴더가 아닙니다');

    await expect(exports.export(id)).rejects.toThrow();

    expect(revealed).toEqual([]);
  });

  it('보고서가 없는 진단은 파일 관리자를 열지 않는다', async () => {
    const { exports, failed, revealed } = await setup();
    const id = await failed();

    await exports.export(id);

    expect(revealed).toEqual([]);
  });

  it('파일 관리자를 열지 못해도 내보내기는 성공으로 남고 로그에 경로와 파일 이름이 없다', async () => {
    const { exports, diagnoses, ready, logLines } = await setup({ revealFails: true });
    const id = await ready();

    const result = await exports.export(id);

    expect(result?.fileName).toMatch(/\.md$/);
    expect(diagnoses.get(id)?.lastExport?.path).toBe(result?.path);
    expect(logLines.join('\n')).toContain('diagnosis-exports.reveal-failed');
    expect(logLines.join('\n')).not.toContain(result!.fileName);
    expect(logLines.join('\n')).not.toContain(result!.path);
  });

  it('기존 파일을 보여 줄 때 파일 관리자를 열지 못해도 결과는 "기존 파일"이고 로그에 경로와 파일 이름이 없다', async () => {
    const { exports, ready, logLines } = await setup({ revealFails: true });
    const id = await ready();
    const first = await exports.export(id);

    const second = await exports.export(id);

    expect(second).toEqual({ ...first, existing: true });
    expect(logLines.filter((line) => line.includes('diagnosis-exports.reveal-failed'))).toHaveLength(2);
    expect(logLines.join('\n')).not.toContain(first!.fileName);
  });

  it('파일 열기는 마지막으로 내보낸 파일을 다시 보여 달라고 한다', async () => {
    const { exports, ready, revealed } = await setup();
    const id = await ready();
    const result = await exports.export(id);
    revealed.length = 0;

    await exports.openLastExport(id);

    expect(revealed).toEqual([result!.path]);
  });

  it('파일 열기는 내보낸 기록이 없으면 아무것도 하지 않는다', async () => {
    const { exports, ready, revealed, logLines } = await setup();
    const id = await ready();

    await exports.openLastExport(id);
    await exports.openLastExport(999);

    expect(revealed).toEqual([]);
    expect(logLines.join('\n')).toContain('diagnosis-exports.open-skipped');
  });

  it('파일 열기는 파일이 그 경로에 없으면 아무것도 하지 않고 경로를 로그에 남기지 않는다', async () => {
    const { exports, ready, revealed, logLines } = await setup();
    const id = await ready();
    const result = await exports.export(id);
    rmSync(result!.path);
    revealed.length = 0;

    await exports.openLastExport(id);

    expect(revealed).toEqual([]);
    expect(logLines.join('\n')).toContain('diagnosis-exports.open-skipped');
    expect(logLines.join('\n')).not.toContain(result!.fileName);
  });

  it('완료한 진단에서도 파일 열기는 마지막으로 내보낸 파일을 보여 달라고 한다', async () => {
    const { exports, diagnoses, ready, revealed } = await setup();
    const id = await ready();
    const result = await exports.export(id);
    await diagnoses.complete(id);
    revealed.length = 0;

    await exports.openLastExport(id);

    expect(revealed).toEqual([result!.path]);
  });

  it('완료한 진단의 파일이 이미 없으면 파일 열기는 아무것도 하지 않는다', async () => {
    const { exports, diagnoses, ready, revealed, logLines } = await setup();
    const id = await ready();
    const result = await exports.export(id);
    await diagnoses.complete(id);
    rmSync(result!.path);
    revealed.length = 0;

    await exports.openLastExport(id);

    expect(revealed).toEqual([]);
    expect(logLines.join('\n')).toContain('diagnosis-exports.open-skipped');
  });

  it('파일 열기에서 파일 관리자를 열지 못해도 오류를 던지지 않는다', async () => {
    const { exports, ready, logLines } = await setup({ revealFails: true });
    const id = await ready();
    await exports.export(id);

    await expect(exports.openLastExport(id)).resolves.toBeUndefined();

    expect(logLines.filter((line) => line.includes('diagnosis-exports.reveal-failed'))).toHaveLength(2);
  });
});

describe('같은 보고서를 내보냈는지의 기준', () => {
  it('내보내기 전에는 내보내지 않은 것이고 내보내면 내보낸 것이다', async () => {
    const { exports, diagnoses, ready } = await setup();
    const id = await ready();
    expect(hasExportedCurrentReport(diagnoses.get(id)!)).toBe(false);

    await exports.export(id);

    expect(hasExportedCurrentReport(diagnoses.get(id)!)).toBe(true);
  });

  it('보고서가 새로 생기면(다시 진단) 다시 내보내지 않은 것으로 본다', async () => {
    const { exports, diagnoses, ready } = await setup();
    const id = await ready();
    await exports.export(id);
    /** 내보낸 기록과 보고서. */
    const exported = diagnoses.get(id)!;

    // 다시 진단이 만든 새 보고서를 흉내 낸다: 보고서만 생성 시각이 달라진다.
    expect(hasExportedCurrentReport({ ...exported, report: report(NOW + 1) })).toBe(false);
    expect(hasExportedCurrentReport({ ...exported, report: null })).toBe(false);
  });

  it('완료한 뒤에도 마지막으로 내보낸 파일 경로가 남고, 되돌려도 그대로다', async () => {
    const { exports, diagnoses, ready } = await setup();
    const id = await ready();
    const exported = await exports.export(id);

    await diagnoses.complete(id);
    expect(diagnoses.get(id)).toMatchObject({ status: 'completed', lastExport: { path: exported?.path } });

    await diagnoses.restore(id);
    expect(diagnoses.get(id)).toMatchObject({ status: 'ready', lastExport: { path: exported?.path } });
  });

  it('앱을 다시 켜도 내보낸 기록이 남는다', async () => {
    const { exports, diagnoses, ready } = await setup();
    const id = await ready();
    const exported = await exports.export(id);

    // 표에서 다시 읽는다(저장소는 실제 SQLite).
    await diagnoses.load();

    expect(diagnoses.get(id)?.lastExport?.path).toBe(exported?.path);
  });
});

describe('보고서를 내보낼 폴더 설정', () => {
  it('고르지 않았으면 기본 폴더이고 토큰과 무관하게 읽힌다', async () => {
    const { folder, reportDir } = await setup();

    expect(folder.path()).toBe(reportDir);
    expect(folder.isDefault()).toBe(true);
  });

  it('바꾸면 settings.json에 저장하고 알리며, 다른 설정은 건드리지 않는다', async () => {
    const { folder, settingsStore } = await setup();
    await settingsStore.save({ ...(await settingsStore.load()), parallelWorkCount: 4 });
    /** 알림 횟수. */
    let notified = 0;
    folder.onChange(() => (notified += 1));
    /** 새 폴더. */
    const picked = makeDir();

    await folder.set(picked);

    expect(folder.path()).toBe(picked);
    expect(folder.isDefault()).toBe(false);
    expect(notified).toBe(1);
    expect(await settingsStore.load()).toMatchObject({ diagnosisReportFolder: picked, parallelWorkCount: 4 });
  });

  it('같은 폴더를 다시 고르면 알리지 않고, 기본 폴더를 고르면 고르지 않은 것으로 돌아간다', async () => {
    const { folder, settingsStore, reportDir } = await setup();
    const picked = makeDir();
    await folder.set(picked);
    /** 알림 횟수. */
    let notified = 0;
    folder.onChange(() => (notified += 1));

    await folder.set(picked);
    expect(notified).toBe(0);

    await folder.set(reportDir);
    expect(folder.isDefault()).toBe(true);
    expect((await settingsStore.load()).diagnosisReportFolder).toBeNull();
  });

  it('절대 경로가 아니면 받지 않는다', async () => {
    const { folder, reportDir } = await setup();

    await folder.set('상대/경로');
    await folder.set('');

    expect(folder.path()).toBe(reportDir);
  });

  it('손으로 고친 설정 파일의 상대 경로는 고르지 않은 것으로 읽는다', async () => {
    const { settingsStore, reportDir } = await setup();
    await settingsStore.save({ ...(await settingsStore.load()), diagnosisReportFolder: 'relative' });
    const folder = new DiagnosisReportFolder({ settingsStore, defaultFolder: reportDir, logger: createLogger([{ write: () => {} }], new FakeClock(NOW)) });

    await folder.load();

    expect(folder.path()).toBe(reportDir);
  });
});
