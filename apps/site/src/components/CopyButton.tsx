import { useEffect, useState } from 'react';

/** 복사 결과를 버튼 글에 보여 주는 시간(ms). */
const FEEDBACK_MS = 2000;

/** 마지막 복사 결과. */
type CopyResult = 'idle' | 'copied' | 'failed';

/** 복사 버튼이 받는 것. */
type Props = {
  /** 복사할 글. */
  text: string;
  /** 버튼 글. */
  label?: string;
  /** 버튼 모양. `link`는 글 사이에 넣는 링크 모양, `small`은 표·경로 옆의 작은 버튼, `primary`는 대표 버튼. */
  look?: 'link' | 'small' | 'primary';
};

/**
 * 누르면 글을 클립보드에 복사하고 결과를 보여 주는 버튼.
 * 복사했다는 말은 잠깐만 보이고, 복사하지 못했다는 말은 직접 복사할 때까지 볼 수 있게 다시 누를 때까지 둔다.
 */
export function CopyButton({ text, label = '복사', look = 'small' }: Props) {
  /** 마지막 복사 결과. 복사했으면 잠시 뒤 idle로 돌아간다. */
  const [result, setResult] = useState<CopyResult>('idle');

  useEffect(
    function resetFeedbackLater() {
      if (result !== 'copied') return;
      const timer = setTimeout(() => setResult('idle'), FEEDBACK_MS);
      return () => clearTimeout(timer);
    },
    [result],
  );

  /** 클립보드에 쓴다. 권한이 없거나 보안 맥락이 아니면 실패를 보인다. */
  const handleClick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('failed');
    }
  };

  /** 모양별 class. */
  const className = look === 'link' ? 'link' : look === 'primary' ? 'btn primary lg' : 'btn sm';
  return (
    <button type="button" className={className} onClick={handleClick}>
      {result === 'copied' ? '복사했습니다' : result === 'failed' ? '직접 선택해 복사하세요' : label}
    </button>
  );
}
