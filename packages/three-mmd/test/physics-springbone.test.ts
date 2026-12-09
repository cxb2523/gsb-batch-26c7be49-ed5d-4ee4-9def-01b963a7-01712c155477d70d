/// <reference types="node" />
// Exercises the spring bone package against a real model, for the same reason
// physics-root-motion.test.ts lives in this package.
import { readFileSync } from 'node:fs'

import { PmdReader } from 'babylon-mmd/esm/Loader/Parser/pmdReader'
import {
  AnimationClip,
  MeshBasicMaterial,
  Quaternion,
  QuaternionKeyframeTrack,
  SkinnedMesh,
  Vector3,
} from 'three'
import { describe, expect, it } from 'vitest'

import { MMDSpringBonePhysics } from '../../three-mmd-physics-springbone/src'
import { deriveJoints } from '../../three-mmd-physics-springbone/src/derive'
import { buildBones } from '../src/utils/build-bones'
import { buildGeometry } from '../src/utils/build-geometry'
import { MMD } from '../src/utils/mmd'
import { MMDAnimationManager } from '../src/utils/mmd-animation-manager'
import { postParseProcessing } from '../src/utils/post-parse'

const createMmd = async () => {
  const file = readFileSync(new URL('../../../examples/vanilla/src/assets/miku/miku_v2.pmd', import.meta.url))
  const pmx = postParseProcessing(await PmdReader.ParseAsync(
    file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength),
  ))
  return new MMD(pmx, buildBones(pmx, new SkinnedMesh(buildGeometry(pmx), new MeshBasicMaterial())))
}

describe('spring bone physics', () => {
  it('derives a joint for every simulated bone that has a child', async () => {
    const mmd = await createMmd()
    const joints = deriveJoints(mmd)
    const names = joints.map(joint => joint.bone.name)

    expect(joints.length).toBeGreaterThan(0)
    expect(names.some(name => name.includes('髪'))).toBe(true)
    joints.forEach((joint) => {
      expect(joint.stiffness).toBeGreaterThanOrEqual(0)
      expect(joint.dragForce).toBeGreaterThan(0)
      expect(joint.dragForce).toBeLessThanOrEqual(0.9)
      expect(joint.hitRadius).toBeGreaterThanOrEqual(0)
    })
  })

  it('keeps hair near the rest pose, and leaves bone matrices recomposable by IK', async () => {
    const mmd = await createMmd()
    mmd.setPhysics(MMDSpringBonePhysics)
    const hair = mmd.mesh.skeleton.bones.find(bone => bone.name === '右髪６')!
    expect(hair.matrixAutoUpdate).toBe(true)

    mmd.mesh.updateMatrixWorld(true)
    const rest = new Vector3().setFromMatrixPosition(hair.matrixWorld)
    let farthest = 0
    for (let frame = 0; frame < 240; frame++) {
      mmd.beforeUpdate()
      mmd.update(1 / 60)
      farthest = Math.max(farthest, new Vector3().setFromMatrixPosition(hair.matrixWorld).distanceTo(rest))
    }

    expect(farthest).toBeLessThan(hair.parent!.position.length() * 4)
    expect(Number.isFinite(farthest)).toBe(true)
  })
})

describe('spring bone loop reset', () => {
  it('re-anchors the simulation to the current pose instead of restoring the bind pose', async () => {
    const mmd = await createMmd()
    mmd.setPhysics(MMDSpringBonePhysics)
    const hair = mmd.mesh.skeleton.bones.find(bone => bone.name === '右髪６')!
    mmd.mesh.updateMatrixWorld(true)

    // A loop-start pose can differ from the bind pose captured when physics
    // was created. Rotate the simulated bone into that new pose.
    const newPose = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.35)
    hair.quaternion.copy(newPose)
    hair.updateMatrix()
    mmd.mesh.updateMatrixWorld(true)

    mmd.physics?.reset?.()

    // Reset must adopt the live pose as the new rest state; it must not snap
    // the bone back to the factory-captured bind rotation.
    expect(hair.quaternion.x).toBeCloseTo(newPose.x, 10)
    expect(hair.quaternion.y).toBeCloseTo(newPose.y, 10)
    expect(hair.quaternion.z).toBeCloseTo(newPose.z, 10)
    expect(hair.quaternion.w).toBeCloseTo(newPose.w, 10)

    // The re-anchored chain stays finite and continues to simulate.
    expect(() => mmd.physics?.update(1 / 60)).not.toThrow()
    mmd.mesh.updateMatrixWorld(true)
    const position = new Vector3().setFromMatrixPosition(hair.matrixWorld)
    expect(Number.isFinite(position.x)).toBe(true)
    expect(Number.isFinite(position.y)).toBe(true)
    expect(Number.isFinite(position.z)).toBe(true)
  })

  it('keeps hair world positions at matched loop ends identical across six loops', async () => {
    const mmd = await createMmd()
    mmd.setPhysics(MMDSpringBonePhysics)

    const headIndex = mmd.mesh.skeleton.bones.findIndex(bone => bone.name === '頭')
    expect(headIndex).toBeGreaterThanOrEqual(0)
    const hair = mmd.mesh.skeleton.bones.find(bone => bone.name === '右髪６')!

    // Closed head loop: the frame-zero pose is revisited at every wrap.
    const q0 = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.2)
    const q1 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -0.25)
    const clip = new AnimationClip('head loop', 1, [
      new QuaternionKeyframeTrack(`.bones[${headIndex}].quaternion`, [0, 0.5, 1], [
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

    const manager = new MMDAnimationManager({ duration: 1 })
    manager.add(mmd, { animation: clip })

    const hairPosition = () => new Vector3().setFromMatrixPosition(hair.matrixWorld)
    const samples: number[][] = []
    for (let cycle = 0; cycle < 6; cycle++) {
      // Eight exact 0.125s steps complete one 1s loop and cross the wrap once.
      for (let step = 0; step < 8; step++)
        manager.update(0.125)
      mmd.mesh.updateMatrixWorld(true)
      samples.push(hairPosition().toArray())
    }

    for (const sample of samples.slice(1)) {
      const drift = Math.hypot(
        sample[0] - samples[0][0],
        sample[1] - samples[0][1],
        sample[2] - samples[0][2],
      )
      expect(drift).toBeLessThan(1e-9)
    }
  })
})
