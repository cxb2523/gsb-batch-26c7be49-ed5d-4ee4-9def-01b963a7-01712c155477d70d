// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { PlatformerMovement } from '../hooks/platformerMovement'
import type { PlatformerBody, PlatformerInput, PlatformerMovementConfig } from '../hooks/platformerMovement'

/**
 * Unit tests for the platformer movement state machine.
 *
 * These drive the real {@link PlatformerMovement} class (the same instance the
 * React hook uses) with a mock body and a reusable input snapshot, so every
 * jump-timing guarantee can be asserted without mounting React or the engine.
 */

const DT = 1 / 60

function createBody(onGround = true): PlatformerBody {
  return { vx: 0, vy: 0, onGround }
}

function makeInput(): PlatformerInput {
  return { moveX: 0, jumpDown: false, jumpPressed: false }
}

/** Press edge on this tick (key goes down and stays down). */
function press(input: PlatformerInput): PlatformerInput {
  input.jumpDown = true
  input.jumpPressed = true
  return input
}

/** Key remains held without a new edge. */
function hold(input: PlatformerInput): PlatformerInput {
  input.jumpDown = true
  input.jumpPressed = false
  return input
}

/** Key released. */
function release(input: PlatformerInput): PlatformerInput {
  input.jumpDown = false
  input.jumpPressed = false
  return input
}

/** No key activity. */
function idle(input: PlatformerInput): PlatformerInput {
  input.jumpDown = false
  input.jumpPressed = false
  return input
}

function movement(config: PlatformerMovementConfig = {}): PlatformerMovement {
  return new PlatformerMovement({ jumpCooldown: 0, ...config })
}

