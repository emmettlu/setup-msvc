// SPDX-License-Identifier: AGPL-3.0-only
const fs = require('node:fs');
const env = process.env;

// cl.exe and link.exe append these after command-line and response-file options.
// This also covers MSBuild and CMake invoking tools by absolute path.
function appendOption(key, option) {
  const flags = (env[key] || '').trim();
  if (flags.split(/\s+/).at(-1) !== option) {
    fs.appendFileSync(env.GITHUB_ENV, key + '=' + (flags ? flags + ' ' : '') + option + '\n');
  }
}
appendOption('_CL_', '/GF');
appendOption('_LINK_', '/DEBUG:NONE');
fs.appendFileSync(env.GITHUB_ENV, 'MSVC_RELEASE_NO_PDB=true\n');
