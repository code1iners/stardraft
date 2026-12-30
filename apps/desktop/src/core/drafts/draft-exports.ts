import { canExportBundle, type MentionBundle } from '../bundles/mention-bundle';
import type { MentionBundles } from '../bundles/mention-bundles';
import { ExportFolder, type ExportFolderOptions } from '../export/export-folder';
import { FileExports, type FileExportResult } from '../export/file-exports';
import type { Logger } from '../logging/logger';
import type { Clock } from '../ports/clock';
import type { ImageDownloader } from '../ports/image-downloader';
import { draftExportContent, exportDraft, fingerprintOf, type DraftExportSource } from './draft-export';

/**
 * 설정 "초안" 칸의 "초안을 내보낼 폴더". 보고서 폴더와 따로 저장하고, 기본 폴더는 사용자 문서 폴더 아래 `Stardraft/Reports/Flow`다.
 */
export class DraftExportFolder extends ExportFolder {
  constructor(options: ExportFolderOptions) {
    super({ ...options, settingKey: 'draftExportFolder', logScope: 'draft-export-folder' });
  }
}

/** 초안 내보내기에 필요한 것. */
export interface DraftExportsOptions {
  /** 초안을 가진 묶음. 내보낸 기록도 여기에 남긴다. */
  bundles: MentionBundles;
  /** 내보낼 폴더. */
  folder: Pick<ExportFolder, 'path'>;
  /** 묶음이 온 Flow 프로젝트의 이름과 원문의 링크. */
  sourceOf: (bundle: MentionBundle) => DraftExportSource;
  /** 글에 붙은 이미지 받기. */
  imageDownloader: ImageDownloader;
  /** 내보낸 시각을 읽고 이미지를 기다리는 시간을 재는 시계. */
  clock: Clock;
  /** 파일을 OS 파일 관리자(Finder, 탐색기)에서 선택해 보인다. 못 열면 오류를 던져도 된다. */
  reveal: (path: string) => void | Promise<void>;
  /** 진단 로그. 폴더 경로, 파일 이름, 글, 이미지 주소는 남기지 않는다. */
  logger: Logger;
}

/** 초안 내보내기의 결과. */
export interface DraftExportResult extends FileExportResult {
  /** 이번에 받으려 했으나 담지 못한 이미지 수. 기존 파일을 보였으면 이미지를 받지 않으므로 0이다. */
  missingImages: number;
}

/**
 * Flow 초안 내보내기. 앱이 이미 가진 원문, 요구, 근거, 내 답변을 작업 지시서 마크다운 파일로 만들고 내보낸 기록을 남기고, 그 파일을 파일 관리자에서 선택해 보인다.
 * 묶음의 상태와 처리한 시각을 바꾸지 않고, 에이전트를 돌리거나 Flow의 글을 조회하지 않는다. 새 파일을 만들 때만 글에 붙은 이미지를 받는다. 담을 자료가 지난번과 같고 그 파일이 아직 있으면 기존 파일을 보인다.
 */
export class DraftExports {
  /** 하나씩 내보내고 파일을 보이는 흐름. */
  private readonly files: FileExports;

  constructor(private readonly options: DraftExportsOptions) {
    this.files = new FileExports({ reveal: options.reveal, logger: options.logger, logScope: 'draft-exports', idField: 'bundleId' });
  }

  /** 묶음의 초안을 내보내는 중인지 본다. */
  isExporting(bundleId: number): boolean {
    return this.files.isExporting(bundleId);
  }

  /** 내보내는 중인 묶음이 바뀔 때마다 `listener`를 부른다. 돌려준 함수를 부르면 멈춘다. */
  onChange(listener: () => void): () => void {
    return this.files.onChange(listener);
  }

  /**
   * 묶음의 초안을 내보낸다. 내보낼 수 있는 초안이 없으면 아무것도 하지 않고 `null`이다.
   * 부른 순간의 묶음으로 만든다. 앞서 보낸 편집의 저장은 기다리고, 앞선 내보내기를 기다리는 사이의 변화는 담지 않는다.
   * 파일을 만들지 못하면 오류를 던진다. 그사이 초안을 다시 만들었으면 파일은 그대로 두고 기록만 남기지 않는다.
   */
  async export(bundleId: number): Promise<DraftExportResult | null> {
    /** 부른 순간의 묶음. */
    const pressed = this.options.bundles.whenIdle().then(() => this.options.bundles.get(bundleId));
    /** 담지 못한 이미지 수. */
    let missingImages = 0;
    /** 내보낸 결과. */
    const result = await this.files.export(bundleId, async () => {
      /** 내보낼 묶음. */
      const bundle = await pressed;
      if (!bundle || !canExportBundle(bundle)) return null;
      /** 파일에 담을 자료. */
      const content = draftExportContent(bundle);
      /** 자료의 지문. */
      const fingerprint = fingerprintOf(content);
      // 기다리는 사이 앞선 내보내기가 같은 내용의 파일을 만들었을 수 있어 기록은 지금 것을 읽는다.
      /** 마지막으로 내보낸 기록. */
      const lastExport = this.options.bundles.get(bundleId)?.lastExport ?? null;
      return {
        sameContentPath: lastExport?.fingerprint === fingerprint ? lastExport.path : null,
        create: async () => {
          /** 만든 파일. */
          const exported = await exportDraft({
            bundle,
            content,
            source: this.options.sourceOf(bundle),
            folder: this.options.folder.path(),
            downloader: this.options.imageDownloader,
            clock: this.options.clock,
          });
          missingImages = exported.missingImages;
          if (missingImages > 0) this.options.logger.info('draft-exports.images-missing', { bundleId, missingImages });
          await this.options.bundles.recordExport(bundleId, bundle.draft.createdAt, { path: exported.path, at: this.options.clock.now(), fingerprint });
          return exported;
        },
      };
    });
    return result && { ...result, missingImages };
  }

  /**
   * 묶음의 마지막으로 내보낸 파일을 파일 관리자에서 다시 선택해 보인다. 경로는 저장된 내보낸 기록에서만 읽는다.
   * 내보낸 기록이 없거나 파일이 그 경로에 없으면 아무것도 하지 않고 로그만 남긴다.
   */
  openLastExport(bundleId: number): Promise<void> {
    return this.files.openLastExport(bundleId, this.options.bundles.get(bundleId)?.lastExport?.path);
  }
}
