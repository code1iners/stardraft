import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** 내보낸 파일 하나. */
export interface ExportedFile {
  /** 내보낸 마크다운 파일의 절대 경로. */
  path: string;
  /** 파일 이름(확장자 포함). 토스트에 보인다. */
  fileName: string;
}

/** 파일 옆의 첨부 폴더에 담을 것 하나. */
export interface ExportAttachment {
  /** 첨부 폴더 안의 파일 이름. */
  name: string;
  /** 받은 경로에 첨부 파일을 만든다. */
  writeTo: (path: string) => Promise<void>;
}

/** 파일 하나를 만드는 데 필요한 것. */
export interface WriteExportFileOptions {
  /** 파일을 만들 폴더. 없으면 만든다. */
  folder: string;
  /** 번호를 붙이기 전의 파일 이름(확장자 없음). 파일 이름에 쓸 수 있는 글자만 담는다. */
  baseName: string;
  /** 첨부 폴더에 담을 것. 비어 있으면 첨부 폴더를 만들지 않는다. */
  attachments: readonly ExportAttachment[];
  /** 파일의 내용. 첨부를 상대 링크로 걸 수 있게, 번호까지 붙어 정해진 이름(첨부 폴더 이름)을 받는다. */
  markdown: (name: string) => string;
}

/** 파일 이름 한 조각의 최대 길이. */
const NAME_PART_MAX = 60;

/** 이름 번호를 이만큼까지 붙여 보고 그래도 겹치면 실패한다. 무한히 도는 것을 막는 상한이다. */
const MAX_NAME_ATTEMPTS = 1000;

/**
 * 마크다운 파일 하나를 내보낸다. 같은 이름이 있으면 덮어쓰지 않고 `-2`, `-3`을 붙인다.
 * 파일과 같은 이름의 폴더가 이미 있어도 그 이름은 건너뛰어 첨부가 섞이지 않게 한다.
 * 첨부가 있으면 파일과 같은 이름의 폴더에 담는다. 중간에 실패하면 이번에 만든 파일과 폴더를 지우고 오류를 던진다.
 */
export async function writeExportFile({ folder, baseName, attachments, markdown }: WriteExportFileOptions): Promise<ExportedFile> {
  await mkdir(folder, { recursive: true });
  /** 이름이 겹치지 않게 잡은 파일. 다른 내보내기와 겹쳐도 같은 이름을 쓰지 않게 배타적으로 만든다. */
  const reserved = await reserveFile(folder, baseName);
  /** 첨부를 담을 폴더. */
  const attachmentFolder = join(folder, reserved.name);
  try {
    if (attachments.length > 0) {
      await mkdir(attachmentFolder);
      for (const { name, writeTo } of attachments) await writeTo(join(attachmentFolder, name));
    }
    await reserved.handle.writeFile(markdown(reserved.name), 'utf8');
  } catch (error) {
    await reserved.handle.close().catch(() => {});
    await rm(reserved.path, { force: true });
    await rm(attachmentFolder, { recursive: true, force: true });
    throw error;
  }
  await reserved.handle.close();
  return { path: reserved.path, fileName: `${reserved.name}.md` };
}

/** 파일 이름에 쓸 수 없는 글자를 `-`로 바꾸고 공백은 `-`로 잇는다. 앞뒤의 `.`과 `-`는 떼고 길이를 줄인다. 남는 것이 없으면 빈 문자열이다. */
export function namePart(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex -- 제어 문자도 파일 이름에 넣지 않는다.
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .slice(0, NAME_PART_MAX)
      // 이모지 가운데에서 잘리면 반쪽 글자가 남는다. 디스크의 이름과 달라지고 링크 주소로 바꿀 수도 없어 뺀다.
      .replace(/\p{Surrogate}/gu, '')
      .replace(/^[.-]+|[.-]+$/g, '')
  );
}

/** 시각의 날짜(`YYYY-MM-DD`). PC의 시간대로 센다. */
export function localDate(at: number): string {
  /** 시각. */
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 이름을 잡아 둔 빈 파일. */
interface ReservedFile {
  /** 확장자를 뺀 이름. 첨부 폴더 이름도 이것이다. */
  name: string;
  /** 파일의 절대 경로. */
  path: string;
  /** 쓰기용으로 열어 둔 파일. 부른 쪽이 닫는다. */
  handle: Awaited<ReturnType<typeof open>>;
}

/** `base`, `base-2`, `base-3`… 순서로 아직 없는 이름을 찾아 빈 파일로 만들어 잡는다. 같은 이름의 폴더가 있는 이름은 건너뛴다. */
async function reserveFile(folder: string, base: string): Promise<ReservedFile> {
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    /** 이번에 시도할 이름. */
    const name = attempt === 1 ? base : `${base}-${attempt}`;
    if (await exists(join(folder, name))) continue;
    /** 이번에 시도할 파일 경로. */
    const path = join(folder, `${name}.md`);
    try {
      // `wx`는 파일이 이미 있으면 실패하므로 확인과 만들기 사이에 같은 이름이 생겨도 덮어쓰지 않는다.
      return { name, path, handle: await open(path, 'wx') };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error('내보낼 파일 이름을 정하지 못했습니다.');
}

/** 경로에 무언가(파일, 폴더, 깨진 링크)가 있는지 본다. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
