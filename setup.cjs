/* SPDX-License-Identifier: AGPL-3.0-only */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const families = {
  142: { channel: '16/release', version: /^14\.29\.\d+$/ },
  143: { channel: '17/release', version: /^14\.44\.\d+$/ },
  145: { channel: '18/stable', version: /^14\.5\d\.\d+$/ }
};

function parseToolset(value, legacy) {
  if (legacy) throw Error('vs-version has been removed. Use version.');
  if (!value) throw Error('version is required (142, 143, or 145).');
  const id = value.replace(/^v/i, '');
  if (!Object.hasOwn(families, id)) throw Error('version must be 142, 143, or 145.');
  return id;
}

async function download(url, sha256) {
  const response = await fetch(url);
  if (!response.ok) throw Error('Download failed: HTTP ' + response.status + ' ' + url);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256 && createHash('sha256').update(bytes).digest('hex') !== sha256.toLowerCase()) {
    throw Error('Package checksum mismatch: ' + url);
  }
  return bytes;
}

function enabled(name) {
  const value = (process.env['INPUT_' + name] || 'false').toLowerCase();
  if (!['true', 'false'].includes(value)) throw Error(name + ' must be true or false.');
  return value === 'true';
}

function compilerPackages(packages, family, options = {}) {
  const find = id => packages.find(p => p.id.toLowerCase() === id.toLowerCase() &&
    (!p.language || p.language.toLowerCase() === 'en-us'));
  const alias = find('Microsoft.VisualCpp.Tools.HostX64.TargetX64');
  const suffix = 'Tools.HostX64.TargetX64.base';
  const base = Object.keys(alias?.dependencies || {}).find(id => id.endsWith(suffix));
  if (!base || !family.version.test(find(base)?.version)) throw Error('Unexpected stable compiler package');
  const prefix = base.slice(0, -suffix.length);
  const names = [suffix, 'Tools.HostX64.TargetX64.Res.base', 'CRT.Headers.base', 'CRT.x64.Desktop.base', 'CRT.x64.Store.base'];
  const variant = options.spectre ? '.Spectre.base' : '.base';
  if (options.spectre) names.push('CRT.x64.Desktop.spectre.base');
  if (options.atlmfc) {
    names.push('ATL.Headers.base', 'ATL.X64' + variant, 'MFC.Headers.base');
    for (const library of ['MFC.X64', 'MFC.MBCS.X64']) {
      names.push(library + variant, library + '.Debug' + variant);
    }
  }
  return names.map(name => {
    const payload = find(prefix + name)?.payloads?.[0];
    if (!payload?.sha256 || !payload.url) throw Error('Missing package: ' + prefix + name);
    return payload;
  });
}

function toolsDirectory(root, family) {
  const dir = path.join(root, 'VC', 'Tools', 'MSVC');
  const versions = fs.readdirSync(dir).filter(v => family.version.test(v));
  if (versions.length !== 1) throw Error('Unexpected compiler directory in ' + dir);
  const tools = path.join(dir, versions[0]);
  for (const file of ['bin/Hostx64/x64/cl.exe', 'bin/Hostx64/x64/link.exe', 'include/vector', 'lib/x64/libcmt.lib', 'lib/x64/msvcrt.lib', 'lib/x64/delayimp.lib']) {
    if (!fs.existsSync(path.join(tools, file))) throw Error('Incomplete compiler: missing ' + file);
  }
  return tools;
}

async function provision(id, parent, options = {}) {
  const family = families[id];
  const channel = JSON.parse(await download('https://aka.ms/vs/' + family.channel + '/channel'));
  const manifest = channel.channelItems.find(i => i.id === 'Microsoft.VisualStudio.Manifests.VisualStudio')?.payloads[0];
  if (!/^[a-f0-9]{64}$/i.test(manifest?.sha256)) throw Error('Missing official package catalog');
  const features = ['atlmfc', 'spectre'].filter(key => options[key]);
  const root = path.join(parent, ['v' + id, manifest.sha256.slice(0, 16), 'crt2', ...features].join('-'));
  if (fs.existsSync(root)) return toolsDirectory(root, family);

  // The CDN can serve reserialized catalog JSON. Verify the build identity and each binary payload.
  const catalog = JSON.parse(await download(manifest.url));
  if (catalog.info.buildVersion !== channel.info.buildVersion) throw Error('Channel and package catalog disagree');
  const packages = compilerPackages(catalog.packages, family, options);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.install-'));
  try {
    const archives = packages.map((_, i) => path.join(stage, i + '.vsix'));
    const downloads = await Promise.allSettled(packages.map(async (p, i) =>
      Bun.write(archives[i], await download(p.url, p.sha256))));
    for (const result of downloads) if (result.status === 'rejected') throw result.reason;
    for (const archive of archives) {
      execFileSync('tar', ['-xf', archive, '-C', stage, '--strip-components', '1', 'Contents/VC/Tools/MSVC']);
      fs.unlinkSync(archive);
    }
    toolsDirectory(stage, family);
    try {
      fs.renameSync(stage, root);
    } catch (error) {
      if (!fs.existsSync(root)) throw error;
    }
    return toolsDirectory(root, family);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// Keep quoted paths intact and flatten YAML block strings before writing GITHUB_ENV.
function parameters(env) {
  const vars = {};
  for (const [key, input] of [['_CL_', env.INPUT_COMPILE_PARA], ['_LINK_', env.INPUT_LINK_PARA]]) {
    const flags = (input || '').replace(/[\r\n]+/g, ' ').trim();
    if (flags) vars[key] = [env[key], flags].filter(Boolean).join(' ');
  }
  return vars;
}

async function main() {
  const id = parseToolset(process.env.INPUT_VERSION, process.env.LEGACY_VS_VERSION);
  if (process.platform !== 'win32') throw Error('A Windows runner is required');
  const parent = path.resolve(process.env.INPUT_INSTALL_PATH || path.join(process.env.RUNNER_TEMP, 'setup-msvc'));
  const options = { atlmfc: enabled('ATLMFC'), spectre: enabled('SPECTRE') };
  const tools = await provision(id, parent, options);
  const includes = [path.join(tools, 'include')];
  const libs = [path.join(tools, 'lib/x64')];
  if (options.spectre) libs.unshift(path.join(tools, 'lib/spectre/x64'));
  if (options.atlmfc) {
    includes.unshift(path.join(tools, 'atlmfc/include'));
    libs.unshift(path.join(tools, options.spectre ? 'atlmfc/lib/spectre/x64' : 'atlmfc/lib/x64'));
  }
  const vars = {
    ...parameters(process.env),
    PlatformToolset: 'v' + id,
    VCToolsVersion: path.basename(tools),
    VCToolsInstallDir: tools + path.sep,
    INCLUDE: [...includes, process.env.INCLUDE].filter(Boolean).join(';'),
    LIB: [...libs, process.env.LIB].filter(Boolean).join(';')
  };
  const filter = /(?:^|\s)[/-]Os(?=\s|$)/.test(vars._CL_ || '');
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'filter=' + filter + '\n');
  console.log('Activating v' + id + ' from ' + tools);
  for (const [key, value] of Object.entries(vars)) fs.appendFileSync(process.env.GITHUB_ENV, key + '=' + value + '\n');
  fs.appendFileSync(process.env.GITHUB_PATH, path.join(tools, 'bin/Hostx64/x64') + '\n');
}
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { parameters, parseToolset, compilerPackages, families, provision };
