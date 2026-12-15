import { createRng } from '../games/durak/engine/rng.js';
import { GAMES } from './registry.js';
import type { Difficulty, GameModule, LoggedAction, Member, PublicRoom, Room, RoomSettings, SeatSlot } from './types.js';

export class RoomError extends Error {
  constructor(message: string, public code = 'bad_request') {
    super(message);
  }
}

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
export const CODE_LENGTH = 5;
export const MAX_MEMBERS = 16;
export const BOT_NAMES = ['Anya', 'Boris', 'Vera', 'Gleb', 'Dasha', 'Egor', 'Zoya', 'Ilya'];
export const DIFFICULTIES: Difficulty[] = ['easy', 'normal', 'hard'];
export const TURN_CHOICES = [0, 15, 30, 45, 60, 90];
/** A human who times out this many times in a row is marked away; bots play for them. */
export const STRIKES_TO_AWAY = 2;
export const MAX_NAME = 20;

export type Random = () => number;

export function randomCode(rand: Random): string {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += CODE_ALPHABET[Math.floor(rand() * CODE_ALPHABET.length)];
  return s;
}

export function normalizeCode(raw: string): string {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

export function isValidCode(code: string): boolean {
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c));
}

export function cleanName(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, MAX_NAME);
  if (!s) throw new RoomError('Please enter a name', 'name');
  return s;
}

function randomId(rand: Random, len: number): string {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += a[Math.floor(rand() * a.length)];
  return s;
}

export function moduleFor(room: Room): GameModule<any, any, any, any> {
  const m = GAMES[room.gameId];
  if (!m) throw new RoomError(`Unknown game ${room.gameId}`);
  return m;
}

// ------------------------------------------------------------------ create / join

export function createRoom(gameId: string, hostName: string, code: string, now: number, rand: Random): { room: Room; member: Member } {
  const mod = GAMES[gameId];
  if (!mod) throw new RoomError('Unknown game', 'unknown_game');
  const member: Member = { id: randomId(rand, 10), token: randomId(rand, 32), name: cleanName(hostName), joinedAt: now, lastSeen: now };
  const room: Room = {
    code,
    gameId,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    hostId: member.id,
    settings: { game: { ...mod.defaultSettings }, botDifficulty: 'normal', turnSeconds: 45 },
    members: [member],
    seats: [{ kind: 'human', memberId: member.id }],
    game: null,
    history: { games: 0, losses: {} },
  };
  // Start with one bot so "Start" works straight away; the host can remove it.
  addBot(room, member.id);
  return { room, member };
}

export function findMemberByToken(room: Room, token: string | undefined): Member | undefined {
  return token ? room.members.find((m) => m.token === token) : undefined;
}

/** Join (or rejoin with a token). New members take a free seat in the lobby, else spectate. */
export function joinRoom(room: Room, name: string, token: string | undefined, now: number, rand: Random): Member {
  const existing = findMemberByToken(room, token);
  if (existing) {
    existing.lastSeen = now;
    return existing;
  }
  const clean = cleanName(name);
  if (room.members.length >= MAX_MEMBERS) throw new RoomError('This room is full', 'full');
  const member: Member = { id: randomId(rand, 10), token: randomId(rand, 32), name: uniqueName(room, clean), joinedAt: now, lastSeen: now };
  room.members.push(member);
  if (!room.game) {
    const mod = moduleFor(room);
    if (room.seats.length < mod.maxPlayers) room.seats.push({ kind: 'human', memberId: member.id });
    else {
      // Replace a bot if there is one, so friends always get to play.
      const botIdx = room.seats.findIndex((s) => s.kind === 'bot');
      if (botIdx >= 0) room.seats[botIdx] = { kind: 'human', memberId: member.id };
    }
  }
  return member;
}

function uniqueName(room: Room, name: string): string {
  const taken = new Set([...room.members.map((m) => m.name.toLowerCase()), ...room.seats.flatMap((s) => (s.kind === 'bot' ? [s.name.toLowerCase()] : []))]);
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const n = `${name.slice(0, MAX_NAME - 3)} ${i}`;
    if (!taken.has(n.toLowerCase())) return n;
  }
}

export function leaveRoom(room: Room, memberId: string): void {
  const idx = room.members.findIndex((m) => m.id === memberId);
  if (idx < 0) return;
  room.members.splice(idx, 1);
  if (!room.game) room.seats = room.seats.filter((s) => !(s.kind === 'human' && s.memberId === memberId));
  else {
    // Mid-game: a bot plays the seat from now on.
    const seat = room.game.seats.findIndex((s) => s.kind === 'human' && s.memberId === memberId);
    if (seat >= 0) room.game.away[seat] = true;
  }
  if (room.hostId === memberId) {
    const next = room.members.find((m) => room.seats.some((s) => s.kind === 'human' && s.memberId === m.id)) ?? room.members[0];
    if (next) room.hostId = next.id;
  }
}

/** True when the host has not been seen for `windowMs` (closed the tab, lost signal for good). */
export function hostGone(room: Room, now: number, windowMs: number): boolean {
  const host = room.members.find((m) => m.id === room.hostId);
  return !host || now - host.lastSeen >= windowMs;
}

