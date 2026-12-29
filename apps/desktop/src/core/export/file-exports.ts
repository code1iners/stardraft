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

  constructor(private readonly options: FileExportsOptions) {}

  /**
   * 차례가 오면 `prepare`로 할 일을 정한다. 내보낼 것이 없으면(`null`) 아무것도 하지 않고 `null`이다.
   * 같은 내용의 파일이 아직 있으면 새로 만들지 않고 그 파일을 보인다. 사용자가 파일을 고쳤을 수 있어 건드리지 않는다.
   * 파일을 만들지 못하면 오류를 던진다. `logFields`는 무엇을 내보냈는지 가리는 로그 필드다.
   */
  export(logFields: LogFields, prepare: () => FileExportJob | null): Promise<FileExportResult | null> {
    return this.lane.run(async () => {
      /** 이번에 할 일. */
      const job = prepare();
      if (!job) return null;
      /** 같은 내용으로 내보낸 파일 경로와, 새로 만드는 일. */
      const { sameContentPath, create } = job;
      // 같은 내용을 이미 내보냈고 그 파일이 아직 있나요?
      if (sameContentPath && (await fileExists(sameContentPath))) {
        this.options.logger.info(`${this.options.logScope}.existing-shown`, logFields);
        await this.reveal(logFields, sameContentPath);
        return { path: sameContentPath, fileName: basename(sameContentPath), existing: true };
      }
      /** 만든 파일. */
      const exported = await create();
      this.options.logger.info(`${this.options.logScope}.exported`, logFields);
      // 파일은 이미 만들었으므로 보이지 못해도 내보내기는 성공이다.
      await this.reveal(logFields, exported.path);
      return { ...exported, existing: false };
    });
  }

  /** 마지막으로 내보낸 파일을 다시 선택해 보인다. 경로가 없거나 파일이 그 경로에 없으면 아무것도 하지 않고 로그만 남긴다. */
  async openLastExport(logFields: LogFields, path: string | undefined): Promise<void> {
    if (!path || !(await fileExists(path))) {
      this.options.logger.warn(`${this.options.logScope}.open-skipped`, logFields);
      return;
    }
    await this.reveal(logFields, path);
  }

  /** 파일을 파일 관리자에서 보인다. 열지 못하면 로그만 남긴다. 오류 문구에 경로가 있을 수 있어 오류 이름과 코드만 남긴다. */
  private async reveal(logFields: LogFields, path: string): Promise<void> {
    try {
      await this.options.reveal(path);
    } catch (error) {
      /** 오류 필드. 경로가 섞일 수 있는 문구는 쓰지 않는다. */
      const fields = errorFields(error);
      this.options.logger.warn(`${this.options.logScope}.reveal-failed`, { ...logFields, errorName: fields.errorName ?? null, errorCode: fields.errorCode ?? null });
    }
  }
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
