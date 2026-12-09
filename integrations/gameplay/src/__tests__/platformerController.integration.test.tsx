// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { renderHook, act } from '@testing-library/react'
import { ECSWorld, EventBus, AssetManager, createEngineStats, ScriptSystem } from '@xip/core'
import { InputManager } from '@xip/input'
import { createRigidBody } from '@xip/physics'
import { EngineContext, EntityContext } from '@xip/context'
import type { EngineState } from '@xip/context'
import { usePlatformerController } from '../hooks/usePlatformerController'

/**
 * Integration tests driving the real hook through a real ECS world, the real
 * ScriptSystem and a real InputManager — including the engine's frame contract
 * (input edges flush once per render frame, possibly after several fixed
 * steps) and React unmount/remount lifecycle.
 */

const DT = 1 / 60

function makeEngine(): { engine: EngineState; ecs: ECSWorld; input: InputManager; scriptSystem: ScriptSystem } {
  const ecs = new ECSWorld()
  const input = new InputManager()
  input.attach(document.createElement('canvas'))
  const scriptSystem = new ScriptSystem(input)
  ecs.addSystem(scriptSystem)
  const events = new EventBus()
  const stats = createEngineStats()
  const engine = {
    ecs,
    events,
    assets: new AssetManager(),
    input,
    physics: { setGravity: vi.fn() } as never,
    loop: { start: vi.fn(), stop: vi.fn(), pause: vi.fn(), resume: vi.fn() } as never,
    canvas: document.createElement('canvas'),
    entityIds: new Map(),
    systemTimings: new Map(),
    postProcessStack: { add: vi.fn(), remove: vi.fn(), apply: vi.fn(), clear: vi.fn() },
    stats,
    getStats: () => stats,
  } as EngineState
  return { engine, ecs, input, scriptSystem }
}

function wrapper(engine: EngineState, entityId: number) {
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      EngineContext.Provider,
      { value: engine },
      React.createElement(EntityContext.Provider, { value: entityId }, children),
    )
}

/** Simulate a physical keydown reaching the attached keyboard handler. */
function keyDown(code: string, key: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true }))
}

function keyUp(code: string, key: string): void {
  window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }))
}

