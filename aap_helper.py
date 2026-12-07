#!/usr/bin/env python3
"""Unprivileged AirPods Pro 2 AAP L2CAP helper (ACK-driven handshake + telemetry watchdog)."""

import json
import os
import re
import select
import signal
import socket
import sys
import time

AAP_PSM = 0x1001
MAC_RE = re.compile(r"^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")

PKT_HANDSHAKE = bytes.fromhex("00000400010002000000000000000000")
PKT_ENABLE_FEATURES = bytes.fromhex("040004004D00FF00000000000000")
PKT_REQ_NOTIFICATIONS = bytes.fromhex("040004000F00FFFFFFFF")

HDR_HANDSHAKE_ACK = bytes.fromhex("01000400")
HDR_FEATURES_ACK = bytes.fromhex("040004002B00")
HDR_STD_DATA = bytes.fromhex("04000400")
HDR_BATTERY = bytes.fromhex("040004000400")
HDR_EAR_DETECT = bytes.fromhex("040004000600")
HDR_SETTING = bytes.fromhex("040004000900")
HDR_CA_SPEAKING = bytes.fromhex("040004004B00020001")

COMP_MAP = {0x02: "right", 0x04: "left", 0x08: "case"}
EAR_MAP = {0x00: "in_ear", 0x01: "out_of_ear", 0x02: "in_case", 0x03: "disconnected"}

# Handshake stages
STAGE_HANDSHAKE = 0
STAGE_FEATURES = 1
STAGE_READY = 2

# Verified AAP Control Command IDs (04 00 04 00 09 00 <ID> <v1> <v2> <v3> <v4>)
OP_MIC_MODE = 0x01
OP_EAR_DETECT = 0x0A
OP_NOISE_MODE = 0x0D
OP_CLICK_HOLD = 0x16
OP_PRESS_SPEED = 0x17
OP_HOLD_DURATION = 0x18
OP_CYCLE_MASK = 0x1A
OP_ONE_BUD_ANC = 0x1B
OP_TONE_VOLUME = 0x1F
OP_SWIPE_DURATION = 0x23
OP_VOLUME_SWIPE = 0x25
OP_PERSONAL_VOL = 0x26
OP_CONV_AWARE = 0x28
OP_ADAPTIVE_LVL = 0x2E
OP_CASE_SOUNDS = 0x31
OP_ALLOW_OFF = 0x34
OP_SLEEP_DETECT = 0x35
OP_LOUD_REDUCE = 0x37


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def send_packet(sock, data: bytes) -> None:
    """Wait for L2CAP socket writability before sending to avoid BlockingIOError drops."""
    _, wlist, _ = select.select([], [sock], [], 2.0)
    if not wlist:
        raise OSError("L2CAP socket write timed out")
    sock.send(data)


def pkt_setting(opcode: int, v1: int, v2: int = 0, v3: int = 0, v4: int = 0) -> bytes:
    return bytes([0x04, 0x00, 0x04, 0x00, 0x09, 0x00, opcode & 0xFF, v1 & 0xFF, v2 & 0xFF, v3 & 0xFF, v4 & 0xFF])


def bool_to_aap(val: bool) -> int:
    return 0x01 if val else 0x02


