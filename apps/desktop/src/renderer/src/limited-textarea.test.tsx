import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { REGENERATION_TEXT_MAX_LENGTH } from '../../shared/ipc';
import { isPasteCut, LimitedTextarea, TextLimitLine } from './LimitedTextarea';

/** 커서가 글 끝에 있고 고른 글이 없는 칸. */
const field = (value: string, selectionStart = value.length, selectionEnd = value.length) => ({ value, selectionStart, selectionEnd });

describe('길이를 제한한 입력 칸', () => {
  it('붙여 넣은 뒤의 길이가 한도를 넘을 때만 잘린 것으로 본다', () => {
    expect(isPasteCut(field(''), '가'.repeat(REGENERATION_TEXT_MAX_LENGTH))).toBe(false);
    expect(isPasteCut(field(''), '가'.repeat(REGENERATION_TEXT_MAX_LENGTH + 1))).toBe(true);
    expect(isPasteCut(field('나'), '가'.repeat(REGENERATION_TEXT_MAX_LENGTH))).toBe(true);
  });

  it('고른 글은 붙여 넣은 글로 바뀌므로 빼고 세고, Windows의 줄바꿈은 한 글자로 센다', () => {
    expect(isPasteCut(field('나'.repeat(10), 0, 10), '가'.repeat(REGENERATION_TEXT_MAX_LENGTH))).toBe(false);
    expect(isPasteCut(field(''), '\r\n'.repeat(REGENERATION_TEXT_MAX_LENGTH))).toBe(false);
  });

  it('글자 수를 늘 보이고, 잘렸을 때만 뒷부분이 빠졌다고 알린다', () => {
    /** 잘리지 않은 칸. */
    const plain = renderToStaticMarkup(<LimitedTextarea text="더 짧게" onChange={() => {}} />);
    expect(plain).toContain('4 / 2,000');
    expect(plain).not.toContain('뒷부분이 빠졌습니다');
    expect(plain).toContain(`maxLength="${REGENERATION_TEXT_MAX_LENGTH}"`);
    expect(renderToStaticMarkup(<TextLimitLine length={REGENERATION_TEXT_MAX_LENGTH} cut />)).toMatch(
      /role="status">2,000자까지만 들어가서 뒷부분이 빠졌습니다\.<\/span>.*2,000 \/ 2,000/,
    );
  });
});
