# Current paired vault restore · 2026-12-01

The Oracle drill restored `texttext-20261201T110322Z-471919f1.pair` into a scratch database and vault. All 59 restored table counts matched stable live counts. The SQL archive was 452,833 bytes with SHA-256 `a55e216d942185b42d5ce8b801ec08d15bd473d611548b5d94445d082b2910d6`. The vault matched SHA-256 `88e1b95fab9808e5190bf96ad20c4920385430c512d34ad10c3d462e0828e598` across 20,924,460 bytes, 5,580 files and 1,793 directories.

Recovery rebound 62 live folder identities and eight notebook keys. The database contained 37 grant rows, five instruction rows, four notebook pause rows and 79 search index rows. The drill found zero folder grants eligible for rebinding and zero shared-memory consent rows on this live source. It removed the scratch database and vault, and retained the fresh and prior backups. TextText was healthy 28 seconds after maintenance began. PostgreSQL stayed up and the daily backup timer resumed. Runtime `75e860fd` was unchanged. The checksummed recovery tools came from `4901eea6`.

The populated Mac fixture restored 59 tables, 58 files, five live folder identities, three notebook keys and two grants. It read the original rich TextPack at the accepted revision and exact byte hash, including its image, history and collaboration epoch. Private project binding, active and retained instructions, the private pause, and shared folder, participant and connection consent survived. A revoked grant and a same-path copy of an old folder marker could not inherit the original access or project. Clearing the scratch SQL index and reading through the index rebuilt the projection from the restored file. The interrupted operation replayed with one audit row. Legacy pairs report incomplete notebook recovery. [Recovery procedure](../../release/oracle/README.md#paired-database-and-vault-backup)

A follow-up Mac drill with the notebook recall migration restored 60 tables and the same 58 vault files. The restored canonical folder ID resolved the exact authorized recall timestamp from before backup.

## Post-cleanup pair

After deploying `f27460af`, the documented quiet-window procedure produced `texttext-20261201T154419Z-80f27958.pair`. Only the app was stopped; PostgreSQL stayed running. The app restarted before the scratch drill. Existing backups and the daily backup timer were preserved.

The SQL archive was 480,587 bytes with SHA-256 `09ae072e38f94e262db75f3b78ed4576f5a8dd04b0e130a015d55dbed80ee1c2`. The drill restored 61 tables, including the new account-closure schema, and verified the pair's recorded counts and archive checksum. This run reports `comparedLive: false`; it does not assert a concurrent live database comparison. The vault matched SHA-256 `13abfa3d9d3e360a9cafaaebf3fd1ad75cd0b0a6c44564b7de9a9eabc2cf7b63` across 21,831,826 bytes, 5,803 files and 1,849 directories. Recovery rebound 62 live folders and ten notebook keys; notebook recovery was verified. Both scratch stores were removed. The source site remained on `f27460af`.

## Post-native-1350 handoff pair

After the signed 1350 milestone and final guarded project/changelog updates, the documented quiet-window procedure created `texttext-20261201T162425Z-1a9d1811.pair`. The source web runtime stayed `f27460af`. This snapshot includes the current working handoff and remaining acceptance gates; earlier pairs remain.

Scratch recovery verified 61 tables and SQL archive SHA-256 `1f1f6153141583220d31f642ae8edcc47a993cbd7b21e50e34982860866cd2e8` (482,945 bytes). The vault matched SHA-256 `548d263a6fa9d973dd2239d87c61b427dd0a94475ef493e569dea6b78c02d006` across 22,101,021 bytes, 5,815 files and 1,849 directories. Ten notebook keys rebound and notebook recovery was verified. The drill reports `comparedLive: false`; counts and hashes were checked against the quiet-window pair. Both scratch stores were removed and the app restarted. No new job or timer was installed.