describe('PlatformerMovement — jump execution and budget', () => {
  it('jumps immediately on a grounded press', () => {
    const m = movement()
    const body = createBody(true)
    expect(m.tick(body, press(makeInput()), DT)).toBe(true)
    expect(body.vy).toBe(-500)
    expect(m.jumpsRemaining).toBe(0)
  })

  it('does nothing when jump is pressed without any jump available', () => {
    const m = movement({ maxJumps: 1, coyoteTime: 0 })
    const body = createBody(true)
    const input = makeInput()
    m.tick(body, idle(input), DT) // establish grounded state
    // Walk off the ledge without jumping: the ground jump is spent, leaving no
    // air budget and (with coyote disabled) no ground-jump grace either.
    body.onGround = false
    m.tick(body, idle(input), DT)
    expect(m.coyoteTimeRemaining).toBe(0)
    expect(m.jumpsRemaining).toBe(0)
    const vyBefore = body.vy
    expect(m.tick(body, press(input), DT)).toBe(false)
    expect(body.vy).toBe(vyBefore)
  })

  it('allows exactly maxJumps jumps and blocks every extra press', () => {
    const maxJumps = 2
    const m = movement({ maxJumps })
    const body = createBody(true)
    const input = makeInput()

    // Ground jump.
    expect(m.tick(body, press(input), DT)).toBe(true)
    expect(m.jumpsRemaining).toBe(1)

    // Become airborne (physics clears onGround after the jump).
    body.onGround = false
    release(input)
    m.tick(body, input, DT)

    // Air jump #1 (double jump).
    expect(m.tick(body, press(input), DT)).toBe(true)
    expect(m.jumpsRemaining).toBe(0)
    release(input)
    m.tick(body, input, DT)

    // Further presses, however rapid, are refused.
    for (let i = 0; i < 5; i++) {
      body.vy = -200
      expect(m.tick(body, press(input), DT)).toBe(false)
      expect(body.vy).toBe(-200)
      release(input)
      m.tick(body, input, DT)
    }
    expect(m.jumpsRemaining).toBe(0)
  })

  it('refills the full jump budget exactly once on landing', () => {
    const m = movement({ maxJumps: 2 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT) // double jump spent
    expect(m.jumpsRemaining).toBe(0)

    // Land: budget returns to full.
    body.onGround = true
    release(input)
    m.tick(body, input, DT)
    expect(m.jumpsRemaining).toBe(2)
    expect(m.grounded).toBe(true)

    // Staying grounded for more ticks must not grant anything beyond maxJumps.
    for (let i = 0; i < 10; i++) m.tick(body, idle(input), DT)
    expect(m.jumpsRemaining).toBe(2)
  })
})

describe('PlatformerMovement — post-jump ground latch (no phantom air jump)', () => {
  it('does not refill jumps while physics still reports grounded right after takeoff', () => {
    const m = movement({ maxJumps: 2 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT)
    expect(m.jumpsRemaining).toBe(1)

    // The script runs before physics, so onGround may still be true on the
    // next tick even though the body has just been launched. Holding the key
    // (no new press) must not reset anything.
    expect(body.onGround).toBe(true)
    m.tick(body, hold(input), DT)
    expect(m.jumpsRemaining).toBe(1)

    // Even a fresh, fast re-press while that stale ground flag persists cannot
    // create a budget beyond what the jump spent.
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT)
    // Only the single remaining air jump may be used — never a third one.
    expect(m.jumpsRemaining).toBe(0)
  })

  it('releases the latch once physics confirms the body is airborne, then re-arms on landing', () => {
    const m = movement({ maxJumps: 1 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT) // latch clears once airborne
    expect(m.grounded).toBe(false)

    body.onGround = true
    m.tick(body, idle(input), DT) // landing resets budget
    expect(m.jumpsRemaining).toBe(1)
    expect(m.tick(body, press(input), DT)).toBe(true)
  })
})

describe('PlatformerMovement — edge-triggered buffering under multiple steps per frame', () => {
  it('counts one physical press once even when it spans several fixed steps', () => {
    // Simulates a render frame that runs 3 fixed steps before input edges flush.
    const m = movement({ maxJumps: 2 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT) // jump 1, key still held
    body.onGround = false
    m.tick(body, hold(input), DT) // same press, same justPressed edge still visible
    m.tick(body, hold(input), DT)
    expect(m.jumpsRemaining).toBe(1) // no extra jump consumed
    expect(m.jumpBufferRemaining).toBe(0)

    // Releasing and pressing again arms a fresh (air) jump.
    release(input)
    m.tick(body, input, DT)
    expect(m.tick(body, press(input), DT)).toBe(true)
    expect(m.jumpsRemaining).toBe(0)
  })

  it('never triggers more than one jump from repeated press edges in a single step', () => {
    const m = movement({ maxJumps: 5 })
    const body = createBody(true)
    const input = makeInput()
    // Even if a host delivered contradictory edges, one step = at most one jump.
    m.tick(body, press(input), DT)
    expect(m.jumpsRemaining).toBe(4)
  })

  it('buffers an airborne press and consumes it on landing (no swallowed landing jump)', () => {
    const m = movement({ maxJumps: 2, jumpBuffer: 0.1, jumpCutGravity: 0 })
    const body = createBody(true)
    const input = makeInput()

    // Ground jump and spend the air jump too, so subsequent presses can only
    // resolve once the ground refills the budget on landing.
    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT)
    expect(m.jumpsRemaining).toBe(0)
    release(input)
    m.tick(body, input, DT)

    // Press while falling, well above the ground.
    body.vy = 300 // terminal fall velocity before landing
    m.tick(body, press(input), DT)
    expect(m.jumpBufferRemaining).toBeCloseTo(0.1, 5)

    release(input)
    // Two ticks later the body lands; the buffered press must still fire and
    // overwrite the falling velocity instead of being swallowed on landing.
    m.tick(body, input, DT)
    body.onGround = true
    expect(m.tick(body, input, DT)).toBe(true)
    expect(body.vy).toBe(-500)
    expect(m.jumpBufferRemaining).toBe(0)
  })

  it('expires the buffer by real elapsed time, including across a long dropped frame', () => {
    const jumpBuffer = 0.1
    const m = movement({ maxJumps: 2, jumpBuffer })
    const body = createBody(true)
    const input = makeInput()
    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT) // air jump spent
    release(input)
    m.tick(body, input, DT)

    m.tick(body, press(input), DT) // no budget left → stays buffered
    release(input)
    // A single 150 ms step (stutter) must age the buffer by 150 ms → expired.
    body.onGround = true
    expect(m.tick(body, input, 0.15)).toBe(false)
    expect(m.jumpBufferRemaining).toBe(0)
    expect(m.jumpsRemaining).toBe(2) // landing refilled, but no buffered press
  })

  it('does not re-arm or freeze the buffer while the jump key stays held', () => {
    const m = movement({ maxJumps: 2, jumpBuffer: 0.1 })
    const body = createBody(true)
    const input = makeInput()
    // Spend both jumps so a further press has nowhere to go but the buffer.
    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT)
    release(input)
    m.tick(body, input, DT)
    expect(m.jumpsRemaining).toBe(0)

    m.tick(body, press(input), DT)
    const afterFirst = m.jumpBufferRemaining
    expect(afterFirst).toBeGreaterThan(0)
    m.tick(body, hold(input), DT) // held: buffer keeps aging, not refrozen
    expect(m.jumpBufferRemaining).toBeLessThan(afterFirst)
  })
})

