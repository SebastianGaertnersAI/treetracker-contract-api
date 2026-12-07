const log = require('loglevel');

const candidateSql = `SELECT c.id,c.session_id,c.captured_at,v.id AS verification_id,
 v.reviewer_id,v.created_at AS verified_at
 FROM treetracker.capture c
 JOIN field_data.session s ON s.id=c.session_id
 JOIN field_data.wallet_registration w ON w.id=s.originating_wallet_registration_id
 JOIN stakeholder.project p ON p.id=s.project_id
 JOIN stakeholder.stakeholder o ON o.id=p.organization_id AND lower(o.type)='organization'
 JOIN field_data.raw_capture r ON r.id=c.id AND r.session_id=s.id AND r.status='approved'
 JOIN LATERAL (SELECT id,reviewer_id,created_at,organization_id,decision
   FROM field_data.capture_verification WHERE capture_id=c.id
   ORDER BY created_at DESC,id DESC LIMIT 1) v ON v.decision='approved' AND v.organization_id=o.id
 WHERE c.status='active' AND c.grower_account_id=$1 AND w.grower_account_id=$1
 AND s.project_id=$2 AND p.organization_id=$3 AND c.planting_organization_id=$3
 AND (s.organization_id=o.id::text OR s.organization_id=o.entity_id::text)
 AND c.captured_at >= $4::timestamptz
 AND ($5::uuid[] IS NULL OR c.id=ANY($5::uuid[]))
 AND NOT EXISTS(SELECT 1 FROM contracts.contract_capture allocated WHERE allocated.capture_id=c.id)
 ORDER BY c.captured_at,c.id LIMIT 500`;

function takeWithinQuota(rows, quota, allocated) {
  return rows.slice(0, Math.max(0, Number(quota) - Number(allocated)));
}

async function allocateContractCaptures(pool, contractId) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const meta = (
      await db.query(
        `SELECT c.*,a.growing_organization_id AS organization_id,
      a.capture_payment,a.capture_payment_currency FROM contracts.contract c
      JOIN contracts.agreement a ON a.id=c.agreement_id WHERE c.id=$1`,
        [contractId],
      )
    ).rows[0];
    if (
      !meta ||
      !meta.listed ||
      meta.status !== 'signed' ||
      !meta.signed_at ||
      !meta.project_id ||
      !meta.grower_account_id ||
      !meta.capture_quota
    ) {
      await db.query('COMMIT');
      return { allocated: 0 };
    }
    const params = [
      meta.grower_account_id,
      meta.project_id,
      meta.organization_id,
      meta.signed_at,
    ];
    const candidates = (await db.query(candidateSql, [...params, null])).rows;
    // Corrections take the same advisory locks before checking the allocation ledger.
    // We never row-lock another service's tables or mutate their ownership here.
    // eslint-disable-next-line no-restricted-syntax -- Serialize sorted locks to avoid deadlocks.
    for (const session of [
      ...new Set(candidates.map((row) => row.session_id)),
    ].sort())
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `contract-allocation-session:${session}`,
      ]);
    const current = (
      await db.query(
        'SELECT status,listed FROM contracts.contract WHERE id=$1 FOR UPDATE',
        [contractId],
      )
    ).rows[0];
    if (!current?.listed || current.status !== 'signed') {
      await db.query('COMMIT');
      return { allocated: 0 };
    }
    const used = Number(
      (
        await db.query(
          'SELECT count(*)::int AS count FROM contracts.contract_capture WHERE contract_id=$1',
          [contractId],
        )
      ).rows[0].count,
    );
    const valid = candidates.length
      ? (
          await db.query(candidateSql, [
            ...params,
            candidates.map((row) => row.id),
          ])
        ).rows
      : [];
    const chosen = takeWithinQuota(valid, meta.capture_quota, used);
    let allocated = 0;
    if (chosen.length) {
      const result = await db.query(
        `INSERT INTO contracts.contract_capture
        (capture_id,contract_id,session_id,project_id,grower_account_id,organization_id,captured_at,
         verification_id,verified_by,verified_at,capture_payment_snapshot,currency_snapshot)
        SELECT d.id,$2,d.session_id,$3,$4,$5,d.captured_at,d.verification_id,d.reviewer_id,d.verified_at,$6,$7
        FROM jsonb_to_recordset($1::jsonb) AS d(id uuid,session_id uuid,captured_at timestamptz,
          verification_id uuid,reviewer_id uuid,verified_at timestamptz)
        ON CONFLICT(capture_id) DO NOTHING RETURNING capture_id`,
        [
          JSON.stringify(chosen),
          contractId,
          meta.project_id,
          meta.grower_account_id,
          meta.organization_id,
          meta.capture_payment,
          meta.capture_payment_currency,
        ],
      );
      allocated = result.rowCount;
    }
    await db.query('COMMIT');
    return {
      allocated,
      used: used + allocated,
      quota: Number(meta.capture_quota),
    };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

function startCaptureAllocator(pool, options = {}) {
  const enabled =
    options.enabled ??
    (process.env.CONTRACT_CAPTURE_ALLOCATION_ENABLED === 'true' &&
      process.env.DEMO_READ_ONLY !== 'true');
  if (!enabled) return () => {};
  let busy = false;
  let stopped = false;
  let after = null;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const { rows } = await pool.query(
        `SELECT c.id FROM contracts.contract c
        WHERE c.listed AND c.status='signed' AND c.project_id IS NOT NULL AND c.grower_account_id IS NOT NULL
        AND c.signed_at IS NOT NULL AND ($1::uuid IS NULL OR c.id>$1)
        AND (SELECT count(*) FROM contracts.contract_capture l WHERE l.contract_id=c.id)<c.capture_quota
        ORDER BY c.id LIMIT 100`,
        [after],
      );
      if (!rows.length) after = null;
      // eslint-disable-next-line no-restricted-syntax -- Bound sequential work avoids exhausting the DB pool.
      for (const row of rows) {
        if (stopped) break;
        await allocateContractCaptures(pool, row.id);
        after = row.id;
      }
    } catch (error) {
      // Never log capture/grower identities, credentials or upstream response bodies.
      log.error(
        'Contract capture reconciliation deferred',
        /^[0-9A-Z]{5}$/.test(error.code || '') ? error.code : 'retry',
      );
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, options.interval || 30000);
  timer.unref();
  tick();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
module.exports = {
  allocateContractCaptures,
  startCaptureAllocator,
  takeWithinQuota,
  candidateSql,
};
