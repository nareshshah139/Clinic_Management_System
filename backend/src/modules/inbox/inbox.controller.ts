import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { Roles } from '../../shared/decorators/roles.decorator';
import { CreateThreadDto, SendMessageDto } from './dto/inbox.dto';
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
  UserRole.LAB_TECH,
];

/**
 * @cc [owner:nareshshah139,label:security] inbox-route-access
 * Every inbox route MUST be open to staff of every role and MUST refuse PATIENT with 403. Only the
 * participants of a thread MAY read it, reply to it or mark it read; anyone else MUST get 404, never a
 * sign that the thread exists. A new thread MUST be refused with 400 unless every recipient is an
 * active, non-patient staff user of the sender's own branch.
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
  threads(@Request() req: { user: Actor }) {
    return this.service.listThreads(req.user);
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

  @Post('threads/:id/messages')
  async send(
    @Param('id') id: string,
    @Body() dto: SendMessageDto,
    @Request() req: { user: Actor },
  ) {
    const { message } = await this.service.sendMessage(id, dto.body, req.user);
    return message;
  }

  @Post('threads/:id/read')
  @HttpCode(200)
  markRead(@Param('id') id: string, @Request() req: { user: Actor }) {
    return this.service.markRead(id, req.user);
  }
}
