// SPDX-License-Identifier: AGPL-3.0-only
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const env = process.env;
const lines = text => text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const banned = new Set(lines(env.FORBIDDEN_DLLS).map(s => s.toLowerCase()));
const seen = new Set();

function verify(pattern, arch) {
  const matches = [...new Bun.Glob(pattern).scanSync({cwd: env.GITHUB_WORKSPACE, onlyFiles: true})];
  if (!matches.length) throw Error('Missing output: ' + pattern);
  for (const file of matches) {
    const key = arch + '/' + file.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const full = path.resolve(env.GITHUB_WORKSPACE, file);
    const dump = flag => execFileSync('dumpbin.exe', ['/nologo', flag, full], {encoding:'utf8', maxBuffer: 8388608});
    const machine = arch === 'x64' ? /8664 machine \(x64\)/i : /14C machine \(x86\)/i;
    const headers = dump('/headers');
    // POGO and reproducible-build entries do not carry CodeView symbols.
    if (/(?:^|\s)[/-]DEBUG:NONE(?=\s|$)/i.test(env.MSVC_LINK_PARA || '') && /Format:\s*(?:RSDS|NB10)\b|^\s*[0-9a-f]+\s+cv\s+/im.test(headers))
      throw Error('Unexpected CodeView record with /DEBUG:NONE: ' + file);
    if (!machine.test(headers)) throw Error('Expected ' + arch + ': ' + file);
    const deps = lines(dump('/dependents')).filter(s => /^[^\s]+\.dll$/i.test(s));
    console.log(arch, file, deps.join(', '));
    for (const dll of deps) {
      const debug = /^(?:msvcp|vcruntime|concrt|vcomp|mfc)\d+(?:_\d+)?u?d\.dll$|^ucrtbased\.dll$/i.test(dll);
      if (banned.has(dll.toLowerCase()) || (debug && env.ALLOW_DEBUG !== 'true'))
        throw Error(file + ' imports ' + dll);
    }
  }
}

if (!lines(env.FILES_X64).length) throw Error('Specify a required binary');
if (env.COMPILER_DRIVER !== 'none') {
  const driver = path.join(env.FILTERED_TOOLS, 'x64', env.COMPILER_DRIVER + '.exe');
  if (!fs.existsSync(driver + '.used')) throw Error('Unused compiler driver: ' + driver);
}
for (const pattern of lines(env.FILES_X64)) verify(pattern, 'x64');
for (const pattern of lines(env.FILES_X86)) verify(pattern, 'x86');
