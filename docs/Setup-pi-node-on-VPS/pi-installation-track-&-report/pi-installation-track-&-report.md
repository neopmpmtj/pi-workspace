# Install tracking: method and Pi report

Use this note when installing another app in this user account and you want to know which files and folders were created or changed.

This machine: user `pmpmt`, home `/home/pmpmt`.

---

## 1. Method to reuse on the next install

Do this **before** running the installer. Cursor and other tools write files constantly, so exclude those noisy paths from the snapshot.

### Step A. Save the installer without running it

```bash
mkdir -p /tmp/install-audit
curl -fsSL -o /tmp/install-audit/install.sh URL_OF_INSTALLER
less /tmp/install-audit/install.sh
```

Read where it writes files, whether it uses `sudo`, and whether it edits `~/.bashrc` or `~/.profile`.

### Step B. Take a before snapshot

```bash
mkdir -p /tmp/install-audit
find /home/pmpmt /tmp -xdev \
  \( -path '/home/pmpmt/.cursor' -o -path '/home/pmpmt/.cursor/*' \
     -o -path '/home/pmpmt/.cursor-server' -o -path '/home/pmpmt/.cursor-server/*' \
     -o -path '/home/pmpmt/.cache' -o -path '/home/pmpmt/.cache/*' \
     -o -path '/home/pmpmt/.local/state/cursor' -o -path '/home/pmpmt/.local/state/cursor/*' \
     -o -path '/tmp/install-audit' -o -path '/tmp/install-audit/*' \) -prune -o \
  -printf '%y %m %u %g %s %T@ %p\n' 2>/dev/null | sort -k7 > /tmp/install-audit/before.txt
```

Also record a few facts:

```bash
command -v APPNAME || true
ls -la "$HOME"
echo "$PATH"
```

`/tmp` is cleared on reboot. For a record you want to keep, copy the snapshot somewhere under `$HOME`, for example `~/docs/install-audit/`.

### Step C. Run the installer

Run it as the user who will use the app, not as root, unless the installer itself asks for `sudo`.

If the install fails, still take an after snapshot. A failed install often leaves caches, logs, and empty directories.

### Step D. Take an after snapshot and compare

Repeat the same `find` command into `/tmp/install-audit/after.txt`, then:

```bash
awk '{print $7}' /tmp/install-audit/before.txt | sort > /tmp/install-audit/before.paths
awk '{print $7}' /tmp/install-audit/after.txt  | sort > /tmp/install-audit/after.paths

echo "=== NEW ==="
comm -13 /tmp/install-audit/before.paths /tmp/install-audit/after.paths

echo "=== REMOVED ==="
comm -23 /tmp/install-audit/before.paths /tmp/install-audit/after.paths
```

New paths are files and folders the install created. Also check files that already existed but changed, especially:

- `~/.bashrc`
- `~/.profile`
- `~/.bash_profile`
- PATH wrappers in `~/.local/bin`

Useful follow-up commands:

```bash
ls -la "$HOME"
du -sh NEW_DIRECTORY
find NEW_DIRECTORY -maxdepth 3
command -v APPNAME
APPNAME --version
```

### Step E. Separate installer files from first-run files

Many apps create extra files the first time you start them: config, credentials, sessions, downloaded helpers. If you want a clean installer report, decline “start now?”, snapshot, then start the app and snapshot again.

### Step F. If a new command says Permission denied

The file is on PATH but is not executable. Check and fix:

```bash
ls -l ~/.local/bin/COMMAND
chmod +x ~/.local/bin/COMMAND
```

---

## 2. What we did for Pi on 2026-12-24

Install command:

```bash
curl -fsSL https://pi.dev/install.sh | sh
```

Saved installer copy: `/tmp/install-audit-pmpmt/pi-install.sh`

Before snapshot: `/tmp/install-audit-pmpmt/before.txt`

Pi needs Node.js 22.19 or newer. This account already had Node `v24.24.0` and npm `11.21.3` from nvm, so the installer did not install Node and did not use `sudo`.

### First attempt: failed

`npm ci` lost the network connection (`ECONNRESET`) while downloading packages. Pi was not installed.

Leftovers from the failed attempt:

