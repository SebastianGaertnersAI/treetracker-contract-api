const fs = require('fs');
const path = require('path');
exports.up = db => db.runSql(fs.readFileSync(path.join(__dirname, 'sqls', '20261207100000-contract-capture-allocation-up.sql'), 'utf8'));
exports.down = db => db.runSql(fs.readFileSync(path.join(__dirname, 'sqls', '20261207100000-contract-capture-allocation-down.sql'), 'utf8'));
exports._meta = { version: 1 };
