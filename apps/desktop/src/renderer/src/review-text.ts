import {
  POST_BODY_CHAR_LIMIT,
  type BundleSnapshot,
  type BundleStatusSnapshot,
  type DraftFailureReasonSnapshot,
  type EvidenceSnapshot,
  type FailureSnapshot,
  type GenerationSnapshot,
  type MappingMatchSnapshot,
  type MentionPlaceSnapshot,
  type PostFailureSnapshot,
  type PostStopSnapshot,
  type RepoCheckSnapshot,
  type RepoChoiceGroupSnapshot,
  type RepoWaitSnapshot,
  type RunLineSnapshot,
  type WritingChangeSnapshot,
} from '../../shared/ipc';
import { AGENT_INFO } from '../../shared/agent-info';

/** 상태 태그의 이름과 색. 준비됨은 파랑, 생성 중·게시 중은 회색, 실패는 빨강, 확인이 필요한 상태는 노랑, 게시됨과 처리됨은 옅은 회색이다. */
export const BUNDLE_STATUS_TAGS: Record<BundleStatusSnapshot, { label: string; className: string }> = {
  generating: { label: '생성 중', className: 'generating' },
  ready: { label: '준비됨', className: 'ready' },
  'repo-check-needed': { label: '저장소 확인 필요', className: 'warn' },
  posting: { label: '게시 중', className: 'generating' },
  failed: { label: '실패', className: 'failed' },
  'post-failed': { label: '게시 실패', className: 'failed' },
  posted: { label: '게시됨', className: 'done' },
  completed: { label: '완료함', className: 'done' },
  'already-answered': { label: '이미 답함', className: 'done' },
  'source-gone': { label: '원문 사라짐', className: 'done' },
  unassigned: { label: '담당 해제', className: 'done' },
};

/** 저장소 매핑 필요 묶음의 상태 태그. 같은 `repo-check-needed` 상태라도 매핑이 없어 기다리면 이 이름으로 보인다. */
const REPO_MAPPING_NEEDED_TAG = { label: '저장소 매핑 필요', className: 'warn' };

/** 묶음 상태 태그의 이름과 색. 저장소 대기는 사유에 따라 저장소 매핑 필요와 저장소 확인 필요로 나뉜다. */
export function statusTagOf(status: BundleStatusSnapshot, repoCheck: RepoCheckSnapshot | null = null): { label: string; className: string } {
  return status === 'repo-check-needed' && repoCheck?.kind === 'unmapped' ? REPO_MAPPING_NEEDED_TAG : BUNDLE_STATUS_TAGS[status];
}

/** 펼친 창 목록에서 Flow 초안을 묶는 종류 이름. 진단은 자기 종류 이름으로 같은 묶음 머리를 쓴다. */
export const DRAFT_KIND_LABEL = '초안';

/** 멘션 묶음 자리의 이름. 본문 묶음과 댓글 스레드 묶음이다. */
export const BUNDLE_PLACE_LABELS: Record<BundleSnapshot['place'], string> = {
  post: '본문',
  thread: '댓글',
};

/** 멘션이 일어난 글의 이름. */
export const MENTION_PLACE_LABELS: Record<MentionPlaceSnapshot, string> = {
  post: '본문',
  comment: '댓글',
  reply: '대댓글',
};

/** 완료한 초안이나 진단의 바닥 줄 안내. 내용은 7일 동안 남는다. */
export const COMPLETED_NOTE = '완료했습니다. 7일이 지나면 지워집니다.';

/** 처리됨 묶음의 바닥 줄 안내. */
export const PROCESSED_NOTES: Partial<Record<BundleStatusSnapshot, string>> = {
  completed: COMPLETED_NOTE,
  'already-answered': 'Flow에 이미 내 답이 있어 처리했습니다.',
  'source-gone': 'Flow에서 멘션이 모두 사라져 처리했습니다.',
  unassigned: '담당자에서 제외되어 초안을 만들지 않았습니다.',
};

