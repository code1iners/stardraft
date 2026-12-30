/** [내보내기]에 넘기는 값. */
interface ExportButtonProps {
  /** 그 항목을 내보내는 중인지 여부. 창이 아니라 main의 상태라 두 창이 같은 것을 보인다. */
  exporting: boolean;
  /** [내보내기]를 눌렀다. */
  onClick: () => void;
}

/** 초안과 진단의 바닥 줄 왼쪽 끝에 두는 [내보내기]. 내보내는 동안 꺼진 채 "내보내는 중…"으로 보인다. */
export function ExportButton({ exporting, onClick }: ExportButtonProps) {
  return (
    <button type="button" className="btn" disabled={exporting} onClick={onClick}>
      {exporting ? '내보내는 중…' : '내보내기'}
    </button>
  );
}
