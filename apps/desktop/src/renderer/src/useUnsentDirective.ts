import { useEffect, useRef, useState } from 'react';
import type { UnsentDirectiveTarget } from '../../shared/ipc';

/** 지시 칸이 쓰는 값. */
export interface UnsentDirective {
  /** 쓰고 있는 지시. */
  text: string;
  /** 지시를 고친다. 창이 닫혀도 남도록 main에도 맡긴다. */
  change: (text: string) => void;
  /** 보냈거나 그만둔 지시를 잊는다. */
  forget: () => void;
}

/** 쓰고 있는 지시. 보내지 않고 다른 항목으로 넘어가거나 작은 창이 닫혔으면, 칸을 다시 열 때 쓰던 글을 채운다. */
export function useUnsentDirective(target: UnsentDirectiveTarget, id: number): UnsentDirective {
  /** 쓰고 있는 지시. */
  const [text, setText] = useState('');
  /** 칸을 연 뒤 사용자가 글을 고쳤는지 여부. 늦게 온 옛 글이 새로 친 글을 덮지 않게 한다. */
  const typedRef = useRef(false);
  /** 지시를 main에 맡긴다. 빈 글이면 main이 잊는다. */
  const keep = (next: string) => void window.stardraft.send({ type: 'keep-unsent-directive', target, id, text: next });

  useEffect(
    function restoreUnsentText() {
      /** 칸을 닫은 뒤 늦게 온 답을 버린다. */
      let active = true;
      void window.stardraft.getSnapshot().then(({ unsentDirectives }) => {
        if (active && !typedRef.current) setText(unsentDirectives[target][id] ?? '');
      });
      return () => {
        active = false;
      };
    },
    [target, id],
  );

  /** 지시를 고친다. */
  const change = (next: string) => {
    typedRef.current = true;
    setText(next);
    keep(next);
  };
  return { text, change, forget: () => keep('') };
}
