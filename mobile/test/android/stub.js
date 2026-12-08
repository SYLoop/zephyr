// Starts test/ui/stub-server.js on a fixed port (PORT, default 8790) for `adb reverse`.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createStub } = require('../ui/stub-server');

const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'zephyr-stub-')); // the app is native: no web files to serve
createStub({ dist, port: Number(process.env.PORT || 8790) }).then((s) => console.log('stub on', s.host));
