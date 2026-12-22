import { useEffect } from 'react';

/**
 * 칸을 벗어날 때 저장하는 입력을 창이 닫힐 때도 저장한다. 글을 치던 채로 창을 닫으면 칸을 벗어나는 이벤트가 오지 않기 때문이다.
 * `save`는 바뀐 것이 없으면 아무것도 보내지 않아야 한다.
 */
export function useSaveOnWindowClose(save: () => void): void {
  useEffect(
    function saveWhenWindowCloses() {
      window.addEventListener('pagehide', save);
      return () => window.removeEventListener('pagehide', save);
    },
    [save],
  );
}
