const PATCHED_GET_CONTEXT_FLAG = '__swiftrouteGoogle3DGetContextPatched';
const PATCHED_GL_CONTEXT_FLAG = '__swiftrouteGoogle3DClearPatched';

type PatchedGetContext = HTMLCanvasElement['getContext'] & {
  [PATCHED_GET_CONTEXT_FLAG]?: boolean;
};

type PatchedWebGLContext = (WebGLRenderingContext | WebGL2RenderingContext) & {
  [PATCHED_GL_CONTEXT_FLAG]?: boolean;
};

export function shouldPatchGoogle3DWebGLContext(
  contextType: string,
  attrs?: WebGLContextAttributes | null,
): boolean {
  if (contextType !== 'webgl2' && contextType !== 'webgl') {
    return false;
  }
  return Boolean(attrs && attrs.alpha === false && attrs.premultipliedAlpha === false);
}

export function buildTransparentGoogle3DContextAttributes(
  attrs?: WebGLContextAttributes | null,
): WebGLContextAttributes {
  return {
    ...(attrs ?? {}),
    alpha: true,
    premultipliedAlpha: true,
  };
}

export function isBlackClearColor(r: number, g: number, b: number): boolean {
  return r === 0 && g === 0 && b === 0;
}

export function patchWebGLClearForWhiteBackdrop(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
): void {
  const ctx = gl as PatchedWebGLContext;
  if (ctx[PATCHED_GL_CONTEXT_FLAG]) {
    return;
  }
  ctx[PATCHED_GL_CONTEXT_FLAG] = true;

  let boundDrawFramebuffer: WebGLFramebuffer | null = null;
  let lastClearColor: [number, number, number, number] = [0, 0, 0, 1];

  const origBindFramebuffer = ctx.bindFramebuffer.bind(ctx);
  const origClearColor = ctx.clearColor.bind(ctx);
  const origClear = ctx.clear.bind(ctx);

  ctx.bindFramebuffer = function patchedBindFramebuffer(
    target: number,
    framebuffer: WebGLFramebuffer | null,
  ): void {
    const drawTarget =
      'DRAW_FRAMEBUFFER' in ctx ? (ctx as WebGL2RenderingContext).DRAW_FRAMEBUFFER : undefined;
    if (target === ctx.FRAMEBUFFER || (drawTarget !== undefined && target === drawTarget)) {
      boundDrawFramebuffer = framebuffer ?? null;
    }
    origBindFramebuffer(target, framebuffer);
  };

  ctx.clearColor = function patchedClearColor(r: number, g: number, b: number, a: number): void {
    lastClearColor = [r, g, b, a];
    if (boundDrawFramebuffer === null && isBlackClearColor(r, g, b)) {
      origClearColor(0, 0, 0, 0);
      return;
    }
    origClearColor(r, g, b, a);
  };

  ctx.clear = function patchedClear(mask: number): void {
    if (
      (mask & ctx.COLOR_BUFFER_BIT) !== 0 &&
      isBlackClearColor(lastClearColor[0], lastClearColor[1], lastClearColor[2])
    ) {
      origClearColor(0, 0, 0, boundDrawFramebuffer === null ? 0 : lastClearColor[3]);
    }
    origClear(mask);
  };

  if ('clearBufferfv' in ctx && typeof ctx.clearBufferfv === 'function') {
    const gl2 = ctx as WebGL2RenderingContext;
    const origClearBufferfv = gl2.clearBufferfv.bind(gl2);
    gl2.clearBufferfv = function patchedClearBufferfv(
      buffer: number,
      drawbuffer: number,
      values: Float32List,
      srcOffset?: number,
    ): void {
      const offset = srcOffset ?? 0;
      if (
        boundDrawFramebuffer === null &&
        buffer === gl2.COLOR &&
        drawbuffer === 0 &&
        values.length >= offset + 3 &&
        isBlackClearColor(values[offset], values[offset + 1], values[offset + 2])
      ) {
        origClearBufferfv(buffer, drawbuffer, [0, 0, 0, 0], 0);
        return;
      }
      origClearBufferfv(buffer, drawbuffer, values, srcOffset);
    };
  }
}

export function installGoogle3DWhiteBackdrop(): void {
  if (typeof HTMLCanvasElement === 'undefined') {
    return;
  }

  const proto = HTMLCanvasElement.prototype;
  const currentGetContext = proto.getContext as PatchedGetContext;
  if (currentGetContext[PATCHED_GET_CONTEXT_FLAG]) {
    return;
  }

  const patchedGetContext = function getContextWithWhiteBackdrop(
    this: HTMLCanvasElement,
    contextId: string,
    options?: unknown,
  ): RenderingContext | null {
    const attrs =
      options && typeof options === 'object' ? (options as WebGLContextAttributes) : undefined;

    if (shouldPatchGoogle3DWebGLContext(contextId, attrs)) {
      const ctx = currentGetContext.call(
        this,
        contextId as 'webgl2',
        buildTransparentGoogle3DContextAttributes(attrs),
      );
      if (ctx) {
        patchWebGLClearForWhiteBackdrop(ctx as WebGL2RenderingContext);
      }
      return ctx;
    }

    return currentGetContext.call(this, contextId as '2d', options as CanvasRenderingContext2DSettings);
  } as PatchedGetContext;

  patchedGetContext[PATCHED_GET_CONTEXT_FLAG] = true;
  proto.getContext = patchedGetContext as HTMLCanvasElement['getContext'];
}
