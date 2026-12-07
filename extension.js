import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

import {DynamicIsland} from './dynamicIsland.js';
import {LiquidGlassBackdrop, LiquidGlassSegmented, LiquidGlassSwitch} from './liquidGlass.js';
import {PodCanvas} from './podCanvas.js';

const TWO_PI = Math.PI * 2;
const AAP_UUID = '74ec2172-0bad-4d01-8f77-997b2be0722a';
const VBOX = 'orientation' in St.BoxLayout.prototype
    ? {orientation: Clutter.Orientation.VERTICAL}
    : {vertical: true};

const MODES = [
    {id: 1, bit: 0x01, label: 'Off', full: 'Noise Control Off', lens: 'lp-lens-off', chip: 'lp-chip-off'},
    {id: 2, bit: 0x02, label: 'ANC', full: 'Noise Cancellation', lens: 'lp-lens-anc', chip: 'lp-chip-anc'},
    {id: 3, bit: 0x04, label: 'Transp.', full: 'Transparency', lens: 'lp-lens-trans', chip: 'lp-chip-trans'},
    {id: 4, bit: 0x08, label: 'Adaptive', full: 'Adaptive Audio', lens: 'lp-lens-adapt', chip: 'lp-chip-adapt'},
];

const DI_PRESETS = [
    {label: 'S', scale: 0.85},
    {label: 'M', scale: 1.00},
    {label: 'L', scale: 1.20},
    {label: 'XL', scale: 1.38},
];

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

function loadUserPrefs() {
    const defaults = {islandEnabled: true, islandScale: 1.0, trayIconMode: 'auto'};
    const path = GLib.build_filenamev([GLib.get_user_config_dir(), 'hush', 'prefs.json']);
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (ok) {
            const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            return {...defaults, ...parsed};
        }
    } catch (_e) {
        // First run or unreadable prefs
    }
    return defaults;
}

function saveUserPrefs(prefs) {
    try {
        const dir = GLib.build_filenamev([GLib.get_user_config_dir(), 'hush']);
        GLib.mkdir_with_parents(dir, 0o700);
        const path = GLib.build_filenamev([dir, 'prefs.json']);
        GLib.file_set_contents(path, JSON.stringify(prefs, null, 2));
    } catch (_e) {
        // Non-fatal
    }
}

// ---- Icon-Only Symbolic Tray Icon (Case or Headphones) ----
const TrayIcon = GObject.registerClass(
class TrayIcon extends St.DrawingArea {
    _init() {
        super._init({
            width: 18,
            height: 18,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lp-tray-icon',
        });
        this._kind = 'case';
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setKind(kind) {
        if (this._kind === kind)
            return;
        this._kind = kind;
        this.queue_repaint();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const color = area.get_theme_node().get_foreground_color();
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);

        if (this._kind === 'case') {
            drawRoundedRect(cr, 1.5, 3.0, w - 3.0, h - 6.0, 4.2);
            cr.setLineWidth(1.55);
            cr.stroke();

            cr.moveTo(1.8, 7.3);
            cr.lineTo(w - 1.8, 7.3);
            cr.setLineWidth(1.25);
            cr.stroke();

            cr.moveTo(w / 2 - 2.1, 7.3);
            cr.lineTo(w / 2 + 2.1, 7.3);
            cr.setLineWidth(2.0);
            cr.stroke();

            cr.arc(w / 2, 10.7, 1.25, 0, TWO_PI);
            cr.fill();
        } else {
            cr.setLineWidth(1.7);
            cr.arc(w / 2, h * 0.54, 6.2, Math.PI, 0);
            cr.stroke();

            drawRoundedRect(cr, 2.0, 9.2, 3.4, 6.2, 1.6);
            cr.fill();
            drawRoundedRect(cr, w - 5.4, 9.2, 3.4, 6.2, 1.6);
            cr.fill();
        }
        cr.$dispose();
    }
});

