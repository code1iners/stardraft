import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

/** 모달 안에서 초점을 받을 수 있는 요소. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * 모달이 떠 있는 동안 키보드 초점을 모달 안에 둔다.
 * 열 때 `initialRef`(없으면 모달 안 첫 컨트롤)에 초점을 주고, 모달 바깥을 inert로 막는다. 닫을 때 막은 것을 풀고 열기 전 초점 자리로 돌려준다.
 * 모달은 앱 트리 안에 그려지므로, 모달에서 body까지 올라가며 단계마다 형제 요소를 막으면 모달 밖 전부가 막힌다.
 */
function useModalFocus(modalRef: RefObject<HTMLElement | null>, initialRef?: RefObject<HTMLElement | null>): void {
  useEffect(
    function holdFocusInModal() {
      /** 초점을 가둘 모달 상자. */
      const modal = modalRef.current;
      if (!modal) return;
      /** 모달을 열기 전 초점이 있던 요소. 닫을 때 돌려준다. */
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      /** 이 훅이 inert로 막은 요소. 이미 막혀 있던 요소는 남이 관리하므로 건드리지 않는다. */
      const blocked: HTMLElement[] = [];
      // 1. 모달에서 body 바로 아래까지 한 단계씩 올라가며, 단계마다 자기를 뺀 형제 요소를 inert로 막는다.
      for (let node: HTMLElement | null = modal; node && node !== document.body; node = node.parentElement) {
        for (const sibling of Array.from(node.parentElement?.children ?? [])) {
          if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
            sibling.inert = true;
            blocked.push(sibling);
          }
        }
      }
      // 2. 정한 요소, 첫 컨트롤, 모달 상자 순으로 처음 있는 것에 초점을 준다.
      (initialRef?.current ?? modal.querySelector<HTMLElement>(FOCUSABLE) ?? modal).focus();
      // 3. 닫히면 막은 것만 풀고 열기 전 초점 자리로 돌려준다. 그 요소가 그사이 사라졌으면 돌려주지 않는다.
      return () => {
        for (const element of blocked) element.inert = false;
        if (opener?.isConnected) opener.focus();
      };
    },
    [modalRef, initialRef],
  );
}

/** 모달 틀에 넘기는 값. */
interface ModalDialogProps {
  /** `modal` 옆에 붙일 클래스. 없으면 기본 모달 모양이다. */
  className?: string;
  /** 대화상자 역할. 되돌릴 수 없는 결정을 묻는 모달은 `alertdialog`다. */
  role?: 'dialog' | 'alertdialog';
  /** 제목 요소의 id. */
  labelledBy: string;
  /** 본문 요소의 id. 없으면 두지 않는다. */
  describedBy?: string;
  /** Esc를 쳤다. 모달의 취소 버튼과 같은 일을 한다. */
  onClose: () => void;
  /** 열 때 초점을 줄 요소. 없으면 모달 안 첫 컨트롤이다. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** 모달 내용. */
  children: ReactNode;
}

/**
 * 화면 가운데에 뜨는 모달의 틀. 배경을 어둡게 덮고, 떠 있는 동안 초점을 안에 두고 바깥을 막으며, 닫히면 초점을 돌려준다.
 * 초점이 늘 모달 안에 있으므로 Esc가 언제나 `onClose`에 닿는다.
 */
export function ModalDialog({ className, role = 'dialog', labelledBy, describedBy, onClose, initialFocusRef, children }: ModalDialogProps) {
  /** 모달 상자. */
  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocus(modalRef, initialFocusRef);

  /** Esc는 모달을 닫는다. */
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') onClose();
  };

  return (
    <div className="modal-backdrop">
      <div
        ref={modalRef}
        tabIndex={-1}
        className={className ? `modal ${className}` : 'modal'}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        onKeyDown={handleKeyDown}
      >
        {children}
      </div>
    </div>
  );
}
