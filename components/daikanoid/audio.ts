import {
  SOUND_BOUNCE_URL,
  SOUND_BREAK_URL,
  SOUND_GAME_OVER_URL,
  SOUND_VOLUME,
} from "./constants";
import type { GameAudioLike, GameSoundKind } from "./types";

const createSound = (source: string) => {
  const sound = new Audio(source);
  sound.preload = "auto";
  return sound;
};

const playSound = async (sound: HTMLAudioElement) => {
  sound.currentTime = 0;
  sound.volume = SOUND_VOLUME;

  try {
    await sound.play();
  } catch {
    // Browsers can block audio until the user has interacted with the page.
  }
};

/**
 * Owns the three short game sounds and their on/off state.
 *
 * The same audio elements are reused for the whole session, so repeated rounds
 * can never create additional players. `beginFrame` clears the per-frame
 * dedupe so a frame with several collisions still fires a single cue per kind,
 * and `stopAll` gives pause/restart/unmount a clean slate with no lingering
 * reverb. Tracks are created lazily so merely constructing a session never
 * touches the audio subsystem.
 */
export class GameAudio implements GameAudioLike {
  private enabled: boolean;
  private readonly playedThisFrame = new Set<GameSoundKind>();
  private tracks: Record<GameSoundKind, HTMLAudioElement> | null = null;

  constructor(enabled = false) {
    this.enabled = enabled;
  }

  setEnabled(enabled: boolean) {
    if (!enabled) {
      this.stopAll();
    }
    this.enabled = enabled;
  }

  beginFrame() {
    this.playedThisFrame.clear();
  }

  play(kind: GameSoundKind) {
    if (!this.enabled || this.playedThisFrame.has(kind)) {
      return;
    }
    this.playedThisFrame.add(kind);

    // Fire and forget: gameplay must never wait on audio.
    void playSound(this.getTracks()[kind]);
  }

  stopAll() {
    this.playedThisFrame.clear();
    if (!this.tracks) {
      return;
    }
    for (const sound of Object.values(this.tracks)) {
      sound.pause();
      sound.currentTime = 0;
    }
  }

  dispose() {
    this.stopAll();
    if (!this.tracks) {
      return;
    }
    for (const sound of Object.values(this.tracks)) {
      sound.removeAttribute("src");
      sound.load();
    }
    this.tracks = null;
  }

  private getTracks(): Record<GameSoundKind, HTMLAudioElement> {
    this.tracks ??= {
      bounce: createSound(SOUND_BOUNCE_URL),
      break: createSound(SOUND_BREAK_URL),
      // Shared round-end cue for both a lost ball and a cleared board.
      end: createSound(SOUND_GAME_OVER_URL),
    };
    return this.tracks;
  }
}