describe('PlatformerMovement — coyote time', () => {
  it('allows a ground jump within the coyote window after walking off a ledge', () => {
    const coyoteTime = 0.08
    const m = movement({ maxJumps: 1, coyoteTime })
    const body = createBody(true)
    const input = makeInput()
    m.tick(body, idle(input), DT)

    body.onGround = false
    m.tick(body, idle(input), DT) // walked off ledge
    expect(m.coyoteTimeRemaining).toBeCloseTo(coyoteTime - DT, 5)

    // Jump within the window.
    expect(m.tick(body, press(input), DT)).toBe(true)
    expect(m.coyoteTimeRemaining).toBe(0)
  })

  it('expires coyote time by real elapsed time and then blocks the ground jump', () => {
    const m = movement({ maxJumps: 1, coyoteTime: 0.08 })
    const body = createBody(true)
    const input = makeInput()
    m.tick(body, idle(input), DT)
    body.onGround = false

    // One long frame longer than the whole coyote window.
    m.tick(body, idle(input), 0.1)
    expect(m.coyoteTimeRemaining).toBe(0)
    expect(m.jumpsRemaining).toBe(0) // ground jump was spent walking off
    expect(m.tick(body, press(input), DT)).toBe(false)
  })

  it('does not grant coyote time to a body that was never grounded', () => {
    const m = movement({ maxJumps: 1, coyoteTime: 0.08 })
    const body = createBody(false)
    const input = makeInput()
    m.tick(body, idle(input), DT)
    expect(m.coyoteTimeRemaining).toBe(0)
  })
})