/**
 * Hand the host role to `memberId` if the host has gone quiet, so a lobby is never stuck without
 * anyone able to press Start. Players with a seat are preferred over spectators.
 */
export function claimHostIfGone(room: Room, memberId: string, now: number, windowMs: number): boolean {
  if (room.hostId === memberId || !hostGone(room, now, windowMs)) return false;
  const me = room.members.find((m) => m.id === memberId);
  if (!me) return false;
  const seated = (id: string) => room.seats.some((s) => s.kind === 'human' && s.memberId === id);
  const better = room.members.find((m) => m.id !== memberId && seated(m.id) && now - m.lastSeen < windowMs);
  if (!seated(memberId) && better) return false;
  room.hostId = memberId;
  return true;
}

// ------------------------------------------------------------------ lobby (host only)

function requireHost(room: Room, memberId: string) {
  if (room.hostId !== memberId) throw new RoomError('Only the host can do that', 'not_host');
}
function requireLobby(room: Room) {
  if (room.game) throw new RoomError('A game is in progress', 'in_game');
}

export function addBot(room: Room, memberId: string): void {
  requireHost(room, memberId);
  requireLobby(room);
  const mod = moduleFor(room);
  if (room.seats.length >= mod.maxPlayers) throw new RoomError('All seats are taken', 'full');
  const used = new Set(room.seats.flatMap((s) => (s.kind === 'bot' ? [s.name] : [])));
  const memberNames = new Set(room.members.map((m) => m.name));
  const name = BOT_NAMES.find((n) => !used.has(n) && !memberNames.has(n)) ?? `Bot ${room.seats.length + 1}`;
  room.seats.push({ kind: 'bot', name, difficulty: room.settings.botDifficulty });
}

export function removeSeat(room: Room, memberId: string, seat: number): void {
  requireHost(room, memberId);
  requireLobby(room);
  const s = room.seats[seat];
  if (!s) throw new RoomError('No such seat');
  if (s.kind === 'human' && s.memberId === room.hostId) throw new RoomError('The host cannot remove themselves');
  room.seats.splice(seat, 1); // a removed human stays in the room as a spectator
}

export function takeSeat(room: Room, memberId: string): void {
  requireLobby(room);
  if (room.seats.some((s) => s.kind === 'human' && s.memberId === memberId)) return;
  const mod = moduleFor(room);
  if (room.seats.length < mod.maxPlayers) room.seats.push({ kind: 'human', memberId });
  else {
    const botIdx = room.seats.findIndex((s) => s.kind === 'bot');
    if (botIdx < 0) throw new RoomError('All seats are taken', 'full');
    room.seats[botIdx] = { kind: 'human', memberId };
  }
}

export function updateSettings(room: Room, memberId: string, patch: Partial<RoomSettings>): void {
  requireHost(room, memberId);
  requireLobby(room);
  const mod = moduleFor(room);
  if (patch.game !== undefined) room.settings.game = mod.sanitizeSettings(patch.game, room.settings.game);
  if (patch.botDifficulty !== undefined) {
    if (!DIFFICULTIES.includes(patch.botDifficulty)) throw new RoomError('Bad difficulty');
    room.settings.botDifficulty = patch.botDifficulty;
    for (const s of room.seats) if (s.kind === 'bot') s.difficulty = patch.botDifficulty;
  }
  if (patch.turnSeconds !== undefined) {
    if (!TURN_CHOICES.includes(Number(patch.turnSeconds))) throw new RoomError('Bad turn timer');
    room.settings.turnSeconds = Number(patch.turnSeconds);
  }
}

// ------------------------------------------------------------------ game

export function startGame(room: Room, memberId: string, now: number, rand: Random): void {
  requireHost(room, memberId);
  requireLobby(room);
  const mod = moduleFor(room);
  // Drop seats of humans who have left.
  room.seats = room.seats.filter((s) => s.kind === 'bot' || room.members.some((m) => m.id === s.memberId));
  if (room.seats.length < mod.minPlayers) throw new RoomError(`Need at least ${mod.minPlayers} players`, 'not_enough');
  const names = room.seats.map((s) => (s.kind === 'bot' ? s.name : room.members.find((m) => m.id === s.memberId)!.name));
  room.game = {
    seed: Math.floor(rand() * 2 ** 31),
    seats: room.seats.map((s) => ({ ...s })),
    names,
    actions: [],
    startedAt: now,
    deadline: null,
    away: room.seats.map(() => false),
    strikes: room.seats.map(() => 0),
  };
  advance(room, now);
}

export function backToLobby(room: Room, memberId: string): void {
  requireHost(room, memberId);
  if (room.game && !moduleFor(room).isOver(replay(room).state)) throw new RoomError('The game is still running', 'in_game');
  room.game = null;
}

