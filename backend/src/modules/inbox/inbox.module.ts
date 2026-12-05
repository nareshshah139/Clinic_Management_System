import { Module } from '@nestjs/common';
import { PrismaModule } from '../../shared/database/prisma.module';
import { GithubModule } from '../../shared/github/github.module';
import { ClaudeAnnouncementsController } from './claude-announcements.controller';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';

@Module({
  imports: [PrismaModule, GithubModule],
  controllers: [InboxController, ClaudeAnnouncementsController],
  providers: [InboxService],
  exports: [InboxService],
})
export class InboxModule {}
