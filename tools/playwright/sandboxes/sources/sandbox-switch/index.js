import {Actor, Engine, FACTORIES, Mask, Sprite, Stage, UTILS, Vector2} from '@theatrejs/theatrejs';

import textureBlack from './assets/texture-black.png';
import textureBlue from './assets/texture-blue.png';
import textureGreen from './assets/texture-green.png';
import textureRed from './assets/texture-red.png';

/**
 * The color expected at each sampled position of a layout.
 * @typedef {Array<string>} TypeLayoutColors
 * @private
 */

/**
 * A subject rendered by the switch sandbox.
 * @typedef {object} TypeSubject
 * @property {Array<string>} $colors The expected colors (left, middle, right).
 * @property {string} [$mask] The texture of the mask to attach (if any).
 * @property {string} $texture The texture of the sprite.
 * @property {number} $x The x coordinate of the subject.
 * @private
 */

/**
 * Captures the pixels rendered by the engine at the current frame.
 * @param {HTMLCanvasElement} $canvas The canvas of the engine.
 * @returns {Array<number>}
 */
function sampleCanvas($canvas) {

    const canvas = document.createElement('canvas');
    canvas.width = $canvas.width;
    canvas.height = $canvas.height;

    const context = canvas.getContext('2d');
    const {height, width} = canvas;

    context.drawImage($canvas, 0, 0);

    return Array.from(context.getImageData(0, 0, width, height).data);
}

/**
 * Gets the dominant color rendered at the given canvas point (in a small neighborhood).
 * @param {Array<number>} $pixels The pixels of the canvas.
 * @param {number} $width The width of the canvas.
 * @param {number} $x The x coordinate.
 * @param {number} $y The y coordinate.
 * @returns {Array<number>}
 */
function sampleColor($pixels, $width, $x, $y) {

    let red = 0;
    let green = 0;
    let blue = 0;
    let count = 0;

    for (let offsetY = -2; offsetY <= 2; offsetY += 1) {

        for (let offsetX = -2; offsetX <= 2; offsetX += 1) {

            const index = ((($y + offsetY) * $width) + ($x + offsetX)) * 4;

            if (index < 0 || index >= $pixels.length) {

                continue;
            }

            red += $pixels[index];
            green += $pixels[index + 1];
            blue += $pixels[index + 2];
            count += 1;
        }
    }

    return [Math.round(red / count), Math.round(green / count), Math.round(blue / count)];
}

/**
 * Checks if the given color matches the expected primary color.
 * @param {Array<number>} $color The sampled color.
 * @param {string} $expected The expected primary color ('red', 'green', 'blue', 'black').
 * @returns {boolean}
 */
function isColor($color, $expected) {

    const [red, green, blue] = $color;

    switch ($expected) {

        case 'red': {

            return red >= 200 && green <= 55 && blue <= 55;
        }

        case 'green': {

            return green >= 200 && red <= 55 && blue <= 55;
        }

        case 'blue': {

            return blue >= 200 && red <= 55 && green <= 55;
        }

        default: {

            return red <= 55 && green <= 55 && blue <= 55;
        }
    }
}

class ActorSubject extends Actor {

    /**
     * Stores the identifier of the mask to attach to this actor (if any).
     * @type {string}
     * @private
     */
    $maskSubject;

    /**
     * Stores the sprite to use.
     * @type {Sprite}
     * @private
     */
    $spriteSubject;

    /**
     * Stores the translation to use.
     * @type {Vector2}
     * @private
     */
    $translationSubject;

    onCreate() {

        this.setSprite(this.$spriteSubject);
        this.translateTo(this.$translationSubject);

        if (typeof this.$maskSubject === 'string') {

            this.attachMask(this.$maskSubject);
        }
    }
}

/**
 * Creates an actor class configured with the given appearance.
 * @param {Sprite} $sprite The sprite to use.
 * @param {Vector2} $translation The translation to use.
 * @param {string} [$mask] The identifier of the mask to attach.
 * @returns {typeof ActorSubject}
 */
