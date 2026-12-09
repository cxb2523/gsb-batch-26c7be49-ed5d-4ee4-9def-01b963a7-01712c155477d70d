import { GameAudio } from "./audio";
import { Ball } from "./ball";
import { buildBricks } from "./brick";
import type { GameColors } from "./colors";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "./constants";
import { Paddle } from "./paddle";
import { FALLBACK_LOGO_PATTERN } from "./pattern";
import type { GameState, GameStatus } from "./types";
import { UI } from "./ui";

export interface GameSessionOptions {
  colors: GameColors;
  pattern?: readonly string[];
  soundEnabled: boolean;
}

/**
 * The whole round lifecycle, independent of DOM and React.
 *
 * Status flow:
 *   ready --launch--> playing --pause--> paused --resume--> playing
 *   playing --(ball lost / board cleared)--> gameover | completed
 *   gameover | completed --restart--> ready --launch--> playing
 *
 * Every entry into a playing state resets the ball and the frame clock, and
 * every restart rebuilds the bricks, zeroes the score, clears held keys and
 * silences audio before the next round can begin.
 */
export class GameSession {
  readonly state: GameState;
  readonly ball: Ball;
  readonly paddle: Paddle;
  readonly audio: GameAudio;

  private readonly ui: UI;
  private pattern: readonly string[];
  private colors: GameColors;

  constructor({
    colors,
    pattern = FALLBACK_LOGO_PATTERN,
    soundEnabled,
  }: GameSessionOptions) {
    this.audio = new GameAudio(soundEnabled);
    this.state = { audio: this.audio, bricks: [], score: 0, status: "ready" };
    this.ball = new Ball(this.state);
    this.paddle = new Paddle();
    this.ui = new UI(this.state, colors);
    this.colors = colors;
    this.pattern = pattern;
    this.restart();
  }

  get status(): GameStatus {
    return this.state.status;
  }

  get score() {
    return this.state.score;
  }

  get brickCount() {
    return this.state.bricks.length;
  }

  setColors(colors: GameColors) {
    this.colors = colors;
    this.ui.setColors(colors);
  }

  setSoundEnabled(enabled: boolean) {
    this.audio.setEnabled(enabled);
  }

  /**
   * Adopts a resolved logo pattern. It only rewrites the board while the round
   * is still untouched, so an in-progress game is never replaced underneath the
   * player.
   */
  setPattern(pattern: readonly string[]) {
    this.pattern = pattern;
    if (this.state.status === "ready" && this.state.score === 0) {
      this.restart();
    }
  }

  /** Full reset into a fresh, unlaunched round. */
  restart() {
    this.audio.stopAll();
    this.paddle.clearKeys();
    this.state.score = 0;
    this.state.status = "ready";
    this.state.bricks = buildBricks(this.pattern);
    this.ball.reset();
  }

  launch() {
    if (this.state.status !== "ready") {
      return;
    }
    this.state.status = "playing";
    // Fresh random direction on every launch.
    this.ball.reset();
  }

  pause() {
    if (this.state.status !== "playing") {
      return;
    }
    this.state.status = "paused";
    this.paddle.clearKeys();
    this.audio.stopAll();
  }

  resume() {
    if (this.state.status !== "paused") {
      return;
    }
    this.state.status = "playing";
  }

  /**
   * The contextual primary action shared by click, tap and Space: launch,
   * pause, resume, or restart after a loss/clear. Pausing here is what gives
   * touch players (with no P key) a way to stop the round.
   */
  primary() {
    switch (this.state.status) {
      case "ready": {
        this.launch();
        break;
      }
      case "playing": {
        this.pause();
        break;
      }
      case "paused": {
        this.resume();
        break;
      }
      case "gameover":
      case "completed": {
        this.restart();
        this.launch();
        break;
      }
      default: {
        break;
      }
    }
  }

  togglePause() {
    if (this.state.status === "playing") {
      this.pause();
    } else if (this.state.status === "paused") {
      this.resume();
    }
  }

  /**
   * Advances the simulation by `frameScale` 60fps frames. Non-playing states
   * never mutate ball, paddle keys or score; only the pre-launch paddle may still
   * be repositioned.
   */
  update(frameScale: number) {
    if (this.state.status === "ready") {
      this.paddle.move(frameScale);
      return;
    }
    if (this.state.status !== "playing") {
      return;
    }

    this.audio.beginFrame();
    this.paddle.move(frameScale);
    this.ball.move(frameScale);
    this.ball.checkEdges();
    this.ball.checkPaddle(this.paddle);
    this.ball.checkBricks();
  }

  draw(context: CanvasRenderingContext2D, monoFont: string) {
    context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    if (this.state.status === "completed") {
      this.ui.showCompleted(context, monoFont);
      return;
    }

    this.paddle.show(context, this.colors);
    this.ball.show(context, this.colors);
    for (const brick of this.state.bricks) {
      brick.show(context, this.colors);
    }

    if (this.state.status === "paused") {
      this.ui.showPaused(context, monoFont);
    } else if (this.state.status === "gameover") {
      this.ui.showGameOver(context, monoFont);
    } else {
      this.ui.show(context, monoFont);
    }
  }

  dispose() {
    this.paddle.clearKeys();
    this.audio.dispose();
  }
}
