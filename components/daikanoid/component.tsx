"use client";

import { useReducedMotion } from "motion/react";
import { useTheme } from "next-themes";
import { useEffect, useRef } from "react";

import { useSoundEnabled } from "@/hooks/use-sound-toggle";
import { cn } from "@/lib/utils";

import { loadColors } from "./colors";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "./constants";
import { loadLogoPattern } from "./logos";
import { FALLBACK_LOGO_PATTERN } from "./pattern";
import { GameSession } from "./session";
import type { GameStatus } from "./types";

const ACTION_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "Space",
  "KeyP",
  "KeyR",
]);
const isPlaySurface = (status: GameStatus) =>
  status === "ready" || status === "playing";

// Reduced-motion users keep the round playable but silently, matching the
// site's earlier preference handling.
const applySoundPreference = (
  session: GameSession | null,
  soundsOn: boolean,
  reduceMotion: boolean
) => {
  session?.setSoundEnabled(soundsOn && !reduceMotion);
};

export const Daikanoid = ({
  className,
  ...props
}: Omit<
  React.ComponentPropsWithRef<"canvas">,
  "children" | "height" | "width"
>) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shouldReduceMotion = useReducedMotion();
  const { resolvedTheme } = useTheme();
  const [soundEnabled] = useSoundEnabled();

  // Settings are mirrored into refs and consumed by one long-lived session.
  // Toggling them never tears the session down, so changing theme or sound can
  // never discard an in-progress round.
  const sessionRef = useRef<GameSession | null>(null);
  const soundEnabledRef = useRef(soundEnabled);
  const reduceMotionRef = useRef(Boolean(shouldReduceMotion));
  // Replaced by the session when it mounts; safely a no-op before that.
  const refreshColorsRef = useRef<() => void>(() => true);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
    reduceMotionRef.current = Boolean(shouldReduceMotion);
    applySoundPreference(
      sessionRef.current,
      soundEnabled,
      reduceMotionRef.current
    );
  }, [shouldReduceMotion, soundEnabled]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) {
      return;
    }

    // Keep the latest sound preference visible to the session the moment it is
    // created, without making the session depend on render order.
    const initialSoundEnabled =
      soundEnabledRef.current && !reduceMotionRef.current;
    const session = new GameSession({
      colors: loadColors(),
      pattern: FALLBACK_LOGO_PATTERN,
      soundEnabled: initialSoundEnabled,
    });
    sessionRef.current = session;

    let disposed = false;
    let animationFrame = 0;
    let previousTime = performance.now();
    let monoFont =
      getComputedStyle(document.body)
        .getPropertyValue("--font-goeist-mono")
        .trim() || "monospace";

    const restartRound = () => {
      session.restart();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!isPlaySurface(session.status)) {
        return;
      }
      session.paddle.moveTo(event.clientX, canvas.getBoundingClientRect());
    };

    const handlePointerDown = () => {
      canvas.focus();
      session.primary();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.activeElement !== canvas) {
        return;
      }

      const { code } = event;
      if (ACTION_KEYS.has(code)) {
        event.preventDefault();
      }
      if (event.repeat) {
        return;
      }

      if (code === "ArrowLeft" || code === "ArrowRight") {
        session.paddle.setKey(code, true);
        return;
      }
      if (code === "KeyR") {
        restartRound();
        return;
      }
      if (code === "KeyP") {
        session.togglePause();
        return;
      }
      if (code === "Space") {
        session.primary();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      session.paddle.setKey(event.code, false);
    };

    const handlePointerLeave = () => {
      session.paddle.clearKeys();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        session.pause();
      }
    };

    const tick = (time: number) => {
      if (disposed) {
        return;
      }

      const frameScale = Math.min((time - previousTime) / (1000 / 60), 2);
      previousTime = time;

      session.update(frameScale);
      session.draw(context, monoFont);
      animationFrame = requestAnimationFrame(tick);
    };

    const refreshTypography = () => {
      monoFont =
        getComputedStyle(document.body)
          .getPropertyValue("--font-goeist-mono")
          .trim() || "monospace";
      session.setColors(loadColors());
    };
    refreshColorsRef.current = refreshTypography;

    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointerleave", handlePointerLeave);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    animationFrame = requestAnimationFrame(tick);

    // Adopt the sampled logo once it is available. It only rewrites the board
    // while the round is untouched, so live play is never interrupted.
    const adoptLogoPattern = async () => {
      const pattern = await loadLogoPattern();
      if (!disposed) {
        session.setPattern(pattern);
      }
    };
    void adoptLogoPattern();

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointerleave", handlePointerLeave);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      session.dispose();
      sessionRef.current = null;
      refreshColorsRef.current = () => true;
    };
  }, []);

  // Theme changes are purely cosmetic: repaint with fresh CSS variables on the
  // next frame, without rebuilding the round.
  useEffect(() => {
    const frame = requestAnimationFrame(() => refreshColorsRef.current());
    return () => cancelAnimationFrame(frame);
  }, [resolvedTheme]);

  return (
    <canvas
      ref={canvasRef}
      width={CANVAS_WIDTH}
      height={CANVAS_HEIGHT}
      tabIndex={0}
      aria-label="Page not found. Interactive Breakout game built from the Shadcn Labs logo. Click or press Space to launch, pause, and restart, press R to reset, and use the pointer or arrow keys to move the paddle."
      className={cn(
        "aspect-4/3 h-auto w-full max-w-200 touch-none cursor-none ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
      {...props}
    />
  );
};
