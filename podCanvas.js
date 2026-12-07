import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

const TWO_PI = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function loadCachedScaledPng(path, targetH) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        return null;
    try {
        const raw = Cairo.ImageSurface.createFromPNG(path);
        const sw = raw.getWidth();
        const sh = raw.getHeight();
        if (sw <= 0 || sh <= 0)
            return null;

        const scale = targetH / sh;
        const dw = Math.max(1, Math.round(sw * scale));
        const dh = Math.max(1, Math.round(targetH));

        const cached = new Cairo.ImageSurface(Cairo.Format.ARGB32, dw, dh);
        const cr = new Cairo.Context(cached);
        cr.scale(scale, scale);
        cr.setSourceSurface(raw, 0, 0);
        cr.getSource().setFilter(Cairo.Filter.BEST);
        cr.paint();
        cr.$dispose();
        return cached;
    } catch (_e) {
        return null;
    }
}

function loadPngSequence(dirPath, targetH, maxFrames = 90) {
    const frames = [];
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
        return frames;

    try {
        const enumerator = dir.enumerate_children(
            'standard::name',
            Gio.FileQueryInfoFlags.NONE,
            null
        );
        const names = [];
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            const name = info.get_name();
            if (name.toLowerCase().endsWith('.png'))
                names.push(name);
        }
        enumerator.close(null);
        names.sort();

        for (const name of names.slice(0, maxFrames)) {
            const surf = loadCachedScaledPng(GLib.build_filenamev([dirPath, name]), targetH);
            if (surf)
                frames.push(surf);
        }
    } catch (_e) {
        // Optional frames folder unavailable
    }
    return frames;
}