def parse_packet(data: bytes, state: dict, telemetry: dict) -> bool:
    changed = False

    if data.startswith(HDR_BATTERY) and len(data) >= 7:
        telemetry["battery"] = True
        count = data[6]
        idx = 7
        for _ in range(count):
            if idx + 5 > len(data):
                break
            comp_id = data[idx]
            level = data[idx + 2]
            status = data[idx + 3]
            idx += 5
            name = COMP_MAP.get(comp_id)
            if not name:
                continue
            disconnected = (status == 0x04) or (level > 100)
            entry = {
                "level": -1 if disconnected else level,
                "charging": status == 0x01,
                "connected": not disconnected,
            }
            if state["battery"].get(name) != entry:
                state["battery"][name] = entry
                changed = True

    elif data.startswith(HDR_EAR_DETECT) and len(data) >= 8:
        telemetry["ear"] = True
        p_state = EAR_MAP.get(data[6], "out_of_ear")
        s_state = EAR_MAP.get(data[7], "out_of_ear")
        if state["ear"]["primary"] != p_state or state["ear"]["secondary"] != s_state:
            state["ear"]["primary"] = p_state
            state["ear"]["secondary"] = s_state
            changed = True

    elif data.startswith(HDR_CA_SPEAKING) and len(data) >= 10:
        speaking = data[9] in (1, 2)
        if state["speaking"] != speaking:
            state["speaking"] = speaking
            changed = True

    elif data.startswith(HDR_SETTING) and len(data) >= 8:
        op = data[6]
        v1 = data[7]
        v2 = data[8] if len(data) >= 9 else 0
        s = state["settings"]

        def set_if(container, key, value):
            nonlocal changed
            if container.get(key) != value:
                container[key] = value
                changed = True

        if op == OP_NOISE_MODE and v1 in (1, 2, 3, 4):
            set_if(state, "mode", v1)
        elif op == OP_CONV_AWARE and v1 in (1, 2):
            set_if(state, "conv_awareness", v1 == 1)
        elif op == OP_ADAPTIVE_LVL:
            set_if(state, "adaptive_level", max(0, min(100, v1)))
        elif op == OP_CYCLE_MASK:
            mask = v1 & 0x0F
            if mask:
                set_if(s, "cycle_mask", mask)
        elif op == OP_MIC_MODE and v1 in (0, 1, 2):
            set_if(s, "mic_mode", v1)
        elif op == OP_EAR_DETECT and v1 in (1, 2):
            set_if(s, "ear_detection", v1 == 1)
        elif op == OP_CLICK_HOLD and v1 in (1, 5) and v2 in (1, 5):
            set_if(s, "hold_right", v1)
            set_if(s, "hold_left", v2)
        elif op == OP_PRESS_SPEED and v1 in (0, 1, 2):
            set_if(s, "press_speed", v1)
        elif op == OP_HOLD_DURATION and v1 in (0, 1, 2):
            set_if(s, "hold_duration", v1)
        elif op == OP_ONE_BUD_ANC and v1 in (1, 2):
            set_if(s, "one_bud_anc", v1 == 1)
        elif op == OP_TONE_VOLUME:
            set_if(s, "tone_volume", max(15, min(100, v1)))
        elif op == OP_SWIPE_DURATION and v1 in (0, 1, 2):
            set_if(s, "swipe_duration", v1)
        elif op == OP_VOLUME_SWIPE and v1 in (1, 2):
            set_if(s, "volume_swipe", v1 == 1)
        elif op == OP_PERSONAL_VOL and v1 in (1, 2):
            set_if(s, "personalized_volume", v1 == 1)
        elif op == OP_CASE_SOUNDS and v1 in (1, 2):
            set_if(s, "case_sounds", v1 == 1)
        elif op == OP_ALLOW_OFF and v1 in (1, 2):
            set_if(s, "allow_off", v1 == 1)
        elif op == OP_SLEEP_DETECT and v1 in (1, 2):
            set_if(s, "sleep_detect", v1 == 1)
        elif op == OP_LOUD_REDUCE and v1 in (1, 2):
            set_if(s, "loud_reduction", v1 == 1)

    return changed


def resolve_pod_positions(state: dict, telemetry: dict) -> dict:
    lb = state["battery"]["left"]
    rb = state["battery"]["right"]

    # Before the first 0x06 ear packet arrives, infer out-of-case from live non-charging buds
    if not telemetry["ear"]:
        if telemetry["battery"]:
            left_pos = "out_of_ear" if (lb.get("connected") and not lb.get("charging")) else "in_case"
            right_pos = "out_of_ear" if (rb.get("connected") and not rb.get("charging")) else "in_case"
            return {"left": left_pos, "right": right_pos}
        return {"left": "in_case", "right": "in_case"}

    p = state["ear"]["primary"]
    s = state["ear"]["secondary"]
    p_norm = "in_case" if p == "disconnected" else p
    s_norm = "in_case" if s == "disconnected" else s

    left_in_case_hw = lb.get("charging") or (telemetry["battery"] and not lb.get("connected"))
    right_in_case_hw = rb.get("charging") or (telemetry["battery"] and not rb.get("connected"))

    if left_in_case_hw and not right_in_case_hw:
        active = p_norm if p_norm != "in_case" else s_norm
        return {"left": "in_case", "right": active}
    if right_in_case_hw and not left_in_case_hw:
        active = p_norm if p_norm != "in_case" else s_norm
        return {"left": active, "right": "in_case"}
    if left_in_case_hw and right_in_case_hw:
        return {"left": "in_case", "right": "in_case"}

    return {"left": p_norm, "right": s_norm}


