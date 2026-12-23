# Set up SSH on a fresh Ubuntu VPS

Start from the provider console (VNC / web terminal) as `root`. A brand-new VPS often has no working SSH login yet.

Keep that console session open until key login as `pmpmt` works. If SSH breaks, the console is the way back in.

Pipeline place: first, before user work, firewall, Node, Pi, and Telegram.

## 1. Install and start the SSH server

As `root` on the console:

```bash
apt update
apt install -y openssh-server
systemctl enable --now ssh
systemctl is-active ssh
ss -tlnp | grep ':22'
```

Expect `active`, and `sshd` listening on port 22.

## 2. Create the login user

Still as `root`:

```bash
adduser pmpmt
usermod -aG sudo pmpmt
id pmpmt
```

`adduser` asks for a password and creates `/home/pmpmt`. See `add-user.md`.

## 3. Create an SSH key on your laptop

On the **laptop**, not on the VPS. This VPS uses its own key name:

- private key: `~/.ssh/id_ed25519_contabo_vps_pi`
- public key: `~/.ssh/id_ed25519_contabo_vps_pi.pub`

```bash
ls ~/.ssh/id_ed25519_contabo_vps_pi.pub
```

If that file is missing:

```bash
ssh-keygen -t ed25519 -C "pmpmt-contabo-vps-pi" -f ~/.ssh/id_ed25519_contabo_vps_pi
```

Print the public key:

```bash
cat ~/.ssh/id_ed25519_contabo_vps_pi.pub
```

Copy the whole line. It starts with `ssh-ed25519`.

## 4. Install the public key for `pmpmt`

Back on the VPS console, as `root`:

```bash
mkdir -p /home/pmpmt/.ssh
chmod 700 /home/pmpmt/.ssh
nano /home/pmpmt/.ssh/authorized_keys
```

Paste the public-key line, save, then:

```bash
chmod 600 /home/pmpmt/.ssh/authorized_keys
chown -R pmpmt:pmpmt /home/pmpmt/.ssh
```

## 5. Allow SSH in the firewall

If UFW is already enabled, allow port 22 **before** you rely on SSH:

```bash
ufw allow 22/tcp
ufw status
```

Full firewall recipe: `setup-firewall.md`.

## 6. Test SSH from the laptop

Replace `YOUR_VPS_IP` with the VPS address:

```bash
ssh -i ~/.ssh/id_ed25519_contabo_vps_pi pmpmt@YOUR_VPS_IP
```

`ssh` does not pick this filename by itself. Always pass `-i`, or add a `Host` block in `~/.ssh/config` that sets `IdentityFile ~/.ssh/id_ed25519_contabo_vps_pi`.

First connection asks to trust the host key. Type `yes` only if this is the new VPS you just created.

Then on the VPS:

```bash
whoami
```

Expect `pmpmt`.

If the host key later changes after a rebuild, see `remove-old-ssh-key-entries.md`.

A working `Host` block on the **laptop** lets you log in with `ssh pmpmt@YOUR_VPS_IP`:

```text
Host YOUR_VPS_IP
  HostName YOUR_VPS_IP
  User pmpmt
  IdentityFile ~/.ssh/id_ed25519_contabo_vps_pi
  IdentitiesOnly yes
```

## Troubleshooting

A password prompt means the server did not accept the key. `authorized_keys` takes effect immediately; SSH does not need a restart after you paste the public key.

Keep the provider console open while you debug.

### Check the VPS as `root`

On a root console, `~` is `/root`. Inspect the login user:

```bash
ls -ld /home/pmpmt /home/pmpmt/.ssh
ls -l /home/pmpmt/.ssh/authorized_keys
cat /home/pmpmt/.ssh/authorized_keys
```

Expect:

- `/home/pmpmt` owned by `pmpmt`, mode `755` (group or others must not be able to write)
- `/home/pmpmt/.ssh` owned by `pmpmt`, mode `700`
- `authorized_keys` owned by `pmpmt`, mode `600`
- one line that starts with `ssh-ed25519` and ends with `pmpmt-contabo-vps-pi`

### Check the laptop key

On the **laptop**:

```bash
ls -l ~/.ssh/id_ed25519_contabo_vps_pi ~/.ssh/id_ed25519_contabo_vps_pi.pub
cat ~/.ssh/id_ed25519_contabo_vps_pi.pub
ssh-keygen -y -f ~/.ssh/id_ed25519_contabo_vps_pi
```

The `.pub` line, the `ssh-keygen -y` line, and the VPS `authorized_keys` line must match.

This key name is not a default SSH identity. Pass `-i`, or set `IdentityFile` in the laptop `~/.ssh/config`.

### Read a verbose login

On the **laptop**:

```bash
ssh -v -i ~/.ssh/id_ed25519_contabo_vps_pi -o IdentitiesOnly=yes pmpmt@YOUR_VPS_IP
```

Useful lines:

- `Offering public key` — the laptop tried the key
- `Server accepts key` — the VPS accepted it
- `Next authentication method: password` with no `Offering public key` — the laptop skipped key auth

### Laptop `~/.ssh/config` can force a password

`ssh` reads `~/.ssh/config` on the **laptop**. A Host block like this turns the key off:

```text
Host YOUR_VPS_IP
  HostName YOUR_VPS_IP
  User pmpmt
  PubkeyAuthentication no
  PreferredAuthentications password,keyboard-interactive
  PasswordAuthentication yes
```

Confirm on the laptop:

```bash
cat ~/.ssh/config
```

Bypass that file for one test:

```bash
ssh -F /dev/null -i ~/.ssh/id_ed25519_contabo_vps_pi -o IdentitiesOnly=yes pmpmt@YOUR_VPS_IP
```

If that logs in, fix the laptop Host block to the `IdentityFile` form in step 6.

### Confirm the IP

Type the VPS address exactly. `169.58.240.120` and `169.58.120.240` are different machines. A first-seen host key plus a password prompt often means the IP was mistyped.

### Server logs, if the key is offered and still refused

On the VPS as `root`, after one failed laptop attempt:

```bash
sshd -T | grep -Ei 'pubkeyauthentication|authorizedkeysfile|passwordauthentication|strictmodes'
journalctl -u ssh -n 40 --no-pager
```

Expect `pubkeyauthentication yes`. Journal lines that mention `Authentication refused: bad ownership or modes` point at the permission checks above.

## 7. Optional hardening, only after key login works

Keep the working SSH session open. In a second session, as `root` or with `sudo`:

```bash
sudo nano /etc/ssh/sshd_config
```

Set:

```text
PermitRootLogin no
PasswordAuthentication no
PubkeyAuthentication yes
```

Then:

```bash
sudo sshd -t
sudo systemctl reload ssh
```

From the laptop, open a **new** SSH session and confirm key login still works. Only then close the old sessions.

Do not disable password login until step 6 has succeeded.

## Quick reference

| Action | Command |
| --- | --- |
| Install SSH server | `apt install -y openssh-server` |
| Start SSH | `systemctl enable --now ssh` |
| Create user | `adduser pmpmt` |
| Give sudo | `usermod -aG sudo pmpmt` |
| Make laptop key | `ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519_contabo_vps_pi` |
| Show public key | `cat ~/.ssh/id_ed25519_contabo_vps_pi.pub` |
| Test login | `ssh -i ~/.ssh/id_ed25519_contabo_vps_pi pmpmt@YOUR_VPS_IP` |
| Verbose login | `ssh -v -i ~/.ssh/id_ed25519_contabo_vps_pi -o IdentitiesOnly=yes pmpmt@YOUR_VPS_IP` |
| Bypass laptop SSH config | `ssh -F /dev/null -i ~/.ssh/id_ed25519_contabo_vps_pi -o IdentitiesOnly=yes pmpmt@YOUR_VPS_IP` |
| Reload SSH config | `sudo sshd -t && sudo systemctl reload ssh` |

## Related docs

- `add-user.md` — create the login user
- `setup-firewall.md` — leave ports 22, 80, 443 open
- `remove-old-ssh-key-entries.md` — host key changed after a rebuild
- `setup-pi-node-on-vps.md` — Node and Pi, after SSH works
