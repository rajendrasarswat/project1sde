import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Button, ErrorText, Input, LANGUAGE_LABELS, Logo, Modal } from '../components/ui.jsx';

function timeAgo(date) {
  const s = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export default function Dashboard() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', language: 'javascript', visibility: 'public' });
  const [joinId, setJoinId] = useState('');

  useEffect(() => {
    api('/rooms')
      .then((d) => setRooms(d.rooms))
      .catch((e) => setError(e.message));
  }, []);

  async function createRoom(e) {
    e.preventDefault();
    try {
      const { room } = await api('/rooms', { method: 'POST', body: form });
      navigate(`/room/${room.roomId}`);
    } catch (err) {
      setError(err.message);
    }
  }

  function joinRoom(e) {
    e.preventDefault();
    // Accept either a bare room id or a full share link.
    const id = joinId.trim().split('/').filter(Boolean).pop();
    if (id) navigate(`/room/${id}`);
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-6">
      <header className="mb-10 flex items-center justify-between">
        <Logo className="text-xl" />
        <div className="flex items-center gap-3 text-sm text-slate-400">
          <span>{user.name}</span>
          <Button variant="ghost" onClick={logout}>Log out</Button>
        </div>
      </header>

      <div className="mb-8 grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="mb-1 font-semibold">Start a session</h2>
          <p className="mb-4 text-sm text-slate-400">Create a room and share the link with your pair.</p>
          <Button onClick={() => setCreating(true)}>+ New room</Button>
        </div>
        <form onSubmit={joinRoom} className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
          <h2 className="mb-1 font-semibold">Join a room</h2>
          <p className="mb-4 text-sm text-slate-400">Paste a room ID or share link.</p>
          <div className="flex gap-2">
            <Input placeholder="e.g. 7kq2m9xbtr" value={joinId} onChange={(e) => setJoinId(e.target.value)} />
            <Button variant="secondary">Join</Button>
          </div>
        </form>
      </div>

      <ErrorText>{error}</ErrorText>

      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-400">Your rooms</h2>
      {rooms === null ? (
        <p className="text-slate-500">Loading…</p>
      ) : rooms.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-slate-500">
          No rooms yet — create one to get started.
        </p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rooms.map((r) => (
            <li key={r.roomId}>
              <Link
                to={`/room/${r.roomId}`}
                className="block rounded-xl border border-slate-800 bg-slate-900/60 p-4 transition hover:border-indigo-500"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{r.name}</span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">{LANGUAGE_LABELS[r.language]}</span>
                </div>
                <div className="flex justify-between text-xs text-slate-500">
                  <span>{r.visibility === 'private' ? '🔒 Private' : 'Public link'}</span>
                  <span>edited {timeAgo(r.updatedAt)}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {creating && (
        <Modal title="New room" onClose={() => setCreating(false)}>
          <form onSubmit={createRoom} className="space-y-4">
            <Input
              label="Room name"
              autoFocus
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="Two Sum — mock interview"
            />
            <label className="block text-sm">
              <span className="mb-1 block text-slate-400">Language</span>
              <select
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2"
                value={form.language}
                onChange={(e) => setForm({ ...form, language: e.target.value })}
              >
                {Object.entries(LANGUAGE_LABELS).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                checked={form.visibility === 'private'}
                onChange={(e) => setForm({ ...form, visibility: e.target.checked ? 'private' : 'public' })}
              />
              Private — only people I add can join
            </label>
            <Button className="w-full">Create room</Button>
          </form>
        </Modal>
      )}
    </div>
  );
}
