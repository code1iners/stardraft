import { useEffect, useRef } from 'react';

/** 한 번 더 묻는 줄에 넘기는 값. */
interface InlineConfirmProps {
  /** 하면 무엇을 잃는지 알리는 문장. */
  message: string;
  /** 위험한 동작 버튼의 이름. 동사로 쓴다. */
  confirmLabel: string;
  /** 하지 않고 돌아가는 버튼의 이름. */
  cancelLabel: string;
  /** 위험한 동작을 한다. */
  onConfirm: () => void;
  /** 하지 않고 돌아간다. */
  onCancel: () => void;
}

/**
 * 되돌리기 어려운 동작을 하기 전에 같은 자리에서 한 번 더 묻는 줄. 모달을 겹치지 않으려고 창 안에 펼친다.
 * 프로젝트 모달의 [등록 해제] 확인을 본떠, 잃는 것을 경고 글로 알리고 위험한 동작은 빨간 테두리 버튼으로 둔다.
 * 실수로 Enter를 연달아 눌러도 바로 하지 않게, 펼칠 때 초점은 돌아가는 버튼에 준다.
 */
export function InlineConfirm({ message, confirmLabel, cancelLabel, onConfirm, onCancel }: InlineConfirmProps) {
  /** 처음 초점을 줄 돌아가는 버튼. */
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(function focusCancelOnOpen() {
    cancelRef.current?.focus();
  }, []);

  return (
    <div className="inline-confirm">
      <p className="field-error" role="alert">
        {message}
      </p>
      <div className="row">
        <button type="button" className="btn sm danger" onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button ref={cancelRef} type="button" className="btn sm" onClick={onCancel}>
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
