import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransparentGoogle3DContextAttributes,
  isBlackClearColor,
  patchWebGLClearForWhiteBackdrop,
  shouldPatchGoogle3DWebGLContext,
} from './google3dBackdrop';

test('shouldPatchGoogle3DWebGLContext targets only Google Maps 3D non-alpha non-premultiplied WebGL contexts', () => {
  assert.equal(
    shouldPatchGoogle3DWebGLContext('webgl2', { alpha: false, premultipliedAlpha: false }),
    true,
  );
  assert.equal(
    shouldPatchGoogle3DWebGLContext('webgl', { alpha: false, premultipliedAlpha: false }),
    true,
  );
  // Three.js Solar Earth omits premultipliedAlpha (defaults to true) and must remain untouched
  assert.equal(shouldPatchGoogle3DWebGLContext('webgl2', { alpha: false }), false);
  assert.equal(
    shouldPatchGoogle3DWebGLContext('webgl2', { alpha: true, premultipliedAlpha: false }),
    false,
  );
  assert.equal(shouldPatchGoogle3DWebGLContext('2d', { alpha: false }), false);
});

test('buildTransparentGoogle3DContextAttributes preserves existing attributes while enabling alpha compositing', () => {
  const result = buildTransparentGoogle3DContextAttributes({
    alpha: false,
    depth: true,
    stencil: true,
    antialias: false,
    premultipliedAlpha: false,
    powerPreference: 'high-performance',
  });

  assert.equal(result.alpha, true);
  assert.equal(result.premultipliedAlpha, true);
  assert.equal(result.depth, true);
  assert.equal(result.stencil, true);
  assert.equal(result.antialias, false);
  assert.equal(result.powerPreference, 'high-performance');
});

test('isBlackClearColor matches pure black clear calls only', () => {
  assert.equal(isBlackClearColor(0, 0, 0), true);
  assert.equal(isBlackClearColor(1, 1, 1), false);
  assert.equal(isBlackClearColor(0.05, 0, 0), false);
});

test('patchWebGLClearForWhiteBackdrop makes default framebuffer black clears transparent while preserving offscreen FBO clears', () => {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const fakeFbo = {} as WebGLFramebuffer;

  const mockGl = {
    FRAMEBUFFER: 0x8d40,
    DRAW_FRAMEBUFFER: 0x8ca9,
    COLOR_BUFFER_BIT: 0x4000,
    COLOR: 0x1800,
    bindFramebuffer(target: number, fb: WebGLFramebuffer | null) {
      calls.push({ fn: 'bindFramebuffer', args: [target, fb] });
    },
    clearColor(r: number, g: number, b: number, a: number) {
      calls.push({ fn: 'clearColor', args: [r, g, b, a] });
    },
    clear(mask: number) {
      calls.push({ fn: 'clear', args: [mask] });
    },
    clearBufferfv(buffer: number, drawbuffer: number, values: Float32List, srcOffset?: number) {
      calls.push({ fn: 'clearBufferfv', args: [buffer, drawbuffer, Array.from(values), srcOffset] });
    },
  } as unknown as WebGL2RenderingContext;

  patchWebGLClearForWhiteBackdrop(mockGl);
  // Idempotent on second call
  patchWebGLClearForWhiteBackdrop(mockGl);

  // Default framebuffer black clear -> alpha 0
  mockGl.clearColor(0, 0, 0, 1);
  mockGl.clear(0x4000);
  assert.deepEqual(calls[0], { fn: 'clearColor', args: [0, 0, 0, 0] });
  assert.deepEqual(calls[1], { fn: 'clearColor', args: [0, 0, 0, 0] });
  assert.deepEqual(calls[2], { fn: 'clear', args: [0x4000] });

  // Offscreen FBO black clear -> retains original alpha 1
  mockGl.bindFramebuffer(0x8d40, fakeFbo);
  mockGl.clearColor(0, 0, 0, 1);
  mockGl.clear(0x4000);
  assert.deepEqual(calls[4], { fn: 'clearColor', args: [0, 0, 0, 1] });
  assert.deepEqual(calls[5], { fn: 'clearColor', args: [0, 0, 0, 1] });

  // Return to default framebuffer -> clear() restores alpha 0 automatically
  mockGl.bindFramebuffer(0x8d40, null);
  mockGl.clear(0x4000);
  assert.deepEqual(calls[8], { fn: 'clearColor', args: [0, 0, 0, 0] });

  // clearBufferfv on default framebuffer turns black clear transparent without mutating input array
  const input = new Float32Array([0, 0, 0, 1]);
  mockGl.clearBufferfv(0x1800, 0, input);
  assert.deepEqual(calls[10], { fn: 'clearBufferfv', args: [0x1800, 0, [0, 0, 0, 0], 0] });
  assert.deepEqual(Array.from(input), [0, 0, 0, 1]);
});
