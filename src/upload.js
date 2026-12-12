import busboy from 'busboy';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.wmv', '.mts', '.3gp'];
export const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024;
const IMAGE_SIGNATURES = {
  '.jpg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.png': b => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  '.webp': b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

export class UploadError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/**
 * Streams a multipart upload (fields + "video" + "thumbnail") straight to disk.
 * Resolves { fields, originalFile, thumbnailFile } with final file names, or
 * rejects with an UploadError after deleting anything it wrote. The whole body
 * is always read, so the browser gets the error page instead of a dropped connection.
 */
export async function receiveUpload(req, { originalsDir, thumbnailsDir, maxVideoBytes }) {
  const base = randomBytes(12).toString('hex');
  const fields = {};
  const files = {};    // kind -> { ext, path, size }
  const writes = [];   // one promise per file being written
  let problem = null;  // first UploadError found while receiving; the rest of the body is discarded
  const refuse = err => { problem ??= err; };

  try {
    await new Promise((resolve, reject) => {
      let parser;
      try {
        parser = busboy({ headers: req.headers, limits: { files: 2, fields: 10, fieldSize: 20000 } });
      } catch {
        return reject(new UploadError(400, 'Expected a file upload form.'));
      }
      parser.on('field', (name, value) => { fields[name] = value; });
      parser.on('file', (name, stream, info) => {
        const kind = { video: 'video', thumbnail: 'thumbnail' }[name];
        const ext = normaliseExtension(info.filename);
        if (!kind || files[kind] || !info.filename || problem) return stream.resume();
        if (kind === 'video' && !VIDEO_EXTENSIONS.includes(ext)) {
          refuse(new UploadError(400, `Unsupported video type. Use one of: ${VIDEO_EXTENSIONS.join(' ')}`));
          return stream.resume();
        }
        const limit = kind === 'video' ? maxVideoBytes : MAX_THUMBNAIL_BYTES;
        const tooBig = kind === 'video'
          ? `The video is larger than the upload limit (${formatBytes(limit)}).`
          : `The thumbnail is larger than ${formatBytes(limit)}.`;
        const file = { ext, path: join(kind === 'video' ? originalsDir : thumbnailsDir, `${base}.part`), size: 0 };
        files[kind] = file;
        // Counts bytes and, past the limit, stops writing but keeps reading so parsing goes on.
        const limiter = new Transform({
          transform(chunk, _enc, done) {
            file.size += chunk.length;
            if (file.size > limit) { refuse(new UploadError(413, tooBig)); return done(); }
            done(null, chunk);
          },
        });
        writes.push(pipeline(stream, limiter, createWriteStream(file.path)));
      });
      parser.on('error', () => reject(new UploadError(400, 'The upload was interrupted.')));
      parser.on('close', resolve);
      req.on('aborted', () => reject(new UploadError(400, 'The upload was interrupted.')));
      req.pipe(parser);
    });

    const results = await Promise.allSettled(writes);
    if (results.some(r => r.status === 'rejected')) throw new UploadError(500, 'The upload could not be written to disk (is it full?).');
    if (problem) throw problem;

    const title = (fields.title ?? '').trim();
    if (!title) throw new UploadError(400, 'A title is required.');
    const { video, thumbnail } = files;
    if (!video || video.size === 0) throw new UploadError(400, 'Choose a video file.');
    if (!thumbnail || thumbnail.size === 0) throw new UploadError(400, 'Choose a thumbnail image.');
    const looksRight = IMAGE_SIGNATURES[thumbnail.ext];
    if (!looksRight || !looksRight(await firstBytes(thumbnail.path, 12))) {
      throw new UploadError(400, 'The thumbnail must be a real JPEG, PNG or WebP image.');
    }

    const originalFile = base + video.ext;
    const thumbnailFile = base + thumbnail.ext;
    await rename(video.path, join(originalsDir, originalFile));
    video.path = join(originalsDir, originalFile);
    await rename(thumbnail.path, join(thumbnailsDir, thumbnailFile));
    return { fields, originalFile, thumbnailFile };
  } catch (err) {
    await Promise.allSettled(writes); // files must be closed before Windows lets us delete them
    await Promise.all(Object.values(files).map(f => rm(f.path, { force: true }).catch(() => {})));
    throw err instanceof UploadError ? err : new UploadError(500, 'The upload could not be saved.');
  }
}

export function formatBytes(bytes) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1024 / 1024)} MB`;
}

function normaliseExtension(filename = '') {
  const ext = extname(filename).toLowerCase();
  return ext === '.jpeg' ? '.jpg' : ext;
}

async function firstBytes(path, count) {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(count);
    await handle.read(buffer, 0, count, 0);
    return buffer;
  } finally {
    await handle.close();
  }
}
