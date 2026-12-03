# Back up and recover Monet

Monet backs up PostgreSQL daily at 03:00 Europe/Bratislava. Administrators can also create, download and restore backups under **Settings → Backup**. The API uses the PostgreSQL 16 clients from the public EL9 PostgreSQL 16 image inside the UBI 9 runtime. The dump includes the database schema, data, Prisma migration history and grants on database objects. Prepare PostgreSQL roles separately when recovering on a new server.

## Set up local backups

Choose a backup directory on a different disk from PostgreSQL if possible. Set `BACKUP_HOST_DIR` to its absolute host path in the Compose settings. Without it, Compose uses the `backupdata` named volume. Both the API and migration job mount it at `/var/lib/monet/backups`. Use a directory owned by the container user (UID 1001 with rootful Docker) with mode 0700. Keep one Monet installation per backup directory.

Set `BACKUP_SECRETS_DIR` to a separate host directory. The local Compose default is `./backups/secrets`. The production defaults in `deploy/compose.base.yaml` and `monet.yaml` are `/etc/monet/backup-secrets`. TrueNAS can use an absolute path on a protected dataset. Give the container user read access to the secret files. Compose mounts that directory read-only.

Create a file called `passphrase` in that directory. For example, run the following as the directory owner on the host, then set ownership for the container user as needed. The command fails if the file already exists.

```bash
(umask 077 && set -C && openssl rand -hex 32 > /etc/monet/backup-secrets/passphrase)
```

For `monet.yaml` (OMV) or `compose.yaml` deployments where secrets live in `.env`, you can set `BACKUP_PASSPHRASE` (at least 16 characters, e.g. `openssl rand -hex 32`) in `.env` instead of creating a host file. When both are configured, the mounted `BACKUP_PASSPHRASE_FILE` takes precedence. For Nginx and TrueNAS deployments, keep using the read-only host file so the passphrase stays out of container environment inspection.

Store an offline copy of the passphrase. Losing it makes the backups unrecoverable. Keep old passphrases as long as you keep any backup that used them.

For development outside Compose, install PostgreSQL 16 client tools and set `BACKUP_DIR` and `BACKUP_PASSPHRASE_FILE` (or `BACKUP_PASSPHRASE`) readable by the API process. Set `BACKUP_RCLONE_PASSWORD_FILE` and `BACKUP_RESTORE_DATABASE_URL_FILE` if you use those features.

Create a backup in Settings and wait for **Verified**. Each `.monet-backup` file contains a compressed PostgreSQL dump and its SHA-256 checksum under AES-256-GCM with a scrypt-derived key, a random salt and a random nonce. Monet reads the saved archive back and verifies it before making it available.

Monet keeps the newest daily copy on each of 14 backup days and the newest older daily copy in each of eight weeks. Weeks start on Monday. It also keeps the latest 14 manual copies and eight pre-upgrade copies. Local cleanup runs after backup jobs. If you need to keep a particular copy longer, download it and store it separately.

## Add Google Drive copies

1. On a trusted workstation, run `rclone config` and create a Google Drive remote, such as `monet-drive`. Use your own Google OAuth client ID and the `drive.file` scope. Complete authorization there using a localhost redirect.
2. Encrypt that config with `rclone config encryption set` for the same config file. Put the encrypted file at `rclone.conf` inside the host backup directory. The API user needs write access so rclone can save refreshed credentials in encrypted form.
3. Put the rclone configuration password in a file called `rclone-password` in the mounted secrets directory. Use a different password from the backup passphrase. Set `BACKUP_RCLONE_REMOTE=monet-drive:Monet Backups` in the Compose settings and recreate the API. Give each installation its own Drive folder.
4. Create a backup. Monet uploads the encrypted file, reads the remote copy back, compares its SHA-256 with the local file and updates **Last verified cloud upload**. It retries failed uploads and shows the warning on the administrator dashboard. Cloud retention follows the same policy after a successful verification.

Backups work offline with the cloud remote unset. When a configured remote is unavailable, verified local copies remain available in Settings. The next backup can proceed after the upload retries finish.

## Run a restore

Create a new empty database owned by `migrator` in PostgreSQL 16. Give it a different name from the live database when using Settings. To create it, connect as the PostgreSQL administrator and run:

```sql
CREATE DATABASE monet_recovery OWNER migrator TEMPLATE template0;
```

On a new server, create the `migrator` and restricted `app` roles first with the intended deployment credentials. Put a PostgreSQL URL for `migrator` and the recovery database in `restore-database-url` in the mounted secrets directory. Use the database hostname as seen from the container and percent-encode special characters in the password. Keep the recovery database unused until the restore finishes.

- For a local backup, select **Restore** in Settings and confirm the recovery database.
- For a downloaded backup, put the encrypted file in the backup directory, with read access for UID 1001. Run the packaged CLI using the same Compose files and environment as the deployment.

  ```bash
  docker compose run --rm --no-deps migrate node dist/backup/restore-cli.js /var/lib/monet/backups/<archive>.monet-backup
  ```

  Replace `<archive>` with the downloaded filename stem. A direct CLI run uses `BACKUP_PASSPHRASE_FILE` (or `BACKUP_PASSPHRASE`) and `BACKUP_RESTORE_DATABASE_URL_FILE` to locate the secrets.

After authentication and checksum verification, `pg_restore` applies the dump in a single transaction. The worker and CLI refuse an occupied database. Restore needs temporary disk space for the decrypted dump. The temporary file is private and is removed when the restore exits normally or handles an error.

Compare important counts and recent values in the restored database against the expected backup contents before switching databases. For a cutover, stop the app, update the runtime and migration connections to the recovered database, remove the old recovery-target secret and start with a fresh Redis volume. Keep the original database and backup until the recovered stack is verified.

## Upgrade a populated database

Provide the same backup directory and passphrase to the API and migration job before installing a release with pending migrations. Pause writes during the upgrade. The migration job creates and verifies a local encrypted checkpoint before running Prisma. An unreadable secret, an unavailable backup disk or a dump error blocks the schema upgrade. A fresh database and a deployment with no pending migrations do not require a checkpoint. Keep the previous image tags and the checkpoint until the upgrade is verified.

If the migration stops after writing the checkpoint, the archive remains in the backup directory under an `-upgrade-` filename and can be restored with the CLI.

## Run the automated recovery check

From the repository root, build the API image and run the CI restore check with a disposable PostgreSQL 16 instance.

```bash
docker build -f apps/api/Dockerfile -t monet-api:restore-test .
./scripts/test-backup-restore.sh monet-api:restore-test
```

The check compares row counts and grants after restore, rejects a damaged archive and a wrong passphrase, verifies upload through an isolated rclone remote, and confirms that a missing passphrase blocks a pending upgrade.
