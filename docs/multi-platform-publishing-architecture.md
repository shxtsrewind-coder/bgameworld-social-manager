# Multi-platform publishing architecture (draft)

Status: design only. This document does not change the publishing worker, database, cron jobs, or connected accounts.

## Compatibility boundary

- Keep `processPublishingQueue` and the existing Facebook publishing path operational while the new system is introduced.
- Do not repoint the existing `/api/cron/publish-queue` route or change its schedule during the first integration.
- The new worker processes only `media_asset_targets` rows. It must never claim or modify legacy `publishing_queue` rows.
- Roll out with a separate cron route and a disabled-by-default feature flag. Enable only after a manual test on a non-production test account.

## Proposed flow

1. A user chooses one shared `media_assets` item.
2. The app creates one `media_asset_targets` row per destination account. Each row owns its caption, title/description, scheduled time and status.
3. A dedicated worker atomically claims due target rows using a short-lived claim token/lease. A plain select-then-update is not sufficient because concurrent cron invocations could publish the same target twice.
4. The dispatcher loads the destination `social_accounts` row, verifies user ownership, platform and connected status, and routes to a platform adapter.
5. The adapter reads the original object from the private `bgameworld-media` bucket and publishes it using that platform's credentials and API.
6. The worker records a target-level result and a platform-specific history event. One destination failing must not change the status of another target using the same asset.

## Platform adapters

### Facebook
- Reuse the existing `publishFacebookContent` adapter and its Facebook-specific locks for legacy content.
- For shared targets, add a separate asset-based adapter rather than weakening or bypassing the existing `content_id` ownership checks and lock semantics.
- Preserve the current fail-closed rule: once a request may have reached Meta, mark the result uncertain and do not automatically retry.

### Instagram
- Use the connected Instagram professional account ID stored in `social_accounts`.
- The current connection flow discovers Instagram accounts through linked Meta Pages and uses the configured Meta system-user token. It does not store an Instagram-specific OAuth token.
- Publishing needs the Meta Instagram Content Publishing flow: create a media container, wait/poll for processing when needed, then publish the container. Video/Reels require asynchronous processing handling.
- Confirm required Meta permissions, account eligibility, media specifications and publishing limits before enabling this adapter.
- A timeout after the publish request is sent is uncertain; reconcile with Instagram before retrying.

### YouTube
- Use `youtube_connections` for the selected channel's encrypted access/refresh tokens.
- Decrypt tokens only in server-only code. Refresh expired access tokens securely and persist refreshed encrypted credentials.
- Upload through the YouTube Data API resumable upload flow. Handle upload progress, processing status and final video ID separately.
- The per-target title and description map to YouTube metadata; the per-target caption maps to the description policy selected by the product.
- A timeout after upload initiation or completion is uncertain; reconcile the channel's uploads before retrying.

## Required schema hardening before worker implementation

The current target-table draft is a starting point, not yet sufficient for safe concurrent publishing. Add before implementation:

- `attempts`, `last_attempt_at`, `claim_token`, and `claim_expires_at` columns.
- A target history table recording each attempt, platform, outcome, provider post ID, safe user-facing error and timestamps.
- A service-role-only atomic claim RPC that selects due targets with row locking (for example `FOR UPDATE SKIP LOCKED`) and assigns a lease.
- A controlled stale-claim recovery RPC. Never automatically release a claim if a platform request may have been sent.
- Constraints/indexes that prevent a target from being claimed by two workers and support efficient due-target scans.
- Explicit status transitions and platform-aware retry classification. Unknown or uncertain outcomes must stop for reconciliation, not blind retry.

The current `media_asset_targets` draft has none of these lease/history mechanisms yet. Do not build a production worker against it until the schema is extended and tested.

## Content/caption rules

- A target's caption is independent from every other destination's caption.
- Generated captions must fit the specific media and platform, and must not contain links or URLs.
- Platform-specific validation happens before any publish request. Do not silently reuse one platform's title/description rules for another.

## Rollout and verification

1. Finish schema and permission review in draft SQL only.
2. Implement adapters and unit tests without changing the legacy Facebook worker.
3. Add a separate target worker and cron route behind a disabled feature flag.
4. Test Facebook, Instagram and YouTube independently with non-production test accounts/media.
5. Verify duplicate prevention, token refresh, video processing, failure recovery and uncertain-result handling.
6. Only after explicit approval, apply migrations and enable the new worker. Keep the old Facebook queue worker available for legacy scheduled posts until all old queue rows are drained and reconciled.