def handle_command(sock, cmd: dict, state: dict) -> bool:
    op = cmd.get("cmd")
    s = state["settings"]

    if op == "set_mode":
        mode = int(cmd.get("mode", 2))
        if mode in (1, 2, 3, 4):
            if mode == 1 and not s["allow_off"]:
                send_packet(sock, pkt_setting(OP_ALLOW_OFF, 0x01))
                s["allow_off"] = True
            send_packet(sock, pkt_setting(OP_NOISE_MODE, mode))
            state["mode"] = mode
            return True

    elif op == "set_ca":
        en = bool(cmd.get("enabled", False))
        send_packet(sock, pkt_setting(OP_CONV_AWARE, bool_to_aap(en)))
        state["conv_awareness"] = en
        return True

    elif op == "set_adaptive_level":
        lvl = max(0, min(100, int(cmd.get("level", 50))))
        send_packet(sock, pkt_setting(OP_ADAPTIVE_LVL, lvl))
        state["adaptive_level"] = lvl
        return True

    elif op == "set_setting":
        key = cmd.get("key")
        val = cmd.get("value")

        if key == "cycle_mask":
            mask = int(val) & 0x0F
            if bin(mask).count("1") >= 2:
                if (mask & 0x01) and not s["allow_off"]:
                    send_packet(sock, pkt_setting(OP_ALLOW_OFF, 0x01))
                    s["allow_off"] = True
                send_packet(sock, pkt_setting(OP_CYCLE_MASK, mask))
                s["cycle_mask"] = mask
                return True

        elif key == "mic_mode" and int(val) in (0, 1, 2):
            v = int(val)
            send_packet(sock, pkt_setting(OP_MIC_MODE, v))
            s["mic_mode"] = v
            return True

        elif key == "hold_left" and int(val) in (1, 5):
            s["hold_left"] = int(val)
            send_packet(sock, pkt_setting(OP_CLICK_HOLD, s["hold_right"], s["hold_left"]))
            return True

        elif key == "hold_right" and int(val) in (1, 5):
            s["hold_right"] = int(val)
            send_packet(sock, pkt_setting(OP_CLICK_HOLD, s["hold_right"], s["hold_left"]))
            return True

        elif key == "tone_volume":
            v = max(15, min(100, int(val)))
            send_packet(sock, pkt_setting(OP_TONE_VOLUME, v))
            s["tone_volume"] = v
            return True

        elif key in ("press_speed", "hold_duration", "swipe_duration") and int(val) in (0, 1, 2):
            v = int(val)
            op_map = {
                "press_speed": OP_PRESS_SPEED,
                "hold_duration": OP_HOLD_DURATION,
                "swipe_duration": OP_SWIPE_DURATION,
            }
            send_packet(sock, pkt_setting(op_map[key], v))
            s[key] = v
            return True

        else:
            bool_ops = {
                "ear_detection": OP_EAR_DETECT,
                "one_bud_anc": OP_ONE_BUD_ANC,
                "volume_swipe": OP_VOLUME_SWIPE,
                "personalized_volume": OP_PERSONAL_VOL,
                "case_sounds": OP_CASE_SOUNDS,
                "allow_off": OP_ALLOW_OFF,
                "sleep_detect": OP_SLEEP_DETECT,
                "loud_reduction": OP_LOUD_REDUCE,
            }
            if key in bool_ops:
                en = bool(val)
                send_packet(sock, pkt_setting(bool_ops[key], bool_to_aap(en)))
                s[key] = en
                return True

    return False


