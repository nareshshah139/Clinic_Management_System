import { Module } from '@nestjs/common';
import { GithubModule } from '../../shared/github/github.module';
import { IssueReportsController } from './issue-reports.controller';
import { IssueReportsService } from './issue-reports.service';

@Module({
  imports: [GithubModule],
  controllers: [IssueReportsController],
  providers: [IssueReportsService],
})
export class IssueReportsModule {}
