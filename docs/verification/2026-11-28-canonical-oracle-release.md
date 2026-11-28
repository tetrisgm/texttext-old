# TextText clean-start release, November 28

The owner chose a new product database and credentials with no historical import. The Mac ran `release/ship.sh --web-only` against the Oracle ARM64 replacement. The accepted canonical artifact identifies commit `de910f96`, deployment `texttext-oracle-20261128T213451Z-de910f96`, and archive SHA-256 `fd5ba86e72132d6fbcb7423f72ad49a6c474dbb4ad6033a5b1badd4674cc67d6`. It was compiled for `texttext.app`. The Mac and NAS each received the expected live build ID over public HTTPS.

The staging cutover exposed two first-install defects. Provisioning now creates the private vault directory and sets its runtime path. The deployer resets the backup unit only when it is failed. The final staging and canonical releases passed all 13 authenticated smoke checks, including file reads and writes, origin enforcement, idempotent retry, audit, Trash, restore, fencing and scratch cleanup.

On the canonical hostname, the home page and sign-in page returned 200. The start route redirected to sign-in on the same host. MCP discovery and both OAuth metadata endpoints returned 200 and named the canonical origin. The enabled user sign-in provider is MXroute email. PostgreSQL and Next listen on loopback, and Caddy serves public HTTPS. The app, database, ingress and daily backup timer are enabled at boot.

The fresh database passed the 50-step bootstrap. A verified on-host backup restored into a disposable database before the first live retry, and another restore passed after canonical cutover. The final comparison covered 51 tables and matched every row count. The drill removed its scratch database. The daily backups are local to the replacement VM.
