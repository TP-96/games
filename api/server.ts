// Vercel Function: the game server. Browsers connect with a WebSocket to /api/server.
// Rooms live in Redis (REDIS_URL from the Vercel Marketplace) so every function instance sees them.
import { createGameServer } from '../server/server.js';

const { server } = createGameServer();
export default server;
