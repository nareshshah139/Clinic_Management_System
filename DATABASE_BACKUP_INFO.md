# Database Backup Information

The app has no backup endpoint or button. Backups are taken outside the app server:

- **Production (Railway)**: use the Postgres service's managed backups (Railway dashboard, Postgres service, Backups).
- **Operator-run dump**: `pg_dump "$DATABASE_URL" > backup.sql`, run from an operator machine.

Dumps hold patient data across every branch. Store them encrypted, outside the app server and outside git (`backups/` is git-ignored). Restore with `psql "$DATABASE_URL" < backup.sql` into an isolated database first.
