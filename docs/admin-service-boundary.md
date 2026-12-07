# Contract administration service boundary

The contract service now owns agreement/contract creation, lifecycle changes, worker-review writes and audit transactions. The admin API forwards the original bearer token; it does not write contracts tables for these workflows. Its contract list/document and dashboard reads remain reporting adapters for now. No production deployment or database grants were changed during this development task.

```mermaid
sequenceDiagram
 participant UI as Admin panel
 participant A as Admin API
 participant C as Contract service
 participant K as Keycloak JWKS
 participant S as Stripe
 participant DB as Contracts database
 UI->>A: Authorized request
 A->>C: HTTPS + original bearer token
 C->>K: Obtain signing keys (cached)
 C->>C: Verify signature, issuer, expiry, authorized client and actor
 C->>DB: Resolve token organization and requested scope
 C->>S: Verify Base/Crown entitlement (platform exemption)
 C->>C: Apply role and workflow rules
 C->>DB: Atomic write + audit event
 C-->>A: Result or safe error
 A-->>UI: Result
```

## Endpoints and legacy protection

`/admin/agreements`, `/admin/contracts`, their history/status endpoints, picker options and `/admin/growers/:id/worker-verification` use the owning workflows. POST/PATCH on legacy `/agreement` and `/contract` paths are routed to those same workflows before the old handlers. Case variants and trailing slashes are covered. Existing callers must supply a bearer token and the new explicit organization/project/grower/quota/reason/expected-status fields where applicable. Old payloads do not silently retain weaker signing rules.

The original legacy read and other-domain routes are not migrated by this change and still require the existing deployment's gateway/network controls. Do not interpret this as completion of the entire beta service's authorization migration. Legacy write integration tests using anonymous old payloads must be migrated to the authenticated workflow; the focused new tests exercise the replacement paths. The old contract/agreement model classes remain for legacy read compatibility but their HTTP write handlers are intercepted.

## Identity and entitlement

Use `.env.admin.example` as a configuration guide. The service independently checks RS256 JWT signatures against the configured realm's JWKS, issuer, expiration, issued-at, UUID subject and explicit authorized-client allowlist. Actor IDs and roles come from signed claims, never forwarded actor/organization headers. Organization IDs in bodies are requested scope, not authority: non-platform users must match their signed numeric organization claim resolved through Stakeholder. Optional configured audience is enforced when set; an audience mapper is a rollout hardening step, not a Keycloak change made by this task.

The contract service independently enforces Base/Crown access using read-only Stripe Customers/Subscriptions lookups, preserving active/trialing/past_due recovery behavior. This avoids trusting an admin-provided entitlement boolean. A future dedicated SaaS entitlement API can replace this adapter without moving contract writes back to the admin API. Configure sandbox/live price IDs consistently; lookups fail closed. Platform admins retain operational access. No Stripe writes or payments are performed here. Mutation transport does not automatically retry; persisted create-command idempotency remains a production hardening task. On an ambiguous create timeout, check records/audit before manual retry.

## Database ownership

Only contracts-schema rows are mutated. Stakeholder organization/project/user-permission and Treetracker grower records are read as existing NDM references. Cross-domain row locks were removed; worker-review/signing serialization uses a transaction-scoped advisory lock owned by this workflow. Agreement/contract/audit locks remain inside the contracts schema. Cross-domain lifecycle changes are not globally transactional and references should eventually be resolved through owning APIs/events.

Use a dedicated contract-service DB role for contracts DML plus necessary reference SELECTs and advisory locks. Remove contracts-schema DML from the admin API role only after confirming it is not a shared credential and no other remaining caller needs it. Existing dev credentials are shared; this task did not revoke grants, create privileged service credentials or alter Keycloak. Keep database grants and network routing as an explicit deployment step.

## Runtime and rollout

Node 22+ is required for the maintained JOSE dependency and native fetch. Docker and package engines are updated. GitHub rejected publishing Actions changes because the connected OAuth token lacks workflow scope. The exact reviewed workflow changes are saved in docs/contract-admin-ci.patch; they are not active until applied by an authorized maintainer. This patch upgrades existing CI runtimes and adds focused boundary tests. Apply the two existing contract migrations from this PR before starting the upgraded service. Configure database CA, issuer, accepted clients, Stripe read-only key and price IDs. Then configure `CONTRACT_SERVICE_URL` on the admin API and deploy that API. HTTPS is required for non-loopback upstream URLs; no bearer token is sent across plaintext production HTTP or redirects. Missing/unavailable owner returns 503 and never falls back to local writes. The local dev UI remains on port 3002, using domain API 3008 and owning contract service 3007.

Rollback must roll back compatible client/API/service deployments together; do not restore an unauthenticated legacy write endpoint as a fallback. Read-only reporting endpoints can be moved separately in a later change. No schema migration is introduced by this refactor.

## Evidence and limits

`npm run test-admin` covers signature/issuer/client/expiry validation, forged identity headers, configured audience, role/scope rejection, lower-plan owner gates and signing through both new and legacy URLs. The admin API tests cover bearer forwarding, conflict propagation and no local fallback. Dev transaction fixtures verify agreement create/open/close, contract creation/approval/sign/complete and audit history using the owning workflow; every fixture is rolled back. The pre-existing full legacy DB/API suite was not run against a production database and is not claimed as passing. Browser testing performs no actual contract signature, worker approval or payment.


## Contract capture attribution

The contract owner also writes its own approved-capture allocation ledger. Its opt-in worker reads durable NDM approval evidence, never mutates Field Data/Treetracker ownership, and uses idempotent capture uniqueness plus quota locks. This transitional cross-domain read projection is explicit; an event/API projection can replace it later. Admin ownership corrections coordinate via a shared session advisory lock and check the read-only ledger before changing existing scope. No earnings/payment mutation boundary has been moved into the Admin API. See `contract-capture-allocation.md` for rollout order and pending financial integration.
