# CodeSync — Real-time Collaborative Code Editor

A Google-Docs-style code editor for pair programming and mock interviews. Several people edit the same file at once, see each other's cursors, chat, and run the code in C++, Python, JavaScript or Java.

**Stack:** MongoDB · Express 5 · React 19 · Node.js · Socket.io · Yjs (CRDT) · Redis · CodeMirror 6 · Tailwind CSS · Vitest · Docker · GitHub Actions

**Live demo:** https://codesync-2mj1.onrender.com (free tier: the first request after ~15 idle minutes takes about 50 s while the server wakes up)

## Features

- **Conflict-free live editing.** Edits merge through [Yjs](https://yjs.dev) CRDTs, so two people typing on the same line never overwrite each other. No locks, no "last write wins".
- **Live cursors and presence.** Each user's cursor and selection show in their own colour, with avatars of everyone in the room.
- **Run code in the browser.** Code runs in 4 languages through the Judge0 API. Stdin is supported, and the output is shared with the whole room.
- **Rooms and access control.** Rooms are public (anyone with the link) or private (owner plus invited members). Only the owner can change settings.
- **Room chat** with history stored in MongoDB.
- **Auth.** Short-lived JWT access tokens (15 min) plus rotating refresh tokens in httpOnly cookies. Logout revokes every refresh token the user holds.
- **Horizontally scalable.** The Socket.io Redis adapter connects multiple Node instances, and a test proves that edits sync across two servers.
- **Durable documents.** Room state is saved to MongoDB with a debounced write (one write per burst of typing), and every open document is flushed on shutdown.

## Architecture

```mermaid
flowchart LR
    subgraph Browser
      CM[CodeMirror 6] <--> YD[Y.Doc + Awareness]
      YD <--> P[SocketYProvider]
    end
    P <-- "WebSocket: CRDT updates, cursors, chat" --> S1[Node instance 1]
    P2[Other browsers] <--> S2[Node instance 2]
    S1 <-- "pub/sub (Socket.io Redis adapter)" --> R[(Redis)]
    S2 <--> R
    S1 -- "debounced snapshots" --> M[(MongoDB)]
    S2 --> M
    S1 -- "REST: auth, rooms, run" --> J[Judge0 API]
```

**How an edit travels:**
1. A keystroke changes the local `Y.Doc`, which produces a small binary update (a few bytes).
2. The update is sent over Socket.io. The server checks that the socket has joined that room, then applies the update to its in-memory copy of the doc.
3. The server broadcasts the update to the room. With Redis, sockets on *other* instances receive it too, and `serverSideEmit` updates the other instances' in-memory docs.
4. Every client applies the update. Because Yjs is a CRDT, the result is identical everywhere, whatever order updates arrive in.

**Joining late or reconnecting:** the server sends its full state. The client then sends a *state vector* asking peers for anything still missing, such as edits made while it was offline.

## Design decisions

| Decision | Why |
| --- | --- |
| **CRDT (Yjs) instead of operational transforms** | OT needs a central server to transform every operation in order. CRDTs merge in any order, which is what lets several server instances each hold a copy of the doc. |
| **Binary updates over Socket.io instead of `y-websocket`** | One socket carries editing, presence, chat and run results. It also reuses Socket.io auth middleware, rooms and the Redis adapter. |
| **Debounced persistence (2 s)** | Saving on every keystroke would mean hundreds of writes per minute per room. Debouncing gives one write per burst, and the doc is still saved when the last user leaves or the server shuts down. |
| **Access token in memory, refresh token in an httpOnly cookie** | JavaScript (and XSS) can't read the long-lived token. The short-lived one is never stored in `localStorage`. |
| **Redis-backed rate limiting of code runs** | Judge0 is a shared, rate-limited resource. Limits are counted in Redis (`INCR` + `EXPIRE NX`), so they hold across all instances. |
| **Injectable stores** | The socket layer depends on small `rooms` and `store` interfaces, so it is tested with in-memory fakes and runs without a database. |

## Performance

`server/scripts/loadtest.js` connects N bot clients to one room. Each bot types on a timer, and every other bot records how long each edit takes to reach it.

Measured on one machine (server and all bots on the same host):

| Clients in one room | Edits sent | Delivered | p50 | p95 | p99 | Converged |
| --- | --- | --- | --- | --- | --- | --- |
| 20 | 1,000 (150/s) | 19,000 / 19,000 | 4.5 ms | 15.7 ms | 34.8 ms | yes |
| 50 | 1,000 (160/s) | 49,000 / 49,000 | 47.7 ms | 137.9 ms | 213.0 ms | yes |

Run it yourself against a running server and a public room:

```bash
JWT_ACCESS_SECRET=<same as server> node server/scripts/loadtest.js \
  --url http://localhost:4000 --room <roomId> --clients 20 --edits 50 --interval 100
```

## Running locally

Requirements: Node 20+, MongoDB, and optionally Redis.

```bash
npm run install:all
cp server/.env.example server/.env        # set MONGO_URL (and REDIS_URL if you have it)
npm run dev:server                        # API + WebSockets on :4000
npm run dev:client                        # React app on :5173 (proxies /api and /socket.io)
```

Or run everything, including **two app instances sharing Redis**, with Docker:

```bash
docker compose up --build
# open http://localhost:4000 in one browser and http://localhost:4001 in another — same room, live sync
```

## Tests

```bash
npm test
```

- `realtime.test.js`: two Socket.io clients sync edits, late joiners get state, private rooms stay closed, outsiders can't inject edits, chat and language changes broadcast, and cursors are removed on disconnect.
- `cluster.test.js`: two server instances joined by Redis deliver edits to each other's clients and keep their in-memory docs in sync.
- `docManager.test.js`: concurrent loads are de-duplicated, saves are debounced, updates converge in any order, and rooms unload after the last user leaves.
- `services.test.js`: the rate limiter (in-memory, and Redis across two instances) and the Judge0 client.
- `api.test.js`: auth (register, login, refresh rotation, logout revocation), room permissions and code-run rate limiting. These need MongoDB, which CI provides.

GitHub Actions runs every test against real MongoDB and Redis containers, then builds the client.

## API

| Method | Route | Description |
| --- | --- | --- |
| POST | `/api/auth/register` · `/login` | Returns an access token and sets the refresh cookie |
| POST | `/api/auth/refresh` · `/logout` | Rotates or revokes the session |
| GET | `/api/rooms` | Rooms I own or am a member of |
| POST | `/api/rooms` | Create a room `{ name, language, visibility }` |
| GET / PATCH / DELETE | `/api/rooms/:roomId` | View (with chat history), update or delete (owner only) |
| POST / DELETE | `/api/rooms/:roomId/members[/:userId]` | Add a member by email, or remove one (owner only) |
| POST | `/api/execute` | Run `{ language, code, stdin }`, rate limited per user |

The Socket.io events are documented at the top of [`server/src/realtime/socket.js`](server/src/realtime/socket.js).

## Deploying (Render + MongoDB Atlas)

1. Create a free MongoDB Atlas cluster and copy its connection string.
2. Create a Redis: a Render Key Value or an Upstash database.
3. On Render choose **New → Blueprint** and pick this repo. `render.yaml` sets up the service. Paste `MONGO_URL` and `REDIS_URL` when asked.

## Project structure

```
server/
  src/
    app.js              Express app (REST + serves the built client)
    index.js            Boot: MongoDB, Redis adapter, Socket.io, graceful shutdown
    realtime/           Socket events, DocManager (Yjs docs in memory + persistence)
    routes/             auth, rooms, execute
    services/           JWT helpers, Judge0 client, rate limiter
    models/             User, Room, Message (Mongoose)
  tests/                Vitest + Supertest + socket.io-client
  scripts/loadtest.js   Sync latency benchmark
client/
  src/lib/SocketYProvider.js   Binds a Y.Doc to a room over Socket.io
  src/components/CollabEditor.jsx
  src/pages/                   Auth, Dashboard, Room
```
