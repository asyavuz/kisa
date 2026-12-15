// Request bodies, read with a limit.

import { ApiError } from "./problem";

/**
 * Reads a request's body, at most `max` bytes. It stops reading, and answers
 * 413, as soon as the body passes the limit, whether or not the request
 * declared its length: a chunked upload declares none.
 */
export async function readLimited(request: Request, max: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > max) throw new ApiError("payload_too_large");
  if (!request.body) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early, by the throw, cancels the stream: nothing more is read.
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) throw new ApiError("payload_too_large");
    chunks.push(chunk);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}
