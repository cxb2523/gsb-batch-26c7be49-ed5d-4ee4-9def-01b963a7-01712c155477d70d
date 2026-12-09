import type { AnimationClip, Audio, Camera } from 'three'

import type { MMDUpdateOptions } from './mmd'

import { AnimationMixer, Object3D } from 'three'

import { MMD } from './mmd'

export interface AudioAnimationOptions {
  delayTime?: number
}

export interface MMDAnimationOptions {
  animation?: AnimationClip | AnimationClip[]
}

const playAnimation = (
  mixer: AnimationMixer,
  animation?: AnimationClip | AnimationClip[],
  duration?: number,
) => {
  if (animation == null)
    return

  const animations = (Array.isArray(animation) ? animation : [animation]) as readonly AnimationClip[]
  animations.forEach((clip) => {
    if (duration != null) {
      clip = clip.clone()
      clip.duration = duration
    }

    mixer.clipAction(clip).play()
  })
}

/** Coordinates MMD, camera, and audio animation on a single render-loop update. */
/** Seconds a single update may advance before physics restarts from the new pose. */
const PHYSICS_RESET_STEP = 2

/** Track prefix used by {@link MMD} bone tracks (`.bones[index].property`). */
const BONE_TRACK_PREFIX = '.bones'

/** Matches the camera's own rotation tracks (`.quaternion` / `.rotation[...]`). */
const CAMERA_ROTATION_TRACK = /^\.(?:quaternion|rotation)(?:\[|$)/

const normalizeDelay = (delayTime: number | undefined): number => {
  if (delayTime == null || !Number.isFinite(delayTime) || delayTime < 0)
    return 0
  return delayTime
}

const clipHasBoneTrack = (clip: AnimationClip): boolean =>
  clip.tracks.some(track => track.name.startsWith(BONE_TRACK_PREFIX))

const clipHasCameraRotationTrack = (clip: AnimationClip): boolean =>
  clip.tracks.some(track => CAMERA_ROTATION_TRACK.test(track.name))

const animationHasCameraRotationTrack = (
  animation: AnimationClip | AnimationClip[] | undefined,
): boolean => {
  if (animation == null)
    return false

  return (Array.isArray(animation) ? animation : [animation]).some(clipHasCameraRotationTrack)
}

export class MMDAnimationManager {
  private audio?: Audio
  /** Whether the delayed start window of the current loop has already been consumed. */
  private audioCycleStarted = false
  private audioDelay = 0

  private audioDuration?: number
  /** Seconds accumulated inside the current global loop (or the free-running clock). */
  private audioElapsed = 0
  /** Whether the manager itself called play() for the playback currently sounding. */
  private audioOwnedByManager = false

  private camera?: Camera
  private cameraMixer?: AnimationMixer
  /**
   * When the camera clip authors its own rotation, the animated quaternion seeds
   * the look-at up vector (preserving authored roll). Look-at-only clips must
   * use the canonical world up every frame, otherwise the previous look-at
   * result feeds back through `camera.up` and accumulates roll across loops.
   */
  private cameraRotationTrack = false
  private cameraTarget?: Object3D
  private readonly duration?: number
  private readonly models = new Map<MMD, AnimationMixer>()

  public constructor(options: { duration?: number } = {}) {
    if (options.duration != null && (!Number.isFinite(options.duration) || options.duration <= 0))
      throw new RangeError('MMDAnimationManager: duration must be a positive finite number.')

    this.duration = options.duration
  }

  public add(mmd: MMD, options?: MMDAnimationOptions): this
  public add(camera: Camera, options?: MMDAnimationOptions): this
  public add(audio: Audio, options?: AudioAnimationOptions): this
  public add(
    object: Audio | Camera | MMD,
    options: AudioAnimationOptions | MMDAnimationOptions = {},
  ): this {
    if (object instanceof MMD) {
      if (this.models.has(object))
        throw new Error('MMDAnimationManager: MMD has already been added.')

      const mmdOptions = options as MMDAnimationOptions
      const mixer = new AnimationMixer(object.mesh)
      const { animation } = mmdOptions

      this.models.set(object, mixer)
      playAnimation(mixer, animation, this.duration)
      return this
    }
    else if ('isCamera' in object) {
      if (this.camera !== undefined)
        throw new Error('MMDAnimationManager: Camera has already been added.')

      const cameraOptions = options as MMDAnimationOptions
      this.camera = object
      this.cameraRotationTrack = animationHasCameraRotationTrack(cameraOptions.animation)

      if (cameraOptions.animation != null) {
        const target = new Object3D()
        target.name = 'target'

        object.add(target)
        this.cameraTarget = target
        this.cameraMixer = new AnimationMixer(object)
        playAnimation(this.cameraMixer, cameraOptions.animation, this.duration)
      }

      return this
    }
    else if (object.type === 'Audio') {
      if (this.audio !== undefined)
        throw new Error('MMDAnimationManager: Audio has already been added.')

      const audioOptions = options as AudioAnimationOptions
      this.audio = object
      this.audioDelay = normalizeDelay(audioOptions.delayTime)
      this.audioDuration = object.buffer?.duration
      this.audioElapsed = 0
      this.audioCycleStarted = false
      this.audioOwnedByManager = false
      return this
    }
    else {
      throw new TypeError('MMDAnimationManager.add: expected an MMD, Camera, or Audio.')
    }
  }

  public dispose() {
    for (const mmd of this.models.keys())
      this.remove(mmd)

    if (this.camera !== undefined)
      this.remove(this.camera)

    if (this.audio !== undefined)
      this.remove(this.audio)
  }

  public remove(object: Audio | Camera | MMD): this {
    if (object instanceof MMD) {
      const mixer = this.models.get(object)
      if (mixer == null)
        return this

      mixer.stopAllAction()
      object.updateAnimation()
      mixer.uncacheRoot(object.mesh)
      this.models.delete(object)
      return this
    }
    else if ('isCamera' in object) {
      if (this.camera !== object)
        return this

      if (this.cameraMixer != null) {
        this.cameraMixer.stopAllAction()
        this.cameraMixer.uncacheRoot(object)
      }
      if (this.cameraTarget?.parent === object)
        object.remove(this.cameraTarget)

      this.camera = undefined
      this.cameraMixer = undefined
      this.cameraTarget = undefined
      this.cameraRotationTrack = false
      return this
    }
    else if (object.type === 'Audio') {
      if (this.audio !== object)
        return this

      // Only audio the manager started is ours to stop. Playback started by the
      // host (or by any other code) keeps running after the manager drops it.
      if (this.audioOwnedByManager && object.isPlaying)
        object.stop()

      this.audio = undefined
      this.audioDelay = 0
      this.audioDuration = undefined
      this.audioElapsed = 0
      this.audioCycleStarted = false
      this.audioOwnedByManager = false
      return this
    }
    else {
      throw new Error('MMDAnimationManager.remove: expected an MMD, Camera, or Audio.')
    }
  }

  public update(delta: number, options?: MMDUpdateOptions): this {
    this.updateAudio(delta)

    for (const [mmd, mixer] of this.models)
      this.updateMMD(mmd, mixer, delta, options)

    this.updateCamera(delta)

    return this
  }

  /** Rearms the delayed start for a fresh loop and releases owned playback. */
  private beginAudioLoop() {
    this.audioCycleStarted = false

    if (this.audioOwnedByManager && this.audio?.isPlaying)
      this.audio.stop()

    this.audioOwnedByManager = false
  }

  /** Starts the managed soundtrack once per loop at `delayTime`, inside its audible window. */
  private startAudioWithinWindow(audio: Audio) {
    if (this.audioCycleStarted)
      return

    const audioEnd = this.audioDuration == null
      ? Number.POSITIVE_INFINITY
      : this.audioDelay + this.audioDuration

    // The window is [delay, delay + bufferDuration]; the trailing silence of
    // the global loop (after audioEnd and before duration) never starts it.
    if (this.audioElapsed < this.audioDelay || this.audioElapsed > audioEnd)
      return

    this.audioCycleStarted = true

    // If the audio is already playing (e.g. started externally after being
    // registered), do not issue play() and do not claim ownership of it.
    if (!audio.isPlaying) {
      audio.play()
      this.audioOwnedByManager = true
    }
  }

  private updateAudio(delta: number) {
    const audio = this.audio
    if (audio == null)
      return

    this.audioElapsed += delta

    if (this.duration != null) {
      // Close every global loop boundary crossed by this step (a stalled tab
      // or a seek may span several loops at once).
      while (this.audioElapsed >= this.duration) {
        this.audioElapsed -= this.duration
        this.beginAudioLoop()
      }
    }

    this.startAudioWithinWindow(audio)
  }

  private updateCamera(delta: number) {
    const { camera, cameraMixer, cameraTarget } = this
    if (camera == null || cameraMixer == null || cameraTarget == null)
      return

    cameraMixer.update(delta)

    // FOV (and any other projection parameter) is animated by the mixer.
    const cameraWithProjection = camera as Camera & { updateProjectionMatrix?: () => void }
    cameraWithProjection.updateProjectionMatrix?.()

    // Re-anchor the look-at up vector to the canonical world up on every
    // frame. For clips that author a rotation track, seed from the freshly
    // animated quaternion so authored roll is preserved; for look-at-only
    // clips using the previous look-at result would feed roll back into the
    // next frame and make the orientation drift across loops.
    camera.up.set(0, 1, 0)
    if (this.cameraRotationTrack)
      camera.up.applyQuaternion(camera.quaternion)

    camera.lookAt(cameraTarget.position)
  }

  private updateMMD(
    mmd: MMD,
    mixer: AnimationMixer,
    delta: number,
    options?: MMDUpdateOptions,
  ) {
    let skeletalAnimationLooped = false
    const onLoop = (event: { action: { getClip: () => AnimationClip } }) => {
      if (!clipHasBoneTrack(event.action.getClip())) {
        return
      }

      skeletalAnimationLooped = true
    }

    mmd.beforeUpdate()
    mixer.addEventListener('loop', onLoop)
    try {
      mixer.update(delta)
    }
    finally {
      mixer.removeEventListener('loop', onLoop)
    }

    mmd.updateAnimation(mixer)
    mmd.beforePhysics(options)

    // A loop returns the bones to the loop-start pose and a long step (a seek,
    // a stalled tab) lands far from the simulated state; either way the physics
    // must re-anchor to the pose that was just evaluated. A normal frame step
    // is too small to disturb the continuous simulation and must not reset.
    if (skeletalAnimationLooped || Math.abs(delta) > PHYSICS_RESET_STEP)
      mmd.physics?.reset?.()

    // The reset above still runs on a physics-disabled frame so no stale
    // simulation state is carried into the next enabled frame; only the step
    // itself is skipped.
    if (options?.physics !== false)
      mmd.physics?.update(delta)

    mmd.afterPhysics(options)
  }
}
