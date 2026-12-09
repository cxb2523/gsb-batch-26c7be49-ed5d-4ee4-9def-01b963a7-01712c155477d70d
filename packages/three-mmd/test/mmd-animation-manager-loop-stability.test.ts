import { PmxObject } from 'babylon-mmd/esm/Loader/Parser/pmxObject'
import {
  AnimationClip,
  Bone,
  BufferGeometry,
  MeshBasicMaterial,
  NumberKeyframeTrack,
  PerspectiveCamera,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Vector3,
  VectorKeyframeTrack,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import { MMD, MMDAnimationManager } from '../src'

const createMmd = (name: string) => {
  const bone = new Bone()
  bone.name = name

  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial())
  mesh.add(bone)
  mesh.bind(new Skeleton([bone]))

  const pmx: PmxObject = {
    bones: [{
      appendTransform: undefined,
      axisLimit: undefined,
      englishName: name,
      externalParentTransform: undefined,
      flag: 0,
      ik: undefined,
      localVector: undefined,
      name,
      parentBoneIndex: -1,
      position: [0, 0, 0],
      tailPosition: [0, 0, 0],
      transformOrder: 0,
    }],
    displayFrames: [],
    header: {
      additionalVec4Count: 0,
      boneIndexSize: 4,
      comment: '',
      encoding: PmxObject.Header.Encoding.Utf8,
      englishComment: '',
      englishModelName: '',
      materialIndexSize: 4,
      modelName: name,
      morphIndexSize: 4,
      rigidBodyIndexSize: 4,
      signature: 'PMX',
      textureIndexSize: 4,
      version: 2,
      vertexIndexSize: 4,
    },
    indices: new Uint8Array(),
    joints: [],
    materials: [],
    morphs: [],
    rigidBodies: [],
    softBodies: [],
    textures: [],
    vertices: [],
  }

  return new MMD(pmx, mesh)
}

const bonePositionClip = (name: string) =>
  new AnimationClip(name, 1, [
    new VectorKeyframeTrack('.bones[0].position', [0, 1], [0, 0, 0, 1, 0, 0]),
  ])

const rootPositionClip = (name: string) =>
  new AnimationClip(name, 1, [
    new VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 1, 0, 0]),
  ])

const boneRotationLoopClip = () => {
  // Closed loop: the first and last keys are the same rotation so every wrap
  // returns the bone to exactly the same pose.
  const q0 = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.25)
  const q1 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -0.2)
  return new AnimationClip('closed bone rotation', 1, [
    new QuaternionKeyframeTrack('.bones[0].quaternion', [0, 0.5, 1], [
      q0.x,
      q0.y,
      q0.z,
      q0.w,
      q1.x,
      q1.y,
      q1.z,
      q1.w,
      q0.x,
      q0.y,
      q0.z,
      q0.w,
    ]),
  ])
}

const lookAtCameraClip = () =>
  new AnimationClip('look-at camera', 1, [
    new VectorKeyframeTrack('target.position', [0, 1], [0, 0, -1, 2, 4, -6]),
    new NumberKeyframeTrack('.fov', [0, 1], [30, 60]),
  ])

const rotationCameraClip = () => {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 6)
  return new AnimationClip('rotating camera', 1, [
    new VectorKeyframeTrack('target.position', [0, 1], [0, 0, -1, 0, 1, -2]),
    new QuaternionKeyframeTrack('.quaternion', [0, 1], [q.x, q.y, q.z, q.w, q.x, q.y, q.z, q.w]),
    new NumberKeyframeTrack('.fov', [0, 1], [30, 45]),
  ])
}

const createAudioMock = (initialPlaying = false, bufferDuration?: number) => {
  let playing = initialPlaying
  const play = vi.fn(() => {
    playing = true
  })
  const stop = vi.fn(() => {
    playing = false
  })
  const audio = {
    ...(bufferDuration != null ? { buffer: { duration: bufferDuration } } : {}),
    get isPlaying() {
      return playing
    },
    play,
    stop,
    type: 'Audio',
  } as unknown as import('three').Audio
  return {
    audio,
    play,
    get playing() {
      return playing
    },
    stop,
  }
}

