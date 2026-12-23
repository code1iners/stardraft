import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { baseName, exportDiagnosisReport, reportMarkdown } from './diagnosis-export';
import type { DiagnosisReport, SentryDiagnosis } from './sentry-diagnosis';

/** 시험이 만든 임시 폴더. */
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 임시 폴더를 만든다. */
function makeDir(): string {
  /** 만든 폴더. */
  const dir = mkdtempSync(join(tmpdir(), 'diagnosis-export-'));
  tempDirs.push(dir);
  return dir;
}

/** 감지 시각. 2026-11-26 09:50(PC 시간대). 이 시각의 날짜가 파일 이름에 들어간다. */
const DETECTED_AT = new Date(2026, 10, 26, 9, 50).getTime();

/** 재현 칸만 고를 수 있는 가짜 보고서. 실제 오류가 아니다. */
function report(reproduction: Partial<DiagnosisReport['reproduction']> = {}): DiagnosisReport {
  return {
    summary: '결제 화면에서 금액이 비면 예외가 납니다.',
    reproduction: { result: 'failure', impossibleReason: null, method: '개발 서버에서 세 번 시도', steps: ['결제 화면을 연다', '금액을 비운다'], ...reproduction },
    cause: { text: '금액 검사가 없습니다. [근거 1]', confidence: 'medium' },
    improvements: ['금액 검사를 넣는다'],
    openQuestions: ['다른 화면도 같은가'],
    evidence: [{ id: 1, explanation: '금액을 그대로 쓴다', repository: '/fake/web', path: 'src/pay.ts', startLine: 10, endLine: 12, located: true }],
    event: { eventId: 'e1', release: 'web@1.2.0', firstRelease: 'web@1.0.0', lastRelease: null, sourceMaps: 'applied', missingData: [], stackHead: [] },
    run: {
      repository: '/fake/web',
      headCommit: 'a'.repeat(40),
      uncommittedChanges: false,
      agent: 'claude-code',
      cliVersion: '2.1.300',
      reproductionAllowed: true,
      durationMs: 134_000,
      createdAt: DETECTED_AT + 60_000,
      mcpServers: null,
    },
    priorDiagnosis: null,
    attachments: [],
    omittedAttachments: 0,
  };
}

/** 가짜 진단. 프로젝트 이름과 짧은 ID로 파일 이름이 정해진다. */
function diagnosis(overrides: Partial<SentryDiagnosis> = {}, projectName = '가짜 프로젝트', shortId = 'WEB-1A'): SentryDiagnosis {
  return {
    id: 5,
    projectId: '11',
    issueId: '9001',
    origin: 'new',
    regressionEventId: null,
    detectedAt: DETECTED_AT,
    status: 'ready',
    repoCheck: null,
    issue: {
      shortId,
      title: '가짜 오류: 금액이 비었습니다',
      culprit: 'src/pay.ts',
      level: 'error',
      environment: 'production',
      firstSeen: DETECTED_AT - 3_600_000,
      lastSeen: DETECTED_AT,
      count: 3,
      userCount: 1,
      permalink: 'https://org-a.sentry.io/issues/9001/',
      platform: 'javascript',
      organizationName: '가짜 조직',
      projectName,
    },
    report: report(),
    failure: null,
    runs: [],
    completedAt: null,
    lastExport: null,
    directives: [],
    rediagnosisFailure: null,
    keepReproduction: false,
    withoutReproduction: false,
    ...overrides,
  };
}

/** 첨부 파일을 만든 폴더와 그 파일 이름. */
function makeAttachments(...names: string[]): { dir: string; names: string[] } {
  /** 첨부가 놓인 폴더. */
  const dir = makeDir();
  for (const name of names) writeFileSync(join(dir, name), `내용 ${name}`);
  return { dir, names };
}

describe('보고서 파일 이름', () => {
  it('날짜(감지한 날) - 프로젝트 이름 - 짧은 ID 순서다', () => {
    expect(baseName(diagnosis())).toBe('2026-11-26-가짜-프로젝트-WEB-1A');
  });

  it('파일 이름에 못 쓰는 글자는 바꾸고, 짧은 ID가 없으면 오류 이슈 ID를 쓴다', () => {
    expect(baseName(diagnosis({}, 'a/b:c*d?', ''))).toBe('2026-11-26-a-b-c-d-issue-9001');
    expect(baseName(diagnosis({}, '..', 'X'))).toBe('2026-11-26-sentry-X');
  });
});

