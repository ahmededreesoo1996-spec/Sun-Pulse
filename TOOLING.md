# SUN Pulse - deploy handover (24 Dec 2026)

## Where things stand

- **Live: Worker version 54** (`99a0a207-8029-402b-99a7-25bf94a253c4`), deployment `6e14b014-2bda-4480-b2f2-1b7e6d3edfb6`.
  Client **v8.15 one-page login**. The app document is served at `/` always; the session token
  replaces `SUN_SESSION_PLACEHOLDER` only for a valid session. The old gate document is gone.
- **No passcode patch is live.** Three-strikes / 5-minute block / 6-digit rule are built and held.
- **Rollback target: version 53** (`bc744a90-094b-4442-8aa9-de51a22e1652`, deployment `9585c678`).
  That is v8.13 with the old gate page. Behind it: 52 (dropped by the user, never deploy),
  51, 50, 49, 48 (safe), 47. **46 must never be deployed** (no gate markers, blank login page).
- Account `<CLOUDFLARE_ACCOUNT_ID>`, Worker `sun-pulse-private-trial`,
  URL `https://sun-pulse-private-trial.ahmededreesoo1996.workers.dev/`.
- No token is stored in this repo, and none should ever be. A release needs a Cloudflare API token
  (scoped to deploying this Worker only) written to a temporary 0600 file for the length of the
  command and deleted afterwards. Export the account id as `CLOUDFLARE_ACCOUNT_ID` first.

## Running a release

Write the token to a 0600 file yourself, for example:

```
umask 077 && printf '%s' "<token>" > /tmp/cf-token && export CLOUDFLARE_ACCOUNT_ID=<account id>
```

Then:

```
bash sunpulse-release.sh <client.html> <token-file> --dry-run [--onepage] [--with-auth]
bash sunpulse-release.sh <client.html> <token-file>          [--onepage] [--with-auth]
```

- `--onepage` - serve the app document at `/` always, delete the gate document.
  **Already live since version 54, so a new client built on 54 does NOT need it**, and passing it
  twice is refused by the patch script.
- `--with-auth` - the passcode patch (3 strikes, 5-minute block, 6-digit employee passcodes).
  Held pending the user's word.
- Without the flags the script refuses a bundle that carries the patch, and vice versa. That is
  deliberate: a patch cannot ride along by accident.

The script fetches the live base, splices, applies the requested patches, then runs: node --check,
build-tag count, the client literal containing the file byte-for-byte, the date gate, and only then
PUT, readback hash, three cache-busted loads, `/rpc` 401 and forged-cookie 401.

## Gotchas that will bite a new agent

1. **`GET /workers/scripts/<name>` returns the newest UPLOAD, not what is served.** Use
   `/deployments` for what is live. After a rollback the two differ - the release script would
   splice onto the rolled-back-to content only if that is also the newest upload, so after any
   rollback re-check which bundle you are building on.
2. **The gate document is gone since version 54.** Any bundle older than 54 still has it, and
   `sunpulse-onepage-patch.mjs` refuses to run twice.
3. **The date gate is mandatory.** `check-dates.mjs` refuses `toISOString` and UTC getters in the
   server, `new Date()` away from a Cairo format, and the same class in the client. A red gate is
   never bypassed. It needs the `// worker.js` boundary line, so it only runs on a built worker.
4. **Two Cloudflare upload traps, both handled in the scripts:** the seven `secret_text` bindings
   must not be re-sent (`keep_bindings:["secret_text"]`), and the module part needs an explicit
   `;filename=worker.js` or the API answers "No such module: worker.js".
5. **Propagation.** After any deploy the edge serves both versions for 30-60 seconds, and every
   extra deployment restarts that clock. Wait, then take ten loads; all ten must carry the new tag.
6. **Sheet shim.** The server runtime runs against Google Sheets; a missing sheet method fails
   silently into a fallback rather than throwing. Never assume a reader works because it returned.
7. `/rpc` must 401 without a session and with a forged cookie; `/logout` answers 204 and clears it.

## The auth patch, held

`sunpulse-auth-patch.mjs` adds six hunks: constants, the raised per-minute cap (120, was 8),
the per-account lock read, the failure/success counting, and the 6-digit rule in `api_userSave`.
It was proven against the real Worker code with the sheet call stubbed: three strikes then locked,
survives a restart, expires on its own, owner password still works, a missing account answers
exactly like a wrong passcode, `/rpc` 401 with no cookie and with a forged one, `/logout` 204.

**The bundle here is v54 + auth** (`sunpulse-worker-v54-auth.js`, 1,267,947 bytes,
sha256 `e1a7514b1c45a696efa872ac288b8073c8d6442f5a30d3f9bd7d0d66d1411877`, `node --check` clean).
It is rebuilt on today's live bundle, not the v53 build that was tested: the sandbox was recycled
overnight and the original artifact went with it. Two consequences to know:

- the date gate has NOT been run on this file, because `check-dates.mjs` was lost in the same
  reset and it came from you, not from me. **Re-supply it before the next release** - both
  `sunpulse-deploy.sh` and `sunpulse-release.sh` refuse to run without it.
- the auth behaviour itself was proven on v53, whose auth code is byte-identical to v54's
  (the one-page change touched only the `/` serving branch and the gate document).

Before it ships, one thing must exist: an employee with a real 6-digit passcode, issued by the
user-management screen (another agent owns that screen; for a non-owner account the secret is
exactly 6 digits).

A harness for re-proving it (`sunpulse-auth-test.mjs`) did not survive the sandbox reset either;
it stubs only the sheet call and the `cloudflare:workers` import, and drives the real Worker and
Durable Object. It is worth rebuilding before the passcode release.

## Saturday test list (for the user, in this order)

1. Sign out, reload: the one-page login appears straight away.
2. His own username + normal password: dashboard loads, then open one page with real data.
3. Sign out; sign in as the employee with the 6-digit passcode.
4. Sign out; same employee, wrong passcode three times: two plain errors, then a blocked message
   with a countdown.
5. While blocked, type the correct passcode: still blocked (the point of the test).
6. Reload while blocked: still blocked, countdown continues.
7. Wait out the five minutes: the correct passcode works, no admin step.
8. His own password again: still fine.
9. On the phone: the same login once, and the animation he chose.

Rollback, one line, ~1 minute to settle:
`bash sunpulse-deploy.sh rollback <version-id> <token-file>` - take the target from the deploy
output on the day, not from this note.

## Files here

| file | what it is |
| --- | --- |
| `sunpulse-release.sh` | one command: base, splice, patches, checks, deploy, verify |
| `sunpulse-splice-client.mjs` | puts a client build into a worker bundle (template-literal escaping) |
| `sunpulse-deploy.sh` | deploy / verify / rollback / loads, gate built in |
| `check-dates.mjs` | the date gate |
| `sunpulse-onepage-patch.mjs` | the version-54 serving change (already live) |
| `sunpulse-auth-patch.mjs` | the passcode patch (held) |
| `sunpulse-worker-v54-auth.js` | v54 + the passcode patch, built today, not deployed, gate not run |
| `sunpulse-worker-v54.js` | the exact bundle live as version 54 |
