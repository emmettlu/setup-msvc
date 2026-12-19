// Capture the arguments received by the child process in place of cl.exe.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { env } = process;
if (env.DRIVER_CHILD) {
  const [response, ...flags] = process.argv.slice(2);
  assert.deepEqual(flags, ['/Os', '-Os', '/Os', '/Ob2', '/DNAME=O2']);
  assert.equal(env.CL, '/Os /Oi');
  assert.equal(env._CL_, '-Os');
  assert.equal(response[0], '@');
  const text = fs.readFileSync(response.slice(1), env.DRIVER_CHILD);
  assert.equal(text, '\ufeff/Os -Os "/Os" /Os /Ot');
} else {
  const dir = fs.mkdtempSync(path.join(env.RUNNER_TEMP, 'driver test '));
  const exe = path.join(dir, 'probe.exe');
  fs.copyFileSync(path.join(env.FILTERED_TOOLS, 'x64', 'cl.exe'), exe);
  fs.writeFileSync(exe + '.target', process.execPath);
  const rsp = path.join(dir, 'flags file.rsp');
  for (const encoding of ['utf8', 'utf16le']) {
    const original = '\ufeff/O1 -O2 "/O3" /Os /Ot';
    fs.writeFileSync(rsp, original, encoding);
    execFileSync(exe, [__filename, '@' + rsp, '/O1', '-O2', '/O3', '/Ob2', '/DNAME=O2'], {
      stdio: 'inherit', env: {...env, DRIVER_CHILD: encoding, CL: '/O2 /Oi', _CL_: '-O3'}
    });
    assert.equal(fs.readFileSync(rsp, encoding), original);
  }
  fs.rmSync(dir, {recursive:true});
}
