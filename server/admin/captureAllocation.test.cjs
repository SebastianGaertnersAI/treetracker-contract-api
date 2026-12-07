const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  allocateContractCaptures,
  startCaptureAllocator,
} = require('./captureAllocation');

function fixture({
  status = 'signed',
  used = 0,
  valid = true,
  failure = false,
} = {}) {
  const calls = [];
  const row = {
    id: 'capture',
    session_id: 'session',
    captured_at: '2026-12-08T00:00:00Z',
  };
  const db = {
    release() {
      calls.push('release');
    },
    async query(sql, args) {
      calls.push(sql);
      if (sql.startsWith('SELECT c.*,a.'))
        return {
          rows: [
            {
              listed: true,
              status,
              signed_at: '2026-12-07',
              project_id: 'project',
              grower_account_id: 'grower',
              organization_id: 'org',
              capture_quota: 1,
            },
          ],
        };
      if (sql.startsWith('SELECT status,listed'))
        return { rows: [{ status, listed: true }] };
      if (sql.startsWith('SELECT count')) return { rows: [{ count: used }] };
      if (sql.includes('FROM treetracker.capture c'))
        return { rows: args[4] && !valid ? [] : [row] };
      if (sql.startsWith('INSERT')) {
        if (failure) throw Error('fixture failure');
        assert.equal(JSON.parse(args[0]).length, 1);
        return { rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return { calls, pool: { connect: async () => db } };
}
test('unsigned and terminal contracts cannot acquire captures', async () => {
  for (const status of ['unsigned', 'completed', 'cancelled', 'aborted']) {
    const f = fixture({ status });
    assert.equal(
      (await allocateContractCaptures(f.pool, 'contract')).allocated,
      0,
    );
    assert(!f.calls.some((sql) => sql.startsWith('INSERT')));
  }
});
test('reserves quota under a contract lock and rechecks eligibility under the session lock', async () => {
  const f = fixture();
  assert.equal(
    (await allocateContractCaptures(f.pool, 'contract')).allocated,
    1,
  );
  const lock = f.calls.findIndex((sql) =>
    sql.includes('pg_advisory_xact_lock'),
  );
  const rowLock = f.calls.findIndex((sql) => sql.includes('FOR UPDATE'));
  const reads = f.calls
    .map((sql, i) => (sql.includes('FROM treetracker.capture c') ? i : -1))
    .filter((i) => i >= 0);
  assert(lock < rowLock && rowLock < reads[1]);
  assert(f.calls.includes('COMMIT'));
});
test('quota-full contracts never over-allocate', async () => {
  const f = fixture({ used: 1 });
  assert.equal(
    (await allocateContractCaptures(f.pool, 'contract')).allocated,
    0,
  );
  assert(!f.calls.some((sql) => sql.startsWith('INSERT')));
});
test('ownership changed before locking is rechecked and skipped', async () => {
  const f = fixture({ valid: false });
  assert.equal(
    (await allocateContractCaptures(f.pool, 'contract')).allocated,
    0,
  );
  assert(!f.calls.some((sql) => sql.startsWith('INSERT')));
});
test('failed ledger inserts roll back and release the database connection', async () => {
  const f = fixture({ failure: true });
  await assert.rejects(allocateContractCaptures(f.pool, 'contract'));
  assert(f.calls.includes('ROLLBACK'));
  assert.equal(f.calls.at(-1), 'release');
});
test('read-only/default-disabled workers never query the database', () => {
  let called = false;
  const stop = startCaptureAllocator(
    {
      query() {
        called = true;
      },
    },
    { enabled: false },
  );
  stop();
  assert.equal(called, false);
});
