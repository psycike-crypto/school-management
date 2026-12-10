const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const source = process.env.SCHOOL_DB_PATH || path.join(__dirname, '..', 'data', 'school.db');
const backupDir = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
if (!fs.existsSync(source)) throw new Error(`Database not found: ${source}`);
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g,'-');
const destination = path.join(backupDir, `school-${stamp}.sqlite3`);
const sourceDb = new Database(source, { readonly: true });
sourceDb.backup(destination).then(() => {
  sourceDb.close();
  fs.chmodSync(destination, 0o600);
  console.log(destination);
}).catch((error) => { sourceDb.close(); console.error(error); process.exitCode = 1; });
