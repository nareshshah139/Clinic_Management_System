import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'fs';
import os = require('os');
import { dirname, extname, join } from 'path';
import request from 'supertest';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard';
import { transcribeWithOpenAI } from '../../../shared/transcription/openai-transcribe';
import { splitSpeakers } from '../../../shared/transcription/speaker-split';
import { ReviewBookingService } from '../review-booking';
import { VisitsController } from '../visits.controller';
import { VisitsService } from '../visits.service';

jest.mock('file-type', () => ({ fileTypeFromBuffer: jest.fn() }));
jest.mock('../../../shared/transcription/openai-transcribe', () => ({ transcribeWithOpenAI: jest.fn() }));
jest.mock('../../../shared/transcription/openai-realtime', () => ({ createLiveTranscriptionCall: jest.fn() }));
jest.mock('../../../shared/transcription/speaker-split', () => ({ splitSpeakers: jest.fn() }));

const realTmpdir = os.tmpdir();
const transcribe = jest.mocked(transcribeWithOpenAI);
const split = jest.mocked(splitSpeakers);

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe('POST /visits/transcribe uploads', () => {
  let app: INestApplication;
  let appRoot: string;
  let tempRoot: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [VisitsController],
      providers: [
        { provide: VisitsService, useValue: {} },
        { provide: ReviewBookingService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    split.mockResolvedValue({ segments: [], doctorText: 'Take it twice daily.', patientText: '' });
    appRoot = mkdtempSync(join(realTmpdir, 'transcribe-app-root-'));
    tempRoot = mkdtempSync(join(realTmpdir, 'transcribe-os-tmp-'));
    jest.spyOn(process, 'cwd').mockReturnValue(appRoot);
    jest.spyOn(os, 'tmpdir').mockReturnValue(tempRoot);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(appRoot, { recursive: true, force: true });
    rmSync(tempRoot, { recursive: true, force: true });
  });

  const upload = (bytes: Buffer, filename: string, contentType: string) =>
    request(app.getHttpServer()).post('/visits/transcribe').attach('file', bytes, { filename, contentType });

  it.each([
    ['text/html', 'page.html', '<script>alert(document.domain)</script>'],
    ['image/svg+xml', 'logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'],
    ['application/octet-stream', 'recording.webm', 'RIFF'],
  ])('rejects a %s upload without writing anything to disk', async (contentType, filename, body) => {
    await upload(Buffer.from(body), filename, contentType).expect(400);

    expect(transcribe).not.toHaveBeenCalled();
    expect(filesUnder(tempRoot)).toEqual([]);
    expect(existsSync(join(appRoot, 'uploads'))).toBe(false);
  });

  it('keeps the recording under the OS temp directory with a fixed audio extension and deletes it after success', async () => {
    let seen: { path: string; mimetype: string; filename: string; existedDuringCall: boolean } | undefined;
    transcribe.mockImplementation(async audio => {
      seen = { ...audio, existedDuringCall: existsSync(audio.path) };
      return { text: 'Apply the cream at night.', segments: [] };
    });

    const response = await upload(Buffer.from('RIFF....WEBM'), 'x.html', 'audio/webm;codecs=opus').expect(201);

    expect(response.body.text).toBe('Apply the cream at night.');
    expect(seen).toMatchObject({ mimetype: 'audio/webm', existedDuringCall: true });
    expect(extname(seen!.path)).toBe('.webm');
    expect(extname(seen!.filename)).toBe('.webm');
    expect(dirname(seen!.path).startsWith(tempRoot)).toBe(true);
    expect(existsSync(seen!.path)).toBe(false);
    expect(filesUnder(tempRoot)).toEqual([]);
    expect(existsSync(join(appRoot, 'uploads'))).toBe(false);
  });

  it.each([
    ['audio/mpeg', '.mp3'],
    ['audio/mp4', '.mp4'],
    ['audio/wav', '.wav'],
    ['audio/ogg', '.ogg'],
    ['audio/x-m4a', '.m4a'],
  ])('stores %s as %s whatever the caller names the file', async (contentType, extension) => {
    let storedAs = '';
    transcribe.mockImplementation(async audio => {
      storedAs = extname(audio.path);
      return { text: 'ok', segments: [] };
    });

    await upload(Buffer.from('audio-bytes'), 'evil.svg', contentType).expect(201);

    expect(storedAs).toBe(extension);
    expect(filesUnder(tempRoot)).toEqual([]);
  });

  it('deletes the recording when transcription fails', async () => {
    let storedPath = '';
    transcribe.mockImplementation(async audio => {
      storedPath = audio.path;
      throw new Error('OpenAI is down');
    });

    await upload(Buffer.from('audio-bytes'), 'visit.webm', 'audio/webm').expect(503);

    expect(storedPath).not.toBe('');
    expect(existsSync(storedPath)).toBe(false);
    expect(filesUnder(tempRoot)).toEqual([]);
  });

  it('rejects an empty recording and still deletes the stored file', async () => {
    await upload(Buffer.alloc(0), 'empty.webm', 'audio/webm').expect(400);

    expect(transcribe).not.toHaveBeenCalled();
    expect(filesUnder(tempRoot)).toEqual([]);
    expect(existsSync(join(appRoot, 'uploads'))).toBe(false);
  });

  it('answers an empty transcript when no file is sent', async () => {
    const response = await request(app.getHttpServer()).post('/visits/transcribe').field('note', 'no audio').expect(201);

    expect(response.body).toEqual({ text: '' });
    expect(filesUnder(tempRoot)).toEqual([]);
  });
});
