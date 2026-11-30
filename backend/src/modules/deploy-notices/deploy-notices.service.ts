import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../shared/database/prisma.service';
import {
  GithubIssuesClient,
  PullRequestRecord,
} from '../../shared/github/github-issues.client';
import { CLAUDE_AUTHOR } from '../inbox/inbox.view';
import { InboxService } from '../inbox/inbox.service';
import { planNotices, prNumbersFromSubject } from './deploy-notice.plan';

export type AnnounceResult =
  | { status: 'skipped' }
  | { status: 'already-announced' }
  | { status: 'baseline' }
  | { status: 'announced'; planned: number; delivered: number };

@Injectable()
export class DeployNoticesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DeployNoticesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GithubIssuesClient,
    private readonly inbox: InboxService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    if (this.config.get<string>('NODE_ENV') === 'test') return;
    this.announce().then(
      (result) =>
        this.logger.log(`Deploy announcement: ${JSON.stringify(result)}`),
      (error: Error) =>
        this.logger.error(
          `Could not announce this deploy: ${error.message}`,
          error.stack,
        ),
    );
  }

  async announce(): Promise<AnnounceResult> {
    const sha = this.deployedSha;
    if (!sha || !this.github.enabled) return { status: 'skipped' };
    if (await this.prisma.deployAnnouncement.findUnique({ where: { sha } })) {
      return { status: 'already-announced' };
    }
    const previous = await this.prisma.deployAnnouncement.findFirst({
      orderBy: [{ createdAt: 'desc' }, { sha: 'desc' }],
    });
    if (!previous) {
      await this.record(sha);
      return { status: 'baseline' };
    }

    const pulls = await this.shippedPulls(previous.sha, sha);
    if (!pulls) {
      this.logger.warn(
        `GitHub has no commit range from ${previous.sha} to ${sha}, so ${sha} becomes the new baseline and this deploy announces nothing`,
      );
      await this.record(sha);
      return { status: 'baseline' };
    }
    const { issuesRepo } = this.github;
    const notices = planNotices(pulls, {
      issuesRepo,
      codeRepo: this.github.codeRepo,
    });
    let delivered = 0;
    for (const notice of notices) {
      const message = await this.inbox.appendExternalMessage(
        issuesRepo,
        notice.issue,
        CLAUDE_AUTHOR,
        notice.text,
        `deployed:${notice.issue}:${notice.pr}`,
      );
      if (message) delivered += 1;
    }
    await this.record(sha);
    return { status: 'announced', planned: notices.length, delivered };
  }

  private get deployedSha() {
    return ['DEPLOY_COMMIT_SHA', 'RAILWAY_GIT_COMMIT_SHA']
      .map((name) => this.config.get<string>(name)?.trim())
      .find(Boolean);
  }

  private async record(sha: string) {
    await this.prisma.deployAnnouncement.createMany({
      data: [{ sha }],
      skipDuplicates: true,
    });
  }

  private async shippedPulls(previous: string, sha: string) {
    const range = await this.github.compareCommits(previous, sha);
    if (!range) return null;
    const { commits, total } = range;
    if (total > commits.length) {
      this.logger.warn(
        `GitHub listed ${commits.length} of ${total} commits between ${previous} and ${sha}; the rest get no notice`,
      );
    }
    const numbers = new Set<number>();
    for (const commit of commits) {
      const fromSubject = prNumbersFromSubject(commit.subject);
      const found = fromSubject.length
        ? fromSubject
        : await this.github.mergedPullNumbersForCommit(commit.sha);
      found.forEach((number) => numbers.add(number));
    }
    const pulls: PullRequestRecord[] = [];
    for (const number of numbers) {
      const pull = await this.github.getPullRequest(number);
      if (pull) pulls.push(pull);
    }
    return pulls;
  }
}
