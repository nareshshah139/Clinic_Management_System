import { BadGatewayException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GithubIssuesClient } from './github-issues.client';

describe('GitHub client reading what shipped', () => {
  const realFetch = global.fetch;
  let urls: string[];
  let reply: { status: number; body: unknown };
  let env: Record<string, string>;
  let client: GithubIssuesClient;
  const clientFor = (settings: Record<string, string>) =>
    new GithubIssuesClient({ get: (key: string) => settings[key] } as ConfigService);

  beforeEach(() => {
    urls = [];
    reply = { status: 200, body: {} };
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    }) as typeof fetch;
    env = { GITHUB_ISSUES_TOKEN: 'ghp_test', GITHUB_ISSUES_REPO: 'acme/clinic-issues', GITHUB_CODE_REPO: 'acme/clinic' };
    client = clientFor(env);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('files issues in the issues repository, comments in the repository it is given, and reads code and pull requests from the code repository', async () => {
    reply.body = { number: 5, html_url: 'https://github.com/acme/clinic-issues/issues/5', total_commits: 0, commits: [] };
    await client.createIssue({ title: 't', body: 'b', labels: [] });
    await client.createComment('acme/old-issues', 5, 'c');
    await client.compareCommits('old', 'new');
    await client.mergedPullNumbersForCommit('abc');
    await client.getPullRequest(240);
    expect(urls).toEqual([
      'https://api.github.com/repos/acme/clinic-issues/issues',
      'https://api.github.com/repos/acme/old-issues/issues/5/comments',
      'https://api.github.com/repos/acme/clinic/compare/old...new',
      'https://api.github.com/repos/acme/clinic/commits/abc/pulls',
      'https://api.github.com/repos/acme/clinic/pulls/240',
    ]);
  });

  it('uses the same default repository for both when neither is set, and ignores blanks', () => {
    const unset = clientFor({});
    expect([unset.issuesRepo, unset.codeRepo]).toEqual(['nareshshah139/Clinic_Management_System', 'nareshshah139/Clinic_Management_System']);
    const blank = clientFor({ GITHUB_ISSUES_REPO: '  ', GITHUB_CODE_REPO: ' ' });
    expect([blank.issuesRepo, blank.codeRepo]).toEqual([unset.issuesRepo, unset.codeRepo]);
  });

  it('lists the commits between two deploys by their first line, with the full count', async () => {
    reply.body = {
      total_commits: 300,
      commits: [
        { sha: 'a1', commit: { message: 'feat(print): logo on every bill (#245)\n\nLong body\nmore' } },
        { sha: 'b2', commit: { message: 'Merge branch main' } },
      ],
    };

    await expect(client.compareCommits('old', 'new')).resolves.toEqual({
      total: 300,
      commits: [
        { sha: 'a1', subject: 'feat(print): logo on every bill (#245)' },
        { sha: 'b2', subject: 'Merge branch main' },
      ],
    });
    expect(urls).toEqual(['https://api.github.com/repos/acme/clinic/compare/old...new']);
  });

  it('keeps a revision from rewriting the request path', async () => {
    reply.body = { total_commits: 0, commits: [] };
    await client.compareCommits('a/../../x', 'new?per_page=1');
    expect(urls[0]).toBe('https://api.github.com/repos/acme/clinic/compare/a%2F..%2F..%2Fx...new%3Fper_page%3D1');
  });

  it('answers null when GitHub does not know one of the two deploys', async () => {
    reply = { status: 404, body: { message: 'Not Found' } };
    await expect(client.compareCommits('gone', 'new')).resolves.toBeNull();
  });

  it('fails when GitHub refuses the comparison for any other reason', async () => {
    reply = { status: 500, body: { message: 'Server Error' } };
    await expect(client.compareCommits('old', 'new')).rejects.toBeInstanceOf(BadGatewayException);
  });

  it('names only the merged pull requests of a commit', async () => {
    reply.body = [
      { number: 7, merged_at: '2026-11-28T15:28:39Z' },
      { number: 8, merged_at: null },
      { number: 9 },
    ];
    await expect(client.mergedPullNumbersForCommit('abc')).resolves.toEqual([7]);
    expect(urls).toEqual(['https://api.github.com/repos/acme/clinic/commits/abc/pulls']);
  });

  it('reads a pull request body and whether it merged', async () => {
    reply.body = { number: 240, body: 'Fixes #237', merged_at: '2026-11-28T15:28:39Z' };
    await expect(client.getPullRequest(240)).resolves.toEqual({ number: 240, body: 'Fixes #237', merged: true });

    reply.body = { number: 241, body: null, merged_at: null };
    await expect(client.getPullRequest(241)).resolves.toEqual({ number: 241, body: null, merged: false });
  });

  it('answers null for a number that is not a pull request', async () => {
    reply = { status: 404, body: { message: 'Not Found' } };
    await expect(client.getPullRequest(237)).resolves.toBeNull();
  });

  it('fails on any other refusal', async () => {
    reply = { status: 403, body: { message: 'rate limited' } };
    await expect(client.getPullRequest(240)).rejects.toBeInstanceOf(BadGatewayException);
  });
});
