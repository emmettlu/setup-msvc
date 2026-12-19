const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { RUNNER_TEMP, VCToolsInstallDir, GITHUB_ENV, GITHUB_PATH } = process.env;
const root = path.join(RUNNER_TEMP, 'filtered-tools');
const x64 = path.join(root, 'x64');

function install(dir, name, target) {
  if (!fs.existsSync(target)) throw Error('Missing compiler tool: ' + target);
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, name + '.exe');
  fs.copyFileSync('flag-driver.exe', exe);
  fs.writeFileSync(exe + '.target', target, 'utf8');
}

for (const name of ['cl', 'link']) {
  install(x64, name, path.join(VCToolsInstallDir, 'bin', 'Hostx64', 'x64', name + '.exe'));
}
const vswhere = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
const vs = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], {encoding:'utf8'}).trim();
if (vs) {
  const version = fs.readFileSync(path.join(vs, 'VC/Auxiliary/Build/Microsoft.VCToolsVersion.default.txt'), 'utf8').trim();
  for (const name of ['cl', 'link']) {
    install(path.join(root, 'Win32'), name, path.join(vs, 'VC/Tools/MSVC', version, 'bin/Hostx64/x86', name + '.exe'));
  }
}
const llvm = path.join(process.env.ProgramFiles, 'LLVM', 'bin');
for (const name of ['clang', 'clang++']) {
  const target = path.join(llvm, name + '.exe');
  if (fs.existsSync(target)) install(x64, name, target);
}
fs.appendFileSync(GITHUB_PATH, x64 + '\n');
fs.appendFileSync(GITHUB_ENV, 'FILTERED_TOOLS=' + root + '\n');
