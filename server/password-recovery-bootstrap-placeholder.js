const app = require('./server/index');
const db = require('./db');
require('./password-recovery')({ app, db, requireAuth: null, requireRole: null, audit: null });
