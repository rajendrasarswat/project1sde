import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { createSocket } from '../lib/socket.js';
import { SocketYProvider } from '../lib/SocketYProvider.js';
import CollabEditor from '../components/CollabEditor.jsx';
import { Button, ErrorText, Input, LANGUAGE_LABELS, Logo, Modal, colorFor } from '../components/ui.jsx';

const STATUS_STYLE = {
  connected: 'bg-emerald-500',
  connecting: 'bg-amber-500',
  reconnecting: 'bg-amber-500',
  error: 'bg-rose-500',
};

function OutputPanel({ result, running, sharedBy }) {
  if (running) return <p className="text-slate-400">Running…</p>;
  if (!result) return <p className="text-slate-500">Run the code to see output here.</p>;
  const ok = result.status === 'Accepted';
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className={`rounded px-2 py-0.5 font-medium ${ok ? 'bg-emerald-900 text-emerald-300' : 'bg-rose-900 text-rose-300'}`}>
          {result.status}
        </span>
        {result.time != null && <span className="text-slate-400">{result.time}s</span>}
        {result.memoryKb != null && <span className="text-slate-400">{Math.round(result.memoryKb / 1024)} MB</span>}
        {sharedBy && <span className="text-slate-500">run by {sharedBy}</span>}
      </div>
      {[result.compileOutput, result.stdout, result.stderr].map(
        (text, i) =>
          text && (
            <pre key={i} className={`whitespace-pre-wrap break-words font-mono text-sm ${i === 1 ? 'text-slate-100' : 'text-rose-300'}`}>
              {text}
            </pre>
          ),
      )}
    </div>
  );
}

