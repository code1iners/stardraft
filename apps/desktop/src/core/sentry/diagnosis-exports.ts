import { access } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { errorFields, type Logger } from '../logging/logger';
import type { Clock } from '../ports/clock';
import type { SettingsStore } from '../ports/settings-store';
import { SerialQueue } from '../serial-queue';
import { exportDiagnosisReport, type ExportedDiagnosisReport } from './diagnosis-export';
import type { SentryDiagnoses } from './sentry-diagnoses';
import { canExportDiagnosis, hasExportedCurrentReport } from './sentry-diagnosis';

/** 보고서를 내보낼 폴더 설정에 필요한 것. */
export interface DiagnosisReportFolderOptions {
  /** 폴더를 두는 설정 저장소. */
  settingsStore: SettingsStore;
  /** 고르지 않았을 때의 폴더(사용자 문서 폴더 아래 `Stardraft/Reports/Sentry`). */
  defaultFolder: string;
  /** 진단 로그. 폴더 경로는 남기지 않는다. */
  logger: Logger;
}

/**
 * 설정 "Sentry" 칸의 "보고서를 내보낼 폴더". 앱 전체 설정이고 하나뿐이다. 고르지 않았으면 기본 폴더다.
 * 바꾸는 즉시 `settings.json`에 저장하고 알린다.
 */
export class DiagnosisReportFolder {
  /** 설정에서 읽어 둔 값. 고르지 않았으면 `null`. */
  private saved: string | null = null;
  /** 설정을 읽고 저장하는 일을 하나씩 하는 줄. */
  private readonly lane = new SerialQueue();
  /** 값이 바뀔 때 부를 함수. */
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: DiagnosisReportFolderOptions) {}

  /** 저장된 폴더를 읽는다. 절대 경로가 아닌 값(손으로 고친 파일)은 고르지 않은 것으로 읽는다. */
  async load(): Promise<void> {
    this.saved = validFolder((await this.options.settingsStore.load()).diagnosisReportFolder);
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

  /** 폴더를 바꾼다. 절대 경로가 아니면 받지 않는다. 기본 폴더와 같은 경로를 고르면 고르지 않은 것으로 둔다. 저장하지 못하면 로그만 남기고 그대로 둔다. */
  set(path: string): Promise<void> {
    return this.lane.run(async () => {
      /** 저장할 값. */
      const next = validFolder(path);
      if (next === null) {
        this.options.logger.warn('diagnosis-report-folder.rejected');
        return;
      }
      /** 기본 폴더와 같으면 `null`로 저장한다. */
      const stored = next === this.options.defaultFolder ? null : next;
      if (stored === this.saved) return;
      try {
        // 다른 칸의 변경을 덮지 않게 저장 직전에 설정을 다시 읽는다.
        /** 저장 직전의 설정. */
        const settings = await this.options.settingsStore.load();
        await this.options.settingsStore.save({ ...settings, diagnosisReportFolder: stored });
      } catch (error) {
        this.options.logger.error('diagnosis-report-folder.save-failed', errorFields(error));
        return;
      }
      this.saved = stored;
      this.options.logger.info('diagnosis-report-folder.changed');
      for (const listener of this.listeners) listener();
    });
  }
}

/** 설정에서 읽은 폴더 값. 비어 있지 않은 절대 경로만 받는다. */
function validFolder(value: unknown): string | null {
  return typeof value === 'string' && value !== '' && isAbsolute(value) ? value : null;
}

/** 진단 보고서 내보내기에 필요한 것. */
export interface DiagnosisExportsOptions {
  /** 보고서를 가진 진단 목록. 내보낸 기록도 여기에 남긴다. */
  diagnoses: SentryDiagnoses;
  /** 내보낼 폴더. */
  folder: Pick<DiagnosisReportFolder, 'path'>;
  /** 진단의 첨부 폴더와 그 안의 파일 이름. */
  attachments: {
    /** 진단의 첨부 폴더 경로. */
    dirOf: (diagnosisId: number) => string;
    /** 진단의 첨부 파일 이름. */
    list: (diagnosisId: number) => Promise<string[]>;
  };
  /** 내보낸 시각을 읽는 시계. */
  clock: Clock;
  /** 파일을 OS 파일 관리자(Finder, 탐색기)에서 선택해 보인다. 못 열면 오류를 던져도 된다. */
  reveal: (path: string) => void | Promise<void>;
  /** 진단 로그. 폴더 경로와 파일 이름은 남기지 않는다. */
  logger: Logger;
}

