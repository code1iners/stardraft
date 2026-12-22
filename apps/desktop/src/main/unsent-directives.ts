import type { UnsentDirectives, UnsentDirectiveTarget } from '../shared/ipc';

/**
 * 다시 만들기·다시 진단에 덧붙이려고 쓰다가 보내지 않은 지시. 작은 창은 바깥을 누르면 닫히며 없어지므로 main에 두고,
 * 디스크에는 남기지 않아 앱이 켜져 있는 동안만 기억한다.
 */
export class UnsentDirectiveStore {
  /** 묶음과 진단마다 쓰던 지시. */
  private readonly texts: UnsentDirectives = { bundle: {}, diagnosis: {} };

  /** 쓰던 지시 전부. */
  state(): UnsentDirectives {
    return structuredClone(this.texts);
  }

  /** 쓰던 지시를 기억한다. 빈 글이면 잊는다. */
  keep(target: UnsentDirectiveTarget, id: number, text: string): void {
    if (text === '') delete this.texts[target][id];
    else this.texts[target][id] = text;
  }
}
