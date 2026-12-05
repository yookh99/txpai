'use strict';
// 브라우저 체험판 빌드: dist-demo/ 에 index.html + demo.js + app.js 를 만든다.
// 실행: node demo/build.js   (devDependencies: esbuild, sql.js, buffer, js-sha256)
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.join(__dirname, '..');
const out = path.join(root, 'dist-demo');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out);
const shim = (n) => path.join(__dirname, 'shims', n);
esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'entry.js')], bundle: true, minify: !process.env.DEBUG, format: 'iife', platform: 'browser', target: 'es2020',
  outfile: path.join(out, 'demo.js'), legalComments: 'none',
  alias: { 'node:sqlite': shim('sqlite.js'), 'node:crypto': shim('crypto.js'), 'node:path': shim('path.js'), express: shim('express.js') },
  external: ['fs', 'path', 'crypto', 'node:fs', 'node:path', 'node:crypto'], // sql.js가 Node에서만 쓰는 모듈
  define: { __dirname: '"/"' },
  logLevel: 'warning',
});
fs.copyFileSync(path.join(root, 'public', 'app.js'), path.join(out, 'app.js'));
const css = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8') + fs.readFileSync(path.join(__dirname, 'demo.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8')
  .replace('<title>전자결재</title>', '<title>전자결재 체험판</title>')
  .replace('<link rel="stylesheet" href="/style.css">', `<style>\n${css}</style>`)
  .replace('<script src="/app.js"></script>', '<script src="demo.js"></script>\n<script src="app.js"></script>');
fs.writeFileSync(path.join(out, 'index.html'), html);
for (const f of fs.readdirSync(out)) console.log(`${f}\t${(fs.statSync(path.join(out, f)).size / 1024).toFixed(0)}KB`);
