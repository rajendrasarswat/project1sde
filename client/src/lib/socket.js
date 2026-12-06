import { io } from 'socket.io-client';
import { getAccessToken, refreshSession } from './api.js';

/**
 * Creates an authenticated Socket.io connection. If the access token has expired the server
 * rejects the handshake with "unauthorized"; we refresh the session once and reconnect.
 */
export function createSocket() {
  const socket = io({
    auth: (cb) => cb({ token: getAccessToken() }),
    transports: ['websocket', 'polling'],
  });

  let refreshedOnce = false;
  socket.on('connect', () => {
    refreshedOnce = false;
  });
  socket.on('connect_error', async (err) => {
    if (err.message !== 'unauthorized' || refreshedOnce) return;
    refreshedOnce = true;
    const session = await refreshSession();
    if (session) socket.connect();
  });

  return socket;
}
