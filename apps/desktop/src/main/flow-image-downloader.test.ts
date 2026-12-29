import { describe, expect, it } from 'vitest';
import { FakeClock } from '../core/fakes/fake-clock';
import { settle } from '../core/fakes/settle';
import type { ImageDownloadLimits } from '../core/ports/image-downloader';
import { FlowImageDownloader } from './flow-image-downloader';

/** 넉넉한 한도. */
const LIMITS: ImageDownloadLimits = { maxBytes: 1_000, timeoutMs: 10_000 };
/** 이미지 주소. */
const URL_OK = 'https://flow.team/fake-image/1';

/** 형식마다의 앞부분 바이트. */
const HEADS = {
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13],
  jpg: [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1],
  gif: [...Buffer.from('GIF89a'), 1, 0, 1, 0, 0, 0],
  webp: [...Buffer.from('RIFF'), 1, 0, 0, 0, ...Buffer.from('WEBP')],
} as const;

/** 정한 응답을 주고 받은 요청을 남기는 가짜 fetch를 꽂은 이미지 받기. */
function setup(reply: (signal: AbortSignal) => Response | Promise<Response>) {
  /** 가짜 시계. */
  const clock = new FakeClock();
  /** 받은 요청. */
  const requests: { url: string; init: RequestInit }[] = [];
  /** 이미지 받기. */
  const downloader = new FlowImageDownloader({
    clock,
    fetch: async (url, init) => {
      requests.push({ url, init });
      return reply(init.signal!);
    },
  });
  return { clock, requests, downloader };
}

/** 조각을 차례로 주는 본문. 달라고 할 때만 하나씩 주고, `sent`에 준 수를 센다. */
function chunked(chunks: readonly (readonly number[])[], end: 'close' | 'hang' | 'error' = 'close') {
  /** 준 조각 수와 끊겼는지 여부. */
  const seen = { sent: 0, cancelled: false };
  /** 본문. */
  const body = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        /** 이번에 줄 조각. */
        const chunk = chunks[seen.sent];
        if (chunk) {
          seen.sent += 1;
          controller.enqueue(Uint8Array.from(chunk));
        } else if (end === 'close') controller.close();
        else if (end === 'error') controller.error(new Error('끊김'));
        else return new Promise<void>(() => {});
        return undefined;
      },
      cancel: () => {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, seen };
}

describe('이미지 받기: 요청', () => {
  it('키와 쿠키, 헤더 없이 GET으로 열고, 캐시를 쓰지 않고, 다른 곳으로 넘기는 응답을 따라가지 않는다', async () => {
    const { downloader, requests } = setup(() => new Response(Uint8Array.from(HEADS.png)));

    await downloader.download(URL_OK, LIMITS);

    expect(requests).toEqual([
      { url: URL_OK, init: { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) as AbortSignal } },
    ]);
  });

  it.each(['https://flow.team/a', 'https://img.flow.team/a?key=1', 'https://a.b.flow.team/a', 'https://FLOW.TEAM/a'])('%s는 연다', async (url) => {
    const { downloader } = setup(() => new Response(Uint8Array.from(HEADS.png)));

    await expect(downloader.download(url, LIMITS)).resolves.toMatchObject({ ok: true });
  });

  it.each([
    '',
    '/fake-image/1',
    'http://flow.team/a',
    'file:///etc/hosts',
    'data:image/png;base64,iVBORw0KGgo=',
    'https://evilflow.team/a',
    'https://flow.team.evil.test/a',
    'https://flow.team@evil.test/a',
    'https://evil.test/flow.team',
    'https://evil.test\\@flow.team/a',
    'https://flow.teams/a',
    'https://user:pass@flow.team/a',
  ])('%s는 요청을 보내지 않고 열 수 없음이다', async (url) => {
    const { downloader, requests } = setup(() => new Response(Uint8Array.from(HEADS.png)));

    await expect(downloader.download(url, LIMITS)).resolves.toEqual({ ok: false, reason: 'unavailable' });
    expect(requests).toEqual([]);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['실패 응답', () => new Response(Uint8Array.from(HEADS.png), { status: 404 })],
    ['다른 곳으로 넘기는 응답', () => new Response(null, { status: 302, headers: { location: 'https://evil.test/a' } })],
    ['연결 실패', () => Promise.reject(new TypeError('fetch failed'))],
    ['받는 도중 끊긴 응답', () => new Response(chunked([HEADS.png], 'error').body)],
  ])('%s이면 열 수 없음이다', async (_name, reply) => {
    await expect(setup(reply).downloader.download(URL_OK, LIMITS)).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });
});