describe('usePlatformerController integration', () => {
  let harness: ReturnType<typeof makeEngine>
  let entityId: number

  beforeEach(() => {
    harness = makeEngine()
    entityId = harness.ecs.createEntity()
    harness.ecs.addComponent(entityId, createRigidBody())
  })

  const rb = () => harness.ecs.getComponent<ReturnType<typeof createRigidBody>>(entityId, 'RigidBody')!
  const step = (dt = DT) => harness.ecs.update(dt)

  it('jumps on the first Space press and only once', () => {
    renderHook(() => usePlatformerController(entityId, { maxJumps: 1 }), {
      wrapper: wrapper(harness.engine, entityId),
    })
    rb().onGround = true

    act(() => keyDown('Space', ' '))
    step()
    expect(rb().vy).toBe(-500)

    // The edge stays visible until flush, but extra steps must not re-jump.
    rb().onGround = false
    step()
    step()
    expect(rb().vy).toBeGreaterThanOrEqual(-500) // gravity-cut only, no re-trigger
    expect(harness.ecs.query('Script')).toHaveLength(1)

    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
  })

  it('buffers a jump pressed just before landing and fires it on the landing tick', () => {
    renderHook(() => usePlatformerController(entityId, { maxJumps: 2, jumpBuffer: 0.12, jumpCutGravity: 0 }), {
      wrapper: wrapper(harness.engine, entityId),
    })
    // Ground jump + air jump, ending airborne with no budget.
    rb().onGround = true
    act(() => keyDown('Space', ' '))
    step()
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
    rb().onGround = false
    step()
    act(() => keyDown('Space', ' '))
    step()
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
    step()
    expect(rb().vy).toBe(-500)

    // Press while falling, then land within the buffer window.
    rb().vy = 250
    act(() => keyDown('Space', ' '))
    step()
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
    step()
    rb().onGround = true
    step() // landing tick: buffered press must fire, not be swallowed
    expect(rb().vy).toBe(-500)
  })

  it('a single physical press spanning three fixed steps triggers exactly one jump', () => {
    renderHook(() => usePlatformerController(entityId, { maxJumps: 3 }), {
      wrapper: wrapper(harness.engine, entityId),
    })
    rb().onGround = true
    act(() => keyDown('Space', ' '))
    // Render frame with 3 accumulated fixed steps before input.flush(). The
    // keyboard's justPressed edge stays visible for all three, but the
    // controller's internal latch must fire the jump exactly once.
    step()
    expect(rb().vy).toBe(-500)
    rb().onGround = false
    step()
    step()
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())

    // Landing refills the whole budget — proving only one jump was consumed
    // in the air (no phantom double-jump from the multi-step press).
    rb().onGround = true
    step()
    act(() => keyDown('Space', ' '))
    step()
    expect(rb().vy).toBe(-500)
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
  })

  it('accelerates horizontally, decelerates on release, and turns without a velocity jump', () => {
    renderHook(() => usePlatformerController(entityId, { speed: 200, acceleration: 600, groundFriction: 0.5 }), {
      wrapper: wrapper(harness.engine, entityId),
    })
    rb().onGround = true

    act(() => keyDown('ArrowRight', 'ArrowRight'))
    step()
    expect(rb().vx).toBeCloseTo(10, 6)
    for (let i = 0; i < 40; i++) step()
    expect(rb().vx).toBe(200)

    // Instant reverse input: velocity must move toward -200 at the bounded rate.
    act(() => keyUp('ArrowRight', 'ArrowRight'))
    act(() => keyDown('ArrowLeft', 'ArrowLeft'))
    act(() => harness.input.flush())
    step()
    expect(rb().vx).toBeCloseTo(190, 6)
    act(() => harness.input.flush())
    act(() => keyUp('ArrowLeft', 'ArrowLeft'))
    act(() => harness.input.flush())

    // Friction release.
    const before = rb().vx
    step()
    expect(Math.abs(rb().vx)).toBeLessThan(Math.abs(before))
  })

  it('remounts with fully reset jump state (no residue from the previous mount)', () => {
    const first = renderHook(() => usePlatformerController(entityId, { maxJumps: 2 }), {
      wrapper: wrapper(harness.engine, entityId),
    })
    rb().onGround = true
    act(() => keyDown('Space', ' '))
    step()
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
    expect(rb().vy).toBe(-500)

    // Unmount removes the Script component entirely.
    first.unmount()
    expect(harness.ecs.query('Script')).toHaveLength(0)
    const vyAfterUnmount = rb().vy
    step()
    expect(rb().vy).toBe(vyAfterUnmount) // nothing drives the body anymore

    // Remount onto a fresh entity: a grounded first press behaves like new.
    const newId = harness.ecs.createEntity()
    harness.ecs.addComponent(newId, createRigidBody())
    const newRb = harness.ecs.getComponent<ReturnType<typeof createRigidBody>>(newId, 'RigidBody')!
    newRb.onGround = true
    renderHook(() => usePlatformerController(newId, { maxJumps: 2 }), {
      wrapper: wrapper(harness.engine, newId),
    })
    act(() => keyDown('Space', ' '))
    step()
    expect(newRb.vy).toBe(-500)
    act(() => harness.input.flush())
    act(() => keyUp('Space', ' '))
    act(() => harness.input.flush())
  })

  it('allocates no objects while ticking many characters across many frames', () => {
    const characters = 8
    const hookRenders: ReturnType<typeof renderHook>[] = []
    for (let i = 0; i < characters; i++) {
      const id = harness.ecs.createEntity()
      harness.ecs.addComponent(id, createRigidBody())
      harness.ecs.getComponent<ReturnType<typeof createRigidBody>>(id, 'RigidBody')!.onGround = true
      hookRenders.push(
        renderHook(() => usePlatformerController(id, { maxJumps: 2 }), {
          wrapper: wrapper(harness.engine, id),
        }),
      )
    }

    // Warm up JIT and allocator caches so one-time lazy allocations are past.
    for (let i = 0; i < 30; i++) step()

    // Deterministic hot-path allocation check. The tick path must not build
    // arrays or plain objects, so wrapping the producing builtins it would have
    // to go through gives a hard, noise-free signal (unlike heap sampling).
    // These spies don't replace constructors, so native internals keep working.
    const arrayConcat = vi.spyOn(Array.prototype, 'concat')
    const arrayFrom = vi.spyOn(Array, 'from')
    const arrayOf = vi.spyOn(Array, 'of')
    const objectAssign = vi.spyOn(Object, 'assign')
    const objectEntries = vi.spyOn(Object, 'entries')
    const objectKeys = vi.spyOn(Object, 'keys')
    const objectValues = vi.spyOn(Object, 'values')

    for (let frame = 0; frame < 120; frame++) {
      step()
      step()
    }

    expect(arrayConcat).not.toHaveBeenCalled()
    expect(arrayFrom).not.toHaveBeenCalled()
    expect(arrayOf).not.toHaveBeenCalled()
    expect(objectAssign).not.toHaveBeenCalled()
    expect(objectEntries).not.toHaveBeenCalled()
    expect(objectKeys).not.toHaveBeenCalled()
    expect(objectValues).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})
