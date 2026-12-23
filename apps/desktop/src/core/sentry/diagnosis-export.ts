import { copyFile, lstat, mkdir, open, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DiagnosisReport, DiagnosisReproduction, ReproductionImpossibleReason, SentryDiagnosis } from './sentry-diagnosis';

/** 내보낸 보고서 하나. */
export interface ExportedDiagnosisReport {
  /** 내보낸 마크다운 파일의 절대 경로. */
  path: string;
  /** 파일 이름(확장자 포함). 토스트에 보인다. */
  fileName: string;
}

/** 내보내기에 필요한 것. */
export interface ExportDiagnosisOptions {
  /** 내보낼 진단. 검토 대기 보고서가 있어야 한다. */
  diagnosis: SentryDiagnosis;
  /** 보고서를 만들 폴더. 없으면 만든다. */
  folder: string;
  /** 첨부 파일 이름. 이 이름의 파일을 `attachmentsDir`에서 보고서와 같은 이름의 폴더로 복사한다. */
  attachmentNames: readonly string[];
  /** 첨부 파일이 있는 폴더. */
  attachmentsDir: string;
}

/** 파일 이름 한 조각의 최대 길이. 프로젝트 이름과 짧은 ID에 각각 적용한다. */
const NAME_PART_MAX = 60;

/** 이름 번호를 이만큼까지 붙여 보고 그래도 겹치면 실패한다. 무한히 도는 것을 막는 상한이다. */
const MAX_NAME_ATTEMPTS = 1000;

/**
 * 진단 보고서를 마크다운 파일로 내보낸다. 파일 이름은 `YYYY-MM-DD-<Sentry 프로젝트 이름>-<짧은 ID>.md`이고 날짜는 오류 이슈를 감지한 날(PC의 시간대)이다.
 * 같은 이름이 있으면 덮어쓰지 않고 `-2`, `-3`을 붙인다. 보고서와 같은 이름의 폴더가 이미 있어도 그 이름은 건너뛰어 첨부가 섞이지 않게 한다.
 * 첨부가 있으면 보고서와 같은 이름의 폴더에 복사하고 상대 링크로 건다. 중간에 실패하면 이번에 만든 파일을 지우고 오류를 던진다.
 */
export async function exportDiagnosisReport({ diagnosis, folder, attachmentNames, attachmentsDir }: ExportDiagnosisOptions): Promise<ExportedDiagnosisReport> {
  /** 내보낼 보고서. */
  const { report } = diagnosis;
  if (!report) throw new Error('내보낼 보고서가 없습니다.');
  await mkdir(folder, { recursive: true });
  /** 이름이 겹치지 않게 잡은 파일. 다른 내보내기와 겹쳐도 같은 이름을 쓰지 않게 배타적으로 만든다. */
  const reserved = await reserveFile(folder, baseName(diagnosis));
  /** 첨부를 복사할 폴더. 첨부가 없으면 만들지 않는다. */
  const attachmentFolder = join(folder, reserved.name);
  try {
    if (attachmentNames.length > 0) {
      await mkdir(attachmentFolder);
      for (const name of attachmentNames) await copyFile(join(attachmentsDir, name), join(attachmentFolder, name));
    }
    await reserved.handle.writeFile(reportMarkdown(diagnosis, report, reserved.name, attachmentNames), 'utf8');
  } catch (error) {
    await reserved.handle.close().catch(() => {});
    await rm(reserved.path, { force: true });
    await rm(attachmentFolder, { recursive: true, force: true });
    throw error;
  }
  await reserved.handle.close();
  return { path: reserved.path, fileName: `${reserved.name}.md` };
}

/** 이름을 잡아 둔 빈 파일. */
interface ReservedFile {
  /** 확장자를 뺀 이름. 첨부 폴더 이름도 이것이다. */
  name: string;
  /** 파일의 절대 경로. */
  path: string;
  /** 쓰기용으로 열어 둔 파일. 부른 쪽이 닫는다. */
  handle: Awaited<ReturnType<typeof open>>;
}

