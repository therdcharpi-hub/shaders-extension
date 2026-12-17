(function (Scratch) {
    'use strict'
    if (!Scratch.extensions.unsandboxed) throw new Error('Shaders must run unsandboxed!')

    const vm = Scratch.vm, runtime = vm.runtime

    const MOSH = {block: 16, range: 12, inertia: .72, gain: 1.3, residual: .2, strict: .1, screen: {heal: .01, luma: .3}, sprite: {heal: .03, push: 1, luma: .3}}
    const TRAIL = {fade: .9, every: 4, alpha: .6}
    const GLSL = {
        vert: `attribute vec2 a_position; varying vec2 v_uv;
void main () { v_uv = a_position * .5 + .5; gl_Position = vec4(a_position, 0., 1.); }`,
        motion: `precision highp float;
uniform sampler2D u_cur, u_prev, u_mvPrev;
uniform vec2 u_res, u_grid;
uniform float u_block, u_range, u_inertia, u_gain, u_fresh, u_strict;
float L (sampler2D t, vec2 px) { return dot(texture2D(t, px / u_res).rgb, vec3(.299, .587, .114)); }
float sad (vec2 o, vec2 d) {
    float s = 0., st = u_block / 4.;
    for (int a = 0; a < 4; a++) for (int b = 0; b < 4; b++) { vec2 p = o + (vec2(float(a), float(b)) + .5) * st; s += abs(L(u_cur, p) - L(u_prev, p - d)); }
    return s / 16.;
}
void main () {
    vec2 cell = floor(gl_FragCoord.xy), o = cell * u_block, best = vec2(0.);
    float s0 = sad(o, vec2(0.)), bs = s0, c = u_range / 3.;
    for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) { vec2 d = vec2(float(i), float(j)) * c; float s = sad(o, d); if (s < bs) { bs = s; best = d; } }
    vec2 mid = best;
    for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) { vec2 d = mid + vec2(float(i), float(j)) * (c / 4.); float s = sad(o, d); if (s < bs) { bs = s; best = d; } }
    if (bs > s0 * (1. - .3 * u_strict) - .004 * u_strict) best = vec2(0.);
    vec2 old = (texture2D(u_mvPrev, (cell + .5) / u_grid).xy - .5) * 4. * u_range;
    vec2 mv = mix(best * u_gain, old, u_inertia * (1. - u_fresh));
    gl_FragColor = vec4(clamp(mv / (4. * u_range) + .5, 0., 1.), clamp(bs * 6., 0., 1.), 1.);
}`,
        mosh: `precision highp float;
uniform sampler2D u_cur, u_acc, u_mv, u_mask;
uniform vec2 u_res, u_grid;
uniform float u_block, u_range, u_heal, u_key, u_useMask, u_residual, u_luma, u_seed;
varying vec2 v_uv;
float luma (vec3 c) { return dot(c, vec3(.299, .587, .114)); }
vec4 pick (vec4 p, vec2 uv) { vec4 t = texture2D(u_mask, uv); return t.a > p.a ? t : p; }
void main () {
    vec2 px = v_uv * u_res, cell = floor(px / u_block);
    vec4 mvt = texture2D(u_mv, (cell + .5) / u_grid), p = vec4(u_heal, .25, u_luma, 1.);
    if (u_useMask > .5) {
        vec2 r = vec2(u_block * .5) / u_res;
        p = pick(pick(pick(pick(texture2D(u_mask, v_uv), v_uv + vec2(r.x, 0.)), v_uv - vec2(r.x, 0.)), v_uv + vec2(0., r.y)), v_uv - vec2(0., r.y));
    }
    float m = step(.5, p.a);
    vec2 mv = (mvt.xy - .5) * 16. * u_range * p.g;
    vec4 cur = texture2D(u_cur, v_uv), old = texture2D(u_acc, (px - mv) / u_res);
    float fresh = max(u_key, 1. - step(.5, texture2D(u_acc, v_uv).a));
    vec3 o = mix(old.rgb, clamp(old.rgb * (luma(cur.rgb) + .03) / (luma(old.rgb) + .03), 0., 1.), p.b);
    float intra = step(fract(sin(dot(cell + u_seed, vec2(12.9898, 78.233))) * 43758.5453), p.r + mvt.z * u_residual);
    gl_FragColor = vec4(mix(cur.rgb, mix(o, cur.rgb, max(fresh, intra)), m), m);
}`,
        trail: `precision highp float; uniform sampler2D u_layer, u_trail; uniform float u_fade, u_stamp; varying vec2 v_uv;
void main () { vec4 l = texture2D(u_layer, v_uv) * u_stamp; gl_FragColor = l + texture2D(u_trail, v_uv) * u_fade * (1. - l.a); }`,
        comp: `precision highp float; uniform sampler2D u_frame, u_layer, u_trail, u_front; uniform float u_alpha; varying vec2 v_uv;
void main () { vec4 t = texture2D(u_trail, v_uv); float k = u_alpha * (1. - texture2D(u_layer, v_uv).a) * (1. - texture2D(u_front, v_uv).a); gl_FragColor = vec4(texture2D(u_frame, v_uv).rgb * (1. - t.a * k) + t.rgb * k, 1.); }`,
        maskp: `precision highp float; uniform sampler2D u_tex; uniform vec4 u_params; varying vec2 v_uv;
void main () { float a = step(.5, texture2D(u_tex, v_uv).a); gl_FragColor = vec4(u_params.rgb, 1.) * a; }`,
        blit: `precision highp float; uniform sampler2D u_tex; varying vec2 v_uv; void main () { gl_FragColor = vec4(texture2D(u_tex, v_uv).rgb, 1.); }`,
        love: `precision highp float; uniform sampler2D u_tex; uniform vec2 u_res; uniform float u_time; varying vec2 v_uv;
float h (vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n (vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1., 0.)), f.x), mix(h(i + vec2(0., 1.)), h(i + 1.), f.x), f.y); }
float fbm (vec2 p) { float s = 0., a = .5; for (int i = 0; i < 5; i++) { s += a * n(p); p = p * 2.03 + 17.; a *= .5; } return s; }
vec3 hue (float x) { return clamp(abs(fract(x + vec3(0., 2. / 3., 1. / 3.)) * 6. - 3.) - 1., 0., 1.); }
void main () {
    vec3 c = texture2D(u_tex, v_uv).rgb; float l = dot(c, vec3(.299, .587, .114));
    vec2 p = v_uv * u_res / 90.;
    float a = fbm(p + vec2(u_time * .3, -u_time * .2)), b = fbm(p * 2.7 - a * 3. + u_time * .5);
    vec3 col = mix(mix(vec3(l), c, 2.6), hue(l * 1.4 + a * 1.6 + u_time * .15) * l * 1.6, .65) * (.7 + b * .7);
    col = mix(c, col, smoothstep(.02, .15, l));
    gl_FragColor = vec4(clamp(col, 0., 1.), 1.);
}`
    }

    // ---- state ----
    // per-sprite settings keyed by target id
    const moshSprites = new Map()   // id -> {heal, push, luma}
    const params = new Map()       // id -> persistent per-sprite params
    const trailSprites = new Set()  // ids
    const preventSprites = new Set()  // ids
    const fx = {mode: null, mosh: [], trail: [], screenMosh: false, love: false, pulse: 0, cold: true, trailCold: true, flashUntil: 0, flashN: 0, n: 0, seed: 0, realloc: false}

    const drawableOf = id => {
        const t = runtime.getTargetById(id)
        return t && t.visible && !t.isStage ? {t, d: t.drawableID} : null
    }

    const refresh = () => {
        fx.pulse *= .82
        const mosh = []
        for (const [id, o] of moshSprites) {
            const r = drawableOf(id)
            if (!r) { 
            if (!runtime.getTargetById(id)) moshSprites.delete(id)
             continue 
            }
            mosh.push({id: r.d, color: [o.heal, o.push / 4, o.luma, 1]})
        }
        fx.mosh = mosh
        const was = fx.mode
        fx.mode = fx.screenMosh ? 'screen' : (mosh.length ? 'sprites' : null)
        if (fx.mode && fx.mode !== was) fx.cold = true
        const tr = []
        for (const id of trailSprites) {
            const r = drawableOf(id)
            if (!r) { if (!runtime.getTargetById(id)) trailSprites.delete(id)
             continue }
            tr.push(r.d)
        }
        const blacklist = []
        for (const id of preventSprites) {
            const r = drawableOf(id)
            if (!r) { if (!runtime.getTargetById(id)) preventSprites.delete(id)
             continue }
            blacklist.push(r.d)
        }
        if (tr.length && !fx.trail.length) fx.trailCold = true
        fx.trail = tr
        fx.bars = blacklist
    }

    const clearAll = () => {
        moshSprites.clear()
        trailSprites.clear()
        preventSprites.clear()
        Object.assign(fx, {mode: null, mosh: [], trail: [], screenMosh: false, love: false, pulse: 0, cold: true, trailCold: true})
    }

    // ---- renderer hook ----
    const fxOn = (() => {
        const R = runtime.renderer
        if (!R || !R._gl || !R.exports || !R.exports.twgl) return false
        const gl = R._gl, tw = R.exports.twgl, DM = R._shaderManager.constructor.DRAW_MODE
        let P, quad, W = 0, H = 0, gw = 0, gh = 0, T = null, broken = false
        const tex = (w, h) => tw.createTexture(gl, {width: w, height: h, min: gl.NEAREST, mag: gl.NEAREST, wrap: gl.CLAMP_TO_EDGE})
        const fbo = (w, h) => tw.createFramebufferInfo(gl, [{format: gl.RGBA, type: gl.UNSIGNED_BYTE, min: gl.NEAREST, mag: gl.NEAREST, wrap: gl.CLAMP_TO_EDGE}], w, h)
        const size = () => {
            const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight
            if (T && !fx.realloc && w === W && h === H) return
            fx.realloc = false
            W = w, H = h, gw = Math.ceil(W / MOSH.block), gh = Math.ceil(H / MOSH.block)
            const two = (a, b) => [fbo(a, b), fbo(a, b)]
            T = {frame: tex(W, H), src: two(W, H), acc: two(W, H), mv: two(gw, gh), tr: two(W, H), mask: fbo(W, H), tmp: fbo(W, H), layer: fbo(W, H), s: 0, a: 0, m: 0, t: 0}
            fx.cold = fx.trailCold = true
        }
        const pass = (prog, target, u) => {
            tw.bindFramebufferInfo(gl, target)
            if (!target) gl.viewport(0, 0, W, H)
            gl.useProgram(prog.program)
            tw.setBuffersAndAttributes(gl, prog, quad)
            tw.setUniforms(prog, u)
            tw.drawBufferInfo(gl, quad)
        }
        const sprites = (list, target, mode) => {
            tw.bindFramebufferInfo(gl, target)
            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
            if (mode === DM.default) { gl.enable(gl.BLEND)
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA) 
            }
            for (const d of list) R._drawThese([d.id ?? d], mode, R._projection, {framebufferWidth: W, framebufferHeight: H})
            R._doExitDrawRegion()
            gl.disable(gl.BLEND)
        }
        const silh = (list, target) => {   // coverage mask carrying per-sprite params, built from normal draws
            sprites([], target, DM.default)  // clear
            for (const d of list) {
                sprites([d.id], T.tmp, DM.default)
                tw.bindFramebufferInfo(gl, target)
                gl.enable(gl.BLEND) 
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
                pass(P.maskp, target, {u_tex: T.tmp.attachments[0], u_params: d.color})
                gl.disable(gl.BLEND)
            }
        }
        const restore = () => {
            tw.bindFramebufferInfo(gl, null)
            gl.viewport(0, 0, gl.canvas.width, gl.canvas.height)
            gl.enable(gl.BLEND)
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA) 
            R._regionId = null
        }
        try {
            R._doExitDrawRegion()
            P = Object.fromEntries(['motion', 'mosh', 'trail', 'comp', 'blit', 'love', 'maskp'].map(k => [k, tw.createProgramInfo(gl, [GLSL.vert + '\n', GLSL[k] + '\n'])]))
            if (Object.values(P).some(p => !p)) throw new Error("fx shaders didn't compile on this GPU")
            quad = tw.createBufferInfoFromArrays(gl, {a_position: {numComponents: 2, data: [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]}})
            size()
            gl.disable(gl.BLEND)
            pass(P.motion, T.mv[1], {u_cur: T.frame, u_prev: T.frame, u_mvPrev: T.mv[0].attachments[0], u_res: [W, H], u_grid: [gw, gh], u_block: MOSH.block, u_range: MOSH.range, u_inertia: 0, u_gain: 1, u_fresh: 1, u_strict: 0})
            gl.finish()
        } catch (e) { broken = true, fx.err = e, console.error('[shaders] init failed:', e) }
        finally { restore()
        R.dirty = true }

        const post = () => {
            refresh()
            const flash = fx.flashN > 0 || performance.now() < fx.flashUntil
            fx.flashN = 0
            if (!fx.logged && (fx.mode || fx.trail.length || fx.love)) { fx.logged = 1, console.log('[shaders] rendering', fx.mode, fx.trail.length) }
            if (broken || R.xrEnabled || !(fx.mode || fx.trail.length || fx.love || flash)) return
            try {
                size()
                R._doExitDrawRegion()
                gl.bindFramebuffer(gl.FRAMEBUFFER, null)
                gl.disable(gl.BLEND)
                if (flash) { gl.clearColor(0, 0, 0, 1)
                gl.clear(gl.COLOR_BUFFER_BIT)
                fx.cold = true 
                return}
                gl.bindTexture(gl.TEXTURE_2D, T.frame)
                gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, 0, 0, W, H, 0)
                const src = T.src[T.s], B = {u_res: [W, H], u_grid: [gw, gh], u_block: MOSH.block, u_range: MOSH.range}
                if (fx.trail.length) {
                    sprites(fx.trail, T.layer, DM.default)
                    const tr = T.tr[T.t], stamp = fx.trailCold || ++fx.n % TRAIL.every === 0
                    pass(P.trail, tr, {u_layer: T.layer.attachments[0], u_trail: T.tr[T.t ^ 1].attachments[0], u_fade: fx.trailCold ? 0 : TRAIL.fade, u_stamp: stamp ? 1 : 0})
                    silh([], T.mask)
                    sprites(fx.bars != null ? [{id: fx.bars, color: [1, 1, 1, 1]}] : [], T.mask, DM.silhouette)
                    pass(P.comp, src, {u_frame: T.frame, u_layer: T.layer.attachments[0], u_trail: tr.attachments[0], u_front: T.mask.attachments[0], u_alpha: TRAIL.alpha})
                    fx.trailCold = false
                    T.t ^= 1
                } else pass(P.blit, src, {u_tex: T.frame})
                let out = src.attachments[0]
                if (fx.mode) {
                    const cold = fx.cold, sprite = fx.mode === 'sprites', mv = T.mv[T.m], acc = T.acc[T.a]
                    fx.cold = false
                    if (sprite) silh(fx.mosh, T.mask)
                    pass(P.motion, mv, {...B, u_cur: out, u_prev: cold ? out : T.src[T.s ^ 1].attachments[0], u_mvPrev: T.mv[T.m ^ 1].attachments[0],
                        u_inertia: MOSH.inertia, u_gain: MOSH.gain, u_fresh: cold ? 1 : 0, u_strict: MOSH.strict})
                    pass(P.mosh, acc, {...B, u_cur: out, u_acc: T.acc[T.a ^ 1].attachments[0], u_mv: mv.attachments[0], u_mask: T.mask.attachments[0],
                        u_heal: Math.min(1, MOSH.screen.heal + fx.pulse * .35), u_luma: MOSH.screen.luma, u_key: cold ? 1 : 0, u_useMask: sprite ? 1 : 0,
                        u_residual: MOSH.residual, u_seed: (fx.seed = (fx.seed + 1) % 997) * 7.31})
                    out = acc.attachments[0]
                    T.a ^= 1
                    T.m ^= 1
                }
                if (fx.love) pass(P.love, null, {u_tex: out, u_res: [W, H], u_time: performance.now() / 1000 % 1000})
                else pass(P.blit, null, {u_tex: out})
                T.s ^= 1
            } catch (e) { broken = true
            fx.err = e 
            console.error('[shaders] render failed, effects disabled:', e) }
            finally { restore() }
        }
        if (!R.__mDraw) R.__mDraw = R.draw
        R.__mPost = post
        console.log('[shaders] hooked renderer')
        R.draw = function () { const drew = ('dirty' in this) ? this.dirty : true
            R.__mDraw.apply(this, arguments)
            if (drew) R.__mPost?.() }
        // keep redrawing while any effect is active
        const loop = () => {
            if (fx.mode || fx.trail.length || fx.love || fx.screenMosh || fx.bars || preventSprites.size || moshSprites.size || trailSprites.size || performance.now() < fx.flashUntil) R.dirty = true
            requestAnimationFrame(loop)
        }
        loop()
        return !broken
    })()

    runtime.on('PROJECT_STOP_ALL', clearAll)

    // ---- helpers ----
    const spriteTarget = (name, util) => {
        if (name === '_myself_') return util.target
        return runtime.getSpriteTargetByName(name) || null
    }
    const spriteMenu = () => [{text: 'myself', value: '_myself_'},
        ...runtime.targets.filter(t => !t.isStage && t.isOriginal).map(t => t.sprite.name)]
    const onOff = v => String(v).toLowerCase() === 'on' || v === true || v === 1
    const num = (v, d) => { v = Number(v)
    return Number.isFinite(v) ? v : d }

    class Shaders {
        getInfo() {
            return {
                id: 'shaders',
                name: 'Shaders',
                color1: '#b0306a',
                color2: '#8d2655',
                blocks: [
                    {opcode: 'supported', blockType: Scratch.BlockType.BOOLEAN, text: 'effects supported?'},
                    '---',
                    {opcode: 'setMosh', 
                    blockType: Scratch.BlockType.COMMAND, text: 'turn datamosh [STATE] for [SPRITE]',
                    arguments: {
                    STATE: {type: Scratch.ArgumentType.STRING, menu: 'state', defaultValue: 'on'},
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'}}
                    },

                    {
                    opcode: 'setMoshParam', 
                    blockType: Scratch.BlockType.COMMAND, text: 'set datamosh [PARAM] of [SPRITE] to [VALUE]',
                    arguments: {
                    PARAM: {type: Scratch.ArgumentType.STRING, menu: 'moshParam', defaultValue: 'heal'},
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'},
                    VALUE: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0.03}}
                    },

                    {
                    opcode: 'isMosh', blockType: Scratch.BlockType.BOOLEAN, text: 'datamosh on [SPRITE]?',
                    arguments: {
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'}}
                    },

                    '---',

                    {
                    opcode: 'setTrail', 
                    blockType: Scratch.BlockType.COMMAND, text: 'turn afterimage [STATE] for [SPRITE]',
                    arguments: {
                    STATE: {type: Scratch.ArgumentType.STRING, menu: 'state', defaultValue: 'on'},
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'}}
                    },

                    {
                    opcode: 'isTrail', blockType: Scratch.BlockType.BOOLEAN, text: 'afterimage on [SPRITE]?',
                    arguments: {
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'}}
                    },

                    {
                    opcode: 'setBlacklist', 
                    blockType: Scratch.BlockType.COMMAND, text: 'hide afterimage [STATE] on [SPRITE]',
                    arguments: {
                    STATE: {type: Scratch.ArgumentType.STRING, menu: 'state', defaultValue: 'on'},
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'}}
                    },

                    {
                    opcode: 'isBlacklisted', blockType: Scratch.BlockType.BOOLEAN, text: 'afterimage hidden on [SPRITE]?',
                    arguments: {
                    SPRITE: {type: Scratch.ArgumentType.STRING, menu: 'sprites', defaultValue: '_myself_'}}
                    },

                    '---',

                    {
                    opcode: 'setScreenMosh', blockType: Scratch.BlockType.COMMAND, text: 'turn whole-screen datamosh [STATE]',
                    arguments: {
                    STATE: {type: Scratch.ArgumentType.STRING, menu: 'state', defaultValue: 'on'}}
                    },

                    {
                    opcode: 'pulse', blockType: Scratch.BlockType.COMMAND, text: 'refresh screen datamosh'
                    },

                    {
                    opcode: 'setLove', blockType: Scratch.BlockType.COMMAND, text: 'turn psychedelic filter [STATE]',
                    arguments: {
                    STATE: {type: Scratch.ArgumentType.STRING, menu: 'state', defaultValue: 'on'}}
                    },

                    {
                    opcode: 'flash', blockType: Scratch.BlockType.COMMAND, text: 'black flash for [SECS] seconds',
                    arguments: {
                    SECS: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0.05}}
                    },

                    '---',
                    {
                    opcode: 'setGlobal', blockType: Scratch.BlockType.COMMAND, text: 'set global [SETTING] to [VALUE]',
                    arguments: {
                    SETTING: {type: Scratch.ArgumentType.STRING, menu: 'globalSetting', defaultValue: 'inertia'},
                    VALUE: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0.72}}
                    },

                    {
                    opcode: 'clear', blockType: Scratch.BlockType.COMMAND, text: 'clear all mosh effects'
                    }
                ],
                menus: {
                    state: {acceptReporters: true, items: ['on', 'off']},
                    sprites: {acceptReporters: true, items: 'spriteMenu'},
                    moshParam: {acceptReporters: false, items: [
                        {text: 'heal (intra-refresh)', value: 'heal'},
                        {text: 'push (motion strength)', value: 'push'},
                        {text: 'luma match', value: 'luma'}]},
                    globalSetting: {acceptReporters: false, items: [
                        {text: 'block size', value: 'block'}, {text: 'search range', value: 'range'},
                        {text: 'inertia', value: 'inertia'}, {text: 'gain', value: 'gain'},
                        {text: 'residual', value: 'residual'}, {text: 'strictness', value: 'strict'},
                        {text: 'screen heal', value: 'screenHeal'}, {text: 'screen luma', value: 'screenLuma'},
                        {text: 'afterimage fade', value: 'trailFade'}, {text: 'afterimage interval', value: 'trailEvery'},
                        {text: 'afterimage alpha', value: 'trailAlpha'}]}
                }
            }
        }
        spriteMenu() { return spriteMenu() }

        supported() { return fxOn && !fx.err }

        setMosh({STATE, SPRITE}, util) {
            if (!(fxOn && !fx.err)) return
            const t = spriteTarget(SPRITE, util)
            if (!t) return
            if (onOff(STATE)) { if (!moshSprites.has(t.id)) { moshSprites.set(t.id, params.get(t.id) || {...MOSH.sprite})
            fx.cold = true } }
            else moshSprites.delete(t.id)
        }
        setMoshParam({VALUE, PARAM, SPRITE}, util) {
            if (!(fxOn && !fx.err)) return
            const t = spriteTarget(SPRITE, util)
            if (!t || !['heal', 'push', 'luma'].includes(PARAM)) return
            const o = params.get(t.id) || {...MOSH.sprite}
            o[PARAM] = num(VALUE, o[PARAM])
            params.set(t.id, o)
            if (moshSprites.has(t.id)) moshSprites.set(t.id, o)
        }
        isMosh({SPRITE}, util) { 
        const t = spriteTarget(SPRITE, util)
        return !!t && moshSprites.has(t.id) 
        }

        setTrail({SPRITE, STATE}, util) {
            if (!(fxOn && !fx.err)) return
            const t = spriteTarget(SPRITE, util)
            if (!t) return
            if (onOff(STATE)) trailSprites.add(t.id)
            else trailSprites.delete(t.id)
        }
        isTrail({SPRITE}, util) { const t = spriteTarget(SPRITE, util)
            return !!t && trailSprites.has(t.id) }

        setBlacklist({SPRITE, STATE}, util) {
            if (!(fxOn && !fx.err)) return
            const t = spriteTarget(SPRITE, util)
            if (!t) return
            if (onOff(STATE)) preventSprites.add(t.id)
            else preventSprites.delete(t.id)
        }
        isBlacklisted({SPRITE}, util) { const t = spriteTarget(SPRITE, util)
            return !!t && preventSprites.has(t.id) }

        setScreenMosh({STATE}) { 
        if (!(fxOn && !fx.err)) return 
        fx.screenMosh = onOff(STATE)
        fx.cold = true
        }

        pulse() { 
        fx.pulse = 1
        }

        setLove({STATE}) { 
        if (!(fxOn && !fx.err)) return
        fx.love = onOff(STATE)
        }

        flash({SECS}) { 
        if (!(fxOn && !fx.err)) return
        fx.flashUntil = performance.now() + Math.max(0, num(SECS, .05)) * 1000
        fx.flashN = 1
        }

        setGlobal({VALUE, SETTING}) {
            if (!(fxOn && !fx.err)) return
            const v = num(VALUE, 0)
            switch (SETTING) {
                case 'block': 
                MOSH.block = Math.max(4, Math.round(v / 4) * 4)
                fx.realloc = true
                break
                case 'range': 
                MOSH.range = Math.max(1, v)
                break
                case 'inertia': 
                MOSH.inertia = Math.min(1, Math.max(0, v)) 
                break
                case 'gain': 
                MOSH.gain = v
                break
                case 'residual': 
                MOSH.residual = v
                break
                case 'strict': 
                MOSH.strict = v
                break
                case 'screenHeal': 
                MOSH.screen.heal = Math.min(1, Math.max(0, v))
                break
                case 'screenLuma': 
                MOSH.screen.luma = Math.min(1, Math.max(0, v))
                break
                case 'trailFade': 
                TRAIL.fade = Math.min(1, Math.max(0, v))
                break
                case 'trailEvery': 
                TRAIL.every = Math.max(1, Math.round(v))
                break
                case 'trailAlpha': 
                TRAIL.alpha = Math.min(1, Math.max(0, v)) 
                break
            }
        }
        clear() { clearAll() }
    }

    Scratch.extensions.register(new Shaders())
})(Scratch)