/** 내보내기의 결과. */
export interface DiagnosisExportResult extends ExportedDiagnosisReport {
  /** 이미 내보낸 파일을 보여 주기만 했으면 `true`, 파일을 새로 만들었으면 `false`. */
  existing: boolean;
}

/**
 * 진단 보고서 내보내기. 검토 대기 보고서와 완료한 진단의 보고서를 설정의 폴더에 마크다운 파일로 만들고 내보낸 기록을 남기고, 그 파일을 파일 관리자에서 선택해 보인다.
 * 선택 동작이라 상태를 바꾸지 않고 몇 번이든 할 수 있다. 같은 보고서를 이미 내보냈고 그 파일이 아직 있으면 새로 만들지 않고 기존 파일을 보인다.
 */
export class DiagnosisExports {
  /** 내보내기를 하나씩 한다. 같은 이름을 두고 겹쳐 다투지 않게 한다. */
  private readonly lane = new SerialQueue();

  constructor(private readonly options: DiagnosisExportsOptions) {}

  /**
   * 진단의 보고서를 내보낸다. 내보낼 수 있는 보고서가 없으면 아무것도 하지 않고 `null`이다.
   * 기존 파일을 보일 때는 파일, 첨부 폴더, 내보낸 기록을 건드리지 않는다. 사용자가 파일을 고쳤을 수 있어서다. 지금 폴더 설정과 다른 곳에 있어도 그 파일을 보인다.
   * 파일을 만들지 못하면 오류를 던진다. 파일은 만들었지만 기록을 남기지 못한 경우(그사이 다시 진단함)는 파일을 그대로 두고 결과를 돌려준다.
   */
  export(diagnosisId: number): Promise<DiagnosisExportResult | null> {
    return this.lane.run(async () => {
      /** 내보낼 진단. */
      const diagnosis = this.options.diagnoses.get(diagnosisId);
      if (!diagnosis || !canExportDiagnosis(diagnosis)) return null;
      /** 마지막으로 내보낸 파일 경로. */
      const lastPath = diagnosis.lastExport?.path;
      // 지금 보고서를 이미 내보냈고 그 파일이 아직 있나요?
      if (lastPath && hasExportedCurrentReport(diagnosis) && (await fileExists(lastPath))) {
        this.options.logger.info('diagnosis-exports.existing-shown', { diagnosisId });
        await this.reveal(diagnosisId, lastPath);
        return { path: lastPath, fileName: basename(lastPath), existing: true };
      }
      /** 만든 파일. */
      const exported = await exportDiagnosisReport({
        diagnosis,
        folder: this.options.folder.path(),
        attachmentNames: await this.options.attachments.list(diagnosisId),
        attachmentsDir: this.options.attachments.dirOf(diagnosisId),
      });
      await this.options.diagnoses.recordExport(diagnosisId, {
        path: exported.path,
        at: this.options.clock.now(),
        reportCreatedAt: diagnosis.report.run.createdAt,
      });
      this.options.logger.info('diagnosis-exports.exported', { diagnosisId });
      // 파일은 이미 만들었으므로 보이지 못해도 내보내기는 성공이다.
      await this.reveal(diagnosisId, exported.path);
      return { ...exported, existing: false };
    });
  }

  /**
   * 진단의 마지막으로 내보낸 파일을 파일 관리자에서 다시 선택해 보인다. 경로는 저장된 내보낸 기록에서만 읽는다.
   * 내보낸 기록이 없거나 파일이 그 경로에 없으면 아무것도 하지 않고 로그만 남긴다.
   */
  async openLastExport(diagnosisId: number): Promise<void> {
    /** 마지막으로 내보낸 파일 경로. */
    const path = this.options.diagnoses.get(diagnosisId)?.lastExport?.path;
    if (!path || !(await fileExists(path))) {
      this.options.logger.warn('diagnosis-exports.open-skipped', { diagnosisId });
      return;
    }
    await this.reveal(diagnosisId, path);
  }

  /** 파일을 파일 관리자에서 보인다. 열지 못하면 로그만 남긴다. 오류 문구에 경로가 있을 수 있어 오류 이름과 코드만 남긴다. */
  private async reveal(diagnosisId: number, path: string): Promise<void> {
    try {
      await this.options.reveal(path);
    } catch (error) {
      /** 오류 필드. 경로가 섞일 수 있는 문구는 쓰지 않는다. */
      const fields = errorFields(error);
      this.options.logger.warn('diagnosis-exports.reveal-failed', { diagnosisId, errorName: fields.errorName ?? null, errorCode: fields.errorCode ?? null });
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