- empty `~/.pi/agent/install/staging/` and `~/.pi/agent/install/releases/`
- `~/.npm/` cache and logs, including `~/.npm/_logs/2026-12-24T08_05_45_000Z-debug-0.log`

The installer deleted the incomplete staging tree. The npm cache stayed, which helped the retry.

### Second attempt: succeeded

Pi **1.11.0** installed. The installer offered to start Pi; that was declined so the installer files could be listed first.

The installer put the command in `~/.pi/agent/bin/pi`, not `~/.local/bin/pi`. It then asked to add that directory to PATH. That prompt was accepted, and these lines were appended to `~/.bashrc`:

```bash
# Pi
export PATH="/home/pmpmt/.pi/agent/bin:$PATH"
```

After a successful install, before first run:

- `~/.pi` was about 171M, almost all under the release `node_modules`
- `~/.npm` was about 29M
- `~/.local/bin` was still empty
- `~/.profile` was unchanged
- nothing was written under `/usr` or `/opt`

---

## 3. Files and folders from the Pi installer

| Path | Role |
|---|---|
| `~/.pi/` | Pi home |
| `~/.pi/agent/bin/pi` | Launcher; this is the `pi` command |
| `~/.pi/agent/install/current-version` | Active version, `1.11.0` |
| `~/.pi/agent/install/managed-install.json` | Marks a managed install |
| `~/.pi/agent/install/releases/1.11.0/` | Pi plus pinned npm dependencies |
| `~/.pi/agent/install/releases/1.11.0/package.json` | Install root package |
| `~/.pi/agent/install/releases/1.11.0/package-lock.json` | Pinned lockfile |
| `~/.pi/agent/install/releases/1.11.0/metadata.json` | Release metadata from pi.dev |
| `~/.pi/agent/install/releases/1.11.0/node_modules/` | Dependencies |
| `~/.pi/agent/install/staging/` | Empty leftover directory |
| `~/.npm/` | npm download cache and logs |
| `~/.bashrc` | PATH line added for `~/.pi/agent/bin` |

Update later with:

```bash
pi update
```

The official uninstaller is the same install script. It does not remove config, credentials, sessions, or packages under `~/.pi/agent/`.

---

## 4. Files created later, after Pi was started

These were **not** created by the installer. They appeared after Pi was run and configured:

| Path | Role |
|---|---|
| `~/.pi/agent/settings.json` | Pi settings |
| `~/.pi/agent/auth.json` | Sign-in / credentials, mode `600` |
| `~/.pi/agent/.env` | Environment file used by the local wrapper |
| `~/.pi/agent/models-store.json` | Model store, mode `600` |
| `~/.pi/agent/sessions/` | Saved conversations |
| `~/.pi/agent/bin/fd` | Helper downloaded by Pi |
| `~/.pi/agent/bin/rg` | Helper downloaded by Pi |
| `~/.local/bin/pi-vps` | Local wrapper script |

Do not copy `auth.json`, `.env`, or `models-store.json` into notes or tickets. They can contain secrets.

After first use, `~/.pi` was about 180M.

---

## 5. Problems seen on this install

### `pi`: command not found

The current shell did not yet have `~/.pi/agent/bin` on PATH. Fix:

```bash
source ~/.bashrc
# or open a new terminal
```

Running `./pi` from `~/.pi/agent/bin` failed because the launcher expects to live at `.../agent/bin/pi` and then looks for `.../agent/install/current-version`. Start it as `pi` after PATH is loaded, or by full path:

```bash
~/.pi/agent/bin/pi
```

### `pi-vps`: Permission denied

`~/.local/bin/pi-vps` existed and was on PATH, but the execute bit was missing (`-rw-rw-r--`). Fix:

```bash
chmod +x ~/.local/bin/pi-vps
```

After that, `ls -l` should show `-rwx`.

### npm `ECONNRESET`

This was a network drop while fetching packages, not a Pi bug. Retry the installer. Cached packages in `~/.npm/_cacache` make the retry smaller.

---

## 6. Quick check commands for Pi

```bash
command -v pi
pi --version
ls -la ~/.pi/agent ~/.pi/agent/bin ~/.local/bin
cat ~/.pi/agent/install/current-version
tail -n 5 ~/.bashrc
```
