# Create a new user on Ubuntu

Open a terminal and follow these steps.

## 1. Create a new user

```bash
sudo adduser username
```

Replace `username` with the account name you want.

Example:

```bash
sudo adduser pedro
```

Ubuntu will prompt you to:

- Enter a password
- Confirm the password
- Provide optional user information

A home directory `/home/pedro` is created automatically.

## 2. Give the user sudo privileges (optional)

If the new user should run administrative commands:

```bash
sudo usermod -aG sudo pedro
```

This adds `pedro` to the `sudo` group.

## 3. Verify the user was created

```bash
id pedro
```

Or check the user's groups:

```bash
groups pedro
```

## 4. Switch to the new user

```bash
su - pedro
```

Verify the active user:

```bash
whoami
```

Expected output:

```text
pedro
```

## 5. Return to your previous user

```bash
exit
```

## Quick reference

| Action | Command |
| --- | --- |
| Create user | `sudo adduser pedro` |
| Grant sudo access | `sudo usermod -aG sudo pedro` |
| Change password | `sudo passwd pedro` |
| Switch user | `su - pedro` |
| Check user | `id pedro` |
| Check groups | `groups pedro` |
| Delete user | `sudo deluser pedro` |

**Recommendation:** Use `adduser` rather than `useradd` for standard Ubuntu accounts. `adduser` creates the home directory and sets the password interactively.
