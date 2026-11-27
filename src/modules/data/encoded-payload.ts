import { createHash } from "crypto";
import type { Request, Response } from "express";
import { promisify } from "util";
import zlib from "zlib";

const brotliCompress = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

export type EncodedPayload = {
  etag: string;
  brotli: Buffer;
  gzip: Buffer;
};

export async function encodePayload(value: unknown): Promise<EncodedPayload> {
  const body = Buffer.from(JSON.stringify(value));
  const [brotli, gzipped] = await Promise.all([
    brotliCompress(body, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    }),
    gzip(body, { level: 9 }),
  ]);
  const hash = createHash("sha256").update(body).digest("base64url");
  return { etag: `"${hash.slice(0, 32)}"`, brotli, gzip: gzipped };
}

export function sendPayload(
  req: Request,
  res: Response,
  payload: EncodedPayload,
): void {
  res.setHeader("Cache-Control", "public, no-cache");
  res.setHeader("ETag", payload.etag);
  res.vary("Accept-Encoding");
  if (req.fresh) {
    res.status(304).end();
    return;
  }
  res.type("application/json");
  if (req.acceptsEncodings("br") === "br") {
    res.setHeader("Content-Encoding", "br");
    res.send(payload.brotli);
  } else if (req.acceptsEncodings("gzip") === "gzip") {
    res.setHeader("Content-Encoding", "gzip");
    res.send(payload.gzip);
  } else {
    res.send(zlib.gunzipSync(payload.gzip));
  }
}
