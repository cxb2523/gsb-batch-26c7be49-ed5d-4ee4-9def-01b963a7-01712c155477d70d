import type { Brick } from "./brick";

export type GameStatus =
  | "ready"
  | "playing"
  | "paused"
  | "gameover"
  | "completed";

export type GameSoundKind = "bounce" | "break" | "end";

/**
 * Minimal audio surface consumed by the simulation. Keeping this an interface
 * lets the round logic be exercised (and stubbed) without any Web Audio.
 */
export interface GameAudioLike {
  beginFrame(): void;
  dispose(): void;
  play(kind: GameSoundKind): void;
  setEnabled(enabled: boolean): void;
  stopAll(): void;
}

export interface GameState {
  audio: GameAudioLike;
  bricks: Brick[];
  score: number;
  status: GameStatus;
}
