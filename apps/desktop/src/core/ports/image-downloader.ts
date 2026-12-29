/** 받아 담는 이미지 형식의 확장자. */
export type ImageExtension = 'png' | 'jpg' | 'gif' | 'webp';

/** 이름의 확장자가 받아 담는 이미지 형식인 파일 이름. */
export const IMAGE_FILE_NAME = /\.(png|jpe?g|gif|webp)$/i;

/** 이미지를 받지 못한 까닭. 열 수 없음, 이미지가 아님, 용량 초과, 시간 초과다. */
export type ImageDownloadFailure = 'unavailable' | 'not-image' | 'too-large' | 'timed-out';

/** 이미지 하나를 받을 때의 한도. */
export interface ImageDownloadLimits {
  /** 받을 수 있는 최대 크기(바이트). 넘으면 받는 도중에 끊는다. */
  maxBytes: number;
  /** 다 받을 때까지 기다리는 최대 시간(밀리초). */
  timeoutMs: number;
}

/** 이미지 하나를 받은 결과. */
export type ImageDownload =
  | {
      /** 받았는지 여부. */
      ok: true;
      /** 이미지의 내용. */
      bytes: Uint8Array;
      /** 내용의 앞부분으로 가린 형식의 확장자. */
      extension: ImageExtension;
    }
  | {
      /** 받았는지 여부. */
      ok: false;
      /** 받지 못한 까닭. */
      reason: ImageDownloadFailure;
    };

/**
 * 이미지 받기 포트. Flow 글에 붙은 이미지를 로그인 정보 없이 받는다.
 * 받지 못해도 던지지 않고 까닭을 돌려준다. 이미지 하나 때문에 내보내기가 멈추지 않게 하기 위해서다.
 */
export interface ImageDownloader {
  /** 주소의 이미지를 받는다. Flow의 주소가 아니면 열지 않는다. */
  download(url: string, limits: ImageDownloadLimits): Promise<ImageDownload>;
}
