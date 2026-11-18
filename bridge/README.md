# Peli bridge for DeepSeek Harness

This directory is a DeepSeek Harness (DSH) plugin bundle. Install it so the
desktop pet can receive approvals and switch DSH to a session.

It provides two things:

- **Approval channel** — publishes a one-time pairing file at
  `~/.dsh/peli/connection.json` (mode `0600`) and lets the pet act as an owner
  answering client on DSH's official `approval/request` waterfall.
- **Session navigation** — two authenticated routes, `POST /peli/navigate` and
  `GET /peli/pending`, which the in-page client consumes and turns into the
  official `uiWorkspace.openSession(sessionId)` call.

## Install

From this repository root:

```bash
# Windows: use the profile path shown by your DSH installation instead.
dsh plugin install "file://$PWD/bridge"
```

Or add it through **DSH → Plugins → Add plugin** and pick this `bridge/`
directory. Installing a plugin bundle writes the profile's `package.json` and
`cordis.patch.yml`; do not edit those by hand.

After installation, restart the pet so it re-reads the pairing file.

## Routes

| Route | Method | Purpose |
| --- | --- | --- |
| `/peli/navigate` | `POST` | Queue one session id for the page to open |
| `/peli/pending` | `GET` | Read and clear the queued id (one-shot) |

Both routes pass DSH's connection trust fence first, so they require a valid
browser or API cookie and reject unauthenticated callers.

## Security notes

- The pairing file contains a one-time launch token; it is written with mode
  `0600` and must never be committed or copied off the machine.
- Navigation only carries a session **id**. The page resolves it through the
  official workspace service; this plugin never reads session content.
- Approvals stay user-only: the pet can answer `allowed-once` or `rejected` for
  a single pending request. It cannot widen policy, approve future calls, or
  bypass DSH's danger checks.

## Limitations

- Approval delivery is first-wins: if DSH's own approval card answers first,
  the pet receives a cancel frame and withdraws its entry.
- With the `never` approval policy DSH rejects before dispatch, so no approval
  event reaches the pet.
- These routes and the event names are tied to the DSH version they were built
  against (0.2.2-rc.3). Re-check them after a DSH upgrade.