/** Replay the stored actions. `steps` holds every step from action index `from` on, for broadcasting. */
export function replay(room: Room, from = Number.POSITIVE_INFINITY) {
  const g = room.game;
  if (!g) throw new RoomError('No game running', 'no_game');
  const mod = moduleFor(room);
  let state = mod.newGame(g.names.map((name, i) => ({ name, bot: g.seats[i].kind === 'bot' })), room.settings.game, g.seed);
  let atFrom = from <= 0 ? state : undefined;
  const steps: { seat: number; action: unknown; auto: boolean; placed?: unknown; final: unknown }[] = [];
  g.actions.forEach((la, i) => {
    if (i < from) {
      state = mod.step(state, la.seat, la.action).final;
      if (i + 1 === from) atFrom = state;
    } else {
      const r = mod.step(state, la.seat, la.action);
      state = r.final;
      steps.push({ ...la, placed: r.placed, final: r.final });
    }
  });
  return { state, steps, atFrom };
}

function seatOf(room: Room, memberId: string): number {
  const g = room.game!;
  return g.seats.findIndex((s) => s.kind === 'human' && s.memberId === memberId);
}

function controlledByBot(room: Room, seat: number): boolean {
  const g = room.game!;
  return g.seats[seat].kind === 'bot' || g.away[seat];
}

function botDifficulty(room: Room, seat: number): Difficulty {
  const s = room.game!.seats[seat];
  return s.kind === 'bot' ? s.difficulty : 'normal';
}

/** A human acts. */
export function act(room: Room, memberId: string, action: unknown, now: number): void {
  const g = room.game;
  if (!g) throw new RoomError('No game running', 'no_game');
  const seat = seatOf(room, memberId);
  if (seat < 0) throw new RoomError('You are watching this game', 'spectator');
  const mod = moduleFor(room);
  const { state } = replay(room);
  if (mod.isOver(state)) throw new RoomError('The game is over', 'over');
  if (!mod.isLegal(state, seat, action)) throw new RoomError('That move is not allowed right now', 'illegal');
  mod.step(state, seat, action); // throws on malformed input
  g.actions.push({ seat, action, auto: false });
  g.away[seat] = false;
  g.strikes[seat] = 0;
  advance(room, now);
}

/**
 * Let bots (and away humans) play until a present human must act, then set the turn deadline.
 * Also enforces an expired deadline. Safe to call any time; does nothing if nothing is due.
 */
export function advance(room: Room, now: number): boolean {
  const g = room.game;
  if (!g) return false;
  const mod = moduleFor(room);
  let { state } = replay(room);
  let changed = false;
  for (let guard = 0; guard < 5000; guard++) {
    if (mod.isOver(state)) break;
    const actor = mod.nextActor(state);
    if (actor === null) break;
    let auto = controlledByBot(room, actor);
    if (!auto && g.deadline !== null && now >= g.deadline) {
      // Time is up: play this move for them. Repeated timeouts mark them away.
      auto = true;
      g.strikes[actor]++;
      if (g.strikes[actor] >= STRIKES_TO_AWAY) g.away[actor] = true;
    }
    if (!auto) break;
    const rng = createRng((g.seed ^ Math.imul(g.actions.length + 1, 2654435761)) >>> 0);
    const action = mod.botAction(state, actor, botDifficulty(room, actor), rng);
    if (action === null) break;
    state = mod.step(state, actor, action).final;
    g.actions.push({ seat: actor, action, auto: true });
    g.deadline = null;
    changed = true;
  }
  const over = mod.isOver(state);
  const actor = over ? null : mod.nextActor(state);
  const prevDeadline = g.deadline;
  if (actor === null || controlledByBot(room, actor) || room.settings.turnSeconds === 0) g.deadline = null;
  else if (g.deadline === null || changed) g.deadline = now + room.settings.turnSeconds * 1000;
  if (over && !g.recorded) recordResult(room, state);
  return changed || prevDeadline !== g.deadline;
}

function recordResult(room: Room, state: unknown) {
  const g = room.game!;
  const mod = moduleFor(room);
  g.recorded = true;
  room.history.games++;
  for (const seat of mod.losers(state)) {
    const name = g.names[seat];
    room.history.losses[name] = (room.history.losses[name] ?? 0) + 1;
  }
}

// ------------------------------------------------------------------ public projection

export function publicRoom(room: Room, online: Set<string>): PublicRoom {
  const seatOfMember = (id: string) => room.seats.findIndex((s) => s.kind === 'human' && s.memberId === id);
  return {
    code: room.code,
    gameId: room.gameId,
    rev: room.rev,
    hostId: room.hostId,
    settings: room.settings,
    members: room.members.map((m) => ({
      id: m.id,
      name: m.name,
      seat: seatOfMember(m.id) >= 0 ? seatOfMember(m.id) : null,
      host: m.id === room.hostId,
      online: online.has(m.id),
    })),
    seats: room.seats.map((s) =>
      s.kind === 'bot' ? { ...s } : { kind: 'human' as const, memberId: s.memberId, name: room.members.find((m) => m.id === s.memberId)?.name ?? 'Left' },
    ),
    inGame: !!room.game,
    history: room.history,
  };
}

export function gameSeatOf(room: Room, memberId: string): number | null {
  if (!room.game) return null;
  const s = seatOf(room, memberId);
  return s >= 0 ? s : null;
}

export type { LoggedAction, SeatSlot };
