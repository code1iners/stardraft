import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** 렌더러가 불러오는 앱 스타일시트. 선택자에 섞이지 않게 주석은 지운다. */
const appCss = readFileSync(fileURLToPath(new URL('../src/renderer/src/styles.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** 완료함 기록의 파일 경로 버튼이 쓰는 클래스(DiagnosisDetail.tsx의 `ExportedPath`). */
const BUTTON_CLASSES = ['btn', 'link', 'exported-path'];

/** 클래스만으로 된 규칙 가운데 이 클래스들의 요소에 이기는 `property` 값. 클래스가 많은 선택자가 이기고, 같으면 뒤에 온 규칙이 이긴다. */
function winningValue(css: string, classes: readonly string[], property: string): string | undefined {
  let winner: { weight: number; value: string } | undefined;
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const value = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`).exec(body!)?.[1]?.trim();
    if (value === undefined) continue;
    for (const selector of selectors!.split(',').map((part) => part.trim())) {
      if (!/^(\.[\w-]+)+$/.test(selector)) continue;
      const names = selector.slice(1).split('.');
      if (!names.every((name) => classes.includes(name))) continue;
      if (winner === undefined || names.length >= winner.weight) winner = { weight: names.length, value };
    }
  }
  return winner?.value;
}

describe('완료함 기록의 파일 경로 버튼 스타일', () => {
  it('긴 경로가 칸을 넘치지 않게 버튼의 줄바꿈 금지를 되돌린다', () => {
    expect(winningValue(appCss, BUTTON_CLASSES, 'white-space')).toBe('normal');
    expect(winningValue(appCss, BUTTON_CLASSES, 'overflow-wrap')).toBe('anywhere');
  });
});
