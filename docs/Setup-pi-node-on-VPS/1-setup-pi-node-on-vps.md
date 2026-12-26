# Setup Pi and Node on a fresh Ubuntu VPS

## 1. Short guide

- **Date of this recipe:** 2026-12-22
- **Target:** brand-new Ubuntu 24.04 VPS, SSH already works, `pmpmt` already exists
- **Who runs Pi:** user `pmpmt`, never `root`
- **Node install:** user-level **nvm** under `~/.nvm`
- **Node version to start with:** **24.24.0** (Maintenance LTS)
- **Pi install:** official installer `https://pi.dev/install.sh`
- **Pi version at writing:** 1.11.0
- **Pi Node floor:** 22.19 or newer
- **OpenClaw Node floor:** 24.16+ or 26.1+ (Node 22 is too old)
- **Ubuntu 24.04 `apt` Node:** 18.19.1, too old for Pi
- **nvm at writing:** 0.42.0
- **Pi update command:** `pi update`
- **Node update:** separate from `pi update`; `pi update` never upgrades Node
- **Later frameworks:** keep Node in nvm so 24 and 26 can sit side by side

Advice in one screen:

- Install Node as `pmpmt` with nvm.
- Put the nvm block in both `~/.bashrc` and `~/.profile`.
- Put `~/.local/bin` first on PATH in both files.
- Install Node **before** Pi, so Pi uses the shared nvm Node.
- Do not let Pi fetch a private Node 22 into `~/.local/share/pi-node`.
- Do not use `apt install nodejs` on Ubuntu 24.04.
- Do not run `sudo npm install -g`.
- After install, update Pi with `pi update`.
- After a Node security release, bump Node with nvm, then restart Pi.

Official pages:

- Pi install: https://docs.pi.dev/latest/quickstart
- Pi CLI / `pi update`: https://docs.pi.dev/latest/cli
- OpenClaw Node: https://docs.openclaw.ai/install/node
- Node releases: https://nodejs.org/en/about/previous-releases
- nvm: https://github.com/nvm-sh/nvm

---

## 2. Step-by-step pipeline

Pipeline order: host tools → `pmpmt` shell → nvm → Node 24 → PATH files → Pi → verify → later updates.

### Step 0. Starting point

- Ubuntu is installed
- Firewall and SSH are already in place
- User `pmpmt` exists
- You can SSH as `pmpmt`
- Outbound HTTPS is allowed (`github.com`, `nodejs.org`, `npmjs.com`, `pi.dev`)

### Step 1. Install host tools as root

- **Who:** `root` or a sudo user
- **Why:** later steps need `curl`, `git`, certificates, `xz` for Node tarballs, and a compiler for native npm modules
- **Pipeline place:** before any Node or Pi install

```bash
apt update
apt install -y curl git ca-certificates xz-utils build-essential
```

- **Files created:** system packages under `/usr`, no Pi files yet

### Step 2. Log in as `pmpmt`

- **Who:** `pmpmt`
- **Why:** nvm, Node, and Pi all live in this user's home
- **Pipeline place:** every remaining step

```bash
ssh pmpmt@YOUR_VPS
cd ~
pwd
whoami
```

- **Expect:** `/home/pmpmt` and `pmpmt`
- **Do not:** install Node or Pi as `root` (those files would land in `/root`)

### Step 3. Create `~/.local/bin` and put it first on PATH

- **Who:** `pmpmt`
- **Why:** Pi's installer places the `pi` command here; systemd and later launchers also look here
- **Pipeline place:** before nvm and Pi, so the first login after install can find `pi`

```bash
mkdir -p "$HOME/.local/bin"
```

- **File created:** `~/.local/bin/` (directory)
- **Reason:** user-owned command directory; no sudo needed

Add this line to **both** `~/.bashrc` and `~/.profile`:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

- **Files edited:** `~/.bashrc`, `~/.profile`
- **Why both:**
  - `~/.bashrc` = interactive shells
  - `~/.profile` = login shells, including `ssh host 'bash -lc "..."'`
- **Ubuntu trap:** `~/.bashrc` returns immediately when the shell is non-interactive, so a block that lives only at the bottom of `~/.bashrc` is skipped
- **Ubuntu default:** stock `~/.profile` already adds `~/.local/bin` **if the directory exists**, and only for login shells; still write the export yourself so PATH order is explicit

### Step 4. Install nvm

