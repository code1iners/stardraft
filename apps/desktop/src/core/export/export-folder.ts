import { mkdir } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { errorFields, type Logger } from '../logging/logger';
import type { SettingsStore } from '../ports/settings-store';
import { SerialQueue } from '../serial-queue';
import { pathFreeErrorFields } from './file-exports';

/** 내보낼 폴더를 두는 설정 키. */
export type ExportFolderSettingKey = 'diagnosisReportFolder' | 'draftExportFolder';

/** 내보낼 폴더 설정에 필요한 것. */
export interface ExportFolderOptions {
  /** 폴더를 두는 설정 저장소. */
  settingsStore: SettingsStore;
  /** 고르지 않았을 때의 폴더. */
  defaultFolder: string;
  /** 진단 로그. 폴더 경로는 남기지 않는다. */
  logger: Logger;
}

/** 폴더마다 다른 것. */
export interface ExportFolderKind {
  /** 고른 폴더를 저장하는 설정 키. */
  settingKey: ExportFolderSettingKey;
  /** 로그 사건 이름의 앞부분. */
  logScope: string;
}

/**
 * 내보낼 폴더 설정 하나. 앱 전체 설정이고, 고르지 않았으면 기본 폴더다.
 * 바꾸는 즉시 `settings.json`에 저장하고 알린다.
 */
export class ExportFolder {
  /** 설정에서 읽어 둔 값. 고르지 않았으면 `null`. */
  private saved: string | null = null;
  /** 설정을 읽고 저장하는 일을 하나씩 하는 줄. */
  private readonly lane = new SerialQueue();
  /** 값이 바뀔 때 부를 함수. */
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: ExportFolderOptions & ExportFolderKind) {}

  /** 저장된 폴더를 읽는다. 절대 경로가 아닌 값(손으로 고친 파일)은 고르지 않은 것으로 읽는다. */
  async load(): Promise<void> {
    this.saved = validFolder((await this.options.settingsStore.load())[this.options.settingKey]);
  }

  /** 지금 내보낼 폴더. 고르지 않았으면 기본 폴더다. */
  path(): string {
    return this.saved ?? this.options.defaultFolder;
  }

  /** 기본 폴더를 쓰는 중인지 본다. */
  isDefault(): boolean {
    return this.saved === null;
  }

  /** 값이 바뀔 때마다 `listener`를 부른다. 돌려준 함수를 부르면 그만 부른다. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * 지금 폴더를 OS 파일 관리자로 연다. 아직 없으면 만들어서 연다. `openPath`는 실패하면 OS의 오류 문구를, 성공하면 빈 문자열을 돌려준다.
   * 열지 못하면 로그만 남긴다. 오류 문구에는 경로가 섞이므로 오류 이름과 코드만 남긴다.
   */
  async open(openPath: (path: string) => Promise<string>): Promise<void> {
    /** 열 폴더. */
    const path = this.path();
    try {
      await mkdir(path, { recursive: true });
      if (await openPath(path)) this.options.logger.warn(`${this.options.logScope}.open-failed`);
    } catch (error) {
      this.options.logger.warn(`${this.options.logScope}.open-failed`, pathFreeErrorFields(error));
    }
  }

  /** 폴더를 바꾼다. 절대 경로가 아니면 받지 않는다. 기본 폴더와 같은 경로를 고르면 고르지 않은 것으로 둔다. 저장하지 못하면 로그만 남기고 그대로 둔다. */
  set(path: string): Promise<void> {
    return this.lane.run(async () => {
      /** 저장할 값. */
      const next = validFolder(path);
      if (next === null) {
        this.options.logger.warn(`${this.options.logScope}.rejected`);
        return;
      }
      /** 기본 폴더와 같으면 `null`로 저장한다. */
      const stored = next === this.options.defaultFolder ? null : next;
      if (stored === this.saved) return;
      try {
        // 다른 칸의 변경을 덮지 않게 저장 직전에 설정을 다시 읽는다.
        /** 저장 직전의 설정. */
        const settings = await this.options.settingsStore.load();
        await this.options.settingsStore.save({ ...settings, [this.options.settingKey]: stored });
      } catch (error) {
        this.options.logger.error(`${this.options.logScope}.save-failed`, errorFields(error));
        return;
      }
      this.saved = stored;
      this.options.logger.info(`${this.options.logScope}.changed`);
      for (const listener of this.listeners) listener();
    });
  }
}

/** 설정에서 읽은 폴더 값. 비어 있지 않은 절대 경로만 받는다. */
function validFolder(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && isAbsolute(value) ? value : null;
}
