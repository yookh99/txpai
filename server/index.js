'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('./app');

const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
const app = createApp({ dbFile: process.env.DB_FILE || path.join(dataDir, 'approval.db') });
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`전자결재 시제품: http://localhost:${port}  (예시 계정 비밀번호: pass1234)`));
