import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../shared/database/prisma.module';
import { GithubModule } from '../../shared/github/github.module';
import { InboxModule } from '../inbox/inbox.module';
import { DeployNoticesService } from './deploy-notices.service';

@Module({
  imports: [ConfigModule, PrismaModule, GithubModule, InboxModule],
  providers: [DeployNoticesService],
})
export class DeployNoticesModule {}
