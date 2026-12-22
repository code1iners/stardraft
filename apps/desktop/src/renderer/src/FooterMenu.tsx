import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { menuKeyAction } from './PopoverMenu';

/** 바닥 줄 메뉴에 넘기는 값. */
interface FooterMenuProps {
  /** 메뉴를 여는 버튼의 글. */
  label: string;
  /** 메뉴 항목. `role="menuitem"` 버튼이고, 고른 뒤 메뉴를 닫는 일은 항목이 한다. */
  children: ReactNode;
}

/** 바닥 줄 위로 펼치는 메뉴. 고르지 않고도 바깥을 누르거나 Esc를 누르면 닫히고, 키는 작은 창 ⋯ 메뉴와 같게 듣는다. */
export function FooterMenu({ label, children }: FooterMenuProps) {
  /** 메뉴 전체. 바깥을 눌렀는지 가린다. */
  const rootRef = useRef<HTMLDetailsElement>(null);
  /** 메뉴를 여는 버튼. 닫을 때 포커스가 돌아온다. */
  const triggerRef = useRef<HTMLElement>(null);

  useEffect(function closeOnOutsidePress() {
    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current?.open && event.target instanceof Node && !rootRef.current.contains(event.target)) rootRef.current.open = false;
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, []);

  /** 열린 메뉴의 키 조작. */
  const handleKeyDown = (event: KeyboardEvent<HTMLDetailsElement>) => {
    /** 키를 누른 메뉴. */
    const menu = event.currentTarget;
    if (!menu.open) return;
    /** 메뉴 항목. 보이는 순서다. */
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    /** 누른 키가 하는 일. */
    const action = menuKeyAction(
      event.key,
      items.findIndex((item) => item === document.activeElement),
      items.map((item) => !item.disabled),
    );
    if (!action) return;
    // Esc가 창의 닫기까지 번지지 않게 한다.
    event.stopPropagation();
    if (action.kind === 'focus') {
      event.preventDefault();
      items[action.index]?.focus();
      return;
    }
    // 닫으면 포커스를 가진 항목이 사라지므로 여는 버튼으로 옮긴다. Tab은 막지 않아 거기서 다음 버튼으로 간다.
    if (action.restoreFocus) event.preventDefault();
    menu.open = false;
    triggerRef.current?.focus();
  };

  return (
    <details className="menu" ref={rootRef} onKeyDown={handleKeyDown}>
      <summary className="btn" ref={triggerRef}>
        {label}
      </summary>
      <div className="menu-list" role="menu">
        {children}
      </div>
    </details>
  );
}
