import { SIM_COLS, SIM_ROWS, type CurtainLayout, type CurtainSim } from './curtainSim';
import {
  CLOTH_FRAG,
  CLOTH_VERT,
  FABRIC_FRAG,
  FABRIC_VERT,
  RIG_FRAG,
  RIG_VERT,
  STAGE_FRAG,
  STAGE_VERT,
} from './curtainShaders';

const SEGMENTS_PER_PLEAT = 32;
/** The bar and rope are the same cloth, so their pile comes from the same texture. */
const RIG_PULL = 1 / 1.03;
const MESH_ROWS = 60;
const PILE_SIZE = 1024;
const NAP_SIZE = 256;
/** WebGL that runs on the CPU. Browsers do not reliably own up to it when asked. */
const EMULATED = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export interface CurtainLook {
  /** House lights, 0–1. */
  lights: number;
  /** Light thrown on the cloth by the filling word, 0–1. */
  glow: number;
  /** 0 closed, 1 open. */
  open: number;
  /** 0: the printed word still matches the flat page text. 1: fully shaded by the folds. */
  printLit: number;
  /** Centre x, centre y, half width, half height of the word, in px. */
  word: readonly [number, number, number, number];
  /** Centre x, centre y, radius of the emblem, in px. */
  lamp: readonly [number, number, number];
  /** How brightly the emblem lights the cloth, 0–1. */
  lampGlow: number;
}

/** Anything that can put the simulated curtain on screen. */
export interface CurtainPainter {
  /** True if the cloth should keep being redrawn while it hangs at rest. */
  readonly live: boolean;
  /** False while still getting ready. Throws if this painter cannot work here. */
  prepare(sim: CurtainSim, look: CurtainLook): boolean;
  /**
   * Prints a viewport-sized picture onto the cloth exactly where it appears right now.
   * From then on it belongs to the fabric and moves with the folds.
   */
  setPrint(picture: HTMLCanvasElement, sim: CurtainSim): void;
  draw(sim: CurtainSim, look: CurtainLook): void;
  dispose(): void;
}

class Program {
  private readonly locations = new Map<string, WebGLUniformLocation | null>();
  private readonly shaders: WebGLShader[] = [];
  readonly handle: WebGLProgram;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
  ) {
    this.handle = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(this.handle, shader);
      this.shaders.push(shader);
    }
    gl.linkProgram(this.handle);
  }

  /** Reads the link result. Blocks until the driver has finished compiling. */
  verify(): void {
    const { gl } = this;
    if (!gl.getProgramParameter(this.handle, gl.LINK_STATUS)) {
      const logs = [gl.getProgramInfoLog(this.handle), ...this.shaders.map((s) => gl.getShaderInfoLog(s))];
      throw new Error(`Curtain shader failed: ${logs.filter(Boolean).join('\n')}`);
    }
    for (const shader of this.shaders) gl.deleteShader(shader);
  }

  at(name: string): WebGLUniformLocation | null {
    let location = this.locations.get(name);
    if (location === undefined) {
      location = this.gl.getUniformLocation(this.handle, name);
      this.locations.set(name, location);
    }
    return location;
  }
}

export class CurtainRenderer implements CurtainPainter {
  readonly live = true;
  private readonly cloth: Program;
  private readonly stage: Program;
  private readonly rig: Program;
  private readonly fabric: Program;
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private readonly simTexture: WebGLTexture;
  private readonly printSimTexture: WebGLTexture;
  private pile: WebGLTexture | null = null;
  private nap: WebGLTexture | null = null;
  private print: WebGLTexture | null = null;
  private mesh: { vao: WebGLVertexArrayObject; count: number; buffers: WebGLBuffer[] } | null = null;
  private meshKey = '';
  private prepared = false;
  private fence: WebGLSync | null = null;

