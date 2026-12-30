import { resolve } from 'node:path';
import type { DraftEvidence } from '../drafts/draft';
import type { RepoGitState } from '../repos/repo-git-state';

/** 한 줄 값을 표 칸이나 목록에 안전하게 넣는다. 줄바꿈은 공백으로 줄인다. */
export function oneLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ').trim();
}

/** 번호 목록. 항목마다 여러 줄이면 다음 줄은 들여쓴다. */
export function numbered(items: readonly string[]): string {
  return items.map((item, index) => `${index + 1}. ${item.replace(/\r?\n/g, '\n   ')}`).join('\n');
}

/** 글머리 목록. 비어 있으면 "없습니다."다. */
export function bullets(items: readonly string[]): string {
  return items.length === 0 ? '없습니다.' : items.map((item) => `- ${item.replace(/\r?\n/g, '\n  ')}`).join('\n');
}

/** 커밋 해시를 문서에 적을 때의 길이. */
const SHORT_HASH_LENGTH = 7;

/** 커밋 해시를 문서에 적을 길이로 줄인다. 모르면 `null`. */
export function shortHashOf(headCommit: string | null): string | null {
  return headCommit?.slice(0, SHORT_HASH_LENGTH) ?? null;
}

/** 근거의 줄 번호가 기준으로 삼은 커밋. 커밋을 모르면 변경 유무와 상관없이 "커밋 모름"이고, 변경 유무를 모르면 없었던 것과 같이 쓴다. */
export function commitBasis({ headCommit, uncommittedChanges }: RepoGitState): string {
  /** 줄인 해시. */
  const shortHash = shortHashOf(headCommit);
  if (shortHash === null) return '커밋 모름';
  return `커밋 ${shortHash} 기준${uncommittedChanges === true ? ', 커밋하지 않은 변경 포함' : ''}`;
}

/**
 * 근거 한 줄. `[근거 n] 설명 — `저장소 안 경로:줄``이고 위치를 찾지 못한 근거에는 그 사실을 적는다.
 * 받은 에이전트는 `repository`(실행의 첫 저장소) 안에서 일하므로, 다른 저장소의 근거에만 저장소 경로를 앞에 붙인다. 첫 저장소를 모르면(`null`) 늘 붙인다.
 */
export function evidenceLine(evidence: DraftEvidence, repository: string | null): string {
  /** 줄 범위. */
  const lines = evidence.startLine === evidence.endLine ? `${evidence.startLine}` : `${evidence.startLine}-${evidence.endLine}`;
  /** 근거 파일의 경로. 저장소 경로는 근거 검사와 같이 끝 구분자 같은 표기 차이를 무시하고 비교한다. */
  const path = repository !== null && resolve(evidence.repository) === resolve(repository) ? evidence.path : `${evidence.repository}/${evidence.path}`;
  return `[근거 ${evidence.id}] ${oneLine(evidence.explanation)} — \`${path}:${lines}\`${evidence.located ? '' : ' (위치를 찾을 수 없음)'}`;
}

/** 표 형태의 정보 목록(`- 이름: 값`). 값이 없는 항목은 줄째 뺀다. */
export function facts(entries: readonly (readonly [string, string | null])[]): string {
  return entries.flatMap(([label, value]) => (value === null ? [] : [`- ${label}: ${oneLine(value)}`])).join('\n');
}

/** 마크다운 링크의 주소 조각. 경로 조각마다 퍼센트 인코딩해 공백과 괄호가 링크를 깨지 않게 한다. */
export function linkTarget(...segments: string[]): string {
  return segments.map((segment) => encodeURIComponent(segment).replace(/[()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
}
