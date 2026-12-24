#!/usr/bin/env node
// check-dates.mjs <built worker bundle>
//
// The deploy gate for SUN Pulse. Point it at the built worker (the single .js that gets deployed to
// Cloudflare) before every deploy. It exits 1 and prints every hit when the bundle can put a date on
// the wrong day; exit 0 means it cannot.
//
// Why this gate exists
// --------------------
// The worker runs with TZ=UTC. Every sheet date cell is decoded into a Date that reads as Cairo
// wall-clock midnight (see runtime.js: date(n) and decode()), which is 22:00Z on the day BEFORE.
// So any local getter - and in a UTC process the local getters are also the UTC getters - is one
// day early. The one correct way for a sheet date to become a day is:
//     Utilities.formatDate(value, tz_(), "yyyy-MM-dd")
// and the one correct way for "today" is todayYmd_() / Utilities.formatDate(new Date(), tz_(), ...).
// In the browser there is no UTC process, but the device clock is just as foreign: a Cairo date read
// with a phone's own zone moves a day for anyone not on UTC+2.
//
// Usage:  node check-dates.mjs path/to/worker.js
//         node check-dates.mjs path/to/worker.js --list      (print the rules and exit)

import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: node check-dates.mjs <bundle.js> [--list]'); process.exit(2); }
const text = readFileSync(file, 'utf8');
const lines = text.split('\n');

const split = text.indexOf('\n// worker.js\n');
if (split < 0) {
  console.error('REFUSED: cannot find the client/server boundary ("// worker.js") in ' + file);
  process.exit(1);
}
const blocks = [
  { name: 'client', firstLine: 1, from: 0, text: text.slice(0, split) },
  { name: 'server', firstLine: lines.indexOf('// worker.js') + 1, from: split, text: text.slice(split) }
];

// ---------------------------------------------------------------------------
// What the gate refuses, in plain English. This is the whole list.
const RULES = [
  {
    id: 'server.utc-getter', where: 'server',
    what: 'a UTC getter (getUTCFullYear, getUTCDate, ...) or toISOString() in the server',
    why: 'The server runs in UTC and a sheet date is Cairo midnight, which is 22:00Z the day before, so every UTC getter on it names the previous day. This is the original bug.'
  },
  {
    id: 'server.local-getter', where: 'server',
    what: 'a local getter (getFullYear, getMonth, getDate, getDay, getHours, getMinutes) in the server',
    why: 'In a UTC process the local getters are the UTC getters, so the same one-day shift. Only the pure date helpers may use them, and only on a date they built from its own numbers.'
  },
  {
    id: 'server.date-from-string', where: 'server',
    what: 'a Date built from a yyyy-MM-dd string in the server',
    why: 'A date parsed from a string is midnight in the process zone (UTC); a sheet date is 22:00Z the day before. Comparing the two silently drops or repeats a day at the edges - that is how the 1st of the month fell out of its own month in the tally.'
  },
  {
    id: 'server.new-date-noarg', where: 'server',
    what: 'new Date() in the server, away from a tz_() format',
    why: 'The clock of a UTC process is not the clinic day. Asking what day it is must go through todayYmd_() or Utilities.formatDate(new Date(), tz_(), ...).'
  },
  {
    id: 'server.formatdate-tz', where: 'server',
    what: 'Utilities.formatDate without the Cairo zone as its second argument',
    why: 'The zone argument decides the day. A literal, a default or a script zone prints a different day from the one the rest of the app works in.'
  },
  {
    id: 'server.formatdate-pattern', where: 'server',
    what: 'a Utilities.formatDate pattern the worker runtime does not implement',
    why: 'The runtime shim only understands "yyyy-MM-dd", "yyyy-MM", "yyyy-MM-dd HH:mm" and "HH:mm". Anything else comes back as a mangled string, not an error.'
  },
  {
    id: 'client.utc-getter', where: 'client',
    what: 'a UTC getter or toISOString() in the browser code',
    why: 'toISOString on a local midnight moves the day back for every phone east of UTC, and Cairo is UTC+2, so it would always be wrong.'
  },
  {
    id: 'client.one-arg-date', where: 'client',
    what: 'new Date(<one string>) in the browser code, other than a "yyyy-MM-ddT00:00:00" local midnight',
    why: 'A one-argument Date is read with the device clock. A bare "yyyy-MM-dd" is read as UTC midnight (the day before, west of Greenwich) and an ISO stamp carries its own zone, so a phone in another timezone lands on the day before or after. Adding T00:00:00 makes the parse local, which keeps the day; the Z form is only for arithmetic that never looks at a clock.'
  },
  {
    id: 'client.locale-without-zone', where: 'client',
    what: 'a toLocale...String call with no explicit timeZone',
    why: 'Without a timeZone it uses the device zone, which is the same one-day shift in a different coat.'
  }
];

