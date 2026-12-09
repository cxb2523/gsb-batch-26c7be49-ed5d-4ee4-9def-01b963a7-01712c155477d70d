/**
 * Platformer movement — frame-accurate jump timing and acceleration-based
 * horizontal movement, implemented as a plain, framework-free state machine.
 *
 * The class is deliberately independent of React and the ECS so it can be unit
 * tested directly and driven by any host. {@link usePlatformerController} is a
 * thin adapter that feeds it per-tick input and writes the result onto a
 * `RigidBodyComponent`.
 *
 * Timing guarantees
 * -----------------
 * - Coyote time, jump buffering and jump cooldown are all measured in *seconds
 *   of elapsed simulation time* (`dt`), so their duration never changes with
 *   frame rate, dropped frames, or how many fixed steps run inside a render
 *   frame.
 * - Jump presses are edge-triggered and consumed once via an internal latch.
 *   A press that survives several fixed steps (input edges are only flushed
 *   once per render frame) can never trigger more than one jump, and several
 *   presses within one step cannot trigger more than one jump either.
 * - The jump count is reset on the *rising edge* of grounded state and
 *   latched against the physics ground flag for one tick after every jump, so
 *   a jump whose body is still reported as touching the ground can never
 *   refill the air-jump budget.
 * - Nothing is allocated inside {@link tick}; the same instance can run for
 *   arbitrarily many characters and frames without drifting or accumulating
 *   garbage.
 */

/** Minimal structural body the movement writes to. `RigidBodyComponent` satisfies this. */
export interface PlatformerBody {
  vx: number
  vy: number
  /** Set by the physics system each step from real contact information. */
  onGround: boolean
}

/**
 * Snapshot of a single tick's intent. Reuse one instance across ticks — the
 * movement only reads it, so there is no per-tick allocation.
 */
export interface PlatformerInput {
  /** Horizontal intent: -1 (left), 0 (none) or 1 (right). */
  moveX: number
  /** Jump key/button is currently held. */
  jumpDown: boolean
  /** Jump key/button went down since the previous tick (raw edge). */
  jumpPressed: boolean
}

export interface PlatformerMovementConfig {
  /** Target horizontal speed in px/s. */
  speed?: number
  /** Initial upward velocity applied by a jump (negative = up). */
  jumpForce?: number
  /**
   * Total number of jumps available after (re)landing. 1 = ground jump only,
   * 2 = one air (double) jump, and so on.
   */
  maxJumps?: number
  /** Seconds after leaving a ledge during which a ground jump is still allowed. */
  coyoteTime?: number
  /** Seconds a jump press is remembered while waiting to become airborne or land. */
  jumpBuffer?: number
  /**
   * Minimum seconds between two jumps. Defaults to 0 — with proper buffering
   * and edge detection a cooldown is normally unnecessary, but games that
   * want to rate-limit rapid tapping can set one. A press during cooldown is
   * still buffered, never discarded.
   */
  jumpCooldown?: number
  /**
   * Horizontal acceleration while a direction is held (px/s²).
   * `Infinity` = instant velocity assignment (legacy behaviour).
   */
  acceleration?: number
  /**
   * Fraction of horizontal velocity retained per 60 Hz frame when grounded
   * with no input. Internally converted to a dt-independent exponential decay,
   * so the effective deceleration is identical at every frame rate.
   * 0 = instant stop, 1 = no friction.
   */
  groundFriction?: number
  /** Same as {@link groundFriction}, applied while airborne. */
  airFriction?: number
  /**
   * Extra downward acceleration (px/s²) added while moving upward after the
   * jump button has been released, producing short hops vs. full jumps.
   * Set 0 to disable variable jump height.
   */
  jumpCutGravity?: number
  /**
   * Jump release only cuts a jump whose upward speed is still above this
   * magnitude (px/s). Set 0 to cut from the first released tick.
   */
  jumpCutMinVelocity?: number
}

interface ResolvedConfig {
  speed: number
  jumpForce: number
  maxJumps: number
  coyoteTime: number
  jumpBuffer: number
  jumpCooldown: number
  acceleration: number
  groundFriction: number
  airFriction: number
  jumpCutGravity: number
  jumpCutMinVelocity: number
}

