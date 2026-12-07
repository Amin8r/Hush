import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const BLUR_BLEED = 18;
const lerp = (a, b, t) => a + (b - a) * t;

// GJS passes integer JS numbers to Clutter.ShaderEffect as GL int; nudge floats safely
const glFloat = v => (Math.floor(v) === v ? v + 0.0001 : v);

const LIQUID_GLASS_FRAG = `
uniform sampler2D tex;
uniform float u_w;
uniform float u_h;
uniform float u_radius;
uniform float u_bevel;
uniform float u_tint;

float sdSquircle(vec2 p, vec2 hs, float r) {
    vec2 q = abs(p) - (hs - vec2(r));
    vec2 qp = max(q, 0.0);
    float s = max(qp.x, qp.y);
    float c = s > 0.0001
        ? s * pow(pow(qp.x / s, 4.0) + pow(qp.y / s, 4.0), 0.25)
        : 0.0;
    return c + min(max(q.x, q.y), 0.0) - r;
}

void main() {
    vec2 uv = cogl_tex_coord_in[0].st;
    vec2 size = max(vec2(u_w, u_h), vec2(2.0));
    vec2 hs = size * 0.5;
    float r = min(u_radius, min(hs.x, hs.y) - 1.0);
    vec2 p = (uv - 0.5) * size;

    float d = sdSquircle(p, hs, r);
    float mask = 1.0 - smoothstep(-0.65, 0.65, d);
    if (mask <= 0.002) {
        cogl_color_out = vec4(0.0);
        return;
    }

    vec2 n = normalize(vec2(
        sdSquircle(p + vec2(1.0, 0.0), hs, r) - d,
        sdSquircle(p + vec2(0.0, 1.0), hs, r) - d
    ) + vec2(0.00001));

    float edge = clamp(1.0 + d / max(u_bevel, 1.0), 0.0, 1.0);
    float lens = edge * edge;
    vec2 refractPx = -n * lens * 11.5;
    vec2 dispPx = -n * lens * 1.9;

    vec2 uvG = clamp((uv * size + refractPx) / size, 0.003, 0.997);
    vec2 uvR = clamp((uv * size + refractPx + dispPx) / size, 0.003, 0.997);
    vec2 uvB = clamp((uv * size + refractPx - dispPx) / size, 0.003, 0.997);

    vec3 bg = vec3(
        texture2D(tex, uvR).r,
        texture2D(tex, uvG).g,
        texture2D(tex, uvB).b
    );

    float luma = dot(bg, vec3(0.299, 0.587, 0.114));
    bg = mix(vec3(luma), bg, 1.32);

    vec3 veil = vec3(0.085, 0.092, 0.115);
    vec3 col = mix(bg, veil, u_tint);

    float topLight = clamp(dot(n, normalize(vec2(-0.32, -0.95))) * 0.5 + 0.5, 0.0, 1.0);
    float botLight = clamp(dot(n, normalize(vec2(0.32, 0.95))) * 0.5 + 0.5, 0.0, 1.0);
    float rim = smoothstep(-2.1, -0.45, d) * smoothstep(0.65, -0.15, d);

    float spec = rim * (0.14 + 0.44 * pow(topLight, 1.7) + 0.16 * pow(botLight, 2.2));
    float innerSheen = lens * pow(topLight, 1.5) * 0.10;
    float topWash = smoothstep(0.28, 0.0, uv.y) * 0.055;

    col = clamp(col + vec3(0.96, 0.98, 1.0) * (spec + innerSheen + topWash), 0.0, 1.0);
    float a = mask * cogl_color_in.a;
    cogl_color_out = vec4(col * a, a);
}
`;

