import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** 렌더러가 불러오는 앱 스타일시트. 선택자에 섞이지 않게 주석은 지운다. */
const appCss = readFileSync(fileURLToPath(new URL('../src/renderer/src/styles.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** `@media (prefers-reduced-motion: reduce)` 블록들의 안쪽 글. */
function reducedMotionBlocks(css: string): string[] {
  const blocks: string[] = [];
  for (const match of css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{/g)) {
    // 여는 괄호 다음부터 짝이 맞는 닫는 괄호까지 센다.
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < css.length) {
      if (css[end] === '{') depth += 1;
      if (css[end] === '}') depth -= 1;
      end += 1;
    }
    blocks.push(css.slice(match.index + match[0].length, end - 1));
  }
  return blocks;
}

/** 선택자 목록에 `selector`가 그대로 있는 규칙들의 본문. 미디어 블록 안의 규칙도 함께 나온다. */
function ruleBodies(css: string, selector: string): string[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some((part) => part.trim() === selector))
    .map(([, , body]) => body!);
}

// 빌드한 앱의 CSP는 `style-src 'self'`라 loading-dev `Loop`가 넣는 인라인 <style>이 막힌다.
// 그래서 그 규칙을 같은 값으로 앱 스타일시트에 둔다. 클래스 이름은 목록 줄 시험(sentry-section.test.tsx)이 마크업에서 확인한다.
describe('"재현 켬" 스피너(loading-dev `Loop`)의 앱 스타일시트 규칙', () => {
  it('그림 크기는 `--ld-size` 변수에서 받는다', () => {
    const sized = ruleBodies(appCss, '.ld-loop').some(
      (body) => /width:\s*var\(--ld-size\b/.test(body) && /height:\s*var\(--ld-size\b/.test(body),
    );

    expect(sized).toBe(true);
  });

  it('도는 선은 무한 반복 애니메이션이고, 그 이름의 키프레임이 있다', () => {
    const spin = ruleBodies(appCss, '.ld-loop-spin')
      .map((body) => /animation:\s*([\w-]+)[^;]*\binfinite\b/.exec(body))
      .find((match) => match !== null);

    expect(spin).toBeDefined();
    expect(appCss).toMatch(new RegExp(`@keyframes ${spin![1]!} \\{`));
  });

  it('움직임 줄이기가 켜져 있으면 그림 안의 애니메이션을 끈다', () => {
    const stopped = reducedMotionBlocks(appCss).some((block) => ruleBodies(block, '.ld-loop *').some((body) => /animation:\s*none/.test(body)));

    expect(stopped).toBe(true);
  });
});
