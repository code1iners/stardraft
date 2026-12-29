import type { ImageDownload, ImageDownloader, ImageDownloadFailure, ImageDownloadLimits, ImageExtension } from '../ports/image-downloader';

/** 주소 하나에 둔 이미지나 실패. */
export type FakeImage =
  | {
      /** 이미지의 내용. */
      bytes: Uint8Array;
      /** 형식의 확장자. */
      extension: ImageExtension;
    }
  | {
      /** 받지 못한 까닭. */
      failure: ImageDownloadFailure;
    };

/** 정해 둔 이미지나 실패를 돌려주는 이미지 받기. 두지 않은 주소는 열 수 없다. 받은 요청은 `requests`에 남는다. */
export class FakeImageDownloader implements ImageDownloader {
  /** 받은 요청. 받은 순서대로 쌓인다. */
  readonly requests: { url: string; limits: ImageDownloadLimits }[] = [];
  /** 주소마다 둔 것. */
  private readonly images = new Map<string, FakeImage>();
  /** 요청마다 답하기 전에 할 일. 받는 데 걸리는 시간이나 그사이 일어난 일을 흉내 낸다. */
  beforeReply: (url: string, limits: ImageDownloadLimits) => void | Promise<void> = () => {};

  /** 주소에 이미지나 실패를 둔다. */
  put(url: string, image: FakeImage): void {
    this.images.set(url, image);
  }

  async download(url: string, limits: ImageDownloadLimits): Promise<ImageDownload> {
    this.requests.push({ url, limits });
    await this.beforeReply(url, limits);
    /** 이 주소에 둔 것. */
    const image = this.images.get(url) ?? { failure: 'unavailable' };
    if ('failure' in image) return { ok: false, reason: image.failure };
    if (image.bytes.length > limits.maxBytes) return { ok: false, reason: 'too-large' };
    return { ok: true, bytes: image.bytes, extension: image.extension };
  }
}
