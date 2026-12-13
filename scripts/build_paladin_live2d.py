#!/usr/bin/env python3
"""
Build a complete, commercial-grade 35+ layer Live2D character preset for NanoLive2D Studio
from ChatGPT-generated standard portrait + 5 structural/expression layers.

Inputs (in paladin_assets/):
  - raw_source.png           : Symmetrical front-facing half-body portrait (white bg)
  - raw_body.png             : Body & armor with neck-plug, head & all hair removed (white bg)
  - raw_head_base.png        : Featureless oval face & ears skin base (white bg)
  - raw_back_hair.png        : Complete solid flowing long back hair (white bg)
  - raw_front_hair.png       : Front bangs & cheek side locks reference (white bg)
  - raw_expr_closed_open.png : Pixel-locked closed-eyes + open-A-mouth expression edit

Outputs (in public/presets/paladin-knight/):
  - source.png               : Transparent RGBA 864x1152 portrait
  - parts/*.png              : 35 tightly cropped pixel-registered RGBA Live2D layers
  - rig.json                 : NanoLive2D Studio preset manifest
  - paladin_knight_nanolive2d.zip : Shareable runtime bundle
"""

import json
import math
import os
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

ROOT = Path("/Users/dongyixuan/nano-live2d-studio")
ASSETS = ROOT / "paladin_assets"
OUT_DIR = ROOT / "public" / "presets" / "paladin-knight"
PARTS_DIR = OUT_DIR / "parts"

W, H = 864, 1152


def load_rgb(path: Path, size: Tuple[int, int] = (W, H)) -> np.ndarray:
    im = Image.open(path).convert("RGB").resize(size, Image.LANCZOS)
    return np.array(im, dtype=np.float32)


def shift_image(arr: np.ndarray, dx: int, dy: int, fill: float = 255.0) -> np.ndarray:
    out = np.full_like(arr, fill)
    h, w = arr.shape[:2]
    src_x0 = max(0, -dx)
    src_x1 = min(w, w - dx)
    src_y0 = max(0, -dy)
    src_y1 = min(h, h - dy)
    dst_x0 = max(0, dx)
    dst_x1 = min(w, w + dx)
    dst_y0 = max(0, dy)
    dst_y1 = min(h, h + dy)
    if src_x1 > src_x0 and src_y1 > src_y0:
        out[dst_y0:dst_y1, dst_x0:dst_x1] = arr[src_y0:src_y1, src_x0:src_x1]
    return out


def find_best_shift(
    ref_rgb: np.ndarray,
    mov_rgb: np.ndarray,
    roi: Tuple[int, int, int, int],
    max_dx: int = 8,
    max_dy: int = 12,
    mask_nonwhite: bool = True,
) -> Tuple[int, int]:
    x0, y0, x1, y1 = roi
    ref_crop = ref_rgb[y0:y1, x0:x1]
    best = (0, 0)
    best_score = 1e18
    for dy in range(-max_dy, max_dy + 1):
        for dx in range(-max_dx, max_dx + 1):
            m = shift_image(mov_rgb, dx, dy, fill=255.0)[y0:y1, x0:x1]
            if mask_nonwhite:
                fg = (m.min(axis=2) < 240) & (ref_crop.min(axis=2) < 240)
                if fg.sum() < 200:
                    continue
                diff = np.abs(ref_crop[fg] - m[fg]).mean()
            else:
                diff = np.abs(ref_crop - m).mean()
            if diff < best_score:
                best_score = diff
                best = (dx, dy)
    return best