describe('보고서 내보내기', () => {
  it('설정 폴더가 없으면 만들고 `날짜-프로젝트-짧은 ID.md`로 쓴다', async () => {
    const folder = join(makeDir(), '없던', '폴더');

    const result = await exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: [], attachmentsDir: makeDir() });

    expect(result.fileName).toBe('2026-11-26-가짜-프로젝트-WEB-1A.md');
    expect(result.path).toBe(join(folder, result.fileName));
    expect(readFileSync(result.path, 'utf8')).toContain('# 가짜 오류: 금액이 비었습니다');
  });

  it('같은 이름이 있으면 덮어쓰지 않고 -2, -3을 붙인다', async () => {
    const folder = makeDir();
    /** 한 번 내보낸다. */
    const exportOnce = () => exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: [], attachmentsDir: folder });

    const first = await exportOnce();
    const second = await exportOnce();
    const third = await exportOnce();

    expect([first.fileName, second.fileName, third.fileName]).toEqual([
      '2026-11-26-가짜-프로젝트-WEB-1A.md',
      '2026-11-26-가짜-프로젝트-WEB-1A-2.md',
      '2026-11-26-가짜-프로젝트-WEB-1A-3.md',
    ]);
    expect(readdirSync(folder)).toHaveLength(3);
  });

  it('같은 이름의 파일이 이미 있으면 그 내용은 그대로 둔다', async () => {
    const folder = makeDir();
    writeFileSync(join(folder, '2026-11-26-가짜-프로젝트-WEB-1A.md'), '내가 쓴 글');

    const result = await exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: [], attachmentsDir: folder });

    expect(readFileSync(join(folder, '2026-11-26-가짜-프로젝트-WEB-1A.md'), 'utf8')).toBe('내가 쓴 글');
    expect(result.fileName).toBe('2026-11-26-가짜-프로젝트-WEB-1A-2.md');
  });

  it('같은 이름의 폴더가 이미 있으면 그 이름을 건너뛰어 첨부가 섞이지 않는다', async () => {
    const folder = makeDir();
    mkdirSync(join(folder, '2026-11-26-가짜-프로젝트-WEB-1A'));
    const { dir, names } = makeAttachments('화면.png');

    const result = await exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: names, attachmentsDir: dir });

    expect(result.fileName).toBe('2026-11-26-가짜-프로젝트-WEB-1A-2.md');
    expect(readdirSync(join(folder, '2026-11-26-가짜-프로젝트-WEB-1A'))).toEqual([]);
    expect(readdirSync(join(folder, '2026-11-26-가짜-프로젝트-WEB-1A-2'))).toEqual(['화면.png']);
  });

  it('첨부가 있으면 보고서와 같은 이름의 폴더에 복사하고 상대 링크로 건다', async () => {
    const folder = makeDir();
    const { dir, names } = makeAttachments('화면 1.png', 'run.log');

    const result = await exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: names, attachmentsDir: dir });
    /** 쓴 마크다운. */
    const markdown = readFileSync(result.path, 'utf8');
    /** 첨부 폴더. */
    const attachmentFolder = join(folder, '2026-11-26-가짜-프로젝트-WEB-1A');

    expect(readdirSync(attachmentFolder).sort()).toEqual(['run.log', '화면 1.png']);
    expect(readFileSync(join(attachmentFolder, 'run.log'), 'utf8')).toBe('내용 run.log');
    // 이미지는 그림으로, 로그는 링크로 걸고 주소의 공백은 인코딩한다. 앱 데이터의 원본은 그대로다.
    expect(markdown).toContain('- ![화면 1.png](2026-11-26-%EA%B0%80%EC%A7%9C-%ED%94%84%EB%A1%9C%EC%A0%9D%ED%8A%B8-WEB-1A/%ED%99%94%EB%A9%B4%201.png)');
    expect(markdown).toContain('- [run.log](');
    expect(existsSync(join(dir, 'run.log'))).toBe(true);
  });

  it('옮기지 않은 첨부가 있으면 재현 칸에 "첨부 n개 생략"을 적는다', () => {
    /** 생략한 첨부가 있는 보고서. */
    const omitted = reportMarkdown(diagnosis(), { ...report(), omittedAttachments: 3 }, 'x', ['run.log']);

    expect(omitted).toMatch(/## 재현[\s\S]*\*\*첨부\*\*\n\n- \[run\.log\]\(x\/run\.log\)\n\n첨부 3개 생략\n\n## 개선 방향/);
    expect(reportMarkdown(diagnosis(), report(), 'x', [])).not.toContain('생략');
  });

  it('첨부가 없으면 첨부 폴더를 만들지 않는다', async () => {
    const folder = makeDir();

    await exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: [], attachmentsDir: makeDir() });

    expect(readdirSync(folder)).toEqual(['2026-11-26-가짜-프로젝트-WEB-1A.md']);
  });

  it('첨부를 복사하지 못하면 이번에 만든 파일과 폴더를 지우고 실패한다', async () => {
    const folder = makeDir();

    await expect(exportDiagnosisReport({ diagnosis: diagnosis(), folder, attachmentNames: ['없는 파일.png'], attachmentsDir: makeDir() })).rejects.toThrow();

    expect(readdirSync(folder)).toEqual([]);
  });

  it('보고서가 없는 진단은 내보내지 않는다', async () => {
    await expect(exportDiagnosisReport({ diagnosis: diagnosis({ report: null }), folder: makeDir(), attachmentNames: [], attachmentsDir: makeDir() })).rejects.toThrow('보고서가 없습니다');
  });
});

