// Bootstrapper catalog and release-history matching adapted from k3DW/setup-msvc.
// Copyright 2025-2026 Braden Ganetsky. Distributed under the Boost Software License 1.0.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const catalog = require('./bootstrappers.json');

function knownRelease(request, releases) {
  if (Object.hasOwn(releases, request)) return request;
  if (request.split('.').length !== 2) return undefined;
  return Object.keys(releases).filter(v => v.startsWith(request + '.'))
    .sort((a, b) => Number(b.split('.')[2]) - Number(a.split('.')[2]))[0];
}

async function resolveRelease(request) {
  if (catalog[request]) return { version: request, url: catalog[request] };
  const [major] = request.split('.');
  const page = {16: '2019/history', 17: '2022/release-history', 18: '2026/release-history'}[major];
  const response = await fetch('https://learn.microsoft.com/en-us/visualstudio/releases/' + page);
  if (!response.ok) throw Error('Release history HTTP ' + response.status);
  const releases = {};
  for (const row of (await response.text()).split(/<tr\b/i)) {
    const version = row.match(/<td>\s*(\d+\.\d+\.\d+)(?:\s*\([^<]*\))?\s*<\/td>/i);
    const url = row.match(/href="(https:\/\/download\.visualstudio\.microsoft\.com\/[^"]*vs_buildtools\.exe)"/i);
    if (version && url) releases[version[1]] ??= url[1];
  }
  const selected = knownRelease(request, releases);
  if (!selected) throw Error('No Build Tools release found for ' + request);
  return { version: selected, url: releases[selected] };
}

const families = {
  142: { major: 16, versions: /^14\.2\d\.\d+$/, component: 'Microsoft.VisualStudio.ComponentGroup.VC.Tools.142.x86.x64' },
  143: { major: 17, versions: /^14\.[34]\d\.\d+$/, component: 'Microsoft.VisualStudio.Component.VC.14.44.17.14.x86.x64' },
  145: { major: 18, versions: /^14\.5\d\.\d+$/ }
};

function installedTools(root, family) {
  const dir = path.join(root, 'VC/Tools/MSVC');
  if (!fs.existsSync(dir)) return;
  return fs.readdirSync(dir)
    .filter(v => family.versions.test(v) && fs.existsSync(path.join(dir, v, 'bin/Hostx64/x64/cl.exe')))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
}

function installed(request, destination, family) {
  const locator = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio/Installer/vswhere.exe');
  if (!fs.existsSync(locator)) return;
  const args = ['-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-sort', '-format', 'json', '-utf8'];
  const instances = JSON.parse(execFileSync(locator, args, { encoding: 'utf8' }).replace(/^\uFEFF/, ''));
  return instances.find(i =>
    (request === 'auto' || i.catalog?.productDisplayVersion === request) &&
    (!destination || path.relative(destination, i.installationPath) === '') &&
    (!family || installedTools(i.installationPath, family))
  )?.installationPath;
}

function toolsetComponent(version) {
  const [major, minor] = version.split('.').map(Number);
  let toolsMinor;
  if (major === 18) toolsMinor = 50 + Math.floor(minor / 6);
  else if (major === 17) toolsMinor = 30 + minor;
  else toolsMinor = minor >= 10 ? 29 : 20 + Math.min(minor, 8);
  return `Microsoft.VisualStudio.Component.VC.14.${toolsMinor}.${major}.${minor}.x86.x64`;
}

