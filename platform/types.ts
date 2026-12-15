/**
 * The contract every game on the site implements. The room system (codes, lobby, seats, bots,
 * turn timer, reconnects, hidden information) is generic and only talks to games through this.
 *
 * Rules code must be deterministic: given the same seed and the same action list, replaying
 * produces the same state. Rooms store only `seed + actions`, never the full state.
 */
export interface SeatDesc {
  name: string;
  bot: boolean;
}

export interface StepResult<S> {
  /** Intermediate state to show briefly (e.g. last card landing before the table clears). */
  placed?: S;
  final: S;
}

export interface GameModule<S = unknown, A = unknown, V = unknown, Settings = Record<string, unknown>> {
  id: string;
  title: string;
  minPlayers: number;
  maxPlayers: number;
  defaultSettings: Settings;
  /** Validate and clamp settings coming from a client. */
  sanitizeSettings(raw: unknown, base: Settings): Settings;
  newGame(seats: SeatDesc[], settings: Settings, seed: number): S;
  /** Throws if illegal. `seat` is the acting seat; the module must check the action belongs to it. */
  step(state: S, seat: number, action: A): StepResult<S>;
  isLegal(state: S, seat: number, action: A): boolean;
  /** Seat the game is waiting on, or null if over. Other seats may still act if legal. */
  nextActor(state: S): number | null;
  isOver(state: S): boolean;
  /** Seats that lost (for scoreboards). */
  losers(state: S): number[];
  botAction(state: S, seat: number, difficulty: string, rng: () => number): A | null;
  /** What `seat` may see. null = spectator. Must never leak hidden information. */
  view(state: S, seat: number | null): V;
}

export type Difficulty = 'easy' | 'normal' | 'hard';

export type SeatSlot =
  | { kind: 'human'; memberId: string }
  | { kind: 'bot'; name: string; difficulty: Difficulty };

export interface Member {
  id: string; // public
  token: string; // secret, proves identity on reconnect
  name: string;
  joinedAt: number;
  lastSeen: number;
}

export interface LoggedAction {
  seat: number;
  action: unknown;
  /** Played automatically (bot, or a timed-out / away human). */
  auto: boolean;
}

export interface RoomGame {
  seed: number;
  /** Seat layout frozen at start: names and who controls each seat. */
  seats: SeatSlot[];
  names: string[];
  actions: LoggedAction[];
  startedAt: number;
  /** Epoch ms when the waiting human seat will be auto-played, or null. */
  deadline: number | null;
  /** Seats whose humans timed out repeatedly or left; bots play for them until they act again. */
  away: boolean[];
  strikes: number[];
  /** The result has been added to the room history. */
  recorded?: boolean;
}

export interface RoomSettings {
  /** Game-specific options (variant etc.). */
  game: Record<string, unknown>;
  botDifficulty: Difficulty;
  /** Seconds a human has to act before a bot plays for them. 0 disables. */
  turnSeconds: number;
}

export interface Room {
  code: string;
  gameId: string;
  rev: number;
  createdAt: number;
  updatedAt: number;
  hostId: string;
  settings: RoomSettings;
  members: Member[];
  /** Lobby seating (order = turn order). */
  seats: SeatSlot[];
  game: RoomGame | null;
  /** Count of finished games and how often each name was the loser. */
  history: { games: number; losses: Record<string, number> };
}

// ------------------------------------------------------------------ wire protocol

export type ClientMsg =
  | { t: 'create'; gameId: string; name: string }
  | { t: 'join'; code: string; name: string; token?: string }
  | { t: 'act'; action: unknown }
  | { t: 'start' }
  | { t: 'settings'; settings: Partial<RoomSettings> }
  | { t: 'addBot' }
  | { t: 'removeSeat'; seat: number }
  | { t: 'takeSeat' }
  | { t: 'toLobby' }
  | { t: 'leave' }
  | { t: 'ping' };

export interface PublicMember {
  id: string;
  name: string;
  seat: number | null;
  host: boolean;
  online: boolean;
}

export interface PublicRoom {
  code: string;
  gameId: string;
  rev: number;
  hostId: string;
  settings: RoomSettings;
  members: PublicMember[];
  seats: ({ kind: 'human'; memberId: string; name: string } | { kind: 'bot'; name: string; difficulty: Difficulty })[];
  inGame: boolean;
  /** The seat of the receiving member in the running game (null = spectator). */
  history: Room['history'];
}

export interface WireStep<V> {
  seat: number;
  action: unknown;
  auto: boolean;
  placed?: V;
  final: V;
}

export type ServerMsg<V = unknown> =
  | { t: 'welcome'; code: string; token: string; memberId: string }
  | { t: 'room'; room: PublicRoom; you: string }
  | { t: 'sync'; gameKey: number; index: number; view: V; seat: number | null; deadline: number | null; away: boolean[] }
  | { t: 'steps'; gameKey: number; index: number; steps: WireStep<V>[]; deadline: number | null; away: boolean[] }
  | { t: 'error'; message: string; code?: string }
  | { t: 'pong'; now: number };
