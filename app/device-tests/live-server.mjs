// Serves a test live-update bundle to the TEST app on the phone (adb reverse tcp:54330 tcp:54330).
//   node device-tests/live-server.mjs <folder containing live/bundle.json>
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const dir = path.resolve(process.argv[2] ?? '.');
http.createServer((req, res) => {
  const f = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  console.log(new Date().toISOString().slice(11, 19), req.method, req.url);
  res.writeHead(200, { 'Content-Type': f.endsWith('.json') ? 'application/json' : 'application/zip', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
}).listen(54330, () => console.log('live test server on :54330 →', dir));
