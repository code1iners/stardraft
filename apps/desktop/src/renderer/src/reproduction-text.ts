import type { ReproductionServerKind } from '../../shared/ipc';

/** 프로젝트 편집·추가 창에서 재현 허용을 체크하면 펼쳐지는 안내 상자의 "켜면 허용되는 일". */
export const ALLOWED_THINGS: readonly string[] = [
  '저장소 사본 안에서 명령을 돌리고 파일을 고칩니다. 원본은 건드리지 않습니다.',
  '인터넷에 연결합니다.',
  '에이전트에 등록해 둔 도구(MCP)를 씁니다.',
];

/** MCP 서버 연결 종류를 사용자 말로 바꾼 이름. */
export const SERVER_KIND_LABELS: Record<ReproductionServerKind, string> = {
  stdio: '내 PC에서 돌아감',
  http: '원격 주소',
  sse: '원격 주소',
  ws: '원격 주소',
  unknown: '알 수 없음',
};
