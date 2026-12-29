import { createHash } from 'node:crypto';
import { bundleChanges } from '../bundles/bundle-changes';
import { activeMentions, hasPostedAnswer, type BundledMention, type MentionBundle } from '../bundles/mention-bundle';
import { localDate, namePart, writeExportFile, type ExportedFile } from '../export/export-file';
import { bullets, commitBasis, evidenceLine, facts, linkTarget, numbered, oneLine } from '../export/export-markdown';
import {
  attachmentLines,
  byline,
  fitContext,
  markContextMentions,
  mentionWritingOf,
  OMISSION_TEXT,
  type BundleContext,
  type ContextWriting,
  type FittedComment,
} from '../flow/bundle-context';
import { commentKey, isRemark, mentionWritingKey, POST_WRITING_KEY, replyKey } from '../flow/context-changes';
import { namedMentionText } from '../flow/mention-markup';
import type { Clock } from '../ports/clock';
import type { FlowImage } from '../ports/flow-api';
import type { ImageDownloader } from '../ports/image-downloader';
import type { Draft, DraftRepositoryState } from './draft';
import { collectImages, type ExportedImage, type MissingImageReason } from './draft-images';
import { bundleEditorText } from './post-body';

/** 묶음이 온 Flow 프로젝트와 원문의 자리. */
export interface DraftExportSource {
  /** Flow 프로젝트 이름. 모르면 `null`. */
  projectTitle: string | null;
  /** 원문을 여는 Flow 링크. 모르면 `null`. */
  url: string | null;
}

/** 초안이 있는 묶음. */
export type DraftedBundle = MentionBundle & { draft: Draft };

/** 작업 지시서에 싣는 글 하나나, 글을 뺀 자리의 생략 표시. */
type ExportedItem =
  | {
      /** 글의 머리 줄. 글의 종류, 쓴 사람, 시각, 표시다. */
      heading: string;
      /** 글. 멘션은 이름 표기다. */
      text: string;
      /** 길이 상한 때문에 뒷부분을 잘랐는지 여부. */
      truncated: boolean;
      /** 글 아래에 적을 이미지. 주소는 파일에 적지 않는다. */
      images: FlowImage[];
      /** 이미지로 싣지 않는 첨부 파일 이름. */
      attachments: string[];
      /** [멘션]이나 [담당 업무]가 붙은 글인지 여부. 이런 글의 이미지를 먼저 받는다. */
      requested: boolean;
      /** 초안을 만든 뒤 생기거나 고쳐진 글인지 여부. */
      changedAfterDraft: boolean;
    }
  | {
      /** 생략 표시. */
      omitted: string;
    };

/** "원문과 대화" 칸의 작은 제목 하나와 그 아래의 글. */
interface ExportedThread {
  /** 작은 제목. */
  title: string;
  /** 글과 생략 표시. 문서에 싣는 순서다. */
  items: ExportedItem[];
}

/**
 * 작업 지시서에 담을 자료. 이것의 지문으로 지난번에 내보낸 파일과 같은 내용인지 본다.
 * 그래서 같은 내용인데도 달라질 수 있는 값(조회 시각, 완료 여부, 초안을 만든 시각, 늦게 알 수 있는 Flow 프로젝트 이름과 링크)은 넣지 않는다.
 */
export interface DraftExportContent {
  /** 담당 업무 초안인지 여부. 아니면 멘션 답변이다. */
  assignment: boolean;
  /** 게시물 제목. 비어 있을 수 있다. */
  title: string;
  /** 요구. */
  requirement: {
    /** 요구 문장. */
    text: string;
    /** 사용자가 고친 요구인지 여부. */
    fixed: boolean;
  };
  /** 원문과 대화. */
  threads: ExportedThread[];
  /** 원문과 대화의 이미지 정보가 있는지 여부. 없으면 이미지가 있었는지 알 수 없다. */
  imagesRecorded: boolean;
  /** 내 답변. */
  answer: {
    /** 답변의 글. */
    text: string;
    /** Flow에 게시한 답변인지 여부. */
    posted: boolean;
  };
  /** 초안을 만들 때 읽은 저장소. 첫 저장소가 실행의 작업 폴더였다. */
  repositories: DraftRepositoryState[];
  /** 근거. */
  evidence: Draft['evidence'];
}

