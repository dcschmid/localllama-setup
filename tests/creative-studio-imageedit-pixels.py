#!/usr/bin/env python3
"""Measures a real editing run again, independently of the studio's own checks.

    python3 tests/creative-studio-imageedit-pixels.py output/image-editing-acceptance/A

Reads ``input-*``, ``original-stored.png``, ``result.png`` and (if there was a marked area) ``mask.png`` from the directory and writes
``pixel-report.json``. It uses only Pillow and NumPy and none of the studio's code, so a mistake in the studio's checks cannot hide here.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def lab(rgb):
    c = rgb / 255.0
    linear = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    xyz = linear @ np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]]).T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def main(directory):
    folder = Path(directory)
    source = next(folder.glob("input-*"))
    original = np.asarray(Image.open(folder / "original-stored.png").convert("RGB"))
    result_image = Image.open(folder / "result.png")
    result = np.asarray(result_image.convert("RGB"))
    report = {"input": source.name, "original_size": list(original.shape[1::-1]), "result_size": list(result.shape[1::-1]),
              "result_mode": result_image.mode,
              "stored_original_equals_input": bool(np.array_equal(np.asarray(Image.open(source).convert("RGB")), original))}
    if original.shape != result.shape:
        report["same_resolution_as_original"] = False
        report["note"] = "the result has another size than the original (a model result at the working size); pixels are not comparable one to one"
        # Compare at the result's size so the changed share is still stated.
        scaled = np.asarray(Image.fromarray(original).resize(result.shape[1::-1], Image.Resampling.LANCZOS))
        differs = np.abs(scaled.astype(int) - result.astype(int)).max(axis=-1) > 24
        report["share_of_picture_changed_clearly"] = round(float(differs.mean()), 4)
    else:
        report["same_resolution_as_original"] = True
        differs = (original != result).any(axis=-1)
        report["pixels_changed"] = int(differs.sum())
        report["share_of_picture_changed"] = round(float(differs.mean()), 4)
        mask_path = folder / "mask.png"
        if mask_path.exists():
            marked = np.asarray(Image.open(mask_path).convert("L")) >= 128
            report["marked_pixels"] = int(marked.sum())
            report["marked_share"] = round(float(marked.mean()), 4)
            report["pixels_outside_mask"] = int((~marked).sum())
            report["pixels_outside_mask_that_differ"] = int((differs & ~marked).sum())
            report["identical_outside_the_mask"] = bool(not (differs & ~marked).any())
            ring = np.asarray(Image.fromarray((marked * 255).astype(np.uint8)).filter(__import__("PIL.ImageFilter", fromlist=["x"]).MaxFilter(21))) >= 128
            near = ring & ~marked
            report["differing_within_10px_outside_the_mask"] = int((differs & near).sum())
            clear = (np.abs(original.astype(int) - result.astype(int)).max(axis=-1) > 12) & marked
            report["share_of_marked_area_changed_clearly"] = round(float(clear.sum()) / max(1, int(marked.sum())), 4)
            if clear.sum() > 50:
                before, after = lab(original[clear].astype(float)), lab(result[clear].astype(float))
                hue = lambda values: float(np.degrees(np.arctan2(values[:, 2].mean(), values[:, 1].mean())) % 360)    # noqa: E731
                report["hue_degrees_before_after"] = [round(hue(before), 1), round(hue(after), 1)]
                report["mean_chroma_before_after"] = [round(float(np.hypot(before[:, 1], before[:, 2]).mean()), 1), round(float(np.hypot(after[:, 1], after[:, 2]).mean()), 1)]
                ranks = lambda values: values.argsort().argsort().astype(float)                              # noqa: E731
                report["lightness_order_kept_spearman"] = round(float(np.corrcoef(ranks(before[:, 0]), ranks(after[:, 0]))[0, 1]), 3)
                report["mean_lightness_before_after"] = [round(float(before[:, 0].mean()), 1), round(float(after[:, 0].mean()), 1)]
            if result_image.mode == "RGBA":
                alpha = np.asarray(result_image)[..., 3]
                report["alpha_outside_mask_max"] = int(alpha[~marked].max()) if (~marked).any() else 0
    (folder / "pixel-report.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
    return 0 if report.get("identical_outside_the_mask", True) and report["stored_original_equals_input"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