if (process.argv.includes('--list')) {
  console.log('check-dates refuses these, and why:\n');
  for (const r of RULES) {
    console.log('  ' + r.what);
    console.log('    ' + r.why + '\n');
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// The exceptions. Each one names the function and says why the pattern is safe there. Nothing else
// is excused: a new function that trips a rule has to be fixed, or added here with a reason that
// survives review.
const ALLOW = {
  'server.utc-getter': {
    bookingMonthKey_: 'turns a whole-day serial into a UTC date and reads it back in UTC, so no wall clock is involved'
  },
  'server.local-getter': {
    ymd_: 'prints a date built from its own year/month/day numbers (parseYmd_ or new Date(y,m,d)), never a cell',
    weekStartOf_: 'shifts a date built from its own numbers back to Saturday',
    saturdaysInMonth_: 'walks a month built from a yyyy-MM string, one day at a time',
    docNextDays_: 'adds whole days to a date built from a yyyy-MM-dd string',
    docMonthDays_: 'walks a month built from a yyyy-MM-dd string',
    docWeekday_: 'reads the weekday of a date built from a yyyy-MM-dd string',
    prepEval_: 'the weekday of the week start the form sent, parsed from a yyyy-MM-dd string',
    rosterBlockRow_: 'the weekday of the week start the page sent, parsed from a yyyy-MM-dd string',
    api_doctorRange: 'walks a range that starts at a yyyy-MM-dd string, adding whole days',
    api_empDash: 'new Date(y, mo, 0).getDate() is the length of a month from two numbers',
    shiftTomorrow_: 'adds one day to the clock, then formats it with tz_()',
    teamTomorrow_: 'adds one day to the clock, then formats it with tz_()'
  },
  'server.date-from-string': {
    docDaysBetween_: 'both sides are yyyy-MM-dd strings from the sheet; only the number of days between them is used',
    dutyNum_: 'a yyyy-MM-dd string read at UTC midnight and subtracted from the UTC epoch, so no zone and no clock is involved',
    date: 'this is the runtime shim that BUILDS the Cairo-midnight date from a sheet serial; it is the boundary itself'
  },
  'server.new-date-noarg': {
    todayYmd_: 'formats the clock with tz_() on the same line',
    nowText_: 'formats the clock with tz_() on the same line',
    shiftTomorrow_: 'adds one day, then formats with tz_()',
    teamTomorrow_: 'adds one day, then formats with tz_()',
    api_pulseGet: 'formats the clock with tz_() on the same line',
    api_empDash: 'formats the clock with tz_() on the same line',
    api_bootstrap: 'formats the clock with tz_() on the same line',
    api_dashboardPage: 'formats the clock with tz_() on the same line',
    api_kpiPage: 'formats the clock with tz_() on the same line',
    api_callsMonth: 'formats the clock with tz_() on the same line',
    api_kpiWeeks: 'formats the clock with tz_() on the same line',
    api_kpiTop: 'formats the clock with tz_() on the same line',
    api_pulseSave: 'formats the clock with tz_() on the same line',
    setupWeekly: 'formats the clock with tz_() on the same line',
    notify_: 'formats the clock with tz_() on the same line',
    notifyMany_: 'formats the clock with tz_() on the same line',
    notifDoctorChange_: 'formats the clock with tz_() on the same line'
  },
  'client.one-arg-date': {
    docDayOf_: 'an ISO stamp is turned into its Cairo day with an explicit timeZone, not with the device clock',
    notifWhen_: 'last-resort read of a stamp whose shape is unknown, and only to label a notification, never for a day that drives data'
  },
  'client.locale-without-zone': {
    docDayOf_: 'the only toLocale call in the browser code, and it names Africa/Cairo'
  }
};

// ---------------------------------------------------------------------------
// Locating the function a hit sits in. The bundle is prettier-formatted, so a function header owns
// every line until the next header with a smaller indent. The OUTERMOST such header is what the
// allowlist is keyed on (api_monthly, not its inner inMonth).
for (const b of blocks) {
  b.lines = b.text.split('\n');
  b.offsets = [0];
  for (let i = 0; i < b.lines.length; i++) b.offsets.push(b.offsets[i] + b.lines[i].length + 1);
  b.headers = [];
  b.lines.forEach((line, i) => {
    const m = line.match(/^(\s*)(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/);
    if (m) b.headers.push({ line: i, indent: m[1].length, name: m[2] });
  });
}

function lineOf(block, index) {
  const off = block.offsets;
  let lo = 0, hi = off.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (off[mid] <= index) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

function enclosingFn(block, localLine) {
  const idx = localLine - 1;
  let limit = ((block.lines[idx] || '').match(/^\s*/)[0]).length;
  const chain = [];
  for (let i = block.headers.length - 1; i >= 0; i--) {
    const h = block.headers[i];
    if (h.line > idx) continue;
    if (h.indent < limit || h.line === idx) { chain.push(h.name); limit = h.indent; }
    if (limit === 0) break;
  }
  return chain.length ? chain : ['(top level)'];
}

function argList(str, openIndex) {
  let i = openIndex + 1, depth = 1, args = [''], inStr = null;
  for (; i < str.length && depth > 0; i++) {
    const c = str[i];
    if (inStr) {
      if (c === '\\') { args[args.length - 1] += c + str[++i]; continue; }
      if (c === inStr) inStr = null;
      args[args.length - 1] += c;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; args[args.length - 1] += c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) break; }
    if (c === ',' && depth === 1) { args.push(''); continue; }
    args[args.length - 1] += c;
  }
  return { args: args.map((a) => a.trim()), end: i };
}

const hits = [];
function record(block, ruleId, index, code) {
  const rule = RULES.filter((r) => r.id === ruleId)[0];
  const localLine = lineOf(block, index);
  const lineNo = localLine + block.firstLine - 1;
  const chain = enclosingFn(block, localLine);
  if (ALLOW[ruleId] && chain.some((fn) => ALLOW[ruleId][fn])) return;
  if (hits.some((h) => h.line === lineNo && h.rule === ruleId && h.code === code.trim())) return;
  hits.push({ rule: ruleId, what: rule.what, why: rule.why, fn: chain[0], line: lineNo, code: code.trim().slice(0, 150) });
}

for (const block of blocks) {
  const t = block.text;

  // 1. UTC getters / toISOString
  {
    const re = /\.getUTC[A-Za-z]+\(\)|\.toISOString\(\)/g;
    let m;
    while ((m = re.exec(t))) record(block, block.name === 'server' ? 'server.utc-getter' : 'client.utc-getter', m.index, t.slice(m.index - 60, m.index + 40));
  }

  // 2. local getters (server only: in the browser they read the date the browser built)
  if (block.name === 'server') {
    const re = /\.get(?:FullYear|Month|Date|Day|Hours|Minutes)\(\)/g;
    let m;
    while ((m = re.exec(t))) record(block, 'server.local-getter', m.index, t.slice(m.index - 70, m.index + 40));
  }

  // 3. every new Date(...) by arity
  {
    const re = /new Date\(/g;
    let m;
    while ((m = re.exec(t))) {
      const { args, end } = argList(t, m.index + m[0].length - 1);
      const raw = t.slice(m.index, end + 1);
      if (args.length === 0) {
        if (block.name !== 'server') continue;
        const lineStart = t.lastIndexOf('\n', m.index) + 1;
        const lineEnd = t.indexOf('\n', m.index);
        const line = t.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
        if (/Utilities\.formatDate\(/.test(line)) continue;
        record(block, 'server.new-date-noarg', m.index, line);
        continue;
      }
      if (args.length !== 1) continue;
      const a = args[0];
      if (!/['"]/.test(a)) continue;                      // built from numbers or a Date: fine
      if (block.name === 'client') {
        if (/T00:00:00Z?['"]$/.test(a)) continue;          // local midnight of that day (or UTC midnight used for zone-free maths): the day is kept
        record(block, 'client.one-arg-date', m.index, raw);
        continue;
      }
      record(block, 'server.date-from-string', m.index, raw);
    }
  }

  // 4. formatDate zone + pattern (server only)
  if (block.name === 'server') {
    const re = /Utilities\.formatDate\(/g;
    let m;
    while ((m = re.exec(t))) {
      const { args, end } = argList(t, m.index + m[0].length - 1);
      const call = t.slice(m.index, end + 1);
      const zone = (args[1] || '').trim();
      if (zone !== 'tz_()') {
        // a local variable bound from tz_() in the same function is the same zone
        const fn = enclosingFn(block, lineOf(block, m.index));
        const bound = new RegExp('(?:var\\s+)?' + zone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=\\s*tz_\\(\\)');
        if (!/^[A-Za-z0-9_$]+$/.test(zone) || !bound.test(t)) record(block, 'server.formatdate-tz', m.index, call);
      }
      const pattern = (args[2] || '').trim().replace(/^['"]|['"]$/g, '');
      if (!['yyyy-MM-dd', 'yyyy-MM', 'yyyy-MM-dd HH:mm', 'HH:mm'].includes(pattern)) {
        record(block, 'server.formatdate-pattern', m.index, call);
      }
    }
  }

  // 5. toLocale...String must name its zone (browser only)
  if (block.name === 'client') {
    const re = /\.toLocale(?:Date)?(?:Time)?String\(/g;
    let m;
    while ((m = re.exec(t))) {
      const { end } = argList(t, m.index + m[0].length - 1);
      const call = t.slice(m.index, end + 1);
      if (/timeZone\s*:/.test(call)) continue;
      record(block, 'client.locale-without-zone', m.index, call);
    }
  }
}

// ---------------------------------------------------------------------------
// Guards: the handful of functions that ARE the boundary must still exist and still format with
// tz_(). If one is renamed or "simplified", the gate says so instead of passing silently.
const GUARDS = [
  ['cellOut_', /Utilities\.formatDate\([^;]*tz_\(\)/],
  ['fmtCell_', /Utilities\.formatDate\([^;]*,\s*z[^,]*,\s*"yyyy-MM-dd"\)/],
  ['docChangeDate_', /Utilities\.formatDate\([^;]*tz_\(\)/],
  ['monthKey_', /Utilities\.formatDate\([^;]*tz_\(\)/],
  ['bookingMonthKey_', /Utilities\.formatDate\([^;]*tz_\(\)/],
  ['todayYmd_', /Utilities\.formatDate\([\s\S]{0,60}?tz_\(\)/]
];
for (const [fn, re] of GUARDS) {
  const at = text.indexOf('function ' + fn + '(');
  if (at < 0) {
    hits.push({ rule: 'guard.missing', what: 'the boundary function ' + fn + '() is gone', why: 'It is one of the few places that turns a sheet date into text. Without it the day comes from the runtime clock.', fn, line: 0, code: 'not found in the bundle' });
    continue;
  }
  const next = text.indexOf('\n    function ', at + 10);
  const body = text.slice(at, next < 0 ? at + 3000 : next);
  if (!re.test(body)) {
    hits.push({ rule: 'guard.no-formatdate', what: fn + '() no longer formats with tz_()', why: 'This function is the boundary that keeps a sheet date on its own day. It must call Utilities.formatDate(value, tz_(), ...).', fn, line: text.slice(0, at).split('\n').length, code: body.split('\n')[0].trim() });
  }
}

// ---------------------------------------------------------------------------
if (!hits.length) {
  console.log('OK  ' + file);
  console.log('    Every sheet date becomes text through Utilities.formatDate(..., tz_(), ...),');
  console.log('    every "today" is Cairo today, and no UTC getter, no toISOString and no');
  console.log('    device-clock parse touches a date.');
  process.exit(0);
}

hits.sort((a, b) => a.line - b.line);
console.error('REFUSED  ' + file);
console.error('  ' + hits.length + ' place(s) can put a date on the wrong day:\n');
for (const h of hits) {
  console.error('  line ' + h.line + '   ' + h.fn + '()');
  console.error('    ' + h.code);
  console.error('    refuses: ' + h.what);
  console.error('    why:     ' + h.why + '\n');
}
console.error('Nothing about a day may be read with a clock:');
console.error('  server   Utilities.formatDate(value, tz_(), "yyyy-MM-dd")  or the parseYmd_/ymd_ pair on strings');
console.error('  client   split a yyyy-MM-dd string into its numbers, or name Africa/Cairo on the conversion');
process.exit(1);
