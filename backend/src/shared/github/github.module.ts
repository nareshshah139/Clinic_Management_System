import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GithubIssuesClient } from './github-issues.client';

@Module({
  imports: [ConfigModule],
  providers: [GithubIssuesClient],
  exports: [GithubIssuesClient],
})
export class GithubModule {}
