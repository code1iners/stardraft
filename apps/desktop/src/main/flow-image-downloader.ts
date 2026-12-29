import type { FlowFetch } from '../core/flow/http-flow-api';
import type { Clock } from '../core/ports/clock';
import type { ImageDownload, ImageDownloader, ImageDownloadFailure, ImageDownloadLimits, ImageExtension } from '../core/ports/image-downloader';

/** 이미지를 여는 호스트. 이 호스트와 그 하위 호스트만 연다. */
const IMAGE_HOST = 'flow.team';
/** 형식을 가리는 데 필요한 앞부분의 크기(바이트). */
const HEAD_BYTES = 12;

/** 이미지 받기를 만드는 데 필요한 것. */
export interface FlowImageDownloaderOptions {
  /** 요청을 보낼 fetch. */
  fetch: FlowFetch;
  /** 제한 시간을 재는 시계. */
  clock: Clock;
}

/**
 * Flow 글에 붙은 이미지를 받는 이미지 받기 포트의 어댑터. 주소가 로그인 없이 열리므로 API 키도 쿠키도 보내지 않는다.
 * 주소와 오류 문구는 어디에도 남기지 않는다.
 */
export class FlowImageDownloader implements ImageDownloader {
  constructor(private readonly options: FlowImageDownloaderOptions) {}

  async download(url: string, { maxBytes, timeoutMs }: ImageDownloadLimits): Promise<ImageDownload> {
    /** 열어도 되는 주소. */
    const address = openableAddress(url);
    if (address === null) return failed('unavailable');

    /** 제한 시간이 지나거나 더 받을 까닭이 없으면 연결을 끊는 신호. */
    const controller = new AbortController();
    /** 제한 시간이 지나면 끝나는 약속. fetch나 본문이 신호를 듣지 않아도 기다림을 끝낸다. */
    const timedOut = new Promise<ImageDownload>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(failed('timed-out')), { once: true });
    });
    /** 제한 시간 예약을 지우는 함수. */
    const cancelTimeout = this.options.clock.after(timeoutMs, () => controller.abort());
    try {
      return await Promise.race([this.receive(address, maxBytes, controller.signal), timedOut]);
    } finally {
      cancelTimeout();
      // 이미지가 아니거나 너무 커서 그만둔 응답의 연결을 놓아 준다. 다 받았으면 아무 일도 없다.
      controller.abort();
    }
  }

  /** 주소를 열어 `maxBytes`까지 받는다. 앞부분이 이미지가 아니면 나머지를 받지 않는다. */
  private async receive(address: string, maxBytes: number, signal: AbortSignal): Promise<ImageDownload> {
    try {
      /** 받은 응답. */
      const response = await this.options.fetch(address, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        // 다른 곳으로 넘기는 응답을 따라가면 허용하지 않은 주소를 열게 된다.
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      });
      if (!response.ok) return failed('unavailable');

      /** 받은 조각. */
      const chunks: Uint8Array[] = [];
      /** 받은 크기(바이트). */
      let size = 0;
      /** 앞부분으로 가린 형식. 아직 가리지 않았으면 `null`. */
      let extension: ImageExtension | null = null;
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        chunks.push(chunk);
        // 앞부분이 모였는데 아직 형식을 가리지 않았나요?
        if (extension === null && size >= HEAD_BYTES) {
          extension = imageExtensionOf(Buffer.concat(chunks));
          if (extension === null) return failed('not-image');
        }
        // 남은 용량을 넘었나요? 이미지가 아닌 응답을 용량 초과로 적지 않게 형식을 먼저 본다.
        if (size > maxBytes) return failed('too-large');
      }
      // 앞부분만큼도 오지 않은 응답은 이미지가 아니다.
      return extension === null ? failed('not-image') : { ok: true, bytes: new Uint8Array(Buffer.concat(chunks)), extension };
    } catch {
      return failed('unavailable');
    }
  }
}

/** 받지 못한 결과. */
function failed(reason: ImageDownloadFailure): ImageDownload {
  return { ok: false, reason };
}

/** 열어도 되는 주소를 정리한 글. `https`이고 Flow의 호스트이며 로그인 정보가 없는 주소가 아니면 `null`이다. */
function openableAddress(rawUrl: string): string | null {
  if (!URL.canParse(rawUrl)) return null;
  /** 읽은 주소. */
  const url = new URL(rawUrl);
  /** Flow의 호스트인지 여부. 이름 끝만 보면 `evilflow.team`도 맞으므로 점까지 본다. */
  const isFlowHost = url.hostname === IMAGE_HOST || url.hostname.endsWith(`.${IMAGE_HOST}`);
  return url.protocol === 'https:' && isFlowHost && url.username === '' && url.password === '' ? url.href : null;
}

/** 앞부분 바이트로 가린 이미지 형식의 확장자. PNG, JPEG, GIF, WebP가 아니면 `null`이다. Flow의 content-type은 늘 `application/octet-stream`이라 보지 않는다. */
function imageExtensionOf(bytes: Buffer): ImageExtension | null {
  /** `start`부터의 글자. 한 바이트를 한 글자로 읽는다. */
  const text = (start: number, end: number) => bytes.toString('latin1', start, end);
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (text(0, 3) === '\xff\xd8\xff') return 'jpg';
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return 'gif';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  return null;
}