async function install({ url, version }, destination, family) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-msvc-'));
  try {
    const exe = path.join(dir, 'vs_buildtools.exe');
    const response = await fetch(url);
    if (!response.ok) throw Error('Bootstrapper HTTP ' + response.status);
    await pipeline(response.body, fs.createWriteStream(exe));
    const args = ['--quiet', '--wait', '--norestart', '--noUpdateInstaller', '--installPath', destination,
      '--add', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64'];
    if (fs.existsSync(path.join(destination, 'VC/Auxiliary/Build/vcvars64.bat'))) args.unshift('modify');
    const major = version ? Number(version.split('.')[0]) : 18;
    if (family && family.major < major) args.push('--add', family.component);
    else if (version) args.push('--add', toolsetComponent(version));
    const result = spawnSync(exe, args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (![0, 3010].includes(result.status)) throw Error('Build Tools installer exited with ' + result.status);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function activate(root, tools) {
  const sdk = process.env.WindowsSDKVersion?.replace(/[\\/]+$/, '');
  const args = ['call "%MSVC_ACTIVATE%"', /^10\.0\.\d+\.\d+$/.test(sdk) ? sdk : '',
    tools ? '-vcvars_ver=' + tools : '', '>nul && set'];
  const env = { ...process.env, MSVC_ACTIVATE: path.join(root, 'VC/Auxiliary/Build/vcvars64.bat') };
  const result = execFileSync(process.env.ComSpec, ['/d', '/u', '/v:off', '/c', args.join(' ')],
    { env, encoding: 'utf16le', windowsVerbatimArguments: true });
  if (tools && !result.split(/\r?\n/).some(line => line.toLowerCase() === 'vctoolsversion=' + tools)) {
    throw Error('vcvars64 did not activate MSVC ' + tools);
  }
  const previous = new Map(Object.entries(process.env).map(([k, v]) => [k.toUpperCase(), v]));
  for (const line of result.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).toUpperCase();
    const value = line.slice(eq + 1);
    const toolchainKey = /^(PATH|INCLUDE|LIB|LIBPATH|PLATFORM|COMMANDPROMPTTYPE|DEVENVDIR|EXTENSIONSDKDIR|UCRTVERSION|UNIVERSALCRTSDKDIR|NETFXSDKDIR|FRAMEWORK[A-Z0-9_]*|VC[A-Z0-9_]*|VS[A-Z0-9_]*|WINDOWSSDK[A-Z0-9_]*)$/;
    if (!toolchainKey.test(key) || previous.get(key) === value) continue;
    if (key === 'PATH') {
      const old = new Set((previous.get(key) || '').toLowerCase().split(';'));
      const added = value.split(';').filter(p => p && !old.has(p.toLowerCase()));
      for (const p of added.reverse()) fs.appendFileSync(process.env.GITHUB_PATH, p + '\n');
    } else {
      fs.appendFileSync(process.env.GITHUB_ENV, key + '=' + value + '\n');
    }
  }
}

async function main() {
  if (process.platform !== 'win32') throw Error('A Windows runner is required');
  const request = process.env['INPUT_VS-VERSION'] || 'auto';
  if (request !== 'auto' && !/^(16|17|18)\.\d+(?:\.\d+)?$/.test(request)) throw Error('Invalid vs-version: ' + request);
  const toolset = (process.env.INPUT_PLATFORMTOOLSET || '').replace(/^v(?=\d)/i, '');
  if (toolset && !Object.hasOwn(families, toolset)) throw Error('Unsupported PlatformToolset: ' + toolset);
  const family = families[toolset];
  if (family && request !== 'auto' && Number(request.split('.')[0]) < family.major) {
    throw Error('v' + toolset + ' requires Visual Studio ' + family.major + ' or newer');
  }
  let root = installed(request, undefined, family);
  if (!root) {
    const release = request === 'auto' ? { url: 'https://aka.ms/vs/18/release/vs_buildtools.exe' }
      : await resolveRelease(request);
    root = release.version && release.version !== request && installed(release.version, undefined, family);
    if (!root) {
      root = path.resolve(process.env['INPUT_INSTALL-PATH'] || '../vs-install');
      console.log('Installing Build Tools in ' + root);
      await install(release, root, family);
      if (release.version && !installed(release.version, root)) throw Error('Installer did not provide VS ' + release.version);
    }
  }
  console.log('Activating MSVC from ' + root);
  const tools = family && installedTools(root, family);
  if (family && !tools) throw Error('No x64 compiler for v' + toolset + ' found in ' + root);
  activate(root, tools);
  if (family) {
    fs.appendFileSync(process.env.GITHUB_PATH, path.join(root, 'VC/Tools/MSVC', tools, 'bin/Hostx64/x64') + '\n');
    fs.appendFileSync(process.env.GITHUB_ENV, 'PlatformToolset=v' + toolset + '\n');
  }
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { knownRelease, resolveRelease };
