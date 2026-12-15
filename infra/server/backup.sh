#!/bin/sh
# Runs in the backup container (compose.yaml):
#   nightly          one dump a day at BACKUP_TIME (UTC); older ones than KEEP_DAYS go
#   now <name>       a dump right away
#   restore <file>   replaces the database by a dump
set -eu
umask 077
cd /backups

# Written under another name first: a dump that broke off never looks like a good one. Chained,
# because `set -e` doesn't hold inside a function whose result is tested.
dump() {
  pg_dump --format=custom --file="$1.part" &&
    mv "$1.part" "$1" &&
    echo "Saved $1 ($(du -h "$1" | cut -f1))"
}

case "$1" in
  nightly)
    while true; do
      today="qa-$(date -u +%Y-%m-%d).dump"
      # Compared as numbers: 0130 and later. A server that was off at that time catches up.
      if [ ! -e "$today" ] && [ "$(date -u +%H%M)" -ge "$(echo "$BACKUP_TIME" | tr -d :)" ]; then
        # A failure is tried again a minute later; the platform tells its operators if none succeeds.
        dump "$today" && find . -name 'qa-*.dump' -mtime "+$KEEP_DAYS" -delete || true
      fi
      sleep 60
    done
    ;;
  now)
    dump "qa-$2.dump"
    ;;
  restore)
    fresh="${PGDATABASE}_restored"
    dropdb --if-exists "$fresh"
    createdb "$fresh"
    pg_restore --dbname="$fresh" --no-owner --exit-on-error "$2"
    # Only now that the dump has proved whole does the present database go.
    dropdb --maintenance-db=postgres --force "$PGDATABASE"
    psql --dbname=postgres --quiet --command "ALTER DATABASE $fresh RENAME TO $PGDATABASE"
    echo "Restored $2"
    ;;
esac
