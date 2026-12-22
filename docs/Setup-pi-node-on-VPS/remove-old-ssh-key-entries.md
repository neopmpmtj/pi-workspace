# Removing old SSH key entries (`REMOTE HOST IDENTIFICATION HAS CHANGED`)

When ssh prints:

```
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
...
Offending ECDSA key in /home/pmpmt/.ssh/known_hosts:7
  remove with:
  ssh-keygen -f '/home/pmpmt/.ssh/known_hosts' -R '169.58.240.120'
Host key for 169.58.240.120 has changed and you have requested strict checking.
Host key verification failed.
```

the server at that address is presenting a different host key than the one saved in
`~/.ssh/known_hosts`. That is normal after a server reinstall/rekey (e.g. a Contabo
rebuild). The old entries block the connection.

## Fix

1. **Verify the new fingerprint** out of band before trusting it — on the server's
   provider console/VNC run:
   ```bash
   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```
   It must equal the fingerprint ssh printed (e.g.
   `SHA256:Cio4LWpC4Pb1BGYHPb0l0dHIRtRkbea4QZX99l3rnS8`). If you did not rebuild or rekey
   the box, stop — it may be a different machine or a man-in-the-middle.
2. **Remove the old entries** for that host/IP (removes every key type for it):
   ```bash
   ssh-keygen -R 169.58.240.120
   ```
   `ssh-keygen` rewrites `~/.ssh/known_hosts` and keeps the previous copy as
   `~/.ssh/known_hosts.old`. (`-f '~/.ssh/known_hosts' -R <host>` does the same.)
3. **Reconnect**:
   ```bash
   ssh root@169.58.240.120
   ```
   It shows the new fingerprint and asks `Are you sure you want to continue
   connecting (yes/no)?` — type `yes` only after step 1.

## Check current entries

```bash
ssh-keygen -F 169.58.240.120      # list stored keys for the host (hashed entries work too)
ssh-keygen -lf <(ssh-keygen -F 169.58.240.120 | grep -v '^#')   # fingerprints of stored keys
ssh-keyscan -t ed25519 169.58.240.120 | ssh-keygen -lf -        # fingerprint the server offers now
```

## Note on this case (2026-12-22)

`169.58.240.120` = `vmi3535281.contaboserver.net` (Contabo). It had three stale entries
(ed25519, rsa, ecdsa); `ssh-keygen -R` removed all of them. The new ED25519 fingerprint
was `SHA256:Cio4LWpC4Pb1BGYHPb0l0dHIRtRkbea4QZX99l3rnS8`. This is **not** the
neopmpmtj VPS (`100.85.79.17`, key `SHA256:uvB9/sxHyNq5txkAuwfAVS9cVZsBn9e2rysfblCWNuw`).

Related runbook: `~/.pi/agent/docs/runbooks/ssh-host-key-changed.md`.
