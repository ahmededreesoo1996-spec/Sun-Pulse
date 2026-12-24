#!/usr/bin/env node
// sunpulse-auth-patch.mjs <in-bundle.js> <out-bundle.js>
//
// v8.14 auth changes, server side only:
//   1. per-account login limit: 3 wrong attempts block the account for 5 minutes,
//      state in Durable Object storage (survives restarts, one object for every edge)
//   2. a blocked attempt answers 429 with { ok:false, error:"locked", retryAfter } (seconds left)
//   3. employee passcodes must be exactly 6 digits when saved; the owner account is exempt
//   4. the global per-minute login cap goes from 8 to 120 failures (it only ever counted failures)
//
// The password check itself does not move and does not change: api_login still verifies the
// stored hash on the server. Refuses to run twice.
import fs from 'fs';

const [, , inP, outP] = process.argv;
if (!inP || !outP) { console.error('usage: sunpulse-auth-patch.mjs <in.js> <out.js>'); process.exit(2); }
let s = fs.readFileSync(inP, 'utf8');

const done = (m) => { console.error('FAIL: ' + m); process.exit(1); };
if (s.includes('LOGIN_MAX_FAILS')) done('this bundle already carries the v8.14 auth patch');

const a1 = 'var Workbook = class extends DurableObject {';
if (!s.includes(a1)) done('anchor 1 not found (Workbook class)');
s = s.replace(a1, `var LOGIN_MAX_FAILS = 3;
var LOGIN_LOCK_MS = 3e5;
var LOGIN_MAX_PER_MINUTE = 120;
${a1}`);

const a2 = `        attempt = { minute, count };
      } else {`;
if (!s.includes(a2)) done('anchor 2 not found (attempt = { minute, count })');
s = s.replace(a2, `        attempt = { minute, count };
        // v8.14: per-account attempt limit. Three wrong attempts block the account for five
        // minutes. The counter lives in Durable Object storage, so it survives a restart and is
        // the same on every edge, and it is keyed on the user name normalised exactly as
        // api_login normalises it - casing or padding cannot sidestep it.
        lockKey = "lock:" + String(args[0] == null ? "" : args[0]).trim().toLowerCase();
        lock = await this.ctx.storage.get(lockKey);
        const now = Date.now();
        if (lock && lock.until > now) {
          const left = Math.ceil((lock.until - now) / 1e3);
          return Response.json({ ok: false, error: "locked", retryAfter: left }, { status: 429, headers: { ...common, "Retry-After": String(left) } });
        }
        if (lock && lock.until && lock.until < now - 36e5) {
          await this.ctx.storage.delete(lockKey);
          lock = void 0;
        }
      } else {`);

const a3 = '      let attempt;\n';
if (!s.includes(a3)) done('anchor 3 not found (let attempt)');
s = s.replace(a3, '      let attempt, lockKey, lock;\n');

const a6 = `        if (count > 8) return error(429);`;
if (!s.includes(a6)) done('anchor 6 not found (count > 8)');
s = s.replace(a6, `        if (count > LOGIN_MAX_PER_MINUTE) return error(429);`);

const a4 = `      if (attempt && !value?.ok) await this.ctx.storage.put("login", attempt);`;
if (!s.includes(a4)) done('anchor 4 not found (storage.put login)');
s = s.replace(a4, `      if (attempt && !value?.ok) {
        await this.ctx.storage.put("login", attempt);
        const fails = ((lock && lock.fails) || 0) + 1;
        if (fails >= LOGIN_MAX_FAILS) await this.ctx.storage.put(lockKey, { fails: 0, until: Date.now() + LOGIN_LOCK_MS });
        else await this.ctx.storage.put(lockKey, { fails, until: 0 });
      }
      if (attempt && value?.ok) await this.ctx.storage.delete(lockKey);`);

const a5 = `      if (typed) {
        stored = makeHash_(pass);
      }`;
if (!s.includes(a5)) done('anchor 5 not found (api_userSave makeHash_)');
s = s.replace(a5, `      if (typed) {
        // v8.14: employees sign in with a 6-digit passcode. The owner account keeps a normal
        // password, and no stored secret changes shape - a passcode is hashed like any other.
        if (!targetIsSuper && !/^[0-9]{6}$/.test(pass)) throw new Error("Passcode must be exactly 6 digits");
        stored = makeHash_(pass);
      }`);

fs.writeFileSync(outP, s);
console.log('patched -> ' + outP);
console.log('bytes ' + Buffer.byteLength(s));
