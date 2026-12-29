import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import type {
  BundleSnapshot,
  BundleStatusSnapshot,
  DraftSnapshot,
  FailureSnapshot,
  GenerationSnapshot,
  RepoWaitSnapshot,
  ReviewSection,
  ReviewSnapshot,
  ReviewWindow,
  TextPartSnapshot,
  ThreadEntrySnapshot,
  WritingChangeSnapshot,
} from '../../shared/ipc';
import { LimitedTextarea } from './LimitedTextarea';
import {
  ANSWERED_NOTICE,
  assignmentSourceText,
  BUNDLE_PLACE_LABELS,
  statusTagOf,
  circledNumber,
  countdownToastText,
  evidenceLocation,
  failureText,
  formatTime,
  generationStepText,
  LINKED_NOTE,
  linkButtonText,
  MENTION_PLACE_LABELS,
  noticeText,
  postBodyLength,
  postBodyLengthText,
  POST_CHECKING_TEXT,
  POST_FAILURE_TEXT,
  postFailedToastText,
  postStoppedAction,
  postStoppedToastText,
  postLine,
  postingFooterText,
  processedNote,
  QUIT_DURING_COUNTDOWN_TEXT,
  UNASSIGNED_TEXT,
  NO_DETERMINED_REPOSITORY_NOTE,
  repoWaitMainButton,
  repoWaitText,
  runLineText,
  senderLine,
  WRITING_CHANGE_LABELS,
} from './review-text';
import { exportToastText } from './diagnosis-text';
import { ExportButton } from './ExportButton';
import { FooterMenu } from './FooterMenu';
import { useUnsentDirective } from './useUnsentDirective';
import { useSecondsLeft, type ExportToastState, type FailedToastState, type QueueItem, type StoppedToastState, type ToastKind, type UndoToastState } from './useReview';

/** 문체 검사에 걸린 문장과 근거 설명 옆에 작게 붙이는 말. */
const DEVELOPER_TERMS_NOTE = '개발자 용어가 있을 수 있음';

/** 상태 태그에 넘기는 값. */
interface StatusTagProps {
  /** 묶음 상태. */
  status: BundleStatusSnapshot;
  /** 저장소 대기의 사유. 저장소 매핑 필요와 저장소 확인 필요를 가른다. */
  repoCheck?: RepoWaitSnapshot | null;
}

/** 묶음 상태 태그. */
export function StatusTag({ status, repoCheck = null }: StatusTagProps) {
  /** 태그 이름과 색. */
  const tag = statusTagOf(status, repoCheck);
  return <span className={`tag ${tag.className}`}>{tag.label}</span>;
}

/** 묶음 하나를 그리는 화면에 넘기는 값. */
interface BundleProps {
  /** 그릴 묶음. */
  bundle: BundleSnapshot;
}

/** 수동 요청 묶음에 상태 태그와 함께 붙이는 "수동 요청" 표시. 최근 멘션 확인으로 만든 묶음이 아니면 그리지 않는다. */
export function ManualTag({ bundle }: BundleProps) {
  if (!bundle.manual) return null;
  return <span className="tag manual">수동 요청</span>;
}

/** "Flow에서 열기". 열 주소가 없으면 보이지 않는다. 주소는 main이 정한다. */
export function OpenInFlowButton({ bundle }: BundleProps) {
  /** 묶음의 게시물을 Flow에서 연다. */
  const handleOpen = () => {
    void window.stardraft.send({ type: 'open-bundle-in-flow', bundleId: bundle.id });
  };

  if (!bundle.canOpenInFlow) return null;
  return (
    <button type="button" className="btn link" onClick={handleOpen}>
      Flow에서 열기
    </button>
  );
}

/** 상세 머리의 실행 줄. "Claude Code · 2분 14초 · 맥락 일부 생략"이다. 보일 실행이 없으면 그리지 않는다. */
export function RunLine({ bundle }: BundleProps) {
  if (!bundle.run) return null;
  return <p className="run-line">{runLineText(bundle.run)}</p>;
}

/**
 * 상세 머리에 더하는 게시 상태 한 줄. 게시 실패면 쉬운 말 사유, 게시 요청을 보내고 결과를 기다리면 "게시 결과 확인 중",
 * 카운트다운 중에 앱이 꺼져 준비됨으로 돌아왔으면 "앱이 꺼져서 게시하지 않았습니다", 검토 중 담당자에서 제외됐으면 게시할 수 없다는 줄이다.
 * 모두 아니면 그리지 않는다. 담당 해제로 처리됨이 된 묶음은 바닥 줄 안내가 알리고, 이미 게시한 묶음에는 알릴 일이 아니다.
 */
export function PostStatusLine({ bundle }: BundleProps) {
  // 게시 실패 묶음도 담당 해제로 막혔으면 [다시 게시]가 꺼진 까닭을 먼저 보인다.
  if (bundle.assignment?.blockedByUnassignment && bundle.group !== 'posted' && bundle.group !== 'processed') return <p className="post-status-line warning">{UNASSIGNED_TEXT}</p>;
  if (bundle.postFailure) return <p className="post-status-line failure">{POST_FAILURE_TEXT[bundle.postFailure]}</p>;
  if (bundle.posting?.phase === 'sending') return <p className="post-status-line">{POST_CHECKING_TEXT}</p>;
  if (bundle.quitDuringCountdown) return <p className="post-status-line warning">{QUIT_DURING_COUNTDOWN_TEXT}</p>;
  return null;
}

/** 작은 창 상세 머리. 첫 줄은 송신자·멘션 자리·시각, 둘째 줄은 게시물과 "Flow에서 열기", 셋째 줄은 실행 줄이고, 게시 상태가 있으면 한 줄을 더한다. */
export function BundleMeta({ bundle }: BundleProps) {
  return (
    <div className="bundle-meta">
      <p className="review-meta">
        <strong>{senderLine(bundle.senderNames)}</strong>
        <span>{bundle.assignment ? assignmentSourceText(bundle) : BUNDLE_PLACE_LABELS[bundle.place]}</span>
        <span>{formatTime(bundle.lastMentionAt)}</span>
      </p>
      {bundle.assignment?.assignedAtEstimated && bundle.assignment.assignedAt !== undefined && (
        <p className="review-meta small muted">
          <span>배정 시각 {formatTime(bundle.assignment.assignedAt)}</span>
          <span className="tag manual">추정</span>
        </p>
      )}
      <p className="post-line">
        <span>{postLine(bundle)}</span>
        <OpenInFlowButton bundle={bundle} />
      </p>
      <RunLine bundle={bundle} />
      <PostStatusLine bundle={bundle} />
    </div>
  );
}

/** 접고 펴는 영역에 넘기는 값. */
interface ReviewSectionBlockProps {
  /** 영역이 있는 창. 펼침 상태는 창마다 따로 기억한다. */
  windowKind: ReviewWindow;
  /** 영역. */
  section: ReviewSection;
  /** 펼쳐져 있는지 여부. */
  open: boolean;
  /** 머리 제목. */
  title: string;
  /** 머리 제목 옆에 작게 붙이는 말. */
  detail?: string;
  /** 머리 오른쪽에 두는 버튼. 접고 펴는 버튼 밖에 있어 누르면 그 일만 한다. */
  action?: ReactNode;
  /** 펼쳤을 때 보일 내용. */
  children: ReactNode;
}