/** 처리됨 묶음의 바닥 줄 안내. 담당 업무는 배정 이후의 내 답으로 처리했음을 직접 멘션과 구별해 알린다. */
export function processedNote(bundle: Pick<BundleSnapshot, 'status' | 'assignment'>): string {
  if (bundle.assignment && bundle.status === 'already-answered') return '배정 이후 Flow에 내 답이 있어 초안 없이 처리했습니다.';
  return PROCESSED_NOTES[bundle.status] ?? '';
}

/** 원문 영역에서 초안을 만든 뒤 바뀐 글에 붙이는 태그 이름. */
export const WRITING_CHANGE_LABELS: Record<WritingChangeSnapshot, string> = {
  new: '새 글',
  edited: '수정됨',
};

/** 준비된 뒤의 변화 감시가 묶음을 이미 답함으로 옮긴 뒤 초안 위에 띄우는 말. 옆에 [되돌리기]를 둔다. */
export const ANSWERED_NOTICE = 'Flow에 이미 내 답이 있습니다';

/** 저장소가 정해지지 않은 초안의 알림 줄 문구. 다시 만들 수 없는 까닭과 길을 알린다. */
export const REPO_UNDETERMINED_NOTICE = '이 초안에 쓸 저장소가 정해지지 않아 다시 만들 수 없습니다. 프로젝트에 저장소를 매핑하거나 "다른 저장소로 다시 만들기"를 쓰세요.';

/**
 * 초안 위 알림 줄의 문구. 합쳐진 새 멘션 수와 초안을 만든 뒤의 변화를 한 줄로 잇는다.
 * 예: "새 멘션 1건 · 초안을 만든 뒤 새 글 2건 · 원문 수정됨 · 멘션 1건 사라짐". 초안이 없는 묶음은 새 멘션만 알린다.
 * 저장소가 정해지지 않은 초안이면 그 안내를 더한다. 알릴 것이 없으면 `null`.
 */