- **Who:** `pmpmt`
- **Why:** nvm installs Node in the home directory and can switch versions later without sudo
- **Pipeline place:** Node manager, before Node itself

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.42.0/install.sh | bash
```

- **Files / dirs created:**
  - `~/.nvm/` — nvm itself
  - `~/.nvm/nvm.sh` — script that must be sourced to make `nvm` and that Node visible
  - `~/.nvm/versions/node/` — empty until Node is installed
  - nvm usually appends its block to `~/.bashrc`
- **Reason:** one user-owned Node tree that Pi and later OpenClaw can share

Load nvm in the **current** session (this does not persist by itself):

```bash
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
command -v nvm
```

- **Expect:** `nvm`
- **Note:** those two lines are the nvm block; they only affect the current shell until they are saved in startup files

### Step 5. Save the nvm block in both shell files

- **Who:** `pmpmt`
- **Why:** a new SSH login must find Node without retyping the two lines
- **Pipeline place:** after nvm install, before Node install

Check what the installer already wrote:

```bash
grep -n 'NVM_DIR' ~/.bashrc ~/.profile
```

Make sure **both** files contain:

```bash
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"
```

- **Files edited:** `~/.bashrc` and `~/.profile`
- **Put the nvm block after** the `~/.local/bin` PATH line
- **Why `~/.profile` too:** login / `bash -lc` sessions source `~/.profile`; Ubuntu then sources `~/.bashrc`, but non-interactive `~/.bashrc` exits before the nvm lines at the bottom

### Step 6. Install Node 24.24.0

- **Who:** `pmpmt`
- **Why:** Pi needs Node 22.19+; OpenClaw needs 24.16+; 24.24.0 is the patched Maintenance LTS as of 2026-12-22
- **Pipeline place:** runtime that `pi` will execute

```bash
nvm install 24.24.0
nvm alias default 24.24.0
node -v
npm -v
which node
```

- **Expect:** `v24.24.0`, and `which node` under `~/.nvm/versions/node/v24.24.0/bin/node`
- **Files / dirs created:**
  - `~/.nvm/versions/node/v24.24.0/` — this Node release
  - `~/.nvm/versions/node/v24.24.0/bin/node` — the runtime Pi will run on
  - `~/.nvm/versions/node/v24.24.0/bin/npm` — package manager
  - `~/.nvm/versions/node/v24.24.0/bin/npx`
  - `~/.nvm/alias/default` — default Node for new shells
- **Reason:** official Node binaries, user-owned, switchable later
- **Do not install yet:** Node 26, unless you are installing OpenClaw in the same sitting
- **Optional later:** `nvm install 26.15.1` keeps 26 beside 24

### Step 7. Confirm Node in a fresh login shell

- **Who:** `pmpmt`
- **Why:** proves `.profile` / `.bashrc` actually load nvm
- **Pipeline place:** gate before Pi install

Open a **new** SSH session, then:

```bash
command -v node
node -v
echo "$PATH"
```

- **Expect:** Node path under `~/.nvm/versions/node/v24.24.0/bin`
- **If `node` is missing:** the nvm block is not in the file that this shell reads; fix Step 5, then log in again

One-shot remote check from another machine:

```bash
ssh pmpmt@YOUR_VPS 'bash -lc "command -v node; node -v"'
```

### Step 8. Install Pi with the official installer

- **Who:** `pmpmt`
- **Why:** official installer pins dependencies; `pi update` is the supported upgrade path
- **Pipeline place:** Pi CLI on top of the nvm Node from Step 6
- **Need a TTY:** use `ssh -t` if you are not already in an interactive session
- **If Node is missing and there is no TTY:** the installer stops; finish Steps 6–7 first

```bash
curl -fsSL https://pi.dev/install.sh | sh
```

- **If it asks to install standalone Node:** answer **no**. Node 24 from nvm is already on PATH
- **Files / dirs created (managed install):**
  - `~/.local/bin/pi` — the command you type; first hit on PATH
  - `~/.pi/agent/bin/pi` — launcher that starts the active Pi release
  - `~/.pi/agent/install/releases/<version>/` — Pi plus pinned dependencies
  - `~/.pi/agent/` — Pi home: settings, auth, sessions (filled on first run / login)
- **Files that must stay absent for this recipe:**
  - `~/.local/share/pi-node/` — Pi-private Node 22; OpenClaw would not share it
- **npm fallback only if you skip the installer:**

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

  - npm fallback files: `~/.nvm/versions/node/v24.24.0/bin/pi` and packages under that Node's `lib/node_modules/`
  - npm fallback does **not** pin transitive dependencies

### Step 9. Verify Pi

- **Who:** `pmpmt`
- **Why:** confirms PATH, Node, and the `pi` command in a real login
- **Pipeline place:** end of first install

New SSH session:

```bash
command -v pi
pi --version
node -v
which node
```

- **Expect:** `pi` on PATH, a Pi version string, Node `v24.24.0`

Non-interactive proof:

```bash
env -i HOME="$HOME" PATH="$HOME/.local/bin:/usr/bin:/bin" bash -c 'command -v pi; pi --version'
```

- **If this fails:** `~/.local/bin` is missing from PATH for that caller, or `pi` needs Node on PATH; for systemd later, pin the full nvm Node bin directory in the unit or launcher

Start Pi once, from a project directory:

```bash
cd ~
pi
```

- **Then:** `/login` for a provider, `/model` to pick a model
- **Files created on first use (typical):**
  - `~/.pi/agent/settings.json` — Pi settings
  - `~/.pi/agent/auth.json` — provider login / key pointer (mode 600)
  - `~/.pi/agent/sessions/` — saved chats

### Step 10. Optional launcher for systemd, cron, tmux

- **Who:** `pmpmt`
- **Why:** those callers never source nvm, so `node` may be missing even when SSH works
- **Pipeline place:** after Pi works in SSH; needed before an always-on Pi service

Create `~/.local/bin/pi-vps` (keep the official `~/.local/bin/pi` as the installer left it):

```bash
cat > "$HOME/.local/bin/pi-vps" <<'EOF'
#!/bin/bash
NODE_BIN="$HOME/.nvm/versions/node/v24.24.0/bin"
export PATH="$HOME/.local/bin:$NODE_BIN:$PATH"
exec "$HOME/.local/bin/pi" "$@"
EOF
chmod 755 "$HOME/.local/bin/pi-vps"
```

- **File created:** `~/.local/bin/pi-vps`
- **Reason:** pins Node 24.24.0 for services that have a bare PATH
- **After a Node bump:** edit `NODE_BIN` to the new version directory

### Step 11. Update Pi later

- **Who:** `pmpmt`
- **Why:** Pi ships often (several releases some weeks)
- **Pipeline place:** after install; does not touch Node

```bash
pi update
pi --version
```

- **`pi update`:** Pi itself only
- **`pi update --extensions`:** installed Pi packages
- **`pi update --all`:** Pi and packages
- **`pi update --models`:** model catalogs only
- **After update:** restart any long-running Pi (tmux / systemd); the old process keeps the old binary

### Step 12. Update Node later

- **Who:** `pmpmt`
- **Why:** Node security releases are separate from Pi releases (`pi update` never upgrades Node)
- **Pipeline place:** runtime under Pi and under later OpenClaw

Patch inside Node 24:

```bash
nvm install 24 --reinstall-packages-from=24
nvm alias default 24
node -v
```

- **What nvm does:** creates a **new** directory, for example `~/.nvm/versions/node/v24.24.1/`
- **Why reinstall packages:** global npm tools stay on the old Node tree until migrated
- **Managed Pi install:** lives under `~/.pi/agent/install/`; mainly needs the new `node` on PATH
- **npm-global Pi install:** lives inside the old Node prefix; must be reinstalled or migrated
- **Then:** update `NODE_BIN` in `~/.local/bin/pi-vps` if you created it
- **Then:** restart Pi, OpenClaw, and any other Node process

Major bump, only when a framework requires it:

```bash
nvm install 26.15.1
nvm alias default 26.15.1
```

- **Keep Node 24 installed** until Pi has been tested on 26

### Step 13. What this pipeline leaves on disk

| Path | Created by | Why it exists | Pipeline place |
| --- | --- | --- | --- |
| `~/.local/bin/` | Step 3 | user commands, including `pi` | PATH, before Node |
| `~/.bashrc` | Steps 3 and 5 | interactive PATH + nvm | every interactive SSH |
| `~/.profile` | Steps 3 and 5 | login PATH + nvm | SSH login and `bash -lc` |
| `~/.nvm/` | Step 4 | nvm | Node manager |
| `~/.nvm/nvm.sh` | Step 4 | loads nvm into a shell | sourced by bashrc/profile |
| `~/.nvm/versions/node/v24.24.0/bin/node` | Step 6 | runtime | every `pi` start |
| `~/.nvm/alias/default` | Step 6 | default Node for new shells | login |
| `~/.local/bin/pi` | Step 8 | Pi command | user types `pi` |
| `~/.pi/agent/bin/pi` | Step 8 | managed launcher | called by `~/.local/bin/pi` |
| `~/.pi/agent/install/releases/<ver>/` | Step 8 | pinned Pi release | `pi update` swaps this |
| `~/.pi/agent/` | Step 8–9 | settings, auth, sessions | Pi home |
| `~/.local/bin/pi-vps` | Step 10, optional | Node pin for services | systemd / cron / tmux |

### Step 14. Do not do these

- `apt install nodejs` on Ubuntu 24.04
- `sudo npm install -g ...`
- Install Node or Pi as `root`
- Accept Pi's private Node under `~/.local/share/pi-node`
- Rely on typing the nvm lines once in a live shell and skipping `~/.bashrc` / `~/.profile`
- Expect `pi update` to upgrade Node