const expectQuaternionsClose = (samples: number[][], tolerance = 1e-10) => {
  const first = samples[0]
  for (const sample of samples.slice(1)) {
    for (let axis = 0; axis < 4; axis++)
      expect(Math.abs(sample[axis] - first[axis])).toBeLessThanOrEqual(tolerance)
  }
}

describe('mMDAnimationManager loop stability (acceptance A1-A6)', () => {
  it('resets every looping character once per loop and never on a normal frame', () => {
    const first = createMmd('loop-first')
    const second = createMmd('loop-second')
    const firstReset = vi.fn()
    const secondReset = vi.fn()
    first.setPhysics(() => ({ createHelper: <T>() => undefined as T, reset: firstReset, update: () => {} }))
    second.setPhysics(() => ({ createHelper: <T>() => undefined as T, reset: secondReset, update: () => {} }))

    const manager = new MMDAnimationManager({ duration: 1 })
    manager.add(first, { animation: bonePositionClip('first loop') })
    manager.add(second, { animation: bonePositionClip('second loop') })

    // Eight exact 0.125s steps make one 1s loop; 6 cycles => 6 wraps each.
    for (let cycle = 0; cycle < 6; cycle++) {
      for (let step = 0; step < 8; step++)
        manager.update(0.125)
    }

    expect(firstReset).toHaveBeenCalledTimes(6)
    expect(secondReset).toHaveBeenCalledTimes(6)

    // An ordinary frame after the loops must not add a reset.
    manager.update(1 / 60)
    expect(firstReset).toHaveBeenCalledTimes(6)
    expect(secondReset).toHaveBeenCalledTimes(6)

    // A single oversized step triggers one reset for each model.
    manager.update(30)
    expect(firstReset).toHaveBeenCalledTimes(7)
    expect(secondReset).toHaveBeenCalledTimes(7)
  })

  it('re-anchors physics on a loop frame even when physics updates are disabled that frame, then resumes', () => {
    const mmd = createMmd('physics-off-frame')
    const events: string[] = []
    const updateDeltas: number[] = []
    const reset = vi.fn(() => events.push('reset'))
    mmd.setPhysics(() => ({
      createHelper: <T>() => undefined as T,
      reset,
      update: (delta: number) => {
        updateDeltas.push(delta)
        events.push('update')
      },
    }))
    const manager = new MMDAnimationManager({ duration: 2 })
    manager.add(mmd, {
      animation: new AnimationClip('skeletal', 1, [
        new VectorKeyframeTrack('.bones[0].position', [0, 1], [0, 0, 0, 1, 0, 0]),
      ]),
    })

    // Loop crosses on this 2.1s step; physics runs.
    manager.update(2.1)
    expect(events).toEqual(['reset', 'update'])
    expect(updateDeltas).toEqual([2.1])

    // The next loop crosses on a frame where physics is switched off:
    // reset still re-anchors, but no physics step is taken.
    manager.update(2.1, { physics: false })
    expect(events).toEqual(['reset', 'update', 'reset'])
    expect(updateDeltas).toEqual([2.1])

    // Re-enabling takes a normal frame: physics advances with the real delta
    // and no extra reset is triggered.
    manager.update(1 / 60, { physics: true })
    expect(events).toEqual(['reset', 'update', 'reset', 'update'])
    expect(updateDeltas).toEqual([2.1, 1 / 60])
    expect(reset).toHaveBeenCalledTimes(2)
  })

  it('starts managed audio once per loop after the delay and never in the trailing silence over 12 loops', () => {
    const { audio, play, stop } = createAudioMock(false, 0.375)
    const manager = new MMDAnimationManager({ duration: 1 })
    manager.add(audio, { delayTime: 0.25 })

    // 8 exact 0.125s steps per 1s loop; the start window is phase [0.25, 0.625].
    for (let cycle = 0; cycle < 12; cycle++) {
      for (let step = 0; step < 8; step++)
        manager.update(0.125)
    }

    expect(play).toHaveBeenCalledTimes(12)
    // Each boundary stops the playback the manager owned.
    expect(stop).toHaveBeenCalledTimes(12)
  })

  it('does not start audio that misses its window inside a long trailing-silence step', () => {
    const { audio, play, stop } = createAudioMock(false, 3)
    const manager = new MMDAnimationManager({ duration: 10 })
    manager.add(audio, { delayTime: 2 })

    manager.update(6)
    expect(play).not.toHaveBeenCalled()
    manager.update(10)
    expect(play).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()

    manager.update(6)
    expect(play).toHaveBeenCalledOnce()
  })

  it('leaves externally started audio playing across loop boundaries and removal', () => {
    const external = createAudioMock(true, 3)
    const manager = new MMDAnimationManager({ duration: 10 })
    manager.add(external.audio, { delayTime: 2 })

    // Cross two loop boundaries while the external track is playing.
    manager.update(1)
    manager.update(10)
    manager.update(2)
    manager.update(10)

    expect(external.play).not.toHaveBeenCalled()
    expect(external.stop).not.toHaveBeenCalled()
    expect(external.playing).toBe(true)

    manager.remove(external.audio)
    expect(external.stop).not.toHaveBeenCalled()
    expect(external.playing).toBe(true)
  })

  it('keeps the look-at camera orientation identical at the same phase across 12 loops', () => {
    const camera = new PerspectiveCamera(30, 1, 0.1, 100)
    const manager = new MMDAnimationManager({ duration: 1 })
    manager.add(camera, { animation: lookAtCameraClip() })

    const midPhase: number[][] = []
    const loopEnd: number[][] = []
    for (let cycle = 0; cycle < 12; cycle++) {
      for (let step = 0; step < 4; step++) {
        manager.update(0.25)
        if (step === 1)
          midPhase.push(camera.quaternion.toArray())
        if (step === 3)
          loopEnd.push(camera.quaternion.toArray())
        // The manager owns the canonical world up for a clip without a rotation track.
        expect(camera.up.toArray()).toEqual([0, 1, 0])
      }
    }

    for (const sample of midPhase.slice(1)) {
      for (let axis = 0; axis < 4; axis++)
        expect(Math.abs(sample[axis] - midPhase[0][axis])).toBeLessThanOrEqual(1e-10)
    }
    expectQuaternionsClose(midPhase)
    expectQuaternionsClose(loopEnd)
  })

  it('keeps a rotation-animated camera deterministic across loops', () => {
    const camera = new PerspectiveCamera(30, 1, 0.1, 100)
    const manager = new MMDAnimationManager({ duration: 1 })
    manager.add(camera, { animation: rotationCameraClip() })

    const samples: number[][] = []
    for (let cycle = 0; cycle < 10; cycle++) {
      for (let step = 0; step < 4; step++)
        manager.update(0.25)
      samples.push(camera.quaternion.toArray())
    }
    expectQuaternionsClose(samples)
  })

  it('cleans the camera target on removal, stops updating the old camera, and accepts a new camera', () => {
    const firstCamera = new PerspectiveCamera(30, 1, 0.1, 100)
    const manager = new MMDAnimationManager()
    manager.add(firstCamera, { animation: lookAtCameraClip() })
    manager.update(0.5)

    expect(firstCamera.fov).toBe(45)
    expect(firstCamera.children).toHaveLength(1)
    expect(firstCamera.children[0]).toMatchObject({ name: 'target' })

    manager.remove(firstCamera)
    expect(firstCamera.children).toHaveLength(0)

    // Removal detaches the target and the mixer uncache restores bound
    // properties; snapshot the cleaned state and prove the manager no longer
    // advances the removed camera.
    const fovAfterRemove = firstCamera.fov
    const quaternionAfterRemove = firstCamera.quaternion.toArray()
    manager.update(1)
    manager.update(0.5)
    expect(firstCamera.fov).toBe(fovAfterRemove)
    expect(firstCamera.quaternion.toArray()).toEqual(quaternionAfterRemove)

    const secondCamera = new PerspectiveCamera(40, 2, 0.1, 100)
    expect(() => manager.add(secondCamera, { animation: rotationCameraClip() })).not.toThrow()
    manager.update(0.5)

    expect(secondCamera.children).toHaveLength(1)
    expect(secondCamera.children[0]).toMatchObject({ name: 'target' })
    expect(secondCamera.fov).toBe(37.5)
    const direction = secondCamera.getWorldDirection(new Vector3())
    expect(Number.isFinite(direction.x)).toBe(true)
    expect(Number.isFinite(direction.y)).toBe(true)
    expect(Number.isFinite(direction.z)).toBe(true)

    manager.dispose()
    expect(secondCamera.children).toHaveLength(0)
  })

  it('removes one character while the others and the camera keep advancing', () => {
    const removed = createMmd('removed-character')
    const kept = createMmd('kept-character')
    const camera = new PerspectiveCamera()
    const removedPosition = vi.fn()
    removed.setPhysics(() => ({ createHelper: <T>() => undefined as T, update: removedPosition }))
    kept.setPhysics(() => ({ createHelper: <T>() => undefined as T, update: () => {} }))

    const manager = new MMDAnimationManager()
    manager.add(removed, { animation: rootPositionClip('removed clip') })
    manager.add(kept, { animation: rootPositionClip('kept clip') })
    manager.add(camera, { animation: lookAtCameraClip() })

    manager.update(0.25)
    expect(removed.mesh.position.x).toBeCloseTo(0.25)

    manager.remove(removed)
    const frozenX = removed.mesh.position.x
    const frozenQuaternion = removed.mesh.quaternion.toArray()

    manager.update(0.25)
    expect(removed.mesh.position.x).toBe(frozenX)
    expect(removed.mesh.quaternion.toArray()).toEqual(frozenQuaternion)
    expect(removedPosition).toHaveBeenCalledOnce() // only the frame before removal

    expect(kept.mesh.position.x).toBeCloseTo(0.5)
    expect(camera.children).toHaveLength(1)
  })

  it('produces identical bone poses, camera orientations, reset counts and audio counts after 12 loops', () => {
    const mmd = createMmd('ensemble')
    const reset = vi.fn()
    mmd.setPhysics(() => ({ createHelper: <T>() => undefined as T, reset, update: () => {} }))
    const camera = new PerspectiveCamera(30, 1, 0.1, 100)
    const audioMock = createAudioMock(false, 0.375)

    const manager = new MMDAnimationManager({ duration: 1 })
    manager.add(mmd, { animation: boneRotationLoopClip() })
    manager.add(camera, { animation: lookAtCameraClip() })
    manager.add(audioMock.audio, { delayTime: 0.25 })

    const boneEndPoses: number[][] = []
    const cameraEndOrientations: number[][] = []
    for (let cycle = 0; cycle < 12; cycle++) {
      for (let step = 0; step < 8; step++)
        manager.update(0.125)
      boneEndPoses.push(mmd.mesh.skeleton.bones[0].quaternion.toArray())
      cameraEndOrientations.push(camera.quaternion.toArray())
    }

    expectQuaternionsClose(boneEndPoses)
    expectQuaternionsClose(cameraEndOrientations)
    expect(reset).toHaveBeenCalledTimes(12)
    expect(audioMock.play).toHaveBeenCalledTimes(12)
    expect(audioMock.stop).toHaveBeenCalledTimes(12)
  })
})