def main() -> int:
    if len(sys.argv) != 2 or not MAC_RE.match(sys.argv[1]):
        emit({"type": "error", "message": "Invalid Bluetooth MAC address"})
        return 2

    mac = sys.argv[1]
    running = True

    def _stop(_sig, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)

    state = {
        "connected": False,
        "mode": 2,
        "conv_awareness": False,
        "adaptive_level": 50,
        "speaking": False,
        "ear": {"primary": "in_case", "secondary": "in_case"},
        "battery": {
            "left": {"level": -1, "charging": False, "connected": False},
            "right": {"level": -1, "charging": False, "connected": False},
            "case": {"level": -1, "charging": False, "connected": False},
        },
        "settings": {
            "cycle_mask": 0x0E,
            "mic_mode": 0,
            "hold_left": 1,
            "hold_right": 1,
            "ear_detection": True,
            "one_bud_anc": False,
            "personalized_volume": False,
            "loud_reduction": False,
            "allow_off": True,
            "case_sounds": True,
            "sleep_detect": False,
            "volume_swipe": True,
            "tone_volume": 80,
            "press_speed": 0,
            "hold_duration": 0,
            "swipe_duration": 0,
        },
    }
    telemetry = {"battery": False, "ear": False}

    def push_state() -> None:
        emit({"type": "state", "data": {**state, "pods": resolve_pod_positions(state, telemetry)}})

    sock = None
    try:
        sock = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, socket.BTPROTO_L2CAP)
        sock.settimeout(6.0)
        sock.connect((mac, AAP_PSM))
        sock.setblocking(False)

        # Start ACK-driven 3-step AAP handshake
        stage = STAGE_HANDSHAKE
        handshake_attempts = 1
        sub_retries = 0
        stage_ts = time.monotonic()
        next_watchdog_ts = 0.0
        send_packet(sock, PKT_HANDSHAKE)

        def enter_features_stage(now_ts: float) -> None:
            nonlocal stage, stage_ts
            send_packet(sock, PKT_ENABLE_FEATURES)
            stage = STAGE_FEATURES
            stage_ts = now_ts

        def enter_ready_stage(now_ts: float) -> None:
            nonlocal stage, stage_ts, next_watchdog_ts
            send_packet(sock, PKT_REQ_NOTIFICATIONS)
            stage = STAGE_READY
            stage_ts = now_ts
            next_watchdog_ts = now_ts + 2.0
            if not state["connected"]:
                state["connected"] = True
                push_state()

        stdin_fd = sys.stdin.fileno()
        in_buf = b""

        while running:
            now = time.monotonic()

            # Advance handshake or retry missed subscriptions automatically
            if stage == STAGE_HANDSHAKE and (now - stage_ts) >= 0.75:
                if handshake_attempts < 4:
                    handshake_attempts += 1
                    stage_ts = now
                    send_packet(sock, PKT_HANDSHAKE)
                else:
                    enter_features_stage(now)
            elif stage == STAGE_FEATURES and (now - stage_ts) >= 0.45:
                enter_ready_stage(now)
            elif stage == STAGE_READY and (not telemetry["battery"] or not telemetry["ear"]):
                if sub_retries < 5 and now >= next_watchdog_ts:
                    sub_retries += 1
                    if not telemetry["battery"] and not telemetry["ear"] and sub_retries == 2:
                        # Zero packets so far: redo full handshake cleanly
                        stage = STAGE_HANDSHAKE
                        handshake_attempts = 2
                        stage_ts = now
                        send_packet(sock, PKT_HANDSHAKE)
                    else:
                        send_packet(sock, PKT_ENABLE_FEATURES)
                        send_packet(sock, PKT_REQ_NOTIFICATIONS)
                        next_watchdog_ts = now + (2.0 * sub_retries)

            rlist, _, _ = select.select([sock, stdin_fd], [], [], 0.25)

            if sock in rlist:
                try:
                    data = sock.recv(4096)
                except BlockingIOError:
                    data = None
                except OSError:
                    break

                if data == b"":
                    break
                if data:
                    now_rx = time.monotonic()
                    if stage == STAGE_HANDSHAKE and (
                        data.startswith(HDR_HANDSHAKE_ACK) or data.startswith(HDR_STD_DATA)
                    ):
                        enter_features_stage(now_rx)
                    elif stage == STAGE_FEATURES and data.startswith(HDR_FEATURES_ACK):
                        enter_ready_stage(now_rx)

                    if parse_packet(data, state, telemetry):
                        if not state["connected"]:
                            state["connected"] = True
                        push_state()

            if stdin_fd in rlist:
                chunk = os.read(stdin_fd, 4096)
                if not chunk:
                    break
                in_buf += chunk
                while b"\n" in in_buf:
                    raw_line, in_buf = in_buf.split(b"\n", 1)
                    raw_line = raw_line.strip()
                    if not raw_line:
                        continue
                    try:
                        cmd = json.loads(raw_line.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        continue

                    op = cmd.get("cmd")
                    if op == "quit":
                        running = False
                        break
                    elif op == "refresh":
                        now_cmd = time.monotonic()
                        if not telemetry["battery"] and not telemetry["ear"]:
                            stage = STAGE_HANDSHAKE
                            handshake_attempts = 1
                            stage_ts = now_cmd
                            send_packet(sock, PKT_HANDSHAKE)
                        else:
                            send_packet(sock, PKT_ENABLE_FEATURES)
                            send_packet(sock, PKT_REQ_NOTIFICATIONS)
                    elif handle_command(sock, cmd, state):
                        # Self-heal: if user toggled a mode while telemetry was missing, re-subscribe
                        if stage == STAGE_READY and (not telemetry["battery"] or not telemetry["ear"]):
                            send_packet(sock, PKT_REQ_NOTIFICATIONS)
                        push_state()
    except OSError as exc:
        emit({"type": "error", "message": f"L2CAP connection failed: {exc}"})
        return 1
    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass
        emit({"type": "disconnected"})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