def remove_white_bg(rgb: np.ndarray, thresh: float = 240.0, soft: float = 18.0) -> np.ndarray:
    """
    Flood-fill pure white background from image borders, compute clean anti-aliased alpha,
    and decontaminate white fringe on edge pixels so dark/transparent stages have ZERO halo.
    """
    h, w, _ = rgb.shape
    # Distance to pure white
    dist_white = np.sqrt(((255.0 - rgb) ** 2).mean(axis=2))
    is_near_white = dist_white < (255.0 - thresh + 4.0)

    # Border flood-fill using connected components of near-white pixels
    labeled, _ = ndimage.label(is_near_white)
    border_labels = set(np.unique(labeled[0, :])) | set(np.unique(labeled[-1, :])) | set(np.unique(labeled[:, 0])) | set(np.unique(labeled[:, -1]))
    border_labels.discard(0)
    bg_mask = np.isin(labeled, list(border_labels))

    # Dilate bg_mask slightly to find boundary anti-alias zone
    bg_dil = ndimage.binary_dilation(bg_mask, iterations=2)
    edge_zone = bg_dil & (~bg_mask)

    alpha = np.where(bg_mask, 0.0, 1.0).astype(np.float32)

    # Smooth anti-aliasing in the 2px border transition zone
    edge_alpha = np.clip((dist_white - (255.0 - thresh - 2.0)) / max(1.0, soft), 0.0, 1.0)
    alpha = np.where(edge_zone, np.minimum(alpha, edge_alpha), alpha)

    # Slight 0.6px Gaussian feather on the outer alpha silhouette only
    alpha_blur = ndimage.gaussian_filter(alpha, sigma=0.65)
    alpha = np.where(bg_dil, alpha_blur, alpha)
    alpha = np.where(alpha < 0.05, 0.0, alpha)

    # White fringe decontamination on semi-transparent boundary pixels
    out_rgb = rgb.copy()
    semi = (alpha > 0.05) & (alpha < 0.98)
    for c in range(3):
        unpremult = (out_rgb[:, :, c] - (1.0 - alpha) * 255.0) / np.maximum(alpha, 0.12)
        out_rgb[:, :, c] = np.where(semi, np.clip(unpremult, 0.0, 255.0), out_rgb[:, :, c])

    rgba = np.zeros((h, w, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(out_rgb, 0.0, 255.0)
    rgba[:, :, 3] = np.clip(alpha * 255.0, 0.0, 255.0)
    return rgba


def tight_crop_and_save(
    rgba: np.ndarray,
    out_path: Path,
    pad: int = 4,
    alpha_min: int = 12,
) -> Optional[Dict[str, int]]:
    a = rgba[:, :, 3]
    ys, xs = np.where(a >= alpha_min)
    if len(xs) == 0 or len(ys) == 0:
        return None
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(W - 1, int(xs.max()) + pad)
    y1 = min(H - 1, int(ys.max()) + pad)
    bw = x1 - x0 + 1
    bh = y1 - y0 + 1
    crop = np.clip(np.round(rgba[y0 : y1 + 1, x0 : x1 + 1]), 0, 255).astype(np.uint8)
    # Zero out RGB where alpha is 0 for cleaner compression & WebGL sampling
    zero_a = crop[:, :, 3] < 4
    crop[zero_a] = 0
    Image.fromarray(crop, mode="RGBA").save(out_path)
    return {"x": x0, "y": y0, "w": bw, "h": bh}


def rgb_to_hsv_np(rgb: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    r = rgb[:, :, 0] / 255.0
    g = rgb[:, :, 1] / 255.0
    b = rgb[:, :, 2] / 255.0
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    df = mx - mn
    h = np.zeros_like(mx)
    mask = df > 1e-6
    rm = mask & (mx == r)
    gm = mask & (mx == g)
    bm = mask & (mx == b)
    h[rm] = (60.0 * ((g[rm] - b[rm]) / df[rm]) + 360.0) % 360.0
    h[gm] = (60.0 * ((b[gm] - r[gm]) / df[gm]) + 120.0) % 360.0
    h[bm] = (60.0 * ((r[bm] - g[bm]) / df[bm]) + 240.0) % 360.0
    s = np.where(mx > 1e-6, df / np.maximum(mx, 1e-6), 0.0)
    v = mx
    return h, s, v


def make_ellipse_mask(cx: float, cy: float, rx: float, ry: float) -> np.ndarray:
    yy, xx = np.mgrid[0:H, 0:W]
    return ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2 <= 1.0


def soft_ellipse_weight(cx: float, cy: float, rx: float, ry: float, feather: float = 0.25) -> np.ndarray:
    yy, xx = np.mgrid[0:H, 0:W]
    d = np.sqrt(((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2)
    return np.clip((1.0 - d) / max(1e-4, feather) + 0.5, 0.0, 1.0).astype(np.float32)


def smooth_skin_color_match(head_rgba: np.ndarray, src_rgb: np.ndarray) -> np.ndarray:
    """Match head_base skin tone gently to unoccluded cheek pixels in raw_source."""
    out = head_rgba.copy()
    # Unoccluded lower cheek / chin sampling zones on 864x1152
    sample_mask = (
        make_ellipse_mask(388, 266, 20, 14)
        | make_ellipse_mask(482, 266, 20, 14)
        | make_ellipse_mask(435, 318, 16, 8)
    ) & (head_rgba[:, :, 3] > 230)
    if sample_mask.sum() < 100:
        return out
    src_mean = src_rgb[sample_mask].mean(axis=0)
    head_mean = head_rgba[sample_mask, :3].mean(axis=0)
    delta = (src_mean - head_mean) * 0.72
    fg = out[:, :, 3] > 16
    for c in range(3):
        out[:, :, c] = np.where(fg, np.clip(out[:, :, c] + delta[c], 0, 255), out[:, :, c])
    return out


def extract_eye_parts(
    src_rgb: np.ndarray,
    head_rgb: np.ndarray,
    expr_rgb: np.ndarray,
    side: str,  # 'r' (viewer left) or 'l' (viewer right)
    cx: float,
    cy: float,
) -> Dict[str, np.ndarray]:
    """
    Surgically extract all 7 layers for one eye at 100% original pixel fidelity:
      - eye_{side}_sclera       : Full plump eye opening (stencil mask for iris!)
      - eye_{side}_iris         : Complete golden-amber iris + pupil (top gently rounded)
      - eye_{side}_highlight_main / sub : Crisp specular highlights for jelly physics
      - eye_{side}_lashes_upper : Dark feathered upper lash arch + wing
      - eye_{side}_lashes_lower : Delicate stationary lower lash line
      - eye_{side}_crease       : Double-eyelid fold line above upper lash
      - eye_{side}_closed       : Graceful closed smiling lash arc from raw_expr_closed_open
    """
    yy, xx = np.mgrid[0:H, 0:W]
    hue, sat, val = rgb_to_hsv_np(src_rgb)
    diff_head = np.sqrt(((src_rgb - head_rgb) ** 2).mean(axis=2))
    luma = 0.299 * src_rgb[:, :, 0] + 0.587 * src_rgb[:, :, 1] + 0.114 * src_rgb[:, :, 2]

    # Tight eye ROI
    roi = (np.abs(xx - cx) <= 44) & (yy >= cy - 28) & (yy <= cy + 22)

    # Exclude purple hair strands if any stray tip approaches eye corner
    is_purple = ((hue >= 245) & (hue <= 325) & (sat > 0.18)) & (val < 0.85)
    not_hair = ~is_purple

    # --- 1. Detect iris (warm golden-amber + dark pupil inside eye center) ---
    # Golden amber hue ~ 15..58 deg, sat > 0.26, OR dark pupil near center
    iris_box = ((xx - cx) / 21.0) ** 2 + ((yy - (cy + 1.0)) / 16.0) ** 2 <= 1.0
    is_amber = (hue >= 12) & (hue <= 60) & (sat > 0.24) & (val > 0.20) & iris_box
    is_pupil = (luma < 82) & (((xx - cx) / 14.0) ** 2 + ((yy - (cy + 0.5)) / 12.0) ** 2 <= 1.0)
    is_iris_hi = (luma > 215) & (sat < 0.30) & (((xx - cx) / 14.0) ** 2 + ((yy - (cy + 0.5)) / 12.0) ** 2 <= 1.0)

    iris_seed = is_amber | is_pupil | is_iris_hi
    iris_mask = ndimage.binary_closing(iris_seed, iterations=2)
    iris_mask = ndimage.binary_fill_holes(iris_mask)
    # Keep largest component near eye center
    lbl, n = ndimage.label(iris_mask)
    if n > 0:
        best_l = max(range(1, n + 1), key=lambda k: (lbl == k).sum())
        iris_mask = lbl == best_l

    # Measure exact iris center & radius from detected iris pixels
    iy, ix = np.where(iris_mask)
    if len(ix) > 30:
        icx = float(np.median(ix))
        icy = float(np.median(iy))
        irx = max(12.5, float(np.percentile(ix, 96) - np.percentile(ix, 4)) * 0.52)
        iry = max(12.0, irx * 0.96)
    else:
        icx, icy, irx, iry = cx, cy + 1.0, 14.0, 13.5

    # Round out iris mask cleanly (so top hidden under upper lash stays plump on downward gaze)
    iris_circle = (((xx - icx) / irx) ** 2 + ((yy - icy) / iry) ** 2) <= 1.0
    iris_full = iris_mask | (iris_circle & (yy <= icy + 2))
    iris_alpha = ndimage.gaussian_filter(iris_full.astype(np.float32), sigma=0.75)

    # Build iris RGB: keep original pixels where iris_mask is true, gently fill top occluded arc with upper-iris dark amber
    iris_rgba = np.zeros((H, W, 4), dtype=np.float32)
    iris_rgba[:, :, :3] = src_rgb
    top_fill = iris_circle & (~iris_mask) & (yy < icy)
    if top_fill.any():
        upper_samples = iris_mask & (yy < icy - 2) & (luma < 140)
        fill_col = src_rgb[upper_samples].mean(axis=0) if upper_samples.sum() > 10 else np.array([78.0, 42.0, 20.0])
        iris_rgba[top_fill, :3] = fill_col
    iris_rgba[:, :, 3] = np.clip(iris_alpha * 255.0, 0, 255)

    # --- 2. Split crisp specular highlights out of iris ---
    # Bright luminous highlights inside iris
    hi_mask = (luma > 218) & (sat < 0.34) & iris_mask & (yy <= icy + 5)
    hi_rgba_main = np.zeros((H, W, 4), dtype=np.float32)
    hi_rgba_sub = np.zeros((H, W, 4), dtype=np.float32)
    if hi_mask.sum() >= 3:
        hlbl, hn = ndimage.label(ndimage.binary_dilation(hi_mask, iterations=1))
        comps = sorted(range(1, hn + 1), key=lambda k: (hlbl == k).sum(), reverse=True)
        for idx_c, cid in enumerate(comps[:3]):
            cm = (hlbl == cid) & ndimage.binary_dilation(hi_mask, iterations=1)
            ca = ndimage.gaussian_filter(cm.astype(np.float32), sigma=0.55)
            target_hi = hi_rgba_main if idx_c == 0 else hi_rgba_sub
            target_hi[:, :, :3] = np.where(ca[:, :, None] > 0.05, np.clip(src_rgb * 1.08, 0, 255), target_hi[:, :, :3])
            target_hi[:, :, 3] = np.maximum(target_hi[:, :, 3], np.clip(ca * 255.0, 0, 255))

        # Gently inpaint highlight dots out of clean iris so highlights float independently!
        dil_hi = ndimage.binary_dilation(hi_mask, iterations=2) & iris_mask
        ring = ndimage.binary_dilation(dil_hi, iterations=3) & (~dil_hi) & iris_mask
        if ring.sum() > 8:
            # Smooth local fill via blurred iris colors
            for c in range(3):
                ch = iris_rgba[:, :, c].copy()
                # Replace hi pixels with ring median then smooth
                ch[dil_hi] = np.median(ch[ring])
                blurred = ndimage.gaussian_filter(ch, sigma=2.2)
                iris_rgba[:, :, c] = np.where(dil_hi, blurred, iris_rgba[:, :, c])

    # --- 3. Detect bright white sclera + full-height almond opening ---
    # Sclera pixels in src are brighter & less saturated than surrounding warm peach skin
    skin_luma = 0.299 * head_rgb[:, :, 0] + 0.587 * head_rgb[:, :, 1] + 0.114 * head_rgb[:, :, 2]
    sclera_box = ((xx - cx) / 33.0) ** 2 + ((yy - (cy + 0.5)) / 11.5) ** 2 <= 1.0
    is_sclera_px = (
        sclera_box
        & not_hair
        & (luma > 165)
        & (sat < 0.26)
        & (src_rgb[:, :, 2] > head_rgb[:, :, 2] + 10)
        & (luma > skin_luma + 6)
        & (~iris_mask)
    )
    eye_opening = ndimage.binary_closing(is_sclera_px | iris_mask, iterations=2)
    eye_opening = ndimage.binary_fill_holes(eye_opening)
    # Keep largest component (the eye interior)
    lbl, n = ndimage.label(eye_opening)
    if n > 0:
        best_l = max(range(1, n + 1), key=lambda k: (lbl == k).sum())
        eye_opening = lbl == best_l

    # Ensure generous plump eye opening covering entire iris + 2px top tuck under upper lash
    eye_opening = ndimage.binary_dilation(eye_opening, iterations=1) | (iris_full & sclera_box)
    eye_opening = ndimage.binary_fill_holes(eye_opening) & sclera_box

    # Paint clean luminous white sclera with subtle cool-lavender top cast shadow
    sclera_rgba = np.zeros((H, W, 4), dtype=np.float32)
    sy, sx = np.where(eye_opening)
    s_top = float(sy.min()) if len(sy) else cy - 12
    s_bot = float(sy.max()) if len(sy) else cy + 12
    t_v = np.clip((yy - s_top) / max(1.0, s_bot - s_top), 0.0, 1.0)
    # Top shadow cool lavender-grey (215, 212, 224) -> bottom warm luminous white (252, 249, 248)
    shadow_w = np.clip(1.0 - t_v * 2.4, 0.0, 1.0) ** 1.3
    sclera_rgba[:, :, 0] = 252.0 - shadow_w * 38.0
    sclera_rgba[:, :, 1] = 249.0 - shadow_w * 42.0
    sclera_rgba[:, :, 2] = 248.0 - shadow_w * 26.0
    sclera_alpha = ndimage.gaussian_filter(eye_opening.astype(np.float32), sigma=0.9)
    sclera_rgba[:, :, 3] = np.clip(sclera_alpha * 255.0, 0, 255)

    # --- 4. Dark eye strokes (upper lashes, lower lashes, eyelid crease) ---
    # Any dark/tinted stroke in eye ROI that differs from smooth skin base & is not iris/sclera/hair
    stroke_strength = np.clip((skin_luma - luma - 10.0) / 55.0, 0.0, 1.0)
    color_diff_w = np.clip((diff_head - 14.0) / 38.0, 0.0, 1.0)
    eye_stroke_alpha = np.maximum(stroke_strength, color_diff_w * 0.85)
    eye_stroke_alpha = np.where(roi & not_hair & (~iris_mask) & (~is_sclera_px), eye_stroke_alpha, 0.0)

    # Determine upper/lower boundary from eye_opening midline
    # Upper lash lives near top of eye_opening (yy <= cy + 4), lower lash lives below eye_opening midline (yy > cy + 4)
    # Crease lives strictly above the upper lash arch (thin line ~ 6-14px above top of opening)
    # Let's compute per-column top edge of eye_opening!
    open_top_y = np.full(W, cy - 8.0, dtype=np.float32)
    open_mid_y = np.full(W, cy + 4.0, dtype=np.float32)
    for col in range(max(0, int(cx - 42)), min(W, int(cx + 43))):
        ys_col = np.where(eye_opening[:, col])[0]
        if len(ys_col) > 0:
            open_top_y[col] = float(ys_col.min())
            open_mid_y[col] = float(ys_col.min() * 0.42 + ys_col.max() * 0.58)
        else:
            open_top_y[col] = cy - 7.0
            open_mid_y[col] = cy + 4.0

    # Smooth column profiles
    open_top_y = ndimage.gaussian_filter1d(open_top_y, sigma=3.0)
    open_mid_y = ndimage.gaussian_filter1d(open_mid_y, sigma=3.0)

    # Connected component separation between crease, upper lash, and lower lash
    stroke_bin = eye_stroke_alpha > 0.22
    # Exclude eyebrows (yy < cy - 20)
    stroke_bin &= yy >= cy - 21

    # Lower lash region: strictly below open_mid_y + 1
    lower_region = (yy > open_mid_y[None, :] + 1.0) & (yy <= cy + 21) & (np.abs(xx - cx) <= 38)
    lower_alpha = np.where(lower_region, eye_stroke_alpha, 0.0)
    # Clean stray pixels
    lower_alpha = np.where(lower_alpha < 0.14, 0.0, lower_alpha)

    # Crease region: thin fold line >= 7px above open_top_y (and strictly not connected to thick upper lash)
    # Specifically, in our Paladin face grid: upper lash is y=204..220, crease is y=195..204 (above lash!)
    upper_candidate = (yy <= open_mid_y[None, :] + 1.5) & (yy >= cy - 21) & roi & not_hair & (~iris_mask) & (~is_sclera_px)
    upper_bin = (eye_stroke_alpha > 0.18) & upper_candidate

    # Separate thick dark upper lash (luma < 115) vs thin soft crease above it
    thick_lash_seed = (luma < 125) & upper_candidate & (yy >= open_top_y[None, :] - 11.0)
    # Dilate thick_lash_seed along the lash curve to grab its soft feathered edges
    thick_lash_zone = ndimage.binary_dilation(thick_lash_seed, iterations=3)

    upper_lash_alpha = np.where(thick_lash_zone & upper_candidate, eye_stroke_alpha, 0.0)
    # Soft fade where upper lash meets open_mid_y
    upper_lash_alpha *= np.clip((open_mid_y[None, :] + 2.5 - yy) / 3.0, 0.0, 1.0)

    crease_zone = (~thick_lash_zone) & upper_candidate & (yy < open_top_y[None, :] - 2.0) & (yy >= cy - 20)
    crease_alpha = np.where(crease_zone, eye_stroke_alpha * 0.9, 0.0)
    crease_alpha = np.where(crease_alpha < 0.12, 0.0, crease_alpha)

    def pack_stroke(a_map: np.ndarray, rgb_src: np.ndarray) -> np.ndarray:
        out = np.zeros((H, W, 4), dtype=np.float32)
        # Decontaminate skin color on semi-transparent lash edges so edges stay rich dark brown-black!
        a_clamped = np.clip(a_map, 0.0, 1.0)
        for c in range(3):
            decontam = (rgb_src[:, :, c] - (1.0 - a_clamped) * head_rgb[:, :, c]) / np.maximum(a_clamped, 0.25)
            out[:, :, c] = np.clip(decontam, 0.0, 255.0)
        out[:, :, 3] = np.clip(a_clamped * 255.0, 0.0, 255.0)
        return out

    upper_lash_rgba = pack_stroke(upper_lash_alpha, src_rgb)
    lower_lash_rgba = pack_stroke(lower_alpha, src_rgb)
    crease_rgba = pack_stroke(crease_alpha, src_rgb)

    # --- 5. Closed eye curve from raw_expr_closed_open.png! ---
    expr_luma = 0.299 * expr_rgb[:, :, 0] + 0.587 * expr_rgb[:, :, 1] + 0.114 * expr_rgb[:, :, 2]
    expr_hue, expr_sat, expr_val = rgb_to_hsv_np(expr_rgb)
    expr_not_hair = ~((expr_hue >= 245) & (expr_hue <= 325) & (expr_sat > 0.18) & (expr_val < 0.85))
    closed_roi = (np.abs(xx - cx) <= 44) & (yy >= cy - 16) & (yy <= cy + 16)
    closed_diff = np.sqrt(((expr_rgb - head_rgb) ** 2).mean(axis=2))
    closed_dark = np.clip((skin_luma - expr_luma - 14.0) / 52.0, 0.0, 1.0)
    closed_alpha = np.where(closed_roi & expr_not_hair & (closed_diff > 18.0), closed_dark, 0.0)
    # Remove tiny noise components
    clbl, cn = ndimage.label(closed_alpha > 0.18)
    if cn > 0:
        keep_mask = np.zeros_like(closed_alpha, dtype=bool)
        for k in range(1, cn + 1):
            if (clbl == k).sum() >= 18:
                keep_mask |= (clbl == k)
        keep_mask = ndimage.binary_dilation(keep_mask, iterations=2)
        closed_alpha = np.where(keep_mask, closed_alpha, 0.0)
    closed_rgba = pack_stroke(closed_alpha, expr_rgb)

    return {
        f"eye_{side}_sclera": sclera_rgba,
        f"eye_{side}_iris": iris_rgba,
        f"eye_{side}_highlight_main": hi_rgba_main,
        f"eye_{side}_highlight_sub": hi_rgba_sub,
        f"eye_{side}_lashes_lower": lower_lash_rgba,
        f"eye_{side}_lashes_upper": upper_lash_rgba,
        f"eye_{side}_crease": crease_rgba,
        f"eye_{side}_closed": closed_rgba,
    }


def extract_mouth_parts(
    src_rgb: np.ndarray,
    head_rgb: np.ndarray,
    expr_rgb: np.ndarray,
    mx: float,
    my: float,
) -> Dict[str, np.ndarray]:
    """
    Extract mutually exclusive mouth layers:
      - mouth_closed    : Exact closed smiling lip line + coral gloss from raw_source
      - mouth_cavity    : Dark rose oral cavity from raw_expr_closed_open (stencil mask!)
      - mouth_teeth     : Crisp white upper teeth band (clipped by mouth_cavity)
      - mouth_tongue    : Soft warm pink tongue (clipped by mouth_cavity)
      - mouth_lip_open  : Soft coral-peach lip outline around open mouth
      - mouth_pout      : Delicate small rounded O/U coral mouth matching exact lip palette
    """
    yy, xx = np.mgrid[0:H, 0:W]
    skin_luma = 0.299 * head_rgb[:, :, 0] + 0.587 * head_rgb[:, :, 1] + 0.114 * head_rgb[:, :, 2]

    # --- 1. Closed mouth from raw_source ---
    m_roi = make_ellipse_mask(mx, my + 2.0, 32, 16)
    diff_closed = np.sqrt(((src_rgb - head_rgb) ** 2).mean(axis=2))
    src_luma = 0.299 * src_rgb[:, :, 0] + 0.587 * src_rgb[:, :, 1] + 0.114 * src_rgb[:, :, 2]
    # Include both the dark smile line and warm coral lower lip tint
    dark_w = np.clip((skin_luma - src_luma - 8.0) / 42.0, 0.0, 1.0)
    tint_w = np.clip((diff_closed - 12.0) / 30.0, 0.0, 1.0) * 0.78
    closed_a = np.maximum(dark_w, tint_w) * soft_ellipse_weight(mx, my + 2.0, 31, 14, 0.35)
    closed_a = np.where(m_roi & (closed_a > 0.12), closed_a, 0.0)

    mouth_closed = np.zeros((H, W, 4), dtype=np.float32)
    mouth_closed[:, :, :3] = src_rgb
    mouth_closed[:, :, 3] = np.clip(closed_a * 255.0, 0, 255)

    # --- 2. Open mouth from raw_expr_closed_open ---
    o_roi = make_ellipse_mask(mx, my + 3.0, 36, 26)
    diff_open = np.sqrt(((expr_rgb - head_rgb) ** 2).mean(axis=2))
    expr_luma = 0.299 * expr_rgb[:, :, 0] + 0.587 * expr_rgb[:, :, 1] + 0.114 * expr_rgb[:, :, 2]
    expr_hue, expr_sat, expr_val = rgb_to_hsv_np(expr_rgb)

    # Detect open mouth silhouette: everything inside o_roi that strongly differs from skin
    open_fg = o_roi & ((diff_open > 20.0) | ((skin_luma - expr_luma) > 18.0))
    open_fg = ndimage.binary_closing(open_fg, iterations=2)
    open_fg = ndimage.binary_fill_holes(open_fg)
    lbl, n = ndimage.label(open_fg)
    if n > 0:
        best_l = max(range(1, n + 1), key=lambda k: (lbl == k).sum())
        open_fg = lbl == best_l

    # Interior cavity (excluding outermost 2px lip rim)
    cavity_mask = ndimage.binary_erosion(open_fg, iterations=2)
    if cavity_mask.sum() < 40:
        cavity_mask = open_fg.copy()

    # Teeth: bright neutral-white pixels near top of cavity
    cy_open = float(np.where(cavity_mask)[0].mean()) if cavity_mask.any() else my + 2.0
    teeth_mask = cavity_mask & (expr_luma > 182) & (expr_sat < 0.25) & (yy <= cy_open + 2.0)

    # Tongue: warm pinkish/coral pixels in lower half of cavity (brighter than dark back throat)
    tongue_mask = (
        cavity_mask
        & (~teeth_mask)
        & (yy >= cy_open - 3.0)
        & (expr_rgb[:, :, 0] > 155)
        & (expr_rgb[:, :, 0] > expr_rgb[:, :, 2] + 22)
    )
    tongue_mask = ndimage.binary_closing(tongue_mask, iterations=1)

    # Paint solid deep warm-rose oral cavity base (so teeth/tongue clip inside with zero gap!)
    mouth_cavity = np.zeros((H, W, 4), dtype=np.float32)
    dark_cavity_px = cavity_mask & (~teeth_mask) & (~tongue_mask)
    cav_col = expr_rgb[dark_cavity_px].mean(axis=0) if dark_cavity_px.sum() > 20 else np.array([108.0, 46.0, 56.0])
    cav_col = np.clip(cav_col * 0.92, 0, 255)
    mouth_cavity[:, :, :3] = cav_col
    cav_alpha = ndimage.gaussian_filter(ndimage.binary_dilation(cavity_mask, iterations=1).astype(np.float32), sigma=0.7)
    mouth_cavity[:, :, 3] = np.clip(cav_alpha * 255.0, 0, 255)

    # Teeth RGBA
    mouth_teeth = np.zeros((H, W, 4), dtype=np.float32)
    mouth_teeth[:, :, :3] = np.clip(expr_rgb, 0, 255)
    t_alpha = ndimage.gaussian_filter(teeth_mask.astype(np.float32), sigma=0.6)
    mouth_teeth[:, :, 3] = np.clip(t_alpha * 255.0, 0, 255)

    # Tongue RGBA
    mouth_tongue = np.zeros((H, W, 4), dtype=np.float32)
    mouth_tongue[:, :, :3] = np.clip(expr_rgb, 0, 255)
    tg_alpha = ndimage.gaussian_filter(tongue_mask.astype(np.float32), sigma=0.8)
    mouth_tongue[:, :, 3] = np.clip(tg_alpha * 255.0, 0, 255)

    # Open lip rim (outer lip ring + dark mouth outline framing the cavity)
    lip_ring = ndimage.binary_dilation(open_fg, iterations=2) & (~ndimage.binary_erosion(open_fg, iterations=2))
    lip_a = np.where(lip_ring, np.clip((diff_open - 10.0) / 30.0, 0.0, 1.0), 0.0)
    lip_a = ndimage.gaussian_filter(lip_a, sigma=0.5)
    mouth_lip_open = np.zeros((H, W, 4), dtype=np.float32)
    mouth_lip_open[:, :, :3] = expr_rgb
    mouth_lip_open[:, :, 3] = np.clip(lip_a * 255.0, 0, 255)

    # --- 3. Delicate O / U pout mouth matching exact lip & cavity colors ---
    mouth_pout = np.zeros((H, W, 4), dtype=np.float32)
    pout_im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    pd = ImageDraw.Draw(pout_im)
    pmx, pmy = int(round(mx)), int(round(my + 2))
    # Outer soft coral-peach lip halo
    pd.ellipse([pmx - 13, pmy - 10, pmx + 13, pmy + 11], fill=(224, 152, 138, 155))
    # Crisp warm brown-rose outline
    pd.ellipse([pmx - 10, pmy - 8, pmx + 10, pmy + 8], fill=(112, 54, 58, 235))
    # Warm dark rose interior cavity
    pd.ellipse([pmx - 8, pmy - 6, pmx + 8, pmy + 6], fill=(int(cav_col[0]), int(cav_col[1]), int(cav_col[2]), 255))
    # Soft pink tongue hint at bottom
    pd.ellipse([pmx - 6, pmy - 1, pmx + 6, pmy + 6], fill=(214, 126, 128, 220))
    # Glossy highlight dot on lower lip
    pd.ellipse([pmx - 4, pmy + 7, pmx + 4, pmy + 10], fill=(252, 224, 214, 150))
    pout_im = pout_im.filter(ImageFilter.GaussianBlur(radius=0.6))
    mouth_pout = np.array(pout_im, dtype=np.float32)

    return {
        "mouth_closed": mouth_closed,
        "mouth_cavity": mouth_cavity,
        "mouth_teeth": mouth_teeth,
        "mouth_tongue": mouth_tongue,
        "mouth_lip_open": mouth_lip_open,
        "mouth_pout": mouth_pout,
    }


def extract_brow_and_nose(
    src_rgb: np.ndarray,
    head_rgb: np.ndarray,
    brow_r_pos: Tuple[float, float],
    brow_l_pos: Tuple[float, float],
    nose_pos: Tuple[float, float],
) -> Dict[str, np.ndarray]:
    yy, xx = np.mgrid[0:H, 0:W]
    skin_luma = 0.299 * head_rgb[:, :, 0] + 0.587 * head_rgb[:, :, 1] + 0.114 * head_rgb[:, :, 2]
    src_luma = 0.299 * src_rgb[:, :, 0] + 0.587 * src_rgb[:, :, 1] + 0.114 * src_rgb[:, :, 2]
    hue, sat, val = rgb_to_hsv_np(src_rgb)
    diff_head = np.sqrt(((src_rgb - head_rgb) ** 2).mean(axis=2))

    out: Dict[str, np.ndarray] = {}

    for key, (bx, by) in [("brow_r", brow_r_pos), ("brow_l", brow_l_pos)]:
        # Tight elliptical ROI around eyebrow (strictly above eye crease y < 201)
        roi = (np.abs(xx - bx) <= 42) & (yy >= by - 14) & (yy <= by + 13)
        # Brows are thin dark strokes with skin immediately above & below; filter out thick bright-purple hair bangs
        is_bright_hair = (hue >= 255) & (hue <= 315) & (sat > 0.26) & (val > 0.36)
        dark_stroke = np.clip((skin_luma - src_luma - 14.0) / 52.0, 0.0, 1.0)
        ba = np.where(roi & (~is_bright_hair) & (diff_head > 16.0), dark_stroke, 0.0)

        # Keep horizontal brow arch components (reject tall vertical bang chunks)
        blbl, bn = ndimage.label(ba > 0.18)
        keep = np.zeros_like(ba, dtype=bool)
        for k in range(1, bn + 1):
            comp = blbl == k
            ys_c, xs_c = np.where(comp)
            bw = xs_c.max() - xs_c.min() + 1
            bh = ys_c.max() - ys_c.min() + 1
            if comp.sum() >= 12 and bw >= bh * 0.9:
                keep |= comp
        keep = ndimage.binary_dilation(keep, iterations=1)
        ba = np.where(keep, ba, 0.0)

        rgba = np.zeros((H, W, 4), dtype=np.float32)
        for c in range(3):
            decontam = (src_rgb[:, :, c] - (1.0 - ba) * head_rgb[:, :, c]) / np.maximum(ba, 0.25)
            rgba[:, :, c] = np.clip(decontam, 0.0, 255.0)
        rgba[:, :, 3] = np.clip(ba * 255.0, 0, 255)
        out[key] = rgba

    # Nose: tiny delicate nose bridge shadow & tip mark with smooth radial fade
    nx, ny = nose_pos
    n_weight = soft_ellipse_weight(nx, ny, 14.0, 18.0, feather=0.55)
    n_dark = np.clip((skin_luma - src_luma - 6.0) / 40.0, 0.0, 1.0)
    n_diff = np.clip((diff_head - 8.0) / 28.0, 0.0, 1.0)
    na = np.maximum(n_dark, n_diff * 0.75) * n_weight
    na = np.where(na < 0.08, 0.0, na)
    nose_rgba = np.zeros((H, W, 4), dtype=np.float32)
    nose_rgba[:, :, :3] = src_rgb
    nose_rgba[:, :, 3] = np.clip(na * 255.0, 0, 255)
    out["nose"] = nose_rgba

    return out


def extract_front_and_side_hair(
    src_rgba: np.ndarray,
    body_rgba: np.ndarray,
    head_rgba: np.ndarray,
) -> Dict[str, np.ndarray]:
    """
    Extract 100% original-pixel-fidelity front hair (crown + center bangs) and
    left/right cheek-framing long side locks directly from raw_source by comparing
    against registered body & head_base + purple hair chromaticity!
    """
    yy, xx = np.mgrid[0:H, 0:W]
    src_rgb = src_rgba[:, :, :3]
    src_a = src_rgba[:, :, 3] > 24
    hue, sat, val = rgb_to_hsv_np(src_rgb)

    # Composite body + head_base underneath to see what raw_source paints ON TOP
    under_rgb = np.full((H, W, 3), 255.0, dtype=np.float32)
    ba = body_rgba[:, :, 3:4] / 255.0
    under_rgb = under_rgb * (1 - ba) + body_rgba[:, :, :3] * ba
    ha = head_rgba[:, :, 3:4] / 255.0
    under_rgb = under_rgb * (1 - ha) + head_rgba[:, :, :3] * ha

    diff_under = np.sqrt(((src_rgb - under_rgb) ** 2).mean(axis=2))

    # Purple / violet / lavender hair color detector (covers shadows, midtones, glossy lavender highlights)
    is_purple_hair = (
        src_a
        & (
            ((hue >= 235) & (hue <= 338) & (sat >= 0.13))
            | ((src_rgb[:, :, 2] > src_rgb[:, :, 1] + 5) & (src_rgb[:, :, 0] > src_rgb[:, :, 1] + 3) & (val < 0.92))
            | ((val < 0.25) & (diff_under > 30))  # dark purple lineart on hair over skin/gold
        )
    )

    # Foreground hair = purple hair pixels in the head/front-torso zone that DIFFER from body/head
    # (Excludes purple cape & wide back hair behind shoulders!)
    # Region 1: Top scalp & bangs above eyes (y <= 275, x in 275..595)
    crown_bangs_roi = (yy <= 275) & (xx >= 275) & (xx <= 595)
    # Exclude eyebrows, eyes, nose, mouth
    face_features_excl = (
        make_ellipse_mask(384, 218, 42, 24)
        | make_ellipse_mask(487, 218, 42, 24)
        | make_ellipse_mask(435, 297, 36, 20)
    )
    # Wait: bangs tips touch upper-inner corner of eyes/brows — only exclude inside eye opening & pupils!
    eye_inner_excl = make_ellipse_mask(384, 222, 28, 14) | make_ellipse_mask(487, 222, 28, 14)

    # Region 2: Long face-framing cheek side locks hanging down in front of shoulders/chest armor!
    # Look at raw_source.png on 864x1152:
    #   Viewer-left long front lock hangs from cheek (x~305..365, y~160) down over left pauldron/chest (x~270..355, y~240..715)
    #   Viewer-right long front lock hangs from cheek (x~505..565, y~160) down over right pauldron/chest (x~515..600, y~240..715)
    # Notice: where these front locks hang OVER golden armor / red collar / blue shirt, diff_under is HUGE (> 35)!!
    # Whereas behind the shoulders (wide back hair), body_rgba alpha is 0 (only white bg) OR cape (diff_under is smaller / outside torso)!
    over_body_front_lock_r = (
        (xx >= 262) & (xx <= 385) & (yy >= 240) & (yy <= 710)
        & (body_rgba[:, :, 3] > 180)
        & (diff_under > 26.0)
        & is_purple_hair
    )
    over_body_front_lock_l = (
        (xx >= 485) & (xx <= 608) & (yy >= 240) & (yy <= 710)
        & (body_rgba[:, :, 3] > 180)
        & (diff_under > 26.0)
        & is_purple_hair
    )

    # Also include cheek-side strands alongside the face (x in 275..375 and 495..595, y in 150..355)
    cheek_r = (xx >= 265) & (xx <= 375) & (yy >= 145) & (yy <= 360) & is_purple_hair & (diff_under > 20.0)
    cheek_l = (xx >= 495) & (xx <= 605) & (yy >= 145) & (yy <= 360) & is_purple_hair & (diff_under > 20.0)

    # Crown & center bangs mask: purple hair on top of head_base or above head top
    crown_mask = (
        crown_bangs_roi
        & is_purple_hair
        & (~eye_inner_excl)
        & ((diff_under > 18.0) | (yy < 155))
    )

    # Combine all front+side hair and clean tiny noise
    all_front = crown_mask | cheek_r | cheek_l | over_body_front_lock_r | over_body_front_lock_l
    all_front = ndimage.binary_closing(all_front, iterations=1)
    # Keep connected components of reasonable size (>= 80 px)
    lbl, n = ndimage.label(all_front)
    clean_front = np.zeros_like(all_front)
    for k in range(1, n + 1):
        if (lbl == k).sum() >= 80:
            clean_front |= (lbl == k)

    # Smooth separation into 3 independent physics layers (with soft 12px temple overlap so head tilt never cracks!):
    # - front_hair  : crown + center bangs (y <= 265 everywhere, fading smoothly into side locks at x < 342 and x > 528 for y > 175)
    # - hair_side_r : viewer-left cheek & chest side locks (x <= 375, y >= 145)
    # - hair_side_l : viewer-right cheek & chest side locks (x >= 495, y >= 145)
    w_side_r = np.clip((yy - 165.0) / 30.0, 0.0, 1.0) * np.clip((378.0 - xx) / 22.0, 0.0, 1.0)
    w_side_l = np.clip((yy - 165.0) / 30.0, 0.0, 1.0) * np.clip((xx - 492.0) / 22.0, 0.0, 1.0)
    # Front hair keeps full crown + center bangs, and smoothly hands off long hanging strands below y=235 on the sides
    w_front = 1.0 - np.clip((yy - 215.0) / 36.0, 0.0, 1.0) * np.maximum(
        np.clip((372.0 - xx) / 18.0, 0.0, 1.0),
        np.clip((xx - 498.0) / 18.0, 0.0, 1.0),
    )
    # Restrict front_hair strictly above y=275 so it never drags down over shoulders
    w_front *= np.clip((275.0 - yy) / 14.0, 0.0, 1.0)

    base_a = ndimage.gaussian_filter(clean_front.astype(np.float32), sigma=0.65)
    # Preserve crisp source alpha boundary
    base_a = np.minimum(base_a, src_rgba[:, :, 3] / 255.0)

    def make_hair_layer(weight: np.ndarray) -> np.ndarray:
        out = np.zeros((H, W, 4), dtype=np.float32)
        out[:, :, :3] = src_rgb
        out[:, :, 3] = np.clip(base_a * weight * 255.0, 0.0, 255.0)
        return out

    return {
        "front_hair": make_hair_layer(w_front),
        "hair_side_r": make_hair_layer(w_side_r),
        "hair_side_l": make_hair_layer(w_side_l),
        "_all_front_mask": clean_front,
    }


def build_back_hair(
    src_rgba: np.ndarray,
    body_rgba: np.ndarray,
    head_rgba: np.ndarray,
    front_mask: np.ndarray,
    raw_back_rgb: np.ndarray,
) -> np.ndarray:
    """
    Combine ChatGPT's lush solid back hair (raw_back_hair.png, scaled & centered to match
    the exact head crown and back-hair span of raw_source.png) WITH raw_source.png's exact
    visible outer wavy back hair wisps so both silhouette and hidden occlusion fill are 100% seamless!
    """
    yy, xx = np.mgrid[0:H, 0:W]
    raw_back_rgba = remove_white_bg(raw_back_rgb, thresh=238.0, soft=20.0)
    ys, xs = np.where(raw_back_rgba[:, :, 3] > 24)
    bx0, by0, bx1, by1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
    bw, bh = bx1 - bx0 + 1, by1 - by0 + 1

    # Measure raw_source hair crown & outer back hair silhouette
    # Visible back hair in raw_source = src pixels NOT in body, NOT in head, NOT in front_hair
    src_a = src_rgba[:, :, 3] > 24
    vis_back = src_a & (body_rgba[:, :, 3] < 80) & (head_rgba[:, :, 3] < 80) & (~front_mask)
    vis_back = ndimage.binary_opening(vis_back, iterations=1)
    vys, vxs = np.where(vis_back)

    # Target placement for scaled raw_back_hair:
    # Crown top aligns at y=28 (just inside src crown y=16), bottom wavy tips around y=920 (matching src back hair tips ~y=915),
    # horizontally centered at x=435 with width ~810px (matching src wide wavy tips!)
    target_top = 28
    target_bot = int(np.percentile(vys, 99.5)) if len(vys) > 100 else 920
    target_h = max(600, target_bot - target_top)
    target_w = int(round(target_h * (bw / max(1, bh))))
    # Cap width to match visible back hair horizontal span nicely
    vis_span_w = (int(vxs.max()) - int(vxs.min())) if len(vxs) > 100 else 820
    target_w = min(W - 12, max(int(vis_span_w * 0.94), min(target_w, W - 20)))

    crop_pil = Image.fromarray(np.clip(raw_back_rgba[by0 : by1 + 1, bx0 : bx1 + 1], 0, 255).astype(np.uint8), "RGBA")
    scaled_pil = crop_pil.resize((target_w, target_h), Image.LANCZOS)
    placed = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    px = int(round(435 - target_w / 2))
    placed.paste(scaled_pil, (px, target_top))
    placed_np = np.array(placed, dtype=np.float32)

    # Trim scaled back hair slightly outside raw_source's outer silhouette so it never pokes unexpectedly
    # beyond raw_source's clean edges, while staying 100% solid behind head, neck, shoulders & cape!
    src_hull = ndimage.binary_dilation(src_a, iterations=6)
    placed_np[:, :, 3] = np.where(src_hull, placed_np[:, :, 3], 0.0)

    # Overlay raw_source's EXACT original visible back-hair wisps on top for 100% fidelity!
    vis_a = ndimage.gaussian_filter(vis_back.astype(np.float32), sigma=0.65) * (src_rgba[:, :, 3] / 255.0)
    out = placed_np.copy()
    va = vis_a[:, :, None]
    out[:, :, :3] = out[:, :, :3] * (1 - va) + src_rgba[:, :, :3] * va
    out[:, :, 3] = np.clip(out[:, :, 3] * (1 - vis_a) + vis_a * 255.0, 0, 255)
    return out


def split_arms_from_body(body_rgba: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Split viewer-left arm (arm_r) and viewer-right arm (arm_l) cleanly from body_rgba
    so arms sway independently with breathing & head tilt!
    Reconstructs smooth dark purple cape fabric behind the split arms on body_rgba so
    arm sway NEVER reveals a transparent hole!
    """
    yy, xx = np.mgrid[0:H, 0:W]
    rgb = body_rgba[:, :, :3]
    alpha = body_rgba[:, :, 3]
    hue, sat, val = rgb_to_hsv_np(rgb)

    # Identify silver/blue sleeve + gauntlet + gloved hand pixels below the golden pauldrons!
    # Look at raw_body.png on 864x1152:
    #   Golden pauldrons end around y ~ 605 on the outer shoulder curve
    #   Arms (light blue sleeve + silver gauntlet + lavender-grey glove) occupy:
    #     Viewer-left arm (arm_r): roughly x in [76..270], y in [575..1151], tapering diagonally inward toward shoulder
    #     Viewer-right arm (arm_l): roughly x in [594..788], y in [575..1151], symmetric!
    #   Crucially: arms are light-blue/silver/cool-grey (val > 0.34, NOT warm gold, NOT deep dark purple cape)!
    #   Deep purple cape has hue ~ 260..320, sat > 0.28, darker midtone (R~115, G~62, B~125)
    is_cape_purple = (hue >= 265) & (hue <= 325) & (sat > 0.28) & (val < 0.65)
    is_gold_armor = (hue >= 18) & (hue <= 54) & (sat > 0.32) & (val > 0.42)
    is_brown_skirt = (hue >= 10) & (hue <= 42) & (sat > 0.25)

    # Diagonal arm corridor masks (hugging the sleeve + gauntlet + hand cleanly!)
    # Left arm centerline: (x=245, y=590) -> (x=125, y=1080)
    t_arm = np.clip((yy - 575.0) / 576.0, 0.0, 1.0)
    arm_r_cx = 248.0 - t_arm * 138.0
    arm_l_cx = (864.0 - 248.0) + t_arm * 138.0
    arm_half_w = 56.0 + t_arm * 14.0

    corridor_r = (yy >= 575) & (np.abs(xx - arm_r_cx) <= arm_half_w) & (alpha > 80)
    corridor_l = (yy >= 575) & (np.abs(xx - arm_l_cx) <= arm_half_w) & (alpha > 80)

    # Inside the corridor, exclude deep purple cape (except dark lineart bordering the silver gauntlet) and gold pauldron
    is_arm_material = (~is_cape_purple) & (~is_gold_armor) & (~is_brown_skirt)

    def refine_arm(corridor: np.ndarray) -> np.ndarray:
        seed = corridor & is_arm_material
        # Morphological closing to include dark gauntlet outline & gloved fingers
        closed = ndimage.binary_closing(seed, iterations=4)
        closed = ndimage.binary_fill_holes(closed) & corridor
        lbl, n = ndimage.label(closed)
        if n == 0:
            return np.zeros((H, W), dtype=bool)
        best = max(range(1, n + 1), key=lambda k: (lbl == k).sum())
        mask = lbl == best
        # Include 2px outer dark lineart of the gauntlet
        mask = ndimage.binary_dilation(mask, iterations=2) & (alpha > 40) & (yy >= 575)
        return mask

    mask_r = refine_arm(corridor_r)
    mask_l = refine_arm(corridor_l)

    # Build arm_r and arm_l RGBA layers with smooth 10px top shoulder feather under pauldron
    top_fade = np.clip((yy - 575.0) / 14.0, 0.0, 1.0)

    def make_arm_rgba(m: np.ndarray) -> np.ndarray:
        a = ndimage.gaussian_filter(m.astype(np.float32), sigma=0.7) * top_fade
        out = np.zeros((H, W, 4), dtype=np.float32)
        out[:, :, :3] = rgb
        out[:, :, 3] = np.clip(a * alpha, 0, 255)
        return out

    arm_r_rgba = make_arm_rgba(mask_r)
    arm_l_rgba = make_arm_rgba(mask_l)

    # Reconstruct dark purple cape smoothly behind arms on body_rgba!
    clean_body = body_rgba.copy()
    for arm_m, side_sign in [(mask_r, -1), (mask_l, 1)]:
        # Only replace pixels strictly below y=590 where arm_m is solid
        replace_zone = ndimage.binary_erosion(arm_m, iterations=1) & (yy >= 590)
        # Sample cape color row-by-row from adjacent purple cape pixels right outside the arm!
        for row in range(590, H):
            xs_rep = np.where(replace_zone[row])[0]
            if len(xs_rep) == 0:
                continue
            x_min, x_max = int(xs_rep.min()), int(xs_rep.max())
            # Find nearest purple cape pixel on outer side and inner side of arm
            outer_candidates = np.where(is_cape_purple[row] & (~arm_m[row]) & (alpha[row] > 200))[0]
            left_c = outer_candidates[outer_candidates < x_min]
            right_c = outer_candidates[outer_candidates > x_max]
            col_l = rgb[row, left_c[-1]] if len(left_c) > 0 else np.array([104.0, 58.0, 118.0])
            col_r = rgb[row, right_c[0]] if len(right_c) > 0 else np.array([82.0, 44.0, 96.0])
            # Linear horizontal gradient across the replaced gap so cape fold shading looks natural!
            t = np.linspace(0.0, 1.0, len(xs_rep))[:, None]
            clean_body[row, xs_rep, :3] = col_l * (1 - t) + col_r * t
            clean_body[row, xs_rep, 3] = 255.0

        # Smoothly blend seam of reconstructed cape
        seam = ndimage.binary_dilation(replace_zone, iterations=2) & (~ndimage.binary_erosion(replace_zone, iterations=2))
        for c in range(3):
            blurred = ndimage.gaussian_filter(clean_body[:, :, c], sigma=1.6)
            clean_body[:, :, c] = np.where(seam, blurred, clean_body[:, :, c])

    return clean_body, arm_r_rgba, arm_l_rgba


def split_ears_from_head(head_rgba: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Split viewer-left ear (ear_r) and viewer-right ear (ear_l) cleanly from head_base."""
    yy, xx = np.mgrid[0:H, 0:W]
    # Measure exact head oval boundaries around ear height (y=200..275)
    # From our 864x1152 grid: face oval edges at ear height are around x=346 (left) and x=524 (right)
    ear_r_mask = (xx <= 350) & (yy >= 198) & (yy <= 278) & (head_rgba[:, :, 3] > 16)
    ear_l_mask = (xx >= 520) & (yy >= 198) & (yy <= 278) & (head_rgba[:, :, 3] > 16)

    ear_r = np.zeros((H, W, 4), dtype=np.float32)
    ear_l = np.zeros((H, W, 4), dtype=np.float32)
    ear_r[ear_r_mask] = head_rgba[ear_r_mask]
    ear_l[ear_l_mask] = head_rgba[ear_l_mask]

    # Slightly expand ear inward by 5px so head yaw never opens a gap between ear and cheek
    ear_r_ext = (xx <= 356) & (xx > 346) & (yy >= 204) & (yy <= 272) & (head_rgba[:, :, 3] > 16)
    ear_l_ext = (xx >= 514) & (xx < 524) & (yy >= 204) & (yy <= 272) & (head_rgba[:, :, 3] > 16)
    ear_r[ear_r_ext] = head_rgba[ear_r_ext]
    ear_l[ear_l_ext] = head_rgba[ear_l_ext]

    # Erase protruding outer ear from head_base
    clean_head = head_rgba.copy()
    cut_r = (xx < 344) & (yy >= 198) & (yy <= 278)
    cut_l = (xx > 526) & (yy >= 198) & (yy <= 278)
    clean_head[cut_r | cut_l, 3] = 0.0
    return clean_head, ear_r, ear_l


def build_neck_shadow(head_pivot_x: float, chin_y: float) -> np.ndarray:
    """Create a soft warm-plum chin cast shadow on the neck."""
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    cx, cy = int(round(head_pivot_x)), int(round(chin_y + 12))
    d.ellipse([cx - 42, cy - 18, cx + 42, cy + 20], fill=(118, 66, 82, 135))
    im = im.filter(ImageFilter.GaussianBlur(radius=9.0))
    return np.array(im, dtype=np.float32)


def composite_layers(parts_list: List[Tuple[int, np.ndarray, Optional[np.ndarray]]]) -> np.ndarray:
    """Alpha-composite (zIndex, rgba, optional clip_rgba) onto white canvas for visual verification."""
    canvas = np.full((H, W, 3), 255.0, dtype=np.float32)
    for _, rgba, clip in sorted(parts_list, key=lambda x: x[0]):
        a = rgba[:, :, 3] / 255.0
        if clip is not None:
            a = a * (clip[:, :, 3] > 70).astype(np.float32)
        a3 = a[:, :, None]
        canvas = canvas * (1.0 - a3) + rgba[:, :, :3] * a3
    return np.clip(canvas, 0, 255).astype(np.uint8)


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    PARTS_DIR.mkdir(parents=True, exist_ok=True)

    print("1. Loading ChatGPT generated assets...")
    raw_src = load_rgb(ASSETS / "raw_source.png")
    raw_body = load_rgb(ASSETS / "raw_body.png")
    raw_head = load_rgb(ASSETS / "raw_head_base.png")
    raw_back = load_rgb(ASSETS / "raw_back_hair.png")
    raw_expr = load_rgb(ASSETS / "raw_expr_closed_open.png")

    print("2. Sub-pixel registration against raw_source.png...")
    bdx, bdy = find_best_shift(raw_src, raw_body, roi=(240, 520, 620, 920), max_dx=6, max_dy=8)
    edx, edy = find_best_shift(raw_src, raw_expr, roi=(240, 520, 620, 920), max_dx=6, max_dy=8)
    # Register head_base specifically on the chin & lower cheek contour!
    # Color-diff search is biased on smooth skin; register head_base by its chin tip & face centerline instead.
    head_fg = raw_head.min(axis=2) < 235
    hys, hxs = np.where(head_fg)
    head_chin_y = int(hys.max())
    head_cx = int(round(np.median(hxs[hys > head_chin_y - 40])))
    # Source chin tip (measured on 864x1152 face grid): x=435, y=336
    hdx, hdy = 435 - head_cx, 336 - head_chin_y
    print(f"   Optimal shifts -> body: ({bdx},{bdy}), head_base: ({hdx},{hdy}), expr: ({edx},{edy})")

    raw_body = shift_image(raw_body, bdx, bdy, fill=255.0)
    raw_head = shift_image(raw_head, hdx, hdy, fill=255.0)
    raw_expr = shift_image(raw_expr, edx, edy, fill=255.0)

    print("3. Removing white backgrounds cleanly (zero halo)...")
    src_rgba = remove_white_bg(raw_src, thresh=240.0, soft=18.0)
    body_rgba = remove_white_bg(raw_body, thresh=240.0, soft=18.0)
    head_rgba = remove_white_bg(raw_head, thresh=240.0, soft=18.0)
    head_rgba = smooth_skin_color_match(head_rgba, raw_src)

    # Save clean transparent source.png
    Image.fromarray(np.clip(np.round(src_rgba), 0, 255).astype(np.uint8), "RGBA").save(OUT_DIR / "source.png")

    # Landmarks measured on 864x1152
    eye_r_cx, eye_r_cy = 384.0, 222.0
    eye_l_cx, eye_l_cy = 487.0, 222.0
    brow_r_pos = (384.0, 193.0)
    brow_l_pos = (487.0, 193.0)
    nose_pos = (435.0, 265.0)
    mouth_pos = (435.0, 297.0)
    chin_y = 336.0

    print("4. Splitting body/arms, head/ears, front/side/back hair...")
    clean_body, arm_r, arm_l = split_arms_from_body(body_rgba)
    clean_head, ear_r, ear_l = split_ears_from_head(head_rgba)
    neck_shadow = build_neck_shadow(435.0, chin_y)

    hair_parts = extract_front_and_side_hair(src_rgba, body_rgba, head_rgba)
    back_hair = build_back_hair(src_rgba, body_rgba, head_rgba, hair_parts["_all_front_mask"], raw_back)

    print("5. Extracting high-precision facial features (eyes, brows, nose, mouths)...")
    head_rgb_for_diff = np.where(head_rgba[:, :, 3:4] > 20, head_rgba[:, :, :3], raw_src)
    eyes_r = extract_eye_parts(raw_src, head_rgb_for_diff, raw_expr, "r", eye_r_cx, eye_r_cy)
    eyes_l = extract_eye_parts(raw_src, head_rgb_for_diff, raw_expr, "l", eye_l_cx, eye_l_cy)
    mouths = extract_mouth_parts(raw_src, head_rgb_for_diff, raw_expr, mouth_pos[0], mouth_pos[1])
    brows_nose = extract_brow_and_nose(raw_src, head_rgb_for_diff, brow_r_pos, brow_l_pos, nose_pos)

    all_rgba: Dict[str, np.ndarray] = {
        "back_hair": back_hair,
        "body": clean_body,
        "arm_r": arm_r,
        "arm_l": arm_l,
        "neck_shadow": neck_shadow,
        "ear_r": ear_r,
        "ear_l": ear_l,
        "head_base": clean_head,
        "front_hair": hair_parts["front_hair"],
        "hair_side_r": hair_parts["hair_side_r"],
        "hair_side_l": hair_parts["hair_side_l"],
        **eyes_r,
        **eyes_l,
        **mouths,
        **brows_nose,
    }

    # Normalized landmarks matching NanoLive2D Studio AvatarLandmarks
    landmarks = {
        "headPivot": {"x": 435 / W, "y": 334 / H},
        "neckPivot": {"x": 435 / W, "y": 368 / H},
        "headCenter": {"x": 435 / W, "y": 218 / H},
        "faceRadius": {"rx": 92 / W, "ry": 116 / H},
        "eyeR": {"x": eye_r_cx / W, "y": eye_r_cy / H, "w": 66 / W, "h": 27 / H},
        "eyeL": {"x": eye_l_cx / W, "y": eye_l_cy / H, "w": 66 / W, "h": 27 / H},
        "nose": {"x": nose_pos[0] / W, "y": nose_pos[1] / H},
        "mouth": {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H, "w": 52 / W, "h": 18 / H},
        "browR": {"x": brow_r_pos[0] / W, "y": brow_r_pos[1] / H, "w": 64 / W},
        "browL": {"x": brow_l_pos[0] / W, "y": brow_l_pos[1] / H, "w": 64 / W},
        "earR": {"x": 336 / W, "y": 236 / H},
        "earL": {"x": 534 / W, "y": 236 / H},
        "cheekR": {"x": 376 / W, "y": 260 / H},
        "cheekL": {"x": 494 / W, "y": 260 / H},
        "bustCenter": {"x": 435 / W, "y": 545 / H, "w": 240 / W, "h": 150 / H},
        "hairRootR": {"x": 332 / W, "y": 158 / H},
        "hairRootL": {"x": 538 / W, "y": 158 / H},
        "bangsRoot": {"x": 435 / W, "y": 82 / H},
        "hasLongBackHair": True,
    }

    # Metadata specification for every part (zIndex, depth, physics, clipBy, mesh density)
    specs = [
        ("back_hair", "整体后长发（三段摆锤）", "hair", 10, -0.45, 0.90, 0.88, 14, 16, None, {"x": 435 / W, "y": 82 / H}),
        ("body", "身体与圣骑士铠甲（含颈塞）", "body", 20, -0.10, 0.08, 0.35, 16, 24, None, landmarks["neckPivot"]),
        ("arm_r", "右臂护手（画左·自然摆动）", "body", 21, -0.08, 0.06, 0.45, 8, 14, None, {"x": 248 / W, "y": 585 / H}),
        ("arm_l", "左臂护手（画右·自然摆动）", "body", 21, -0.08, 0.06, 0.45, 8, 14, None, {"x": 616 / W, "y": 585 / H}),
        ("neck_shadow", "下巴颈部动态阴影", "body", 22, -0.06, 0.35, 0.0, 6, 4, None, landmarks["neckPivot"]),
        ("ear_r", "右耳（画左·反视差）", "head", 28, -0.32, 1.0, 0.0, 4, 4, None, landmarks["earR"]),
        ("ear_l", "左耳（画右·反视差）", "head", 29, -0.32, 1.0, 0.0, 4, 4, None, landmarks["earL"]),
        ("head_base", "无耳脸部底模（厚涂肤色）", "head", 35, 0.05, 1.0, 0.0, 16, 16, None, landmarks["headPivot"]),
        ("nose", "鼻尖（高景深视差）", "face", 38, 0.88, 1.0, 0.0, 2, 2, None, landmarks["nose"]),
        ("eye_r_sclera", "右眼眼白（饱满蒙版基体）", "face", 42, 0.72, 1.0, 0.0, 8, 6, None, {"x": eye_r_cx / W, "y": eye_r_cy / H}),
        ("eye_l_sclera", "左眼眼白（饱满蒙版基体）", "face", 43, 0.72, 1.0, 0.0, 8, 6, None, {"x": eye_l_cx / W, "y": eye_l_cy / H}),
        ("eye_r_iris", "右眼金琥珀虹膜（蒙版裁剪）", "face", 44, 0.74, 1.0, 0.0, 6, 6, "eye_r_sclera", {"x": eye_r_cx / W, "y": eye_r_cy / H}),
        ("eye_l_iris", "左眼金琥珀虹膜（蒙版裁剪）", "face", 45, 0.74, 1.0, 0.0, 6, 6, "eye_l_sclera", {"x": eye_l_cx / W, "y": eye_l_cy / H}),
        ("eye_r_highlight_sub", "右眼次高光（果冻物理）", "face", 46, 0.75, 1.0, 0.0, 4, 4, "eye_r_sclera", {"x": eye_r_cx / W, "y": eye_r_cy / H}),
        ("eye_l_highlight_sub", "左眼次高光（果冻物理）", "face", 47, 0.75, 1.0, 0.0, 4, 4, "eye_l_sclera", {"x": eye_l_cx / W, "y": eye_l_cy / H}),
        ("eye_r_highlight_main", "右眼主高光（果冻物理）", "face", 48, 0.76, 1.0, 0.0, 4, 4, "eye_r_sclera", {"x": eye_r_cx / W, "y": eye_r_cy / H}),
        ("eye_l_highlight_main", "左眼主高光（果冻物理）", "face", 49, 0.76, 1.0, 0.0, 4, 4, "eye_l_sclera", {"x": eye_l_cx / W, "y": eye_l_cy / H}),
        ("eye_r_lashes_lower", "右眼下睫毛（静止基线）", "face", 50, 0.73, 1.0, 0.0, 6, 2, None, {"x": eye_r_cx / W, "y": (eye_r_cy + 12) / H}),
        ("eye_l_lashes_lower", "左眼下睫毛（静止基线）", "face", 51, 0.73, 1.0, 0.0, 6, 2, None, {"x": eye_l_cx / W, "y": (eye_l_cy + 12) / H}),
        ("eye_r_lashes_upper", "右眼上睫毛（弧形眨眼）", "face", 52, 0.75, 1.0, 0.0, 8, 4, None, {"x": eye_r_cx / W, "y": (eye_r_cy - 6) / H}),
        ("eye_l_lashes_upper", "左眼上睫毛（弧形眨眼）", "face", 53, 0.75, 1.0, 0.0, 8, 4, None, {"x": eye_l_cx / W, "y": (eye_l_cy - 6) / H}),
        ("eye_r_crease", "右眼双眼皮褶皱", "face", 54, 0.74, 1.0, 0.0, 6, 2, None, {"x": eye_r_cx / W, "y": (eye_r_cy - 14) / H}),
        ("eye_l_crease", "左眼双眼皮褶皱", "face", 55, 0.74, 1.0, 0.0, 6, 2, None, {"x": eye_l_cx / W, "y": (eye_l_cy - 14) / H}),
        ("eye_r_closed", "右眼闭眼微笑弧线", "face", 56, 0.74, 1.0, 0.0, 8, 4, None, {"x": eye_r_cx / W, "y": (eye_r_cy + 5) / H}),
        ("eye_l_closed", "左眼闭眼微笑弧线", "face", 57, 0.74, 1.0, 0.0, 8, 4, None, {"x": eye_l_cx / W, "y": (eye_l_cy + 5) / H}),
        ("mouth_cavity", "张口口腔内壁（蒙版基体）", "face", 60, 0.76, 1.0, 0.0, 8, 6, None, {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H}),
        ("mouth_tongue", "舌头（口腔蒙版）", "face", 61, 0.76, 1.0, 0.0, 6, 4, "mouth_cavity", {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H}),
        ("mouth_teeth", "上排牙齿（口腔蒙版）", "face", 62, 0.76, 1.0, 0.0, 6, 2, "mouth_cavity", {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H}),
        ("mouth_lip_open", "张口唇线", "face", 63, 0.76, 1.0, 0.0, 8, 6, None, {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H}),
        ("mouth_pout", "嘟嘴 / O·U 圆唇", "face", 64, 0.77, 1.0, 0.0, 6, 6, None, {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H}),
        ("mouth_closed", "闭口微笑唇线", "face", 65, 0.76, 1.0, 0.0, 8, 4, None, {"x": mouth_pos[0] / W, "y": mouth_pos[1] / H}),
        ("brow_r", "右眉毛（画左）", "face", 68, 0.76, 1.0, 0.0, 8, 2, None, {"x": brow_r_pos[0] / W, "y": brow_r_pos[1] / H}),
        ("brow_l", "左眉毛（画右）", "face", 69, 0.76, 1.0, 0.0, 8, 2, None, {"x": brow_l_pos[0] / W, "y": brow_l_pos[1] / H}),
        ("hair_side_r", "右侧长鬓发（画左·二段物理）", "hair", 72, 0.80, 1.0, 0.88, 10, 16, None, landmarks["hairRootR"]),
        ("hair_side_l", "左侧长鬓发（画右·二段物理）", "hair", 73, 0.80, 1.0, 0.88, 10, 16, None, landmarks["hairRootL"]),
        ("front_hair", "中刘海与头顶发冠", "hair", 76, 0.88, 1.0, 0.55, 14, 12, None, landmarks["bangsRoot"]),
    ]

    print("6. Cropping & saving tightly-bounded RGBA part PNGs...")
    manifest_parts = []
    for (
        pid,
        name,
        group,
        zIndex,
        depth,
        followHead,
        physicsWeight,
        meshCols,
        meshRows,
        clipBy,
        pivot,
    ) in specs:
        rgba = all_rgba.get(pid)
        if rgba is None:
            continue
        out_png = PARTS_DIR / f"{pid}.png"
        bounds = tight_crop_and_save(rgba, out_png, pad=4)
        if bounds is None:
            print(f"   [WARN] Empty layer skipped: {pid}")
            continue
        entry = {
            "id": pid,
            "name": name,
            "role": pid,
            "group": group,
            "imageUrl": f"/presets/paladin-knight/parts/{pid}.png",
            "zIndex": zIndex,
            "visible": True,
            "opacity": 1,
            "depth": depth,
            "pivot": pivot,
            "bounds": bounds,
            "meshCols": meshCols,
            "meshRows": meshRows,
            "physicsWeight": physicsWeight,
            "followHead": followHead,
            "fullCanvas": False,
            "source": "preset",
        }
        if clipBy:
            entry["clipBy"] = clipBy
        manifest_parts.append(entry)
        print(f"   saved {pid:22s} bounds=({bounds['x']},{bounds['y']},{bounds['w']}x{bounds['h']})")

    rig = {
        "id": "preset-paladin-knight",
        "name": "紫髮聖騎士（ChatGPT 實戰拆件）",
        "version": "1.0.0-chatgpt-live2d",
        "sourceImageUrl": "/presets/paladin-knight/source.png",
        "width": W,
        "height": H,
        "createdWith": "preset",
        "createdAt": 1796902800000,
        "modelNote": f"基於參考圖透過 ChatGPT 生成標準立繪與遮擋補全層，自動精拆 {len(manifest_parts)} 層獨立 RGBA 部件（完整後長髮 / 雙臂獨立擺動 / 獨立上下睫毛 / 互斥口型）",
        "landmarks": landmarks,
        "parts": manifest_parts,
    }
    with open(OUT_DIR / "rig.json", "w", encoding="utf-8") as f:
        json.dump(rig, f, ensure_ascii=False, indent=2)

    # Also build shareable runtime .zip bundle matching rigArchive.ts schema ("nanolive2d/v1")
    zip_path = OUT_DIR / "paladin_knight_nanolive2d.zip"
    zip_parts = []
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in manifest_parts:
            fname = f"{p['zIndex']:02d}_{p['id']}.png"
            zf.write(PARTS_DIR / f"{p['id']}.png", f"parts/{fname}")
            zp = dict(p)
            zp["imageUrl"] = f"parts/{fname}"
            zip_parts.append(zp)
        zf.write(OUT_DIR / "source.png", "source.png")
        zip_manifest = {
            "schema": "nanolive2d/v1",
            "id": rig["id"],
            "name": rig["name"],
            "version": rig["version"],
            "width": W,
            "height": H,
            "createdWith": "preset",
            "createdAt": rig["createdAt"],
            "modelNote": rig["modelNote"],
            "landmarks": landmarks,
            "parts": zip_parts,
        }
        zf.writestr("rig.model.json", json.dumps(zip_manifest, ensure_ascii=False, indent=2))
    print(f"7. Wrote rig.json ({len(manifest_parts)} parts) and {zip_path}")

    # Build visual verification composite: [Original] | [Reconstructed Normal] | [Reconstructed Happy/Closed+Open]
    normal_skip = {"eye_r_closed", "eye_l_closed", "mouth_cavity", "mouth_tongue", "mouth_teeth", "mouth_lip_open", "mouth_pout"}
    happy_skip = {
        "eye_r_sclera", "eye_l_sclera", "eye_r_iris", "eye_l_iris",
        "eye_r_highlight_main", "eye_l_highlight_main", "eye_r_highlight_sub", "eye_l_highlight_sub",
        "eye_r_lashes_upper", "eye_l_lashes_upper", "eye_r_lashes_lower", "eye_l_lashes_lower",
        "mouth_closed", "mouth_pout",
    }

    def render_state(skip_set):
        lst = []
        for p in manifest_parts:
            if p["id"] in skip_set:
                continue
            clip_arr = all_rgba.get(p.get("clipBy", "")) if p.get("clipBy") else None
            lst.append((p["zIndex"], all_rgba[p["id"]], clip_arr))
        return composite_layers(lst)

    comp_normal = render_state(normal_skip)
    comp_happy = render_state(happy_skip)
    orig_u8 = np.clip(raw_src, 0, 255).astype(np.uint8)

    grid = np.concatenate([orig_u8, comp_normal, comp_happy], axis=1)
    Image.fromarray(grid).resize((W * 3 // 2, H // 2), Image.LANCZOS).save("/tmp/paladin_verify_grid.png")

    # Zoomed face comparison: [Orig Face] | [Reconstructed Normal Face] | [Reconstructed Happy Face]
    face_box = (310, 140, 560, 360)
    fgrid = np.concatenate(
        [
            orig_u8[face_box[1] : face_box[3], face_box[0] : face_box[2]],
            comp_normal[face_box[1] : face_box[3], face_box[0] : face_box[2]],
            comp_happy[face_box[1] : face_box[3], face_box[0] : face_box[2]],
        ],
        axis=1,
    )
    Image.fromarray(fgrid).resize((750 * 2, 220 * 2), Image.NEAREST).save("/tmp/paladin_face_verify.png")
    print("8. Saved verification images: /tmp/paladin_verify_grid.png & /tmp/paladin_face_verify.png")


if __name__ == "__main__":
    main()