/** `base`, `base-2`, `base-3`… 순서로 아직 없는 이름을 찾아 빈 파일로 만들어 잡는다. 같은 이름의 폴더가 있는 이름은 건너뛴다. */
async function reserveFile(folder: string, base: string): Promise<ReservedFile> {
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    /** 이번에 시도할 이름. */
    const name = attempt === 1 ? base : `${base}-${attempt}`;
    if (await exists(join(folder, name))) continue;
    /** 이번에 시도할 파일 경로. */
    const path = join(folder, `${name}.md`);
    try {
      // `wx`는 파일이 이미 있으면 실패하므로 확인과 만들기 사이에 같은 이름이 생겨도 덮어쓰지 않는다.
      return { name, path, handle: await open(path, 'wx') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('보고서 파일 이름을 정하지 못했습니다.');
}

/** 경로에 무언가(파일, 폴더, 깨진 링크)가 있는지 본다. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** 번호를 붙이기 전의 파일 이름(확장자 없음): `YYYY-MM-DD-<프로젝트 이름>-<짧은 ID>`. */
export function baseName(diagnosis: Pick<SentryDiagnosis, 'detectedAt' | 'issueId' | 'issue'>): string {
  /** 짧은 ID. 없으면 오류 이슈 ID로 대신한다. */
  const shortId = namePart(diagnosis.issue.shortId) || namePart(`issue-${diagnosis.issueId}`);
  return `${dateOf(diagnosis.detectedAt)}-${namePart(diagnosis.issue.projectName) || 'sentry'}-${shortId}`;
}

/** 시각의 날짜(`YYYY-MM-DD`). PC의 시간대로 센다. */
function dateOf(at: number): string {
  /** 시각. */
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 파일 이름에 쓸 수 없는 글자를 `-`로 바꾸고 공백은 `-`로 잇는다. 앞뒤의 `.`과 `-`는 떼고 길이를 줄인다. 남는 것이 없으면 빈 문자열이다. */
function namePart(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- 제어 문자도 파일 이름에 넣지 않는다.
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .slice(0, NAME_PART_MAX)
      .replace(/^[.-]+|[.-]+$/g, '')
  );
}

/** 확신도의 이름. */
const CONFIDENCE_TEXT = { high: '높음', medium: '중간', low: '낮음' } as const;

/** 재현 불가의 까닭 이름. */
const IMPOSSIBLE_REASON_TEXT: Record<ReproductionImpossibleReason, string> = {
  'no-tool': '도구 없음',
  'insufficient-data': '데이터 부족',
  'env-failed': '환경 실패',
  'not-allowed': '허용 안 됨',
  'timed-out': '시간 초과',
};

/** 소스맵 적용 여부의 이름. */
const SOURCE_MAP_TEXT = { applied: '적용됨', failed: '적용 안 됨', unknown: '모름' } as const;

/** 재현 결과의 이름. 불가면 까닭을 괄호로 붙인다. */
function reproductionResultText(reproduction: DiagnosisReproduction): string {
  if (reproduction.result === 'success') return '성공';
  if (reproduction.result === 'failure') return '실패';
  return reproduction.impossibleReason ? `불가(${IMPOSSIBLE_REASON_TEXT[reproduction.impossibleReason]})` : '불가';
}

/** 마크다운 링크의 주소 조각. 경로 조각마다 퍼센트 인코딩해 공백과 괄호가 링크를 깨지 않게 한다. */
function linkTarget(...segments: string[]): string {
  return segments.map((segment) => encodeURIComponent(segment).replace(/[()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
}

/** 이미지 파일인지 본다. 이미지는 그림으로, 나머지는 링크로 건다. */
function isImage(name: string): boolean {
  return /\.(png|jpe?g|gif|webp)$/i.test(name);
}

/** 한 줄 값을 표 칸이나 목록에 안전하게 넣는다. 줄바꿈은 공백으로 줄인다. */
function oneLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ').trim();
}

/** 번호 목록. 항목마다 여러 줄이면 다음 줄은 들여쓴다. */
function numbered(items: readonly string[]): string {
  return items.map((item, index) => `${index + 1}. ${item.replace(/\r?\n/g, '\n   ')}`).join('\n');
}

/** 글머리 목록. 비어 있으면 "없습니다."다. */
function bullets(items: readonly string[]): string {
  return items.length === 0 ? '없습니다.' : items.map((item) => `- ${item.replace(/\r?\n/g, '\n  ')}`).join('\n');
}

/**
 * 근거 한 줄. `[근거 n] 설명 — `저장소 안 경로:줄``이고 위치를 찾지 못한 근거에는 그 사실을 적는다.
 * 받은 에이전트는 `repository`(진단이 읽은 저장소) 안에서 일하므로, 다른 저장소의 근거에만 저장소 경로를 앞에 붙인다.
 */
function evidenceLine(evidence: DiagnosisReport['evidence'][number], repository: string): string {
  /** 줄 범위. */
  const lines = evidence.startLine === evidence.endLine ? `${evidence.startLine}` : `${evidence.startLine}-${evidence.endLine}`;
  /** 근거 파일의 경로. 저장소 경로는 근거 검사와 같이 끝 구분자 같은 표기 차이를 무시하고 비교한다. */
  const path = resolve(evidence.repository) === resolve(repository) ? evidence.path : `${evidence.repository}/${evidence.path}`;
  return `[근거 ${evidence.id}] ${oneLine(evidence.explanation)} — \`${path}:${lines}\`${evidence.located ? '' : ' (위치를 찾을 수 없음)'}`;
}

/** 코드 블록. 글 안에 백틱 묶음이 있으면 울타리를 그보다 길게 해, Sentry에서 온 글이 블록을 닫고 본문처럼 읽히지 않게 한다. */
function codeBlock(text: string): string {
  /** 글 안에서 가장 긴 백틱 묶음의 길이. */
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  /** 울타리. */
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

/** 표 형태의 정보 목록(`- 이름: 값`). 값이 없는 항목은 줄째 뺀다. */
function facts(entries: readonly (readonly [string, string | null])[]): string {
  return entries.flatMap(([label, value]) => (value === null ? [] : [`- ${label}: ${oneLine(value)}`])).join('\n');
}

/**
 * 오류 정보의 앞선 진단 줄. 검토 대기 중인 앞선 보고서가 있었으면 그 사실을, 완료한 뒤의 재발이면 "앞서 진단함(완료한 날짜)"과
 * 마지막으로 내보낸 파일 경로를 적는다(경로가 없으면 날짜만). 앞선 진단이 없으면 줄이 없다.
 */
function priorDiagnosisFacts(prior: DiagnosisReport['priorDiagnosis']): (readonly [string, string | null])[] {
  if (prior === null) return [];
  if (prior.kind === 'in-review') return [['앞선 진단', '검토 대기 중인 앞선 보고서가 있음']];
  return [['앞선 진단', `앞서 진단함(${dateOf(prior.completedAt)})`], ['앞서 내보낸 파일', prior.exportPath]];
}

/** 커밋 해시를 줄여 보일 글자 수. 전체 해시는 실행 정보에 있다. */
const SHORT_HASH_LENGTH = 7;

/**
 * 머리말의 재발 줄. 완료한 뒤 재발한 오류면 앞선 해법이 통하지 않았다는 것을 받은 에이전트가 먼저 알게 한다.
 * 앞선 보고서의 내용은 싣지 않고 완료한 날짜와 파일 경로만 적는다. 그 밖에는 줄이 없다.
 */
function recurrenceLines(prior: DiagnosisReport['priorDiagnosis']): string[] {
  if (prior?.kind !== 'completed') return [];
  return [`> 이 오류는 앞서 진단하고 완료한 뒤(${dateOf(prior.completedAt)}) 재발했다.${prior.exportPath === null ? '' : ` 앞선 보고서: \`${prior.exportPath}\``}`];
}

/** 머리말. 이 문서가 무엇이고 어느 커밋을 읽었는지, 원인이 아직 확인할 가설이라는 것을 받은 에이전트가 먼저 알게 한다. */
function preamble({ issue, issueId }: SentryDiagnosis, { cause, reproduction, run, priorDiagnosis }: DiagnosisReport, shortHash: string | null): string {
  /** 진단 에이전트가 읽은 저장소와 커밋. */
  const source = shortHash === null ? `\`${run.repository}\`를 읽고 썼다. 커밋은 알 수 없다.` : `\`${run.repository}\`의 커밋 \`${shortHash}\`를 읽고 썼다.`;
  /** 커밋하지 않은 변경이 있었다는 사실. 진단 에이전트는 작업 트리를 읽으므로 근거가 커밋의 코드와 다를 수 있다. */
  const uncommitted = run.uncommittedChanges === true ? ' 진단 당시 커밋하지 않은 변경이 있었다.' : '';
  return [
    ...recurrenceLines(priorDiagnosis),
    `> Stardraft가 Sentry 오류 이슈 ${issue.shortId || issueId}를 진단한 보고서다. 진단 에이전트가 ${source}${uncommitted}`,
    `> 원인은 진단 에이전트의 가설이다(확신도 ${CONFIDENCE_TEXT[cause.confidence]}, 재현 ${reproductionResultText(reproduction)}). 사람은 이 보고서를 내보내기만 했다.`,
  ].join('\n');
}

/**
 * 할 일 네 단계와 멈추는 조건. 완료 조건은 실행해 볼 수 있어야 하므로, 따라 할 재현 순서가 있으면 그 순서를, 없으면(실패·불가, 성공인데 순서가 빔)
 * 받은 에이전트가 새로 만들 재현을 기준으로 삼는다. 커밋·PR 방식은 사용자의 프롬프트와 저장소 규칙이 정하므로 적지 않는다.
 * `evidenceCommit`은 근거의 줄이 그대로 맞는 커밋의 짧은 해시이고, 그런 커밋을 알 수 없으면 `null`이다.
 */
function tasks({ result, steps }: DiagnosisReproduction, evidenceCommit: string | null): string {
  /** 따라 할 재현 순서가 있는지 여부. */
  const replayable = result === 'success' && steps.length > 0;
  /** 재현을 새로 만들 때의 안내. 재현 칸에 "시도한 것"이 있을 때만 그것을 가리킨다. */
  const reproduce = `오류를 다시 내는 테스트나 순서를 만든다.${steps.length > 0 ? ' "재현"의 시도한 것을 참고한다.' : ''}`;
  /** 근거의 줄이 지금 코드와 어긋날 때의 안내. */
  const relocate = evidenceCommit === null ? '근거의 줄이 맞지 않으면 식별자로 위치를 다시 찾는다.' : `지금 코드가 커밋 \`${evidenceCommit}\`와 다르면 근거의 식별자로 위치를 다시 찾는다.`;
  return [
    numbered([
      `**원인 확인**: "근거"의 위치를 열어 "원인과 확신도"의 가설이 맞는지 판단한다. ${relocate}`,
      `**재현**: ${replayable ? '"재현"의 순서대로 오류를 낸다.' : reproduce}`,
      '**고치기**: "개선 방향"을 따른다.',
      `**완료 조건**: ${replayable ? '"재현"의 순서를 다시 돌려 오류가 나지 않는다.' : '2에서 만든 재현이 고친 뒤 오류를 내지 않는다.'}`,
    ]),
    '재현을 만들 수 없을 때, 원인 가설이 틀렸다고 판단했을 때, "남은 의문" 가운데 고치는 방법을 바꾸는 결정이 있을 때는 알아낸 것을 정리해 사람에게 넘기고 멈춘다.',
  ].join('\n\n');
}

/**
 * 보고서를 코딩 에이전트에게 넘길 작업 지시서로 쓴다. 순서는 제목 → 머리말 → 할 일 → 원인과 확신도 → 근거 → 재현 → 개선 방향 → 남은 의문 → 오류 정보 → 실행 정보다.
 * 진단 에이전트가 쓴 본문은 고치지 않고 싣고, 화면용 요약과 고치는 데 쓰이지 않는 정보는 뺀다.
 * "시도한 것"은 재현이 실패·불가일 때만 재현 칸에 넣고, 성공이면 최소화한 재현 순서를 넣는다.
 * 첨부가 있으면 재현 칸 끝에 `<보고서 이름>/<파일>` 상대 링크로 걸고, 옮기지 않은 첨부가 있으면 "첨부 n개 생략"을 적는다.
 */
export function reportMarkdown(diagnosis: SentryDiagnosis, report: DiagnosisReport, name: string, attachmentNames: readonly string[]): string {
  /** 오류 이슈 정보. */
  const { issue } = diagnosis;
  /** 보고서의 재현, 받아 둔 이벤트 정보, 실행 정보. */
  const { reproduction, event, run } = report;
  /** 재현 칸의 줄들. */
  const reproductionLines = [`- 결과: ${reproductionResultText(reproduction)}`];
  if (reproduction.method !== '') reproductionLines.push(`- 방법: ${oneLine(reproduction.method)}`);
  /** 재현 칸에 넣을 순서 또는 시도한 것. */
  const steps = reproduction.result === 'success' ? numbered(reproduction.steps) : reproduction.steps.length > 0 ? `**시도한 것**\n\n${bullets(reproduction.steps)}` : '';
  /** 첨부 링크들. */
  const attachments = attachmentNames.map((file) => `- ${isImage(file) ? '!' : ''}[${file}](${linkTarget(name, file)})`);
  /** 진단을 시작할 때의 HEAD를 줄인 해시. 모르면 `null`. */
  const shortHash = run.headCommit?.slice(0, SHORT_HASH_LENGTH) ?? null;
  /** 진단 당시 커밋하지 않은 변경이 있었는지 여부. 모르면 없었던 것과 같이 쓴다. */
  const uncommitted = run.uncommittedChanges === true;
  /** 근거 칸 제목에 적을 기준 커밋. */
  const evidenceBasis = shortHash === null ? '커밋 모름' : `커밋 ${shortHash} 기준${uncommitted ? ', 커밋하지 않은 변경 포함' : ''}`;
  /** 보고서의 칸들. */
  const sections = [
    `# ${oneLine(issue.title || issue.shortId)}`,
    preamble(diagnosis, report, shortHash),
    `## 할 일\n\n${tasks(reproduction, uncommitted ? null : shortHash)}`,
    `## 원인과 확신도\n\n확신도: ${CONFIDENCE_TEXT[report.cause.confidence]}\n\n${report.cause.text}`,
    `## 근거 (${evidenceBasis})\n\n${bullets(report.evidence.map((evidence) => evidenceLine(evidence, run.repository)))}`,
    [
      '## 재현',
      reproductionLines.join('\n'),
      steps,
      attachments.length > 0 ? `**첨부**\n\n${attachments.join('\n')}` : '',
      report.omittedAttachments > 0 ? `첨부 ${report.omittedAttachments}개 생략` : '',
    ]
      .filter((part) => part !== '')
      .join('\n\n'),
    `## 개선 방향\n\n${bullets(report.improvements)}`,
    `## 남은 의문\n\n${bullets(report.openQuestions)}`,
    [
      '## 오류 정보',
      facts([
        ['Sentry', issue.permalink],
        ['환경', issue.environment ?? '모든 환경'],
        ['culprit', issue.culprit || null],
        ['이벤트 ID', event.eventId],
        ['release(이벤트 · 최초 · 최근)', [event.release, event.firstRelease, event.lastRelease].map((value) => value ?? '없음').join(' · ')],
        ['소스맵', SOURCE_MAP_TEXT[event.sourceMaps]],
        ['없는 데이터', event.missingData.length === 0 ? '없음' : event.missingData.join(', ')],
        ...priorDiagnosisFacts(report.priorDiagnosis),
      ]),
      ...(event.stackHead.length === 0 ? [] : [`**스택 앞부분**\n\n${codeBlock(event.stackHead.join('\n'))}`]),
    ].join('\n\n'),
    `## 실행 정보\n\n${facts([
      ['저장소', run.repository],
      ['HEAD', run.headCommit ?? '모름'],
      ['커밋하지 않은 변경', run.uncommittedChanges === null ? '모름' : run.uncommittedChanges ? '있음' : '없음'],
      ['재현 허용', run.reproductionAllowed ? '허용' : '허용 안 함'],
    ])}`,
  ];
  return `${sections.join('\n\n')}\n`;
}
