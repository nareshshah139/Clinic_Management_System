import { Module } from '@nestjs/common';
import { GithubModule } from '../../shared/github/github.module';
import { InboxModule } from '../inbox/inbox.module';
import { IssueReportsController } from './issue-reports.controller';
import { IssueReportsService } from './issue-reports.service';

@Module({
  imports: [GithubModule, InboxModule],
  controllers: [IssueReportsController],
  providers: [IssueReportsService],
})
export class IssueReportsModule {}
