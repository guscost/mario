/**
 * Frame sinks: the final upload of the composited 256x240 framebuffer.
 *
 * `FrameRenderer` rasterizes into a reusable `Uint32Array` framebuffer; a
 * sink only moves those bytes to the screen. The WebGL sink uploads the
 * framebuffer as a texture and draws a fullscreen quad with nearest-neighbor
 * filtering, so the CPU rasterizer (and its TAS-parity semantics) is
 * unchanged. The 2D sink keeps the previous `putImageData` behavior and is
 * the fallback when WebGL is unavailable.
 */
import { CANVAS_HEIGHT, CANVAS_WIDTH } from './backgroundRenderer'

export interface FrameSink {
  /** Uploads one composited frame. `pixels32` is row-major, top row first. */
  present(pixels32: Uint32Array): void
  /** Releases GPU resources. The sink must not be used afterwards. */
  dispose(): void
}

const VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_position.x * 0.5 + 0.5, 1.0 - (a_position.y * 0.5 + 0.5));
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`

const FRAGMENT_SHADER = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_texture;
void main() {
  gl_FragColor = texture2D(u_texture, v_uv);
}
`

// Fullscreen triangle strip: two triangles covering the clip-space quad.
const QUAD_VERTICES = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (shader === null) throw new Error('WebGL shader creation failed')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`WebGL shader compile failed: ${log}`)
  }
  return shader
}

function linkProgram(gl: WebGLRenderingContext, vertex: WebGLShader, fragment: WebGLShader): WebGLProgram {
  const program = gl.createProgram()
  if (program === null) throw new Error('WebGL program creation failed')
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(`WebGL program link failed: ${log}`)
  }
  return program
}

export class WebglFrameSink implements FrameSink {
  private readonly gl: WebGLRenderingContext
  private readonly program: WebGLProgram
  private readonly texture: WebGLTexture
  private readonly buffer: WebGLBuffer
  private readonly positionLocation: number
  private readonly textureLocation: WebGLUniformLocation | null
  private disposed = false

  constructor(canvas: HTMLCanvasElement, gl?: WebGLRenderingContext | null) {
    const context = gl ?? canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false })
    if (context === null) throw new Error('WebGL is not available')
    this.gl = context
    this.program = linkProgram(
      context,
      compileShader(context, context.VERTEX_SHADER, VERTEX_SHADER),
      compileShader(context, context.FRAGMENT_SHADER, FRAGMENT_SHADER),
    )
    this.positionLocation = context.getAttribLocation(this.program, 'a_position')
    this.textureLocation = context.getUniformLocation(this.program, 'u_texture')

    this.texture = context.createTexture()
    if (this.texture === null) throw new Error('WebGL texture creation failed')
    context.bindTexture(context.TEXTURE_2D, this.texture)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.NEAREST)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.NEAREST)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE)
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE)
    context.texImage2D(context.TEXTURE_2D, 0, context.RGBA, CANVAS_WIDTH, CANVAS_HEIGHT, 0, context.RGBA, context.UNSIGNED_BYTE, null)

    this.buffer = context.createBuffer()
    if (this.buffer === null) throw new Error('WebGL buffer creation failed')
    context.bindBuffer(context.ARRAY_BUFFER, this.buffer)
    context.bufferData(context.ARRAY_BUFFER, QUAD_VERTICES, context.STATIC_DRAW)
  }

  present(pixels32: Uint32Array): void {
    if (this.disposed) throw new Error('WebGL frame sink has been disposed')
    const gl = this.gl
    // The framebuffer is little-endian RGBA in memory (see NES_PALETTE_RGBA32),
    // which matches WebGL's RGBA/UNSIGNED_BYTE byte order on every platform.
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels32.buffer, pixels32.byteOffset, pixels32.byteLength))
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.useProgram(this.program)
    gl.uniform1i(this.textureLocation, 0)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer)
    gl.enableVertexAttribArray(this.positionLocation)
    gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 0, 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    gl.deleteTexture(this.texture)
    gl.deleteBuffer(this.buffer)
    gl.deleteProgram(this.program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

export class Canvas2dFrameSink implements FrameSink {
  private readonly ctx: CanvasRenderingContext2D
  private readonly image: ImageData
  private readonly pixels32: Uint32Array

  constructor(canvas: HTMLCanvasElement, ctx?: CanvasRenderingContext2D | null) {
    const context = ctx ?? canvas.getContext('2d')
    if (context === null) throw new Error('Canvas 2D context is not available')
    this.ctx = context
    this.image = context.createImageData(CANVAS_WIDTH, CANVAS_HEIGHT)
    this.pixels32 = new Uint32Array(this.image.data.buffer, this.image.data.byteOffset, CANVAS_WIDTH * CANVAS_HEIGHT)
  }

  present(pixels32: Uint32Array): void {
    this.pixels32.set(pixels32)
    this.ctx.putImageData(this.image, 0, 0)
  }

  dispose(): void {}
}

/** Prefers WebGL; falls back to the 2D `putImageData` sink when unavailable. */
export function createFrameSink(canvas: HTMLCanvasElement): FrameSink {
  try {
    return new WebglFrameSink(canvas)
  } catch {
    return new Canvas2dFrameSink(canvas)
  }
}