function createActorConfigured($sprite, $translation, $mask) {

    class ActorConfigured extends ActorSubject {

        onCreate() {

            this.$spriteSubject = $sprite;
            this.$translationSubject = $translation;
            this.$maskSubject = $mask;

            super.onCreate();
        }
    }

    return ActorConfigured;
}

/**
 * Creates a stage class for the given layout.
 * @param {Array<TypeSubject>} $subjects The layout to create.
 * @param {TypeLayoutColors} $colors The expected colors (left, middle, right).
 * @returns {typeof Stage}
 */
function createStageLayout($subjects, $colors) {

    /**
     * @type {Array<typeof FACTORIES.PreloadableTexture>}
     */
    const preloadables = $subjects.map(($subject) => (FACTORIES.PreloadableTexture($subject.$texture)))
    .concat($subjects.filter(($subject) => (typeof $subject.$mask === 'string')).map(($subject) => (FACTORIES.PreloadableTexture($subject.$mask))));

    class StageLayout extends FACTORIES.StageWithPreloadables(preloadables) {

        /**
         * Gets the expected colors of the layout.
         * @type {TypeLayoutColors}
         * @public
         */
        static colors = $colors;

        onCreate() {

            $subjects.forEach(($subject, $index) => {

                if (typeof $subject.$mask === 'string') {

                    this.setMask('mask-' + $index, new Mask(new Sprite({

                        $sizeTarget: new Vector2(16, 16),
                        $texture: $subject.$mask
                    })));
                }

                const Actor = createActorConfigured(new Sprite({

                    $sizeTarget: new Vector2(16, 16),
                    $texture: $subject.$texture
                }), new Vector2($subject.$x, $subject.$y), typeof $subject.$mask === 'string' ? 'mask-' + $index : undefined);

                this.createActor(Actor);
            });
        }
    }

    return StageLayout;
}

const LAYOUT_A = [

    {$colors: ['red'], $texture: textureRed, $x: -32, $y: 0},
    {$colors: ['blue'], $texture: textureBlue, $x: 0, $y: 0},
    {$colors: ['red'], $mask: textureBlack, $texture: textureRed, $x: 32, $y: 0}
];

const LAYOUT_B = [

    {$colors: ['green'], $texture: textureGreen, $x: -32, $y: 0},
    {$colors: ['blue'], $texture: textureBlue, $x: 0, $y: 0},
    {$colors: ['green'], $mask: textureBlack, $texture: textureGreen, $x: 32, $y: 0}
];

const LAYOUT_C = [

    {$colors: ['blue'], $texture: textureBlue, $x: -32, $y: 0},
    {$colors: ['red'], $mask: textureBlack, $texture: textureRed, $x: 0, $y: 0},
    {$colors: ['green'], $texture: textureGreen, $x: 32, $y: 0}
];

const StageA = createStageLayout(LAYOUT_A, ['red', 'blue', 'red']);
const StageB = createStageLayout(LAYOUT_B, ['green', 'blue', 'green']);
const StageC = createStageLayout(LAYOUT_C, ['blue', 'red', 'green']);

/**
 * Gets the expected colors of the given stage.
 * @param {typeof Stage} $stage The stage class.
 * @returns {TypeLayoutColors}
 */
function getExpected($stage) {

    return $stage.colors;
}

/**
 * Samples the first visible frame of the current stage.
 * @param {typeof Stage} $stage The stage class.
 * @returns {object}
 */
function sampleStage($stage) {

    const canvas = document.querySelector('canvas');

    const pixels = sampleCanvas(canvas);
    const {height, width} = canvas;
    const centerX = Math.floor(width / 2);
    const centerY = Math.floor(height / 2);

    const sampled = [
        sampleColor(pixels, width, centerX - 32, centerY),
        sampleColor(pixels, width, centerX, centerY),
        sampleColor(pixels, width, centerX + 32, centerY)
    ];

    const expected = getExpected($stage);

    return {
        $actual: sampled,
        $expected: expected,
        $matched: expected.every(($expectation, $index) => (isColor(sampled[$index], $expectation)))
    };
}

