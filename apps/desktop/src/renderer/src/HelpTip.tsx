import { useId, useState, type ReactNode } from 'react';

/** 툴팁 단추에 넘기는 값. */
interface HelpTipProps {
  /** 무엇의 설명인지. 단추의 이름 "<이름> 설명"에 쓴다. `label`이 있으면 쓰지 않는다. */
  name?: string;
  /** 펼칠 설명. */
  text: string;
  /** 단추 안에 넣을 내용. 없으면 물음표다. */
  children?: ReactNode;
  /** 단추의 이름을 "<이름> 설명" 대신 이 값으로 바꾼다. 물음표가 아닌 내용을 넣을 때 쓴다. */
  label?: string;
}

/**
 * 이름 옆 단추와 그 아래로 펼치는 설명. 단추는 기본이 물음표이고, `children`으로 다른 내용을 넣을 수 있다. 마우스를 올리거나 초점을 주면 보이고, 누르면 펼친 채로 둔다.
 * 설명은 늘 DOM에 두어 단추의 `aria-describedby`로 읽힌다.
 */
export function HelpTip({ name, text, children, label }: HelpTipProps) {
  /** 눌러서 펼쳐 두었는지 여부. */
  const [open, setOpen] = useState(false);
  /** 설명의 id. */
  const bodyId = useId();

  return (
    <span className="help-tip" data-open={open}>
      <button
        type="button"
        className={children === undefined ? 'help-tip-button' : 'help-tip-button help-tip-button-custom'}
        aria-label={label ?? `${name ?? ''} 설명`}
        aria-describedby={bodyId}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        onBlur={() => setOpen(false)}
      >
        {children ?? '?'}
      </button>
      <span className="help-tip-body" role="tooltip" id={bodyId}>
        {text}
      </span>
    </span>
  );
}
