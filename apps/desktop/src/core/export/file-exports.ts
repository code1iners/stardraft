import { access } from 'node:fs/promises';
import { basename } from 'node:path';
import { errorFields, type LogFields, type Logger } from '../logging/logger';
import { SerialQueue } from '../serial-queue';
import type { ExportedFile } from './export-file';

/** 내보내기 흐름에 필요한 것. */
export interface FileExportsOptions {
  /** 파일을 OS 파일 관리자(Finder, 탐색기)에서 선택해 보인다. 못 열면 오류를 던져도 된다. */
  reveal: (path: string) => void | Promise<void>;
  /** 진단 로그. 폴더 경로와 파일 이름은 남기지 않는다. */
  logger: Logger;
  /** 로그 사건 이름의 앞부분. */
  logScope: string;
  /** 내보낸 항목의 ID를 남길 로그 필드 이름. */
  idField: string;
}

/** 내보내기 한 번에 할 일. */
export interface FileExportJob {
  /** 지금과 같은 내용을 담아 이미 내보낸 파일의 경로. 그런 기록이 없으면 `null`이다. */
  sameContentPath: string | null;
  /** 파일을 새로 만들고 내보낸 기록을 남긴다. */
  create: () => Promise<ExportedFile>;
}

/** 내보내기의 결과. */
export interface FileExportResult extends ExportedFile {
  /** 이미 내보낸 파일을 보여 주기만 했으면 `true`, 파일을 새로 만들었으면 `false`. */
  existing: boolean;
}

/** 내보내기를 하나씩 하고, 기존 파일을 보일지 새로 만들지 정하고, 그 파일을 파일 관리자에서 선택해 보인다. 파일의 내용과 내보낸 기록은 부른 쪽이 맡는다. */
export class FileExports {
  /** 내보내기를 하나씩 한다. 같은 이름을 두고 겹쳐 다투지 않게 한다. */
  private readonly lane = new SerialQueue();
  /** 항목마다 끝나지 않은 내보내기 수. 차례를 기다리는 것도 센다. */
  private readonly running = new Map<number, number>();
  /** 내보내는 중인 항목이 바뀌면 부르는 함수. */
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: FileExportsOptions) {}

  /** 항목을 내보내는 중인지 본다. 앞선 내보내기를 기다리는 동안도 내보내는 중이다. */
  isExporting(id: number): boolean {
    return this.running.has(id);
  }

  /** 내보내는 중인 항목이 바뀔 때마다 `listener`를 부른다. 돌려준 함수를 부르면 멈춘다. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 차례가 오면 `prepare`로 할 일을 정한다. 내보낼 것이 없으면(`null`) 아무것도 하지 않고 `null`이다.
   * 같은 내용의 파일이 아직 있으면 새로 만들지 않고 그 파일을 보인다. 사용자가 파일을 고쳤을 수 있어 건드리지 않는다.
   * 파일을 만들지 못하면 오류를 던진다. `id`는 내보낼 항목의 ID다.
   */
  async export(id: number, prepare: () => FileExportJob | null | Promise<FileExportJob | null>): Promise<FileExportResult | null> {
    this.count(id, 1);
    try {
      return await this.lane.run(async () => {
        /** 이번에 할 일. */
        const job = await prepare();
        if (!job) return null;
        /** 같은 내용으로 내보낸 파일 경로와, 새로 만드는 일. */
        const { sameContentPath, create } = job;
        // 같은 내용을 이미 내보냈고 그 파일이 아직 있나요?
        if (sameContentPath && (await fileExists(sameContentPath))) {
          this.options.logger.info(`${this.options.logScope}.existing-shown`, this.logFields(id));
          await this.reveal(id, sameContentPath);
          return { path: sameContentPath, fileName: basename(sameContentPath), existing: true };
        }
        /** 만든 파일. */
        const exported = await create();
        this.options.logger.info(`${this.options.logScope}.exported`, this.logFields(id));
        // 파일은 이미 만들었으므로 보이지 못해도 내보내기는 성공이다.
        await this.reveal(id, exported.path);
        return { ...exported, existing: false };
      });
    } finally {
      this.count(id, -1);
    }
  }

  /** 마지막으로 내보낸 파일을 다시 선택해 보인다. 경로가 없거나 파일이 그 경로에 없으면 아무것도 하지 않고 로그만 남긴다. */
  async openLastExport(id: number, path: string | undefined): Promise<void> {
    if (!path || !(await fileExists(path))) {
      this.options.logger.warn(`${this.options.logScope}.open-skipped`, this.logFields(id));
      return;
    }
    await this.reveal(id, path);
  }

  /** 항목의 끝나지 않은 내보내기 수를 바꾼다. 내보내는 중인지가 달라졌으면 듣는 쪽에 알린다. */
  private count(id: number, delta: 1 | -1): void {
    /** 바꾸기 전의 수. */
    const before = this.running.get(id) ?? 0;
    /** 바꾼 뒤의 수. */
    const after = before + delta;
    if (after === 0) this.running.delete(id);
    else this.running.set(id, after);
    if ((before === 0) !== (after === 0)) for (const listener of this.listeners) listener();
  }

  /** 어느 항목의 내보내기인지 가리는 로그 필드. */
  private logFields(id: number): LogFields {
    return { [this.options.idField]: id };
  }

  /** 파일을 파일 관리자에서 보인다. 열지 못하면 로그만 남긴다. 오류 문구에 경로가 있을 수 있어 오류 이름과 코드만 남긴다. */
  private async reveal(id: number, path: string): Promise<void> {
    try {
      await this.options.reveal(path);
    } catch (error) {
      this.options.logger.warn(`${this.options.logScope}.reveal-failed`, { ...this.logFields(id), ...pathFreeErrorFields(error) });
    }
  }
}

/** 내보내기 오류의 로그 필드. 파일 오류의 문구에는 경로와 파일 이름이 섞이므로 오류 이름과 코드만 남긴다. */
export function pathFreeErrorFields(error: unknown): LogFields {
  /** 오류 필드. */
  const fields = errorFields(error);
  return { errorName: fields.errorName ?? null, errorCode: fields.errorCode ?? null };
}

/** 파일이 그 경로에 있는지 본다. */
async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