function Chat({ messages, onSend, me }) {
  const [text, setText] = useState('');
  const bottom = useRef(null);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  function submit(e) {
    e.preventDefault();
    if (!text.trim()) return;
    onSend(text);
    setText('');
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {messages.length === 0 && <p className="text-slate-500">No messages yet.</p>}
        {messages.map((m) => (
          <div key={m.id}>
            <span className="font-medium" style={{ color: colorFor(m.userId) }}>
              {m.userId === me ? 'You' : m.name}
            </span>
            <span className="ml-2 text-xs text-slate-500">
              {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
            <p className="whitespace-pre-wrap break-words text-slate-200">{m.text}</p>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form onSubmit={submit} className="border-t border-slate-800 p-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Message the room…"
          maxLength={1000}
          className="w-full rounded-md bg-slate-800 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-indigo-500"
        />
      </form>
    </div>
  );
}

function SettingsModal({ room, onClose, onUpdated }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');

  async function call(path, opts) {
    setError('');
    try {
      const { room: updated } = await api(path, opts);
      onUpdated(updated);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <Modal title="Room settings" onClose={onClose}>
      <div className="space-y-5">
        <label className="flex items-center justify-between text-sm">
          <span>Private room (only members can join)</span>
          <input
            type="checkbox"
            checked={room.visibility === 'private'}
            onChange={(e) =>
              call(`/rooms/${room.roomId}`, { method: 'PATCH', body: { visibility: e.target.checked ? 'private' : 'public' } })
            }
          />
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            call(`/rooms/${room.roomId}/members`, { method: 'POST', body: { email } }).then(() => setEmail(''));
          }}
          className="flex items-end gap-2"
        >
          <Input label="Add member by email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button variant="secondary">Add</Button>
        </form>
        <ul className="space-y-1 text-sm">
          {room.members.length === 0 && <li className="text-slate-500">No members added yet.</li>}
          {room.members.map((m) => (
            <li key={m.id} className="flex items-center justify-between rounded-md bg-slate-800/60 px-3 py-1.5">
              <span>{m.name} <span className="text-slate-500">{m.email}</span></span>
              <button
                className="text-xs text-rose-400 hover:text-rose-300"
                onClick={() => call(`/rooms/${room.roomId}/members/${m.id}`, { method: 'DELETE' })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <ErrorText>{error}</ErrorText>
      </div>
    </Modal>
  );
}

export default function RoomPage() {
  const { roomId } = useParams();
  const { user } = useAuth();
  const [room, setRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState('connecting');
  const [provider, setProvider] = useState(null);
  const [socket, setSocket] = useState(null);
  const [language, setLanguage] = useState('javascript');
  const [peers, setPeers] = useState([]);
  const [stdin, setStdin] = useState('');
  const [result, setResult] = useState(null);
  const [sharedBy, setSharedBy] = useState(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [tab, setTab] = useState('output');
  const [showSettings, setShowSettings] = useState(false);
  const [copied, setCopied] = useState(false);

  const isOwner = room?.owner?.id === user.id;
  const me = useMemo(() => ({ name: user.name, color: colorFor(user.id), colorLight: `${colorFor(user.id)}33` }), [user]);

  // 1. Room metadata + chat history over REST.
  useEffect(() => {
    api(`/rooms/${roomId}`)
      .then((d) => {
        setRoom(d.room);
        setLanguage(d.room.language);
        setMessages(d.messages);
      })
      .catch((e) => setLoadError(e.status === 404 ? 'This room does not exist.' : e.message));
  }, [roomId]);

  // 2. Live connection: socket + Yjs provider.
  useEffect(() => {
    if (!room) return undefined;
    const s = createSocket();
    const p = new SocketYProvider(s, roomId, {
      onStatus: setStatus,
      onJoinError: setLoadError,
      onJoined: (res) => res.language && setLanguage(res.language),
    });
    p.awareness.setLocalStateField('user', me);

    const refreshPeers = () => {
      const list = [];
      p.awareness.getStates().forEach((state, clientId) => {
        if (state.user) list.push({ clientId, ...state.user, self: clientId === p.doc.clientID });
      });
      setPeers(list);
    };
    p.awareness.on('change', refreshPeers);
    refreshPeers();

    s.on('chat:message', ({ message }) => setMessages((m) => [...m.slice(-199), message]));
    s.on('room:language', ({ language: lang }) => setLanguage(lang));
    s.on('run:result', ({ result: r, by }) => {
      setResult(r);
      setSharedBy(by);
      setTab('output');
    });

    setSocket(s);
    setProvider(p);
    return () => {
      p.destroy();
      s.disconnect();
      setProvider(null);
      setSocket(null);
    };
    // Reconnect only when the room changes, not when its settings do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.roomId, roomId, me]);

  const changeLanguage = (lang) => {
    setLanguage(lang);
    socket?.emit('room:language', { roomId, language: lang });
  };

  const run = useCallback(async () => {
    if (!provider || running) return;
    setRunning(true);
    setRunError('');
    setTab('output');
    try {
      const { result: r } = await api('/execute', {
        method: 'POST',
        body: { language, code: provider.doc.getText('code').toString(), stdin },
      });
      setResult(r);
      setSharedBy(null);
      socket?.emit('run:result', { roomId, result: r });
    } catch (err) {
      setRunError(err.message);
    } finally {
      setRunning(false);
    }
  }, [provider, running, language, stdin, socket, roomId]);

  const copyLink = async () => {
    await navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (loadError) {
    return (
      <div className="grid h-full place-items-center px-4 text-center">
        <div>
          <p className="mb-4 text-lg">{loadError}</p>
          <Link to="/" className="text-indigo-400 hover:underline">Back to your rooms</Link>
        </div>
      </div>
    );
  }
  if (!room) return <div className="grid h-full place-items-center text-slate-400">Loading room…</div>;

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-800 px-4 py-2">
        <Link to="/"><Logo /></Link>
        <span className="text-slate-600">/</span>
        <h1 className="max-w-xs truncate font-medium">{room.name}</h1>
        <span className="flex items-center gap-1.5 text-xs text-slate-400">
          <span className={`h-2 w-2 rounded-full ${STATUS_STYLE[status]}`} />
          {status}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <div className="mr-2 flex -space-x-2">
            {peers.map((p) => (
              <span
                key={p.clientId}
                title={p.self ? `${p.name} (you)` : p.name}
                className="grid h-7 w-7 place-items-center rounded-full border-2 border-slate-950 text-xs font-semibold text-slate-950"
                style={{ background: p.color }}
              >
                {p.name?.[0]?.toUpperCase()}
              </span>
            ))}
          </div>
          <select
            value={language}
            onChange={(e) => changeLanguage(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm"
          >
            {Object.entries(LANGUAGE_LABELS).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
          <Button variant="secondary" onClick={copyLink}>{copied ? 'Copied!' : 'Share'}</Button>
          {isOwner && <Button variant="secondary" onClick={() => setShowSettings(true)}>Settings</Button>}
          <Button onClick={run} disabled={running || status !== 'connected'}>▶ Run</Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <main className="min-h-[50vh] min-w-0 flex-1 lg:min-h-0">
          {provider && <CollabEditor provider={provider} language={language} onRun={run} />}
        </main>

        <aside className="flex h-[45vh] flex-col border-t border-slate-800 lg:h-auto lg:w-96 lg:border-l lg:border-t-0">
          <div className="flex border-b border-slate-800 text-sm">
            {['output', 'input', 'chat'].map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`flex-1 py-2 capitalize ${tab === t ? 'border-b-2 border-indigo-500 text-white' : 'text-slate-400'}`}
              >
                {t}
                {t === 'chat' && messages.length > 0 && <span className="ml-1 text-xs text-slate-500">({messages.length})</span>}
              </button>
            ))}
          </div>
          {tab === 'output' && (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
              <ErrorText>{runError}</ErrorText>
              <OutputPanel result={result} running={running} sharedBy={sharedBy} />
            </div>
          )}
          {tab === 'input' && (
            <textarea
              value={stdin}
              onChange={(e) => setStdin(e.target.value)}
              placeholder="Standard input (stdin) for your program"
              className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-sm outline-none"
            />
          )}
          {tab === 'chat' && (
            <Chat messages={messages} me={user.id} onSend={(text) => socket?.emit('chat:send', { roomId, text })} />
          )}
        </aside>
      </div>

      {showSettings && <SettingsModal room={room} onClose={() => setShowSettings(false)} onUpdated={setRoom} />}
    </div>
  );
}
