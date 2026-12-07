import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TWO_PI = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const VBOX = 'orientation' in St.BoxLayout.prototype
    ? {orientation: Clutter.Orientation.VERTICAL}
    : {vertical: true};

function drawPillPath(cr, x, y, w, h) {
    if (w <= 0 || h <= 0)
        return;
    const r = Math.min(h / 2, w / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
    cr.arc(x + r, y + r, r, Math.PI / 2, (3 * Math.PI) / 2);
    cr.closePath();
}

function batteryColorRGBA(level, charging) {
    if (level < 20 && !charging)
        return [1.00, 0.27, 0.23, 1.0]; // Apple System Red #FF453A
    if (level < 50 && !charging)
        return [1.00, 0.62, 0.04, 1.0]; // Apple System Amber #FF9F0A
    return [0.19, 0.82, 0.35, 1.0];     // Apple System Green #30D158
}

function modeGlowSpec(mode) {
    switch (mode) {
    case 1: // Off — calm moonlit neutral glow over black
        return {
            c1: [0.98, 0.72, 0.34, 0.42],
            c2: [0.92, 0.48, 0.22, 0.24],
            rim: [1.00, 0.80, 0.46, 0.34],
        };
    case 2: // ANC — Apple System Blue #0A84FF glow over black
        return {
            c1: [0.04, 0.52, 1.00, 0.52],
            c2: [0.36, 0.36, 0.90, 0.28],
            rim: [0.58, 0.78, 1.00, 0.34],
        };
    case 3: // Transparency — Apple Teal #40C8E0 glow over black
        return {
            c1: [0.22, 0.84, 0.82, 0.46],
            c2: [0.16, 0.64, 0.96, 0.24],
            rim: [0.52, 0.94, 0.90, 0.32],
        };
    case 4: // Adaptive — cyan + indigo dual-lobe glow over black
    default:
        return {
            c1: [0.22, 0.78, 0.96, 0.44],
            c2: [0.54, 0.42, 1.00, 0.44],
            rim: [0.68, 0.74, 1.00, 0.34],
        };
    }
}

const IslandBackdrop = GObject.registerClass(
class IslandBackdrop extends St.DrawingArea {
    _init() {
        super._init({
            x_expand: true,
            y_expand: true,
        });
        this._time = 0;
        this._mode = 2;
        const init = modeGlowSpec(2);
        this._c1 = [...init.c1];
        this._c2 = [...init.c2];
        this._rim = [...init.rim];
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setMode(mode, instant = false) {
        this._mode = mode;
        if (instant) {
            const spec = modeGlowSpec(mode);
            this._c1 = [...spec.c1];
            this._c2 = [...spec.c2];
            this._rim = [...spec.rim];
        }
        this.queue_repaint();
    }

    tick(dt = 0.08) {
        this._time += dt;
        const target = modeGlowSpec(this._mode);
        for (let i = 0; i < 4; i++) {
            this._c1[i] = lerp(this._c1[i], target.c1[i], 0.18);
            this._c2[i] = lerp(this._c2[i], target.c2[i], 0.18);
            this._rim[i] = lerp(this._rim[i], target.rim[i], 0.18);
        }
        this.queue_repaint();
    }

    _drawGlowLobe(cr, cx, cy, rx, ry, rgba) {
        if (rgba[3] <= 0.005)
            return;
        cr.save();
        cr.translate(cx, cy);
        cr.scale(rx, ry);
        const grad = new Cairo.RadialGradient(0, 0, 0.0, 0, 0, 1.0);
        grad.addColorStopRGBA(0.0, rgba[0], rgba[1], rgba[2], rgba[3]);
        grad.addColorStopRGBA(0.45, rgba[0], rgba[1], rgba[2], rgba[3] * 0.42);
        grad.addColorStopRGBA(1.0, rgba[0], rgba[1], rgba[2], 0.0);
        cr.setSource(grad);
        cr.arc(0, 0, 1.0, 0, TWO_PI);
        cr.fill();
        cr.restore();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        if (w <= 2 || h <= 2) {
            cr.$dispose();
            return;
        }

        const t = this._time;
        const breathe = 0.92 + 0.08 * Math.sin(t * 1.1);

        // 1. Pitch-black Apple Dynamic Island core
        cr.save();
        drawPillPath(cr, 0.5, 0.5, w - 1, h - 1);
        const base = new Cairo.LinearGradient(0, 0, 0, h);
        base.addColorStopRGBA(0, 0.045, 0.048, 0.062, 0.96);
        base.addColorStopRGBA(1, 0.015, 0.017, 0.024, 0.98);
        cr.setSource(base);
        cr.fillPreserve();
        cr.clip();

        // 2. Soft localized mode glow over the dark center (ends stay deep black)
        const driftX = Math.sin(t * 0.55) * w * 0.045;
        const spread = this._mode === 4 ? 0.085 : 0.035;

        this._drawGlowLobe(
            cr,
            w * (0.50 - spread) + driftX,
            h * 0.68,
            w * 0.25 * breathe,
            h * 0.78 * breathe,
            this._c1
        );

        this._drawGlowLobe(
            cr,
            w * (0.50 + spread) - driftX,
            h * 0.62,
            w * 0.23 * breathe,
            h * 0.72 * breathe,
            this._c2
        );

        // Top Liquid Glass specular reflection arc
        const sheen = new Cairo.LinearGradient(0, 0, 0, h * 0.42);
        sheen.addColorStopRGBA(0, 1, 1, 1, 0.13);
        sheen.addColorStopRGBA(1, 1, 1, 1, 0.0);
        cr.setSource(sheen);
        cr.rectangle(0, 0, w, h * 0.42);
        cr.fill();
        cr.restore();

        // 3. Directional Liquid Glass rim (brighter across top edge, softer at bottom)
        drawPillPath(cr, 0.5, 0.5, w - 1, h - 1);
        const rimGrad = new Cairo.LinearGradient(0, 0, 0, h);
        rimGrad.addColorStopRGBA(0, 1.0, 1.0, 1.0, this._rim[3] + 0.18);
        rimGrad.addColorStopRGBA(0.5, this._rim[0], this._rim[1], this._rim[2], this._rim[3] * 0.55);
        rimGrad.addColorStopRGBA(1, this._rim[0], this._rim[1], this._rim[2], this._rim[3] * 0.80);
        cr.setSource(rimGrad);
        cr.setLineWidth(1.0);
        cr.stroke();

        cr.$dispose();
    }
});

const PodBatteryRing = GObject.registerClass(
class PodBatteryRing extends St.DrawingArea {
    _init(side, podSurface) {
        super._init({
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._side = side;
        this._podSurf = podSurface;
        this._level = -1;
        this._charging = false;
        this._scale = 1.0;

        this._applyMetrics();
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setScale(scale) {
        this._scale = scale;
        this._applyMetrics();
        this.queue_repaint();
    }

    _applyMetrics() {
        this.set_size(Math.round(58 * this._scale), Math.round(34 * this._scale));
    }

    setBattery(level, charging, readable) {
        const show = Boolean(readable) && typeof level === 'number' && level >= 0;
        this.visible = show;
        if (!show)
            return;
        const clamped = Math.max(0, Math.min(100, Math.round(level)));
        const ch = Boolean(charging);
        if (this._level === clamped && this._charging === ch)
            return;
        this._level = clamped;
        this._charging = ch;
        this.queue_repaint();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const s = this._scale;

        const ringR = Math.min(h * 0.43, 14 * s);
        const isLeft = this._side === 'left';
        const iconCx = isLeft ? Math.round(11 * s) : w - Math.round(11 * s);
        const ringCx = isLeft ? w - ringR - 2 * s : ringR + 2 * s;
        const cy = h / 2;

        if (this._podSurf) {
            const targetH = Math.min(h * 0.82, 26 * s);
            const ps = targetH / this._podSurf.getHeight();
            const pw = this._podSurf.getWidth() * ps;
            const ph = this._podSurf.getHeight() * ps;
            cr.save();
            cr.translate(iconCx - pw / 2, cy - ph / 2);
            cr.scale(ps, ps);
            cr.setSourceSurface(this._podSurf, 0, 0);
            cr.paint();
            cr.restore();
        } else {
            cr.setSourceRGBA(0.95, 0.96, 1.0, 0.92);
            cr.arc(iconCx, cy, 4.5 * s, 0, TWO_PI);
            cr.fill();
        }

        const strokeW = Math.max(2.0, 2.4 * s);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(strokeW);
        cr.setSourceRGBA(1, 1, 1, 0.16);
        cr.arc(ringCx, cy, ringR, 0, TWO_PI);
        cr.stroke();

        const [r, g, b, a] = batteryColorRGBA(this._level, this._charging);
        const frac = this._level / 100;
        if (frac > 0.01) {
            const startAng = -Math.PI / 2;
            const endAng = startAng + frac * TWO_PI;
            cr.setSourceRGBA(r, g, b, a);
            cr.arc(ringCx, cy, ringR, startAng, endAng);
            cr.stroke();
        }

        const label = `${this._level}`;
        const fontSize = Math.max(8, Math.round((this._level >= 100 ? 8.2 : 9.6) * s));
        cr.selectFontFace('SF Pro Rounded', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(fontSize);
        const ext = cr.textExtents(label);
        const xb = ext.xBearing ?? ext.x_bearing ?? 0;
        const yb = ext.yBearing ?? ext.y_bearing ?? -fontSize * 0.72;
        const tw = ext.width ?? 0;
        const th = ext.height ?? fontSize * 0.72;

        cr.setSourceRGBA(0.98, 0.99, 1.0, 0.98);
        cr.moveTo(ringCx - tw / 2 - xb, cy - th / 2 - yb);
        cr.showText(label);

        if (this._charging) {
            cr.setSourceRGBA(1.0, 0.84, 0.04, 0.98);
            cr.arc(ringCx, cy - ringR, Math.max(1.5, 1.8 * s), 0, TWO_PI);
            cr.fill();
        }

        cr.$dispose();
    }
});

const IslandMiniWave = GObject.registerClass(
class IslandMiniWave extends St.DrawingArea {
    _init() {
        super._init({
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._time = 0;
        this._mode = 2;
        this._scale = 1.0;
        this.set_size(24, 14);
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setScale(scale) {
        this._scale = scale;
        this.set_size(Math.round(24 * scale), Math.round(14 * scale));
        this.queue_repaint();
    }

    setMode(mode) {
        this._mode = mode;
        this.queue_repaint();
    }

    tick() {
        this._time += 0.16;
        this.queue_repaint();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();

        let r = 0.04, g = 0.52, b = 1.0;
        if (this._mode === 1) {
            r = 0.98; g = 0.74; b = 0.38;
        } else if (this._mode === 3) {
            r = 0.25; g = 0.84; b = 0.86;
        } else if (this._mode === 4) {
            const mix = 0.5 + 0.5 * Math.sin(this._time * 0.5);
            r = 0.25 + mix * 0.42;
            g = 0.80 - mix * 0.30;
            b = 1.00;
        }

        const bars = 4;
        const barW = Math.max(2, 2.4 * this._scale);
        const gap = (w - bars * barW) / (bars + 1);
        const amp = this._mode === 1 ? 0.28 : 1.0;

        for (let i = 0; i < bars; i++) {
            const wave = 0.5 + 0.5 * Math.sin(this._time * 1.4 + i * 1.25);
            const barH = Math.max(3, 3 + wave * (h - 4) * amp);
            const x = gap + i * (barW + gap);
            const y = (h - barH) / 2;
            const rad = barW / 2;

            cr.newSubPath();
            cr.arc(x + rad, y + rad, rad, Math.PI, 0);
            cr.arc(x + rad, y + barH - rad, rad, 0, Math.PI);
            cr.closePath();
            cr.setSourceRGBA(r, g, b, 0.96);
            cr.fill();
        }

        cr.$dispose();
    }
});

export class DynamicIsland {
    constructor(extensionPath, onClickCallback, initialScale = 1.0) {
        this._hideTimerId = 0;
        this._animTimerId = 0;
        this._scale = Math.max(0.75, Math.min(1.45, initialScale));
        this._isOpen = false;
        this._isClosing = false;
        this._sticky = false;
        this._animGen = 0;

        this._leftSurf = this._loadSurface(extensionPath, 'pod_left.png');
        this._rightSurf = this._loadSurface(extensionPath, 'pod_right.png');

        this._chromeWrapper = new St.Widget({
            reactive: false,
            layout_manager: new Clutter.BinLayout(),
        });

        this._pill = new St.Button({
            style_class: 'lp-island',
            reactive: true,
            can_focus: false,
            visible: false,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.0}),
        });

        const stack = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });

        this._backdrop = new IslandBackdrop();
        this._row = new St.BoxLayout({
            style_class: 'lp-island-inner',
            x_expand: true,
            y_expand: true,
        });

        this._leftRing = new PodBatteryRing('left', this._leftSurf);
        this._rightRing = new PodBatteryRing('right', this._rightSurf);

        const centerCol = new St.BoxLayout({
            ...VBOX,
            style_class: 'lp-island-center',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleRow = new St.BoxLayout({
            style_class: 'lp-island-title-row',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._titleLbl = new St.Label({text: 'AirPods Pro 2', style_class: 'lp-island-title'});
        this._wave = new IslandMiniWave();
        titleRow.add_child(this._titleLbl);
        titleRow.add_child(this._wave);

        this._subLbl = new St.Label({
            text: 'Active Noise Cancellation',
            style_class: 'lp-island-sub',
            x_align: Clutter.ActorAlign.CENTER,
        });

        centerCol.add_child(titleRow);
        centerCol.add_child(this._subLbl);

        this._row.add_child(this._leftRing);
        this._row.add_child(centerCol);
        this._row.add_child(this._rightRing);

        stack.add_child(this._backdrop);
        stack.add_child(this._row);
        this._pill.set_child(stack);

        this._pill.connect('clicked', () => {
            this.hideAnimated();
            if (!Main.layoutManager.primaryMonitor?.inFullscreen)
                onClickCallback?.();
        });

        this._chromeWrapper.add_child(this._pill);
        Main.layoutManager.addTopChrome(this._chromeWrapper, {
            affectsStruts: false,
            trackFullscreen: false,
        });

        this.setSizeScale(this._scale);
    }

    _loadSurface(extPath, filename) {
        const path = GLib.build_filenamev([extPath, 'assets', filename]);
        if (!GLib.file_test(path, GLib.FileTest.EXISTS))
            return null;
        try {
            return Cairo.ImageSurface.createFromPNG(path);
        } catch (_e) {
            return null;
        }
    }

    _startLoop() {
        if (this._animTimerId)
            return;
        this._animTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 36, () => {
            this._wave.tick();
            this._backdrop.tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopLoop() {
        if (this._animTimerId) {
            GLib.Source.remove(this._animTimerId);
            this._animTimerId = 0;
        }
    }

    setSizeScale(scale) {
        this._scale = Math.max(0.75, Math.min(1.45, Number(scale) || 1.0));
        const s = this._scale;
        const w = Math.round(332 * s);
        const h = Math.round(52 * s);
        const padH = Math.round(13 * s);
        const titlePx = Math.round(12.5 * s);
        const subPx = Math.round(11 * s);

        this._pill.set_style(`width: ${w}px; height: ${h}px; padding: 0;`);
        this._backdrop.set_size(w, h);
        this._row.set_style(`padding: 0 ${padH}px;`);
        this._titleLbl.set_style(`font-size: ${titlePx}px;`);
        this._subLbl.set_style(`font-size: ${subPx}px;`);
        this._leftRing.setScale(s);
        this._rightRing.setScale(s);
        this._wave.setScale(s);
        this._reposition(w);
    }

    _reposition(widthOverride = null) {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const w = widthOverride ?? Math.round(332 * this._scale);
        this._chromeWrapper.set_position(
            monitor.x + Math.round((monitor.width - w) / 2),
            monitor.y + 8
        );
    }

    updateBatteryIfOpen(leftBat, rightBat) {
        if (!this._isOpen || this._isClosing)
            return;
        const lReadable = leftBat && leftBat.connected && leftBat.level >= 0;
        const rReadable = rightBat && rightBat.connected && rightBat.level >= 0;
        this._leftRing.setBattery(leftBat?.level ?? -1, leftBat?.charging, lReadable);
        this._rightRing.setBattery(rightBat?.level ?? -1, rightBat?.charging, rReadable);
    }

    showEvent({
        title,
        subtitle,
        mode = 2,
        leftBat = null,
        rightBat = null,
        sticky = false,
        durationMs = 6000,
    }) {
        if (Main.sessionMode.isLocked)
            return;

        const parent = this._chromeWrapper.get_parent();
        if (parent)
            parent.set_child_above_sibling(this._chromeWrapper, null);

        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }

        const freshOpen = !this._isOpen || this._isClosing;
        this._sticky = Boolean(sticky);
        this._titleLbl.text = title;
        this._subLbl.text = subtitle;
        this._wave.setMode(mode);
        this._backdrop.setMode(mode, freshOpen);

        const lReadable = leftBat && leftBat.connected && leftBat.level >= 0;
        const rReadable = rightBat && rightBat.connected && rightBat.level >= 0;
        this._leftRing.setBattery(leftBat?.level ?? -1, leftBat?.charging, lReadable);
        this._rightRing.setBattery(rightBat?.level ?? -1, rightBat?.charging, rReadable);

        this._reposition();

        if (this._isOpen && !this._isClosing) {
            this._startLoop();
        } else if (this._isClosing) {
            this._animGen++;
            this._isClosing = false;
            this._isOpen = true;
            this._pill.remove_all_transitions();
            this._pill.visible = true;
            this._startLoop();
            this._pill.ease({
                opacity: 255,
                duration: 150,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._pill.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                translation_y: 0,
                duration: 240,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            this._animGen++;
            this._isOpen = true;
            this._isClosing = false;
            this._pill.remove_all_transitions();
            this._pill.visible = true;
            this._pill.opacity = 0;
            this._pill.scale_x = 0.56;
            this._pill.scale_y = 0.74;
            this._pill.translation_y = -12;
            this._startLoop();

            this._pill.ease({
                opacity: 255,
                duration: 160,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this._pill.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                translation_y: 0,
                duration: 340,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        }

        if (!this._sticky) {
            this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, durationMs, () => {
                this._hideTimerId = 0;
                this.hideAnimated();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    hideAnimated() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
        this._sticky = false;
        if (!this._isOpen && !this._pill.visible)
            return;

        const gen = ++this._animGen;
        this._isClosing = true;
        this._pill.remove_all_transitions();
        this._pill.ease({
            opacity: 0,
            scale_x: 0.56,
            scale_y: 0.74,
            translation_y: -12,
            duration: 220,
            mode: Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => {
                if (gen !== this._animGen)
                    return;
                this._isOpen = false;
                this._isClosing = false;
                this._stopLoop();
                this._pill.visible = false;
            },
        });
    }

    destroy() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
        this._stopLoop();
        Main.layoutManager.removeChrome(this._chromeWrapper);
        this._chromeWrapper.destroy();
    }
}
