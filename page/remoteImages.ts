import { createContext } from "react";

/**
 * Remote images in the chat. The page's frame policy admits no web images
 * (rpFramePolicy img-src: data:, blob:, own files, rpresource media), so a
 * reply's `![..](https://...)` is fetched by Core (`sdk.remoteMedia.acquire`,
 * scope media:read) and drawn from the rpresource address Core returns. The
 * frame's policy is unchanged.
 */
export type ResolveImage = (url: string) => Promise<string | null>;

export const ImageResolverContext = createContext<ResolveImage | null>(null);

/** Results per page: the local address, or null when Core refused (not an image, too large, offline). */
const results = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

/** The settled result for `url`: a local address, null (refused), or undefined (not asked yet or in flight). */
export function settledImage(url: string): string | null | undefined {
  return results.get(url);
}

/** Asks Core once per address; later callers share the answer. */
export function resolveOnce(url: string, resolve: ResolveImage): Promise<string | null> {
  if (results.has(url)) return Promise.resolve(results.get(url) ?? null);
  let request = pending.get(url);
  if (!request) {
    request = resolve(url).catch(() => null).then((local) => {
      results.set(url, local || null);
      pending.delete(url);
      return local || null;
    });
    pending.set(url, request);
  }
  return request;
}

export function isRemoteImageAddress(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/** For tests. */
export function resetRemoteImages(): void {
  results.clear();
  pending.clear();
}
