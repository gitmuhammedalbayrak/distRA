# Sharing a stopped world

For automatic replication to a private local archive, run
`distra sync-follow REMOTE LOCAL_ARCHIVE --every 300`. Omit the interval to copy missing
revisions once. The foreground process checks the entire chain on each pass. It stops
on errors or divergence and never prunes the archive. Restart it after connectivity returns.
Use `sync-pull` with the local archive as its source for offline recovery.
Never use an active world as the archive. Each revision consumes a full copy's disk space.

Use a dedicated directory on a trusted filesystem with coherent directory listings, exclusive directory creation and atomic directory rename. A mounted SMB share or UNC path can work. A folder replicated asynchronously between computers cannot coordinate writers. Keep working directories local and outside the share.

**Restrict access before the first push.** Every revision contains the full snapshot, including registry.db, evrak_store/*.dat, supported sidecar files, provider settings and any .net_secret and .seal_secret. Anyone with read access can copy these secrets. Use private filesystem ACLs and protected transport. Hashes detect corruption but cannot authenticate a writer. Keep independent backups.

Stop all writers to the local world before pushing. Use a fresh path for each pull.

```powershell
$share = '\\server\private\ankara'
distra --root C:\worlds\original sync-push $share
distra sync-log $share
distra --root C:\worlds\second sync-pull $share
# Work in second, then stop its writers.
distra --root C:\worlds\second sync-push $share
distra --root C:\worlds\review sync-pull $share
```

The first push initializes an empty share. Subsequent pushes require the local .distra-base file to match the latest published revision. Preserve it with the world. If two copies diverge, keep both, pull the latest into a fresh directory and manually reapply the desired changes there. A busy share rejects a simultaneous push. Check the log before retrying.

For rollback, substitute a full revision ID from sync-log in the following command and open the restored directory locally.

```powershell
distra --root C:\worlds\recovered sync-pull $share --revision ID
```

Recovery leaves the shared history intact. An older copy cannot overwrite the latest revision. Each push adds a full snapshot even if nothing changed. Each operation verifies the entire chain, so storage and verification costs grow with history. Each directory name records its sequence and the SHA-256 of the previous ID (empty for the first) followed by the exact snapshot manifest bytes. Preserve file bytes including line endings.

After a crash or network error, check sync-log. Publication can succeed before the local marker updates. In that case pull the published copy to a new directory. If .push-lock remains, have the share administrator confirm all writers have stopped before moving that directory outside the share. It may contain sensitive partial snapshots. Never edit numbered directories. A missing tail cannot be detected from the share alone. Compare with a separately saved latest ID.
