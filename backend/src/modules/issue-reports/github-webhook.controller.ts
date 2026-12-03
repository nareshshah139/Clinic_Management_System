import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  type RawBodyRequest,
  Req,
  Res,
  ServiceUnavailableException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiTags } from '@nestjs/swagger';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { GithubIssuesClient } from '../../shared/github/github-issues.client';
import { InboxService } from '../inbox/inbox.service';
import { mapGithubEvent, repositoryFullName } from './github-webhook.event';

const IGNORED = 202;

function signatureMatches(
  secret: string,
  rawBody: Buffer | undefined,
  header: string | undefined,
): boolean {
  if (!rawBody || !header) return false;
  const expected = Buffer.from(
    `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`,
  );
  const received = Buffer.from(header);
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}

/**
 * @cc [owner:nareshshah139,label:security] github-webhook-signature
 * A request without a valid X-Hub-Signature-256 for the configured GITHUB_WEBHOOK_SECRET MUST be refused
 * with 401 and change nothing, and with no secret configured every request MUST get 503. Only comments
 * from OWNER, MEMBER or COLLABORATOR authors who are not bots MAY reach staff; comments the app posted
 * itself MUST NOT come back as developer messages.
 */
@ApiTags('Issue Reports')
@Controller('integrations/github')
export class GithubWebhookController {
  constructor(
    private readonly config: ConfigService,
    private readonly github: GithubIssuesClient,
    private readonly inbox: InboxService,
  ) {}

  @Post('webhook')
  @SetMetadata('isPublic', true)
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Headers('x-github-event') event: string | undefined,
    @Body() payload: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const secret = this.config.get<string>('GITHUB_WEBHOOK_SECRET')?.trim();
    if (!secret)
      throw new ServiceUnavailableException('GitHub webhook is not configured');
    if (!signatureMatches(secret, req.rawBody, signature)) {
      throw new UnauthorizedException('Invalid signature');
    }

    const ignored = (reason: string) => {
      res.status(IGNORED);
      return { ok: true, result: 'ignored', reason };
    };
    const repository = repositoryFullName(payload);
    if (repository?.toLowerCase() !== this.github.issuesRepo.toLowerCase()) {
      return ignored('the event is from another repository');
    }
    const outcome = mapGithubEvent(event, payload);
    if (outcome.kind === 'ignore') return ignored(outcome.reason);

    const message = await this.inbox.appendExternalMessage(
      repository as string,
      outcome.issueNumber,
      outcome.login,
      outcome.body,
      outcome.externalId,
    );
    return message
      ? { ok: true, result: 'delivered' }
      : ignored('no conversation is tied to this issue');
  }
}