// ---- SF-Symbols-Inspired Listening Mode Glyph ----
const ModeGlyph = GObject.registerClass(
class ModeGlyph extends St.DrawingArea {
    _init(modeId) {
        super._init({
            width: 20,
            height: 20,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._modeId = modeId;
        this._active = false;
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setActive(active) {
        const next = Boolean(active);
        if (this._active === next)
            return;
        this._active = next;
        this.queue_repaint();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const cx = w / 2;
        const cy = h / 2;

        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setSourceRGBA(1.0, 1.0, 1.0, this._active ? 0.98 : 0.60);

        if (this._modeId === 1) {
            cr.setLineWidth(1.5);
            cr.arc(cx, cy, 6.0, 0, TWO_PI);
            cr.stroke();
            cr.moveTo(cx - 4.8, cy + 4.8);
            cr.lineTo(cx + 4.8, cy - 4.8);
            cr.stroke();
        } else if (this._modeId === 2) {
            cr.setLineWidth(1.55);
            cr.arc(cx, cy, 6.8, -0.95, 0.95);
            cr.stroke();
            cr.arc(cx, cy, 6.8, Math.PI - 0.95, Math.PI + 0.95);
            cr.stroke();
            cr.arc(cx, cy, 3.2, 0, TWO_PI);
            cr.fill();
        } else if (this._modeId === 3) {
            cr.arc(cx, cy, 2.0, 0, TWO_PI);
            cr.fill();
            cr.setLineWidth(1.4);
            cr.arc(cx, cy, 4.9, -0.85, 0.85);
            cr.stroke();
            cr.arc(cx, cy, 4.9, Math.PI - 0.85, Math.PI + 0.85);
            cr.stroke();
            cr.arc(cx, cy, 7.7, -0.75, 0.75);
            cr.stroke();
            cr.arc(cx, cy, 7.7, Math.PI - 0.75, Math.PI + 0.75);
            cr.stroke();
        } else {
            cr.setLineWidth(1.45);
            cr.moveTo(cx, cy - 7.0);
            cr.curveTo(cx + 1.3, cy - 1.3, cx + 1.3, cy - 1.3, cx + 7.0, cy);
            cr.curveTo(cx + 1.3, cy + 1.3, cx + 1.3, cy + 1.3, cx, cy + 7.0);
            cr.curveTo(cx - 1.3, cy + 1.3, cx - 1.3, cy + 1.3, cx - 7.0, cy);
            cr.curveTo(cx - 1.3, cy - 1.3, cx - 1.3, cy - 1.3, cx, cy - 7.0);
            cr.closePath();
            if (this._active)
                cr.fill();
            else
                cr.stroke();
        }

        cr.$dispose();
    }
});

// ---- Minimal Apple Circular Battery Gauge (No Box Nesting) ----
const BatteryRing = GObject.registerClass(
class BatteryRing extends St.DrawingArea {
    _init() {
        super._init({
            width: 38,
            height: 38,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._level = -1;
        this._charging = false;
        this._valid = false;
        this.connect('repaint', this._onRepaint.bind(this));
    }

    setLevel(level, charging, valid) {
        const ch = Boolean(charging);
        const va = Boolean(valid);
        if (this._level === level && this._charging === ch && this._valid === va)
            return;
        this._level = level;
        this._charging = ch;
        this._valid = va;
        this.queue_repaint();
    }

    _onRepaint(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const cx = w / 2;
        const cy = h / 2;
        const rad = 15.5;

        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(2.8);
        cr.setSourceRGBA(1, 1, 1, 0.14);
        cr.arc(cx, cy, rad, 0, TWO_PI);
        cr.stroke();

        if (this._valid && this._level >= 0) {
            const pct = Math.max(0, Math.min(100, this._level)) / 100;
            if (this._level < 20 && !this._charging)
                cr.setSourceRGBA(1.00, 0.27, 0.23, 0.98); // #FF453A
            else if (this._level < 50 && !this._charging)
                cr.setSourceRGBA(1.00, 0.62, 0.04, 0.98); // #FF9F0A
            else
                cr.setSourceRGBA(0.19, 0.82, 0.35, 0.98); // #30D158

            if (pct > 0.01) {
                cr.arc(cx, cy, rad, -Math.PI / 2, -Math.PI / 2 + pct * TWO_PI);
                cr.stroke();
            }

            if (this._charging) {
                cr.setSourceRGBA(1.0, 0.84, 0.04, 0.98);
                cr.arc(cx, cy - rad, 2.0, 0, TWO_PI);
                cr.fill();
            }
        }

        const txt = (this._valid && this._level >= 0) ? `${this._level}` : '--';
        const fontSize = (this._valid && this._level >= 100) ? 9.5 : 11.0;
        cr.selectFontFace('SF Pro Rounded', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
        cr.setFontSize(fontSize);
        const ext = cr.textExtents(txt);
        const xb = ext.xBearing ?? ext.x_bearing ?? 0;
        const yb = ext.yBearing ?? ext.y_bearing ?? -fontSize * 0.72;
        const tw = ext.width ?? 0;
        const th = ext.height ?? fontSize * 0.72;

        cr.setSourceRGBA(1.0, 1.0, 1.0, this._valid ? 0.96 : 0.45);
        cr.moveTo(cx - tw / 2 - xb, cy - th / 2 - yb);
        cr.showText(txt);

        cr.$dispose();
    }
});

const HushIndicator = GObject.registerClass(
class HushIndicator extends PanelMenu.Button {
    _init(extensionPath) {
        super._init(0.5, 'Hush');
        this._extPath = extensionPath;
        this._prefs = loadUserPrefs();

        this._proc = null;
        this._stdin = null;
        this._stdout = null;
        this._cancellable = null;
        this._dbusSubId = 0;
        this._timers = new Map();
        this._connectedMac = null;
        this._deviceName = 'AirPods Pro 2';

        this._activeTab = 'audio';
        this._allowConnectPopup = false;
        this._lastAnnounced = {connected: false, mode: 2, inCase: true, speaking: false};

        this._state = {
            connected: false,
            mode: 2,
            conv_awareness: false,
            adaptive_level: 50,
            speaking: false,
            pods: {left: 'in_case', right: 'in_case'},
            battery: {
                left: {level: -1, charging: false, connected: false},
                right: {level: -1, charging: false, connected: false},
                case: {level: -1, charging: false, connected: false},
            },
            settings: {
                cycle_mask: 0x0E,
                mic_mode: 0,
                hold_left: 1,
                hold_right: 1,
                ear_detection: true,
                one_bud_anc: false,
                personalized_volume: false,
                loud_reduction: false,
                allow_off: true,
                case_sounds: true,
                sleep_detect: false,
                volume_swipe: true,
                tone_volume: 80,
                press_speed: 0,
                hold_duration: 0,
                swipe_duration: 0,
            },
        };

        this._island = new DynamicIsland(
            this._extPath,
            () => this.menu.open(true),
            this._prefs.islandScale
        );

        this._buildTrayIcon();
        this._buildGlassPopover();

        this.menu.connect('open-state-changed', (_m, isOpen) => {
            this._glassBg.setActive(isOpen);
            if (isOpen) {
                if (this._activeTab === 'audio')
                    this._canvas.startAnimation();
                this._debounce('glass_align', () => this._glassBg.syncGeometry(), 16);
                if (this._state.connected &&
                    this._state.battery.left.level < 0 &&
                    this._state.battery.right.level < 0)
                    this._sendCommand({cmd: 'refresh'});
            } else {
                this._canvas.stopAnimation();
            }
        });

        this._debounce('unlock_grace', () => {
            this._allowConnectPopup = true;
        }, 1600);

        this._watchBlueZ();
        this._scanBlueZ();
    }

    _buildTrayIcon() {
        const bin = new St.Bin({style_class: 'lp-tray-bin'});
        this._trayIcon = new TrayIcon();
        bin.set_child(this._trayIcon);
        this.add_child(bin);
    }

    _buildGlassPopover() {
        this.menu.actor.add_style_class_name('lp-boxpointer');
        this.menu.box.add_style_class_name('lp-menu-box');

        const rootItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
            style_class: 'lp-root-item',
        });

        // Single floating Liquid Glass squircle surface (no nested bordered boxes)
        const glassShell = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'lp-glass-shell',
        });

        this._glassBg = new LiquidGlassBackdrop({
            radius: 28,
            bevel: 15,
            tint: 0.52,
            blurRadius: 46,
        });

        const card = new St.BoxLayout({...VBOX, style_class: 'lp-glass-card'});
        card.connect('notify::allocation', () => {
            if (this.menu.isOpen)
                this._glassBg.syncGeometry();
        });

        glassShell.add_child(this._glassBg);
        glassShell.add_child(card);
        rootItem.add_child(glassShell);
        this.menu.addMenuItem(rootItem);

        // Header: SF Pro Title + Subtitle + Status Pill
        const header = new St.BoxLayout({style_class: 'lp-header', x_expand: true});
        const titleBox = new St.BoxLayout({...VBOX, x_expand: true});
        this._titleLabel = new St.Label({text: 'AirPods Pro 2', style_class: 'lp-title'});
        this._subLabel = new St.Label({text: 'Not Connected', style_class: 'lp-subtitle'});
        titleBox.add_child(this._titleLabel);
        titleBox.add_child(this._subLabel);

        this._statusBadge = new St.Label({
            text: 'Offline',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'lp-status-pill',
        });
        header.add_child(titleBox);
        header.add_child(this._statusBadge);
        card.add_child(header);

        // Gliding-Lens 2-Tab Bar (Acoustic | Settings)
        this._tabControl = new LiquidGlassSegmented({
            items: [{label: 'Acoustic'}, {label: 'Settings'}],
            styleClass: 'lp-seg-track lp-tab-track',
            lensClass: 'lp-seg-lens lp-tab-lens',
            btnClass: 'lp-seg-btn lp-tab-btn',
        });
        this._tabControl.connect('selected', (_w, idx) => this._switchTab(idx === 0 ? 'audio' : 'settings'));
        card.add_child(this._tabControl);

        // ---- TAB 1: ACOUSTIC STAGE ----
        this._audioPage = new St.BoxLayout({...VBOX, style_class: 'lp-page', x_expand: true});

        this._canvas = new PodCanvas(this._extPath);
        this._audioPage.add_child(this._canvas);

        // Open, floating battery rings directly on the glass (Case auto-hides when unread)
        const batRow = new St.BoxLayout({style_class: 'lp-battery-row', x_expand: true});
        batRow.layout_manager.homogeneous = true;
        this._batCaps = {
            left: this._makeBatteryItem('Left'),
            right: this._makeBatteryItem('Right'),
            case: this._makeBatteryItem('Case'),
        };
        batRow.add_child(this._batCaps.left.box);
        batRow.add_child(this._batCaps.right.box);
        batRow.add_child(this._batCaps.case.box);
        this._audioPage.add_child(batRow);

        this._audioPage.add_child(this._makeDivider());

        // Gliding-Lens 4-Mode Listening Control Dock
        this._modeGlyphs = new Map();
        const modeItems = MODES.map(m => {
            const inner = new St.BoxLayout({...VBOX, style_class: 'lp-dock-inner'});
            const glyph = new ModeGlyph(m.id);
            const lbl = new St.Label({
                text: m.label,
                style_class: 'lp-dock-label',
                x_align: Clutter.ActorAlign.CENTER,
            });
            inner.add_child(glyph);
            inner.add_child(lbl);
            this._modeGlyphs.set(m.id, glyph);
            return {child: inner, lensClass: m.lens};
        });

        this._modeControl = new LiquidGlassSegmented({
            items: modeItems,
            styleClass: 'lp-dock-track',
            lensClass: 'lp-dock-lens',
            btnClass: 'lp-dock-btn',
        });
        this._modeControl.connect('selected', (_w, idx) => this._requestMode(MODES[idx].id));
        this._audioPage.add_child(this._modeControl);

        // Adaptive Noise Level Slider (only shown in Adaptive mode)
        this._adaptiveBox = new St.BoxLayout({...VBOX, style_class: 'lp-flat-block', x_expand: true});
        const adTop = new St.BoxLayout({x_expand: true});
        adTop.add_child(new St.Label({text: 'Adaptive Audio', style_class: 'lp-row-label', x_expand: true}));
        this._adaptiveValLabel = new St.Label({text: '50%', style_class: 'lp-row-value'});
        adTop.add_child(this._adaptiveValLabel);
        this._adaptiveSlider = new Slider.Slider(0.5);
        this._adaptiveSlider.add_style_class_name('lp-glass-slider');
        this._adaptiveSlider.connect('notify::value', () => {
            const pct = Math.round(this._adaptiveSlider.value * 100);
            this._adaptiveValLabel.text = `${pct}%`;
            this._state.adaptive_level = pct;
            this._canvas.setState({adaptiveLevel: pct});
            this._debounce('adaptive', () => this._sendCommand({cmd: 'set_adaptive_level', level: pct}));
        });
        this._adaptiveBox.add_child(adTop);
        this._adaptiveBox.add_child(this._adaptiveSlider);
        this._audioPage.add_child(this._adaptiveBox);

        this._audioPage.add_child(this._makeDivider());

        // Conversation Awareness Row (clean, borderless)
        this._caSwitch = new LiquidGlassSwitch(false);
        this._caSwitch.connect('toggled', (_sw, on) => this._requestCA(on));
        this._audioPage.add_child(
            this._makeSwitchRow('Conversation Awareness', 'Lowers media when you speak', this._caSwitch)
        );

        card.add_child(this._audioPage);

        // ---- TAB 2: COMPLETE macOS AIRPODS SETTINGS (FLAT HIG LISTS) ----
        this._settingsScroll = new St.ScrollView({
            style_class: 'lp-settings-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            visible: false,
            x_expand: true,
        });
        const sBox = new St.BoxLayout({...VBOX, style_class: 'lp-settings-box', x_expand: true});
        this._settingsScroll.set_child(sBox);
        this._settingsWidgets = {};

        // Section 1: Dynamic Island & Tray
        sBox.add_child(new St.Label({text: 'DYNAMIC ISLAND & TRAY', style_class: 'lp-sec-hdr'}));
        this._islandSwitch = new LiquidGlassSwitch(this._prefs.islandEnabled);
        this._islandSwitch.connect('toggled', (_sw, on) => {
            this._prefs.islandEnabled = on;
            saveUserPrefs(this._prefs);
            if (!on)
                this._island.hideAnimated();
        });
        sBox.add_child(this._makeSwitchRow('Dynamic Island', 'Live overlay on connect, lid open & modes', this._islandSwitch));
        sBox.add_child(this._makeDivider());

        const diSizeBlock = new St.BoxLayout({...VBOX, style_class: 'lp-flat-block', x_expand: true});
        const diTop = new St.BoxLayout({x_expand: true});
        diTop.add_child(new St.Label({text: 'Island Size', style_class: 'lp-row-label', x_expand: true}));
        this._diSizeLabel = new St.Label({text: `${Math.round(this._prefs.islandScale * 100)}%`, style_class: 'lp-row-value'});
        diTop.add_child(this._diSizeLabel);
        diSizeBlock.add_child(diTop);

        this._diPresetControl = new LiquidGlassSegmented({
            items: DI_PRESETS.map(p => ({label: p.label})),
            styleClass: 'lp-seg-track lp-mini-track',
            lensClass: 'lp-seg-lens lp-mini-lens',
            btnClass: 'lp-seg-btn lp-mini-btn',
        });
        this._diPresetControl.connect('selected', (_w, idx) => this._setIslandScale(DI_PRESETS[idx].scale, true));
        diSizeBlock.add_child(this._diPresetControl);

        this._diSizeSlider = new Slider.Slider((this._prefs.islandScale - 0.75) / 0.70);
        this._diSizeSlider.add_style_class_name('lp-glass-slider');
        this._diSizeSlider.connect('notify::value', () => {
            const sc = Number((0.75 + this._diSizeSlider.value * 0.70).toFixed(2));
            this._setIslandScale(sc, false);
        });
        diSizeBlock.add_child(this._diSizeSlider);
        sBox.add_child(diSizeBlock);
        sBox.add_child(this._makeDivider());

        this._trayOpts = ['auto', 'case', 'headphones'];
        this._trayControl = this._makeGlidingRow(
            sBox, 'Top Bar Icon',
            ['Auto', 'Case', 'Headphones'],
            idx => {
                this._prefs.trayIconMode = this._trayOpts[idx];
                saveUserPrefs(this._prefs);
                this._syncUI();
            }
        );

        // Section 2: Press and Hold Cycle (Multi-Select)
        sBox.add_child(new St.Label({text: 'PRESS AND HOLD CYCLE', style_class: 'lp-sec-hdr'}));
        const cycleBlock = new St.BoxLayout({...VBOX, style_class: 'lp-flat-block', x_expand: true});
        cycleBlock.add_child(new St.Label({
            text: 'Choose at least 2 modes to cycle via stem press',
            style_class: 'lp-row-hint',
        }));
        const cycleTrack = new St.BoxLayout({style_class: 'lp-seg-track lp-mini-track', x_expand: true});
        cycleTrack.layout_manager.homogeneous = true;
        this._cycleButtons = new Map();
        for (const m of MODES) {
            const b = new St.Button({
                label: m.label,
                style_class: `lp-cycle-chip ${m.chip}`,
                x_expand: true,
                can_focus: true,
            });
            b.connect('clicked', () => this._toggleCycleBit(m.bit));
            cycleTrack.add_child(b);
            this._cycleButtons.set(m.bit, b);
        }
        cycleBlock.add_child(cycleTrack);
        sBox.add_child(cycleBlock);

        // Section 3: Press and Hold Left / Right
        sBox.add_child(new St.Label({text: 'PRESS AND HOLD AIRPODS', style_class: 'lp-sec-hdr'}));
        this._settingsWidgets.hold_left = this._makeSettingGlidingRow(
            sBox, 'Left AirPod', [{v: 1, l: 'Noise Control'}, {v: 5, l: 'Assistant'}], 'hold_left'
        );
        sBox.add_child(this._makeDivider());
        this._settingsWidgets.hold_right = this._makeSettingGlidingRow(
            sBox, 'Right AirPod', [{v: 1, l: 'Noise Control'}, {v: 5, l: 'Assistant'}], 'hold_right'
        );

        // Section 4: Audio & Smart Detection
        sBox.add_child(new St.Label({text: 'AUDIO & DETECTION', style_class: 'lp-sec-hdr'}));
        this._settingsWidgets.personalized_volume = this._addSettingSwitch(
            sBox, 'Personalized Volume', 'Adjusts media volume to environment', 'personalized_volume', true
        );
        this._settingsWidgets.loud_reduction = this._addSettingSwitch(
            sBox, 'Loud Sound Reduction', 'Reduces loud environmental noise', 'loud_reduction', true
        );
        this._settingsWidgets.allow_off = this._addSettingSwitch(
            sBox, 'Off Listening Mode', 'Allow turning noise control fully off', 'allow_off', true
        );
        this._settingsWidgets.ear_detection = this._addSettingSwitch(
            sBox, 'Automatic Ear Detection', 'Transfer audio when placed in ears', 'ear_detection', true
        );
        this._settingsWidgets.sleep_detect = this._addSettingSwitch(
            sBox, 'Pause Media When Asleep', 'Stops playback on sleep detection', 'sleep_detect', true
        );
        this._settingsWidgets.case_sounds = this._addSettingSwitch(
            sBox, 'Charging Case Sounds', 'Play chime when charging or low battery', 'case_sounds', false
        );

        // Section 5: Microphone
        sBox.add_child(new St.Label({text: 'MICROPHONE', style_class: 'lp-sec-hdr'}));
        this._settingsWidgets.mic_mode = this._makeSettingGlidingRow(
            sBox, 'Active Microphone',
            [{v: 0, l: 'Automatic'}, {v: 2, l: 'Left'}, {v: 1, l: 'Right'}],
            'mic_mode'
        );

        // Section 6: Accessibility & Touch Controls
        sBox.add_child(new St.Label({text: 'ACCESSIBILITY & TOUCH', style_class: 'lp-sec-hdr'}));
        this._settingsWidgets.one_bud_anc = this._addSettingSwitch(
            sBox, 'Noise Cancellation w/ One Pod', 'Allow ANC with a single AirPod', 'one_bud_anc', true
        );
        this._settingsWidgets.volume_swipe = this._addSettingSwitch(
            sBox, 'Volume Control Swipe', 'Swipe stem up or down for volume', 'volume_swipe', true
        );

        const toneBox = new St.BoxLayout({...VBOX, style_class: 'lp-flat-block', x_expand: true});
        const toneTop = new St.BoxLayout({x_expand: true});
        toneTop.add_child(new St.Label({text: 'Tone Volume', style_class: 'lp-row-label', x_expand: true}));
        this._toneValLabel = new St.Label({text: '80%', style_class: 'lp-row-value'});
        toneTop.add_child(this._toneValLabel);
        this._toneSlider = new Slider.Slider(0.76);
        this._toneSlider.add_style_class_name('lp-glass-slider');
        this._toneSlider.connect('notify::value', () => {
            const pct = Math.round(15 + this._toneSlider.value * 85);
            this._toneValLabel.text = `${pct}%`;
            this._state.settings.tone_volume = pct;
            this._debounce('tone', () => this._requestSetting('tone_volume', pct));
        });
        toneBox.add_child(toneTop);
        toneBox.add_child(this._toneSlider);
        sBox.add_child(toneBox);
        sBox.add_child(this._makeDivider());

        this._settingsWidgets.press_speed = this._makeSettingGlidingRow(
            sBox, 'Press Speed',
            [{v: 0, l: 'Default'}, {v: 1, l: 'Slower'}, {v: 2, l: 'Slowest'}],
            'press_speed'
        );
        sBox.add_child(this._makeDivider());
        this._settingsWidgets.hold_duration = this._makeSettingGlidingRow(
            sBox, 'Press & Hold Duration',
            [{v: 0, l: 'Default'}, {v: 1, l: 'Shorter'}, {v: 2, l: 'Shortest'}],
            'hold_duration'
        );
        sBox.add_child(this._makeDivider());
        this._settingsWidgets.swipe_duration = this._makeSettingGlidingRow(
            sBox, 'Volume Swipe Duration',
            [{v: 0, l: 'Default'}, {v: 1, l: 'Longer'}, {v: 2, l: 'Longest'}],
            'swipe_duration'
        );

        card.add_child(this._settingsScroll);

        this._switchTab('audio', false);
        this._syncUI();
    }

    _makeDivider() {
        return new St.Widget({style_class: 'lp-hairline', x_expand: true});
    }

    _makeBatteryItem(tag) {
        const box = new St.BoxLayout({...VBOX, style_class: 'lp-bat-item', x_expand: true});
        const ring = new BatteryRing();
        const tagLbl = new St.Label({
            text: tag,
            style_class: 'lp-bat-tag',
            x_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(ring);
        box.add_child(tagLbl);
        return {box, ring, tagLbl};
    }

    _makeSwitchRow(title, hint, sw) {
        const row = new St.BoxLayout({style_class: 'lp-switch-row', x_expand: true});
        const meta = new St.BoxLayout({...VBOX, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        meta.add_child(new St.Label({text: title, style_class: 'lp-row-label'}));
        if (hint)
            meta.add_child(new St.Label({text: hint, style_class: 'lp-row-hint'}));
        row.add_child(meta);
        row.add_child(sw);
        return row;
    }

    _addSettingSwitch(container, title, hint, key, addDivider) {
        const sw = new LiquidGlassSwitch(Boolean(this._state.settings[key]));
        sw.connect('toggled', (_s, on) => this._requestSetting(key, on));
        container.add_child(this._makeSwitchRow(title, hint, sw));
        if (addDivider)
            container.add_child(this._makeDivider());
        return sw;
    }

    _makeGlidingRow(container, title, labels, onIndex) {
        const block = new St.BoxLayout({...VBOX, style_class: 'lp-flat-block', x_expand: true});
        block.add_child(new St.Label({text: title, style_class: 'lp-row-label'}));
        const ctrl = new LiquidGlassSegmented({
            items: labels.map(label => ({label})),
            styleClass: 'lp-seg-track lp-mini-track',
            lensClass: 'lp-seg-lens lp-mini-lens',
            btnClass: 'lp-seg-btn lp-mini-btn',
        });
        ctrl.connect('selected', (_w, idx) => onIndex(idx));
        block.add_child(ctrl);
        container.add_child(block);
        return ctrl;
    }

    _makeSettingGlidingRow(container, title, options, key) {
        const values = options.map(o => o.v);
        const ctrl = this._makeGlidingRow(
            container,
            title,
            options.map(o => o.l),
            idx => this._requestSetting(key, values[idx])
        );
        return {ctrl, values};
    }

    _setIslandScale(scale, syncSlider) {
        const clamped = Math.max(0.75, Math.min(1.45, scale));
        this._prefs.islandScale = clamped;
        this._diSizeLabel.text = `${Math.round(clamped * 100)}%`;
        if (syncSlider)
            this._diSizeSlider.value = (clamped - 0.75) / 0.70;

        this._island.setSizeScale(clamped);
        saveUserPrefs(this._prefs);
        this._syncDiPresets();

        if (this._prefs.islandEnabled) {
            this._debounce('di_resize_preview', () => {
                const s = this._state;
                this._island.showEvent({
                    title: this._deviceName,
                    subtitle: `Island Size · ${Math.round(clamped * 100)}%`,
                    mode: s.mode,
                    leftBat: s.connected ? s.battery.left : null,
                    rightBat: s.connected ? s.battery.right : null,
                    sticky: false,
                    durationMs: 2600,
                });
            }, 80);
        }
    }

    _syncDiPresets() {
        const idx = DI_PRESETS.findIndex(p => Math.abs(this._prefs.islandScale - p.scale) < 0.03);
        this._diPresetControl.setActiveIndex(idx, false);
    }

    _switchTab(tab, animate = true) {
        this._activeTab = tab;
        const isAudio = tab === 'audio';
        this._audioPage.visible = isAudio;
        this._settingsScroll.visible = !isAudio;
        this._tabControl.setActiveIndex(isAudio ? 0 : 1, animate);

        if (isAudio) {
            if (this.menu.isOpen)
                this._canvas.startAnimation();
        } else {
            this._canvas.stopAnimation();
        }
        if (this.menu.isOpen)
            this._debounce('glass_align', () => this._glassBg.syncGeometry(), 16);
    }

    // ---- BlueZ Auto-Discovery ----

    _watchBlueZ() {
        this._dbusSubId = Gio.DBus.system.signal_subscribe(
            'org.bluez',
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            null,
            'org.bluez.Device1',
            Gio.DBusSignalFlags.NONE,
            () => this._scanBlueZ()
        );
    }

    _scanBlueZ() {
        Gio.DBus.system.call(
            'org.bluez',
            '/',
            'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects',
            null,
            null,
            Gio.DBusCallFlags.NONE,
            3000,
            null,
            (conn, res) => {
                try {
                    const reply = conn.call_finish(res);
                    const [objects] = reply.deep_unpack();
                    let found = null;

                    for (const ifaces of Object.values(objects)) {
                        const dev = ifaces['org.bluez.Device1'];
                        if (!dev)
                            continue;
                        if (!(dev.Connected?.deep_unpack?.() ?? false))
                            continue;
                        const name = dev.Name?.deep_unpack?.() ?? '';
                        const uuids = dev.UUIDs?.deep_unpack?.() ?? [];
                        if (uuids.some(u => u.toLowerCase() === AAP_UUID) || /airpods/i.test(name)) {
                            found = {
                                mac: dev.Address?.deep_unpack?.() ?? null,
                                name: name || 'AirPods Pro 2',
                            };
                            break;
                        }
                    }

                    if (found && found.mac) {
                        this._deviceName = found.name;
                        if (this._connectedMac !== found.mac)
                            this._startHelper(found.mac);
                    } else if (this._connectedMac) {
                        this._stopHelper();
                    }
                } catch (_e) {
                    // BlueZ unavailable
                }
            }
        );
    }

    // ---- Helper Lifecycle ----

    _startHelper(mac) {
        this._stopHelper();
        this._connectedMac = mac;
        this._cancellable = new Gio.Cancellable();

        const helperPath = GLib.build_filenamev([this._extPath, 'aap_helper.py']);
        try {
            this._proc = Gio.Subprocess.new(
                ['python3', '-u', helperPath, mac],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE
            );
            this._stdin = this._proc.get_stdin_pipe();
            this._stdout = new Gio.DataInputStream({
                base_stream: this._proc.get_stdout_pipe(),
                close_base_stream: true,
            });
            this._readNextLine();
        } catch (e) {
            logError(e, 'Hush: failed to launch aap_helper.py');
            this._stopHelper();
        }
    }

    _readNextLine() {
        if (!this._stdout || !this._cancellable || this._cancellable.is_cancelled())
            return;

        this._stdout.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable, (stream, res) => {
            try {
                const [line] = stream.read_line_finish_utf8(res);
                if (line === null) {
                    this._stopHelper();
                    this._debounce('helper_retry', () => this._scanBlueZ(), 2500);
                    return;
                }
                this._handleHelperMessage(line);
                this._readNextLine();
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                    this._stopHelper();
                    this._debounce('helper_retry', () => this._scanBlueZ(), 2500);
                }
            }
        });
    }

    _handleHelperMessage(line) {
        let msg;
        try {
            msg = JSON.parse(line);
        } catch (_e) {
            return;
        }

        if (msg.type === 'state' && msg.data) {
            const wasConnected = this._state.connected;
            this._state = msg.data;
            this._syncUI();
            this._island.updateBatteryIfOpen(this._state.battery.left, this._state.battery.right);

            if (!wasConnected && this._state.connected) {
                if (this._allowConnectPopup) {
                    this._debounce('connect_settle', () => this._presentConnectedIsland(true), 280);
                } else {
                    const inCase = this._isBothInCase();
                    this._lastAnnounced = {
                        connected: true,
                        mode: this._state.mode,
                        inCase,
                        speaking: this._state.speaking,
                    };
                }
            } else if (this._state.connected) {
                this._maybeNotifyIsland();
            }
        } else if (msg.type === 'disconnected') {
            this._handleDisconnected();
        }
    }

    _handleDisconnected() {
        if (this._timers.has('connect_settle')) {
            GLib.Source.remove(this._timers.get('connect_settle'));
            this._timers.delete('connect_settle');
        }
        this._state.connected = false;
        this._lastAnnounced.connected = false;
        this._island.hideAnimated();
        this._syncUI();
    }

    _isBothInCase() {
        return this._state.pods.left === 'in_case' && this._state.pods.right === 'in_case';
    }

    _presentConnectedIsland(isFreshConnect) {
        if (!this._prefs.islandEnabled || !this._state.connected)
            return;

        const s = this._state;
        const inCase = this._isBothInCase();
        const modeObj = MODES.find(m => m.id === s.mode);
        const caseBat = s.battery.case;
        const caseReadable = caseBat && caseBat.connected && caseBat.level >= 0;

        let subtitle;
        if (inCase)
            subtitle = caseReadable ? `Case Open · Case ${caseBat.level}%` : 'Case Open';
        else if (isFreshConnect)
            subtitle = `Connected · ${modeObj ? modeObj.full : 'Ready'}`;
        else
            subtitle = modeObj ? modeObj.full : 'Connected';

        this._island.showEvent({
            title: this._deviceName,
            subtitle,
            mode: s.mode,
            leftBat: s.battery.left,
            rightBat: s.battery.right,
            sticky: inCase,
            durationMs: 6500,
        });

        this._lastAnnounced = {
            connected: true,
            mode: s.mode,
            inCase,
            speaking: s.speaking,
        };
    }

    _maybeNotifyIsland() {
        if (!this._prefs.islandEnabled || !this._state.connected)
            return;
        if (this._timers.has('connect_settle'))
            return;

        const s = this._state;
        const inCase = this._isBothInCase();
        const prev = this._lastAnnounced;

        if (prev.inCase !== inCase) {
            this._presentConnectedIsland(!inCase);
            return;
        }
        if (inCase) {
            this._presentConnectedIsland(false);
            return;
        }

        if (prev.mode !== s.mode) {
            const m = MODES.find(x => x.id === s.mode);
            this._island.showEvent({
                title: this._deviceName,
                subtitle: m ? m.full : 'Mode Changed',
                mode: s.mode,
                leftBat: s.battery.left,
                rightBat: s.battery.right,
                sticky: false,
                durationMs: 4200,
            });
        } else if (!prev.speaking && s.speaking) {
            this._island.showEvent({
                title: this._deviceName,
                subtitle: 'Conversation Awareness',
                mode: s.mode,
                leftBat: s.battery.left,
                rightBat: s.battery.right,
                sticky: false,
                durationMs: 4200,
            });
        }

        this._lastAnnounced = {
            connected: true,
            mode: s.mode,
            inCase,
            speaking: s.speaking,
        };
    }

    _sendCommand(obj) {
        if (!this._stdin)
            return;
        try {
            this._stdin.write_all(`${JSON.stringify(obj)}\n`, null);
        } catch (_e) {
            this._stopHelper();
        }
    }

    _stopHelper() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        if (this._stdin) {
            try {
                this._stdin.write_all('{"cmd":"quit"}\n', null);
                this._stdin.close(null);
            } catch (_e) { /* ignore */ }
            this._stdin = null;
        }
        if (this._proc) {
            try {
                this._proc.force_exit();
            } catch (_e) { /* ignore */ }
            this._proc = null;
        }
        this._stdout = null;
        this._connectedMac = null;
        this._handleDisconnected();
    }

    // ---- User Actions ----

    _requestMode(modeId) {
        this._state.mode = modeId;
        this._sendCommand({cmd: 'set_mode', mode: modeId});
        if (this._prefs.islandEnabled && this._state.connected) {
            const m = MODES.find(x => x.id === modeId);
            const inCase = this._isBothInCase();
            this._island.showEvent({
                title: this._deviceName,
                subtitle: m ? m.full : 'Mode Changed',
                mode: modeId,
                leftBat: this._state.battery.left,
                rightBat: this._state.battery.right,
                sticky: inCase,
                durationMs: 4200,
            });
            this._lastAnnounced.mode = modeId;
        }
        this._syncUI();
    }

    _requestCA(enabled) {
        this._state.conv_awareness = enabled;
        this._sendCommand({cmd: 'set_ca', enabled});
        this._syncUI();
    }

    _requestSetting(key, value) {
        this._state.settings[key] = value;
        this._sendCommand({cmd: 'set_setting', key, value});
        this._syncUI();
    }

    _toggleCycleBit(bit) {
        const cur = this._state.settings.cycle_mask ?? 0x0E;
        const next = cur ^ bit;
        const bitsOn = [0x01, 0x02, 0x04, 0x08].filter(b => (next & b) !== 0).length;
        if (bitsOn < 2)
            return;
        if (next & 0x01)
            this._state.settings.allow_off = true;
        this._requestSetting('cycle_mask', next);
    }

    _debounce(key, fn, delayMs = 120) {
        if (this._timers.has(key))
            GLib.Source.remove(this._timers.get(key));
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._timers.delete(key);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._timers.set(key, id);
    }

    // ---- UI Sync ----

    _syncUI() {
        const s = this._state;
        const st = s.settings;
        const active = s.connected;
        const modeObj = MODES.find(m => m.id === s.mode) ?? MODES[1];
        const bothInCase = this._isBothInCase();

        if (this._prefs.trayIconMode === 'case')
            this._trayIcon.setKind('case');
        else if (this._prefs.trayIconMode === 'headphones')
            this._trayIcon.setKind('headphones');
        else
            this._trayIcon.setKind(active && !bothInCase ? 'headphones' : 'case');

        const trayIdx = Math.max(0, this._trayOpts.indexOf(this._prefs.trayIconMode));
        this._trayControl.setActiveIndex(trayIdx, false);
        this._syncDiPresets();

        this._titleLabel.text = this._deviceName;

        let placeText = 'Offline';
        if (active) {
            const lp = s.pods.left;
            const rp = s.pods.right;
            if (lp === 'in_ear' && rp === 'in_ear')
                placeText = 'In Ears';
            else if (bothInCase)
                placeText = 'In Case';
            else if (lp === 'in_case' || rp === 'in_case')
                placeText = '1 Pod Out';
            else
                placeText = 'Out of Case';
        }

        this._subLabel.text = active
            ? `${placeText} · ${modeObj.full}`
            : 'Not Connected';
        this._statusBadge.text = placeText;
        if (active)
            this._statusBadge.add_style_pseudo_class('checked');
        else
            this._statusBadge.remove_style_pseudo_class('checked');

        const modeIdx = active ? MODES.findIndex(m => m.id === s.mode) : -1;
        this._modeControl.setActiveIndex(modeIdx, true);
        for (const [id, glyph] of this._modeGlyphs.entries())
            glyph.setActive(active && id === s.mode);

        this._adaptiveBox.visible = active && s.mode === 4;
        this._adaptiveSlider.value = s.adaptive_level / 100;
        this._adaptiveValLabel.text = `${s.adaptive_level}%`;
        this._caSwitch.setState(s.conv_awareness, false);

        // Hide Case battery when undetected
        const caseBat = s.battery.case;
        const caseValid = active && caseBat && caseBat.connected && caseBat.level >= 0;
        this._batCaps.case.box.visible = caseValid;

        for (const key of ['left', 'right', 'case']) {
            const b = s.battery[key];
            const cap = this._batCaps[key];
            const valid = active && b && b.connected && b.level >= 0;
            cap.ring.setLevel(valid ? b.level : -1, b?.charging, valid);
        }

        for (const [bit, btn] of this._cycleButtons.entries()) {
            if ((st.cycle_mask & bit) !== 0)
                btn.add_style_pseudo_class('checked');
            else
                btn.remove_style_pseudo_class('checked');
        }

        for (const key of [
            'personalized_volume', 'loud_reduction', 'allow_off', 'ear_detection',
            'sleep_detect', 'case_sounds', 'one_bud_anc', 'volume_swipe',
        ]) {
            this._settingsWidgets[key]?.setState(Boolean(st[key]), false);
        }

        for (const key of ['hold_left', 'hold_right', 'mic_mode', 'press_speed', 'hold_duration', 'swipe_duration']) {
            const item = this._settingsWidgets[key];
            if (!item)
                continue;
            const idx = item.values.indexOf(st[key]);
            item.ctrl.setActiveIndex(idx, false);
        }

        this._toneSlider.value = Math.max(0, Math.min(1, (st.tone_volume - 15) / 85));
        this._toneValLabel.text = `${st.tone_volume}%`;

        this._canvas.setState({
            connected: active,
            mode: s.mode,
            adaptiveLevel: s.adaptive_level,
            speaking: s.speaking,
            leftPos: active ? s.pods.left : 'in_case',
            rightPos: active ? s.pods.right : 'in_case',
        });
    }

    destroy() {
        for (const id of this._timers.values())
            GLib.Source.remove(id);
        this._timers.clear();

        if (this._dbusSubId) {
            Gio.DBus.system.signal_unsubscribe(this._dbusSubId);
            this._dbusSubId = 0;
        }
        this._stopHelper();
        this._island?.destroy();
        this._canvas?.destroy();
        super.destroy();
    }
});

export default class HushExtension extends Extension {
    enable() {
        this._indicator = new HushIndicator(this.path);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