describe('이미지 받기: 형식과 한도', () => {
  it.each(Object.entries(HEADS))('content-type을 믿지 않고 앞부분 바이트로 %s를 가린다', async (extension, head) => {
    const bytes = [...head, 9, 9];
    // 앞부분이 여러 조각으로 나뉘어 와도 가린다.
    const { downloader } = setup(() => new Response(chunked([bytes.slice(0, 5), bytes.slice(5)]).body, { headers: { 'content-type': 'application/octet-stream' } }));

    await expect(downloader.download(URL_OK, LIMITS)).resolves.toEqual({ ok: true, extension, bytes: Uint8Array.from(bytes) });
  });

  it.each<[string, number[]]>([
    ['HTML', [...Buffer.from('<!doctype html><html></html>')]],
    ['빈 응답', []],
    ['짧은 응답', [0x89, 0x50]],
    ['WebP가 아닌 RIFF', [...Buffer.from('RIFF\0\0\0\0WAVEfmt ')]],
    ['SVG', [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]],
  ])('%s은 content-type이 이미지여도 이미지가 아님이다', async (_name, bytes) => {
    const { downloader } = setup(() => new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'image/png' } }));

    await expect(downloader.download(URL_OK, LIMITS)).resolves.toEqual({ ok: false, reason: 'not-image' });
  });

  it('이미지가 아닌 응답은 첫 조각이 최대 크기를 넘어도 용량 초과가 아니라 이미지가 아님이다', async () => {
    const { downloader } = setup(() => new Response(Uint8Array.from(Buffer.from('<!doctype html><html></html>'))));

    await expect(downloader.download(URL_OK, { ...LIMITS, maxBytes: 14 })).resolves.toEqual({ ok: false, reason: 'not-image' });
  });

  it('이미지가 아닌 것을 알면 나머지를 받지 않고 끊는다', async () => {
    const { body, seen } = chunked([[...Buffer.from('<!doctype html>')], [1], [2], [3]]);
    const { downloader, requests } = setup(() => new Response(body));

    await expect(downloader.download(URL_OK, LIMITS)).resolves.toEqual({ ok: false, reason: 'not-image' });
    expect(seen.sent).toBe(1);
    expect(requests[0]!.init.signal!.aborted).toBe(true);
  });

  it('최대 크기까지는 받고, 넘으면 받는 도중에 끊는다', async () => {
    const chunks = [HEADS.png, [1, 2], [3], [4], [5]];
    const { body, seen } = chunked(chunks);
    const { downloader, requests } = setup(() => new Response(body));

    await expect(downloader.download(URL_OK, { ...LIMITS, maxBytes: 14 })).resolves.toEqual({ ok: false, reason: 'too-large' });
    expect(seen.sent).toBe(3);
    expect(requests[0]!.init.signal!.aborted).toBe(true);

    const exact = setup(() => new Response(chunked([HEADS.png, [1, 2]]).body));
    await expect(exact.downloader.download(URL_OK, { ...LIMITS, maxBytes: 14 })).resolves.toMatchObject({ ok: true });
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['응답이 오지 않으면', () => new Promise<Response>(() => {})],
    ['본문이 도중에 멈추면', () => new Response(chunked([HEADS.png], 'hang').body)],
  ])('%s 제한 시간에 끊고 시간 초과다', async (_name, reply) => {
    const { downloader, clock, requests } = setup(reply);
    /** 끝난 결과. 아직이면 `null`. */
    let result: unknown = null;
    void downloader.download(URL_OK, { ...LIMITS, timeoutMs: 3_000 }).then((value) => (result = value));

    await settle();
    clock.advance(2_999);
    await settle();
    expect(result).toBeNull();

    clock.advance(1);
    await settle();
    expect(result).toEqual({ ok: false, reason: 'timed-out' });
    expect(requests[0]!.init.signal!.aborted).toBe(true);
  });
});
