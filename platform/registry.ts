import { durakModule } from '../games/durak/module.js';
import type { GameModule } from './types.js';

/** Every game the server knows. Add new games here (and to web/catalog.ts for the front end). */
export const GAMES: Record<string, GameModule<any, any, any, any>> = {
  [durakModule.id]: durakModule,
};