describe('PlatformerMovement — jump cooldown buffers instead of swallowing', () => {
  it('keeps a press during cooldown buffered and fires once the cooldown ends', () => {
    const cooldown = 0.12
    const m = movement({ jumpCooldown: cooldown, jumpBuffer: 0.2, maxJumps: 2 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)

    // Rapid second press while cooling down: buffered, not discarded.
    m.tick(body, press(input), DT)
    expect(m.jumpCooldownRemaining).toBeGreaterThan(0)
    expect(m.jumpBufferRemaining).toBeGreaterThan(0)

    // Wait out the cooldown while staying airborne; the buffered press fires.
    release(input)
    let fired = false
    for (let i = 0; i < 12 && !fired; i++) {
      fired = m.tick(body, input, DT)
    }
    expect(fired).toBe(true)
    expect(m.jumpsRemaining).toBe(0)
  })

  it('with zero cooldown, back-to-back press/release taps each produce a jump', () => {
    const m = movement({ jumpCooldown: 0, maxJumps: 2 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    expect(m.tick(body, press(input), DT)).toBe(true)
  })
})

describe('PlatformerMovement — horizontal movement', () => {
  it('accelerates toward target speed instead of snapping when held', () => {
    const m = movement({ speed: 200, acceleration: 600 })
    const body = createBody(true)
    const input = makeInput()
    input.moveX = 1

    m.tick(body, input, DT)
    expect(body.vx).toBeCloseTo(10, 6) // 600 / 60
    m.tick(body, input, DT)
    expect(body.vx).toBeCloseTo(20, 6)
  })

  it('reverses direction through zero with no velocity discontinuity', () => {
    const m = movement({ speed: 200, acceleration: 600 })
    const body = createBody(true)
    const input = makeInput()
    input.moveX = 1
    for (let i = 0; i < 30; i++) m.tick(body, input, DT)
    expect(body.vx).toBe(200)

    input.moveX = -1
    const before = body.vx
    m.tick(body, input, DT)
    // Moves toward the new target by at most acceleration*dt — never jumps sign.
    expect(body.vx).toBeGreaterThan(before - 600 * DT - 1e-9)
    expect(body.vx).toBeLessThan(before)
  })

  it('applies ground and air friction as frame-rate independent decay', () => {
    const m = movement({ groundFriction: 0.5, airFriction: 0.9 })
    const body = createBody(false)
    const input = makeInput()
    body.vx = 100

    // One 30 Hz step loses the same fraction as two 60 Hz steps.
    m.tick(body, input, 1 / 30)
    const afterLong = body.vx
    expect(afterLong).toBeCloseTo(100 * Math.pow(0.9, 2), 6)

    body.vx = 100
    m.tick(body, input, DT)
    m.tick(body, input, DT)
    expect(body.vx).toBeCloseTo(afterLong, 6)

    // Grounded decay uses the ground factor.
    body.onGround = true
    body.vx = 100
    m.tick(body, input, DT)
    expect(body.vx).toBeCloseTo(50, 6)
  })

  it('snaps residual near-zero velocity to rest and supports instant stop (factor 0)', () => {
    const m = movement({ groundFriction: 0 })
    const body = createBody(true)
    const input = makeInput()
    body.vx = 42
    m.tick(body, input, DT)
    expect(body.vx).toBe(0)

    const m2 = movement({ airFriction: 0.01 })
    const body2 = createBody(false)
    body2.vx = 0.0001
    m2.tick(body2, makeInput(), DT)
    expect(body2.vx).toBe(0)
  })

  it('keeps legacy instant velocity assignment when acceleration is Infinity', () => {
    const m = movement({ speed: 200, acceleration: Infinity })
    const body = createBody(true)
    const input = makeInput()
    input.moveX = -1
    m.tick(body, input, DT)
    expect(body.vx).toBe(-200)
  })
})

describe('PlatformerMovement — variable jump height', () => {
  it('cuts the rise faster when jump is released early', () => {
    const m = movement({ jumpCutGravity: 800, jumpCutMinVelocity: 120 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT)
    const heldVy = body.vy
    m.tick(body, hold(input), DT)
    expect(body.vy).toBe(heldVy) // no extra gravity while held

    release(input)
    m.tick(body, input, DT)
    expect(body.vy).toBeCloseTo(heldVy + 800 * DT, 6) // rise decays sooner
  })

  it('does not cut once the upward speed is below the threshold', () => {
    const m = movement({ jumpCutGravity: 800, jumpCutMinVelocity: 120 })
    const body = createBody(false)
    const input = makeInput()
    body.vy = -50
    m.tick(body, release(input), DT)
    expect(body.vy).toBe(-50)
  })

  it('disables jump cutting when jumpCutGravity is 0', () => {
    const m = movement({ jumpCutGravity: 0 })
    const body = createBody(false)
    const input = makeInput()
    body.vy = -400
    m.tick(body, release(input), DT)
    expect(body.vy).toBe(-400)
  })
})

describe('PlatformerMovement — long-session stability and reset', () => {
  it('timers stay bounded and non-negative over a long run with varied frame times', () => {
    const m = movement({ maxJumps: 2, coyoteTime: 0.08, jumpBuffer: 0.08 })
    const body = createBody(true)
    const input = makeInput()
    const frameTimes = [DT, DT, DT, 1 / 30, 0.004, 0.05, DT]

    for (let frame = 0; frame < 20000; frame++) {
      const dt = frameTimes[frame % frameTimes.length]
      if (frame % 17 === 0) press(input)
      else if (frame % 7 === 0) release(input)
      else hold(input)

      if (frame % 23 === 0) body.onGround = !body.onGround
      m.tick(body, input, dt)

      expect(m.coyoteTimeRemaining).toBeGreaterThanOrEqual(0)
      expect(m.jumpBufferRemaining).toBeGreaterThanOrEqual(0)
      expect(m.jumpCooldownRemaining).toBeGreaterThanOrEqual(0)
      expect(m.jumpsRemaining).toBeGreaterThanOrEqual(0)
      expect(m.jumpsRemaining).toBeLessThanOrEqual(2)
    }
    expect(Number.isFinite(body.vx)).toBe(true)
    expect(Number.isFinite(body.vy)).toBe(true)
  })

  it('reset() restores the pristine pre-mount state', () => {
    const m = movement({ maxJumps: 3 })
    const body = createBody(true)
    const input = makeInput()
    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT)

    m.reset()
    expect(m.jumpsRemaining).toBe(3)
    expect(m.coyoteTimeRemaining).toBe(0)
    expect(m.jumpBufferRemaining).toBe(0)
    expect(m.jumpCooldownRemaining).toBe(0)
    expect(m.grounded).toBe(false)

    // After reset, a fresh press edge behaves exactly like a first jump.
    const freshBody = createBody(true)
    expect(m.tick(freshBody, press(makeInput()), DT)).toBe(true)
    expect(freshBody.vy).toBe(-500)
  })

  it('ignores non-positive dt without decaying timers or consuming edges', () => {
    const m = movement({ coyoteTime: 0.08 })
    const body = createBody(false)
    const input = makeInput()
    body.vy = -100
    m.tick(body, idle(input), DT)
    const coyote = m.coyoteTimeRemaining
    m.tick(body, press(input), 0)
    expect(m.coyoteTimeRemaining).toBe(coyote)
    expect(m.jumpBufferRemaining).toBe(0)
    expect(body.vy).toBe(-100)
  })
})

/**
 * End-to-end reproductions of the three reported instability symptoms. Each
 * drives the same state machine the hook uses through the exact input/ground
 * sequences that used to misbehave.
 */
describe('PlatformerMovement — reported symptom regressions', () => {
  it('symptom: a jump pressed on the landing frame is never swallowed', () => {
    const m = movement({ maxJumps: 2, jumpBuffer: 0.12, jumpCutGravity: 0 })
    const body = createBody(true)
    const input = makeInput()

    // Full air sequence ending in a fall with no jumps left.
    m.tick(body, press(input), DT)
    body.onGround = false
    release(input)
    m.tick(body, input, DT)
    m.tick(body, press(input), DT)
    release(input)
    m.tick(body, input, DT)
    expect(m.jumpsRemaining).toBe(0)

    // Player presses jump on the exact tick the ground flag comes back. With
    // buffering + edge landing reset the jump must execute immediately.
    body.vy = 280
    body.onGround = true
    expect(m.tick(body, press(input), DT)).toBe(true)
    expect(body.vy).toBe(-500)
    expect(m.jumpsRemaining).toBe(1)
  })

  it('symptom: no phantom jump is available right after leaving the ground', () => {
    const m = movement({ maxJumps: 2, jumpCutGravity: 0 })
    const body = createBody(true)
    const input = makeInput()

    m.tick(body, press(input), DT) // ground jump
    body.onGround = false
    release(input)
    m.tick(body, input, DT) // airborne; latch already released
    m.tick(body, press(input), DT) // legal double jump
    release(input)
    m.tick(body, input, DT)

    // Rapid mashing while still ascending: every press must be a no-op now.
    for (let tap = 0; tap < 4; tap++) {
      body.vy = -300
      expect(m.tick(body, press(input), DT)).toBe(false)
      expect(body.vy).toBe(-300) // never relaunched
      release(input)
      m.tick(body, input, DT)
    }
    expect(m.jumpsRemaining).toBe(0)
  })

  it('symptom: rapid tapping cannot produce more than maxJumps jumps', () => {
    const m = movement({ maxJumps: 2, jumpCutGravity: 0 })
    const body = createBody(true)
    const input = makeInput()

    // Phase 1: mash every single tick from the ground into the air.
    let airJumps = 0
    for (let frame = 0; frame < 12; frame++) {
      if (frame === 1) body.onGround = false
      if (frame % 2 === 0) press(input)
      else release(input)
      if (m.tick(body, input, DT)) airJumps++
    }
    // Exactly the ground jump + one double jump, no matter how fast the taps.
    expect(airJumps).toBe(2)
    expect(m.jumpsRemaining).toBe(0)

    // Phase 2: keep mashing through the landing. Budget is refilled once on the
    // landing edge, so at most two further jumps can ever execute.
    let groundedJumps = 0
    for (let frame = 0; frame < 12; frame++) {
      if (frame === 0) body.onGround = true
      if (frame % 2 === 0) press(input)
      else release(input)
      if (m.tick(body, input, DT)) groundedJumps++
    }
    expect(groundedJumps).toBe(2)
    expect(m.jumpsRemaining).toBe(0)
    // Any last buffered press is still bounded by the configured window and
    // will expire on its own — it can never trigger an unbudgeted third jump.
    expect(m.jumpBufferRemaining).toBeGreaterThanOrEqual(0)
    expect(m.jumpBufferRemaining).toBeLessThanOrEqual(0.08)
  })

  it('symptom: held, tapped and buffered inputs all share one consistent budget', () => {
    const m = movement({ maxJumps: 2, jumpBuffer: 0.1 })
    const body = createBody(true)
    const input = makeInput()

    // Hold-to-jump.
    expect(m.tick(body, press(input), DT)).toBe(true)
    body.onGround = false
    // Keep holding across several steps — no repeat jumps.
    for (let i = 0; i < 5; i++) expect(m.tick(body, hold(input), DT)).toBe(false)
    release(input)
    m.tick(body, input, DT)

    // Tap the double jump.
    expect(m.tick(body, press(input), DT)).toBe(true)
    release(input)
    m.tick(body, input, DT)
    expect(m.jumpsRemaining).toBe(0)

    // A buffered press survives until landing and spends exactly the refilled
    // ground jump once.
    m.tick(body, press(input), DT)
    expect(m.jumpBufferRemaining).toBeGreaterThan(0)
    release(input)
    m.tick(body, input, DT)
    body.onGround = true
    expect(m.tick(body, input, DT)).toBe(true)
    expect(m.jumpsRemaining).toBe(1)
  })
})