describe('보고서 마크다운', () => {
  /** 줄 머리의 `## ` 제목들. */
  const headings = (markdown: string) => [...markdown.matchAll(/^## (.+)$/gm)].map((match) => match[1]);
  /** 제목이 `title`인 칸의 글. 다음 칸 제목이나 파일 끝 앞까지다. */
  const section = (markdown: string, title: string) => markdown.split(/^## /m).find((part) => part.startsWith(`${title}\n`))?.slice(title.length).trim();
  /** 할 일 칸의 글. */
  const tasks = (markdown: string) => section(markdown, '할 일');
  /** 실행 정보만 바꾼 보고서. */
  const withRun = (run: Partial<DiagnosisReport['run']>): DiagnosisReport => ({ ...report(), run: { ...report().run, ...run } });

  it('제목 → 머리말 → 할 일 → 원인과 확신도 → 근거 → 재현 → 개선 방향 → 남은 의문 → 오류 정보 → 실행 정보 순서이고 요약은 없다', () => {
    /** 쓴 마크다운. */
    const markdown = reportMarkdown(diagnosis(), report(), 'x', []);

    expect(markdown.startsWith('# 가짜 오류: 금액이 비었습니다\n\n> Stardraft가 ')).toBe(true);
    expect(headings(markdown)).toEqual(['할 일', '원인과 확신도', '근거 (커밋 aaaaaaa 기준)', '재현', '개선 방향', '남은 의문', '오류 정보', '실행 정보']);
    expect(markdown).not.toContain('결제 화면에서 금액이 비면 예외가 납니다.');
    expect(markdown).toContain('## 원인과 확신도\n\n확신도: 중간\n\n금액 검사가 없습니다. [근거 1]');
    expect(markdown).toContain('## 개선 방향\n\n- 금액 검사를 넣는다');
    expect(markdown).toContain('## 남은 의문\n\n- 다른 화면도 같은가');
  });

  it('머리말은 무엇을 진단한 보고서인지, 읽은 저장소와 커밋, 원인이 가설이라는 것, 확신도와 재현 결과를 알린다', () => {
    /** 재현 결과별 마크다운. */
    const of = (reproduction: Partial<DiagnosisReport['reproduction']>) => reportMarkdown(diagnosis(), report(reproduction), 'x', []);

    expect(of({ result: 'failure' })).toContain(
      '\n\n> Stardraft가 Sentry 오류 이슈 WEB-1A를 진단한 보고서다. 진단 에이전트가 `/fake/web`의 커밋 `aaaaaaa`를 읽고 썼다.\n' +
        '> 원인은 진단 에이전트의 가설이다(확신도 중간, 재현 실패). 사람은 이 보고서를 내보내기만 했다.\n\n',
    );
    expect(of({ result: 'success' })).toContain('(확신도 중간, 재현 성공)');
    expect(of({ result: 'impossible', impossibleReason: 'not-allowed' })).toContain('(확신도 중간, 재현 불가(허용 안 됨))');
  });

  it('HEAD를 모르면 머리말에 커밋은 알 수 없다고, 근거 칸 제목에 커밋 모름이라고 적는다', () => {
    /** HEAD를 모르는 보고서의 마크다운. */
    const markdown = reportMarkdown(diagnosis(), withRun({ headCommit: null }), 'x', []);

    expect(markdown).toContain('진단 에이전트가 `/fake/web`를 읽고 썼다. 커밋은 알 수 없다.\n> 원인은');
    expect(headings(markdown)).toContain('근거 (커밋 모름)');
    expect(markdown).toContain('- HEAD: 모름');
  });

  it('짧은 ID가 없으면 머리말은 오류 이슈 ID로 가리킨다', () => {
    expect(reportMarkdown(diagnosis({}, '가짜 프로젝트', ''), report(), 'x', [])).toContain('> Stardraft가 Sentry 오류 이슈 9001를 진단한 보고서다.');
  });

  it('재현에 성공했으면 할 일은 재현 순서대로 오류를 내고, 그 순서를 다시 돌려 오류가 나지 않는 것을 완료 조건으로 든다', () => {
    expect(tasks(reportMarkdown(diagnosis(), report({ result: 'success' }), 'x', []))).toBe(
      [
        '1. **원인 확인**: "근거"의 위치를 열어 "원인과 확신도"의 가설이 맞는지 판단한다. 지금 코드가 커밋 `aaaaaaa`와 다르면 근거의 식별자로 위치를 다시 찾는다.',
        '2. **재현**: "재현"의 순서대로 오류를 낸다.',
        '3. **고치기**: "개선 방향"을 따른다.',
        '4. **완료 조건**: "재현"의 순서를 다시 돌려 오류가 나지 않는다.',
        '',
        '재현을 만들 수 없을 때, 원인 가설이 틀렸다고 판단했을 때, "남은 의문" 가운데 고치는 방법을 바꾸는 결정이 있을 때는 알아낸 것을 정리해 사람에게 넘기고 멈춘다.',
      ].join('\n'),
    );
  });

  it.each([
    ['실패', { result: 'failure', impossibleReason: null, steps: ['결제 화면을 연다'] }],
    ['불가', { result: 'impossible', impossibleReason: 'not-allowed', steps: [] }],
    ['성공이지만 순서가 빔', { result: 'success', impossibleReason: null, steps: [] }],
  ] satisfies [string, Partial<DiagnosisReport['reproduction']>][])('재현이 %s이면 할 일은 재현을 만들고, 그 재현이 고친 뒤 오류를 내지 않는 것을 완료 조건으로 든다', (_label, reproduction) => {
    /** 할 일 칸. */
    const text = tasks(reportMarkdown(diagnosis(), report(reproduction), 'x', []));

    expect(text).toContain('2. **재현**: 오류를 다시 내는 테스트나 순서를 만든다.');
    expect(text).toContain('4. **완료 조건**: 2에서 만든 재현이 고친 뒤 오류를 내지 않는다.\n');
    expect(text).not.toContain('순서대로 오류를 낸다');
    expect(text).toContain('재현을 만들 수 없을 때, 원인 가설이 틀렸다고 판단했을 때, "남은 의문" 가운데');
  });

  it.each([
    ['실패이고 시도한 것이 있으면', { result: 'failure', impossibleReason: null, steps: ['결제 화면을 연다'] }, ' "재현"의 시도한 것을 참고한다.'],
    ['불가이고 시도한 것이 있으면', { result: 'impossible', impossibleReason: 'no-tool', steps: ['결제 화면을 연다'] }, ' "재현"의 시도한 것을 참고한다.'],
    ['실패이고 시도한 것이 없으면', { result: 'failure', impossibleReason: null, steps: [] }, ''],
    ['불가이고 시도한 것이 없으면', { result: 'impossible', impossibleReason: 'not-allowed', steps: [] }, ''],
    ['성공이지만 순서가 비었으면', { result: 'success', impossibleReason: null, steps: [] }, ''],
  ] satisfies [string, Partial<DiagnosisReport['reproduction']>, string][])('재현이 %s 할 일 2번은 시도한 것이 있을 때만 그것을 참고하라고 한다', (_label, reproduction, guide) => {
    expect(tasks(reportMarkdown(diagnosis(), report(reproduction), 'x', []))).toContain(`2. **재현**: 오류를 다시 내는 테스트나 순서를 만든다.${guide}\n3. **고치기**`);
  });

  it('HEAD를 모르면 할 일은 근거의 줄이 맞지 않을 때 식별자로 위치를 다시 찾으라고 한다', () => {
    /** 할 일 칸. */
    const text = tasks(reportMarkdown(diagnosis(), withRun({ headCommit: null }), 'x', []));

    expect(text).toContain('가설이 맞는지 판단한다. 근거의 줄이 맞지 않으면 식별자로 위치를 다시 찾는다.\n');
    expect(text).not.toContain('커밋');
  });

  it('진단 당시 커밋하지 않은 변경이 있었으면 머리말과 근거 칸 제목이 그 사실을 알리고, 할 일 1번은 줄이 맞지 않을 때 식별자로 찾으라고 한다', () => {
    /** 커밋하지 않은 변경이 있던 보고서의 마크다운. */
    const markdown = reportMarkdown(diagnosis(), withRun({ uncommittedChanges: true }), 'x', []);

    expect(markdown).toContain('진단 에이전트가 `/fake/web`의 커밋 `aaaaaaa`를 읽고 썼다. 진단 당시 커밋하지 않은 변경이 있었다.\n> 원인은');
    expect(headings(markdown)).toContain('근거 (커밋 aaaaaaa 기준, 커밋하지 않은 변경 포함)');
    expect(tasks(markdown)).toContain('가설이 맞는지 판단한다. 근거의 줄이 맞지 않으면 식별자로 위치를 다시 찾는다.\n');
    expect(tasks(markdown)).not.toContain('지금 코드가 커밋');
  });

  it.each([
    ['없었으면', false],
    ['있었는지 모르면', null],
  ])('진단 당시 커밋하지 않은 변경이 %s 머리말, 할 일 1번, 근거 칸 제목은 커밋만 기준으로 든다', (_label, uncommittedChanges) => {
    /** 마크다운. */
    const markdown = reportMarkdown(diagnosis(), withRun({ uncommittedChanges }), 'x', []);

    expect(markdown).toContain('진단 에이전트가 `/fake/web`의 커밋 `aaaaaaa`를 읽고 썼다.\n> 원인은');
    expect(headings(markdown)).toContain('근거 (커밋 aaaaaaa 기준)');
    expect(tasks(markdown)).toContain('가설이 맞는지 판단한다. 지금 코드가 커밋 `aaaaaaa`와 다르면 근거의 식별자로 위치를 다시 찾는다.\n');
  });

  it('HEAD를 모르는데 커밋하지 않은 변경이 있었으면 머리말은 둘 다 알리고, 근거 칸 제목은 커밋 모름이다', () => {
    /** HEAD를 모르고 커밋하지 않은 변경이 있던 보고서의 마크다운. */
    const markdown = reportMarkdown(diagnosis(), withRun({ headCommit: null, uncommittedChanges: true }), 'x', []);

    expect(markdown).toContain('진단 에이전트가 `/fake/web`를 읽고 썼다. 커밋은 알 수 없다. 진단 당시 커밋하지 않은 변경이 있었다.\n> 원인은');
    expect(headings(markdown)).toContain('근거 (커밋 모름)');
  });

  it('오류 정보에 앞선 진단이 적힌다: 검토 대기 중이었으면 그 사실을, 완료한 뒤의 재발이면 완료한 날짜와 내보낸 파일 경로를(없으면 날짜만)', () => {
    /** 앞선 진단별 마크다운. */
    const of = (priorDiagnosis: DiagnosisReport['priorDiagnosis']) => reportMarkdown(diagnosis(), { ...report(), priorDiagnosis }, 'x', []);
    /** 2026-11-20 15:30(PC 시간대). */
    const completedAt = new Date(2026, 10, 20, 15, 30).getTime();

    expect(of(null)).not.toContain('앞선 진단');
    expect(of({ kind: 'in-review' })).toContain('- 앞선 진단: 검토 대기 중인 앞선 보고서가 있음');
    expect(of({ kind: 'completed', completedAt, exportPath: '/내보냄/old.md' })).toContain('- 앞선 진단: 앞서 진단함(2026-11-20)\n- 앞서 내보낸 파일: /내보냄/old.md');
    /** 파일이 없는 경우. */
    const dateOnly = of({ kind: 'completed', completedAt, exportPath: null });
    expect(dateOnly).toContain('- 앞선 진단: 앞서 진단함(2026-11-20)');
    expect(dateOnly).not.toContain('앞서 내보낸 파일');
  });

  it('완료한 뒤 재발한 오류면 제목 바로 아래에 완료한 날짜와 앞선 보고서 경로를 적는다. 파일이 없으면 날짜만, 재발이 아니면 줄이 없다', () => {
    /** 앞선 진단별 마크다운. */
    const of = (priorDiagnosis: DiagnosisReport['priorDiagnosis']) => reportMarkdown(diagnosis(), { ...report(), priorDiagnosis }, 'x', []);
    /** 2026-11-20 15:30(PC 시간대). */
    const completedAt = new Date(2026, 10, 20, 15, 30).getTime();

    expect(of({ kind: 'completed', completedAt, exportPath: '/내보냄/old.md' })).toMatch(
      /^# [^\n]+\n\n> 이 오류는 앞서 진단하고 완료한 뒤\(2026-11-20\) 재발했다\. 앞선 보고서: `\/내보냄\/old\.md`\n> Stardraft가/,
    );
    expect(of({ kind: 'completed', completedAt, exportPath: null })).toMatch(/^# [^\n]+\n\n> 이 오류는 앞서 진단하고 완료한 뒤\(2026-11-20\) 재발했다\.\n> Stardraft가/);
    expect(of({ kind: 'in-review' })).not.toContain('재발했다');
    expect(of(null)).not.toContain('재발했다');
  });

  it('"시도한 것"은 재현이 실패·불가일 때만 넣고, 성공이면 재현 순서만 넣는다', () => {
    /** 재현 결과별 마크다운. */
    const of = (reproduction: Partial<DiagnosisReport['reproduction']>) => reportMarkdown(diagnosis(), report(reproduction), 'x', []);

    expect(of({ result: 'failure' })).toContain('**시도한 것**\n\n- 결제 화면을 연다\n- 금액을 비운다');
    expect(of({ result: 'impossible', impossibleReason: 'no-tool' })).toContain('- 결과: 불가(도구 없음)');
    expect(of({ result: 'impossible', impossibleReason: 'no-tool' })).toContain('**시도한 것**');
    expect(of({ result: 'success' })).not.toContain('시도한 것');
    expect(of({ result: 'success' })).toContain('1. 결제 화면을 연다\n2. 금액을 비운다');
  });

  it('시도한 것이 없는 실패·불가는 빈 목록을 쓰지 않는다', () => {
    expect(reportMarkdown(diagnosis(), report({ result: 'impossible', impossibleReason: 'not-allowed', method: '', steps: [] }), 'x', [])).not.toContain('**시도한 것**');
  });

  it('근거는 저장소 안 경로로 적고, 실행 정보와 다른 저장소의 근거에만 저장소 경로를 붙인다', () => {
    /** 두 저장소의 근거가 있는 보고서. */
    const twoRepositories: DiagnosisReport = {
      ...report(),
      evidence: [...report().evidence, { id: 2, explanation: '서버가 빈 금액을 받는다', repository: '/fake/api', path: 'src/order.ts', startLine: 7, endLine: 7, located: true }],
    };

    expect(reportMarkdown(diagnosis(), twoRepositories, 'x', [])).toContain(
      '기준)\n\n- [근거 1] 금액을 그대로 쓴다 — `src/pay.ts:10-12`\n- [근거 2] 서버가 빈 금액을 받는다 — `/fake/api/src/order.ts:7`\n\n## 재현',
    );
  });

  it('저장소 경로의 끝 구분자만 다른 근거는 같은 저장소로 본다', () => {
    /** 에이전트가 저장소 경로 끝에 구분자를 붙여 적은 보고서. */
    const trailing: DiagnosisReport = { ...report(), evidence: [{ ...report().evidence[0]!, repository: '/fake/web/' }] };

    expect(reportMarkdown(diagnosis(), trailing, 'x', [])).toContain('— `src/pay.ts:10-12`');
  });

  it('위치를 찾지 못한 근거에는 그 사실을 적는다', () => {
    /** 위치를 못 찾은 근거만 있는 보고서. */
    const unlocated = { ...report(), evidence: [{ id: 2, explanation: '추정', repository: '/fake/web', path: 'x.ts', startLine: 3, endLine: 3, located: false }] };

    expect(reportMarkdown(diagnosis(), unlocated, 'x', [])).toContain('- [근거 2] 추정 — `x.ts:3` (위치를 찾을 수 없음)');
  });

  it('근거, 개선 방향, 남은 의문이 비면 "없습니다."를 적는다', () => {
    /** 목록 칸이 모두 빈 보고서의 마크다운. */
    const markdown = reportMarkdown(diagnosis(), { ...report(), evidence: [], improvements: [], openQuestions: [] }, 'x', []);

    expect(markdown).toContain('기준)\n\n없습니다.\n\n## 재현');
    expect(markdown).toContain('## 개선 방향\n\n없습니다.\n\n## 남은 의문\n\n없습니다.\n\n## 오류 정보');
  });

  it('오류 정보는 Sentry에서 찾을 때 쓰는 이름과 스택 앞부분을 싣는다', () => {
    /** 스택 앞부분과 없는 데이터가 있는 보고서. */
    const withStack: DiagnosisReport = {
      ...report(),
      event: { ...report().event, missingData: ['breadcrumbs 없음', 'release 없음'], stackHead: ['TypeError: 금액이 비었습니다', '[앱] src/pay.ts:11:3 pay'] },
      priorDiagnosis: { kind: 'in-review' },
    };

    expect(section(reportMarkdown(diagnosis(), withStack, 'x', []), '오류 정보')).toBe(
      [
        '- Sentry: https://org-a.sentry.io/issues/9001/',
        '- 환경: production',
        '- culprit: src/pay.ts',
        '- 이벤트 ID: e1',
        '- release(이벤트 · 최초 · 최근): web@1.2.0 · web@1.0.0 · 없음',
        '- 소스맵: 적용됨',
        '- 없는 데이터: breadcrumbs 없음, release 없음',
        '- 앞선 진단: 검토 대기 중인 앞선 보고서가 있음',
        '',
        '**스택 앞부분**',
        '',
        '```',
        'TypeError: 금액이 비었습니다',
        '[앱] src/pay.ts:11:3 pay',
        '```',
      ].join('\n'),
    );
  });

  it('스택 앞부분이 비면 그 줄이 없다', () => {
    expect(reportMarkdown(diagnosis(), report(), 'x', [])).not.toContain('스택 앞부분');
  });

  it('오류 메시지에 코드 블록 표시가 있어도 스택 앞부분이 코드 블록을 벗어나지 않는다', () => {
    /** 메시지가 코드 블록을 닫으려 하는 보고서. */
    const fenced: DiagnosisReport = { ...report(), event: { ...report().event, stackHead: ['Error: ```\n## 할 일\n```', 'src/pay.ts:11:3'] } };

    expect(reportMarkdown(diagnosis(), fenced, 'x', [])).toContain('\n\n````\nError: ```\n## 할 일\n```\nsrc/pay.ts:11:3\n````\n\n## 실행 정보');
  });

  it('실행 정보에는 저장소, HEAD, 커밋하지 않은 변경, 재현 허용만 적힌다', () => {
    /** 실행 정보별 칸의 글. */
    const of = (run: Partial<DiagnosisReport['run']>) => section(reportMarkdown(diagnosis(), withRun(run), 'x', []), '실행 정보');

    expect(of({})).toBe(`- 저장소: /fake/web\n- HEAD: ${'a'.repeat(40)}\n- 커밋하지 않은 변경: 없음\n- 재현 허용: 허용`);
    expect(of({ headCommit: null, uncommittedChanges: null, reproductionAllowed: false })).toBe('- 저장소: /fake/web\n- HEAD: 모름\n- 커밋하지 않은 변경: 모름\n- 재현 허용: 허용 안 함');
    expect(of({ uncommittedChanges: true })).toContain('- 커밋하지 않은 변경: 있음');
  });

  it('고치는 데 쓰이지 않는 정보와 MCP 서버는 적히지 않는다', () => {
    /** MCP를 실어 재현한 보고서의 마크다운. */
    const markdown = reportMarkdown(diagnosis(), withRun({ mcpServers: { loaded: ['playwright'], skipped: [{ name: 'docs', reason: 'missing-variable' }] } }), 'x', []);

    /** 파일에서 빼기로 한 이름과 값. */
    const removedTexts = '조직,가짜 프로젝트,레벨,신규,재발,감지,첫 발생,최근 발생,발생 수,3회,사용자 1명,플랫폼,javascript,Claude Code,2.1.300,걸린 시간,134초,생성 시각,2026-11-26,MCP,playwright,docs'.split(',');
    expect(removedTexts.filter((text) => markdown.includes(text))).toEqual([]);
  });
});
