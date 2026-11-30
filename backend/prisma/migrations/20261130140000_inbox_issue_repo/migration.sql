-- A GitHub issue is identified by its repository and its number: numbers restart in a new repository.
-- DropIndex
DROP INDEX "inbox_threads_githubIssueNumber_key";

-- AlterTable
ALTER TABLE "inbox_threads" ADD COLUMN     "githubIssueRepo" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "inbox_threads_githubIssueRepo_githubIssueNumber_key" ON "inbox_threads"("githubIssueRepo", "githubIssueNumber");

-- AddCheck
ALTER TABLE "inbox_threads" ADD CONSTRAINT "inbox_threads_github_issue_check" CHECK (("githubIssueRepo" IS NULL) = ("githubIssueNumber" IS NULL));