function drawRoundedRect(cr, x, y, w, h, r) {
    if (w <= 0 || h <= 0)
        return;
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

function lensPalette(cls) {
    switch (cls) {
    case 'lp-lens-off':
        return {
            top: [0.92, 0.94, 0.98, 0.28],
            bot: [0.78, 0.82, 0.88, 0.14],
            rim: [1.00, 1.00, 1.00, 0.44],
        };
    case 'lp-lens-anc':
        return {
            top: [0.04, 0.52, 1.00, 0.58],
            bot: [0.04, 0.42, 0.92, 0.30],
            rim: [0.55, 0.78, 1.00, 0.62],
        };
    case 'lp-lens-trans':
        return {
            top: [0.22, 0.82, 0.88, 0.54],
            bot: [0.16, 0.68, 0.78, 0.26],
            rim: [0.56, 0.92, 0.96, 0.60],
        };
    case 'lp-lens-adapt':
        return {
            top: [0.48, 0.46, 1.00, 0.56],
            bot: [0.22, 0.70, 0.98, 0.30],
            rim: [0.68, 0.70, 1.00, 0.60],
        };
    default:
        return {
            top: [1.00, 1.00, 1.00, 0.26],
            bot: [1.00, 1.00, 1.00, 0.12],
            rim: [1.00, 1.00, 1.00, 0.40],
        };
    }
}

// ---- Live Wallpaper Blur + Single-Pass Liquid Glass Squircle Refraction ----
export const LiquidGlassBackdrop = GObject.registerClass(
class LiquidGlassBackdrop extends St.Widget {
    _init({radius = 28, bevel = 15, tint = 0.52, blurRadius = 46} = {}) {
        super._init({
            clip_to_allocation: true,
            x_expand: true,
            y_expand: true,
            reactive: false,
        });

        this._radius = radius;
        this._bevel = bevel;
        this._tint = tint;
        this._shader = null;
        this._useFallback = false;

        this._blurBox = new St.Widget({
            clip_to_allocation: true,
            reactive: false,
        });

        const bgGroup = Main.layoutManager._backgroundGroup;
        this._bgClone = bgGroup
            ? new Clutter.Clone({source: bgGroup, visible: false, reactive: false})
            : null;

        if (this._bgClone) {
            this._blurBox.add_child(this._bgClone);
            try {
                this._blurEffect = new Shell.BlurEffect({
                    mode: Shell.BlurMode.ACTOR,
                    radius: blurRadius,
                    brightness: 0.94,
                });
                this._blurBox.add_effect(this._blurEffect);
            } catch (_e) {
                this._blurEffect = null;
            }
            this.add_child(this._blurBox);
        }

        try {
            const fx = new Clutter.ShaderEffect({
                shader_type: Clutter.ShaderType.FRAGMENT_SHADER,
            });
            if (typeof fx.set_shader_source === 'function' && this._bgClone) {
                fx.set_shader_source(LIQUID_GLASS_FRAG);
                this._shader = fx;
                this.add_effect(this._shader);
            } else {
                this._enableFallback();
            }
        } catch (_e) {
            this._enableFallback();
        }
    }

    _enableFallback() {
        this._useFallback = true;
        if (this._bgClone)
            this._bgClone.visible = false;
        this.add_style_class_name('lp-glass-fallback');
    }

    setActive(active) {
        if (this._useFallback || !this._bgClone)
            return;
        this._bgClone.visible = Boolean(active);
        if (active)
            this.syncGeometry();
    }

    syncGeometry() {
        const box = this.get_allocation_box();
        const w = Math.max(2, Math.round(box.x2 - box.x1));
        const h = Math.max(2, Math.round(box.y2 - box.y1));
        if (w <= 2 || h <= 2)
            return;

        if (!this._useFallback && this._bgClone) {
            const [gx, gy] = this.get_transformed_position();
            this._blurBox.set_position(-BLUR_BLEED, -BLUR_BLEED);
            this._blurBox.set_size(w + BLUR_BLEED * 2, h + BLUR_BLEED * 2);
            this._bgClone.set_position(Math.round(-gx + BLUR_BLEED), Math.round(-gy + BLUR_BLEED));
        }

        if (this._shader) {
            try {
                this._shader.set_uniform_value('u_w', glFloat(w));
                this._shader.set_uniform_value('u_h', glFloat(h));
                this._shader.set_uniform_value('u_radius', glFloat(this._radius));
                this._shader.set_uniform_value('u_bevel', glFloat(this._bevel));
                this._shader.set_uniform_value('u_tint', glFloat(this._tint));
            } catch (_e) {
                this.remove_effect(this._shader);
                this._shader = null;
                this._enableFallback();
            }
        }
    }

    destroy() {
        if (this._bgClone)
            this._bgClone.visible = false;
        super.destroy();
    }
});

// ---- Apple iOS 26 / macOS Tahoe Elongated Liquid Glass Switch ----
export const LiquidGlassSwitch = GObject.registerClass({
    Signals: {'toggled': {param_types: [GObject.TYPE_BOOLEAN]}},
}, class LiquidGlassSwitch extends St.DrawingArea {
    _init(initial = false) {
        super._init({
            width: 50,
            height: 26,
            reactive: true,
            can_focus: true,
            track_hover: true,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._state = Boolean(initial);
        this._pos = this._state ? 1.0 : 0.0;
        this._pressed = false;
        this._pressT = 0.0;
        this._animId = 0;

        this.connect('repaint', this._onRepaint.bind(this));
        this.connect('button-press-event', () => {
            this._pressed = true;
            this._ensureAnim();
            return Clutter.EVENT_STOP;
        });
        this.connect('button-release-event', () => {
            const wasPressed = this._pressed;
            this._pressed = false;
            if (wasPressed) {
                this.setState(!this._state, true);
                this.emit('toggled', this._state);
            } else {
                this._ensureAnim();
            }
            return Clutter.EVENT_STOP;
        });
        this.connect('leave-event', () => {
            if (this._pressed) {
                this._pressed = false;
                this._ensureAnim();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('key-press-event', (_actor, event) => {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_space || sym === Clutter.KEY_Return) {
                this.setState(!this._state, true);
                this.emit('toggled', this._state);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    setState(val, animate = true) {
        const next = Boolean(val);
        if (this._state === next && !animate)
            return;
        this._state = next;

        if (!animate || !this.mapped) {
            this._stopAnim();
            this._pos = next ? 1.0 : 0.0;
            this._pressT = 0.0;
            this.queue_repaint();
            return;
        }
        this._ensureAnim();
    }

    _ensureAnim() {
        if (this._animId)
            return;
        this._animId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            const posGoal = this._state ? 1.0 : 0.0;
            const pressGoal = this._pressed ? 1.0 : 0.0;
            const dp = posGoal - this._pos;
            const dt = pressGoal - this._pressT;

            if (Math.abs(dp) < 0.01 && Math.abs(dt) < 0.01) {
                this._pos = posGoal;
                this._pressT = pressGoal;
                this._animId = 0;
                this.queue_repaint();
                return GLib.SOURCE_REMOVE;
            }

            this._pos += dp * 0.28;
            this._pressT += dt * 0.34;
            this.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopAnim() {
        if (this._animId) {
            GLib.Source.remove(this._animId);
            this._animId = 0;
        }
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const p = this._pos;
        const g = this._pressT;

        const trR = (h - 2) / 2;
        drawRoundedRect(cr, 1, 1, w - 2, h - 2, trR);
        cr.setSourceRGBA(
            0.22 + (0.188 - 0.22) * p,
            0.23 + (0.820 - 0.23) * p,
            0.26 + (0.345 - 0.26) * p,
            0.52 + 0.44 * p
        );
        cr.fillPreserve();

        cr.setSourceRGBA(1, 1, 1, 0.14 + 0.10 * p);
        cr.setLineWidth(0.9);
        cr.stroke();

        const thumbW = 26 + 3.0 * g;
        const thumbH = 20 + 2.0 * g;
        const inset = 3 - 0.8 * g;
        const minX = inset;
        const maxX = w - inset - thumbW;
        const tx = minX + (maxX - minX) * p;
        const ty = (h - thumbH) / 2;

        drawRoundedRect(cr, tx, ty + 1.0, thumbW, thumbH, thumbH / 2);
        cr.setSourceRGBA(0, 0, 0, 0.26 * (1.0 - 0.55 * g));
        cr.fill();

        drawRoundedRect(cr, tx, ty, thumbW, thumbH, thumbH / 2);
        const bodyGrad = new Cairo.LinearGradient(tx, ty, tx, ty + thumbH);
        const topA = 0.99 * (1.0 - g) + 0.28 * g;
        const botA = 0.92 * (1.0 - g) + 0.10 * g;
        bodyGrad.addColorStopRGBA(0, 1.0, 1.0, 1.0, topA);
        bodyGrad.addColorStopRGBA(1, 0.90, 0.93, 0.98, botA);
        cr.setSource(bodyGrad);
        cr.fillPreserve();

        const rimGrad = new Cairo.LinearGradient(tx, ty, tx, ty + thumbH);
        rimGrad.addColorStopRGBA(0, 1, 1, 1, 0.72 + 0.26 * g);
        rimGrad.addColorStopRGBA(0.55, 1, 1, 1, 0.20 + 0.18 * g);
        rimGrad.addColorStopRGBA(1, 1, 1, 1, 0.30 + 0.36 * g);
        cr.setSource(rimGrad);
        cr.setLineWidth(0.95 + 0.45 * g);
        cr.stroke();

        if (g > 0.05) {
            drawRoundedRect(cr, tx + 3.5, ty + 2.2, thumbW - 7.0, 3.2, 1.6);
            cr.setSourceRGBA(1, 1, 1, 0.46 * g);
            cr.fill();
        }

        cr.$dispose();
    }

    destroy() {
        this._stopAnim();
        super.destroy();
    }
});

// ---- Apple Liquid Glass Gliding-Lens Segmented Control (Pixel-Locked Cairo Lens) ----
export const LiquidGlassSegmented = GObject.registerClass({
    Signals: {'selected': {param_types: [GObject.TYPE_INT]}},
}, class LiquidGlassSegmented extends St.Widget {
    _init({items, styleClass = 'lp-seg-track', lensClass = 'lp-seg-lens', btnClass = 'lp-seg-btn'} = {}) {
        super._init({
            layout_manager: new Clutter.BinLayout(),
            style_class: styleClass,
            x_expand: true,
        });

        this._items = items;
        this._activeIndex = -1;
        this._animPos = 0.0;
        this._glideId = 0;
        this._isDock = lensClass.includes('lp-dock-lens');
        this._buttons = [];

        const initPal = lensPalette(items[0]?.lensClass ?? '');
        this._top = [...initPal.top];
        this._bot = [...initPal.bot];
        this._rim = [...initPal.rim];

        // Full-bleed Cairo backdrop matches _row's exact content box (immune to BinLayout centering)
        this._lensCanvas = new St.DrawingArea({
            x_expand: true,
            y_expand: true,
            reactive: false,
        });
        this._lensCanvas.connect('repaint', this._onLensRepaint.bind(this));

        this._row = new St.BoxLayout({
            x_expand: true,
            y_expand: true,
        });
        this._row.layout_manager.homogeneous = true;

        items.forEach((item, idx) => {
            const btn = new St.Button({
                style_class: btnClass,
                x_expand: true,
                y_expand: true,
                can_focus: true,
                ...(item.child ? {child: item.child} : {label: item.label}),
            });
            btn.connect('clicked', () => {
                this.setActiveIndex(idx, true);
                this.emit('selected', idx);
            });
            this._row.add_child(btn);
            this._buttons.push(btn);
        });

        this.add_child(this._lensCanvas);
        this.add_child(this._row);
    }

    setActiveIndex(index, animate = true) {
        const valid = index >= 0 && index < this._items.length;
        const wasValid = this._activeIndex >= 0;
        this._activeIndex = valid ? index : -1;

        this._buttons.forEach((btn, i) => {
            if (i === this._activeIndex)
                btn.add_style_pseudo_class('checked');
            else
                btn.remove_style_pseudo_class('checked');
        });

        if (!valid) {
            this._stopGlide();
            this._lensCanvas.queue_repaint();
            return;
        }

        const targetPal = lensPalette(this._items[index].lensClass ?? '');

        if (!animate || !wasValid || !this.mapped) {
            this._stopGlide();
            this._animPos = index;
            this._top = [...targetPal.top];
            this._bot = [...targetPal.bot];
            this._rim = [...targetPal.rim];
            this._lensCanvas.queue_repaint();
            return;
        }

        this._ensureGlide();
    }

    _ensureGlide() {
        if (this._glideId)
            return;
        this._glideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            if (this._activeIndex < 0) {
                this._glideId = 0;
                return GLib.SOURCE_REMOVE;
            }

            const goal = this._activeIndex;
            const targetPal = lensPalette(this._items[goal].lensClass ?? '');
            const diff = goal - this._animPos;

            let colorDelta = 0;
            for (let i = 0; i < 4; i++) {
                this._top[i] = lerp(this._top[i], targetPal.top[i], 0.24);
                this._bot[i] = lerp(this._bot[i], targetPal.bot[i], 0.24);
                this._rim[i] = lerp(this._rim[i], targetPal.rim[i], 0.24);
                colorDelta = Math.max(
                    colorDelta,
                    Math.abs(this._top[i] - targetPal.top[i]),
                    Math.abs(this._bot[i] - targetPal.bot[i])
                );
            }

            if (Math.abs(diff) < 0.006 && colorDelta < 0.006) {
                this._animPos = goal;
                this._top = [...targetPal.top];
                this._bot = [...targetPal.bot];
                this._rim = [...targetPal.rim];
                this._glideId = 0;
                this._lensCanvas.queue_repaint();
                return GLib.SOURCE_REMOVE;
            }

            this._animPos += diff * 0.28;
            this._lensCanvas.queue_repaint();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopGlide() {
        if (this._glideId) {
            GLib.Source.remove(this._glideId);
            this._glideId = 0;
        }
    }

    _onLensRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const count = this._items.length;

        if (this._activeIndex < 0 || count <= 0 || w <= 4 || h <= 4) {
            cr.$dispose();
            return;
        }

        const slotW = w / count;
        const speed = Math.min(1.0, Math.abs(this._activeIndex - this._animPos));
        const stretch = speed * 4.5;

        const rawX = this._animPos * slotW - stretch / 2;
        const x = Math.max(0.5, Math.min(w - slotW - 0.5, rawX));
        const lw = Math.min(w - x - 0.5, slotW + stretch - 1.0);
        const lh = h - 1.0;
        const radius = this._isDock ? Math.min(16, lh / 2) : lh / 2;

        // Translucent refractive glass fill (brightens slightly while gliding)
        drawRoundedRect(cr, x, 0.5, lw, lh, radius);
        const fillGrad = new Cairo.LinearGradient(x, 0.5, x, lh + 0.5);
        fillGrad.addColorStopRGBA(0, this._top[0], this._top[1], this._top[2], Math.min(1, this._top[3] + 0.08 * speed));
        fillGrad.addColorStopRGBA(1, this._bot[0], this._bot[1], this._bot[2], this._bot[3]);
        cr.setSource(fillGrad);
        cr.fillPreserve();

        // Directional top-to-bottom specular Liquid Glass rim
        const rimGrad = new Cairo.LinearGradient(x, 0.5, x, lh + 0.5);
        rimGrad.addColorStopRGBA(0, this._rim[0], this._rim[1], this._rim[2], Math.min(1, this._rim[3] + 0.22));
        rimGrad.addColorStopRGBA(0.55, this._rim[0], this._rim[1], this._rim[2], this._rim[3] * 0.45);
        rimGrad.addColorStopRGBA(1, this._rim[0], this._rim[1], this._rim[2], this._rim[3] * 0.65);
        cr.setSource(rimGrad);
        cr.setLineWidth(1.0);
        cr.stroke();

        cr.$dispose();
    }

    destroy() {
        this._stopGlide();
        super.destroy();
    }
});
