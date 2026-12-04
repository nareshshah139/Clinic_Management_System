import { BadRequestException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { mkdir } from 'fs/promises';
import { diskStorage } from 'multer';
import { tmpdir } from 'os';
import { join } from 'path';

const AUDIO_EXTENSIONS = new Map([
  ['audio/webm', '.webm'],
  ['audio/mpeg', '.mp3'],
  ['audio/mp4', '.mp4'],
  ['audio/wav', '.wav'],
  ['audio/ogg', '.ogg'],
  ['audio/x-m4a', '.m4a'],
  ['audio/m4a', '.m4a'],
]);

export function audioMimeType(mimetype?: string): string | undefined {
  const type = (mimetype ?? '').split(';')[0].trim().toLowerCase();
  return AUDIO_EXTENSIONS.has(type) ? type : undefined;
}

const TRANSCRIBE_UPLOAD_LIMIT_BYTES = (() => {
  const mb = Number(process.env.TRANSCRIBE_MAX_FILE_MB || 100);
  const safeMb = Number.isFinite(mb) && mb > 0 ? mb : 100;
  return safeMb * 1024 * 1024;
})();

/**
 * @cc [owner:nareshshah139,label:security] transcribe-temp-storage
 * Transcription uploads MUST be written only under os.tmpdir(), never under the working
 * directory or uploads/. The declared MIME type, with parameters such as codecs removed,
 * MUST be on the audio allowlist and is checked in the multer fileFilter before any byte is
 * written. The stored filename MUST use the fixed extension for that type, never the
 * caller's. The route MUST delete the stored file on every path after multer, including
 * empty, rejected and failed uploads.
 */
export const transcribeUploadOptions = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      const dir = join(tmpdir(), 'clinic-transcribe');
      mkdir(dir, { recursive: true, mode: 0o700 }).then(
        () => cb(null, dir),
        (error: Error) => cb(error, dir),
      );
    },
    filename: (_req, file, cb) => {
      const extension =
        AUDIO_EXTENSIONS.get(audioMimeType(file.mimetype) ?? '') ?? '.bin';
      cb(null, `${Date.now()}_${randomBytes(6).toString('hex')}${extension}`);
    },
  }),
  fileFilter: (
    _req: unknown,
    file: { mimetype?: string },
    cb: (error: Error | null, accept: boolean) => void,
  ) => {
    if (!audioMimeType(file.mimetype))
      return cb(new BadRequestException('Unsupported audio type'), false);
    cb(null, true);
  },
  limits: { fileSize: TRANSCRIBE_UPLOAD_LIMIT_BYTES, files: 1 },
};
