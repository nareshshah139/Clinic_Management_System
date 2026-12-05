import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { createHash, timingSafeEqual } from 'node:crypto';
import { AnnouncementDto, parseAnnouncement } from './dto/announcement.dto';
import { AnnouncementRecipient, InboxService } from './inbox.service';

const digest = (value: string) => createHash('sha256').update(value).digest();

function tokenMatches(secret: string, header: string | undefined): boolean {
  const presented = header?.match(/^Bearer (.+)$/i)?.[1];
  return !!presented && timingSafeEqual(digest(presented), digest(secret));
}

const toRecipientView = (recipient: AnnouncementRecipient) => ({
  id: recipient.id,
  name: `${recipient.firstName} ${recipient.lastName}`.trim(),
  role: recipient.role,
  branch: { id: recipient.branchId, name: recipient.branch.name },
});

/**
 * @cc [owner:nareshshah139,label:security] claude-announcement-token
 * A request without Authorization: Bearer <CLAUDE_INBOX_TOKEN> MUST be refused with 401 and change nothing,
 * and with no CLAUDE_INBOX_TOKEN configured every request MUST get 503. A body with a field the route does
 * not define, or an audience that matches no active clinic staff user, MUST be refused with 400 and send
 * nothing. Only active clinic staff (neither PATIENT nor LAB_TECH) MAY receive an announcement, each in a
 * conversation of their own that cannot be answered.
 */
@ApiTags('Inbox')
@Controller('integrations/claude')
export class ClaudeAnnouncementsController {
  private readonly logger = new Logger(ClaudeAnnouncementsController.name);

  constructor(
    private readonly config: ConfigService,
    private readonly inbox: InboxService,
  ) {}

  @Post('announcements')
  @SetMetadata('isPublic', true)
  @HttpCode(200)
  @ApiBody({ type: AnnouncementDto })
  async announce(
    @Headers('authorization') authorization: string | undefined,
    @Body() payload: unknown,
  ) {
    const token = this.config.get<string>('CLAUDE_INBOX_TOKEN')?.trim();
    if (!token) {
      throw new ServiceUnavailableException(
        'Claude announcements are not configured',
      );
    }
    if (!tokenMatches(token, authorization)) {
      throw new UnauthorizedException('Invalid token');
    }

    const { key, subject, body, audience, dryRun } =
      await parseAnnouncement(payload);
    const people = await this.inbox.announcementAudience(audience);
    if (people.length === 0) {
      throw new BadRequestException('The audience matches no active staff');
    }
    const recipients = people.map(toRecipientView);
    if (dryRun) {
      return { dryRun: true, recipientCount: recipients.length, recipients };
    }

    const outcome = await this.inbox.announce({
      key,
      subject,
      body,
      recipients: people,
    });
    this.logger.log(
      `Announcement ${key}: delivered ${outcome.delivered}, already delivered ${outcome.alreadyDelivered}`,
    );
    return {
      dryRun: false,
      recipientCount: outcome.recipients,
      delivered: outcome.delivered,
      alreadyDelivered: outcome.alreadyDelivered,
      recipients,
    };
  }
}