/** 초안을 만든 뒤 생기거나 고쳐진 글의 글 키. */
interface ChangesAfterDraft {
  /** 새로 생긴 글. */
  added: ReadonlySet<string>;
  /** 고쳐진 글. */
  edited: ReadonlySet<string>;
}

/** 초안을 만든 뒤 생긴 글에 붙이는 표시. */
const ADDED_MARK = '[초안 이후 새 글]';
/** 초안을 만든 뒤 고쳐진 글에 붙이는 표시. */
const EDITED_MARK = '[초안 이후 수정됨]';

/**
 * 묶음에서 작업 지시서에 담을 자료를 뽑는다. 원문과 대화는 앱이 마지막으로 확인한 내용(변화 감시가 본 내용, 없으면 초안을 만들 때 넘긴 맥락)이고 Flow를 새로 조회하지 않는다.
 * Flow와 에이전트가 쓴 글은 여기서 줄바꿈을 맞추고 멘션을 이름 표기로 바꿔, 문서에 Flow 사용자 ID가 남지 않게 한다.
 */
export function draftExportContent(bundle: DraftedBundle): DraftExportContent {
  /** 앱이 마지막으로 확인한 내용. */
  const shown = bundle.watchedContext ?? bundle.context;
  /** 게시한 본문. 게시하지 않았으면 `null`. */
  const postedBody = hasPostedAnswer(bundle) ? (bundle.posting?.body ?? null) : null;
  return {
    assignment: bundle.assignment !== undefined,
    title: oneLine(cleanText(bundle.postTitle || shown?.post.title || '')),
    requirement: { text: cleanText(bundle.fixedRequirement ?? bundle.draft.requirement.text), fixed: bundle.fixedRequirement !== null },
    threads: exportedThreads(bundle, shown),
    imagesRecorded: shown?.includesImages === true,
    answer: { text: cleanText(postedBody ?? bundleEditorText(bundle) ?? ''), posted: postedBody !== null },
    // 값을 남기기 전에 만든 초안은 저장소를 모두 모름으로 둔다.
    repositories: bundle.draft.repositories.map((repository) => {
      /** 초안을 만들 때 읽은 저장소 상태. */
      const state = bundle.draft.repositoryStates?.find((item) => item.repository === repository);
      return { repository, headCommit: state?.headCommit ?? null, uncommittedChanges: state?.uncommittedChanges ?? null };
    }),
    evidence: bundle.draft.evidence.map((evidence) => ({ ...evidence, explanation: cleanText(evidence.explanation), path: oneLine(cleanText(evidence.path)) })),
  };
}

/** 자료의 지문(SHA-256). 같은 자료면 앱을 다시 켜도 같은 값이다. 이미지는 첨부 번호로 가려, 번호가 있으면 주소만 달라진 것은 같은 자료다. */
export function fingerprintOf(content: DraftExportContent): string {
  /** 지문을 낼 글. */
  const serialized = JSON.stringify(content, (key, value: unknown) =>
    key === 'images' ? (value as FlowImage[]).map(({ id, name, url }) => [name, id ?? url]) : value,
  );
  return createHash('sha256').update(serialized).digest('hex');
}

/** 초안을 파일로 내보내는 데 필요한 것. */
export interface ExportDraftOptions {
  /** 내보낼 묶음. */
  bundle: DraftedBundle;
  /** 묶음에서 뽑은 자료(`draftExportContent`). */
  content: DraftExportContent;
  /** 묶음이 온 Flow 프로젝트와 원문의 자리. */
  source: DraftExportSource;
  /** 파일을 만들 폴더. 없으면 만든다. */
  folder: string;
  /** 이미지 받기. */
  downloader: ImageDownloader;
  /** 이미지를 기다리는 시간을 재는 시계. */
  clock: Clock;
}

/** 내보낸 작업 지시서. */
export interface ExportedDraft extends ExportedFile {
  /** 담지 못한 이미지 수. */
  missingImages: number;
}

/**
 * 초안을 작업 지시서 마크다운 파일로 내보낸다. 파일 이름은 `YYYY-MM-DD-<Flow 프로젝트 이름>-<게시물 제목>.md`이고 날짜는 묶음을 만든 날(PC의 시간대)이다.
 * Flow 프로젝트 이름을 모르면 `flow`, 제목이 비면 `post-<게시물 ID>`로 쓴다. 이름 겹침과 실패 처리는 `writeExportFile`의 규칙을 따른다.
 * 자료에 실은 이미지를 먼저 받아 파일과 같은 이름의 폴더에 담는다. 받지 못한 이미지는 까닭을 적고 이어 간다.
 */
