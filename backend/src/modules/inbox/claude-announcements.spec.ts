import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import requestHttp from 'supertest';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { ClaudeAnnouncementsController } from './claude-announcements.controller';
import { InboxService } from './inbox.service';

const TOKEN = 'claude-inbox-test-token-0123456789';
const ENDPOINT = '/integrations/claude/announcements';

const doctor = {
  id: 'u-doctor',
  firstName: 'Asha',
  lastName: 'Rao',
  role: UserRole.DOCTOR,
  branchId: 'b1',
  branch: { name: 'Main' },
};

const valid = {
  key: 'pr-247',
  subject: 'You now have an Inbox',
  body: 'Open Inbox from the top bar.',
  audience: { roles: [UserRole.DOCTOR] },
};

describe('Claude announcements endpoint', () => {
  let app: INestApplication;
  let env: Record<string, string>;
  const inbox = {
    announcementAudience: jest.fn(),
    announce: jest.fn(),
  };

  const post = (body: unknown = valid, authorization = `Bearer ${TOKEN}`) =>
    requestHttp(app.getHttpServer())
      .post(ENDPOINT)
      .set('authorization', authorization)
      .send(body as object);
  const touchedNothing = () => {
    expect(inbox.announcementAudience).not.toHaveBeenCalled();
    expect(inbox.announce).not.toHaveBeenCalled();
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ClaudeAnnouncementsController],
      providers: [
        { provide: InboxService, useValue: inbox },
        { provide: ConfigService, useValue: { get: (k: string) => env[k] } },
        {
          provide: APP_GUARD,
          inject: [Reflector],
          useFactory: (reflector: Reflector) => new JwtAuthGuard(reflector),
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => {
    env = { CLAUDE_INBOX_TOKEN: TOKEN };
    inbox.announcementAudience.mockReset().mockResolvedValue([doctor]);
    inbox.announce
      .mockReset()
      .mockResolvedValue({ recipients: 1, delivered: 1, alreadyDelivered: 0 });
  });

  describe('who may call it', () => {
    it('answers a call that carries only the token, because it is not behind the staff login', async () => {
      await post({ ...valid, dryRun: true }).expect(200);
    });

    it.each([
      ['no token configured', undefined],
      ['a blank token configured', '   '],
    ])('answers 503 for every call with %s', async (_name, configured) => {
      env = configured === undefined ? {} : { CLAUDE_INBOX_TOKEN: configured };
      await post().expect(503);
      await post(valid, 'Bearer ').expect(503);
      touchedNothing();
    });

    it.each([
      ['a wrong token', `Bearer not-the-token`],
      [
        'a wrong token of the right length',
        `Bearer ${'x'.repeat(TOKEN.length)}`,
      ],
      ['the token with extra characters', `Bearer ${TOKEN}x`],
      ['the token under another scheme', `Basic ${TOKEN}`],
      ['the token alone', TOKEN],
      ['an empty header', ''],
    ])('answers 401 and does nothing for %s', async (_name, authorization) => {
      await post(valid, authorization).expect(401);
      touchedNothing();
    });

    it('answers 401 when the Authorization header is missing', async () => {
      await requestHttp(app.getHttpServer())
        .post(ENDPOINT)
        .send(valid)
        .expect(401);
      touchedNothing();
    });

    it('accepts the scheme in any letter case and ignores whitespace around the configured token', async () => {
      env = { CLAUDE_INBOX_TOKEN: `  ${TOKEN}\n` };
      await post(valid, `bearer ${TOKEN}`).expect(200);
    });
  });

  describe('what it accepts', () => {
    it.each([
      ['a key with capital letters', { key: 'PR-247' }],
      ['a key with a colon', { key: 'pr:247' }],
      ['a key with a space', { key: 'pr 247' }],
      ['a key that starts with a dash', { key: '-pr' }],
      ['a key of 81 characters', { key: 'a'.repeat(81) }],
      ['no key', { key: undefined }],
      ['a key that is not text', { key: 247 }],
      ['a blank subject', { subject: '   ' }],
      ['no subject', { subject: undefined }],
      ['a subject over 120 characters', { subject: 'x'.repeat(121) }],
      ['a blank body', { body: '' }],
      ['a body over 4000 characters', { body: 'x'.repeat(4001) }],
      ['no audience', { audience: undefined }],
      ['an audience that is a list', { audience: [UserRole.DOCTOR] }],
      ['a PATIENT role', { audience: { roles: ['PATIENT'] } }],
      ['a LAB_TECH role', { audience: { roles: ['LAB_TECH'] } }],
      ['an unknown role', { audience: { roles: ['JANITOR'] } }],
      [
        'a repeated role',
        { audience: { roles: [UserRole.DOCTOR, UserRole.DOCTOR] } },
      ],
      ['an empty role list', { audience: { roles: [] } }],
      ['an empty branch list', { audience: { branchIds: [] } }],
      ['an empty user list', { audience: { userIds: [] } }],
      ['a blank user id', { audience: { userIds: [''] } }],
      [
        'more than 200 user ids',
        {
          audience: { userIds: Array.from({ length: 201 }, (_, i) => `u${i}`) },
        },
      ],
      ['a misspelt audience field', { audience: { role: [UserRole.DOCTOR] } }],
      ['a misspelt dryRun', { dry_run: true }],
      ['dryRun as text', { dryRun: 'yes' }],
      ['a null role list', { audience: { roles: null } }],
      ['a null branch list', { audience: { branchIds: null } }],
      ['a null user list', { audience: { userIds: null } }],
      ['a null dryRun', { dryRun: null }],
      ['a field the route does not know', { recipients: ['u1'] }],
    ])('answers 400 and does nothing for %s', async (_name, change) => {
      await post({ ...valid, ...change }).expect(400);
      touchedNothing();
    });

    it.each([
      ['a list', [valid]],
      ['text', 'announce'],
      ['nothing', undefined],
    ])('answers 400 for a body that is %s', async (_name, body) => {
      const request = requestHttp(app.getHttpServer())
        .post(ENDPOINT)
        .set('authorization', `Bearer ${TOKEN}`);
      await (
        body === undefined ? request : request.send(body as object)
      ).expect(400);
      touchedNothing();
    });

    it('takes an audience of {} as everyone', async () => {
      await post({ ...valid, audience: {} }).expect(200);
      expect(inbox.announcementAudience).toHaveBeenCalledWith({});
    });
  });

  describe('what it does', () => {
    it('lists the people it would reach on a dry run, and sends to no one', async () => {
      const res = await post({ ...valid, dryRun: true }).expect(200);
      expect(res.body).toEqual({
        dryRun: true,
        recipientCount: 1,
        recipients: [
          {
            id: 'u-doctor',
            name: 'Asha Rao',
            role: UserRole.DOCTOR,
            branch: { id: 'b1', name: 'Main' },
          },
        ],
      });
      expect(inbox.announce).not.toHaveBeenCalled();
    });

    it('sends the trimmed text to the audience it resolved, and reports the counts and the people', async () => {
      inbox.announce.mockResolvedValue({
        recipients: 1,
        delivered: 0,
        alreadyDelivered: 1,
      });
      const res = await post({
        ...valid,
        subject: '  Padded  ',
        body: '\n Hello \n',
        dryRun: false,
      }).expect(200);
      expect(inbox.announcementAudience).toHaveBeenCalledWith(valid.audience);
      expect(inbox.announce).toHaveBeenCalledWith({
        key: 'pr-247',
        subject: 'Padded',
        body: 'Hello',
        recipients: [doctor],
      });
      expect(res.body).toMatchObject({
        dryRun: false,
        recipientCount: 1,
        delivered: 0,
        alreadyDelivered: 1,
        recipients: [{ id: 'u-doctor', name: 'Asha Rao' }],
      });
    });

    it.each([true, false])(
      'answers 400 and sends nothing when no one matches, with dryRun %s',
      async (dryRun) => {
        inbox.announcementAudience.mockResolvedValue([]);
        const res = await post({ ...valid, dryRun }).expect(400);
        expect((res.body as { message: string }).message).toBe(
          'The audience matches no active staff',
        );
        expect(inbox.announce).not.toHaveBeenCalled();
      },
    );
  });
});
