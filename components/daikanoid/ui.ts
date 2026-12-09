import type { GameColors } from "./colors";
import { CANVAS_HEIGHT, CANVAS_WIDTH, PADDLE_Y } from "./constants";
import type { GameState, GameStatus } from "./types";

const HINT_FONT_SIZE = 12;
const SCORE_FONT_SIZE = 16;
const OVERLAY_TITLE_SIZE = 64;
const OVERLAY_MESSAGE_SIZE = 13;
const OVERLAY_TITLE_Y = CANVAS_HEIGHT / 2 - 12;
const OVERLAY_MESSAGE_Y = CANVAS_HEIGHT / 2 + 42;
const OVERLAY_DIM_ALPHA = 0.82;

const STATUS_HINTS: Partial<Record<GameStatus, string>> = {
  paused: "CLICK OR PRESS SPACE TO RESUME",
  playing: "CLICK OR PRESS P TO PAUSE",
  ready: "CLICK OR PRESS SPACE TO LAUNCH",
};

const PLAY_AGAIN_MESSAGE = "PLAY AGAIN: CLICK, SPACE, OR R";

export class UI {
  private state: GameState;
  private colors: GameColors;

  constructor(state: GameState, colors: GameColors) {
    this.state = state;
    this.colors = colors;
  }

  setColors(colors: GameColors) {
    this.colors = colors;
  }

  show(context: CanvasRenderingContext2D, monoFont: string) {
    this.showScore(context, monoFont);
    this.showHint(context, monoFont);
  }

  showCompleted(context: CanvasRenderingContext2D, monoFont: string) {
    this.dim(context);
    this.showScore(context, monoFont);
    this.showTitle(context, monoFont, "404");
    this.showMessage(context, monoFont, PLAY_AGAIN_MESSAGE);
  }

  showGameOver(context: CanvasRenderingContext2D, monoFont: string) {
    this.dim(context);
    this.showScore(context, monoFont);
    this.showTitle(context, monoFont, "GAME OVER");
    this.showMessage(context, monoFont, PLAY_AGAIN_MESSAGE);
  }

  showPaused(context: CanvasRenderingContext2D, monoFont: string) {
    this.dim(context);
    this.showScore(context, monoFont);
    this.showTitle(context, monoFont, "PAUSED");
    this.showMessage(context, monoFont, STATUS_HINTS.paused ?? "");
  }

  /** Wash the board out so overlay copy stays legible over the brick pattern. */
  private dim(context: CanvasRenderingContext2D) {
    context.save();
    context.globalAlpha = OVERLAY_DIM_ALPHA;
    context.fillStyle = this.colors.background;
    context.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    context.restore();
  }

  private showHint(context: CanvasRenderingContext2D, monoFont: string) {
    const hint = STATUS_HINTS[this.state.status];
    if (!hint) {
      return;
    }

    context.fillStyle = this.colors.mutedForeground;
    context.font = `400 ${HINT_FONT_SIZE}px ${monoFont}`;
    context.textAlign = "center";
    context.textBaseline = "bottom";
    context.fillText(hint, CANVAS_WIDTH / 2, PADDLE_Y - 18);
  }

  private showTitle(
    context: CanvasRenderingContext2D,
    monoFont: string,
    title: string
  ) {
    context.fillStyle = this.colors.foreground;
    context.font = `500 ${OVERLAY_TITLE_SIZE}px ${monoFont}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(title, CANVAS_WIDTH / 2, OVERLAY_TITLE_Y);
  }

  private showMessage(
    context: CanvasRenderingContext2D,
    monoFont: string,
    message: string
  ) {
    if (!message) {
      return;
    }

    context.fillStyle = this.colors.mutedForeground;
    context.font = `400 ${OVERLAY_MESSAGE_SIZE}px ${monoFont}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(message, CANVAS_WIDTH / 2, OVERLAY_MESSAGE_Y);
  }

  private showScore(context: CanvasRenderingContext2D, monoFont: string) {
    context.fillStyle = this.colors.foreground;
    context.font = `400 ${SCORE_FONT_SIZE}px ${monoFont}`;
    context.textAlign = "right";
    context.textBaseline = "top";
    context.fillText(
      this.state.score.toString().padStart(3, "0"),
      CANVAS_WIDTH - 4,
      4
    );
  }
}
