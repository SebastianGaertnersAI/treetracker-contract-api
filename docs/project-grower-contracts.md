# Project contracts and manual worker review

Development implementation, 2026-11-28. Migration: `20261128090000-project-grower-contracts`. Writes are now owned by the contract service admin workflows; the admin API forwards original bearer tokens. Legacy contract/agreement writes use these same rules. Do not deploy only the UI or only the admin API: the migration is required first.

One agreement supplies shared terms to many individual contracts. Each new contract references an active `stakeholder.project`, a `treetracker.grower_account`, and an open agreement owned by the same growing organization. `capture_quota` is a positive individual quota; agreement `max_captures` supplies a form default only. The quota means approved captures. Approved quota attribution now uses the contract-owned ledger described in [Contract capture allocation](contract-capture-allocation.md). Reconciliation requires that migration and the enabled owning worker; it does not calculate earnings or record payments.

```mermaid
erDiagram
  AGREEMENT ||--o{ CONTRACT : terms
  PROJECT ||--o{ CONTRACT : includes
  GROWER_ACCOUNT ||--o{ CONTRACT : grower
  GROWER_ACCOUNT ||--o{ WORKER_VERIFICATION : reviewed
  CONTRACT ||--o{ CONTRACT_EVENT : history
  WORKER_VERIFICATION o|--o{ CONTRACT_EVENT : signing_evidence
```

Existing `worker_id` is preserved. Only exact UUID matches are backfilled into `grower_account_id`; no identity is guessed or stakeholder person created. Dev contracts currently use grower UUIDs, while dev earnings use stakeholder UUIDs. This migration does not rewrite earnings, `grower_account.person_id`, or payment-recipient identities. Their verified mapping still needs reconciliation before payout integration.

New contracts start unsigned. Signing through the owning workflow requires a linked project, grower and quota and the latest append-only manual review to be approved. Greenstand admins record a completed mobile-money test payment's registered name, provider, account reference, transaction reference, UTC check date and review notes. The application sends no money. Review records are platform-admin only and stored in the contracts schema, never browser logs. Contract creation/status changes are permitted to Greenstand admins and organization SaaS admins within their approved organization. Ordinary verification staff cannot manage them.

Beta transitions are preserved: unsigned → signed/aborted; signed → completed/cancelled. Terminal contracts cannot reopen. Status updates lock the contract, require expected current status and record actor/reason/timestamps atomically. Signing records the specific approval used. Later reviews do not rewrite historical signatures. No automatic cancellation or payment revocation is implied by a later rejected review.

Existing beta contracts may lack a project or individual quota and cannot be signed until those links are resolved. The current admin form creates new contracts from open agreements; agreement authoring and opening now use the scoped admin integration and existing contracts schema. Document listing is retained; uploading/signing documents and initiating payouts are separate work.

Dev migration was rehearsed with a rollback and then applied. Transactional fixtures verified creation, approval gate, signing, completion, stale-state denial and event history; all fixtures rolled back. Jest covers transitions, permissions, cross-organization project rejection and future-date validation. BDD specs in the admin client remain manual acceptance criteria, not automated end-to-end tests.

## Agreement authoring and lifecycle

Migration `20261128100000-agreement-event-history` records immutable agreement event snapshots. The Agreements tab supports planning-draft creation and explicit Planning → Open/Aborted and Open → Closed changes. An agreement stores shared rate, currency, default quota, funder and an existing earnings calculation rule. Creation and status changes require an audit reason. Only the growing organization can manage the agreement; read access also preserves the existing agreement-owner scope. A closed agreement is unavailable for new contracts and does not cancel individual contracts.

Ordinary organization admins may use rules they own or that existing authorized agreements already reference. Platform admins may explicitly select any listed rule. Funding organizations are restricted to the current organization or existing funders for its agreements; the integration does not expose an unrestricted funding directory. New earnings rules, species-dependent payout authoring and agreement term editing are not implemented here. Dev currently has a listed rule named `test`; no real payment rule or financial terms were invented or activated by the agent.

## Multi-organization growers

A grower may have active memberships and project enrollments in several organizations at once. Individual contract creation accepts an active grower_account_org membership in the project's organization even if the legacy primary organization differs. Contract organization still comes from the agreement/project, and these must match. Adding another membership does not cancel old contracts, close enrollments, transfer observations or move earnings. Session/project allocation determines capture ownership; contract and earnings references are independent of a mutable primary profile field. Worker-person identity reconciliation remains a separate payout prerequisite.