export const PodCanvas = GObject.registerClass(
class PodCanvas extends St.DrawingArea {
    _init(extensionPath = '') {
        super._init({
            style_class: 'lp-canvas',
            width: 318,
            height: 186,
            x_expand: true,
        });

        this._time = 0;
        this._frameTick = 0;
        this._timerId = 0;
        this._startDelayId = 0;

        const assetsDir = extensionPath ? GLib.build_filenamev([extensionPath, 'assets']) : '';
        this._imgCase = assetsDir
            ? loadCachedScaledPng(GLib.build_filenamev([assetsDir, 'case.png']), 154)
            : null;
        this._imgLeft = assetsDir
            ? loadCachedScaledPng(GLib.build_filenamev([assetsDir, 'pod_left.png']), 148)
            : null;
        this._imgRight = assetsDir
            ? loadCachedScaledPng(GLib.build_filenamev([assetsDir, 'pod_right.png']), 148)
            : null;

        this._caseFrames = assetsDir
            ? loadPngSequence(GLib.build_filenamev([assetsDir, 'case_frames']), 158)
            : [];
        this._podsFrames = assetsDir
            ? loadPngSequence(GLib.build_filenamev([assetsDir, 'pods_frames']), 158)
            : [];

        this._state = {
            connected: false,
            mode: 2,
            adaptiveLevel: 50,
            speaking: false,
            leftPos: 'in_case',
            rightPos: 'in_case',
        };

        this._anim = {
            outBlend: 0.0,
            leftVis: 0.0,
            rightVis: 0.0,
            speakGlow: 0.0,
        };

        this.connect('repaint', this._onRepaint.bind(this));
    }

    setState(partial) {
        Object.assign(this._state, partial);
        if (!this._timerId) {
            const lOut = this._state.leftPos !== 'in_case';
            const rOut = this._state.rightPos !== 'in_case';
            this._anim.outBlend = (lOut || rOut) ? 1.0 : 0.0;
            this._anim.leftVis = lOut ? 1.0 : 0.0;
            this._anim.rightVis = rOut ? 1.0 : 0.0;
            this._anim.speakGlow = this._state.speaking ? 1.0 : 0.0;
        }
        if (this.mapped)
            this.queue_repaint();
    }

    startAnimation() {
        if (this._timerId || this._startDelayId)
            return;

        this.queue_repaint();
        this._startDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 95, () => {
            this._startDelayId = 0;
            this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 33, () => {
                this._time += 0.052;
                this._frameTick += 1;

                const lOut = this._state.leftPos !== 'in_case';
                const rOut = this._state.rightPos !== 'in_case';
                const anyOut = lOut || rOut;

                this._anim.outBlend = lerp(this._anim.outBlend, anyOut ? 1.0 : 0.0, 0.24);
                this._anim.leftVis = lerp(this._anim.leftVis, lOut ? 1.0 : 0.0, 0.25);
                this._anim.rightVis = lerp(this._anim.rightVis, rOut ? 1.0 : 0.0, 0.25);
                this._anim.speakGlow = lerp(
                    this._anim.speakGlow,
                    this._state.speaking ? 1.0 : 0.0,
                    0.22
                );

                this.queue_repaint();
                return GLib.SOURCE_CONTINUE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    stopAnimation() {
        if (this._startDelayId) {
            GLib.Source.remove(this._startDelayId);
            this._startDelayId = 0;
        }
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
    }

    _modeColor() {
        const t = this._time;
        switch (this._state.mode) {
        case 1: // Off — calm neutral silver
            return [0.80, 0.84, 0.90, 0.09];
        case 2: // ANC — Apple System Blue #0A84FF
            return [0.04, 0.52, 1.00, 0.24];
        case 3: // Transparency — Apple Teal #40C8E0
            return [0.20, 0.86, 0.84, 0.22];
        case 4: { // Adaptive — subtle cyan-indigo shift
            const p = 0.5 + 0.5 * Math.sin(t * 0.65);
            return [lerp(0.20, 0.52, p), lerp(0.80, 0.44, p), 1.00, 0.24];
        }
        default:
            return [0.04, 0.52, 1.00, 0.18];
        }
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const outBlend = this._anim.outBlend;
        const t = this._time;
        const [mr, mg, mb, ma] = this._modeColor();

        // 1. Delicate ambient light pool floating directly over the Liquid Glass sheet
        const pool = new Cairo.RadialGradient(w * 0.5, h * 0.52, 6, w * 0.5, h * 0.52, w * 0.48);
        pool.addColorStopRGBA(0, mr, mg, mb, ma * lerp(0.35, 1.0, outBlend));
        pool.addColorStopRGBA(0.65, mr, mg, mb, ma * 0.18 * lerp(0.35, 1.0, outBlend));
        pool.addColorStopRGBA(1, mr, mg, mb, 0.0);
        cr.setSource(pool);
        cr.paint();

        // Soft diffused contact shadow on the glass plane
        cr.save();
        cr.translate(w * 0.5, h * 0.89);
        cr.scale(1.0, 0.16);
        const shadow = new Cairo.RadialGradient(0, 0, 8, 0, 0, w * 0.34);
        shadow.addColorStopRGBA(0, 0, 0, 0, 0.34);
        shadow.addColorStopRGBA(1, 0, 0, 0, 0.0);
        cr.setSource(shadow);
        cr.arc(0, 0, w * 0.34, 0, TWO_PI);
        cr.fill();
        cr.restore();

        // 2. In-Case View: Case image only (vanishes completely when buds are out)
        const caseAlpha = clamp(1.0 - outBlend * 1.4, 0, 1);
        if (caseAlpha > 0.01) {
            const floatY = Math.sin(t * 1.15) * 2.2;
            const surf = this._caseFrames.length > 0
                ? this._caseFrames[this._frameTick % this._caseFrames.length]
                : this._imgCase;

            if (surf)
                this._blitCentered(cr, surf, w * 0.5, h * 0.49 + floatY, 1.0, caseAlpha);
        }

        // 3. Out-of-Case View: Large AirPods + mode-reactive sound waves (no case)
        const podsAlpha = clamp((outBlend - 0.15) / 0.85, 0, 1);
        if (podsAlpha > 0.01) {
            if (this._podsFrames.length > 0) {
                const surf = this._podsFrames[this._frameTick % this._podsFrames.length];
                this._blitCentered(cr, surf, w * 0.5, h * 0.49, 1.0, podsAlpha);
                this._drawSoundWaves(cr, w * 0.40, h * 0.46, 0.25, podsAlpha, true);
                this._drawSoundWaves(cr, w * 0.60, h * 0.46, Math.PI - 0.25, podsAlpha, true);
            } else {
                this._drawOutPods(cr, w, h, podsAlpha);
            }
        }

        cr.$dispose();
    }

    _blitCentered(cr, surf, cx, cy, scale, alpha) {
        const sw = surf.getWidth();
        const sh = surf.getHeight();
        cr.save();
        cr.translate(cx, cy);
        if (scale !== 1.0)
            cr.scale(scale, scale);
        cr.setSourceSurface(surf, -sw / 2, -sh / 2);
        cr.paintWithAlpha(alpha);
        cr.restore();
    }

    _drawOutPods(cr, w, h, podsAlpha) {
        const lVis = this._anim.leftVis * podsAlpha;
        const rVis = this._anim.rightVis * podsAlpha;
        const both = lVis > 0.05 && rVis > 0.05;

        if (lVis > 0.02) {
            const cx = both ? w * 0.225 : lerp(w * 0.37, w * 0.225, rVis);
            const cy = h * 0.49 + Math.sin(this._time * 1.45) * 2.8;
            const sc = both ? 1.0 : lerp(1.08, 1.0, rVis);
            const sw = this._imgLeft ? this._imgLeft.getWidth() * sc : 84;
            const sh = this._imgLeft ? this._imgLeft.getHeight() * sc : 148;

            const tipX = cx + sw * 0.34;
            const tipY = cy - sh * 0.04;
            this._drawSoundWaves(cr, tipX, tipY, 0.26, lVis, this._state.leftPos === 'in_ear');

            if (this._imgLeft)
                this._blitCentered(cr, this._imgLeft, cx, cy, sc, lVis);
        }

        if (rVis > 0.02) {
            const cx = both ? w * 0.775 : lerp(w * 0.63, w * 0.775, lVis);
            const cy = h * 0.49 + Math.sin(this._time * 1.45 + 1.15) * 2.8;
            const sc = both ? 1.0 : lerp(1.08, 1.0, lVis);
            const sw = this._imgRight ? this._imgRight.getWidth() * sc : 84;
            const sh = this._imgRight ? this._imgRight.getHeight() * sc : 148;

            const tipX = cx - sw * 0.34;
            const tipY = cy - sh * 0.04;
            this._drawSoundWaves(cr, tipX, tipY, Math.PI - 0.26, rVis, this._state.rightPos === 'in_ear');

            if (this._imgRight)
                this._blitCentered(cr, this._imgRight, cx, cy, sc, rVis);
        }
    }

    _drawSoundWaves(cr, tx, ty, baseAngle, alpha, isInEar) {
        const mode = this._state.mode;
        const t = this._time;
        const spread = 0.76;
        const intensity = alpha * (isInEar ? 1.0 : 0.80);

        cr.save();
        cr.translate(tx, ty);
        cr.setLineCap(Cairo.LineCap.ROUND);

        if (this._anim.speakGlow > 0.04) {
            const sg = this._anim.speakGlow * alpha;
            const rad = 16 + 8 * Math.sin(t * 4.2);
            const gold = new Cairo.RadialGradient(0, 0, 2, 0, 0, rad + 18);
            gold.addColorStopRGBA(0, 1.0, 0.78, 0.24, 0.44 * sg);
            gold.addColorStopRGBA(1, 1.0, 0.62, 0.14, 0.0);
            cr.setSource(gold);
            cr.arc(0, 0, rad + 18, 0, TWO_PI);
            cr.fill();
        }

        if (mode === 1) {
            cr.setDash([3, 5], 0);
            for (let i = 0; i < 3; i++) {
                const p = (t * 0.32 + i / 3) % 1.0;
                const rad = 12 + p * 44;
                cr.setSourceRGBA(0.84, 0.88, 0.94, (1 - p) * 0.40 * intensity);
                cr.setLineWidth(1.5);
                cr.arc(0, 0, rad, baseAngle - spread * 0.65, baseAngle + spread * 0.65);
                cr.stroke();
            }
            cr.setDash([], 0);
        } else if (mode === 2) {
            const shieldRad = 18 + 1.2 * Math.sin(t * 2.8);
            for (let i = 0; i < 4; i++) {
                const p = (t * 0.58 + i / 4) % 1.0;
                const rad = 64 - p * 44;
                const fade = Math.sin(p * Math.PI);
                cr.setSourceRGBA(0.24, 0.60, 1.0, fade * 0.80 * intensity);
                cr.setLineWidth(lerp(2.4, 1.0, p));
                this._strokeHarmonicArc(cr, rad, baseAngle, spread, (1 - p) * 3.0, 5, t * 3.6 + i);
            }

            cr.setSourceRGBA(0.36, 0.70, 1.0, 0.42 * intensity);
            cr.setLineWidth(5.5);
            cr.arc(0, 0, shieldRad, baseAngle - spread, baseAngle + spread);
            cr.stroke();

            cr.setSourceRGBA(0.94, 0.98, 1.0, 0.94 * intensity);
            cr.setLineWidth(1.6);
            cr.arc(0, 0, shieldRad, baseAngle - spread * 0.92, baseAngle + spread * 0.92);
            cr.stroke();
        } else if (mode === 3) {
            for (let i = 0; i < 4; i++) {
                const p = (t * 0.62 + i / 4) % 1.0;
                const rad = 12 + p * 56;
                const a = Math.sin(p * Math.PI) * 0.90 * intensity;
                cr.setSourceRGBA(0.25, 0.88, 0.84, a);
                cr.setLineWidth(lerp(2.5, 1.1, p));
                cr.arc(0, 0, rad, baseAngle - spread, baseAngle + spread);
                cr.stroke();

                const dotAng = baseAngle + Math.sin(t * 1.4 + i * 1.8) * spread * 0.65;
                cr.setSourceRGBA(0.90, 1.0, 0.98, a * 0.96);
                cr.arc(Math.cos(dotAng) * rad, Math.sin(dotAng) * rad, 1.9, 0, TWO_PI);
                cr.fill();
            }
        } else if (mode === 4) {
            const filterRatio = clamp(this._state.adaptiveLevel / 100, 0, 1);
            for (let i = 0; i < 4; i++) {
                const p = (t * 0.54 + i / 4) % 1.0;
                const rad = 13 + p * lerp(56, 38, filterRatio);
                const fade = Math.sin(p * Math.PI) * intensity;
                const mix = 0.5 + 0.5 * Math.sin(t * 1.1 + i * 1.3);

                cr.setSourceRGBA(
                    lerp(0.25, 0.64, mix),
                    lerp(0.84, 0.52, mix),
                    1.00,
                    fade * 0.86
                );
                cr.setLineWidth(lerp(2.5, 1.1, p));
                this._strokeHarmonicArc(cr, rad, baseAngle, spread, lerp(3.4, 1.0, filterRatio), 4, -t * 3.0 + i);
            }

            if (filterRatio > 0.1) {
                cr.setSourceRGBA(0.78, 0.88, 1.0, 0.58 * filterRatio * intensity);
                cr.setLineWidth(1.6);
                cr.arc(0, 0, 17, baseAngle - spread * 0.85, baseAngle + spread * 0.85);
                cr.stroke();
            }
        }

        cr.restore();
    }

    _strokeHarmonicArc(cr, radius, centerAngle, halfSpan, amplitude, freq, phase) {
        const steps = 22;
        for (let i = 0; i <= steps; i++) {
            const frac = i / steps;
            const ang = centerAngle - halfSpan + frac * (halfSpan * 2);
            const env = Math.sin(frac * Math.PI);
            const r = radius + Math.sin(frac * Math.PI * freq + phase) * amplitude * env;
            const px = Math.cos(ang) * r;
            const py = Math.sin(ang) * r;
            if (i === 0)
                cr.moveTo(px, py);
            else
                cr.lineTo(px, py);
        }
        cr.stroke();
    }

    destroy() {
        this.stopAnimation();
        this._imgCase = null;
        this._imgLeft = null;
        this._imgRight = null;
        this._caseFrames = [];
        this._podsFrames = [];
        super.destroy();
    }
});
