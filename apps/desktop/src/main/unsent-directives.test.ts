import { expect, it } from 'vitest';
import { UnsentDirectiveStore } from './unsent-directives';

it('쓰던 지시를 묶음과 진단마다 따로 기억하고, 빈 글이 오면 잊는다', () => {
  /** 시험할 보관소. */
  const store = new UnsentDirectiveStore();
  store.keep('bundle', 3, '더 짧게');
  store.keep('diagnosis', 3, '캐시를 의심해 줘');

  expect(store.state()).toEqual({ bundle: { 3: '더 짧게' }, diagnosis: { 3: '캐시를 의심해 줘' } });
  store.keep('bundle', 3, '');
  expect(store.state()).toEqual({ bundle: {}, diagnosis: { 3: '캐시를 의심해 줘' } });
});
