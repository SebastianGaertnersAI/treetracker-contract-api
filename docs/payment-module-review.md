# Payment and earnings module review

Review date: 7 December 2026. **Findings and proposed follow-up, not an implemented payment replacement.** Current `treetracker-earnings-api` main commit checked: `7b8933329dbcb89a3317651803bc104882f8efb2`.

## Existing capabilities

The earnings service already links earnings to a contract and worker, with amount/currency, consolidation period, status, paid/confirmed dates, payment method, transaction reference, confirming administrator and single/batch confirmation. It provides CSV export/import. Payment confirmation checks worker, amount, currency and capture count against the calculated earning and rejects already-paid/cancelled/already-confirmed rows. Batch CSV files are uploaded to private S3 objects.

Sources:

- [Earnings schema and original payment columns](https://github.com/Greenstand/treetracker-earnings-api/blob/main/database/migrations/sqls/20211018163418-createEarning-up.sql)
- [Payment-method column rename](https://github.com/Greenstand/treetracker-earnings-api/blob/main/database/migrations/sqls/20220304062214-alterColumnPaymentSystem-up.sql)
- [Single payment confirmation validation](https://github.com/Greenstand/treetracker-earnings-api/blob/main/server/models/Earnings.js)
- [Batch confirmation and transaction handling](https://github.com/Greenstand/treetracker-earnings-api/blob/main/server/services/EarningsService.js)
- [Private CSV storage](https://github.com/Greenstand/treetracker-earnings-api/blob/main/server/services/S3Service.js)

## Gaps for project/grower contracts

Payment confirmation currently changes the earnings row to paid; it is not a separate append-only payment-attempt/settlement ledger. The inspected paths do not provide partial settlements, reversals, payment-to-many-earnings allocation, recipient-account snapshots or PDF/image receipts. Existing CSV batch evidence is not an individual proof-of-payment attachment. Worker lookup expects a Stakeholder identity; grower UUIDs cannot simply be substituted. Legacy payment-confirmed actor fields also need an explicit migration/bridge to current Keycloak UUID actors. The module needs an explicit recipient mapping before NDM payouts.

Keep valid existing liabilities, references and exports. A complete rewrite is not justified solely by these gaps. Recommended first step: add owning settlement/audit/evidence workflows while retaining a compatibility adapter for old paid confirmations. Legacy rows should not be converted into invented payment histories or duplicated as fresh payouts.

## Proposed owning data structures

All payment writes should live in the earnings/payment owner, not Admin API SQL or verification code. Proposed table names are illustrative and **not migrated yet**:

| Table | Purpose |
| --- | --- |
| `earnings.payment` | Payment command: payer organization, verified recipient identity/account snapshot, exact amount/currency, method/provider/reference, idempotency key and current state |
| `earnings.payment_allocation` | Amount of that payment settling a specific earning/contract; supports partial or grouped settlement |
| `earnings.payment_event` | Append-only status/reversal/confirmation history with authenticated actor, timestamp and required reason |
| `earnings.payment_evidence` | Private object-storage key, filename, validated type/size, checksum, uploader, time and payment reference |

Ledger amounts use exact decimal/numeric arithmetic and explicit currency. In one transaction, lock the affected liabilities, enforce scoped recipient/currency/organization compatibility and refuse over-allocation or duplicate references. Only confirmed, non-reversed settlement reduces the outstanding balance. Failed attempts never mark earnings paid. A corrected/reversed payment adds events and balancing allocation records instead of rewriting history.

Start with the existing **manual external payment** workflow: an operator sends mobile money/bank/cash externally and records/independently confirms the result. Do not add a provider-transfer API or assume a receipt image alone proves successful settlement. Payment methods can include mobile money, bank transfer, cash and wallet, subject to approved organization capabilities.

Proof uploads should use private storage, validated PDF/JPEG/PNG content, size limits and checksums. Viewing/downloading requires organization/payment permission; short-lived authorized download URLs and audit records are preferable to public bucket URLs. Existing private CSV infrastructure can inform implementation but is not a complete receipt-upload flow.

```mermaid
flowchart LR
    A[Approved contract capture ledger] --> B[Owning earnings calculation]
    B --> C[Contract liability]
    C --> D[Manual external payment]
    D --> E[Record method, reference and optional proof]
    E --> F[Authorized confirmation]
    F --> G[Append settlement allocations and payment events]
    G --> H[Outstanding contract balance]
```

## Contract fulfillment

Track two separate outcomes: **capture quota fulfillment** and **financial settlement**. Reaching quota does not mean paid; uploading proof does not mean confirmed; marking a contract completed in the current beta does not itself prove a zero financial balance. Contract reporting must show allocated approved captures, earned liability, confirmed settlements and remaining balance separately. Earnings generation and final completion/settlement rules must be agreed before replacing the current manual lifecycle.

Implementation follow-up needs independently verified current Keycloak bearer tokens (the inspected legacy middleware decodes legacy claims and relies on external gateway controls), Base/Crown and organization-scoped payment permissions, NDM identity reconciliation, exact/idempotent settlement transactions, append-only events, private evidence uploads/downloads, legacy compatibility, partial/reversed/failed payment scenarios and audit BDDs. Do not run payouts or migrate payment records as part of capture-quota attribution.

Existing related backlog: [paid_at semantics](https://github.com/Greenstand/treetracker-earnings-api/issues/68) and [API specification update](https://github.com/Greenstand/treetracker-earnings-api/issues/118). Preserve the distinction between external payment date and application confirmation date.

Tracking: [NDM contract settlement, payment ledger and private proof — Earnings API #121](https://github.com/Greenstand/treetracker-earnings-api/issues/121).

## Implementation follow-up — 8 December 2026

The manual ledger and private filesystem evidence implementation is now in [Earnings API PR #122](https://github.com/Greenstand/treetracker-earnings-api/pull/122), with proxy/UI changes in Admin API #699 and Admin client #1315. It supports exact partial settlement, reservations, confirmation/failure/void/reversal audit and scoped proof upload/download. It settles existing calculated earnings only, preserving legacy earning fields. No automatic earnings generation, provider transfer or guessed worker identity migration is included. Legacy writer/CSV rollout remains a coordinated production prerequisite. The development DB migration was rehearsed/applied; payment test fixtures were rolled back and no money was sent. Plesk still requires the pinned four-service rebuild.
