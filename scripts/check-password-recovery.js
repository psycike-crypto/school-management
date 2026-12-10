const { spawnSync } = require('node:child_process');

const result = spawnSync(process.execPath,['--check','server/password-recovery.js'],{encoding:'utf8'});
if(result.status!==0){process.stderr.write(result.stderr);process.exit(result.status||1)}
console.log('Password recovery module syntax valid');
