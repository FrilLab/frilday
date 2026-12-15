# ADR 0001 — Accountless device identity and encrypted recovery

**Status** — Proposed for independent security review under [#105](https://github.com/FrilLab/frilday/issues/105).

## Decision and scope

FrilDay protects portable backups with a user-held Recovery Key and gives each
installation its own device identity. Planning, timing, reading, journaling and
review continue offline even when protected backup is unavailable. Backup and
restore run locally and are free. No registration, profile, OAuth, hardware
fingerprint, local HTTP server or FrilLab service is required.

This ADR proposes the contract for [#26](https://github.com/FrilLab/frilday/issues/26).
Implementation starts after the threat model and contract receive independent
security approval. [#104](https://github.com/FrilLab/frilday/issues/104) sequences
local pairing and LAN synchronization after backup and desktop/mobile parity.
Pairing protocols, peer trust distribution, remote revocation, sync encryption
and managed cloud services require separate decisions.

## Threat model and trust boundaries

| Boundary or event | Property and limitation |
| --- | --- |
| Someone obtains a backup but lacks its Recovery Key | Content stays confidential and offline guesses target a randomly generated 256-bit secret. The file exposes its length, format and random Kit ID, which links backups made with the same kit. Filenames, filesystem timestamps and storage location can reveal additional information. |
| Untrusted backup files cross the import boundary | Reject malformed, oversized, unsupported, truncated and unauthenticated input before interpreting the payload or changing data. A holder of the Recovery Key can create authentic-looking content. Always validate data and obtain explicit consent to replace the dataset. |
| Backup substitution, replay or deletion | Authentication detects modifications and cross-file splicing. An older intact backup is still valid. Show the authenticated export time and available history before confirmation. A clean installation has no trusted latest version. A file can be deleted or withheld and the kit cannot recreate it. |
| Stolen kit, device or local OS account | A copied kit and corresponding backup grant access to that snapshot. The OS secure store protects local secrets within the limits of the user session, app access controls and platform. An unlocked or compromised host, malware, privileged users, memory inspection and a full system clone carrying an accessible keystore are outside this protection. A stolen host may also expose the local SQLite data. |
| Frontend and platform adapters | Native Rust owns generation, crypto and validation. The native OS adapter mediates key access. Device secrets, wrapping keys and plaintext backup buffers stay out of React and generic IPC. A dedicated local key-entry/reveal surface is the only UI path for Recovery Key text. Treat that surface as sensitive while open and return only status and a minimal authenticated restore preview to the normal UI. |
| User-controlled storage | The user chooses the backup location and where to keep the kit. Keep them separate. FrilDay cannot prevent sharing, screen capture, printer retention or copies made by the OS or storage provider. Backups provide no assurance about the identity of their creator. |

Local at-rest protection is separate. This contract encrypts the portable
backup. It leaves `daily_check.db`, SQLite journals/WAL, existing local data
and explicitly readable exports under the platform's existing file and disk
protections. App-level database encryption, protection of working files and any
migration to an encrypted database need their own design and validation.
[SQLite WAL documentation](https://www.sqlite.org/wal.html),
[SQLite Encryption Extension documentation](https://www.sqlite.org/see/doc/trunk/www/readme.wiki).

## Identities and key roles

| Material | Creation, scope and storage |
| --- | --- |
| Device ID | Independent random UUIDv4 per installation. Local metadata binds it to the public key and secure-store reference. An identifier grants no access. It is excluded from the portable backup. |
| Vault ID | Independent random UUIDv4 per new dataset. Stored in SQLite and in the encrypted payload so restore preserves dataset lineage and entity identities. A matching ID grants no access or peer trust. |
| Device Key | Independent Ed25519 key pair. Keep the private key in the OS secure store and the public key locally. Its role is future proof of possession under an independently approved pairing protocol. v1 produces no device signatures on backups and imports no device keys or peer trust. |
| Recovery Key and Kit ID | Generate 32 bytes independently from the OS CSPRNG and a random UUIDv4 Kit ID for each recovery generation. The user keeps the kit. A trusted installation keeps its active key in the OS secure store for future encrypted exports. The Recovery Key only derives backup wrapping keys. It grants neither device authentication nor OS or account access. |
| Key-encryption key (KEK) | Derive one per backup from the Recovery Key and fresh salt with HKDF-SHA-256. Keep it transient in Rust. |
| Vault data-encryption key (DEK) | Generate a fresh independent 32-byte key per export. It encrypts one serialized snapshot of the vault and appears in the file only in wrapped form. v1 has no standing vault DEK or shared transport key to provision across devices. |

Use the OS CSPRNG for all random values and abort the protected operation on
entropy failure. Implement UUIDv4 as specified in
[RFC 9562 §5.4](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.4).

## Protected persistence and Recovery Key UI

Keep the Device ID, public key and device secure-store reference, local Vault
ID, active Kit ID and recovery secure-store reference, and staging and cleanup
intents in dedicated Rust-owned SQLite tables in `daily_check.db`. Keep the
references and dataset changes in the same transaction where they must commit
together. Only native enrollment, recovery, rotation, restore and reconciliation
code may update these records. Rust generates and resolves secure-store
references. The frontend cannot supply references, public keys or intent
records. Restore may supply a Vault ID only through a validated, authenticated
payload and the confirmed replacement transaction. This boundary protects
against WebView access through persistence IPC. Direct SQLite tampering by a
compromised host is outside the threat model.

Today [`get_setting` and `set_setting`, and `get_migration_marker` and
`set_migration_marker`](../../apps/desktop/src-tauri/src/persistence.rs) take
caller-selected keys for `settings_kv` and `app_meta`, respectively. React calls
them through the [Tauri database adapter](../../apps/desktop/src/infrastructure/tauri/db.ts).
Keep protected metadata out of both tables. Before enabling protected backup,
enforce exact-key allowlists with value validation in Rust for these generic
read and write commands. Settings IPC is limited to supported UI preferences
and migration-marker IPC to the existing frontend settings migration marker
`legacy_settings_migrated_v1`. Keep native migration markers and integration
configuration behind their owning adapter. Legacy import and backup restore
must never merge arbitrary settings or metadata rows into this boundary.

Before any WebView surface accepts or renders a plaintext Recovery Key, replace
`csp: null` in [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json)
with a restrictive, enforced Content Security Policy and verify it in every
build that enables the surface. Use bundled content, block remote navigation and
untrusted scripts, and permit only required local resources and Tauri IPC. Scope
the key-entry and reveal commands to the dedicated surface and active operation.
Keep WebView key entry and reveal disabled wherever these protections are absent,
including development builds. [Tauri CSP documentation](https://v2.tauri.app/security/csp/).

## Secure-store lifecycle

Use separate versioned namespaces and records for device keys, active recovery
generations and calendar credentials. Store only references and non-secret
metadata in the protected SQLite tables. Bind the device record to the
expected installation ID and public key and the recovery record to the
expected vault and Kit ID. Verify records on reread before making them active.
Keep cryptographic state transitions serialized with backup and restore.

The [current desktop manifest](../../apps/desktop/src-tauri/Cargo.toml) disables
`keyring` defaults and selects `apple-native` on macOS, `windows-native` on
Windows, `linux-native-sync-persistent` with `crypto-rust` on Linux, and
`sync-secret-service` with `crypto-rust` on FreeBSD and OpenBSD. The locked
`keyring` 3.6.3 backends currently serve Google Calendar credentials through
`Entry::new`. Protected backup must explicitly select a backend that meets
the policy below. [Google Calendar adapter](../../apps/desktop/src-tauri/src/google_calendar.rs),
[keyring 3.6.3 features](https://docs.rs/crate/keyring/3.6.3/features).

| Target | Proposed adapter and required evidence |
| --- | --- |
| macOS desktop | The current `apple-native` backend uses the file-based `SecKeychain` API. For protected backup, explicitly target the Data Protection Keychain with `SecItem` and `kSecUseDataProtectionKeychain`, a stable app access group authorized by the app's provisioning profile, and synchronization disabled. If Data Protection Keychain access is unavailable, including in unsigned or unprovisioned builds, disable protected enrollment, backup, rotation, resealing and restore commit. Preserve existing records and keep local use and intentional readable export available. Never fall back to the file-based Keychain. Verify the actual packaged app and an unsigned or unprovisioned build, including signing transitions, lock/unlock, update and a fresh installation. [keyring macOS backend](https://docs.rs/crate/keyring/3.6.3/source/src/macos.rs), [Apple TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains). |
| Windows desktop | The current `windows-native` backend writes generic credentials with `CRED_PERSIST_ENTERPRISE`. For protected backup, require per-user generic Credential Manager entries written with `CRED_PERSIST_LOCAL_MACHINE`, which Microsoft scopes to logon sessions of the same user on the same computer. Verify restart, different OS users, removal and profile/restore behavior. This is an OS-user boundary. [keyring Windows backend](https://docs.rs/crate/keyring/3.6.3/source/src/windows.rs), [Microsoft CREDENTIALW](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentialw). |
| Linux desktop | The current `linux-native-sync-persistent` backend combines Secret Service persistence with a kernel `keyutils` cache that can satisfy reads without reaching Secret Service. For protected backup use Secret Service directly for writes, reads, verification and deletion, with a supported provider and an encrypted, unlocked persistent collection under the user session. A missing service, locked collection or interrupted/denied prompt makes protected key operations unavailable. Kernel `keyutils` alone is non-persistent across reboot and is never an eligible fallback. A cache hit cannot satisfy a protected read or verify persistence. Lookup attributes contain only non-secret selectors. Verify provider behavior across restart and with the service unavailable. [keyring combined backend](https://docs.rs/crate/keyring/3.6.3/source/src/keyutils_persistent.rs), [Secret Service specification](https://specifications.freedesktop.org/secret-service/latest-single/). |
| iOS, after desktop | Candidate is a nonsynchronizing SecItem item with `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` and an app-scoped access group. Verify lock, reinstall and device migration behavior. [Apple Keychain data protection](https://support.apple.com/guide/security/keychain-data-protection-secb0694df1a/web). |
| Android, after desktop | Candidate is an Android Keystore AES-GCM sealing key for software device/recovery secrets in app-private storage, with a unique nonce per seal and identity-bound metadata. Exclude seal blobs and installation metadata from backup and transfer. Verify lock, invalidation, app uninstall and device transfer on supported targets. Hardware backing depends on device and key configuration. [Android Keystore](https://developer.android.com/privacy-and-security/keystore), [Android backup configuration](https://developer.android.com/identity/data/autobackup). |

Preserve matching records during an ordinary app update. Treat missing
installation metadata as a fresh enrollment, even if orphaned OS entries
remain. Treat a locked, unavailable or denied store as retryable and leave
references and secrets untouched. A confirmed missing, invalidated or
mismatched Device Key requires explicit local re-enrollment with a new random
Device ID and key pair. A confirmed missing active Recovery Key can be resealed
only through the same-vault recovery flow below, or replaced from the surviving
local dataset. The local app and intentional readable export remain available
on secure-store failure. Protected export, replacement of key material and
protected restore commit require a working store. Show the reason the store is
unavailable and keep the previous backup and kit available while retrying.

Record each staged reference in a durable local intent before creating a
secure-store entry. Reread and verify staged entries before committing their
active references in the same SQLite transaction as any dataset replacement. Keep
old entries through commit. On failure retain the old state and remove only
unused staged references. On restart reconcile interrupted staging and garbage
collect only confirmed inactive entries owned by this installation. Treat
deletion failure as pending cleanup. Revocation, uninstall or profile deletion
cannot guarantee physical erasure or cleanup of OS backups. Never silently
reuse an orphaned record or fall back to plaintext secret storage.

## Encrypted backup v1

The proposed Rust provider is `ring` for
[ChaCha20-Poly1305](https://docs.rs/ring/latest/ring/aead/static.CHACHA20_POLY1305.html),
[HKDF-SHA-256](https://docs.rs/ring/latest/ring/hkdf/static.HKDF_SHA256.html),
[Ed25519](https://docs.rs/ring/latest/ring/signature/struct.Ed25519KeyPair.html)
and [OS randomness](https://docs.rs/ring/latest/ring/rand/struct.SystemRandom.html).
Use its checked Ed25519 PKCS#8 import and verify the public key from the stored
record. Before adopting it, review the maintained release, including advisories
and transitive dependencies, and prove builds and primitive vectors on each
supported target. The composition below uses standard AEAD for both the
payload and symmetric key wrapping. It introduces a file format, with its own
review and vectors, using [RFC 8439 §2.8](https://www.rfc-editor.org/rfc/rfc8439.html#section-2.8),
[RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html) and
[RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html).

The file is `H || W || P`, where `||` denotes byte concatenation. Integers are
unsigned big-endian and UUIDs use 16 octets in RFC network byte order.

| Header `H` field | Offset | Bytes | v1 value |
| --- | ---: | ---: | --- |
| Magic | 0 | 8 | ASCII `FRILBAK` followed by a zero byte |
| Envelope version | 8 | 2 | 1 |
| Suite | 10 | 2 | 1 |
| Kit ID | 12 | 16 | Recovery generation UUIDv4 |
| HKDF salt | 28 | 32 | Fresh random bytes |
| Wrap nonce | 60 | 12 | Fresh random bytes |
| Payload nonce | 72 | 12 | Fresh random bytes |
| Payload plaintext length | 84 | 8 | 1 to 67,108,864 bytes inclusive |

- Derive the 32-byte KEK with HKDF-SHA-256 using the Recovery Key bytes as input
  keying material, the header salt and `info = ASCII("FrilDay backup v1 DEK wrap")
  || 0x00 || Kit ID bytes`.
- `W = Seal(KEK, wrap nonce, AAD = H, plaintext = DEK)`. Store the 32-byte
  ciphertext followed by the full 16-byte tag.
- `P = Seal(DEK, payload nonce, AAD = H || W, plaintext = snapshot)`. Store the
  ciphertext followed by the full 16-byte tag.
- Every export and retry generates a new salt, DEK and both nonces. Each key
  seals one message per operation. Copy a finished ciphertext byte-for-byte if
  another copy is needed. Do not reuse one export's key and nonce for an edited
  file or a retry. See [RFC 8439 nonce requirements](https://www.rfc-editor.org/rfc/rfc8439.html#section-4).

The snapshot is bounded UTF-8 JSON with top-level `schemaVersion`, `vaultId`
and `data`. #26 defines the versioned entity schema, authenticated export time
and application version metadata inside `data`, depth and collection limits,
and compatibility fixtures. No compression in v1. Check structure, exact total
length, arithmetic overflow and the 64 MiB cap before allocating or decrypting.
Report an oversized export explicitly and keep existing backups. Unknown
versions or suites require a compatible app. Never fall through to readable
import after any failure on the encrypted path.

Compare the kit selector, authenticate `W`, then authenticate all of `P`
before parsing. Validate the payload schema and references before showing the
preview. Avoid plaintext staging files and redact secrets, content, backup
paths, IDs and secret-derived values from logs, analytics, crash breadcrumbs
and errors. Minimize secret copies and clear owned buffers where feasible.
Managed UI memory, swap and crash dumps limit erasure guarantees. Publish an
encrypted export through a same-directory temporary ciphertext file, after a
complete write and read-back verification. Preserve the prior backup if
verification or publication fails.

## Recovery kit v1 and user flow

A kit contains one credential line and human-readable instructions to keep
it private and separate from backups. The credential line is
`FRILDAY-RK1:<kit-id>:<key>`. The ID is the lowercase hyphenated UUIDv4.
The key is 52 uppercase RFC 4648 Base32 characters representing exactly 32
bytes with trailing `=` omitted and unused pad bits zero. The parser accepts
outer ASCII whitespace on pasted input and rejects noncanonical content,
internal whitespace, unknown versions and oversized input. Display can group
characters visually without changing copied text. The Kit ID helps select the right
kit and conveys no decryption authority.
[RFC 4648 §§3.2, 3.5 and 6](https://www.rfc-editor.org/rfc/rfc4648.html#section-6).

Generate the kit on explicit encrypted-backup setup or replacement. Mask the
secret by default and reveal it only on request in a short-lived, keyboard and
screen-reader accessible surface. Do not auto-copy, retain in form history,
save beside the backup by default, or send it anywhere. Allow explicit copy or
user-chosen kit export with clear handling instructions. A copied kit can
persist in clipboard history and a saved kit is plaintext. Require the user
to re-enter the saved credential to confirm possession before activation and
verify a completed backup with that kit. Close/clear the reveal and input on
completion or cancellation. Never combine the kit with the backup.

Restore starts with the chosen file and matching kit. Distinguish unsupported
format, a mismatched kit selector, authentication failure, invalid snapshot,
and an unavailable store. An authentication failure can mean a wrong key or
damage. Show authenticated date and history summary before confirmation and
explain that restoring an older copy can replace newer records. A kit alone
cannot recover a missing backup. A backup without its matching key is
unrecoverable when no surviving installation holds the key. If the live
dataset survives, the user can make a new backup with a new kit. The new kit
cannot open snapshots from an earlier generation.

## Rotation, revocation and restore enrollment

- **Recover a missing active Recovery Key on the existing installation.** Read
  the active Kit ID and `local_vault_id` from protected metadata during an
  explicit user-initiated operation serialized with backup and restore. Require
  the parsed kit's ID and the backup header's Kit ID to equal the active Kit ID.
  Authenticate both `W` and `P` and validate the payload before using its Vault
  ID. Require `payload.vaultId == local_vault_id` before staging or resealing the
  key. A failed check leaves the dataset and key state untouched. On success,
  reseal under the existing vault and kit binding through the staged lifecycle
  without replacing data. If the user cannot supply a matching kit and backup,
  they can explicitly replace the key for the surviving dataset.
- **Replace or rotate the Recovery Key.** A trusted installation with the
  live dataset and a working secure store can replace a lost or suspected
  compromised kit without the old Recovery Key. Generate a new key and Kit ID,
  confirm the new kit and export/verify a fresh snapshot with a new DEK. Commit
  the new active reference only after the backup is safely published. Keep the
  old configuration on failure and retire the old local secret after success.
  When compromise is suspected, tell the user to stop distributing the old
  kit and that old copies may remain readable. Old backups still work with
  their original kit. Keep that kit separately if retaining historical copies,
  or remove the copies under the user's control. Rotation cannot revoke a
  copied key, DEK, file or previously recovered plaintext. Do not overwrite
  old backups in place or claim remote erase.
- **Replace a Device Key.** A confirmed loss or suspected compromise results
  in explicitly retiring the local Device ID and key reference and enrolling
  a new pair. This alone does not rotate the Recovery Key. If the compromise
  exposed recovery material, replace that separately. The backup-only release
  has no peer trust list or revocation propagation. Future peers must reject
  revoked credentials after learning an authenticated revocation under a
  reviewed design. Offline devices can retain prior access and data until such
  a protocol can reach them.
- **Enroll on restore.** A clean installation stages a fresh Device ID and key
  pair, with a verified secure-store record before committing restored data.
  A healthy existing installation retains its own device identity. Restore
  adopts the authenticated Vault ID and entity IDs. It never imports device
  identity, authenticated peer membership, credentials or an active Recovery
  Key. After a successful restore, start the next encrypted backup with a new
  kit. The input kit remains usable for its original backup generation. If the
  original device later returns, the two copies remain independent datasets
  with shared lineage; no trust, pairing or reconciliation is inferred.

## Migration and compatibility

Keep the filename, storage keys and transactional legacy import for
`daily_check.db`. Provision IDs and secure-store references additively on
existing installations after local migration, without rewriting Plan,
Session, Completion or memo identities. A failed provisioning attempt leaves
the app and dataset usable. See [the architecture](../ARCHITECTURE.md#target-desktop-v01-architecture)
and [domain mappings](../DOMAIN_MODEL.md).

#26 owns transactional replace. Import the authenticated dataset only after
schema and reference validation, stop the restore if a local Session is active
and ask the user to finish it normally, and offer an encrypted safety backup
before replacing a populated dataset. Never require a readable safety copy.
Restore preserves historical Session timing and source history, including
legacy TaskDailyMemo, and carries portable Routine, Plan, Completion, Journal,
Reading, reminder and planning settings. Treat a snapshot's active Session as
interrupted history per the #26 policy. Restore must never start a timer or
infer elapsed time beyond the authenticated snapshot. Exclude device private
keys, Recovery Key bytes or kit text, unwrapped vault keys, OAuth tokens,
platform handles and peer credentials. Reconcile notification schedules after
commit with user permission. A failed transaction preserves the prior dataset,
active recovery reference and scheduling state.

The `settings_kv` export allowlist for encrypted v1 and any readable export
added by #26 consists of `locale` (a supported locale),
`settings.notifications.timerDone` (a boolean) and
`settings.planning.dailyCapacityMinutes` (an integer from 1 to 1440).
Serialize only these named settings with validated values and apply the same
allowlist on v1 restore. Do not dump the table or include
`integration.googleCalendar.config.v1`, which contains account-specific
calendar IDs, sync cursors and integration state. Exclude `app_meta` and all
protected metadata from settings export and import. The authenticated Vault ID
travels in the top-level `vaultId` field.

Keep compatible legacy readable import and explicit readable export as
separate, user-selected flows with pre-mutation validation and a disclosure
that readable files expose content. v1 reads its own exports. Future
implementations retain supported version readers or supply an explicit tested
migration. Unknown versions fail without changing data, and encryption failure
never produces a readable file.

## Verification required for approval and implementation

Run standard known-answer tests against the chosen provider before releasing
#26. Use [RFC 5869 Appendix A.1](https://www.rfc-editor.org/rfc/rfc5869.html#appendix-A.1),
[RFC 8439 §2.8.2](https://www.rfc-editor.org/rfc/rfc8439.html#section-2.8.2)
and [RFC 8032 §7.1 Test 1](https://www.rfc-editor.org/rfc/rfc8032.html#section-7.1).
Validate RFC Base32 encoding and UUID byte order separately. Then reproduce
the following deterministic FrilDay envelope bytes with an independent
implementation and require the production reader/writer to match. The small
JSON is a wire fixture; use real schema fixtures for domain acceptance.

Use inclusive ascending hex byte ranges `00..1f` (Recovery Key),
`20..3f` (salt), `40..5f` (DEK), `60..6b` (wrap nonce) and
`70..7b` (payload nonce). Fixed values are for testing only. The exact kit
line and plaintext (78 UTF-8 bytes, no trailing newline) are:

```text
FRILDAY-RK1:00112233-4455-4677-8899-aabbccddeeff:AAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPQ
{"schemaVersion":1,"vaultId":"10213243-5465-4768-899a-bacbdcedfe0f","data":{}}
```

Expected hex below. Concatenate the lines within each field and concatenate
the bytes of `H`, `W` and `P` to get the 234-byte backup.

```text
H
4652494c42414b000001000100112233445546778899aabbccddeeff
202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
606162636465666768696a6b707172737475767778797a7b000000000000004e
KEK
fff7c5dac79db8ac3b69a3584a1ed29ef353851e7abbd31e1541f0d31db12c8a
W
15ceb592406aeb8478d7a055ff6abb3ecb6c1004d130a7532c94746362cd33bb73
74eb72a8ecc64470ba55b3fa2cbba8
P
e6d69b2b734739e0604f431f46c25523fac0e15303571e5bedbba78bbd045c63d
aea6c5a71c3c2e6bcfa5829c1a678035da43edcbe67ea510e4958c24b12f4b658
1e7023da4c245231f7d8819f85e51db981ae27af4946e147d14ac09bd0
```

| Case | Required evidence |
| --- | --- |
| Wrong key and malformed kit | Flip bit 0 of raw Recovery Key byte 0 with the same Kit ID. Wrap authentication fails. Change the Kit ID or use invalid Base32, nonzero pad bits or an unsupported kit version. Reject before decryption. |
| Invalid or hostile envelope | Flip a bit in the header salt at offset 28, the wrapped ciphertext at 92 or its tag at 139. Wrap authentication fails. Flip a bit in payload ciphertext at 140 or its tag at 233. Payload authentication fails. Splice `W` or `P` from a separate export using the same kit and reject it. Exercise corrupt magic, unknown version/suite, bad UUID, truncated header/body/tag, trailing bytes and lengths outside the cap. |
| Invalid authenticated content | Seal malformed JSON, duplicate fields, unknown schema, invalid IDs/references and excessive nesting. Reject before mutation. Fuzz the file, kit and snapshot parsers under bounded allocation. Verify arbitrary file names and contents do not appear in logs. |
| Data and transaction | Restore real legacy and current fixtures with unchanged history, source identities and settings. Cover an active target Session, interrupted snapshot Session, cancellation, disk-full, failed verification, mid-transaction rollback and restart during pointer changes. Compare the original database and preexisting notification state on failure. |
| IPC, WebView and portable settings | Verify generic IPC rejects unknown, integration and protected keys on reads and writes, and that legacy import and v1 restore cannot inject protected rows or staging intents. Verify the effective CSP in the packaged app and every build with WebView key entry or reveal enabled. Verify another window or a navigation cannot invoke the key surface's commands. Seed `integration.googleCalendar.config.v1` and an unknown key, then inspect the authenticated snapshot and exercise restore to verify only allowlisted settings transfer. |
| Device and secure store | Restore offline on a clean OS profile with only backup plus kit. Verify the Vault ID remains and the Device ID/key are new. Test unavailable/locked/denied stores, secret deletion, mismatched references, app updates, concurrent backup and rotation, entropy failure, staging cleanup and the packaged platform conditions above. With the active key missing, reject a different Kit ID and reject an authenticated backup with the matching Kit ID but a different Vault ID. Verify no key is staged or written in either case and that the matching kit and vault reseal without replacing data. |
| Rotation and rollback limits | Old kit opens old bytes after rotation and fails against the new file. New kit opens the new file and fails against old bytes. A failed rotation preserves prior recovery and local data. An older authentic snapshot still requires explicit replace approval. Inspect exports and logs for excluded secrets and handles. |

Independent review of this ADR records the threat model and wire decision on
the #105 PR. The #26 implementation PR records the exact revision, platform,
provider version and results for the relevant vectors, failure tests and
packaged restores. Pairing and synchronization evidence belongs to their later
issues and [#108](https://github.com/FrilLab/frilday/issues/108).
