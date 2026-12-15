# Storage and recovery

Open **App settings → Manage storage** or **What’s the DAMAGE? → Storage**. Projects, generation history and downloaded media always live locally. A destination change affects future operations. Existing files and cached Dropbox uploads stay in place.

| Operation | Default | When data leaves the computer |
|---|---|---|
| BytePlus reference links | Existing Dropbox connection, otherwise off | Sending or exporting a model request with local MP4, WAV or MP3 files |
| Element backups | Existing Dropbox connection, otherwise off | Saving an element, checkpointing it or requesting another backup |
| Project snapshots | Local disk | Only when you click Back up with a cloud destination selected |
| Separate copies of new videos | Off | After a new video downloads, if you selected a cloud destination |

Runway and Higgsfield continue to receive media through their own generation APIs. A private URL can be used by anyone who has it until it expires. Keep exported model requests private. Generation history stores asset IDs. Temporary links stay in a private local cache.

## Connect a destination

1. Open **Manage storage connections**. Select a service and save the configuration. The S3-compatible presets each hold one connection. Use distinct private buckets or prefixes for independent installations.
2. Test the saved connection. Dropbox checks the account. S3 sends a bucket HEAD request, which requires bucket read/list access. The test does not upload a probe or establish write permission.
3. Select the destinations and click **Save destinations**. An adapter must support temporary HTTPS links to appear as a BytePlus host. Keep that endpoint accessible to the generation service.
4. Before relying on cloud storage, back up a small test project and restore it. Check one media file and an edited prompt.

| Provider | Settings |
|---|---|
| Dropbox | Existing token or refresh credentials and folder. Use account_info.read for account verification, files.content.write for uploads, files.content.read for downloads and links, and files.metadata.read to check existing snapshot objects. Reauthorize if scopes change. |
| [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/) | Account ID, bucket and S3 access credentials. Uses the default R2 endpoint and region auto. |
| [Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html) | Regional bucket, region and access key pair. |
| [Backblaze B2](https://www.backblaze.com/docs/cloud-storage-call-the-s3-compatible-api) | Bucket region, bucket name, application key ID and application key. |
| Custom S3 | A trusted lowercase HTTPS hostname, region and bucket. The server must support path-style S3, Signature V4 query signing and GET, PUT and HEAD. |

Use bucket-scoped keys with object read and write permissions. S3 uploads use single requests up to the app’s 100 MB per-file limit. The current presets use static key pairs. Temporary session tokens and custom CA setup are outside this interface. Secrets are stored in the server’s local `.env`. Disconnect a preset by changing all active destinations first, then remove its credentials. Disconnecting leaves remote objects intact.

## Take a snapshot and restore

Open the project and save any edits in other browser windows. Back up from the browser profile and address that hold your drafts. DAMAGE collects the selected project’s saved draft books from IndexedDB, including other windows’ persisted edits. It cannot capture pending keystrokes in another window or data from a different browser profile.

A snapshot includes the project manifest, prompts, templates, generations, archived attempts, local media, referenced elements and their archived versions, project-scoped legacy records, recording stops, screenshots and analysis reports. It excludes API credentials, custom evaluator binaries and scripts, external services’ authorizations, temporary link caches and other projects. Reconnect any required service after moving to another computer. Real Human assets still require provider authorization.

- Save the recovery ID separately. It is the SHA-256 digest of the snapshot manifest. Only restore IDs you trust. Hashes verify integrity but do not prove who created a backup.
- The app writes files under `objects/<sha256>`, then publishes `snapshots/<recovery-id>.json` last. Repeated content can be reused. Keep both directories together. Do not expire shared objects while a retained snapshot references them. The current version never prunes remote files.
- Local snapshots use `data/projects/.storage/local/`. Copy that whole folder to another disk for protection from device failure. The local receipt list is in `data/projects/.storage/snapshots.json`. A saved recovery ID works without this list.
- Choose **Restore a project**, select a receipt or enter an ID, and use the original destination and folder. The new-project dialog also offers restore on a fresh installation. Each file is checked before the restored copy becomes available. Project, prompt and library element identities are independent. Original task IDs, billing tags and evidence remain historical. Automatic retries and analysis are paused on the restored copy. Unsure submissions require checking the original provider.
- The server serializes changes during backup and restore. Keep DAMAGE open. Other writes wait while the current transfer runs. Saved drafts are limited to 64 MB per request and snapshot metadata to 100 MB. If an upload fails, retry the snapshot. Previously transferred media can be reused. If the final browser draft import fails, a recovery copy remains in the restored project’s `restored-drafts.json`.
- Separate automatic video copies use `<project-id>/generations/`. A failed copy leaves the local take intact. Use **Retry failed video copies** after checking the current destination. This never requests another generation.

**What’s the DAMAGE?** shows sizes from the project’s recorded media metadata, successful snapshot receipts and separate video copies. Rejected means an overall fail. Latest snapshot size is logical size before deduplication. Uploaded bytes cover successful cloud snapshots and separate video copies only. Optional USD rates model one copy of project media per month and recorded uploads. They exclude requests, provider downloads, partial transfers, reference uploads, element backups, tiers and other charges. Storage estimates stay separate from the generation budget.

## Add an adapter

For another compatible S3 endpoint, add a preset in `lib/s3-storage.mjs`. For another protocol, add a server-side factory to the registry in `lib/storage.mjs`. Use a stable lowercase provider ID and simple lowercase field names. A new adapter with ordinary credentials needs no changes to the generation or backup code. The UI builds the form from the registry.

```js
vault: {
  name: 'Studio vault',
  fields: ['space'],
  secrets: ['token'],
  labels: { space: 'Space', token: 'API token' },
  guidance: 'Use a token scoped to this space.',
  links: false,
  open: ({config, fetchImpl}) => createVault(config, fetchImpl)
}
```

Validate the configuration in the factory without uploading anything. Use `safeKey` for relative paths. Return a provider with the following contract.

| Member | Contract |
|---|---|
| id, name, root | Stable registry ID, readable name and nonsecret display folder |
| identity | Stable, nonsecret cache namespace distinguishing provider, account, bucket and folder |
| check() | Read-only connection check returning a display name |
| put(key, bytes, mime) | Idempotent upload, returning a reusable handle such as a key or file ID |
| exists(key) | Return false only for a missing object. Throw on permission or transport errors. |
| get(key) | Return a successful Response whose body contains the original bytes |
| link(handle, ttlSeconds, nowMs) | Optional for providers with links enabled. Return an object with url and expiresAt in milliseconds, or null if the file is missing. |

The manager controls routing and credentials. The hosting layer renews URLs and recovers missing uploads. The element library decides version order. The snapshot layer owns checksums, receipts, publication order and restore. No adapter needs bucket-wide enumeration or deletion to support those operations.

Add a round-trip test using an isolated root and injected transport. See `tests/storage.test.mjs` for a backup-only adapter, SigV4 verification, rollback, Dropbox compatibility and a fresh-install recovery test.
