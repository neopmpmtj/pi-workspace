# Set the Ubuntu VPS firewall (UFW)

Leave only three inbound ports open:

| Port | Service |
| --- | --- |
| `22/tcp` | SSH |
| `80/tcp` | HTTP |
| `443/tcp` | HTTPS |

Everything else inbound is denied. Outbound stays allowed.

Use `ufw`, the Ubuntu firewall front-end. Run these commands as `root`, or with `sudo`.

**Keep a second SSH session open** until the last check succeeds. If SSH is blocked, that spare session is the way back in.

## 1. Install UFW if needed

```bash
sudo apt update
sudo apt install -y ufw
```

## 2. Check the current state

```bash
sudo ufw status verbose
```

If UFW is already active, note any extra `ALLOW` rules. Those extra inbound ports will be removed in step 6.

## 3. Set the defaults

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
```

- Incoming: deny, unless a later rule allows it
- Outgoing: allow, so the VPS can reach apt, Node, npm, and model APIs

## 4. Allow SSH, HTTP, and HTTPS

Allow SSH **before** enabling the firewall:

```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

If SSH is **not** on port 22, allow that real port instead of `22/tcp`. Enabling UFW without an SSH allow rule locks you out.

## 5. Enable the firewall

```bash
sudo ufw enable
```

If UFW asks to proceed, answer `y`.

## 6. Remove any other inbound allow rules

List numbered rules:

```bash
sudo ufw status numbered
```

Delete every inbound `ALLOW` that is not `22`, `80`, or `443`. Delete from the highest number down, so the remaining numbers do not shift under you:

```bash
sudo ufw delete <number>
```

Example: if rule 4 allows `8080/tcp`, run `sudo ufw delete 4`.

## 7. Verify

```bash
sudo ufw status verbose
```

Expected inbound allow list:

- `22/tcp`
- `80/tcp`
- `443/tcp`

From another machine, confirm SSH still works:

```bash
ssh pmpmt@YOUR_VPS
```

HTTP and HTTPS only answer after a web server is installed and listening. The firewall merely permits those ports.

## Quick reference

| Action | Command |
| --- | --- |
| Install UFW | `sudo apt install -y ufw` |
| Deny inbound by default | `sudo ufw default deny incoming` |
| Allow outbound by default | `sudo ufw default allow outgoing` |
| Allow SSH | `sudo ufw allow 22/tcp` |
| Allow HTTP | `sudo ufw allow 80/tcp` |
| Allow HTTPS | `sudo ufw allow 443/tcp` |
| Enable firewall | `sudo ufw enable` |
| Show status | `sudo ufw status verbose` |
| Show numbered rules | `sudo ufw status numbered` |
| Delete a rule | `sudo ufw delete <number>` |
| Disable firewall | `sudo ufw disable` |

## Pipeline place

Do this on the fresh VPS after SSH works, and before installing Node and Pi. Related docs in this folder:

- `setup-ssh.md` — SSH on a fresh VPS
- `add-user.md` — create the login user
- `setup-pi-node-on-vps.md` — install Node and Pi
