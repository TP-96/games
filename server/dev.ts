// Local game server for `npm run dev` (Vite proxies /api/server here) and for self-hosting.
import { createGameServer } from './server.js';

const port = Number(process.env.PORT || 8787);
const { server } = createGameServer();
server.listen(port, () => console.log(`game server on ws://localhost:${port}`));
