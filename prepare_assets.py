#!/usr/bin/env python3
"""Split and convert AirPods PNG/JPG images to clean trimmed transparent PNGs."""

from collections import deque
import os
import sys
import gi

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf, GLib  # noqa: E402

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ASSETS_DIR = os.path.join(BASE_DIR, "assets")


def remove_black_bg_and_trim(pixbuf, crop_box=None, dark_thresh=18, feather_thresh=68):
    if crop_box is not None:
        x0, y0, cw, ch = crop_box
        pixbuf = pixbuf.new_subpixbuf(x0, y0, cw, ch).copy()

    pb = pixbuf.add_alpha(False, 0, 0, 0)
    w, h = pb.get_width(), pb.get_height()
    stride = pb.get_rowstride()
    raw = bytearray(pb.get_pixels())

    # 1. Flood-fill exterior transparent or black background from all 4 borders
    bg = bytearray(w * h)
    q = deque()

    def try_seed(x, y):
        idx = y * w + x
        if bg[idx]:
            return
        off = y * stride + x * 4
        is_transparent = raw[off + 3] <= 10
        is_black = (
            raw[off] <= dark_thresh
            and raw[off + 1] <= dark_thresh
            and raw[off + 2] <= dark_thresh
        )
        if is_transparent or is_black:
            bg[idx] = 1
            q.append((x, y))

    for x in range(w):
        try_seed(x, 0)
        try_seed(x, h - 1)
    for y in range(h):
        try_seed(0, y)
        try_seed(w - 1, y)

    while q:
        x, y = q.popleft()
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                try_seed(nx, ny)

    # 2. Clear exterior background and softly anti-alias opaque black-matte fringes
    min_x, min_y, max_x, max_y = w, h, -1, -1
    for y in range(h):
        row_off = y * stride
        row_idx = y * w
        for x in range(w):
            off = row_off + x * 4
            if bg[row_idx + x]:
                raw[off + 3] = 0
            else:
                touches_bg = (
                    (x > 0 and bg[row_idx + x - 1])
                    or (x + 1 < w and bg[row_idx + x + 1])
                    or (y > 0 and bg[row_idx + x - w])
                    or (y + 1 < h and bg[row_idx + x + w])
                )
                if touches_bg and raw[off + 3] > 240:
                    lum = max(raw[off], raw[off + 1], raw[off + 2])
                    if lum < feather_thresh:
                        alpha = int(
                            max(
                                0,
                                min(
                                    255,
                                    (lum - dark_thresh)
                                    * 255
                                    / max(1, feather_thresh - dark_thresh),
                                ),
                            )
                        )
                        raw[off + 3] = alpha
                        if alpha > 0:
                            boost = min(2.0, 255.0 / max(1, alpha))
                            raw[off] = min(255, int(raw[off] * boost))
                            raw[off + 1] = min(255, int(raw[off + 1] * boost))
                            raw[off + 2] = min(255, int(raw[off + 2] * boost))

                if raw[off + 3] > 8:
                    if x < min_x:
                        min_x = x
                    if y < min_y:
                        min_y = y
                    if x > max_x:
                        max_x = x
                    if y > max_y:
                        max_y = y

    if max_x < min_x or max_y < min_y:
        raise RuntimeError("No foreground subject detected in image")

    pad = 4
    min_x = max(0, min_x - pad)
    min_y = max(0, min_y - pad)
    max_x = min(w - 1, max_x + pad)
    max_y = min(h - 1, max_y + pad)
    tw, th = max_x - min_x + 1, max_y - min_y + 1

    out = bytearray(tw * th * 4)
    for yy in range(th):
        src_start = (min_y + yy) * stride + min_x * 4
        dst_start = yy * tw * 4
        out[dst_start : dst_start + tw * 4] = raw[src_start : src_start + tw * 4]

    return GdkPixbuf.Pixbuf.new_from_bytes(
        GLib.Bytes.new(bytes(out)),
        GdkPixbuf.Colorspace.RGB,
        True,
        8,
        tw,
        th,
        tw * 4,
    )


def find_source(stem):
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        path = os.path.join(BASE_DIR, stem + ext)
        if os.path.exists(path):
            return path
    return None


def main():
    os.makedirs(ASSETS_DIR, exist_ok=True)
    pods_src = find_source("pods")
    case_src = find_source("case")

    if pods_src:
        pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(pods_src, 760, -1, True)
        w, h = pb.get_width(), pb.get_height()
        left_pb = remove_black_bg_and_trim(pb, (0, 0, w // 2, h))
        right_pb = remove_black_bg_and_trim(pb, (w // 2, 0, w - w // 2, h))
        left_pb.savev(os.path.join(ASSETS_DIR, "pod_left.png"), "png", [], [])
        right_pb.savev(os.path.join(ASSETS_DIR, "pod_right.png"), "png", [], [])
        print(f"Saved assets/pod_left.png and assets/pod_right.png from {os.path.basename(pods_src)}")
    else:
        print("Missing pods.png", file=sys.stderr)

    if case_src:
        pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(case_src, 760, -1, True)
        case_pb = remove_black_bg_and_trim(pb)
        case_pb.savev(os.path.join(ASSETS_DIR, "case.png"), "png", [], [])
        print(f"Saved assets/case.png from {os.path.basename(case_src)}")
    else:
        print("Missing case.png", file=sys.stderr)


if __name__ == "__main__":
    main()
