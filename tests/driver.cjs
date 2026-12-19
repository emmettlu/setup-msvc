// Inspect what the proxy actually passed to its child, including response files.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { env } = process;
const dir = fs.mkdtempSync(path.join(env.RUNNER_TEMP, 'driver test '));
const rsp = path.join(dir, 'flags file.rsp');
function run(name, args, overrides = {}) {
  const exe = path.join(dir, name + '.exe');
  fs.copyFileSync(path.join(env.FILTERED_TOOLS, 'x64', 'cl.exe'), exe);
  fs.writeFileSync(exe + '.target', path.resolve('capture.exe'));
  return execFileSync(exe, args, {encoding:'utf8', env: {
    ...env, CL:'', _CL_:'', LINK:'', _LINK_:'', ...overrides
  }}).trim().split(/\r?\n/).map(s => s.trim());
}
for (const encoding of ['utf8', 'utf16le']) {
  const source = '\ufeff/O1 -O2 "/O3" /Ox /Os /Ot /Z7 /Zi /ZI /GF- /Ob2 /DNAME=O2 /I"two words"';
  fs.writeFileSync(rsp, source, encoding);
  const result = run('cl', ['@'+rsp, '/arch:AVX2', '/MT', '/fp:fast', '/Gy-', '/GS', '/GL-', '/Gw-', '/GR', '/Oi-', 'a.cpp',
    '/link', '/DEBUG:FULL', '/INCREMENTAL', '/LTCG:INCREMENTAL', '/OPT:NOREF,NOICF,LBR', '/OUT:a.exe'], {
    MSVC_COMPILE_PARA:'/Os /GF /Os /arch:AVX512 /MD /fp:precise /Gy /GL /Gw /GR- /Oi',
    MSVC_LINK_PARA:'/DEBUG:NONE /LTCG /OPT:REF /OPT:ICF', CL:'/O2 /Iinc', _CL_:'/GS- /Ot',
    LINK:'/DEBUG /LIBPATH:one', _LINK_:'/OPT:NOICF'
  });
  const at = result.findIndex(s => s.startsWith('@'));
  assert.ok(at >= 0);
  const text = Buffer.from(result[at].slice(1),'hex').toString(encoding);
  assert.equal(text.replace(/\s+/g,' ').trim(), '/Ob2 /DNAME=O2 /I"two words"');
  result.splice(at,1);
  assert.deepEqual(result.map(s => s.replace(/= +/,'=')), [
    'CL=/Iinc','_CL_=/GS-','LINK=/LIBPATH:one','_LINK_=/DEBUG:NONE /LTCG /OPT:REF /OPT:ICF',
    '/GF','/Os','/arch:AVX512','/MD','/fp:precise','/Gy','/GL','/Gw','/GR-','/Oi','/GS','a.cpp',
    '/link','/OPT:LBR','/OUT:a.exe'
  ]);
  assert.equal(fs.readFileSync(rsp,encoding),source);
}
assert.deepEqual(run('link',['a.obj','-debug:full','/opt:noicf','/OPT:REF','/LIBPATH:a','/LIBPATH:b'],{
  MSVC_LINK_PARA:'/DEBUG:NONE /OPT:ICF'
}).slice(4),['a.obj','/OPT:REF','/LIBPATH:a','/LIBPATH:b','/DEBUG:NONE','/OPT:ICF']);
assert.deepEqual(run('cl',['/Zi','/O2','/MT','/I','a b','/D','X=1','/D','Y=2'],{
  MSVC_COMPILE_PARA:'',MSVC_LINK_PARA:''
}).slice(4),['/Zi','/O2','/MT','/I','a b','/D','X=1','/D','Y=2']);
fs.rmSync(dir, {recursive:true});
