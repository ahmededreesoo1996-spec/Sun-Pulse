# login-onepage (branch)

`Script.html` on this branch is the **v8.15 one-page login client** (609,482 bytes,
sha256 499489b716b250b04363d017a45ad0a32a5fccda5ad9a4f95d4c9e2838d09561).

**Not deployed.** `main` is what is live: the v8.13 client with worker version 53.

Before this can ship it still needs, on the Worker side:

1. serve the app document at `/` always, and inject the session token only when the session is valid;
2. the passcode auth patch (6-digit employee passcodes, owner keeps a password, three wrong
   attempts then a five-minute block) - `/downloads/sunpulse-auth-patch.mjs`.

## Release tools

`check-dates.mjs`, `sunpulse-release.sh`, `sunpulse-deploy.sh`, `sunpulse-splice-client.mjs`,
`sunpulse-onepage-patch.mjs` and `sunpulse-auth-patch.mjs` are the release tooling, and
`TOOLING.md` is the handover note. `check-dates.mjs` is a gate, not advice: it refuses any bundle
that can put a date on the wrong day, and the deploy scripts refuse to upload without it. Run a
release with `bash sunpulse-release.sh <client.html> <token-file> [--dry-run] [--onepage]
[--with-auth]` after exporting `CLOUDFLARE_ACCOUNT_ID` and writing a Worker-scoped token to a 0600
file - see TOOLING.md. (This client is what went live as Worker version 54 on 23 Dec.)