  /**
   * Returns null when WebGL2 is unavailable, or only emulated on the CPU.
   * `offline` accepts emulation, for rendering a single picture at leisure.
   */
  static create(canvas: HTMLCanvasElement, offline = false): CurtainRenderer | null {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      depth: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: offline,
      failIfMajorPerformanceCaveat: !offline,
    });
    if (!gl) return null;
    if (!offline) {
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      if (EMULATED.test(String(name))) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return null;
      }
    }
    return new CurtainRenderer(gl, offline ? 0.5 : 1);
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly fabricScale: number,
  ) {
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as typeof this.parallel;
    this.cloth = new Program(gl, CLOTH_VERT, CLOTH_FRAG);
    this.stage = new Program(gl, STAGE_VERT, STAGE_FRAG);
    this.rig = new Program(gl, RIG_VERT, RIG_FRAG);
    this.fabric = new Program(gl, FABRIC_VERT, FABRIC_FRAG);
    this.simTexture = this.dataTexture();
    this.printSimTexture = this.dataTexture();
  }

  /**
   * False while the driver is still compiling, so the page never stalls on it.
   * The first true return finishes set-up; throws if the shaders are rejected.
   */
  prepare(): boolean {
    if (this.prepared) return true;
    const { gl, parallel } = this;
    const programs = [this.cloth, this.stage, this.rig, this.fabric];
    if (
      parallel &&
      programs.some((p) => !gl.getProgramParameter(p.handle, parallel.COMPLETION_STATUS_KHR))
    ) {
      return false;
    }
    for (const program of programs) program.verify();
    this.pile = this.bakeFabric(0, PILE_SIZE * this.fabricScale);
    this.nap = this.bakeFabric(1, NAP_SIZE * this.fabricScale);
    this.prepared = true;
    return true;
  }

  setPrint(picture: HTMLCanvasElement, sim: CurtainSim): void {
    const { gl } = this;
    this.print ??= gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.print);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.sharpen();
    this.uploadSim(this.printSimTexture, sim);
  }

  /** Place of the flybar and its rope, as seen by the cloth shader. */
  private rigging(sim: CurtainSim): [number, number, number, number] {
    const { layout } = sim;
    const { barY, gap, pulley, gather } = layout;
    return [layout.top - barY * layout.height, gap, pulley, gather];
  }

  draw(sim: CurtainSim, look: CurtainLook): void {
    const { gl, cloth, stage } = this;
    const { layout } = sim;
    this.uploadSim(this.simTexture, sim);
    this.ensureMesh(layout);
    if (!this.mesh) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.bind(0, this.simTexture);

    if (look.open > 0) {
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(stage.handle);
      gl.uniform1i(stage.at('u_sim'), 0);
      gl.uniform2i(stage.at('u_grid'), SIM_COLS, SIM_ROWS);
      gl.uniform2f(stage.at('u_view'), layout.width, layout.height);
      gl.uniform4f(stage.at('u_edges'), layout.lead[0], layout.lead[1], layout.top, layout.drop);
      gl.uniform1f(stage.at('u_open'), look.open);
      gl.bindVertexArray(this.mesh.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // The flybar and its gathered stacks hang above the cloth.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.rig.handle);
    this.bind(0, this.simTexture);
    this.bind(1, this.pile);
    gl.uniform1i(this.rig.at('u_sim'), 0);
    gl.uniform1i(this.rig.at('u_pile'), 1);
    gl.uniform4f(this.rig.at('u_rig'), ...this.rigging(sim));
    gl.uniform1f(this.rig.at('u_pull'), sim.openness * layout.travel);
    gl.uniform2f(this.rig.at('u_view'), layout.width, layout.height);
    gl.uniform2f(this.rig.at('u_hem'), sim.hem[0], sim.hem[1]);
    gl.bindVertexArray(this.mesh.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(cloth.handle);
    this.bind(1, this.printSimTexture);
    this.bind(2, this.pile);
    this.bind(3, this.nap);
    this.bind(4, this.print);
    gl.uniform1i(cloth.at('u_sim'), 0);
    gl.uniform1i(cloth.at('u_printSim'), 1);
    gl.uniform1i(cloth.at('u_pile'), 2);
    gl.uniform1i(cloth.at('u_nap'), 3);
    gl.uniform1i(cloth.at('u_print'), 4);
    gl.uniform2i(cloth.at('u_grid'), SIM_COLS, SIM_ROWS);
    gl.uniform2f(cloth.at('u_view'), layout.width, layout.height);
    gl.uniform1f(cloth.at('u_pitch'), layout.pitch);
    gl.uniform1f(cloth.at('u_camera'), 1.7 * Math.max(layout.width, layout.height));
    gl.uniform1f(cloth.at('u_frontLead'), layout.lead[0]);
    gl.uniform4f(cloth.at('u_rig'), ...this.rigging(sim));
    gl.uniform1f(cloth.at('u_pull'), sim.openness * layout.travel * RIG_PULL);
    gl.uniform1f(cloth.at('u_seamX'), layout.lead[0]);
    gl.uniform1f(cloth.at('u_lights'), look.lights);
    gl.uniform1f(cloth.at('u_glow'), look.glow);
    gl.uniform1f(cloth.at('u_open'), look.open);
    gl.uniform1f(cloth.at('u_printed'), this.print ? 1 : 0);
    gl.uniform1f(cloth.at('u_printLit'), look.printLit);
    gl.uniform4f(cloth.at('u_word'), ...look.word);
    gl.uniform4f(cloth.at('u_lamp'), ...look.lamp, look.lampGlow);

    gl.bindVertexArray(this.mesh.vao);
    for (const half of [0, 1] as const) {
      gl.uniform1i(cloth.at('u_half'), half);
      gl.uniform4f(
        cloth.at('u_cloth'),
        layout.lead[half],
        layout.length[half],
        layout.top,
        layout.drop,
      );
      gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  }

  /** True once everything drawn so far has actually been rendered. */
  finished(): boolean {
    const { gl } = this;
    this.fence ??= gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return !this.fence || gl.getSyncParameter(this.fence, gl.SYNC_STATUS) === gl.SIGNALED;
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private bind(unit: number, texture: WebGLTexture | null): void {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
  }

  private dataTexture(): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SIM_COLS, SIM_ROWS * 2);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
      gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    }
    return texture;
  }

  private uploadSim(texture: WebGLTexture, sim: CurtainSim): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, SIM_COLS, SIM_ROWS * 2, gl.RGBA, gl.FLOAT, sim.state,
    );
  }

  private sharpen(): void {
    const { gl } = this;
    const ext = gl.getExtension('EXT_texture_filter_anisotropic');
    if (!ext) return;
    const max = gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
    gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
  }

  private bakeFabric(kind: 0 | 1, size: number): WebGLTexture {
    const { gl, fabric } = this;
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, Math.log2(size) + 1, gl.RGBA8, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.sharpen();

    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0,
    );
    gl.viewport(0, 0, size, size);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(fabric.handle);
    gl.uniform1i(fabric.at('u_kind'), kind);
    gl.uniform1f(fabric.at('u_texel'), 1 / size);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.generateMipmap(gl.TEXTURE_2D);
    return texture;
  }

  /** One grid shared by both halves, dense enough for every pleat to stay round. */
  private ensureMesh(layout: CurtainLayout): void {
    const { gl } = this;
    const pleats = Math.max(...layout.length) / layout.pitch;
    const cols = Math.min(900, Math.ceil(pleats * SEGMENTS_PER_PLEAT));
    const key = String(cols);
    if (this.mesh && key === this.meshKey) return;
    if (this.mesh) {
      gl.deleteVertexArray(this.mesh.vao);
      for (const buffer of this.mesh.buffers) gl.deleteBuffer(buffer);
    }
    this.meshKey = key;

    const vertices = new Float32Array((cols + 1) * (MESH_ROWS + 1) * 2);
    const indices = new Uint16Array(cols * MESH_ROWS * 6);
    let v = 0;
    for (let row = 0; row <= MESH_ROWS; row++) {
      for (let col = 0; col <= cols; col++) {
        vertices[v++] = col / cols;
        vertices[v++] = row / MESH_ROWS;
      }
    }
    let i = 0;
    for (let row = 0; row < MESH_ROWS; row++) {
      for (let col = 0; col < cols; col++) {
        const a = row * (cols + 1) + col;
        const b = a + cols + 1;
        indices.set([a, b, a + 1, a + 1, b, b + 1], i);
        i += 6;
      }
    }

    const vao = gl.createVertexArray()!;
    const vertexBuffer = gl.createBuffer()!;
    const indexBuffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.mesh = { vao, count: indices.length, buffers: [vertexBuffer, indexBuffer] };
  }
}
