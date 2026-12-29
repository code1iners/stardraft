import { ExportFolder, type ExportFolderOptions } from '../export/export-folder';
import { FileExports, type FileExportResult } from '../export/file-exports';
import type { Logger } from '../logging/logger';
import type { Clock } from '../ports/clock';
import { exportDiagnosisReport } from './diagnosis-export';
import type { SentryDiagnoses } from './sentry-diagnoses';
import { canExportDiagnosis, hasExportedCurrentReport } from './sentry-diagnosis';

/**
 * 설정 "Sentry" 칸의 "보고서를 내보낼 폴더". 하나뿐이고, 기본 폴더는 사용자 문서 폴더 아래 `Stardraft/Reports/Sentry`다.
 */
export class DiagnosisReportFolder extends ExportFolder {
  constructor(options: ExportFolderOptions) {
    super({ ...options, settingKey: 'diagnosisReportFolder', logScope: 'diagnosis-report-folder' });
  }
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

/**
 * 진단 보고서 내보내기. 검토 대기 보고서와 완료한 진단의 보고서를 설정의 폴더에 마크다운 파일로 만들고 내보낸 기록을 남기고, 그 파일을 파일 관리자에서 선택해 보인다.
 * 선택 동작이라 상태를 바꾸지 않고 몇 번이든 할 수 있다. 같은 보고서를 이미 내보냈고 그 파일이 아직 있으면 새로 만들지 않고 기존 파일을 보인다.
 */
export class DiagnosisExports {
  /** 하나씩 내보내고 파일을 보이는 흐름. */
  private readonly files: FileExports;

  constructor(private readonly options: DiagnosisExportsOptions) {
    this.files = new FileExports({ reveal: options.reveal, logger: options.logger, logScope: 'diagnosis-exports', idField: 'diagnosisId' });
  }

  /** 진단의 보고서를 내보내는 중인지 본다. */
  isExporting(diagnosisId: number): boolean {
    return this.files.isExporting(diagnosisId);
  }

  /** 내보내는 중인 진단이 바뀔 때마다 `listener`를 부른다. 돌려준 함수를 부르면 멈춘다. */
  onChange(listener: () => void): () => void {
    return this.files.onChange(listener);
  }

  /**
   * 진단의 보고서를 내보낸다. 내보낼 수 있는 보고서가 없으면 아무것도 하지 않고 `null`이다.
   * 기존 파일을 보일 때는 파일, 첨부 폴더, 내보낸 기록을 건드리지 않는다. 지금 폴더 설정과 다른 곳에 있어도 그 파일을 보인다.
   * 파일을 만들지 못하면 오류를 던진다. 파일은 만들었지만 기록을 남기지 못한 경우(그사이 다시 진단함)는 파일을 그대로 두고 결과를 돌려준다.
   */
  export(diagnosisId: number): Promise<FileExportResult | null> {
    return this.files.export(diagnosisId, () => {
      /** 내보낼 진단. */
      const diagnosis = this.options.diagnoses.get(diagnosisId);
      if (!diagnosis || !canExportDiagnosis(diagnosis)) return null;
      return {
        sameContentPath: hasExportedCurrentReport(diagnosis) ? (diagnosis.lastExport?.path ?? null) : null,
        create: async () => {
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
          return exported;
        },
      };
    });
  }

  /**
   * 진단의 마지막으로 내보낸 파일을 파일 관리자에서 다시 선택해 보인다. 경로는 저장된 내보낸 기록에서만 읽는다.
   * 내보낸 기록이 없거나 파일이 그 경로에 없으면 아무것도 하지 않고 로그만 남긴다.
   */
  openLastExport(diagnosisId: number): Promise<void> {
    return this.files.openLastExport(diagnosisId, this.options.diagnoses.get(diagnosisId)?.lastExport?.path);
  }
}