const starter = async () => {

    await UTILS.ready();

    const engine = new Engine({
        $framing: new Vector2(320, 240)
    });

    engine.initiate(60);

    await engine.preload(StageA);
    await engine.preload(StageB);
    await engine.preload(StageC);

    engine.createStage(StageA);

    window.$engineSwitch = engine;

    const stages = [StageA, StageB, StageC];

    const stageFor = ($index) => {

        return stages[$index % stages.length];
    };

    /**
     * Gets the preloadable sources of the given stage class.
     * @param {typeof Stage} $stage The stage class.
     * @returns {Array<string>}
     */
    const preloadablesFor = ($stage) => {

        return Array.isArray($stage.preloadables) ? $stage.preloadables : [];
    };

    /**
     * Resolves when the current stage has been committed (i.e. its class matches the given one).
     * @param {typeof Stage} $stage The expected stage class.
     * @param {number} [$timeout] The maximum time to wait (in ms).
     * @returns {Promise<boolean>}
     */
    const waitCommitted = ($stage, $timeout = 4000) => {

        /**
         * @type {Promise<boolean>}
         */
        const promise = new Promise(($resolve) => {

            const start = performance.now();

            const check = () => {

                const current = engine.stage;

                if (current instanceof Object && current.constructor === $stage) {

                    $resolve(true);

                    return;
                }

                if (performance.now() - start >= $timeout) {

                    $resolve(false);

                    return;
                }

                window.requestAnimationFrame(check);
            };

            window.requestAnimationFrame(check);
        });

        return promise;
    };

    /**
     * Switches stages the given number of times (sampling the first visible frames).
     * @param {number} $count The number of switches.
     * @param {number} $delay The delay between switches (in ms).
     * @param {boolean} [$rapid] If the switches should happen faster than the asset loading (stress).
     * @returns {Promise<Array<object>>}
     */
    const runSwitches = async ($count, $delay, $rapid = false) => {

        /**
         * @type {Array<object>}
         */
        const reports = [];

        /**
         * @param {number} $iterator The current switch index.
         * @returns {Promise<void>}
         */
        const step = async ($iterator) => {

            if ($iterator >= $count) {

                return;
            }

            const stage = stageFor($iterator);

            engine.createStage(stage);

            if ($rapid === true) {

                await UTILS.sleep(0);
            }

            const committed = await waitCommitted(stage);

            await UTILS.frame();
            await UTILS.frame();

            if ($delay > 0) {

                await UTILS.sleep($delay);
            }

            const sample = sampleStage(stage);

            reports.push({
                $actual: sample.$actual,
                $committed: committed,
                $expected: sample.$expected,
                $matched: committed && sample.$matched
            });

            await step($iterator + 1);
        };

        await step(0);

        return reports;
    };

    window.addEventListener('switch-stages', (($event) => {

        runSwitches($event.detail.count, $event.detail.delay, $event.detail.rapid === true)
        .then(($reports) => {

            window.$reportsSwitch = $reports;

            window.dispatchEvent(new CustomEvent('switch-finished'));
        })
        .catch(($error) => {

            window.$errorSwitch = String($error);

            window.dispatchEvent(new CustomEvent('switch-finished'));
        });
    }));

    window.addEventListener('switch-input-check', async () => {

        const {stage} = window.$engineSwitch;

        if (stage instanceof Stage === false) {

            window.$inputSwitch = {
                $actorCount: 0,
                $inputDown: false,
                $stageCreated: false
            };

            window.dispatchEvent(new CustomEvent('input-checked'));

            return;
        }

        const before = stage.actors.length;

        const Actor = createActorConfigured(new Sprite({

            $sizeTarget: new Vector2(16, 16),
            $texture: textureBlue
        }), new Vector2(0, 0), undefined);

        const actor = stage.createActor(Actor);

        actor.translateX(1);

        await UTILS.frame();

        window.$inputSwitch = {
            $actorCount: stage.actors.length,
            $actorCountBefore: before,
            $inputDown: window.$engineSwitch.getInput('KeyW'),
            $stageCreated: true
        };

        window.dispatchEvent(new CustomEvent('input-checked'));
    });

    window.addEventListener('memory-check', () => {

        const engineCurrent = window.$engineSwitch;
        const {stage} = engineCurrent;
        const systemRender = engineCurrent.$systemRender;

        /**
         * @type {Array<string>}
         */
        const sourcesTexture = Array.from(systemRender.$cacheTextures.keys()).filter(($source) => ($source.startsWith('data:') === false));

        const sourcesStage = (typeof stage === 'undefined') ? [] : stage.constructor.preloadables;

        window.$memorySwitch = {
            $actorsRelease: typeof stage !== 'undefined' && stage.actors.length <= 3,
            $mappingBuffersUvs: systemRender.$mappingBuffersUvs.size,
            $promisesTextures: systemRender.$promisesTextures.size,
            $sourcesFailed: systemRender.$sourcesFailed.size,
            $sourcesStage: sourcesStage.length,
            $texturesCached: systemRender.$cacheTextures.size,
            $texturesRelease: sourcesTexture.length <= sourcesStage.length
        };

        window.dispatchEvent(new CustomEvent('memory-finished'));
    });

    window.addEventListener('reenter-check', async ($event) => {

        const stage = stageFor(0);
        const {count} = $event.detail;

        /**
         * @param {number} $iterator The current iteration.
         * @returns {Promise<void>}
         */
        const step = async ($iterator) => {

            if ($iterator >= count) {

                return;
            }

            engine.createStage(stage);

            await UTILS.frame();
            await UTILS.frame();

            await step($iterator + 1);
        };

        await step(0);

        const systemRender = engine.$systemRender;
        const stageCurrent = engine.stage;

        /**
         * @type {Array<string>}
         */
        const sourcesTexture = Array.from(systemRender.$cacheTextures.keys()).filter(($source) => ($source.startsWith('data:') === false));

        window.$reloadSwitch = {
            $actors: stageCurrent instanceof Stage ? stageCurrent.actors.length : 0,
            $promisesTextures: systemRender.$promisesTextures.size,
            $sourcesFailed: systemRender.$sourcesFailed.size,
            $textures: sourcesTexture.length,
            $texturesStable: sourcesTexture.length <= preloadablesFor(stage).length
        };

        window.dispatchEvent(new CustomEvent('reenter-checked'));
    });

    window.addEventListener('terminate-check', async () => {

        const StageCurrent = engine.stage instanceof Stage ? engine.stage.constructor : StageA;

        const before = {
            $actors: engine.stage instanceof Stage ? engine.stage.actors.length : 0,
            $canvases: document.querySelectorAll('canvas').length,
            $textures: engine.$systemRender.$cacheTextures.size
        };

        engine.terminate();

        const after = {
            $canvases: document.querySelectorAll('canvas').length,
            $pending: engine.$systemRender.$promisesTextures.size,
            $stageDefined: typeof engine.stage !== 'undefined',
            $textures: engine.$systemRender.$cacheTextures.size
        };

        engine.initiate(60);

        await engine.preload(StageCurrent);

        engine.createStage(StageCurrent);

        const committed = await waitCommitted(StageCurrent);

        await UTILS.frame();
        await UTILS.frame();

        const sample = sampleStage(StageCurrent);

        window.$terminateSwitch = {
            $after: after,
            $before: before,
            $canvasesRestart: document.querySelectorAll('canvas').length,
            $committed: committed,
            $matched: committed && sample.$matched
        };

        window.dispatchEvent(new CustomEvent('terminate-checked'));
    });

    window.dispatchEvent(new CustomEvent('switch-ready'));
};

window.addEventListener('start-engine', starter, {'once': true});
