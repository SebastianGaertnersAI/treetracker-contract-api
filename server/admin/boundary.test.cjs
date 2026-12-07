const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express'),
  http = require('supertest');
const {
  generateKeyPair,
  SignJWT,
  exportJWK,
  createLocalJWKSet,
} = require('jose');
const { authentication } = require('./authentication');
const { createAdminRouter, legacyWrites } = require('./router');
const { contractTransition } = require('./workflows');
const { entitlement } = require('./entitlement');
const org = '11111111-2222-4333-8444-555555555555',
  actor = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  issuer = 'https://identity.example/realms/treetracker';
test('allocation history hides contracts outside the signed organization scope', async () => {
  const calls = [];
  const pool = {
    query: async (sql, args) => {
      calls.push([sql, args]);
      if (sql.startsWith('SELECT c.id FROM contracts.contract'))
        return { rows: [], rowCount: 0 };
      return { rows: [{ id: org, entity_id: 3488 }], rowCount: 1 };
    },
  };
  const response = await http(appFor(pool))
    .get('/admin/contracts/' + actor + '/captures')
    .set('Authorization', 'Bearer ' + (await token({}, ['org-admin-saas'])));
  assert.equal(response.status, 404);
  assert(!calls.some(([sql]) => sql.includes('SELECT capture_id')));
});
let pair, auth;
before(async () => {
  pair = await generateKeyPair('RS256');
  const jwk = await exportJWK(pair.publicKey);
  jwk.kid = 'test-key';
  auth = authentication({
    issuer,
    clientIds: ['admin-fixture'],
    keySet: createLocalJWKSet({ keys: [jwk] }),
  });
});
async function token(overrides = {}, roles = ['greenstand-admin']) {
  return new SignJWT({
    azp: 'admin-fixture',
    organization_id: '3488',
    realm_access: { roles },
    ...overrides,
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setSubject(actor)
    .setIssuer(overrides.iss || issuer)
    .setIssuedAt()
    .setExpirationTime(overrides.exp || '5m')
    .sign(pair.privateKey);
}
function appFor(pool, authorizeSubscription = async () => {}) {
  const app = express();
  app.use(express.json());
  app.use(
    '/admin',
    createAdminRouter({ pool, authenticate: auth, authorizeSubscription }),
  );
  app.use(legacyWrites({ pool, authenticate: auth, authorizeSubscription }));
  return app;
}
function poolForSigning() {
  const calls = [];
  return {
    calls,
    query: async () => ({ rows: [{ id: org, entity_id: 3488 }], rowCount: 1 }),
    connect: async () => ({
      release() {},
      query: async (sql) => {
        calls.push(sql);
        if (sql.startsWith('SELECT c.*'))
          return {
            rows: [
              {
                id: org,
                status: 'unsigned',
                project_id: org,
                grower_account_id: actor,
                capture_quota: 100,
              },
            ],
            rowCount: 1,
          };
        return { rows: [], rowCount: 0 };
      },
    }),
  };
}
test('requires a verified bearer token even with forged actor and role headers', async () => {
  const pool = poolForSigning();
  const result = await http(appFor(pool))
    .post('/admin/contracts')
    .set('X-User-Id', actor)
    .set('X-Roles', 'greenstand-admin')
    .send({});
  assert.equal(result.status, 401);
  assert.equal(pool.calls.length, 0);
});
test('rejects a wrong issuer and an unrelated authorized client', async () => {
  for (const overrides of [
    { iss: 'https://other.example/realms/treetracker' },
    { azp: 'untrusted-client' },
  ]) {
    const response = await http(appFor(poolForSigning()))
      .post('/admin/contracts')
      .set('Authorization', 'Bearer ' + (await token(overrides)))
      .send({});
    assert.equal(response.status, 401);
  }
});
test('rejects an expired signed token', async () => {
  const response = await http(appFor(poolForSigning()))
    .post('/admin/contracts')
    .set('Authorization', 'Bearer ' + (await token({ exp: 1 })))
    .send({});
  assert.equal(response.status, 401);
});
test('cannot bypass manual worker approval through new or legacy signing routes', async () => {
  for (const path of [
    '/admin/contracts/' + org,
    '/contract/' + org,
    '/Contract/' + org + '/',
  ]) {
    const pool = poolForSigning();
    const response = await http(appFor(pool))
      .patch(path)
      .set('Authorization', 'Bearer ' + (await token()))
      .set('X-User-Id', 'forged')
      .send({
        organizationId: org,
        expected_status: 'unsigned',
        status: 'signed',
        reason: 'Fixture signing',
      });
    assert.equal(response.status, 409);
    assert.match(response.body.error, /Manual worker approval/);
    assert(pool.calls.includes('ROLLBACK'));
    assert(!pool.calls.some((sql) => /^(INSERT|UPDATE) /.test(sql)));
  }
});
test('preserves all beta lifecycle transitions', () => {
  for (const [from, to] of [
    ['unsigned', 'signed'],
    ['unsigned', 'aborted'],
    ['signed', 'completed'],
    ['signed', 'cancelled'],
  ])
    contractTransition(from, to);
  for (const [from, to] of [
    ['signed', 'unsigned'],
    ['completed', 'signed'],
    ['aborted', 'unsigned'],
  ])
    assert.throws(() => contractTransition(from, to));
});
test('resolves actor from signed claims, ignoring a forged actor header', async () => {
  let observed;
  const app = express();
  app.use(auth);
  app.get('/', (req, res) => {
    observed = req.user.id;
    res.json({ id: req.user.id });
  });
  const response = await http(app)
    .get('/')
    .set('Authorization', 'Bearer ' + (await token()))
    .set('X-User-Id', 'forged');
  assert.equal(response.status, 200);
  assert.equal(observed, actor);
});
test('checks Base/Crown at the owner on every new and legacy write route', async () => {
  const originalFetch = global.fetch,
    key = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = 'fixture-only';
  global.fetch = async (url) => ({
    ok: true,
    json: async () =>
      String(url).includes('/customers/search')
        ? {
            data: [{ id: 'cus_fixture', metadata: { organization_uuid: org } }],
            has_more: false,
          }
        : {
            data: [
              {
                status: 'active',
                items: { data: [{ quantity: 1, price: { id: 'root-only' } }] },
              },
            ],
            has_more: false,
          },
  });
  try {
    const jwt = await token({}, ['org-admin-saas']);
    for (const [method, path] of [
      ['post', '/admin/contracts'],
      ['patch', '/admin/contracts/' + org],
      ['post', '/admin/agreements'],
      ['patch', '/admin/agreements/' + org],
      ['post', '/contract'],
      ['patch', '/contract/' + org],
      ['post', '/agreement'],
      ['patch', '/agreement/' + org],
    ]) {
      const pool = poolForSigning();
      const result = await http(appFor(pool, entitlement))
        [method](path)
        .set('Authorization', 'Bearer ' + jwt)
        .send({ organizationId: org });
      assert.equal(result.status, 403, path);
      assert.equal(pool.calls.length, 0);
    }
  } finally {
    global.fetch = originalFetch;
    if (key === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = key;
  }
});

test('does not grant contract management to verification-only users', async () => {
  const pool = poolForSigning();
  const response = await http(appFor(pool))
    .post('/admin/contracts')
    .set('Authorization', 'Bearer ' + (await token({}, ['org'])))
    .set('X-Roles', 'greenstand-admin')
    .send({ organizationId: org });
  assert.equal(response.status, 403);
  assert.equal(pool.calls.length, 0);
});
test('rejects a valid member token selecting another organization', async () => {
  const pool = poolForSigning();
  const response = await http(appFor(pool))
    .post('/admin/contracts')
    .set('Authorization', 'Bearer ' + (await token({}, ['org-admin-saas'])))
    .send({ organizationId: actor });
  assert.equal(response.status, 403);
  assert.equal(pool.calls.length, 0);
});
test('enforces an audience when the deployment configures one', async () => {
  const jwk = await exportJWK(pair.publicKey);
  jwk.kid = 'test-key';
  const verify = authentication({
    issuer,
    clientIds: ['admin-fixture'],
    audience: 'contract-api',
    keySet: createLocalJWKSet({ keys: [jwk] }),
  });
  const app = express();
  app.use(verify);
  app.get('/', (_req, res) => res.sendStatus(200));
  app.use(require('./router').adminError);
  for (const [claims, status] of [
    [{}, 401],
    [{ aud: 'other-api' }, 401],
    [{ aud: 'contract-api' }, 200],
  ]) {
    const response = await http(app)
      .get('/')
      .set('Authorization', 'Bearer ' + (await token(claims)));
    assert.equal(response.status, status);
  }
});

test('allows configured Base/Crown prices and fails closed on entitlement outages', async () => {
  const savedFetch = global.fetch;
  const saved = {};
  for (const key of [
    'STRIPE_SECRET_KEY',
    'STRIPE_PRICE_BASE',
    'STRIPE_PRICE_CROWN',
  ])
    saved[key] = process.env[key];
  process.env.STRIPE_SECRET_KEY = 'fixture-only';
  process.env.STRIPE_PRICE_BASE = 'base-fixture';
  process.env.STRIPE_PRICE_CROWN = 'crown-fixture';
  const context = {
      organization: async () => org,
      pool: { query: async () => ({ rows: [{ entity_id: 3488 }] }) },
    },
    req = { user: { policy: { policies: [{ name: 'org-admin-saas' }] } } };
  try {
    for (const price of ['base-fixture', 'crown-fixture']) {
      global.fetch = async (url) => ({
        ok: true,
        json: async () =>
          String(url).includes('/customers/search')
            ? {
                data: [
                  { id: 'cus_fixture', metadata: { organization_uuid: org } },
                ],
                has_more: false,
              }
            : {
                data: [
                  {
                    status: 'active',
                    items: { data: [{ quantity: 1, price: { id: price } }] },
                  },
                ],
                has_more: false,
              },
      });
      await entitlement(context, req, {});
    }
    global.fetch = async () => {
      throw Error('Unavailable');
    };
    await assert.rejects(
      () => entitlement(context, req, {}),
      (e) => e.statusCode === 503,
    );
  } finally {
    global.fetch = savedFetch;
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});
