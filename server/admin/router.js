const express = require('express');
const { ContractContext } = require('./context');
const workflows = require('./workflows');
const { authentication } = require('./authentication');
const { entitlement } = require('./entitlement');

function adminError(error, _req, res, _next) {
  const status =
    error.statusCode || (['23505', '23503'].includes(error.code) ? 409 : 503);
  let message = 'The contract service could not complete this operation';
  if (error.statusCode) message = error.message;
  else if (status === 409)
    message = 'The contract references changed or already exist';
  res.status(status).json({ error: message });
}
function createAdminRouter({
  pool,
  authenticate = authentication(),
  authorizeSubscription = entitlement,
}) {
  const router = express.Router();
  const context = new ContractContext(pool);
  router.use(authenticate);
  router.use((req, _res, next) =>
    Promise.resolve(
      authorizeSubscription(context, req, {
        organizationId: req.body?.organizationId || req.query.organizationId,
      }),
    )
      .then(() => next())
      .catch(next),
  );
  const route =
    (fn, created = false) =>
    (req, res, next) =>
      Promise.resolve()
        .then(() => fn(context, req))
        .then((value) => res.status(created ? 201 : 200).json(value))
        .catch(next);
  router.get(
    '/contract-options',
    route((s, r) => workflows.contractOptions(s, r, r.query)),
  );
  router.post(
    '/contracts',
    route((s, r) => workflows.saveContract(s, r, undefined, r.body), true),
  );
  router.patch(
    '/contracts/:id',
    route((s, r) => workflows.saveContract(s, r, r.params.id, r.body)),
  );
  router.get(
    '/contracts/:id/history',
    route((s, r) => workflows.contractHistory(s, r, r.params.id)),
  );
  router.get(
    '/contracts/:id/captures',
    route((s, r) => workflows.contractCaptures(s, r, r.params.id, r.query)),
  );
  router.get(
    '/agreement-options',
    route((s, r) => workflows.agreementOptions(s, r, r.query)),
  );
  router.get(
    '/agreements',
    route((s, r) => workflows.agreements(s, r, r.query)),
  );
  router.post(
    '/agreements',
    route((s, r) => workflows.saveAgreement(s, r, undefined, r.body), true),
  );
  router.patch(
    '/agreements/:id',
    route((s, r) => workflows.saveAgreement(s, r, r.params.id, r.body)),
  );
  router.get(
    '/agreements/:id/history',
    route((s, r) => workflows.agreementHistory(s, r, r.params.id)),
  );
  router.get(
    '/growers/:id/worker-verification',
    route((s, r) => workflows.workerVerification(s, r, r.params.id)),
  );
  router.post(
    '/growers/:id/worker-verification',
    route(
      (s, r) => workflows.workerVerification(s, r, r.params.id, r.body),
      true,
    ),
  );
  router.use(adminError);
  return router;
}
// Existing callers must use the same authorization, transaction and audit rules.
function legacyWrites(options) {
  const router = createAdminRouter(options);
  return (req, res, next) => {
    const match = /^\/(contract|agreement)(?:\/([^/]+))?\/?$/i.exec(req.path);
    if (!match || !['POST', 'PATCH'].includes(req.method)) return next();
    const original = req.url;
    req.url = `/${
      match[1].toLowerCase() === 'contract' ? 'contracts' : 'agreements'
    }${match[2] ? `/${match[2]}` : ''}`;
    return router(req, res, (error) => {
      req.url = original;
      next(error);
    });
  };
}
module.exports = { createAdminRouter, legacyWrites, adminError };
