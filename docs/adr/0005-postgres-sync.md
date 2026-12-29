# ADR 0005 · PostgreSQL API and offline synchronization

**Status** · PostgreSQL selected. Go, transport and conflict policy proposed.

## Pilot implementation

The [Go and Rust pilot](../../apps/api-go/README.md) uses PostgreSQL 17 and a personal, commit-ordered change feed. Protocol v3 replaces workspace transfers with conditional writes per page ID and separate vault metadata records. Each page version includes its placement and document. Original files use immutable asset IDs with a 64 MiB limit each. The first server startup imports the last v2 snapshot transactionally and preserves prior history. SQLite remains the offline source of drafts and persists pending batches, base values, conflicts, server identity and cursor. Client navigation stays local.

The host serves an authenticated loopback API and optional private HTTPS on its Tailscale address. A dedicated remote credential and private CA are distributed in a device file for trusted personal desktops. All connected clients share one owner. The protocol uses replay-safe revision comparisons and a global cursor for this owner. The broader account, role, per-vault ordering, deletion and recovery proposals below remain future work.

Verification covers independent page edits, conflicts across restart, stale writes, an edit racing a pull, interrupted acknowledgements, pagination, attachment round trips and unauthorized requests. A separate desktop profile also connected through the private HTTPS endpoint.

## Context and decision

Keep PostgreSQL for the server, using the repository's [PostgreSQL 17 baseline](../../docker-compose.example.yml). The first desktop pilot is local. When remote sync begins, prototype a Go service in `apps/api-go/` with standard HTTP routing, pgx, SQL migrations and an OpenAPI contract. Use a separate schema and migration owner for the new tables. Keep [Prisma](../../apps/api/prisma/schema.prisma) responsible for existing tables.

Before committing to Go, implement one authenticated vertical slice on a disposable database. Compare its operational cost and identity integration against adding the same endpoint to NestJS. Keep the wire contract and PostgreSQL design in either case. During coexistence, route through the existing authenticated API with a trusted internal identity handoff. Strip caller-supplied identity headers, authenticate the service boundary and enforce current vault membership and API token restrictions on every operation. Do not expose an unauthenticated internal listener.

## Proposed persistence

| Table in pilot schema | Key and purpose |
| --- | --- |
| `pages` | Page ID, vault, optional folder, current revision, validated document JSONB and deletion timestamp. Require envelope and document IDs to agree. |
| `page_versions` | Immutable page ID plus revision, body, actor and time. Restoring creates a new revision. |
| `vault_heads` | One counter per vault. Lock and increment in the transaction that publishes a change so a late commit cannot fall behind a saved cursor. |
| `changes` | Vault plus cursor, page ID, revision and upsert/delete operation. Index by vault and cursor. |
| `receipts` | Actor, vault and mutation UUID with request fingerprint and committed response for safe retries. |

Use matching key types for existing vault and folder references. Validate that a folder belongs to the authorized vault. Keep page IDs stable and defer cross-vault moves. Index active pages by vault and folder. Defer per-block rows until query or write measurements justify maintaining a projection. Define retention and backup policy before production pruning.

## Protocol and transaction

- Use a new namespace such as `/v2/vaults/{vaultId}`. Support GET and PUT on `pages/{id}`, conditional DELETE, revision listing and restore, and `GET changes?after=...&limit=...`. Return document, placement and server revision. Use a client-generated page UUID for offline creates.
- Require a mutation UUID and either create-only semantics or an expected base revision. Validate input and access first. Owners and editors may write, viewers may read. Reject cross-vault references where access is required. Never return document data to an unauthorized caller.
- Serialize writes per vault for the pilot. Within one transaction recheck access, resolve existing receipts, compare the base, update the snapshot, append history and the ordered change, then record the receipt. A repeated identical request returns its original result. Reject reuse of the same mutation ID for a different payload. A stale base returns a conflict with the authorized current revision and no write.
- Pull changes in cursor order. Persist a batch and its cursor atomically on the client. Handle tombstones even for closed pages. Support a consistent full snapshot with a watermark on first sync or expired cursor. Preserve unsent work during a rescan. A WebSocket may signal new changes later. Pull remains sufficient after dropped notifications.

## Client behavior

Persist immutable in-flight requests in the [local store](0003-local-storage.md). Coalesce only unsent edits. Send one mutation per page at a time. On success advance the base revision and enqueue newer local work against that base. Retry transport failures with backoff and the same mutation ID. Pause for reauthentication or lost permissions. Stop displaying revoked shared content and isolate unsent drafts for explicit recovery under the access policy.

Apply clean remote changes directly. For a dirty page with a competing remote revision, retain base, local and remote snapshots. Offer comparison, keep remote, save local as a separate page, or submit a reviewed resolution against the latest revision. A remote deletion must never silently resurrect a page. Preserve the unresolved local copy through restart.

## Consequences and verification

Whole-page revisions support recovery and various languages but do not replace real-time coediting. Keep collaborative Yjs pages on the legacy path where needed. Revisit block-level merges or CRDTs after measuring conflicts. Use real PostgreSQL in integration tests for concurrent writers, lost acknowledgements, reversed completion order, duplicate requests, stale deletes, cursor gaps, expired cursors, rollback, scoped tokens and role revocation. Demonstrate converged clean replicas and recoverable conflicting drafts on two offline profiles.
