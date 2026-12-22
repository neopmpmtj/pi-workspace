# agent: calling contract

Contract for sibling agents calling this one.

## Default call

```bash
cd ~/.pi/src-branch/agent && pi-agent -p "/ask <question>"
```

Answers with one provider call through Pi's model registry, recorded in the local SQLite ledger. No chat turn is started.

## Chat turn

```bash
cd ~/.pi/src-branch/agent && pi-agent -p "<task in plain language>"
```

Starts a chat turn that gives the agent access to its configured tools (read, bash).
