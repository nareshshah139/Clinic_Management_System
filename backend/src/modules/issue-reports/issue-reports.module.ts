import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GithubModule } from '../../shared/github/github.module';
import { InboxModule } from '../inbox/inbox.module';
import { GithubWebhookController } from './github-webhook.controller';
import { IssueReportsController } from './issue-reports.controller';
import { IssueReportsService } from './issue-reports.service';

@Module({
  imports: [ConfigModule, GithubModule, InboxModule],
  controllers: [IssueReportsController, GithubWebhookController],
  providers: [IssueReportsService],
})
export class IssueReportsModule {}