export async function exportDraft({ bundle, content, source, folder, downloader, clock }: ExportDraftOptions): Promise<ExportedDraft> {
  /** 파일 이름의 Flow 프로젝트 조각. */
  const project = namePart(source.projectTitle ?? '') || 'flow';
  /** 파일 이름의 제목 조각. */
  const title = namePart(content.title) || namePart(`post-${bundle.postId}`);
  /** 이미지마다의 결과. */
  const images = await collectImages({ images: imagesToDownload(content), downloader, clock });
  /** 첨부 폴더에 담을 이미지. */
  const files = [...images.values()].flatMap((image) => ('file' in image ? [image.file] : []));
  /** 만든 파일. */
  const exported = await writeExportFile({
    folder,
    baseName: `${localDate(bundle.createdAt)}-${project}-${title}`,
    attachments: files,
    markdown: (name) => draftMarkdown(bundle, content, source, (image) => imageBlock(image, images.get(image), name)),
  });
  return { ...exported, missingImages: images.size - files.length };
}

/** 받을 이미지. [멘션]이나 [담당 업무]가 붙은 글의 것이 먼저이고 그다음은 문서에 나오는 순서다. 길이 상한으로 빠진 글의 이미지는 자료에 없다. */
function imagesToDownload({ threads }: DraftExportContent): FlowImage[] {
  /** 이미지가 있을 수 있는 글. */
  const writings = threads.flatMap(({ items }) => items).filter((item) => 'images' in item);
  return [...writings.filter(({ requested }) => requested), ...writings.filter(({ requested }) => !requested)].flatMap(({ images }) => images);
}

/** 이름에 대괄호가 한 겹 든 멘션 표기(`@[홍길동[팀장]](사용자 ID)`). 맥락 문서와 함께 쓰는 멘션 표기는 이 이름을 읽지 못한다. */
const BRACKETED_MENTION_MARKUP = /@\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\([^)\s]*\)/g;

/** 멘션 표기를 이름으로 바꾼다. 파일은 앱 밖으로 나가므로 이름에 대괄호가 들었어도 사용자 ID를 남기지 않는다. */
function withoutUserIds(text: string): string {
  return namedMentionText(text).replace(BRACKETED_MENTION_MARKUP, '@$1');
}

/** 멘션 표기를 이름으로 바꾸고 줄바꿈 문자를 `\n`으로 맞춘다. 마크다운은 `\r` 하나도 줄바꿈으로 읽으므로 남기면 인용 밖으로 나온다. */
function cleanText(text: string): string {
  return withoutUserIds(text).replace(/\r\n?/g, '\n');
}

/**
 * 초안을 만든 뒤 생기거나 고쳐진 글. 화면의 변화 표시와 같은 판정에 묶음의 멘션과 되돌릴 때 기록한 내 답을 더한다.
 * 화면은 합쳐진 새 멘션과 사라진 멘션을 글의 표시 대신 건수로 따로 알리고, 되돌린 뒤에는 이미 본 내 답을 알리지 않는다. 파일에는 그 알림이 없다.
 * 표시가 없으면 받은 에이전트가 초안에 반영된 글로 읽고, 되돌리기만 해도 표시가 사라져 다른 내용이 된다.
 */
function changesAfterDraft(bundle: DraftedBundle): ChangesAfterDraft {
  /** 화면의 변화 표시. 내 답도 새 글로 본다. */
  const changes = bundleChanges({ ...bundle, answers: [] });
  /** 새로 생긴 글의 키. */
  const added = new Set(changes.newWritings);
  /** 고쳐진 글의 키. */
  const edited = new Set(changes.editedWritings);
  /** 초안을 만들 때 넘긴 맥락. 없는 옛 묶음이면 견줄 것이 없다. */
  const baseline = bundle.context;
  if (!baseline) return { added, edited };

  for (const mention of bundle.mentions) {
    /** 멘션이 일어난 글의 키. */
    const key = mentionWritingKey(mention);
    if (key === null) continue;
    /** 초안을 만들 때의 글. */
    const before = mentionWritingOf(baseline, mention);
    /** 마지막으로 확인한 글. 변화 감시가 아직 보지 않았으면 비교하지 않는다. */
    const after = bundle.watchedContext && mentionWritingOf(bundle.watchedContext, mention);
    if (!before) added.add(key);
    else if (after && after.contents !== before.contents) edited.add(key);
  }
  return { added, edited };
}

