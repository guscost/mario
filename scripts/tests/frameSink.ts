import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAreaData } from '../../src/areaPointer'
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../../src/backgroundRenderer'
import { FrameRenderer } from '../../src/frameRenderer'
import { Canvas2dFrameSink, WebglFrameSink, type FrameSink } from '../../src/frameSink'
import { NES_PALETTE_RGBA32 } from '../../src/paletteModel'
import { WorldOneGame } from '../../src/worldOneGame'
import './helpers'

const PIXELS = CANVAS_WIDTH * CANVAS_HEIGHT

/** Minimal WebGLRenderingContext stand-in recording every call. */
class FakeGl {
  readonly calls: string[] = []
  readonly uploads: { width: number; height: number; bytes: Uint8Array }[] = []
  drawingBufferWidth = 512
  drawingBufferHeight = 480
  VERTEX_SHADER = 0x8b31
  FRAGMENT_SHADER = 0x8b30
  COMPILE_STATUS = 0x8b81
  LINK_STATUS = 0x8b82
  TEXTURE_2D = 0x0de1
  TEXTURE_MIN_FILTER = 0x2801
  TEXTURE_MAG_FILTER = 0x2800
  TEXTURE_WRAP_S = 0x2802
  TEXTURE_WRAP_T = 0x2803
  NEAREST = 0x2600
  CLAMP_TO_EDGE = 0x812f
  RGBA = 0x1908
  UNSIGNED_BYTE = 0x1401
  ARRAY_BUFFER = 0x8892
  STATIC_DRAW = 0x88e4
  FLOAT = 0x1406
  TRIANGLE_STRIP = 0x0005
  private nextId = 1

  private record(name: string): void {
    this.calls.push(name)
  }

  createShader(): WebGLShader {
    this.record('createShader')
    return {} as WebGLShader
  }
  shaderSource(): void { this.record('shaderSource') }
  compileShader(): void { this.record('compileShader') }
  getShaderParameter(): boolean { this.record('getShaderParameter'); return true }
  getShaderInfoLog(): string { return '' }
  deleteShader(): void { this.record('deleteShader') }
  createProgram(): WebGLProgram {
    this.record('createProgram')
    return {} as WebGLProgram
  }
  attachShader(): void { this.record('attachShader') }
  linkProgram(): void { this.record('linkProgram') }
  getProgramParameter(): boolean { this.record('getProgramParameter'); return true }
  getProgramInfoLog(): string { return '' }
  deleteProgram(): void { this.record('deleteProgram') }
  getAttribLocation(): number { this.record('getAttribLocation'); return 0 }
  getUniformLocation(): WebGLUniformLocation { this.record('getUniformLocation'); return {} as WebGLUniformLocation }
  createTexture(): WebGLTexture {
    this.record('createTexture')
    return {} as WebGLTexture
  }
  bindTexture(): void { this.record('bindTexture') }
  texParameteri(): void { this.record('texParameteri') }
  texImage2D(): void { this.record('texImage2D') }
  texSubImage2D(_t: number, _l: number, _x: number, _y: number, width: number, height: number, _f: number, _ty: number, pixels: Uint8Array): void {
    this.record('texSubImage2D')
    this.uploads.push({ width, height, bytes: new Uint8Array(pixels) })
  }
  createBuffer(): WebGLBuffer {
    this.record('createBuffer')
    return {} as WebGLBuffer
  }
  bindBuffer(): void { this.record('bindBuffer') }
  bufferData(): void { this.record('bufferData') }
  deleteTexture(): void { this.record('deleteTexture') }
  deleteBuffer(): void { this.record('deleteBuffer') }
  useProgram(): void { this.record('useProgram') }
  uniform1i(): void { this.record('uniform1i') }
  enableVertexAttribArray(): void { this.record('enableVertexAttribArray') }
  vertexAttribPointer(): void { this.record('vertexAttribPointer') }
  viewport(): void { this.record('viewport') }
  drawArrays(): void { this.record('drawArrays') }
  getExtension(): { loseContext(): void } | null {
    this.record('getExtension')
    return { loseContext: () => this.calls.push('loseContext') }
  }
}

function fakeCanvas(): HTMLCanvasElement {
  return {} as HTMLCanvasElement
}