/** 머리를 눌러 접고 펴는 상세 영역. 펼침 상태는 main이 창마다 기억한다. */
function ReviewSectionBlock({ windowKind, section, open, title, detail, action, children }: ReviewSectionBlockProps) {
  /** 영역을 접거나 편다. */
  const handleToggle = () => {
    void window.stardraft.send({ type: 'set-review-section', window: windowKind, section, open: !open });
  };

  return (
    <section className="review-section">
      <div className="section-head">
        <button type="button" className="section-toggle" aria-expanded={open} onClick={handleToggle}>
          <span className="section-chevron" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          <span>{title}</span>
          {detail && <span className="section-detail">{detail}</span>}
        </button>
        {action}
      </div>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

/** 글 조각에 넘기는 값. */
interface PartsTextProps {
  /** 글 조각. */
  parts: TextPartSnapshot[];
}

/** Flow 글. 멘션 표기(`@이름`)는 강조하고, HTML이 아니라 글자로 그린다. */
function PartsText({ parts }: PartsTextProps) {
  return (
    <p className="mention-text">
      {parts.map((part, index) => (
        <span key={index} className={part.mention ? 'mention-at' : undefined}>
          {part.text}
        </span>
      ))}
    </p>
  );
}

/** 초안을 만든 뒤 바뀐 글에 붙이는 태그에 넘기는 값. */
interface ChangeTagProps {
  /** 바뀐 것. 바뀌지 않았으면 `null`이고 태그를 그리지 않는다. */
  change: WritingChangeSnapshot | null;
}

/** 초안을 만든 뒤 새로 달린 글의 "새 글", 수정된 글의 "수정됨" 태그. */
function ChangeTag({ change }: ChangeTagProps) {
  if (!change) return null;
  return <span className="tag warn">{WRITING_CHANGE_LABELS[change]}</span>;
}

/**
 * 원문 영역 내용. 묶인 멘션 전부를 시간순으로 보이고, 수정된 멘션에는 "수정됨"을 붙인다.
 * 초안을 만든 뒤 새로 달린 글은 멘션 뒤에 "새 글"로 보인다. 담당 업무 초안은 업무 본문을 보이고, 합쳐진 본문 멘션은 같은 글이라 다시 보이지 않는다.
 */
function MentionList({ bundle }: BundleProps) {
  /** 초안을 만든 뒤 새로 달린 글. */
  const newEntries = bundle.thread.filter((entry) => entry.change === 'new');
  return (
    <ol className="mention-list">
      {bundle.assignment && <li className="mention-item"><PartsText parts={bundle.assignment.text} /></li>}
      {!bundle.assignment && bundle.mentions.map((mention, index) => (
        <li key={index} className="mention-item">
          <div className="mention-meta">
            <strong>{mention.senderName || '이름 없음'}</strong>
            <span>{MENTION_PLACE_LABELS[mention.place]}</span>
            <span>{formatTime(mention.at)}</span>
            <ChangeTag change={mention.edited ? 'edited' : null} />
          </div>
          <PartsText parts={mention.text} />
        </li>
      ))}
      {newEntries.map((entry, index) => (
        <ThreadEntryItem key={`new-${index}`} entry={entry} />
      ))}
    </ol>
  );
}

/** 스레드 보기에 넘기는 값. */
interface ThreadListProps {
  /** 시간순으로 보일 글. */
  entries: ThreadEntrySnapshot[];
}

/** "스레드 보기"로 펼친 글. 앞선 글과 묶음의 멘션을 시간순으로 보이고, 멘션과 초안을 만든 뒤 바뀐 글에는 태그를 붙인다. 대댓글은 들여 쓴다. */
export function ThreadList({ entries }: ThreadListProps) {
  return (
    <ol className="mention-list">
      {entries.map((entry, index) => (
        <ThreadEntryItem key={index} entry={entry} />
      ))}
    </ol>
  );
}

/** "스레드 보기"의 글 하나에 넘기는 값. */
interface ThreadEntryItemProps {
  /** 보일 글. */
  entry: ThreadEntrySnapshot;
}

/** "스레드 보기"의 글 하나. 쓴 사람·종류·시각과 멘션·변화 태그, 글, 첨부 파일 이름이다. */
function ThreadEntryItem({ entry }: ThreadEntryItemProps) {
  return (
    <li className={`mention-item thread-item${entry.place === 'reply' ? ' is-reply' : ''}${entry.mention ? ' is-mention' : ''}`}>
      <div className="mention-meta">
        <strong>{entry.authorName || '이름 없음'}</strong>
        <span>{MENTION_PLACE_LABELS[entry.place]}</span>
        {entry.at !== null && <span>{formatTime(entry.at)}</span>}
        {entry.mention && <span className="tag warn">멘션</span>}
        <ChangeTag change={entry.change} />
      </div>
      <PartsText parts={entry.text} />
      {entry.attachments.length > 0 && <p className="small muted">첨부 있음({entry.attachments.join(', ')})</p>}
    </li>
  );
}

/** 원문 영역 내용에 넘기는 값. */
interface OriginalBodyProps extends BundleProps {
  /** "스레드 보기"로 펼쳤는지 여부. */
  threadOpen: boolean;
  /** "스레드 보기"나 "멘션만 보기"를 눌렀다. */
  onToggleThread: () => void;
}

/** 원문 영역 내용. 처음에는 멘션만 보이고, 맥락을 조회한 묶음은 "스레드 보기"로 앞선 글까지 펼친다. */
function OriginalBody({ bundle, threadOpen, onToggleThread }: OriginalBodyProps) {
  /** 펼칠 앞선 글이 있는지 여부. */
  const hasThread = bundle.thread.some((entry) => !entry.mention);
  return (
    <>
      {threadOpen && hasThread ? <ThreadList entries={bundle.thread} /> : <MentionList bundle={bundle} />}
      {hasThread && (
        <button type="button" className="btn link thread-toggle" aria-expanded={threadOpen} onClick={onToggleThread}>
          {threadOpen ? '멘션만 보기' : '스레드 보기'}
        </button>
      )}
    </>
  );
}

/** 초안 영역 내용에 넘기는 값. */
interface DraftProps {
  /** 그릴 초안. */
  draft: DraftSnapshot;
}

/** 근거 번호를 누르면 할 일을 받는 값. */
interface CiteProps {
  /** 근거 번호를 눌렀다. 근거 영역을 펼치고 그 근거를 강조한다. */
  onCite: (evidenceId: number) => void;
}

/** 문체 검사 표시에 넘기는 값. */
interface DeveloperTermsNoteProps {
  /** 문체 검사에 걸린 말. 비어 있으면 그리지 않는다. */
  terms: string[];
}

/** 문체 검사에 걸린 곳 옆의 작은 표시. 걸린 말은 마우스를 올리면 보인다. 자동으로 다시 만들지는 않는다. */
function DeveloperTermsNote({ terms }: DeveloperTermsNoteProps) {
  if (terms.length === 0) return null;
  return (
    <span className="style-note" title={terms.join(', ')}>
      {DEVELOPER_TERMS_NOTE}
    </span>
  );
}

/**
 * 초안. 문단마다 문장을 잇고, 문장마다 근거 번호(①②)를, 근거 없는 문장에는 "근거 없음"을 붙인다.
 * 근거 번호를 누르면 근거 영역에서 그 근거를 펼쳐 강조한다. 문체 검사에 걸린 문장 옆에는 "개발자 용어가 있을 수 있음"을 작게 붙인다.
 * 에이전트가 같은 번호를 거듭 낼 수 있으므로 번호와 근거는 위치로 구분한다.
 */
function DraftBody({ draft, onCite }: DraftProps & CiteProps) {
  return (
    <div className="draft-text">
      {draft.paragraphs.map((paragraph, paragraphIndex) => (
        <p key={paragraphIndex}>
          {paragraph.sentences.map((sentence, sentenceIndex) => (
            <span key={sentenceIndex}>
              {sentenceIndex > 0 && ' '}
              <span className={sentence.evidence.length > 0 ? 'sentence' : 'sentence no-evidence'}>{sentence.text}</span>
              {sentence.evidence.length > 0 ? (
                sentence.evidence.map((id, citeIndex) => (
                  <button
                    key={citeIndex}
                    type="button"
                    className="cite"
                    aria-label={`근거 ${circledNumber(id)} 보기`}
                    // 초안 글을 누르면 편집기가 열리므로, 번호를 누른 것은 글까지 올려 보내지 않는다.
                    onClick={(event) => {
                      event.stopPropagation();
                      onCite(id);
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {circledNumber(id)}
                  </button>
                ))
              ) : (
                <span className="cite none" title="이 문장을 뒷받침하는 근거가 없습니다">
                  근거 없음
                </span>
              )}
              <DeveloperTermsNote terms={sentence.developerTerms} />
            </span>
          ))}
        </p>
      ))}
    </div>
  );
}

/** 받는 사람 줄에 넘기는 값. */
interface RecipientLineProps extends DraftProps {
  /** 초안이 있는 묶음 ID. 받는 사람 빼기 명령에 실어 보낸다. */
  bundleId: number;
}

/** 초안 편집기에 넘기는 값. */
interface DraftEditorProps extends RecipientLineProps, CiteProps {
  /** 게시 버튼의 이름. 게시 실패 묶음은 "다시 게시"다. */
  postLabel: string;
  /** 게시 버튼을 끄는지 여부. */
  postDisabled: boolean;
  /** 게시 버튼을 눌렀다. */
  onPost: () => void;
}

/**
 * 초안 영역 내용. 머리 바로 아래에 받는 사람 줄, 그 아래 편집기, 편집기 아래에 글자 수를 두고, 그 줄의 오른쪽 끝이 [게시]나 [다시 게시]다.
 * 고치지 않은 초안은 근거 번호가 붙은 글로 보이고, 누르거나 Enter를 치면 같은 자리에 편집기가 열린다. 고치면 근거 번호가 사라지고 "원래 초안으로 되돌리기"가 생긴다.
 * 고칠 수 없는 묶음(처리됨 등)은 글로만 보인다.
 */
function DraftEditor({ bundleId, draft, onCite, postLabel, postDisabled, onPost }: DraftEditorProps) {
  /** 근거 번호가 붙은 글 대신 편집기를 열었는지 여부. 고치지 않고 벗어나면 다시 닫는다. */
  const [editing, setEditing] = useState(false);
  // 고칠 때마다 main에 저장하고 새 스냅숏을 받는다. 받기 전에 다음 글자를 쳐도 앞선 값으로 덮이지 않게 마지막으로 친 텍스트를 쓴다.
  /** 마지막으로 친 편집기 텍스트. 치지 않았거나 되돌렸으면 `null`. */
  const [typed, setTyped] = useState<string | null>(null);
  /** 편집기 텍스트. */
  const text = draft.canEdit && typed !== null ? typed : draft.editorText;
  /** 편집기를 보일지 여부. 근거 번호가 붙은 글은 고치기 전에만 보인다. */
  const showEditor = draft.canEdit && (editing || draft.edited);
  /** 글자 수 줄. */
  const length = postBodyLengthText(postBodyLength(draft.postBodyPrefixLength, text));

  /** 근거 번호가 붙은 글 자리에 편집기를 연다. 고치지 않고 벗어나면 다시 번호가 붙은 글이 된다. */
  const handleOpen = () => setEditing(true);
  /** 근거 번호가 붙은 글을 눌렀다. 끌어서 고른 글이 있으면 복사하려는 것이므로 편집기를 열지 않는다. */
  const handleBodyClick = () => {
    if (window.getSelection()?.isCollapsed ?? true) handleOpen();
  };
  /** 고친 텍스트를 편집본으로 저장한다. 원래 초안과 같아지면 main이 편집본을 지운다. */
  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setTyped(event.target.value);
    void window.stardraft.send({ type: 'edit-draft', bundleId, text: event.target.value });
  };
  /** 편집본을 버리고 근거 번호가 붙은 원래 초안으로 돌아간다. */
  const handleRevert = () => {
    setTyped(null);
    setEditing(false);
    void window.stardraft.send({ type: 'revert-draft-edit', bundleId });
  };

  return (
    <>
      <RecipientLine bundleId={bundleId} draft={draft} />
      {showEditor ? (
        <textarea
          className="text-input draft-editor"
          aria-label="초안"
          value={text}
          // 근거 번호가 붙은 글을 눌러 연 편집기는 바로 칠 수 있게 한다.
          autoFocus={!draft.edited}
          onChange={handleChange}
          onBlur={() => setEditing(false)}
        />
      ) : draft.canEdit ? (
        // 근거 번호가 붙은 글은 입력 칸이 아니다. 글을 누르거나(끌어서 고를 때는 빼고) 아래 [초안 고치기]를 누를 때만 편집기를 연다.
        <div className="draft-editor annotated" onClick={handleBodyClick}>
          <DraftBody draft={draft} onCite={onCite} />
        </div>
      ) : draft.edited ? (
        <div className="draft-text plain">{text}</div>
      ) : (
        <DraftBody draft={draft} onCite={onCite} />
      )}
      {draft.canEdit && (
        <div className="draft-foot">
          {draft.edited && (
            <button type="button" className="btn link" onClick={handleRevert}>
              원래 초안으로 되돌리기
            </button>
          )}
          {!showEditor && (
            <button type="button" className="btn link" onClick={handleOpen}>
              초안 고치기
            </button>
          )}
          <span className="spacer" />
          <span className={length.over ? 'small danger-text' : 'small muted'} role={length.over ? 'alert' : undefined}>
            {length.text}
          </span>
          <button
            type="button"
            className="btn primary draft-post"
            disabled={postDisabled}
            // 손대지 않고 연 편집기는 초점을 잃으면 닫혀 높이가 달라진다. 누르는 사이 버튼이 움직여 클릭이 빠지지 않게 초점을 옮기지 않는다.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onPost}
          >
            {postLabel}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * 받는 사람 줄. 테두리만 있는 작은 항목을 처음 멘션한 순서로 보이고, 고칠 수 있으면 항목마다 ×로 뺀다. 더하는 기능은 없다.
 * 모두 빼면 멘션 없이 올린다고 알린다.
 */
function RecipientLine({ bundleId, draft }: RecipientLineProps) {
  return (
    <div className="recipient-line">
      <span className="small muted">받는 사람</span>
      {draft.recipients.length === 0 && <span className="small muted">없음 · 멘션 없이 올립니다</span>}
      {draft.recipients.map((recipient, index) => {
        /** 화면에 보일 이름. */
        const name = recipient.name || '이름 없음';
        /** 이 사람을 받는 사람에서 뺀다. 사용자 ID는 main이 위치와 이름으로 찾는다. */
        const handleRemove = () => {
          void window.stardraft.send({ type: 'remove-recipient', bundleId, index, name: recipient.name });
        };
        return (
          <span key={index} className="recipient">
            @{name}
            {draft.canEdit && (
              <button type="button" className="recipient-remove" aria-label={`${name} 빼기`} onClick={handleRemove}>
                ×
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

/** 근거 영역 내용에 넘기는 값. */
interface EvidenceListProps extends RecipientLineProps {
  /** 초안의 근거 번호를 눌러 강조할 근거. 누르지 않았으면 `null`. */
  highlight: EvidenceHighlight | null;
}

/** 초안의 근거 번호를 눌러 강조한 근거. */
interface EvidenceHighlight {
  /** 강조할 근거 번호. */
  evidenceId: number;
  /** 누른 횟수. 같은 번호를 다시 눌러도 그 근거까지 다시 내리려고 센다. */
  count: number;
}

/**
 * 근거 영역 내용. 근거마다 자연어 설명과, 그 아래 작게 저장소·파일·줄 위치와 "에디터에서 열기"를 보인다. 전체 경로는 위치에 마우스를 올리면 보인다.
 * 위치를 찾지 못한 근거는 위치 대신 "위치를 찾을 수 없음"을 보이고 "에디터에서 열기"를 끈다. 에이전트가 적은 경로는 마우스를 올리면 보인다.
 * 초안의 근거 번호를 눌러 고른 근거는 강조한다.
 */
function EvidenceList({ bundleId, draft, highlight }: EvidenceListProps) {
  /** 강조한 근거의 항목. */
  const highlightedRef = useRef<HTMLLIElement>(null);

  // 초안의 근거 번호를 누르면 근거가 목록 아래쪽에 있어도 보이게 그 근거까지 내린다.
  useEffect(() => {
    highlightedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  if (draft.evidence.length === 0) return <p className="small muted">근거가 없습니다. 초안이 저장소 코드를 근거로 하지 않았습니다.</p>;
  /** 강조할 근거의 위치. 같은 번호가 거듭 나와도 처음 것만 강조한다. */
  const highlightedIndex = highlight ? draft.evidence.findIndex((evidence) => evidence.id === highlight.evidenceId) : -1;
  return (
    <ol className="evidence-list">
      {draft.evidence.map((evidence, evidenceIndex) => {
        /** 이 근거를 강조하는지 여부. */
        const highlighted = evidenceIndex === highlightedIndex;
        /** 근거의 파일을 에디터에서 연다. 경로는 main이 근거 위치로 찾는다. */
        const handleOpen = () => {
          void window.stardraft.send({ type: 'open-evidence-in-editor', bundleId, evidenceIndex });
        };
        return (
          <li key={evidenceIndex} ref={highlighted ? highlightedRef : undefined} className={highlighted ? 'evidence-item highlighted' : 'evidence-item'}>
            <p>
              <span className="evidence-number">{circledNumber(evidence.id)}</span> {evidence.explanation}
              <DeveloperTermsNote terms={evidence.developerTerms} />
            </p>
            <div className="evidence-foot">
              {evidence.located ? (
                <p className="evidence-location" title={evidence.path}>
                  {evidenceLocation(evidence)}
                </p>
              ) : (
                <p className="evidence-location not-found" title={evidence.path}>
                  위치를 찾을 수 없음
                </p>
              )}
              <button type="button" className="btn link sm" disabled={!evidence.located} onClick={handleOpen}>
                에디터에서 열기
              </button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** 저장소 목록에 넘기는 값. */
interface RepositoryListProps {
  /** 보일 저장소. */
  repositories: DraftSnapshot['repositories'];
}

/** 저장소 목록. 저장소마다 이름과 그 아래 경로다. 초안을 만들 때 읽은 저장소와 에이전트가 짚은 후보에 쓴다. */
function RepositoryList({ repositories }: RepositoryListProps) {
  return (
    <ul className="repository-list">
      {repositories.map((repository) => (
        <li key={repository.path}>
          <strong>{repository.name}</strong>
          <span className="small muted">{repository.path}</span>
        </li>
      ))}
    </ul>
  );
}

/** 초안의 저장소 영역에 넘기는 값. */
interface DraftRepositoriesProps {
  /** 초안이 있는 묶음 ID. 연결 명령에 실어 보낸다. */
  bundleId: number;
  /** 그릴 초안. */
  draft: DraftSnapshot;
}

/**
 * 준비된 묶음의 저장소 영역 내용. 초안을 만들 때 읽은 저장소와 연결 버튼을 보인다.
 * 연결 버튼은 이 구성으로 Flow 프로젝트의 저장소 매핑을 덮어쓴다. 이미 이 구성이 매핑이면 꺼 두고 그렇다고 알린다.
 */
function DraftRepositories({ bundleId, draft }: DraftRepositoriesProps) {
  // 저장소가 정해지지 않은 초안은 읽은 저장소 목록도 [연결]도 없이 알림만 둔다. 매핑하는 길은 초안 위 알림 줄에 있다.
  if (draft.repoUndetermined) return <p className="small muted">{NO_DETERMINED_REPOSITORY_NOTE}</p>;
  /** 이 구성으로 저장소 매핑을 덮어쓴다. 구성은 main이 묶음에서 읽는다. */
  const handleLink = () => {
    void window.stardraft.send({ type: 'link-bundle-repos', bundleId });
  };

  return (
    <>
      <RepositoryList repositories={draft.repositories} />
      <div className="repo-check-actions">
        <button type="button" className="btn" disabled={draft.mapping === 'same'} onClick={handleLink}>
          {linkButtonText(draft.mapping)}
        </button>
        {draft.mapping === 'same' && <p className="small muted">{LINKED_NOTE}</p>}
      </div>
    </>
  );
}

/** 진행 영역에 넘기는 값. */
interface GenerationBodyProps {
  /** 생성 중 묶음의 진행. */
  generation: GenerationSnapshot;
}

/** 생성 중 묶음의 진행 영역 내용. 마지막 진행 단계 한 줄과 읽은 파일 수다. */
function GenerationBody({ generation }: GenerationBodyProps) {
  return (
    <div className="progress-line" role="status">
      <span>{generationStepText(generation)}</span>
      {generation.status === 'running' && <span className="small muted">읽은 파일 {generation.filesRead}개</span>}
    </div>
  );
}

/** 오류 영역에 넘기는 값. */
interface FailureBodyProps {
  /** 생성이 실패한 까닭. */
  failure: FailureSnapshot;
}

/** 실패 묶음의 오류 영역 내용. 쉬운 말 오류, 에이전트가 알려 준 오류 원문, 마지막 단계다. */
function FailureBody({ failure }: FailureBodyProps) {
  return (
    <div className="failure-box">
      <strong>{failureText(failure)}</strong>
      {failure.detail && <p className="failure-detail">{failure.detail}</p>}
      {failure.lastStep && <p className="failure-detail">마지막 단계: {failure.lastStep}</p>}
    </div>
  );
}

/** 상세 영역에 넘기는 값. */
interface BundleSectionsProps extends BundleProps {
  /** 영역이 있는 창. */
  windowKind: ReviewWindow;
  /** 창마다 영역의 펼침 상태. */
  sections: ReviewSnapshot['sections'];
  /** 이 묶음을 보는 사이 변화 감시가 이미 답함·원문 사라짐으로 옮겼는지 여부. */
  movedWhileViewing: boolean;
  /** 바닥 줄에 연 칸. 바닥 줄을 대신하는 동안 [게시]를 끈다. */
  regeneratePane: RegeneratePane;
  /** 초안 아래의 [게시]나 [다시 게시]를 눌렀다. */
  onPost: () => void;
}

/**
 * 묶음 상세의 알림 줄과 영역. 늘 원문이 먼저다.
 * 초안이 있으면 작은 창은 요구 → 초안 → 근거 → 저장소, 펼친 창은 요구 → 저장소 → 초안 → 근거 순이다.
 * 생성 중이면 진행, 실패면 오류, 저장소 확인 필요면 저장소 영역에 사유를 둔다.
 */
export function BundleSections({ bundle, windowKind, sections, movedWhileViewing, regeneratePane, onPost }: BundleSectionsProps) {
  /** 이 창의 영역 펼침 상태. */
  const open = sections[windowKind];
  // "스레드 보기"는 보고 있는 묶음에만 펼친다. 다른 묶음으로 넘어가면 다시 멘션만 보인다.
  /** "스레드 보기"로 펼친 묶음 ID. 펼치지 않았으면 `null`. */
  const [threadBundleId, setThreadBundleId] = useState<number | null>(null);
  /** "스레드 보기"를 펼치거나 접는다. */
  const handleToggleThread = () => setThreadBundleId((current) => (current === bundle.id ? null : bundle.id));
  // 요구를 고치는 칸도 보고 있는 묶음에만 연다. 다른 묶음으로 넘어가면 닫힌다.
  /** 요구를 고치는 칸을 연 묶음 ID. 열지 않았으면 `null`. */
  const [requirementBundleId, setRequirementBundleId] = useState<number | null>(null);
  // 근거 강조도 보고 있는 묶음에만 둔다. 다른 묶음으로 넘어가면 강조가 사라진다.
  /** 초안의 근거 번호를 눌러 강조한 근거. 누르지 않았으면 `null`. */
  const [highlight, setHighlight] = useState<(EvidenceHighlight & { bundleId: number }) | null>(null);
  /** 초안. 생성 중이면 새로 만들고 있으므로 보이지 않는다. */
  const draft = bundle.status === 'generating' ? null : bundle.draft;
  /** 근거 번호를 눌렀다. 근거 영역이 접혀 있으면 펼치고 그 근거를 강조한다. */
  const handleCite = (evidenceId: number) => {
    if (!open.evidence) void window.stardraft.send({ type: 'set-review-section', window: windowKind, section: 'evidence', open: true });
    setHighlight((current) => ({ bundleId: bundle.id, evidenceId, count: (current?.count ?? 0) + 1 }));
  };
  /** 요구를 고치는 칸을 보일지 여부. 초안을 다시 만들 수 있는 묶음에서만 연다. */
  const editingRequirement = requirementBundleId === bundle.id && draft?.canRegenerate === true;
  /** 망치 버튼을 눌렀다. 요구 영역이 접혀 있으면 펼치고 요구를 고치는 칸을 연다. */
  const handleFixRequirement = () => {
    if (!open.requirement) void window.stardraft.send({ type: 'set-review-section', window: windowKind, section: 'requirement', open: true });
    setRequirementBundleId(bundle.id);
  };
  /** 저장소 영역. 초안을 만들 때 쓴 저장소를 보인다. 저장소 대기 묶음은 이유를 노란 바닥 줄이 알리므로 이 영역이 없다. */
  const repository = draft && (
    <ReviewSectionBlock windowKind={windowKind} section="repository" open={open.repository} title="저장소">
      <DraftRepositories bundleId={bundle.id} draft={draft} />
    </ReviewSectionBlock>
  );

  return (
    <>
      <BundleNotice bundle={bundle} movedWhileViewing={movedWhileViewing} />
      <ReviewSectionBlock windowKind={windowKind} section="original" open={open.original} title="원문" detail={bundle.assignment ? '담당 업무 본문' : `멘션 ${bundle.mentions.length}건`}>
        <OriginalBody bundle={bundle} threadOpen={threadBundleId === bundle.id} onToggleThread={handleToggleThread} />
      </ReviewSectionBlock>
      {bundle.generation && (
        <ReviewSectionBlock windowKind={windowKind} section="progress" open={open.progress} title="진행">
          <GenerationBody generation={bundle.generation} />
        </ReviewSectionBlock>
      )}
      {bundle.status === 'failed' && bundle.failure && (
        <ReviewSectionBlock windowKind={windowKind} section="progress" open={open.progress} title="오류">
          <FailureBody failure={bundle.failure} />
        </ReviewSectionBlock>
      )}
      {draft && (
        <ReviewSectionBlock
          windowKind={windowKind}
          section="requirement"
          open={open.requirement}
          title="에이전트가 이해한 요구"
          action={draft.canRegenerate && <FixRequirementButton onClick={handleFixRequirement} />}
        >
          {editingRequirement ? (
            <RequirementEditor
              bundleId={bundle.id}
              requirement={draft.requirement.text}
              directiveCount={bundle.directives.length}
              edited={draft.edited}
              onClose={() => setRequirementBundleId(null)}
            />
          ) : (
            <p className="requirement-text">{draft.requirement.text}</p>
          )}
        </ReviewSectionBlock>
      )}
      {windowKind === 'expanded' && repository}
      {draft && (
        <>
          <ReviewSectionBlock windowKind={windowKind} section="draft" open={open.draft} title="초안">
            <DraftEditor
              key={bundle.id}
              bundleId={bundle.id}
              draft={draft}
              onCite={handleCite}
              postLabel={bundle.status === 'post-failed' ? '다시 게시' : '게시'}
              postDisabled={!draft.canPost || openChoiceOf(bundle, regeneratePane) !== null}
              onPost={onPost}
            />
          </ReviewSectionBlock>
          <ReviewSectionBlock windowKind={windowKind} section="evidence" open={open.evidence} title={`근거 ${draft.evidence.length}개`}>
            <EvidenceList bundleId={bundle.id} draft={draft} highlight={highlight?.bundleId === bundle.id ? highlight : null} />
          </ReviewSectionBlock>
        </>
      )}
      {windowKind === 'compact' && repository}
    </>
  );
}

/** 바닥 줄에 연 칸과 그 묶음 ID. 지시를 쓰는 칸이거나, 그 경로로 다시 만들기 전에 편집본을 버릴지 묻는 줄이다. */
interface OpenRegeneratePane {
  /** 칸을 연 묶음 ID. */
  bundleId: number;
  /** 고른 재생성 경로. */
  kind: RegenerateChoice;
}

/** 바닥 줄의 재생성 칸 상태. 바닥 줄이 칸을 그리고 초안 아래의 [게시]가 꺼지므로, 둘을 함께 그리는 화면이 들고 넘긴다. */
export interface RegeneratePane {
  /** 연 칸. 열지 않았으면 `null`. */
  pane: OpenRegeneratePane | null;
  /** 칸을 연다. */
  open: (pane: OpenRegeneratePane) => void;
  /** 칸을 닫는다. */
  close: () => void;
}

/** 재생성 칸 상태를 기억한다. 상세 영역과 바닥 줄을 함께 그리는 화면이 한 번 부르고 둘에 넘긴다. */
export function useRegeneratePane(): RegeneratePane {
  /** 연 칸. */
  const [pane, setPane] = useState<OpenRegeneratePane | null>(null);
  return { pane, open: setPane, close: () => setPane(null) };
}

/**
 * 지금 바닥 줄을 대신하는 칸. 보고 있는 준비됨 묶음에 연 것만 친다. 다른 묶음으로 넘어가거나 준비됨이 아니게 되면 닫힌 것으로 본다.
 * 지시를 쓰는 사이 담당에서 빠지는 등 다시 만들 수 없게 되면 main이 지시를 받지 않으므로 그 칸도 닫힌 것으로 본다. 쓰던 글은 main에 남는다.
 */
function openChoiceOf(bundle: BundleSnapshot, { pane }: RegeneratePane): RegenerateChoice | null {
  if (bundle.status !== 'ready' || !bundle.draft || pane?.bundleId !== bundle.id) return null;
  if (pane.kind === 'directive' && !bundle.draft.canRegenerate) return null;
  return pane.kind;
}

/** 바닥 줄에 넘기는 값. */
interface BundleFooterProps extends BundleProps {
  /** [완료]를 눌렀다. */
  onComplete: () => void;
  /** [되돌리기]를 눌렀다. */
  onRestore: () => void;
  /** 생성 중 묶음의 [취소]를 눌렀다. */
  onCancel: () => void;
  /** 실패 묶음의 [다시 시도]를 눌렀다. */
  onRetry: () => void;
  /** 다시 만들기의 지시 입력과 버릴지 묻는 줄의 상태. */
  regeneratePane: RegeneratePane;
  /** 카운트다운 중인 게시의 [취소]를 눌렀다. */
  onCancelPost: () => void;
  /** 바닥 줄이 놓인 창. 작은 창의 노란 바닥 줄은 글을 윗줄에, 버튼을 아랫줄에 둔다. 기본은 펼친 창이다. */
  windowKind?: 'compact' | 'expanded';
}

/**
 * 상세 바닥 줄. 왼쪽 끝은 [내보내기](내보낼 수 있을 때)이고 [완료]가 늘 오른쪽 끝이다. [게시]는 바닥 줄이 아니라 초안 아래에 있다.
 * 처리됨 묶음은 [내보내기]와 안내, [되돌리기]다. 게시됨 묶음은 오른쪽에 파란 [완료]만 있다.
 * 저장소 대기 묶음은 노란 바닥 줄에 이유와 [저장소를 골라 만들기]·주 버튼([저장소 매핑하기]나 [매핑 고치기])·[완료]를 둔다.
 * 생성 중 묶음은 [취소]만 있고, 실패 묶음은 [다시 시도]와 [완료], 준비됨 묶음은 재생성 메뉴와 [완료]다. 게시 실패 묶음은 오른쪽에 [완료]만 있다.
 * 편집해 다시 게시할 수는 있지만 다시 만들지는 않는다.
 * 게시 중 묶음만은 예외로, 카운트다운 중이면 남은 초와 [취소]만, 게시 요청을 보냈으면 결과를 기다린다는 말과 꺼진 [게시]만 있다.
 * 재생성 메뉴에서 지시를 덧붙이기로 하면 바닥 줄이 지시를 쓰는 칸이 되고, 편집한 초안이 있으면 다시 만들기 전에 바닥 줄에서 버릴지 묻는다.
 */
export function BundleFooter({ bundle, onComplete, onRestore, onCancel, onRetry, regeneratePane, onCancelPost, windowKind = 'expanded' }: BundleFooterProps) {
  /** 지금 바닥 줄을 대신하는 칸. */
  const openPane = openChoiceOf(bundle, regeneratePane);
  /** 칸을 닫는다. */
  const closePane = regeneratePane.close;
  /** 재생성 메뉴에서 고른 경로를 한다. 편집한 초안이 있으면 먼저 버릴지 묻고, 지시를 덧붙이면 지시를 쓰는 칸을 연다. */
  const handlePick = (choice: RegenerateChoice) => {
    if (choice === 'directive' || bundle.draft?.edited) regeneratePane.open({ bundleId: bundle.id, kind: choice });
    else sendRegeneration(bundle.id, choice);
  };

  /** 왼쪽 끝의 [내보내기]. 내보낼 수 없는 묶음에는 없다. */
  const exportButton = bundle.canExport && (
    <ExportButton exporting={bundle.exporting} onClick={() => void window.stardraft.send({ type: 'export-bundle', bundleId: bundle.id })} />
  );

  if (openPane === 'directive') {
    return (
      <footer className="review-foot stacked">
        <DirectiveForm bundleId={bundle.id} directives={bundle.directives} edited={bundle.draft?.edited === true} onClose={closePane} />
      </footer>
    );
  }
  if (openPane === 'again' || openPane === 'other-repos') {
    /** 편집본을 버리고 고른 경로로 다시 만든다. */
    const handleConfirm = () => {
      closePane();
      sendRegeneration(bundle.id, openPane);
    };
    return (
      <footer className="review-foot">
        <DiscardEditConfirm onConfirm={handleConfirm} onCancel={closePane} />
      </footer>
    );
  }
  if (bundle.status === 'generating') {
    return (
      <footer className="review-foot">
        <span className="small muted">초안을 만드는 중입니다.</span>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onCancel}>
          취소
        </button>
      </footer>
    );
  }
  if (bundle.status === 'posting' && bundle.posting) {
    // 카운트다운이 바뀌면 남은 초를 새로 세도록 다시 만든다.
    return <PostingFooter key={`${bundle.id}-${bundle.posting.phase}`} posting={bundle.posting} onCancel={onCancelPost} />;
  }
  if (bundle.status === 'repo-check-needed') {
    return <RepoWaitFooter bundle={bundle} windowKind={windowKind} onComplete={onComplete} />;
  }
  if (bundle.group === 'processed') {
    return (
      <footer className="review-foot">
        {exportButton}
        <span className="small muted">{processedNote(bundle)}</span>
        <span className="spacer" />
        {bundle.canRestore && (
          <button type="button" className="btn" onClick={onRestore}>
            되돌리기
          </button>
        )}
      </footer>
    );
  }
  return (
    <footer className="review-foot">
      {exportButton}
      <span className="spacer" />
      {bundle.status === 'failed' && (
        <button type="button" className="btn primary" onClick={onRetry}>
          다시 시도
        </button>
      )}
      {bundle.status === 'ready' && (bundle.draft?.canRegenerate !== false || bundle.draft.repoUndetermined) && (
        <RegenerateMenu onPick={handlePick} disabledChoices={bundle.draft?.repoUndetermined ? UNDETERMINED_DISABLED_CHOICES : []} />
      )}
      <button type="button" className={bundle.status === 'posted' ? 'btn primary' : 'btn'} onClick={onComplete}>
        완료
      </button>
    </footer>
  );
}

/** 저장소 대기의 노란 바닥 줄에 넘기는 값. */
interface RepoWaitFooterProps extends BundleProps {
  /** 바닥 줄이 놓인 창. */
  windowKind: 'compact' | 'expanded';
  /** [완료]를 눌렀다. */
  onComplete: () => void;
}

/**
 * 저장소 대기(저장소 매핑 필요, 저장소 확인 필요)의 노란 바닥 줄. 이유 상자 대신 이 줄이 이유를 알린다.
 * 펼친 창은 한 줄(왼쪽 글, 오른쪽 버튼)이고, 작은 창은 글을 윗줄에, 버튼을 아랫줄에 둔다(스타일이 정한다).
 * [저장소를 골라 만들기]는 이 묶음만 만들고, 주 버튼은 설정의 그 프로젝트 매핑 편집으로 보낸다.
 */
function RepoWaitFooter({ bundle, windowKind, onComplete }: RepoWaitFooterProps) {
  /** 사유. 사유가 남지 않은 옛 묶음은 저장소 매핑 필요로 본다. */
  const repoCheck: RepoWaitSnapshot = bundle.repoCheck ?? { kind: 'unmapped', waitingCount: 1 };
  /** 바닥 줄 글. */
  const text = repoWaitText(repoCheck);
  /** 저장소 선택 창을 연다. */
  const handleOpenPicker = () => {
    void window.stardraft.send({ type: 'open-repo-picker', bundleId: bundle.id });
  };

  return (
    <footer className={`review-foot warn ${windowKind}`}>
      <p className="repo-wait-text">
        <strong>{text.lead}</strong> {text.before}
        {text.path !== null && <code>{text.path}</code>} {text.after}
      </p>
      <div className="repo-wait-actions">
        <button type="button" className="btn" onClick={handleOpenPicker}>
          저장소를 골라 만들기
        </button>
        <button type="button" className="btn primary" onClick={() => sendOpenRepoMapping(bundle.id)}>
          {repoWaitMainButton(repoCheck)}
        </button>
        <button type="button" className="btn" onClick={onComplete}>
          완료
        </button>
      </div>
    </footer>
  );
}

/** 게시 중 바닥 줄에 넘기는 값. */
interface PostingFooterProps {
  /** 게시 중 묶음의 단계. */
  posting: NonNullable<BundleSnapshot['posting']>;
  /** 카운트다운 중인 게시의 [취소]를 눌렀다. */
  onCancel: () => void;
}

/**
 * 게시 중 묶음의 바닥 줄. 카운트다운 중이면 남은 초와 [취소]만 둔다(완료·재생성 없음).
 * 게시 요청을 보낸 뒤에는 꺼진 [게시]만 둔다. 결과를 기다린다는 말은 상세 머리에 있다.
 */
function PostingFooter({ posting, onCancel }: PostingFooterProps) {
  /** 카운트다운의 남은 초. 게시 요청을 보냈으면 `null`. */
  const secondsLeft = useSecondsLeft(posting.phase === 'countdown' ? posting.endsAt : null);

  return (
    <footer className="review-foot">
      {secondsLeft !== null && <span className="small muted">{postingFooterText(secondsLeft)}</span>}
      <span className="spacer" />
      {posting.phase === 'countdown' ? (
        <button type="button" className="btn" onClick={onCancel}>
          취소
        </button>
      ) : (
        <button type="button" className="btn primary" disabled>
          게시
        </button>
      )}
    </footer>
  );
}

/** 재생성 메뉴의 항목. 다시 만들기, 지시를 덧붙여 다시 만들기, 다른 저장소로 다시 만들기다. */
type RegenerateChoice = 'again' | 'directive' | 'other-repos';

/** 재생성 메뉴 항목의 이름. 메뉴에 이 순서로 보인다. */
const REGENERATE_CHOICES: readonly { choice: RegenerateChoice; label: string }[] = [
  { choice: 'again', label: '다시 만들기' },
  { choice: 'directive', label: '지시를 덧붙여 다시 만들기' },
  { choice: 'other-repos', label: '다른 저장소로 다시 만들기' },
];

/** 저장소가 정해지지 않은 초안에서 꺼 두는 재생성 항목. 다시 만들 저장소가 없으므로 다시 만들기와 지시를 덧붙여 다시 만들기가 꺼진다. */
const UNDETERMINED_DISABLED_CHOICES: readonly RegenerateChoice[] = ['again', 'directive'];

/** 묻지 않고 바로 하는 재생성을 main에 보낸다. 다시 만들기는 바로 다시 만들고, 다른 저장소로 다시 만들기는 저장소 선택 창을 연다. */
function sendRegeneration(bundleId: number, choice: Exclude<RegenerateChoice, 'directive'>) {
  void window.stardraft.send(choice === 'again' ? { type: 'regenerate-bundle', bundleId } : { type: 'open-repo-picker', bundleId });
}

/** 재생성 메뉴에 넘기는 값. */
interface RegenerateMenuProps {
  /** 메뉴 항목을 골랐다. */
  onPick: (choice: RegenerateChoice) => void;
  /** 꺼 둘 항목. 저장소가 정해지지 않은 초안은 "다른 저장소로 다시 만들기"만 켠다. */
  disabledChoices: readonly RegenerateChoice[];
}

/** 준비됨 묶음의 재생성 메뉴. 바닥 줄 위로 펼치고, 항목을 고르거나 Esc나 바깥을 누르면 닫는다. */
function RegenerateMenu({ onPick, disabledChoices }: RegenerateMenuProps) {
  return (
    <FooterMenu label="다시 만들기 ▾">
      {REGENERATE_CHOICES.map(({ choice, label }) => (
        <button
          key={choice}
          type="button"
          role="menuitem"
          className="menu-item"
          disabled={disabledChoices.includes(choice)}
          onClick={(event) => {
            event.currentTarget.closest('details')?.removeAttribute('open');
            onPick(choice);
          }}
        >
          {label}
        </button>
      ))}
    </FooterMenu>
  );
}

/** 편집본을 버릴지 묻는 줄에 넘기는 값. */
interface DiscardEditConfirmProps {
  /** [버리고 다시 만들기]를 눌렀다. */
  onConfirm: () => void;
  /** [취소]를 눌렀다. */
  onCancel: () => void;
}

/** 편집한 초안이 있는 묶음을 다시 만들기 전에 편집본을 버릴지 묻는 줄. */
export function DiscardEditConfirm({ onConfirm, onCancel }: DiscardEditConfirmProps) {
  return (
    <div className="confirm-line" role="alertdialog" aria-label="편집본 버리기">
      <span>편집한 초안을 버리고 다시 만들까요?</span>
      <span className="spacer" />
      <button type="button" className="btn" onClick={onCancel}>
        취소
      </button>
      <button type="button" className="btn primary" onClick={onConfirm}>
        버리고 다시 만들기
      </button>
    </div>
  );
}

/** 편집한 초안을 버리고 다시 만든다는 안내. 지시나 고친 요구를 쓰는 칸에 보인다. */
const DISCARD_EDIT_NOTE = '편집한 초안은 버리고 다시 만듭니다.';

/** 지시를 쓰는 칸에 넘기는 값. */
interface DirectiveFormProps {
  /** 다시 만들 묶음 ID. */
  bundleId: number;
  /** 앞서 덧붙인 지시. 덧붙인 순서다. */
  directives: string[];
  /** 초안을 편집했는지 여부. 참이면 편집본을 버린다고 알린다. */
  edited: boolean;
  /** 칸을 닫는다. 보내거나 [취소]를 누르면 부른다. */
  onClose: () => void;
}

/**
 * 지시를 덧붙여 다시 만드는 칸. 바닥 줄 자리에 열린다. 앞서 덧붙인 지시가 있으면 함께 넘긴다고 보이고,
 * 편집한 초안이 있으면 버린다고 알리며 버튼 이름에도 적는다. 빈 지시로는 보낼 수 없다.
 */
export function DirectiveForm({ bundleId, directives, edited, onClose }: DirectiveFormProps) {
  /** 쓰고 있는 지시. */
  const { text, change, forget } = useUnsentDirective('bundle', bundleId);
  /** 지시를 덧붙여 다시 만든다. */
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (text.trim() === '') return;
    void window.stardraft.send({ type: 'regenerate-with-directive', bundleId, directive: text });
    forget();
    onClose();
  };
  /** 지시를 그만둔다. 쓰던 글도 버린다. */
  const handleCancel = () => {
    forget();
    onClose();
  };

  return (
    <form className="regen-form" onSubmit={handleSubmit}>
      <label className="field-label" htmlFor={`directive-${bundleId}`}>
        덧붙일 지시
      </label>
      {directives.length > 0 && (
        <>
          <p className="small muted">앞서 덧붙인 지시도 함께 넘깁니다.</p>
          <ol className="directive-list small">
            {directives.map((directive, index) => (
              <li key={index}>{directive}</li>
            ))}
          </ol>
        </>
      )}
      <LimitedTextarea id={`directive-${bundleId}`} text={text} placeholder="예: 더 짧게 써 주세요." onChange={change} />
      {edited && <p className="small warning-text">{DISCARD_EDIT_NOTE}</p>}
      <div className="regen-actions">
        <button type="button" className="btn" onClick={handleCancel}>
          취소
        </button>
        <span className="spacer" />
        <button type="submit" className="btn primary" disabled={text.trim() === ''}>
          {edited ? '편집본을 버리고 다시 만들기' : '지시를 덧붙여 다시 만들기'}
        </button>
      </div>
    </form>
  );
}

/** 망치 버튼에 넘기는 값. */
interface FixRequirementButtonProps {
  /** 눌렀다. */
  onClick: () => void;
}

/** "에이전트가 이해한 요구" 제목 옆의 망치 버튼. 요구를 고치는 칸을 연다. */
function FixRequirementButton({ onClick }: FixRequirementButtonProps) {
  return (
    <button type="button" className="icon-btn" aria-label="요구 고치기" title="요구 고치기" onClick={onClick}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round">
        <path d="M6.5 3.5 9 1l4.5 4.5L11 8z" />
        <path d="M8 6 2.2 11.8a1.3 1.3 0 0 0 1.9 1.9L10 7.9" />
      </svg>
    </button>
  );
}

/** 요구를 고치는 칸에 넘기는 값. */
interface RequirementEditorProps {
  /** 다시 만들 묶음 ID. */
  bundleId: number;
  /** 지금 요구. 칸에 채워 둔다. */
  requirement: string;
  /** 앞서 덧붙인 지시 수. 요구를 고치면 지워진다고 알린다. */
  directiveCount: number;
  /** 초안을 편집했는지 여부. 참이면 편집본을 버린다고 알린다. */
  edited: boolean;
  /** 칸을 닫는다. 보내거나 [취소]를 누르면 부른다. */
  onClose: () => void;
}

/**
 * 요구를 고쳐 "이 요구로 다시 만들기"하는 칸. 요구 영역 안에 열리고 지금 요구를 채워 둔다.
 * 덧붙인 지시가 지워지는 것과 편집한 초안을 버리는 것을 먼저 알리고, 편집한 초안이 있으면 버튼 이름에도 적는다. 빈 요구로는 보낼 수 없다.
 */
export function RequirementEditor({ bundleId, requirement, directiveCount, edited, onClose }: RequirementEditorProps) {
  /** 고치고 있는 요구. */
  const [text, setText] = useState(requirement);
  /** 고친 요구로 다시 만든다. */
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (text.trim() === '') return;
    void window.stardraft.send({ type: 'fix-requirement', bundleId, requirement: text });
    onClose();
  };

  return (
    <form className="regen-form" onSubmit={handleSubmit}>
      <LimitedTextarea label="고친 요구" text={text} onChange={setText} />
      {directiveCount > 0 && <p className="small muted">덧붙인 지시 {directiveCount}개는 지워집니다.</p>}
      {edited && <p className="small warning-text">{DISCARD_EDIT_NOTE}</p>}
      <div className="regen-actions">
        <button type="button" className="btn" onClick={onClose}>
          취소
        </button>
        <span className="spacer" />
        <button type="submit" className="btn primary" disabled={text.trim() === ''}>
          {edited ? '편집본을 버리고 이 요구로 다시 만들기' : '이 요구로 다시 만들기'}
        </button>
      </div>
    </form>
  );
}

/** 초안 위 알림 줄에 넘기는 값. */
interface BundleNoticeProps extends BundleProps {
  /** 이 묶음을 보는 사이 변화 감시가 이미 답함·원문 사라짐으로 옮겼는지 여부. */
  movedWhileViewing: boolean;
}

/**
 * 초안 위 알림 줄. 보는 사이 변화 감시가 묶음을 이미 답함으로 옮겼으면 "Flow에 이미 내 답이 있습니다"와 [되돌리기]를 띄운다.
 * 그 밖에는 합쳐진 새 멘션과 초안을 만든 뒤의 변화(새 글, 원문 수정, 사라진 멘션)를 한 줄로 알린다. 알릴 것이 없으면 그리지 않는다.
 * 준비됨 묶음이면 [다시 만들기]를 두어 지금 내용으로 다시 만든다. 편집한 초안이 있으면 같은 줄에서 먼저 버릴지 묻는다.
 */
function BundleNotice({ bundle, movedWhileViewing }: BundleNoticeProps) {
  /** 편집본을 버릴지 묻고 있는 묶음 ID. 묻지 않으면 `null`. */
  const [confirmingBundleId, setConfirmingBundleId] = useState<number | null>(null);
  /** 알림 줄 문구. */
  const text = noticeText(bundle);
  /** 지금 내용으로 다시 만들 수 있는지 여부. */
  const canRegenerate = bundle.status === 'ready' && bundle.draft?.canRegenerate === true;
  /** [다시 만들기]를 눌렀다. 편집한 초안이 있으면 먼저 묻는다. */
  const handleRegenerate = () => {
    if (bundle.draft?.edited) setConfirmingBundleId(bundle.id);
    else sendRegeneration(bundle.id, 'again');
  };
  /** [저장소 매핑하기]를 눌렀다. 설정에서 이 프로젝트의 저장소 매핑 편집으로 간다. */
  const handleMapRepos = () => sendOpenRepoMapping(bundle.id);
  /** [되돌리기]를 눌렀다. 묶음은 초안을 가진 채 준비됨으로 돌아오고, 보고 있던 화면은 그대로다. */
  const handleRestore = () => {
    void window.stardraft.send({ type: 'restore-bundle', bundleId: bundle.id });
  };

  if (movedWhileViewing && bundle.status === 'already-answered' && bundle.draft) {
    return (
      <div className="notice-line">
        <span>{ANSWERED_NOTICE}</span>
        {bundle.canRestore && (
          <button type="button" className="btn sm" onClick={handleRestore}>
            되돌리기
          </button>
        )}
      </div>
    );
  }
  if (text === null) return null;
  if (canRegenerate && confirmingBundleId === bundle.id) {
    /** 편집본을 버리고 다시 만든다. */
    const handleConfirm = () => {
      setConfirmingBundleId(null);
      sendRegeneration(bundle.id, 'again');
    };
    return (
      <div className="notice-line">
        <DiscardEditConfirm onConfirm={handleConfirm} onCancel={() => setConfirmingBundleId(null)} />
      </div>
    );
  }
  return (
    <div className="notice-line">
      <span>{text}</span>
      {canRegenerate && (
        <button type="button" className="btn sm" onClick={handleRegenerate}>
          다시 만들기
        </button>
      )}
      {bundle.draft?.repoUndetermined && (
        <button type="button" className="btn sm" onClick={handleMapRepos}>
          저장소 매핑하기
        </button>
      )}
    </div>
  );
}

/** 묶음의 Flow 프로젝트 저장소 매핑 편집으로 간다. 검토 화면 안에서 폴더를 고르지 않고 설정으로 보낸다. */
function sendOpenRepoMapping(bundleId: number) {
  void window.stardraft.send({ type: 'open-repo-mapping', bundleId });
}

/** 초안이나 진단을 마지막으로 내보낸 파일을 파일 관리자에서 보인다. 경로는 main이 내보낸 기록에서 읽는다. */
function sendOpenExport({ kind, id }: QueueItem) {
  void window.stardraft.send(kind === 'draft' ? { type: 'open-bundle-export', bundleId: id } : { type: 'open-diagnosis-export', diagnosisId: id });
}

/** 창 아래 토스트 자리에 넘기는 값. */
interface ToastStackProps {
  /** 묶음 전부. 카운트다운 중인 묶음마다 카운트다운 토스트를 띄운다. */
  bundles: readonly BundleSnapshot[];
  /** 보이는 되돌리기 토스트. 없으면 `null`. */
  undoToast: UndoToastState | null;
  /** 보이는 게시 실패 토스트. 띄운 순서다. */
  failedToasts: readonly FailedToastState[];
  /** 보이는 멈춘 게시 토스트. 띄운 순서다. */
  stoppedToasts: readonly StoppedToastState[];
  /** 보이는 내보내기 토스트. 띄운 순서다. */
  exportToasts: readonly ExportToastState[];
  /** 되돌리기 토스트의 [되돌리기]를 눌렀다. */
  onUndo: (toast: UndoToastState) => void;
  /** 카운트다운 토스트의 [취소]를 눌렀다. */
  onCancelPost: (bundleId: number) => void;
  /** 멈춘 게시 토스트의 [되돌리기]나 [보기]를 눌렀다. */
  onStoppedAction: (toast: StoppedToastState) => void;
  /** 게시 실패 토스트의 [보기]를 눌렀다. */
  onFailedView: (toast: FailedToastState) => void;
  /** 토스트의 [닫기]를 눌렀다. */
  onDismiss: (kind: ToastKind, key: number) => void;
}

/**
 * 창 아래 토스트 자리. 카운트다운 토스트, 멈춘 게시 토스트, 게시 실패 토스트, 내보내기 토스트, 되돌리기 토스트 순으로 쌓는다.
 * 자리는 토스트가 없어도 비워 둔 채 그려 둔다. 글과 함께 새로 생기는 안내 영역은 화면 낭독기가 놓치기 쉬워서다.
 * 카운트다운을 뺀 토스트는 오류를 알리거나 행동 버튼이 있으므로 저절로 사라지지 않고 [닫기]로 닫는다.
 * 카운트다운 토스트는 main의 묶음 상태를, 멈춘 게시·게시 실패 토스트는 main의 알림을 따르므로 다른 묶음을 보고 있어도 뜬다.
 * 게시를 누를 때의 확인이 게시를 멈추면 카운트다운 토스트가 사라지고 그 자리에 멈춘 게시 토스트가 뜬다.
 */
export function ToastStack({ bundles, undoToast, failedToasts, stoppedToasts, exportToasts, onUndo, onCancelPost, onStoppedAction, onFailedView, onDismiss }: ToastStackProps) {
  /** 카운트다운 중인 묶음과 카운트다운이 끝날 시각. */
  const countdowns = bundles.flatMap((bundle) => (bundle.posting?.phase === 'countdown' ? [{ bundle, endsAt: bundle.posting.endsAt }] : []));
  /** 게시 실패 토스트와 그 묶음. 그사이 사라진 묶음은 뺀다. */
  const failures = failedToasts.flatMap((toast) => {
    /** 게시하지 못한 묶음. */
    const bundle = bundles.find((item) => item.id === toast.bundleId);
    return bundle ? [{ key: toast.key, bundle }] : [];
  });
  return (
    <div className="toast-stack" role="status">
      {countdowns.map(({ bundle, endsAt }) => (
        <CountdownToast key={`${bundle.id}-${endsAt}`} bundle={bundle} endsAt={endsAt} onCancel={() => onCancelPost(bundle.id)} />
      ))}
      {stoppedToasts.map((toast) => (
        <div key={toast.key} className="toast">
          <span>{postStoppedToastText(toast.stop)}</span>
          <button type="button" className="btn link" onClick={() => onStoppedAction(toast)}>
            {postStoppedAction(toast.stop) === 'restore' ? '되돌리기' : '보기'}
          </button>
          <ToastCloseButton onClick={() => onDismiss('stopped', toast.key)} />
        </div>
      ))}
      {failures.map(({ key, bundle }) => (
        // 게시 실패는 급한 오류라 안내 영역의 차분한 알림 대신 바로 읽히게 한다.
        <div key={key} className="toast" role="alert">
          <span className="toast-line">{postFailedToastText(bundle)}</span>
          <button type="button" className="btn link" onClick={() => onFailedView({ key, bundleId: bundle.id })}>
            보기
          </button>
          <ToastCloseButton onClick={() => onDismiss('failed', key)} />
        </div>
      ))}
      {exportToasts.map((toast) => (
        <div key={toast.key} className="toast">
          <span>{exportToastText(toast.fileName, toast.existing, toast.missingImages)}</span>
          {toast.fileName !== null && !toast.existing && (
            <button type="button" className="btn link" onClick={() => sendOpenExport(toast.target)}>
              파일 위치 보기
            </button>
          )}
          <ToastCloseButton onClick={() => onDismiss('export', toast.key)} />
        </div>
      ))}
      {undoToast && <UndoToast toast={undoToast} onUndo={() => onUndo(undoToast)} onClose={() => onDismiss('undo', 0)} />}
    </div>
  );
}

/** 토스트의 [닫기]. */
function ToastCloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn link toast-close" onClick={onClick}>
      닫기
    </button>
  );
}

/** 카운트다운 토스트에 넘기는 값. */
interface CountdownToastProps {
  /** 카운트다운 중인 묶음. */
  bundle: BundleSnapshot;
  /** 카운트다운이 끝나 게시 요청을 보낼 시각(Unix epoch 밀리초). */
  endsAt: number;
  /** [취소]를 눌렀다. */
  onCancel: () => void;
}

/** [게시]를 누른 뒤 5초 동안 뜨는 토스트. 남은 초와 [취소]를 보인다. 확인 창은 따로 없다. */
function CountdownToast({ bundle, endsAt, onCancel }: CountdownToastProps) {
  /** 카운트다운의 남은 초. */
  const secondsLeft = useSecondsLeft(endsAt) ?? 0;
  /** 화면 낭독기에 한 번 읽힐 안내. 처음 남은 초로 고정해, 초가 바뀔 때마다 다시 읽히지 않게 한다. */
  const [announcement] = useState(() => `${countdownToastText(bundle, secondsLeft)}. [취소]를 누르면 게시하지 않습니다.`);
  /** 카운트다운의 [취소]. */
  const cancelRef = useRef<HTMLButtonElement>(null);

  // 누른 [게시]는 게시 중이 되며 사라져 초점을 잃는다. 5초 안에 키보드로도 취소할 수 있게 뜨자마자 초점을 준다.
  useEffect(function focusCancelOnCountdownStart() {
    cancelRef.current?.focus();
  }, []);

  // 매초 바뀌는 글은 낭독에서 숨기고, 고정한 안내만 안내 영역이 읽게 한다.
  return (
    <div className="toast">
      <span className="visually-hidden">{announcement}</span>
      <span aria-hidden="true">{countdownToastText(bundle, secondsLeft)}</span>
      <button ref={cancelRef} type="button" className="btn link" onClick={onCancel}>
        취소
      </button>
    </div>
  );
}

/** 되돌리기 토스트에 넘기는 값. */
interface UndoToastProps {
  /** 보일 토스트. */
  toast: UndoToastState;
  /** [되돌리기]를 눌렀다. */
  onUndo: () => void;
  /** [닫기]를 눌렀다. */
  onClose: () => void;
}

/** 묶음이나 진단을 완료한 직후 창 아래에 뜨는 토스트. [되돌리기]로 살릴 수 있고, [닫기]를 누를 때까지 남는다. 오류 제목은 길 수 있어 한 줄로 두고 넘치면 줄인다. */
function UndoToast({ toast, onUndo, onClose }: UndoToastProps) {
  return (
    <div className="toast">
      <span className="toast-line">{toast.text}</span>
      <button type="button" className="btn link" onClick={onUndo}>
        되돌리기
      </button>
      <ToastCloseButton onClick={onClose} />
    </div>
  );
}
