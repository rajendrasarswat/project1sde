/**
 * Real-time sync load test.
 *
 * Opens N socket clients in one room; every client makes edits at a fixed rate and every other
 * client measures how long each edit takes to arrive (edit -> server -> peers).
 *
 * Usage (against a server you run, with the same JWT_ACCESS_SECRET):
 *   JWT_ACCESS_SECRET=... node scripts/loadtest.js --url http://localhost:4000 --room <publicRoomId> \
 *     --clients 20 --edits 50 --interval 100
 */
import { io } from 'socket.io-client';
import * as Y from 'yjs';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => (cur.startsWith('--') ? [...acc, [cur.slice(2), arr[i + 1]]] : acc), []),
);
const URL = args.url || 'http://localhost:4000';
const ROOM = args.room;
const CLIENTS = Number(args.clients || 20);
const EDITS = Number(args.edits || 50);
const INTERVAL = Number(args.interval || 100);
const SECRET = process.env.JWT_ACCESS_SECRET || 'dev-access-secret';

if (!ROOM) {
  console.error('Pass --room <roomId> (a public room that exists on the server)');
  process.exit(1);
}

const sent = new Map(); // marker -> send timestamp
const latencies = [];
const MARKER = /\[(\d+):(\d+)\]/g;

function makeClient(index) {
  const token = jwt.sign({ sub: randomBytes(12).toString('hex'), name: `bot-${index}` }, SECRET, { expiresIn: '15m' });
  const socket = io(URL, { auth: { token }, transports: ['websocket'], forceNew: true });
  const doc = new Y.Doc();
  const text = doc.getText('code');

  doc.on('update', (update, origin) => {
    if (origin !== 'remote') socket.emit('yjs:update', { roomId: ROOM, update });
  });
  socket.on('yjs:update', ({ update }) => Y.applyUpdate(doc, new Uint8Array(update), 'remote'));

  text.observe((event, tr) => {
    if (tr.origin !== 'remote') return;
    const now = performance.now();
    for (const d of event.delta) {
      if (typeof d.insert !== 'string') continue;
      for (const m of d.insert.matchAll(MARKER)) {
        if (Number(m[1]) === index) continue;
        const t = sent.get(m[0]);
        if (t !== undefined) latencies.push(now - t);
      }
    }
  });

  return new Promise((resolve, reject) => {
    socket.on('connect_error', reject);
    socket.emit('room:join', ROOM, (res) => {
      if (!res?.ok) return reject(new Error(res?.error || 'join failed'));
      Y.applyUpdate(doc, new Uint8Array(res.state), 'remote');
      resolve({ index, socket, doc, text });
    });
  });
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

async function main() {
  console.log(`Connecting ${CLIENTS} clients to room ${ROOM} at ${URL}...`);
  const clients = await Promise.all(Array.from({ length: CLIENTS }, (_, i) => makeClient(i)));
  const started = performance.now();

  await Promise.all(
    clients.map(
      (c) =>
        new Promise((resolve) => {
          let seq = 0;
          const timer = setInterval(() => {
            const marker = `[${c.index}:${seq}]`;
            sent.set(marker, performance.now());
            c.text.insert(c.text.length, marker);
            seq += 1;
            if (seq >= EDITS) {
              clearInterval(timer);
              resolve();
            }
          }, INTERVAL);
        }),
    ),
  );
  await new Promise((r) => setTimeout(r, 1500)); // let the last updates land

  const expected = CLIENTS * EDITS * (CLIENTS - 1);
  const sorted = latencies.sort((a, b) => a - b);
  const converged = clients.every((c) => c.text.toString() === clients[0].text.toString());
  const secs = (performance.now() - started) / 1000;
  console.log(`\nEdits sent: ${CLIENTS * EDITS} over ${secs.toFixed(1)}s (${((CLIENTS * EDITS) / secs).toFixed(0)} edits/s)`);
  console.log(`Deliveries: ${sorted.length}/${expected} (${((sorted.length / expected) * 100).toFixed(1)}%)`);
  console.log(
    `Latency ms  p50=${pct(sorted, 50).toFixed(1)}  p95=${pct(sorted, 95).toFixed(1)}  p99=${pct(sorted, 99).toFixed(1)}  max=${sorted.at(-1).toFixed(1)}`,
  );
  console.log(`All clients converged to identical text: ${converged}`);
  clients.forEach((c) => c.socket.disconnect());
  process.exit(converged ? 0 : 1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