test('WebglFrameSink initializes a NEAREST texture and uploads each frame once', () => {
  const gl = new FakeGl()
  const sink = new WebglFrameSink(fakeCanvas(), gl as unknown as WebGLRenderingContext)
  assert.ok(gl.calls.includes('texImage2D'), 'initial empty texture allocated')
  assert.equal(gl.calls.filter(c => c === 'texParameteri').length, 4, 'min/mag filter and wrap modes set')

  const pixels = new Uint32Array(PIXELS)
  pixels[0] = 0x11223344
  pixels[PIXELS - 1] = 0xaabbccdd
  sink.present(pixels)
  assert.equal(gl.uploads.length, 1)
  assert.equal(gl.uploads[0].width, CANVAS_WIDTH)
  assert.equal(gl.uploads[0].height, CANVAS_HEIGHT)
  assert.equal(gl.uploads[0].bytes.length, PIXELS * 4)
  assert.deepEqual([...gl.uploads[0].bytes.slice(0, 4)], [0x44, 0x33, 0x22, 0x11], 'little-endian RGBA byte order preserved')
  assert.deepEqual([...gl.uploads[0].bytes.slice(-4)], [0xdd, 0xcc, 0xbb, 0xaa])
  assert.equal(gl.calls.filter(c => c === 'drawArrays').length, 1, 'one fullscreen quad per present')
  assert.ok(gl.calls.includes('viewport'), 'viewport follows the drawing buffer, not the 256x240 framebuffer')

  sink.dispose()
  assert.ok(gl.calls.includes('deleteTexture') && gl.calls.includes('deleteBuffer') && gl.calls.includes('deleteProgram'))
  assert.ok(gl.calls.includes('loseContext'))
  assert.throws(() => sink.present(pixels), /disposed/)
})

test('WebglFrameSink rejects a null context', () => {
  const noGlCanvas = { getContext: () => null } as unknown as HTMLCanvasElement
  assert.throws(() => new WebglFrameSink(noGlCanvas), /not available/)
})

test('Canvas2dFrameSink copies pixels into a single reusable ImageData', () => {
  const backing = new Uint8ClampedArray(PIXELS * 4)
  let createCount = 0
  let putCount = 0
  const ctx = {
    createImageData(width: number, height: number): ImageData {
      createCount++
      assert.equal(width, CANVAS_WIDTH)
      assert.equal(height, CANVAS_HEIGHT)
      return { width, height, colorSpace: 'srgb', data: backing }
    },
    putImageData(image: ImageData, x: number, y: number) {
      putCount++
      assert.equal(image.data, backing)
      assert.deepEqual([x, y], [0, 0])
    },
  }
  const sink = new Canvas2dFrameSink(fakeCanvas(), ctx as unknown as CanvasRenderingContext2D)
  const first = new Uint32Array(PIXELS).fill(0x01020304)
  const second = new Uint32Array(PIXELS).fill(0x05060708)
  sink.present(first)
  assert.equal(new Uint32Array(backing.buffer)[0], 0x01020304)
  sink.present(second)
  assert.equal(new Uint32Array(backing.buffer)[0], 0x05060708)
  assert.equal(createCount, 1, 'one ImageData reused across presents')
  assert.equal(putCount, 2)
  sink.dispose()
})

test('FrameRenderer.renderToSink uploads the same pixels as the 2D render path', () => {
  const titleArea = resolveAreaData(0, 0)
  const game = new WorldOneGame(titleArea)
  game.screen = 'title'
  const renderer = new FrameRenderer(titleArea, game)

  const captured: Uint32Array[] = []
  const sink: FrameSink = {
    present(pixels32: Uint32Array) { captured.push(new Uint32Array(pixels32)) },
    dispose() {},
  }
  renderer.renderToSink(sink, game)
  assert.equal(captured.length, 1)
  assert.equal(captured[0].length, PIXELS)
  assert.equal(captured[0][193 * 256 + 48], NES_PALETTE_RGBA32[0x16], 'standing Mario reaches the sink')

  // The 2D path must produce byte-identical pixels for the same state.
  const backing = new Uint8ClampedArray(PIXELS * 4)
  const ctx = {
    createImageData: (width: number, height: number): ImageData =>
      ({ width, height, colorSpace: 'srgb', data: backing }),
    putImageData: () => {},
  }
  renderer.render(ctx, game)
  assert.deepEqual(new Uint32Array(backing.buffer), captured[0])
})
