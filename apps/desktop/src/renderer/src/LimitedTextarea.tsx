import { useState, type ChangeEvent, type ClipboardEvent } from 'react';
import { REGENERATION_TEXT_MAX_LENGTH } from '../../shared/ipc';

/** 길이를 제한한 입력 칸에 넘기는 값. */
interface LimitedTextareaProps {
  /** 입력 칸의 ID. 바깥의 `label`이 가리킬 때 준다. */
  id?: string;
  /** 바깥에 `label`이 없을 때의 이름. */
  label?: string;
  /** 쓰고 있는 글. */
  text: string;
  /** 빈 칸에 보일 예. */
  placeholder?: string;
  /** 글이 바뀌었다. */
  onChange: (text: string) => void;
}

/** 글자 수를 천 단위로 끊어 적는다. */
const formatCount = (count: number): string => count.toLocaleString('ko-KR');

/** 붙여 넣은 글이 한도를 넘어 뒷부분이 빠지는지 본다. 고른 글은 붙여 넣은 글로 바뀌므로 빼고 센다. */
export function isPasteCut(field: Pick<HTMLTextAreaElement, 'value' | 'selectionStart' | 'selectionEnd'>, pasted: string): boolean {
  /** 붙여 넣을 때 바뀌지 않고 남는 글자 수. */
  const kept = field.value.length - (field.selectionEnd - field.selectionStart);
  // 입력 칸은 Windows의 줄바꿈(\r\n)도 한 글자로 넣는다.
  return kept + pasted.replace(/\r\n/g, '\n').length > REGENERATION_TEXT_MAX_LENGTH;
}

/** 입력 칸 아래 줄에 넘기는 값. */
interface TextLimitLineProps {
  /** 지금 글자 수. */
  length: number;
  /** 붙여 넣은 글의 뒷부분이 빠졌는지 여부. */
  cut: boolean;
}

/** 입력 칸 아래 줄. 오른쪽에 글자 수를 늘 보이고, 붙여 넣은 글이 잘렸으면 왼쪽에 알린다. */
export function TextLimitLine({ length, cut }: TextLimitLineProps) {
  /** 한도. */
  const limit = formatCount(REGENERATION_TEXT_MAX_LENGTH);
  return (
    <div className="text-limit small">
      <span className="warning-text" role="status">
        {cut && `${limit}자까지만 들어가서 뒷부분이 빠졌습니다.`}
      </span>
      <span className="text-count muted">
        {formatCount(length)} / {limit}
      </span>
    </div>
  );
}

/** 지시와 고친 요구를 쓰는 입력 칸. main이 받는 길이까지만 들어가고, 긴 글을 붙여 넣어 뒷부분이 빠지면 칸 아래에 알린다. */
export function LimitedTextarea({ id, label, text, placeholder, onChange }: LimitedTextareaProps) {
  /** 붙여 넣은 글의 뒷부분이 빠졌는지 여부. */
  const [cut, setCut] = useState(false);
  /** 글을 붙여 넣는다. 자르는 일은 `maxLength`가 한다. */
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => setCut(isPasteCut(event.currentTarget, event.clipboardData.getData('text/plain')));
  /** 글이 바뀌었다. 한도 아래로 줄였으면 빠졌다는 안내를 거둔다. */
  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    if (event.target.value.length < REGENERATION_TEXT_MAX_LENGTH) setCut(false);
    onChange(event.target.value);
  };

  return (
    <>
      <textarea
        id={id}
        className="text-input regen-input"
        aria-label={label}
        value={text}
        placeholder={placeholder}
        maxLength={REGENERATION_TEXT_MAX_LENGTH}
        autoFocus
        onPaste={handlePaste}
        onChange={handleChange}
      />
      <TextLimitLine length={text.length} cut={cut} />
    </>
  );
}