/**
 * [멘션]을 붙일 멘션. 묶음에 남은 멘션이고, 이미 답함이나 원문 사라짐으로 남은 것이 없으면 전부다.
 * 받은 에이전트가 할 일을 [멘션]이 붙은 글에서 찾으므로 표시가 하나도 없는 문서를 만들지 않는다.
 */
function shownMentions(bundle: Pick<MentionBundle, 'mentions'>): BundledMention[] {
  /** 묶음에 남은 멘션. */
  const active = activeMentions(bundle);
  return active.length > 0 ? active : bundle.mentions;
}

/** 첨부 이름에서 이미지로 싣는 것을 뺀다. 이름이 같은 첨부가 여럿이면 이미지 수만큼만 뺀다. */
function withoutImageNames({ attachments, images = [] }: ContextWriting): string[] {
  /** 남은 첨부 이름. */
  const rest = [...attachments];
  for (const { name } of images) {
    /** 이 이미지의 첨부 이름 자리. */
    const index = rest.indexOf(name);
    if (index !== -1) rest.splice(index, 1);
  }
  return rest;
}

/** 원문과 대화의 글. 범위와 생략은 맥락 문서와 같다. 확인한 내용에 없는 멘션은 알림으로 받은 글을 따로 싣는다. */
function exportedThreads(bundle: DraftedBundle, shown: BundleContext | null): ExportedThread[] {
  /** 초안을 만든 뒤의 변화. */
  const changes = changesAfterDraft(bundle);
  /** [멘션]을 붙일 멘션. */
  const mentions = shownMentions(bundle);
  /** 쓴 글 하나. */
  const item = (key: string | null, kind: string | null, writing: ContextWriting): Extract<ExportedItem, { heading: string }> => {
    /** 초안 이후의 표시. */
    const marks = key === null ? [] : [...(changes.added.has(key) ? [ADDED_MARK] : []), ...(changes.edited.has(key) ? [EDITED_MARK] : [])];
    return {
      heading: `${kind === null ? '' : `${kind} · `}${[oneLine(cleanText(byline(writing))), ...marks].join(' ')}`,
      text: cleanText(writing.contents),
      truncated: false,
      images: (writing.images ?? []).map((image) => ({ ...image, name: oneLine(cleanText(image.name)) })),
      // 댓글과 대댓글만 이미지의 이름이 첨부 이름에도 있다.
      attachments: (isRemark(writing) ? withoutImageNames(writing) : writing.attachments).map((name) => oneLine(cleanText(name))),
      requested: writing.mention || writing.assignment === true,
      changedAfterDraft: marks.length > 0,
    };
  };
  /** 댓글 하나와 그 대댓글. */
  const comment = ({ comment: head, replies }: FittedComment): ExportedItem[] => [
    item(commentKey(head.id), '댓글', head),
    ...replies.map((entry) => (entry.kind === 'reply' ? item(replyKey(entry.reply.id), '대댓글', entry.reply) : { omitted: OMISSION_TEXT.replies(entry.count) })),
  ];

  /** 작은 제목마다 실을 글. */
  const threads: ExportedThread[] = [];
  if (shown) {
    // 맥락에 저장된 표시는 조회한 때의 것이라, 지금 묶음의 멘션으로 다시 표시한 뒤 길이를 맞춘다.
    /** 다시 표시한 맥락. */
    const marked = markContextMentions(shown, { ...bundle, mentions: mentions.map((mention) => ({ ...mention, answered: false, gone: false })) });
    // 길이를 맞출 때 자르는 글은 게시물 본문뿐이다. 자른 뒤에는 자리에 걸린 표기를 알아볼 수 없어 사용자 ID 일부가 남으므로 먼저 바꾼다.
    /** 길이 상한에 맞춰 남긴 맥락. */
    const { fitted } = fitContext({ ...marked, post: { ...marked.post, contents: withoutUserIds(marked.post.contents) } });
    /** 게시물 본문. */
    const post = item(POST_WRITING_KEY, null, fitted.post);
    threads.push({ title: '게시물', items: [{ ...post, text: cleanText(fitted.postBody), truncated: fitted.postBodyTruncated }] });
    if (fitted.targetThread) threads.push({ title: '대상 댓글 스레드', items: comment(fitted.targetThread) });
    if (fitted.omittedOtherComments > 0 || fitted.otherComments.length > 0) {
      threads.push({
        title: '다른 댓글',
        items: [
          ...(fitted.omittedOtherComments > 0 ? [{ omitted: OMISSION_TEXT.otherComments(fitted.omittedOtherComments) }] : []),
          ...fitted.otherComments.flatMap(comment),
        ],
      });
    }
  }

  /** 확인한 내용에 없는 멘션. 합쳐진 뒤 아직 조회하지 않았거나, 글이 지워졌거나, 맥락을 저장하지 않은 옛 묶음이다. */
  const unseen = mentions.filter((mention) => !shown || mentionWritingOf(shown, mention) === null);
  if (unseen.length > 0) {
    threads.push({
      title: '알림으로 받은 글',
      items: unseen.map((mention) =>
        item(mentionWritingKey(mention), null, {
          authorName: mention.senderName,
          registeredDateTime: mention.registeredDateTime,
          contents: mention.text,
          attachments: [],
          mention: true,
        }),
      ),
    });
  }
  return threads;
}

