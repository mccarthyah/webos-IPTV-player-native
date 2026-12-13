#!/usr/bin/env node
'use strict';

// Regenerate the license materials shipped in the webOS IPK from package-lock.json
// and the installed npm package metadata. Repository-license fallbacks for packages
// that omit license files from their npm tarballs are kept in scripts/license-sources/.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const sources = path.join(__dirname, 'license-sources');
const target = path.join(root, 'webos');
const packageLicenseOut = path.join(target, 'licenses', 'npm');
const textChunks = [];
const inventory = [];

const sourceFiles = {
  nodable: ['repositories/nodable__val-parsers__LICENSE'],
  'react-native': ['repositories/react__react-native__LICENSE'],
  'react-native-debugger-frontend': ['upstream/react-native-devtools-frontend-LICENSE'],
  'ansi-fragments': [],
  appdirsjs: ['upstream/appdirsjs-LICENSE.md'],
  'emoji-regex': ['repositories/mathiasbynens__emoji-regex__LICENSE-MIT.txt'],
  'fb-dotslash': ['upstream/dotslash-LICENSE-MIT', 'repositories/facebook__dotslash__LICENSE-APACHE'],
  flow: ['repositories/facebook__flow__LICENSE'],
  hermes: ['repositories/facebook__hermes__LICENSE'],
  jsesc: ['repositories/mathiasbynens__jsesc__LICENSE-MIT.txt'],
  metro: ['repositories/react__metro__LICENSE'],
  react: ['repositories/facebook__react__LICENSE'],
  regenerate: ['repositories/mathiasbynens__regenerate__LICENSE-MIT.txt'],
  'regenerate-unicode-properties': ['repositories/mathiasbynens__regenerate-unicode-properties__LICENSE-MIT.txt'],
  'regexpu-core': ['repositories/mathiasbynens__regexpu-core__LICENSE-MIT.txt'],
  regjsgen: ['repositories/bnjmnt4n__regjsgen__LICENSE-MIT.txt'],
  'unicode-canonical-property-names-ecmascript': ['repositories/mathiasbynens__unicode-canonical-property-names-ecmascript__LICENSE-MIT.txt'],
  'unicode-match-property-ecmascript': ['repositories/mathiasbynens__unicode-match-property-ecmascript__LICENSE-MIT.txt'],
  'unicode-match-property-value-ecmascript': ['repositories/mathiasbynens__unicode-match-property-value-ecmascript__LICENSE-MIT.txt'],
  'unicode-property-aliases-ecmascript': ['repositories/mathiasbynens__unicode-property-aliases-ecmascript__LICENSE-MIT.txt'],
};

function packageRootFromLockKey(key) {
  return path.join(root, key);
}
function nameKey(name) {
  if (name === '@nodable/entities') return 'nodable';
  if (name.startsWith('@react-native/')) return name === '@react-native/debugger-frontend' ? 'react-native-debugger-frontend' : 'react-native';
  if (name.startsWith('metro')) return 'metro';
  if (name === 'ob1') return 'metro';
  if (name === 'flow-estree' || name === 'flow-parser') return 'flow';
  if (name === 'hermes-compiler') return 'hermes';
  if (name === 'react-devtools-core') return 'react';
  if (name.startsWith('unicode-')) return name;
  if (name.startsWith('regenerate')) return name;
  return name;
}
function licenseFiles(dir) {
  return fs.readdirSync(dir, {withFileTypes: true})
    .filter(entry => entry.isFile() && /^(license|licence|copying|notice)([._-]|$)/i.test(entry.name))
    .map(entry => entry.name)
    .sort();
}
function readSourceLicense(relative) {
  const file = path.join(sources, relative);
  if (!fs.existsSync(file)) throw new Error(`Missing fallback license source: ${file}`);
  return {name: path.basename(file), text: fs.readFileSync(file, 'utf8')};
}
function ansiFragmentsLicense() {
  const text = `MIT License\n\nCopyright (c) Paweł Trysła\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n`;
  return {name: 'MIT-license-from-npm-metadata.txt', text};
}
function packageDisplayName(lockKey, packageJson) {
  return packageJson.name || lockKey.slice('node_modules/'.length);
}
function repositoryUrl(repository) {
  const raw = typeof repository === 'string' ? repository : repository && repository.url;
  if (!raw) return '';
  return raw.replace(/^git\+ssh:\/\/git@/, 'https://')
    .replace(/^git\+/, '').replace(/^ssh:\/\/git@/, 'https://')
    .replace(/\.git$/, '');
}
function sourceLicensesFor(name) {
  const key = nameKey(name);
  if (key === 'ansi-fragments') return [ansiFragmentsLicense()];
  return (sourceFiles[key] || []).map(readSourceLicense);
}

fs.rmSync(packageLicenseOut, {recursive: true, force: true});
fs.mkdirSync(packageLicenseOut, {recursive: true});
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(target, 'LICENSE'));

const entries = Object.entries(lock.packages)
  .filter(([key]) => key.startsWith('node_modules/'))
  .sort(([a], [b]) => a.localeCompare(b));

