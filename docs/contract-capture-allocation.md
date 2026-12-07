# Approved captures and individual contract progress

Implemented by the contract service, using the NDM only. Migration: `20261207100000-contract-capture-allocation`. This is capture-quota attribution, **not earnings calculation, payment execution or proof of settlement**.

## Allocation policy

- One listed signed contract per project/grower. Multiple unsigned drafts are allowed. Signing a competing contract returns a conflict; a partial unique index protects concurrent requests. Existing competing signed contracts must be explicitly reconciled before applying the migration; none are automatically closed.
- A capture needs an active `treetracker.capture`, its approved raw capture, and the latest approved `field_data.capture_verification` evidence. The capture, wallet registration and contract must identify the same grower. No legacy primary-organization field is consulted.
- The session project must be the contract project. Its Stakeholder organization, the session's resolved organization, processed capture owner, agreement growing organization and approval organization must agree.
- `captured_at >= signed_at`. A capture collected before signing is not automatically backdated into a later contract, even if verified later. Existing eligible NDM approvals after signing can be reconciled on rollout/restart. Legacy processed captures without NDM approval evidence need separate reconciliation.
- Only a currently listed **signed** contract receives new allocations. Completed/cancelled/aborted/unsigned contracts do not. Closing shared agreement terms does not cancel an already signed individual contract.
- Captures are considered in capture-time/UUID order, bounded to 500 per pass. The ledger is unique by capture UUID across all contracts. The contract row is locked before quota accounting and insertion, preventing retries/competing workers from exceeding quota. Surplus captures stay unallocated; there is no silent spillover or automatic contract completion.
- Ledger rows retain session/project/grower/organization, capture time, verification event/reviewer/time, allocation time/source/reason and rate/currency snapshots. Application workflows are insert-only; there is no deletion/reassignment endpoint in this release. Snapshot amounts are **not an earnings or payment ledger**.

```mermaid
flowchart TD
    A[Verification commits an approved NDM capture and review evidence] --> B[Contract-owned reconciliation]
    B --> C{Same grower, project and organization?}
    C -->|No| U[Leave unallocated]
    C -->|Yes| D{Signed before capture and still signed?}
    D -->|No| U
    D -->|Yes| E{Quota space and no prior allocation?}
    E -->|No| U
    E -->|Yes| F[Append contract capture ledger]
    F --> G[Show approved captures / individual quota]
    G -. separate future owning workflow .-> H[Earnings liability and payment settlement]
```

```mermaid
erDiagram
    PROJECT ||--o{ CONTRACT : scopes
    GROWER_ACCOUNT ||--o{ CONTRACT : participates
    AGREEMENT ||--o{ CONTRACT : supplies_terms
    CONTRACT ||--o{ CONTRACT_CAPTURE : allocated_progress
    SESSION ||--o{ CONTRACT_CAPTURE : source_snapshot
    CAPTURE_VERIFICATION ||--o| CONTRACT_CAPTURE : approval_evidence
    CONTRACT_CAPTURE {
      uuid capture_id PK
      uuid contract_id FK
      uuid session_id
      uuid project_id
      uuid grower_account_id
      uuid organization_id
      uuid verification_id
      timestamptz captured_at
      timestamptz allocated_at
    }
```

## Service boundary and recovery

The owner reads existing approved capture/review tables as a transitional read projection; only it writes `contracts.contract_capture`. The Admin API does not insert contract allocations. No synchronous owner call is required in the verification transaction, so a contract-service outage does not undo capture approval. The durable approval records are reconciled after recovery; no browser callback or transient notification is required.

Set `CONTRACT_CAPTURE_ALLOCATION_ENABLED=true` on the owning service after migration. A bounded worker checks signed contracts approximately every 30 seconds, with a keyset cursor across contract UUIDs. It continues pending batches on later passes; larger installations need throughput/query-plan measurement and eventual event-driven ingestion. It does not hold an in-memory-only list of approvals. Read-only demo mode disables background writes. Multiple instances are protected by transaction locks and the ledger primary key; one instance does not rely on another's memory.

Existing signed contractual obligations continue being reconciled by the owner; creating, signing and reading via HTTP remain subject to the existing organization/role and Base/Crown subscription gates. A billing lookup outage does not manufacture or cancel a signed contract. Changing this contractual policy requires an explicit decision.

Administrative project/organization corrections take the same session advisory lock and refuse sessions with allocated contract captures. They do not silently rewrite financial evidence. A future release/reassignment workflow must append a reasoned adjustment and account for any earnings/payments first. Arbitrary out-of-band SQL changes bypass these application guards and require reconciliation.

`GET /admin/contracts/:id/captures` returns a scoped, paged allocation trail. The admin proxy forwards the verified bearer token; owner authorization remains authoritative. The Contracts list/detail shows allocated approved counts and a paged capture trail. Use **Refresh progress** after reconciliation; the UI is not a live event stream.

## Deployment and limitations

Apply the owning migration before deploying the updated owner and Admin API; the API now reads the ledger and protects allocation corrections. Update the demo lockfile to the new API/client/owner commits and rebuild those images. Existing running containers do not receive source changes automatically. No production migration or Plesk container update is performed by committing these changes.

The capture ledger is not yet connected to the earnings consolidation pipeline. No money is sent, no earnings marked paid and no proof-of-payment upload is added here. Worker/person identity remains distinct from grower identity. The [payment module review](payment-module-review.md) records the separate follow-up.


## Verification evidence

Dev migration apply/rollback rehearsal passed. A synthetic outer-transaction fixture exercised matching owner/project/grower, signing-time cutoff, current approval evidence, quota overflow/replay, competing-signature uniqueness, delayed approvals and terminal-state exclusion; every fixture row was rolled back. Focused suites passed 42 Admin API tests, 18 owner tests and 5 demo configuration tests; API/client builds and changed-source lint passed. Six additional contract BDD specifications were syntax/traceability validated, not executed as browser scenarios. The updated code is not yet deployed to the running Plesk containers.
