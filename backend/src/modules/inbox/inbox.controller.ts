import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { Roles } from '../../shared/decorators/roles.decorator';
import {
  CreateThreadDto,
  MessagePageQuery,
  SendMessageDto,
  ThreadPageQuery,
} from './dto/inbox.dto';
import { Actor, InboxService } from './inbox.service';

const INBOX_ROLES = [
  UserRole.OWNER,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.DOCTOR,
  UserRole.NURSE,
  UserRole.RECEPTION,
  UserRole.PHARMACIST,
  UserRole.ACCOUNTANT,
];

/**
 * @cc [owner:nareshshah139,label:security] inbox-route-access
 * Every inbox route MUST be open to clinic staff and MUST refuse PATIENT and LAB_TECH with 403. Only the
 * participants of a thread MAY read it, reply to it or mark it read; anyone else MUST get 404, never a
 * sign that the thread exists. A new thread MUST be refused with 400 unless every recipient is an
 * active clinic staff user (neither PATIENT nor LAB_TECH) of the sender's own branch.
 */
@ApiTags('Inbox')
@Controller('inbox')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
@Roles(...INBOX_ROLES)
export class InboxController {
  constructor(private readonly service: InboxService) {}

  @Get('recipients')
  recipients(@Request() req: { user: Actor }) {
    return this.service.listRecipients(req.user);
  }

  @Get('threads')
  threads(@Query() query: ThreadPageQuery, @Request() req: { user: Actor }) {
    return this.service.listThreads(req.user, query);
  }

  @Get('unread-count')
  unreadCount(@Request() req: { user: Actor }) {
    return this.service.getUnreadCount(req.user);
  }

  @Post('threads')
  createThread(@Body() dto: CreateThreadDto, @Request() req: { user: Actor }) {
    return this.service.createThread(dto, req.user);
  }

  @Get('threads/:id')
  thread(@Param('id') id: string, @Request() req: { user: Actor }) {
    return this.service.getThread(id, req.user);
  }

  @Get('threads/:id/messages')
  messages(
    @Param('id') id: string,
    @Query() { before, after, limit }: MessagePageQuery,
    @Request() req: { user: Actor },
  ) {
    if (before && !after) {
      return this.service.olderMessages(id, before, req.user, limit);
    }
    if (after && !before) {
      return this.service.newerMessages(id, after, req.user, limit);
    }
    throw new BadRequestException('Pass exactly one of before or after');
  }

  @Post('threads/:id/messages')
  send(
    @Param('id') id: string,
    @Body() dto: SendMessageDto,
    @Request() req: { user: Actor },
  ) {
    return this.service.reply(id, dto.body, req.user);
  }

  @Post('threads/:id/read')
  @HttpCode(200)
  markRead(@Param('id') id: string, @Request() req: { user: Actor }) {
    return this.service.markRead(id, req.user);
  }
}
