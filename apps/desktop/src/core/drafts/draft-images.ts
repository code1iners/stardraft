import { writeFile } from 'node:fs/promises';
import { namePart, type ExportAttachment } from '../export/export-file';
import type { Clock } from '../ports/clock';
import type { FlowImage } from '../ports/flow-api';
import type { ImageDownloader, ImageDownloadFailure } from '../ports/image-downloader';

/** 파일 하나에 담는 이미지의 최대 수. */
const MAX_IMAGES = 10;
/** 파일 하나에 담는 이미지의 합계 최대 크기(바이트). */
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
/** 이미지 하나를 기다리는 최대 시간(밀리초). */
const IMAGE_TIMEOUT_MS = 10_000;
/** 이미지 전체를 기다리는 최대 시간(밀리초). */
const TOTAL_TIMEOUT_MS = 30_000;

/** 이미지를 담지 못한 까닭. 받지 못한 까닭에 개수 초과를 더한다. */
export type MissingImageReason = ImageDownloadFailure | 'too-many';

/** 내보낼 이미지 하나의 결과. */
export type ExportedImage =
  | {
      /** 첨부 폴더에 담을 파일. */
      file: ExportAttachment;
    }
  | {
      /** 담지 못한 까닭. */
      missing: MissingImageReason;
    };

/** 이미지를 받아 담는 데 필요한 것. */
export interface CollectImagesOptions {
  /** 받을 이미지. 받을 순서다. */
  images: readonly FlowImage[];
  /** 이미지 받기. */
  downloader: ImageDownloader;
  /** 전체에 걸린 시간을 재는 시계. */
  clock: Clock;
}

/** 이름 끝의 이미지 확장자. 담을 때는 내용으로 가린 확장자를 붙이므로 뗀다. */
const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp)$/i;

/**
 * 이미지를 순서대로 하나씩 받아 첨부 폴더에 담을 파일로 만든다. 파일 이름은 `01-<정리한 이름>.<확장자>`이고 번호는 담는 이미지만 센다.
 * 최대 10개, 합계 20MB까지 담고 하나에 10초, 전체에 30초까지 기다린다. 받지 못한 이미지는 까닭을 남기고 이어 간다. 결과는 받은 `images`의 항목마다 하나다.
 */
export async function collectImages({ images, downloader, clock }: CollectImagesOptions): Promise<Map<FlowImage, ExportedImage>> {
  /** 이미지마다의 결과. */
  const results = new Map<FlowImage, ExportedImage>();
  /** 담는 이미지 수. */
  let count = 0;
  /** 더 담을 수 있는 크기(바이트). */
  let remainingBytes = MAX_TOTAL_BYTES;
  /** 전체 기다림이 끝나는 시각. */
  const deadline = clock.now() + TOTAL_TIMEOUT_MS;
  for (const image of images) {
    /** 전체 기다림에서 남은 시간(밀리초). */
    const remainingMs = deadline - clock.now();
    /** 이미 닿은 한도. 있으면 요청을 보내지 않는다. */
    const reached: MissingImageReason | null = count >= MAX_IMAGES ? 'too-many' : remainingBytes <= 0 ? 'too-large' : remainingMs <= 0 ? 'timed-out' : null;
    if (reached !== null) {
      results.set(image, { missing: reached });
      continue;
    }
    /** 받은 결과. */
    const downloaded = await downloader.download(image.url, { maxBytes: remainingBytes, timeoutMs: Math.min(IMAGE_TIMEOUT_MS, remainingMs) });
    if (!downloaded.ok) {
      results.set(image, { missing: downloaded.reason });
      continue;
    }
    count += 1;
    /** 받은 내용. */
    const { bytes, extension } = downloaded;
    remainingBytes -= bytes.length;
    results.set(image, {
      file: {
        name: `${String(count).padStart(2, '0')}-${namePart(image.name.replace(IMAGE_EXTENSION, '')) || 'image'}.${extension}`,
        writeTo: (path) => writeFile(path, bytes),
      },
    });
  }
  return results;
}
