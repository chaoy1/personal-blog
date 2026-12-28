import sharp from 'sharp';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import ipaddr from 'ipaddr.js';

const mediaTypes = new Map(
  Object.entries({
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
  }),
);

const megabyte = 1024 * 1024;
const maxFileSize = 20 * megabyte;
const redirects = new Set([301, 302, 303, 307, 308]);

async function resolvePublicAddress(host) {
  const records = await lookup(host, { all: true });
  if (!records.length || records.some((record) => ipaddr.process(record.address).range() !== 'unicast')) {
    throw new Error('资源须位于公网');
  }
  return records[0];
}

function openResponse(url, target, signal) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const lookupTarget = (_host, options, callback) => {
    if (options.all) callback(null, [target]);
    else callback(null, target.address, target.family);
  };
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        lookup: lookupTarget,
        signal,
        agent: false,
        headers: { Accept: 'image/*', 'User-Agent': 'ZhishiMarkdownImporter/1.0' },
      },
      resolve,
    );
    req.once('error', reject);
    req.setTimeout(20_000, () => req.destroy(new DOMException('下载超时', 'TimeoutError')));
    req.end();
  });
}

// Decode before writing. Neither an HTTP Content-Type nor a signature alone
// proves that the response contains a usable image.
async function decodeRaster(bytes, extension) {
  const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 64000000, animated: true });
  const meta = await image.metadata();
  const expected = { jpg: 'jpeg', avif: 'heif' }[extension] ?? extension;
  if (meta.format !== expected || (extension === 'avif' && meta.compression !== 'av1')) throw Error();
  await image.stats();
}
async function decodeIcon(bytes) {
  if (bytes.readUInt32LE(0) !== 65536) throw Error();
  const count = bytes.readUInt16LE(4);
  if (!count || count > 256) throw Error();
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16,
      w = bytes[at] || 256,
      h = bytes[at + 1] || 256;
    const offset = bytes.readUInt32LE(at + 12),
      size = bytes.readUInt32LE(at + 8);
    if (!size || offset < 6 + 16 * count || offset + size > bytes.length) throw Error();
    const frame = bytes.subarray(offset, offset + size);
    if (frame[0] === 137) {
      await decodeRaster(frame, 'png');
      continue;
    }
    // Uncompressed Windows icon DIB: bitmap header, palette, XOR and AND planes.
    const bits = frame.readUInt16LE(14);
    if (
      frame.readUInt32LE(0) !== 40 ||
      frame.readUInt32LE(4) !== w ||
      frame.readUInt32LE(8) !== 2 * h ||
      frame.readUInt16LE(12) !== 1 ||
      ![1, 4, 8, 16, 24, 32].includes(bits) ||
      frame.readUInt32LE(16) !== 0
    )
      throw Error();
    const palette = frame.readUInt32LE(32) || (bits <= 8 ? 2 ** bits : 0);
    const required =
      40 + 4 * palette + 4 * h * (Math.ceil((w * bits) / 32) + (bits === 32 ? 0 : Math.ceil(w / 32)));
    if (required > size) throw Error();
  }
}
export async function validateImage(bytes, extension) {
  try {
    if (extension === 'ico') await decodeIcon(bytes);
    else await decodeRaster(bytes, extension);
  } catch {
    throw new Error('图片内容损坏、格式不符或像素数超限');
  }
}

// Native decoders and DNS lookup do not accept AbortSignal.
export async function withinDeadline(task, signal) {
  let abort;
  const expired = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([expired, task]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export async function downloadImage(
  rawUrl,
  { resolveMedia = resolvePublicAddress, mediaPorts = [80, 443], signal, remainingBytes },
) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= 4; hop++) {
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      !mediaPorts.includes(Number(url.port || (url.protocol === 'https:' ? 443 : 80)))
    ) {
      throw new Error('资源须使用标准的 HTTP 或 HTTPS 地址');
    }
    const target = await withinDeadline(resolveMedia(url.hostname.replace(/^\[|\]$/g, '')), timeout);
    timeout.throwIfAborted();
    const response = await openResponse(url, target, timeout);
    const { statusCode, headers } = response;
    if (redirects.has(statusCode) && headers.location && hop < 4) {
      response.destroy();
      url = new URL(headers.location, url);
      continue;
    }
    const type = headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    const extension = type?.startsWith('image/') ? mediaTypes.get(type) : undefined;
    const limit = Math.min(maxFileSize, remainingBytes);
    const limitError = remainingBytes < maxFileSize ? '图片总大小超过 100 MB' : '单张图片超过 20 MB';
    if (statusCode !== 200 || !extension || Number(headers['content-length']) > limit) {
      response.destroy();
      if (statusCode !== 200) throw new Error(`源站返回 HTTP ${statusCode}`);
      if (!extension) throw new Error(`不支持的图片格式（${type || '未知类型'}）`);
      throw new Error(limitError);
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response) {
      size += chunk.length;
      if (size > limit) throw new Error(limitError);
      chunks.push(chunk);
    }
    if (!size) throw new Error('资源内容为空');
    const bytes = Buffer.concat(chunks, size);
    await withinDeadline(validateImage(bytes, extension), timeout);
    return { size, extension, bytes, type };
  }
}

export function isBucketMedia(url, publicRoot) {
  const root = new URL(publicRoot);
  const prefix = root.pathname.replace(/\/?$/, '/');
  return url.origin === root.origin && url.pathname.startsWith(prefix);
}
