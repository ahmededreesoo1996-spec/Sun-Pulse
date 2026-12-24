#!/usr/bin/env node
// sunpulse-onepage-patch.mjs <in-bundle.js> <out-bundle.js>
//
// v8.15 one-page login, Worker side only (LIVE since version 54 - do not apply again):
//   1. serve the app document at / whether or not there is a session
//   2. inject the session token in place of SUN_SESSION_PLACEHOLDER only for a valid session
//   3. delete the gate branch and the gate document (SP_GATE, spGateParts_, loginPage)
//
// /login, /rpc and /logout are not touched. The passcode auth patch is NOT part of this.
import fs from 'fs';

const [, , inP, outP] = process.argv;
if (!inP || !outP) { console.error('usage: sunpulse-onepage-patch.mjs <in.js> <out.js>'); process.exit(2); }
let s = fs.readFileSync(inP, 'utf8');
const fail = (m) => { console.error('FAIL: ' + m); process.exit(1); };
if (s.includes('// v8.15: one page')) fail('this bundle already carries the one-page patch');

const start = 'var SP_GATE = null;';
const end = '__name(loginPage, "loginPage");';
const i = s.indexOf(start), j = s.indexOf(end);
if (i < 0 || j < 0 || j < i) fail('gate document markers not found');
if (s.indexOf(start, i + 1) >= 0 || s.indexOf(end, j + 1) >= 0) fail('gate document markers appear more than once');
let k = j + end.length;
if (s[k] === '\n') k++;
const removed = s.slice(i, k).split('\n').length;
s = s.slice(0, i) + s.slice(k);

const gateBranch = '    if (url.pathname === "/" && req.method === "GET" && !active) return loginPage();\n';
if (!s.includes(gateBranch)) fail('the gate branch line was not found');
s = s.replace(gateBranch, '');

const inject = 'client_generated_default.replace("SUN_SESSION_PLACEHOLDER", () => active.sid)';
if (!s.includes(inject)) fail('the token injection expression was not found');
s = s.replace(inject, '(active ? ' + inject + ' : client_generated_default)');

const serveLine = 'if (url.pathname === "/" && req.method === "GET") return new Response(';
if (!s.includes(serveLine)) fail('the serve line was not found');
s = s.replace(serveLine, '// v8.15: one page - the app document is served at / with or without a session, and the\n    // token replaces the placeholder only for a valid session.\n    ' + serveLine);

if (s.includes('loginPage')) fail('loginPage is still referenced somewhere');
if (s.includes('SP_GATE')) fail('SP_GATE is still referenced somewhere');

fs.writeFileSync(outP, s);
console.log('gate document removed: ' + removed + ' lines');
console.log('one-page serving applied');
console.log('bytes ' + Buffer.byteLength(s));
