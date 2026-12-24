#!/usr/bin/env node
// sunpulse-splice-client.mjs <base-bundle.js> <client.html> <out.js>
//
// Replaces the client block inside a SUN Pulse worker bundle with a new client build.
// The bundle keeps the client HTML inside a template literal, so the client text must be
// escaped on the way in: backslash doubled, backtick escaped, </script> escaped, ${ escaped.
// Only the A-START..E-END span is replaced; everything before A and after E must already
// match the client (escaped), and the script refuses to write anything if it does not.
import fs from 'fs';

const [, , baseP, clientP, outP] = process.argv;
if (!baseP || !clientP || !outP) {
  console.error('usage: sunpulse-splice-client.mjs <base.js> <client.html> <out.js>');
  process.exit(2);
}
const B = fs.readFileSync(baseP, 'utf8').split('\n');
const C = fs.readFileSync(clientP, 'utf8').split('\n');
const esc = (s) => s
  .replace(/\\/g, '\\\\')
  .replace(/`/g, '\\`')
  .replace(/<\/script>/g, '<\\/script>')
  .replace(/\$\{/g, '\\${');

const fail = (msg) => { console.error('FAIL: ' + msg); process.exit(1); };

const idx = (lines, tag) => lines.reduce((a, l, i) => (l.includes('@@SP-' + tag) ? a.concat(i) : a), []);
for (const tag of ['A-START', 'A-END', 'B-START', 'B-END', 'C-START', 'C-END', 'D-START', 'D-END', 'E-START', 'E-END']) {
  const b = idx(B, tag), c = idx(C, tag);
  if (b.length !== 1) fail(`marker @@SP-${tag} appears ${b.length} times in the base bundle`);
  if (c.length !== 1) fail(`marker @@SP-${tag} appears ${c.length} times in the client file`);
}
const ba = idx(B, 'A-START')[0], be = idx(B, 'E-END')[0];
const ca = idx(C, 'A-START')[0], ce = idx(C, 'E-END')[0];

const headWant = esc(C.slice(0, ca).join('\n'));
const headHave = B.slice(Math.max(0, ba - ca), ba).join('\n');
if (!headHave.endsWith(headWant)) fail('client lines before @@SP-A-START do not match the base bundle once escaped - the client changed something outside the gate span, stop and look');
const tailC = C.slice(ce + 1);
const tailWant = esc(tailC.join('\n'));
const tailHave = B.slice(be + 1, be + 1 + tailC.length).join('\n');
if (tailHave !== tailWant) fail('client lines after @@SP-E-END do not match the base bundle once escaped - the client changed something outside the gate span, stop and look');

const out = B.slice(0, ba).concat(C.slice(ca, ce + 1).map(esc), B.slice(be + 1));
const text = out.join('\n');
fs.writeFileSync(outP, text);

const tags = [...new Set((text.match(/SCRIPT_BUILD = '[^']*'/g) || []))];
console.log('replaced base lines ' + (ba + 1) + '-' + (be + 1) + ' with client lines ' + (ca + 1) + '-' + (ce + 1));
console.log('head check: ok   tail check: ok');
console.log('out bytes ' + Buffer.byteLength(text) + '  lines ' + out.length);
console.log('SCRIPT_BUILD tags in out: ' + JSON.stringify(tags));
console.log('wrote ' + outP);