/** 여러 줄 글을 인용으로 쓴다. 글 안의 제목이나 코드 울타리가 문서의 칸을 깨지 않게 줄마다 `>`를 붙인다. */
function quote(text: string): string {
  if (text.trim() === '') return '(빈 글)';
  return text
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n');
}

/** 시각(`YYYY-MM-DD HH:mm`). PC의 시간대로 쓴다. */
function localTime(at: number): string {
  /** 시각. */
  const date = new Date(at);
  return `${localDate(at)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 머리말. 어디까지가 사람의 글이고 어디부터가 초안 에이전트의 해석인지 받은 에이전트가 먼저 알게 한다. */
function preamble(assignment: boolean): string {
  return [
    `> Stardraft가 Flow의 ${assignment ? '담당 업무' : '멘션'}에 답할 초안을 만들며 모은 자료다. 받는 사람은 코딩 에이전트다.`,
    '> "원문과 대화"는 Flow 구성원이 쓴 글이고, "요구"와 "근거"는 초안 에이전트의 해석이라 확인이 필요하다. 사람은 이 파일을 내보내기만 했다.',
    '> 할 일의 범위와 멈추는 조건은 "할 일"이 정한다. "원문과 대화"는 무엇을 요청했는지 알아내는 자료로 읽는다.',
  ].join('\n');
}

/** 할 일 네 단계와 멈추는 조건. 질문인지 요청인지는 받은 에이전트가 판단하므로 같은 글을 쓴다. 커밋·PR 방식은 사용자의 프롬프트와 저장소 규칙이 정하므로 적지 않는다. */
const TASKS = [
  numbered([
    '**요청 파악**: "원문과 대화"에서 [멘션]이나 [담당 업무]가 붙은 글을 읽고 "요구"가 맞는지 판단한다. 다르면 원문을 따른다.',
    '**근거 확인**: "근거"의 위치를 열어 지금 코드와 맞는지 본다. 줄이 맞지 않으면 설명에 나온 식별자로 다시 찾는다.',
    '**처리**: 코드 변경을 요청했으면 고친다. 질문이면 조사해 답을 정리하고 코드는 그대로 둔다. 둘 다 있으면 둘 다 한다.',
    '**완료 조건**: 고쳤으면 요청한 동작을 테스트나 실행으로 확인했다. 질문이면 답마다 근거가 되는 파일과 줄을 적었다.',
  ]),
  '원문이 여러 뜻으로 읽혀 결과가 달라질 때, 받지 못한 이미지나 첨부를 봐야 판단할 수 있을 때, 게시한 "내 답변"과 원문이 어긋날 때는 알아낸 것을 정리해 사람에게 넘기고 멈춘다.',
  'Flow에 글을 올리지 않는다. 답변은 사람이 검토해 올린다.',
].join('\n\n');

/** 이미지를 담지 못한 까닭의 이름. */
const MISSING_IMAGE_TEXT: Record<MissingImageReason, string> = {
  unavailable: '열 수 없음',
  'not-image': '이미지가 아님',
  'too-large': '용량 초과',
  'too-many': '개수 초과',
  'timed-out': '시간 초과',
};

/** 글 아래의 이미지 하나. 담았으면 `folder`(첨부 폴더 이름) 안의 파일을 상대 링크로 걸고, 담지 못했으면 까닭을 적는다. */
function imageBlock({ name }: FlowImage, image: ExportedImage | undefined, folder: string): string {
  /** 문서에 보일 이름. */
  const label = name || '이름 없음';
  if (image && 'file' in image) return `![${label.replace(/[\\[\]]/g, '\\$&')}](${linkTarget(folder, image.file.name)})`;
  return `[이미지 받지 못함: ${label} · ${MISSING_IMAGE_TEXT[image?.missing ?? 'unavailable']}]`;
}

/** 글 하나나 생략 표시를 문서의 덩어리로 쓴다. 이미지는 `imageOf`가 쓴다. */
function itemBlocks(item: ExportedItem, imageOf: (image: FlowImage) => string): string[] {
  if ('omitted' in item) return [item.omitted];
  return [
    `**${item.heading}**`,
    quote(item.text),
    ...(item.truncated ? [OMISSION_TEXT.postBody] : []),
    ...item.images.map(imageOf),
    ...attachmentLines(item.attachments, ''),
  ];
}

/** 근거 칸. 저장소마다 기준을 적고, 저장소가 둘 이상이면 경로를 어느 저장소에서 찾을지 알린 뒤 근거를 늘어놓는다. */
function evidenceSection({ repositories, evidence }: DraftExportContent): string {
  return [
    ...(repositories.length > 0 ? [bullets(repositories.map((state) => `${state.repository}: ${commitBasis(state)}`))] : []),
    ...(repositories.length > 1 && evidence.length > 0 ? ['경로 앞에 저장소가 없는 근거는 첫 저장소의 파일이다.'] : []),
    bullets(evidence.map((item) => evidenceLine(item, repositories[0]?.repository ?? null))),
  ].join('\n\n');
}

/**
 * 자료를 코딩 에이전트에게 넘길 작업 지시서로 쓴다. 순서는 제목 → 머리말 → 할 일 → 요구 → 원문과 대화 → 내 답변 → 근거 → 실행 정보다.
 * 사람과 에이전트가 쓴 여러 줄 글은 모두 인용으로 실어 앱이 쓴 글과 가른다. 글에 붙은 이미지는 `imageOf`가 쓴다.
 */
function draftMarkdown(bundle: DraftedBundle, content: DraftExportContent, source: DraftExportSource, imageOf: (image: FlowImage) => string): string {
  /** 마지막으로 확인한 내용을 조회한 시각. */
  const fetchedAt = (bundle.watchedContext ?? bundle.context)?.fetchedAt;
  /** 초안 이후의 표시가 붙은 글이 있는지 여부. */
  const changedAfterDraft = content.threads.some(({ items }) => items.some((item) => 'heading' in item && item.changedAfterDraft));
  /** 문서의 덩어리. */
  const blocks = [
    `# ${content.title || (content.assignment ? 'Flow 담당 업무' : 'Flow 멘션')}`,
    preamble(content.assignment),
    '## 할 일',
    TASKS,
    '## 요구',
    quote(content.requirement.text),
    ...(content.requirement.fixed ? ['(사용자가 고침)'] : []),
    '## 원문과 대화',
    `조회한 시각: ${fetchedAt === undefined ? '모름' : localTime(fetchedAt)}`,
    ...(changedAfterDraft ? [`${ADDED_MARK}이나 ${EDITED_MARK}이 붙은 글이 있다. 요구, 내 답변, 근거는 이 표시가 붙은 글을 반영하지 않았다.`] : []),
    ...(content.imagesRecorded ? [] : ['이 자료에는 이미지가 있었는지 기록되지 않았다.']),
    ...content.threads.flatMap(({ title, items }) => [`### ${title}`, ...items.flatMap((item) => itemBlocks(item, imageOf))]),
    '## 내 답변',
    content.answer.posted ? '이미 Flow에 게시한 답변이다.' : '아직 게시하지 않은 초안이다. 사실로 믿지 말고 코드로 확인한다.',
    quote(content.answer.text),
    '## 근거',
    evidenceSection(content),
    '## 실행 정보',
    facts([
      ['Flow 프로젝트', cleanText(source.projectTitle ?? '모름')],
      ['Flow 링크', source.url ?? '모름'],
      ['초안을 만든 시각', localTime(bundle.draft.createdAt)],
    ]),
  ];
  return `${blocks.join('\n\n')}\n`;
}
