import { type Intersection, Raycaster } from './Raycaster.js';
import type { Drawable } from '../drawables/Drawable.js';
import type { Vector2 } from '../../math/Vector2.js';
import type { Camera3D } from '../cameras/Camera3D.js';
import type { Viewer } from '../../Viewer.js';

export class Picker {
    readonly raycaster: Raycaster;
    private viewer: Viewer;

    constructor(viewer: Viewer) {
        this.viewer = viewer;
        this.raycaster = new Raycaster();
        this.raycaster.enableScreenSpaceTolerance = true;
    }

    /**
     * Run the ray against the scene (or the explicitly given roots) and return
     * all valid intersections sorted by distance.
     *
     * Filtering (hierarchy-inherited visibility and interaction layers) happens
     * inside {@link Raycaster} traversal, so every caller shares exactly the same
     * eligible candidate set. The result array is created per call; the Picker
     * keeps no candidate list or traversal scratch between picks, which keeps
     * consecutive picks isolated and prevents candidate/memory growth.
     */
    private collectIntersections(objects?: Drawable[]): Intersection[] {
        // The Raycaster entry points sort the returned array by distance.
        // A truthy `objects` list (including an empty one) is an explicit
        // request to test only those roots; only `undefined` falls back to
        // the whole scene.
        const intersects: Intersection[] = [];
        if (objects) {
            return this.raycaster.intersectObjects(objects, true, intersects);
        }

        const scene = this.viewer.getScene();
        if (scene) {
            return this.raycaster.raycastScene(scene, intersects);
        }
        return intersects;
    }

    /**
     * Pick objects under the given screen coordinates.
     *
     * @param coordinates screen position in camera NDC coordinates.
     * @param camera camera used to build the picking ray.
     * @param pickFirst when `true`, only the nearest intersection is returned.
     *        It is guaranteed to be the first entry of the complete sorted
     *        intersection list returned when `pickFirst` is `false`.
     * @param objects optional explicit root drawables to test instead of the
     *        whole scene.
     */
    pick(coordinates: Vector2, camera: Camera3D, pickFirst: boolean = false, objects?: Drawable[]): Intersection[] {
        if (this.viewer.isDestroyed) {
            return [];
        }
        this.raycaster.setFromCamera(coordinates, camera, this.viewer.canvasContainer.clientHeight);

        const intersections = this.collectIntersections(objects);
        if (!pickFirst) {
            return intersections;
        }
        return intersections.length > 0 ? [intersections[0]] : [];
    }

    /**
     * Return only the nearest intersection for the ray currently configured on
     * {@link Picker.raycaster} (normally configured by a preceding
     * {@link Picker.pick} call). The result is exactly the first item of the
     * full sorted intersection list for the same ray and filter rules.
     */
    pickFirst(camera: Camera3D, objects?: Drawable[]): Intersection[] {
        if (this.viewer.isDestroyed) {
            return [];
        }
        // The camera is kept for API compatibility; `setFromCamera` (invoked by
        // `pick`) has already recorded it together with the view height used
        // for screen-space tolerance.
        if (this.raycaster._camera === null) {
            this.raycaster._camera = camera;
        }

        const intersections = this.collectIntersections(objects);
        return intersections.length > 0 ? [intersections[0]] : [];
    }
}