/** Velocities smaller than this after friction are snapped to zero. */
const REST_EPSILON = 1e-4
/** Reference frame rate the per-frame friction factors are defined against. */
const FRICTION_REFERENCE_HZ = 60

export class PlatformerMovement {
  private readonly cfg: ResolvedConfig

  // Mutable timing/jump state. All timers are seconds remaining.
  private coyoteTimer = 0
  private bufferTimer = 0
  private cooldownTimer = 0
  private jumpsLeft: number
  private wasGrounded = false
  /** True until the physics ground flag has gone false once after a jump. */
  private jumpGroundLock = false
  /** Latched "jump currently held" so one physical press edges exactly once. */
  private jumpHeldLatch = false

  constructor(config: PlatformerMovementConfig = {}) {
    this.cfg = PlatformerMovement.resolve(config)
    this.jumpsLeft = this.cfg.maxJumps
  }

  private static resolve(config: PlatformerMovementConfig): ResolvedConfig {
    return {
      speed: config.speed ?? 200,
      jumpForce: config.jumpForce ?? -500,
      maxJumps: config.maxJumps ?? 1,
      coyoteTime: config.coyoteTime ?? 0.08,
      jumpBuffer: config.jumpBuffer ?? 0.08,
      jumpCooldown: config.jumpCooldown ?? 0,
      acceleration: config.acceleration ?? 1200,
      groundFriction: config.groundFriction ?? 0.6,
      airFriction: config.airFriction ?? 0.92,
      jumpCutGravity: config.jumpCutGravity ?? 800,
      jumpCutMinVelocity: config.jumpCutMinVelocity ?? 120,
    }
  }

  /** Seconds of coyote time still available (0 when expired). */
  get coyoteTimeRemaining(): number {
    return this.coyoteTimer
  }

  /** Seconds the buffered jump press still has to be consumed. */
  get jumpBufferRemaining(): number {
    return this.bufferTimer
  }

  /** Seconds until another jump may be performed. */
  get jumpCooldownRemaining(): number {
    return this.cooldownTimer
  }

  /** Air jumps (including the ground jump) still available. */
  get jumpsRemaining(): number {
    return this.jumpsLeft
  }

  /** Whether the controller currently considers the body grounded. */
  get grounded(): boolean {
    return this.wasGrounded
  }

  /** Restore the fresh, pre-mount state. Safe to call on teardown or respawn. */
  reset(): void {
    this.coyoteTimer = 0
    this.bufferTimer = 0
    this.cooldownTimer = 0
    this.jumpsLeft = this.cfg.maxJumps
    this.wasGrounded = false
    this.jumpGroundLock = false
    this.jumpHeldLatch = false
  }

