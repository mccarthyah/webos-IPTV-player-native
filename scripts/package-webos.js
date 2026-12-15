#!/usr/bin/env node
'use strict';

const {spawnSync} = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'runtime', 'rnwebos-release');
const cli = path.join(root, 'node_modules', 'react-native', 'cli.js');
const env = {...process.env};

// Use the checked-in runtime rebuilt with the Magic Remote idle-hide patch unless an explicit
// release runtime override is supplied. This keeps ordinary `npm run package` builds fixed too.
env.RNW_RUNTIME_RELEASE ||= runtime;

const result = spawnSync(process.execPath, [cli, 'package-webos', '--release'], {
  cwd: root,
  env,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