export function noticeText({ newMentionCount, changes, draft }: Pick<BundleSnapshot, 'newMentionCount' | 'changes' | 'draft'>): string | null {
  /** 초안을 만든 뒤의 변화. */
  const changed = draft
    ? [
        changes.newWritingCount > 0 ? `새 글 ${changes.newWritingCount}건` : null,
        changes.edited ? '원문 수정됨' : null,
        changes.goneMentionCount > 0 ? `멘션 ${changes.goneMentionCount}건 사라짐` : null,
      ].filter((part) => part !== null)
    : [];
  /** 알림 줄에 이을 조각. */
  const parts = [
    newMentionCount > 0 ? `새 멘션 ${newMentionCount}건` : null,
    changed.length > 0 ? `초안을 만든 뒤 ${changed.join(' · ')}` : null,
    draft?.repoUndetermined ? REPO_UNDETERMINED_NOTICE : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** 끝낸 항목이 하나라도 있을 때 목록 맨 아래에 한 줄로 보이는 보관 안내. 종류를 가리지 않는다. */
export const RETENTION_NOTE = '끝낸 항목은 7일이 지나면 목록에서 사라집니다.';

/** 오늘 시각 표기. 예: 오전 9:50 */
const TIME_FORMAT = new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit' });
/** 다른 날 시각 표기. 예: 10월 19일 오후 3:12 */
const DATE_TIME_FORMAT = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** 시각을 이 PC의 시간대로 보인다. 오늘이면 시각만, 아니면 날짜와 시각이다. */
export function formatTime(at: number, now = Date.now()): string {
  /** 보일 시각과 지금. */
  const [when, today] = [new Date(at), new Date(now)];
  /** 같은 날인지 여부. */
  const sameDay =
    when.getFullYear() === today.getFullYear() && when.getMonth() === today.getMonth() && when.getDate() === today.getDate();
  return (sameDay ? TIME_FORMAT : DATE_TIME_FORMAT).format(when);
}

/** 담당 업무 초안의 출처. 같은 본문의 멘션과 합쳐졌으면 두 감지 사유를 함께 보인다. */
export function assignmentSourceText(bundle: Pick<BundleSnapshot, 'mentions'>): string {
  return bundle.mentions.length > 0 ? '담당 업무 초안 · 본문 멘션' : '담당 업무 초안';
}

/** 송신자 이름들을 한 줄로 보인다. 이름을 모르면 "이름 없음"이다. */
export function senderLine(senderNames: readonly string[]): string {
  return senderNames.length > 0 ? senderNames.join(', ') : '이름 없음';
}

/** 게시물 제목. 모르면 "제목 없는 게시물"이다. */
export function postTitleOf(bundle: BundleSnapshot): string {
  return bundle.postTitle || '제목 없는 게시물';
}

/** 게시물을 가리키는 한 줄. "Flow 프로젝트 › 게시물 제목"이고, 프로젝트를 모르면 제목만이다. */
export function postLine(bundle: BundleSnapshot): string {
  return bundle.projectTitle ? `${bundle.projectTitle} › ${postTitleOf(bundle)}` : postTitleOf(bundle);
}

/** 초안이나 진단을 완료한 직후의 토스트 문구. `target`은 완료한 것의 이름이다. */
export function completionText(target: string): string {
  return `완료했습니다: ${target}`;
}

/** 묶음 완료 토스트 문구. 대상은 누구의 멘션인지고, 담당 업무면 "담당 업무 초안"이다. */
export function completedBundleText(bundle: BundleSnapshot): string {
  return completionText(bundle.assignment ? '담당 업무 초안' : `${senderLine(bundle.senderNames)}님 멘션`);
}

/** 카운트다운의 남은 초를 알리는 말. 예: 5초 뒤 게시합니다 */
function countdownText(secondsLeft: number): string {
  return `${secondsLeft}초 뒤 게시합니다`;
}

/** 카운트다운 중인 게시 중 묶음의 바닥 줄 문구. 남은 초다. 게시 요청을 보낸 뒤에는 상세 머리가 "게시 결과 확인 중"을 보인다. */
export function postingFooterText(secondsLeft: number): string {
  return `${countdownText(secondsLeft)}.`;
}

/** 카운트다운 토스트 문구. 예: 5초 뒤 게시합니다: 김철수님 멘션 */
export function countdownToastText(bundle: BundleSnapshot, secondsLeft: number): string {
  return `${countdownText(secondsLeft)}: ${bundle.assignment ? '담당 업무 초안' : `${senderLine(bundle.senderNames)}님 멘션`}`;
}

/** 게시 실패의 사유마다 상세 머리에 보일 쉬운 말 한 줄. */
export const POST_FAILURE_TEXT: Record<PostFailureSnapshot, string> = {
  forbidden: '이 글에 댓글을 쓸 권한이 없습니다',
  gone: '글이나 댓글이 지워졌습니다',
  rejected: 'Flow가 글을 받지 않았습니다(길이 등)',
  'rate-limited': 'Flow 요청 한도를 넘었습니다',
  'no-response': 'Flow가 응답하지 않았습니다',
  'app-quit': '앱이 꺼져서 게시하지 못했습니다',
};

/** 게시 요청을 보내고 결과를 기다리는 게시 중 묶음의 상세 머리 한 줄. 다시 켠 뒤 올라갔는지 확인하는 동안에도 보인다. */
export const POST_CHECKING_TEXT = '게시 결과 확인 중';

/** 카운트다운 중에 앱이 꺼져 게시하지 않고 준비됨으로 돌아온 묶음의 상세 머리 한 줄. */
export const QUIT_DURING_COUNTDOWN_TEXT = '앱이 꺼져서 게시하지 않았습니다';

/** 검토 중 담당자에서 제외된 담당 업무 초안의 상세 머리 한 줄. */
export const UNASSIGNED_TEXT = '담당자에서 제외되어 게시할 수 없습니다. 다시 담당자로 지정되면 게시할 수 있습니다.';

/** 게시 실패 토스트 문구. 한 줄에 들어가게 짧게 쓰고 까닭은 [보기]로 여는 상세에 맡긴다. 예: 게시 실패: 김철수님 멘션 */
export function postFailedToastText(bundle: BundleSnapshot): string {
  return `게시 실패: ${bundle.assignment ? '담당 업무 초안' : `${senderLine(bundle.senderNames)}님 멘션`}`;
}

/**
 * 게시를 누를 때의 확인이 게시를 멈춘 토스트 문구. 예: "게시하지 않았습니다: Flow에 이미 내 답이 있음", "게시하지 않았습니다: 새 글 1건".
 * 화면에 없던 변화가 여럿이면 알림 줄처럼 " · "로 잇는다.
 */
export function postStoppedToastText(stop: PostStopSnapshot): string {
  switch (stop.kind) {
    case 'already-answered':
      return '게시하지 않았습니다: Flow에 이미 내 답이 있음';
    case 'source-gone':
      return '게시하지 않았습니다: Flow에서 멘션이 사라짐';
    case 'unassigned':
      return '게시하지 않았습니다: 담당자에서 제외됨';
    case 'changed': {
      /** 이을 변화. */
      const parts = [
        stop.newMentionCount > 0 ? `새 멘션 ${stop.newMentionCount}건` : null,
        stop.newWritingCount > 0 ? `새 글 ${stop.newWritingCount}건` : null,
        stop.edited ? '원문 수정됨' : null,
        stop.goneMentionCount > 0 ? `멘션 ${stop.goneMentionCount}건 사라짐` : null,
      ].filter((part) => part !== null);
      return `게시하지 않았습니다: ${parts.join(' · ')}`;
    }
    case 'secret-evidence':
      return '게시하지 않았습니다: 비밀 파일을 근거로 든 초안';
  }
}

/** 멈춘 게시 토스트의 행동. 처리됨으로 옮겨졌으면 되돌리기, 준비됨으로 돌아왔거나 실패로 옮겨졌으면 그 묶음 보기다. */
export function postStoppedAction(stop: PostStopSnapshot): 'restore' | 'show' {
  return stop.kind === 'changed' || stop.kind === 'secret-evidence' || stop.kind === 'unassigned' ? 'show' : 'restore';
}

/**
 * 실패 사유마다 실패 화면에 보일 오류 문장. 개발자가 아닌 사람도 읽을 수 있게 쓴다.
 * 일시적 실패(구조 실패, 과부하, 네트워크 오류)는 자동으로 한 번 더 실행한 뒤에야 실패가 되므로 두 번 시도했다고 함께 적는다.
 * 화면은 `failureText`로 읽는다.
 */
const FAILURE_REASON_TEXT: Record<DraftFailureReasonSnapshot, string> = {
  cancelled: '취소함: 초안 만들기를 취소했습니다.',
  'timed-out': '에이전트가 10분 안에 끝내지 못해 멈췄습니다.',
  'invalid-output': '에이전트가 정해진 형식으로 답하지 않았습니다. 두 번 시도했습니다.',
  'empty-draft': '빈 초안: 에이전트가 초안 문장을 하나도 쓰지 않았습니다.',
  'secret-evidence': '비밀 파일을 근거로 듦: 에이전트가 비밀 파일을 근거로 들어 결과를 버렸습니다.',
  'flow-unavailable': 'Flow에서 멘션 내용을 가져오지 못했습니다.',
  'source-gone': 'Flow에서 원문을 찾을 수 없습니다. 지워졌거나 볼 권한이 없습니다.',
  'app-error': '앱 안에서 오류가 나서 초안을 만들지 못했습니다.',
  'cli-missing': '에이전트 프로그램을 찾지 못했습니다. 설정 "에이전트"에서 설치 상태를 확인하세요.',
  'cli-error': '에이전트 프로그램이 오류로 끝났습니다. 설정 "에이전트"에서 상태를 확인한 뒤 다시 시도하세요.',
  'not-logged-in': '에이전트에 로그인되어 있지 않습니다. 설정 "에이전트"에서 로그인한 뒤 다시 시도하세요.',
  overloaded: '모델이 바빠서 답하지 못했습니다. 두 번 시도했습니다.',
  network: '모델 서버에 연결하지 못했습니다. 두 번 시도했습니다.',
  'max-turns': '에이전트가 정해진 단계 수 안에 끝내지 못했습니다.',
  'agent-error': '에이전트가 오류로 끝났습니다.',
};

/** 실패 화면에 보일 오류 문장. 사유마다 정해 둔다. */
export function failureText(failure: FailureSnapshot): string {
  return FAILURE_REASON_TEXT[failure.reason];
}

/** 저장소 대기의 노란 바닥 줄 글. 굵은 첫 문장(`lead`)과 이어지는 문장(`before`, 폴더 경로, `after`)이다. 경로가 없으면 `path`는 `null`이다. */
export interface RepoWaitText {
  /** 굵게 보이는 첫 문장. */
  lead: string;
  /** 첫 문장 뒤, 경로 앞의 글. 경로가 없으면 이어지는 글 전부다. */
  before: string;
  /** 찾을 수 없는 폴더 경로들. 쉼표로 이어 코드체로 보인다. 경로가 없으면 `null`. */
  path: string | null;
  /** 경로 뒤의 글. */
  after: string;
}

/**
 * 저장소 대기의 노란 바닥 줄 글. 저장소 매핑 필요는 기다리는 건수를, 저장소 확인 필요는 찾을 수 없는 폴더 경로를 알린다.
 * 진단 바닥 줄은 건수를 "오류 n건"으로 쓰므로 이 글을 쓰지 않고 자기 글을 만든다.
 */
export function repoWaitText(repoCheck: RepoWaitSnapshot): RepoWaitText {
  if (repoCheck.kind === 'unmapped') {
    return { lead: '이 프로젝트에 연결한 저장소가 없습니다.', before: `매핑하면 기다리는 멘션 ${repoCheck.waitingCount}건의 초안을 만듭니다.`, path: null, after: '' };
  }
  return { lead: '연결한 저장소 폴더를 찾을 수 없습니다.', before: '', path: repoCheck.paths.join(', '), after: '폴더가 돌아오거나 매핑을 고치면 이어 갑니다.' };
}

/** 저장소 대기의 주 버튼 이름. 매핑이 없으면 만들고, 있으면 고친다. */
export function repoWaitMainButton(repoCheck: RepoCheckSnapshot): string {
  return repoCheck.kind === 'unmapped' ? '저장소 매핑하기' : '매핑 고치기';
}

/** 저장소가 정해지지 않은 초안의 저장소 영역 글. */
export const NO_DETERMINED_REPOSITORY_NOTE = '정해진 저장소가 없습니다.';

/** 연결 버튼 문구. 저장소 매핑이 이미 있으면(같은 구성이어도) "매핑을 이 구성으로 바꾸기"다. */
export function linkButtonText(mapping: MappingMatchSnapshot): string {
  return mapping === 'unmapped' ? '이 Flow 프로젝트에 연결' : '매핑을 이 구성으로 바꾸기';
}

/** 연결 버튼을 끈 까닭. 이미 이 구성이 저장소 매핑이다. */
export const LINKED_NOTE = '이 Flow 프로젝트의 저장소 매핑이 이 구성입니다.';

/** 저장소 선택 창의 후보 무리 머리말. */
export const REPO_CHOICE_GROUP_LABELS: Record<RepoChoiceGroupSnapshot, string> = {
  current: '지금 쓰는 저장소',
  mapping: '다른 매핑에 쓰인 저장소',
  added: '직접 고른 폴더',
};

/** 걸린 시간을 보인다. 1분이 넘으면 "2분 14초", 넘지 않으면 "45초"다. */
export function formatDuration(durationMs: number): string {
  /** 반올림한 초. */
  const totalSeconds = Math.round(durationMs / 1000);
  /** 분과 남은 초. */
  const [minutes, seconds] = [Math.floor(totalSeconds / 60), totalSeconds % 60];
  if (minutes === 0) return `${seconds}초`;
  return seconds === 0 ? `${minutes}분` : `${minutes}분 ${seconds}초`;
}

/** 과거 기록에 남은 폐지된 저장소 선택 실행의 이름. 실행 줄 맨 앞에 붙는다. */
export const RETIRED_SELECTION_RUN_TEXT = '저장소 선택(폐지됨)';

/** 상세 머리의 실행 줄. "Claude Code · 2분 14초 · 맥락 일부 생략"이고, 과거의 저장소 선택 실행은 맨 앞에 "저장소 선택(폐지됨)"이 붙는다. */
export function runLineText(run: RunLineSnapshot): string {
  return [
    ...(run.kind === 'selection' ? [RETIRED_SELECTION_RUN_TEXT] : []),
    AGENT_INFO[run.agent].name,
    formatDuration(run.durationMs),
    ...(run.contextOmitted ? ['맥락 일부 생략'] : []),
  ].join(' · ');
}

/** 근거 번호를 원문자(①②…)로 보인다. ⑳을 넘으면 괄호 숫자다. */
export function circledNumber(id: number): string {
  return id >= 1 && id <= 20 ? String.fromCharCode(0x2460 + id - 1) : `(${id})`;
}

/** 근거의 위치. "저장소 이름 · 파일 이름 · 88번째 줄"이고, 여러 줄이면 "10–14번째 줄"이다. */
export function evidenceLocation({ repositoryName, path, startLine, endLine }: EvidenceSnapshot): string {
  /** 경로의 마지막 조각(파일 이름). */
  const fileName = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  /** 줄 범위. */
  const lines = startLine === endLine ? `${startLine}번째 줄` : `${startLine}–${endLine}번째 줄`;
  return `${repositoryName} · ${fileName} · ${lines}`;
}

/** 생성 중 묶음의 진행 한 줄. 실행 중이면 마지막 진행 단계, 기다리면 차례를 기다린다는 말이다. */
export function generationStepText(generation: GenerationSnapshot): string {
  return generation.status === 'running' ? generation.step : '차례를 기다리는 중';
}

/** 글자 수 표기. 예: 4,120 */
const COUNT_FORMAT = new Intl.NumberFormat('ko-KR');

/**
 * 게시 본문의 글자 수. 받는 사람 표기와 공백의 길이(`prefixLength`)에 앞뒤 공백을 뗀 편집기 텍스트의 길이를 더한다.
 * main이 게시 본문을 만드는 규칙과 같고, `String.length`로 센다.
 */
export function postBodyLength(prefixLength: number, editorText: string): number {
  return prefixLength + editorText.trim().length;
}

/** 편집기 아래의 글자 수 줄. 상한을 넘으면 Flow 댓글 길이 제한 안내다. */
export function postBodyLengthText(length: number): { text: string; over: boolean } {
  /** 글자 수와 상한. */
  const count = `${COUNT_FORMAT.format(length)} / ${COUNT_FORMAT.format(POST_BODY_CHAR_LIMIT)}`;
  return length > POST_BODY_CHAR_LIMIT
    ? { text: `Flow 댓글 길이 제한을 넘었습니다 (${count})`, over: true }
    : { text: `글자 수 ${count}`, over: false };
}
