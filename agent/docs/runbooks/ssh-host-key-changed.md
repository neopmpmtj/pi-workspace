# SSH host key changed (`REMOTE HOST IDENTIFICATION HAS CHANGED`)

Happens when a server is reinstalled or rekeyed (e.g. Contabo rebuild). `ssh` refuses
to connect because `~/.ssh/known_hosts` holds the old key.

1. **Verify the new fingerprint** out of band before trusting it — from the provider's
   console/VNC: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. The error prints the
   fingerprint the server is offering; they must match. If you did not rebuild/rekey
   the box, stop: it may be a different machine or a man-in-the-middle.
2. **Remove the old entries** (backup is kept automatically as `known_hosts.old`):
   ```bash
   ssh-keygen -R <host-or-ip>
   ```
3. **Reconnect** `ssh user@<host>` — it shows the new fingerprint and asks
   `Are you sure you want to continue connecting (yes/no)?` Type `yes` (only after step 1).
