import { useContext, useEffect } from 'react'
import { createScript } from '@xip/core'
import type { EntityId, ECSWorld } from '@xip/core'
import type { InputManager } from '@xip/input'
import type { RigidBodyComponent } from '@xip/physics'
import type { SpriteComponent } from '@xip/renderer'
import { EngineContext } from '@xip/context'
import { PlatformerMovement } from './platformerMovement'
import type { PlatformerInput, PlatformerMovementConfig } from './platformerMovement'

export interface PlatformerControllerOptions extends PlatformerMovementConfig {
  /** Gamepad index to read (default 0). Set to -1 to disable gamepad input. */
  gamepadIndex?: number
  /** Dead zone for gamepad analog stick axes (default 0.2). */
  gamepadDeadZone?: number
  bindings?: {
    left?: string | string[]
    right?: string | string[]
    jump?: string | string[]
  }
}

function normalizeKeys(val: string | string[] | undefined, defaults: string[]): string[] {
  if (!val) return defaults
  return Array.isArray(val) ? val : [val]
}

function anyDown(keys: string[], input: InputManager): boolean {
  for (let i = 0; i < keys.length; i++) {
    if (input.isDown(keys[i])) return true
  }
  return false
}

function anyPressed(keys: string[], input: InputManager): boolean {
  for (let i = 0; i < keys.length; i++) {
    if (input.isPressed(keys[i])) return true
  }
  return false
}

/**
 * Platformer character controller.
 *
 * All jump timing (coyote time, input buffering, jump budget/ground latch) and
 * acceleration/friction physics live in {@link PlatformerMovement}; this hook
 * only translates engine input into a per-tick {@link PlatformerInput} and
 * writes the result onto the entity's `RigidBody`.
 *
 * The update closure allocates nothing per tick: binding arrays and the input
 * snapshot are created once on mount, and the movement state is fully reset
 * when the component unmounts or remounts.
 */
export function usePlatformerController(entityId: EntityId, opts: PlatformerControllerOptions = {}): void {
  const engine = useContext(EngineContext)!

  const { gamepadIndex = 0, gamepadDeadZone = 0.2, bindings, ...movementConfig } = opts

  const leftKeys = normalizeKeys(bindings?.left, ['ArrowLeft', 'KeyA', 'a'])
  const rightKeys = normalizeKeys(bindings?.right, ['ArrowRight', 'KeyD', 'd'])
  const jumpKeys = normalizeKeys(bindings?.jump, ['Space', 'ArrowUp', 'KeyW', 'w'])

  useEffect(() => {
    const movement = new PlatformerMovement(movementConfig)
    // Reused every tick — the movement only reads it, so no per-frame object.
    const frameInput: PlatformerInput = { moveX: 0, jumpDown: false, jumpPressed: false }
    let prevGpJump = false

    const updateFn = (id: EntityId, world: ECSWorld, input: InputManager, dt: number) => {
      if (!world.hasEntity(id)) return
      const rb = world.getComponent<RigidBodyComponent>(id, 'RigidBody')
      if (!rb) return

      // ── Gather input (gamepad + keyboard) ───────────────────────────────
      const gp = gamepadIndex >= 0 ? (navigator.getGamepads?.()[gamepadIndex] ?? null) : null
      const gpAxis = gp?.axes[0] ?? 0
      const gpLeft = gpAxis < -gamepadDeadZone || (gp?.buttons[14]?.pressed ?? false)
      const gpRight = gpAxis > gamepadDeadZone || (gp?.buttons[15]?.pressed ?? false)
      const gpJump = gp?.buttons[0]?.pressed ?? false
      const gpJumpPressed = gpJump && !prevGpJump
      prevGpJump = gpJump

      const left = anyDown(leftKeys, input) || gpLeft
      const right = anyDown(rightKeys, input) || gpRight
      frameInput.moveX = left === right ? 0 : left ? -1 : 1
      frameInput.jumpDown = anyDown(jumpKeys, input) || gpJump
      // The movement latches this internally, so an edge spanning multiple
      // fixed steps still produces exactly one buffered press.
      frameInput.jumpPressed = anyPressed(jumpKeys, input) || gpJumpPressed

      // ── Run the state machine ───────────────────────────────────────────
      movement.tick(rb, frameInput, dt)

      // ── Presentation: face the travel direction ─────────────────────────
      const sprite = world.getComponent<SpriteComponent>(id, 'Sprite')
      if (sprite) {
        if (left) sprite.flipX = true
        if (right) sprite.flipX = false
      }
    }

    engine.ecs.addComponent(entityId, createScript(updateFn))
    return () => {
      // Deterministic teardown: a remount starts from zeroed jump/timer state.
      movement.reset()
      engine.ecs.removeComponent(entityId, 'Script')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