  /**
   * Advance the movement by one simulation step.
   *
   * @param body   Body whose velocities are mutated in place.
   * @param input  Intent for this step (reuse the same object).
   * @param dt     Elapsed simulation seconds for this step.
   * @returns true when a jump was started this step.
   */
  tick(body: PlatformerBody, input: PlatformerInput, dt: number): boolean {
    // A non-positive dt (paused/hit-stop frames) must not advance or decay any
    // timer, and must not consume an input edge.
    if (!(dt > 0)) return false

    const cfg = this.cfg

    // ── 1. Ground state with post-jump latch ──────────────────────────────
    // The script step runs before the physics step, so rb.onGround reflects
    // the previous physics step's contacts. The lock ignores that stale
    // "still grounded" reading for one tick after a jump, which is what
    // otherwise refilled the jump budget and created a phantom extra jump.
    const grounded = body.onGround && !this.jumpGroundLock
    const justLanded = grounded && !this.wasGrounded
    if (grounded) {
      // Rising edge reset: the full jump budget is granted exactly once per
      // landing, never on a frame where the body merely stayed on the floor.
      if (justLanded) this.jumpsLeft = cfg.maxJumps
      this.coyoteTimer = cfg.coyoteTime
    } else {
      // Walk-off edge: leaving the ground without jumping spends the ground
      // jump so the remaining air budget always equals maxJumps-1 — the same
      // budget as after a real takeoff. A jump takeoff skips this because its
      // ground lock is still set on the transition tick.
      if (this.wasGrounded && !this.jumpGroundLock) {
        this.jumpsLeft = Math.max(0, this.jumpsLeft - 1)
      }
      this.coyoteTimer = PlatformerMovement.decay(this.coyoteTimer, dt)
    }

    // ── 2. Real-time timers ───────────────────────────────────────────────
    this.cooldownTimer = PlatformerMovement.decay(this.cooldownTimer, dt)

    // ── 3. Edge-triggered, latched jump buffering ─────────────────────────
    // Consume the raw press at most once: jumpHeldLatch stays set until the
    // button is released, so a press spanning multiple fixed steps (or several
    // step invocations inside one render frame) arms the buffer a single time.
    const jumpEdge = !!input.jumpPressed && !this.jumpHeldLatch
    this.jumpHeldLatch = !!input.jumpDown
    if (jumpEdge) {
      this.bufferTimer = cfg.jumpBuffer
    } else {
      // The buffer always ages by elapsed time, even while the button remains
      // held. Holding the button therefore cannot freeze or re-arm a buffer.
      this.bufferTimer = PlatformerMovement.decay(this.bufferTimer, dt)
    }

    // ── 4. Consume a buffered jump when one is currently legal ────────────
    let jumped = false
    const canUseGroundJump = this.coyoteTimer > 0
    const canUseAirJump = this.jumpsLeft > 0
    if (this.bufferTimer > 0 && this.cooldownTimer <= 0 && (canUseGroundJump || canUseAirJump)) {
      body.vy = cfg.jumpForce
      // Every executed jump spends one of the budget; grounded/coyote jumps
      // first refresh the budget so a ground jump followed by maxJumps-1 air
      // jumps gives exactly maxJumps jumps total.
      if (canUseGroundJump) this.jumpsLeft = cfg.maxJumps
      this.jumpsLeft = Math.max(0, this.jumpsLeft - 1)
      this.coyoteTimer = 0
      this.bufferTimer = 0
      this.cooldownTimer = cfg.jumpCooldown
      this.jumpGroundLock = true
      jumped = true
    }
    // Once physics has actually lifted us off the ground, normal grounded
    // readings are allowed again (coyote time covers the borderline frames).
    if (this.jumpGroundLock && !body.onGround) {
      this.jumpGroundLock = false
    }

    // ── 5. Horizontal movement ────────────────────────────────────────────
    const moveX = input.moveX
    if (moveX !== 0) {
      const targetVx = (moveX < 0 ? -1 : 1) * cfg.speed
      if (cfg.acceleration === Infinity) {
        body.vx = targetVx
      } else {
        const maxDelta = cfg.acceleration * dt
        const diff = targetVx - body.vx
        // Accelerate (and reverse direction) at a bounded rate — never snap.
        body.vx += Math.abs(diff) <= maxDelta ? diff : Math.sign(diff) * maxDelta
      }
    } else {
      const factor = grounded ? cfg.groundFriction : cfg.airFriction
      if (factor <= 0) {
        body.vx = 0
      } else if (factor >= 1) {
        // No friction.
      } else {
        // Convert the "fraction retained per 60 Hz frame" factor into an
        // exponential decay so slow/fast frames lose the same velocity per
        // second instead of per tick.
        body.vx *= Math.pow(factor, dt * FRICTION_REFERENCE_HZ)
        if (Math.abs(body.vx) < REST_EPSILON) body.vx = 0
      }
    }

    // ── 6. Variable jump height (short hop on early release) ──────────────
    if (cfg.jumpCutGravity > 0 && !input.jumpDown && body.vy < -cfg.jumpCutMinVelocity) {
      body.vy += cfg.jumpCutGravity * dt
    }

    this.wasGrounded = grounded
    return jumped
  }

  /** Subtract elapsed time without ever producing a negative timer. */
  private static decay(timer: number, dt: number): number {
    const next = timer - dt
    return next <= 0 ? 0 : next
  }
}