for (const [lockKey, locked] of entries) {
  const dir = packageRootFromLockKey(lockKey);
  const packageJson = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const name = packageDisplayName(lockKey, packageJson);
  const version = locked.version || packageJson.version || 'unknown';
  const license = typeof locked.license === 'string' ? locked.license : (typeof packageJson.license === 'string' ? packageJson.license : 'UNDECLARED');
  const files = licenseFiles(dir);
  const unique = crypto.createHash('sha256').update(lockKey).digest('hex').slice(0, 8);
  const id = `${name.replaceAll('/', '__').replaceAll('@', '')}@${version}__${unique}`;
  const copied = [];
  const texts = [];

  if (files.length) {
    for (const fileName of files) {
      const sourcePath = path.join(dir, fileName);
      const outputName = `${id}__${fileName.replaceAll('/', '_')}`;
      fs.copyFileSync(sourcePath, path.join(packageLicenseOut, outputName));
      copied.push(`licenses/npm/${outputName}`);
      texts.push({name: fileName, text: fs.readFileSync(sourcePath, 'utf8')});
    }
  } else {
    const fallback = sourceLicensesFor(name);
    if (!fallback.length) throw new Error(`No license text or fallback for ${name}@${version} (${license})`);
    for (const item of fallback) {
      const outputName = `${id}__${item.name.replaceAll('/', '_')}`;
      fs.writeFileSync(path.join(packageLicenseOut, outputName), item.text);
      copied.push(`licenses/npm/${outputName}`);
      texts.push(item);
    }
  }

  const devClass = locked.dev ? 'dev' : locked.devOptional ? 'optional/dev-tool' : 'runtime/build';
  const registryUrl = `https://www.npmjs.com/package/${encodeURIComponent(name)}/v/${encodeURIComponent(version)}`;
  inventory.push({name, version, license, devClass, registryUrl, repository: repositoryUrl(packageJson.repository), copied});
  for (const item of texts) {
    textChunks.push(`\n${'='.repeat(88)}\n${name}@${version} — ${license} — ${item.name}\n${'='.repeat(88)}\n\n${item.text.trim()}\n`);
  }
}

// Include the full native runtime license and its own bundled C/C++ component notices.
const coreDir = path.join(root, 'node_modules', 'react-native-webos-core');
for (const fileName of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  const file = path.join(coreDir, fileName);
  if (!fs.existsSync(file)) throw new Error(`Required react-native-webos-core notice missing: ${fileName}`);
  textChunks.push(`\n${'='.repeat(88)}\nreact-native-webos-core@${pkg.dependencies['react-native-webos-core']} — ${fileName}\n${'='.repeat(88)}\n\n${fs.readFileSync(file, 'utf8').trim()}\n`);
}

const rows = inventory.map(item => `| [\`${item.name}\`](${item.registryUrl}) | ${item.version} | \`${item.license}\` | ${item.repository ? `[repo](${item.repository})` : '—'} | ${item.devClass} | ${item.copied.map(p => `\`${p}\``).join('<br>')} |`).join('\n');
const counts = inventory.reduce((acc, item) => { acc[item.license] = (acc[item.license] || 0) + 1; return acc; }, {});
const licenseSummary = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)).map(([name, count]) => `- \`${name}\`: ${count} package entries`).join('\n');
const markdown = `# Third-party notices\n\nThis file is shipped inside the webOS application package. The app's own license is in [LICENSE](LICENSE).\n\n## Application source\n\nThis native app is based on the \`native/\` implementation in [mccarthyah/webos-IPTV-player](https://github.com/mccarthyah/webos-IPTV-player/tree/5d9d0fda0e066a7a6fcd6a105645d25878b079c1/native), source commit \`5d9d0fda0e066a7a6fcd6a105645d25878b079c1\`. That project's package metadata declares MIT; this repo includes the MIT license text in [LICENSE](LICENSE).\n\n## Native runtime\n\n\`react-native-webos-core\` is MIT licensed. Its native runtime includes additional components; the package's complete notice and license text are reproduced in [THIRD_PARTY_LICENSES.txt](licenses/THIRD_PARTY_LICENSES.txt), together with the npm dependency license texts.\n\n## npm dependency inventory\n\nInventory generated from \`package-lock.json\` by \`npm run licenses\`. The license identifier is the one declared by the locked npm package metadata. Both runtime dependencies and build/test dependencies are included. Full package license/notice texts (or the source-repository license for npm archives that omit standalone text) are bundled in \`licenses/THIRD_PARTY_LICENSES.txt\`.\n\n${licenseSummary}\n\n| Package | Version | Declared license | Source | Lockfile class | Included notice text |\n| --- | --- | --- | --- | --- | --- |\n${rows}\n\n## License text bundle\n\nSee [licenses/THIRD_PARTY_LICENSES.txt](licenses/THIRD_PARTY_LICENSES.txt). Source-repository fallback texts are included for npm packages whose published archive omits a license file; the package's declared SPDX identifier remains listed above.\n`;
fs.writeFileSync(path.join(target, 'THIRD_PARTY_NOTICES.md'), markdown);
fs.writeFileSync(path.join(target, 'licenses', 'THIRD_PARTY_LICENSES.txt'), textChunks.join('\n'));
console.log(`Wrote notices for ${inventory.length} locked npm package entries.`);
