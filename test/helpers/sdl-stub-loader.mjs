/*
 * Loader hook that resolves @kmamal/sdl (and node-hid) to a stub module, so
 * the windowed player can be driven in a process with no display, no audio
 * device and no USB hardware. The stubs return whatever the probe put on
 * globalThis, which lets the probe own the fake window, controllers and
 * pedals.
 *
 * Both are stubbed unconditionally. The hook's own code runs on the loader
 * thread, where globalThis is NOT the probe's, so it cannot check whether a
 * fake was installed; the returned module SOURCE is evaluated in the main
 * realm, so reading the global there is what makes it work. A probe that sets
 * no fake gets `undefined`, and the player treats that as absent hardware.
 */
const stubs = {
  '@kmamal/sdl': { url: 'wasmcart-test:sdl-stub', global: '__WASMCART_TEST_SDL__' },
  'node-hid': { url: 'wasmcart-test:hid-stub', global: '__WASMCART_TEST_HID__' },
};

export async function resolve(specifier, context, next) {
  const stub = stubs[specifier];
  if (stub) return { url: stub.url, shortCircuit: true };
  return next(specifier, context);
}

export async function load(url, context, next) {
  for (const stub of Object.values(stubs)) {
    if (url === stub.url) {
      return {
        format: 'module',
        shortCircuit: true,
        // node-hid is a CommonJS module without a default export in the real
        // package, so the player reads `.default ?? mod`; the stub matches.
        source: `export default globalThis.${stub.global};`,
      };
    }
  }
  return next(url, context);
}
