#!/usr/bin/env bash
# For a fresh local PostgreSQL cluster only. The fixture creates application tables.
set -eu
cd "$(dirname "$0")/.."
if [ "${PGHOST:-}" != 127.0.0.1 ] || [ "${CONTENT_TEST_DB:-}" != disposable ]; then
  echo 'Set PGHOST=127.0.0.1 and CONTENT_TEST_DB=disposable for an empty local database.' >&2
  exit 2
fi
psql -X -v ON_ERROR_STOP=1 -c 'SET plpgsql.check_asserts = on; SHOW plpgsql.check_asserts' | grep -qw on
export PGOPTIONS='-c plpgsql.check_asserts=on'
psql -X -v ON_ERROR_STOP=1 -f tests/coordination.sql
tmp=$(mktemp -d)
trap 'rm -f "$tmp/one" "$tmp/two" && rmdir "$tmp"' EXIT
query="select count(*) from public.content_queue(2,1,now(),true,77)"
psql -XAt -v ON_ERROR_STOP=1 -c "begin; $query; select pg_sleep(0.5); commit;" > "$tmp/one" &
first=$!
psql -XAt -v ON_ERROR_STOP=1 -c "$query" > "$tmp/two" &
second=$!
wait "$first"
wait "$second"
test "$(grep -h -E '^[01]$' "$tmp/one" "$tmp/two" | sort | tr '\n' ' ')" = "0 1 "
test "$(psql -XAt -c 'select count(*) from public.publications where draft_id=2')" = 1
echo 'PASS concurrent sessions, one approval inserted'
node tests/database-cycle.mjs
