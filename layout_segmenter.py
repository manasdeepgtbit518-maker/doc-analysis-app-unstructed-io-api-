#!/usr/bin/env python3
"""
PDF Layout Segmentation Tool
==============================
Uses LayoutParser data model + OpenCV-based detection to segment PDF pages
into labelled regions (text blocks, figures, tables, headers) and crop them.

Usage:
    python layout_segmenter.py input.pdf [--dpi 200] [--output-dir ./output] [--min-area 1000]

Output:
    output/
      page_01/
        page_01_annotated.png      # Full page with coloured bounding boxes
        page_01_Text_0.png         # Cropped region
        page_01_Figure_0.png
        ...
      page_02/
        ...
      layout_summary.json          # Machine-readable layout metadata
"""

import argparse
import json
import sys
import os
from pathlib import Path
from dataclasses import dataclass, field
from typing import List, Tuple, Optional

import cv2
import numpy as np
import fitz  # PyMuPDF
from PIL import Image
import layoutparser as lp


# ── Colour palette per region type ───────────────────────────────────────────
REGION_COLORS = {
    "Header":  (220,  20,  60),   # crimson
    "Footer":  (255, 140,   0),   # dark orange
    "Title":   (138,  43, 226),   # blue violet
    "Text":    ( 30, 144, 255),   # dodger blue
    "Figure":  ( 34, 139,  34),   # forest green
    "Table":   (255, 215,   0),   # gold
    "Caption": (255, 105, 180),   # hot pink
    "Other":   (128, 128, 128),   # grey
}


# ── PDF → PIL image ───────────────────────────────────────────────────────────
def pdf_page_to_image(page: fitz.Page, dpi: int = 200) -> np.ndarray:
    """Render a PDF page to a numpy BGR image via PyMuPDF."""
    mat = fitz.Matrix(dpi / 72, dpi / 72)
    pix = page.get_pixmap(matrix=mat, colorspace=fitz.csRGB)
    img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)
    return cv2.cvtColor(img, cv2.COLOR_RGB2BGR)


# ── Heuristic layout detector ─────────────────────────────────────────────────
class HeuristicLayoutDetector:
    """
    Detects layout regions using image processing heuristics:
      1. Connected-component analysis to find text/content blobs.
      2. Row/column clustering to group blobs into logical blocks.
      3. Page-position heuristics to classify blocks as Header / Footer /
         Title / Text / Figure / Table / Caption.

    Returns a layoutparser.Layout (list of TextBlock).
    """

    def __init__(self, min_area: int = 800, padding: int = 4):
        self.min_area = min_area
        self.padding  = padding

    # ── internal helpers ──────────────────────────────────────────────────────

    def _preprocess(self, bgr: np.ndarray) -> np.ndarray:
        gray  = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        blur  = cv2.GaussianBlur(gray, (3, 3), 0)
        _, bw = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        return bw

    def _dilate(self, bw: np.ndarray, kw: int, kh: int) -> np.ndarray:
        kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (kw, kh))
        return cv2.dilate(bw, kernel, iterations=1)

    def _merge_nearby_blobs(self, bgr: np.ndarray) -> List[Tuple[int,int,int,int]]:
        """Return (x, y, w, h) bounding boxes for merged content blobs."""
        h, w = bgr.shape[:2]
        bw = self._preprocess(bgr)

        # First pass: wide horizontal dilation merges words into lines
        line_mask  = self._dilate(bw, max(20, w // 60), 3)
        # Second pass: vertical dilation merges lines into paragraphs
        block_mask = self._dilate(line_mask, 5, max(15, h // 80))

        cnts, _ = cv2.findContours(block_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = []
        for c in cnts:
            x, y, cw, ch = cv2.boundingRect(c)
            if cw * ch >= self.min_area:
                # add small padding
                p = self.padding
                x1 = max(0, x - p);  y1 = max(0, y - p)
                x2 = min(w, x + cw + p); y2 = min(h, y + ch + p)
                boxes.append((x1, y1, x2 - x1, y2 - y1))
        # Sort top-to-bottom, left-to-right
        boxes.sort(key=lambda b: (b[1], b[0]))
        return boxes

    def _text_density(self, crop_gray: np.ndarray) -> float:
        """Fraction of dark (ink) pixels in a greyscale crop."""
        _, bw = cv2.threshold(crop_gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        return float(np.sum(bw > 0)) / max(bw.size, 1)

    def _classify(self, x: int, y: int, w: int, h: int,
                  img_w: int, img_h: int,
                  crop_gray: np.ndarray) -> str:
        """
        Classify a bounding box using position + ink-density heuristics.

        Empirical measurements showed the correct discriminator is text_density
        (fraction of dark pixels), NOT mean intensity:
          Text paragraphs : density ~0.10-0.15  (dense fine dark pixels)
          Figures/images  : density ~0.02-0.06  (sparse ink or solid colour blocks)
          Tables          : density ~0.06-0.12  (grid lines + white cells)
          Dark headers    : density ~0.80+       (white text on dark background)
        Mean intensity fails because both text AND figure regions have mostly-white
        backgrounds with similar averages (~225-230).
        """
        rel_y_top = y / img_h
        rel_y_bot = (y + h) / img_h
        rel_w     = w / img_w
        aspect    = w / max(h, 1)
        area_pct  = (w * h) / (img_w * img_h)
        rel_h     = h / img_h
        density   = self._text_density(crop_gray)

        # Header: top strip of the page
        if rel_y_top < 0.08 and rel_y_bot < 0.20:
            return "Header"

        # Footer: bottom strip
        if rel_y_top > 0.88:
            return "Footer"

        # Title: near top, wide, single-line height, has text ink
        if rel_y_top < 0.30 and rel_w > 0.35 and rel_h < 0.08 and aspect > 3 and density > 0.05:
            return "Title"

        # Figure: LOW ink density + substantial area + not a thin strip
        # Text columns are 0.10-0.15; figures and image placeholders are < 0.07
        if density < 0.07 and area_pct > 0.03 and aspect < 6 and rel_h > 0.08:
            return "Figure"

        # Table: wide, mid-height, moderate density (grid + white cells)
        if rel_w > 0.50 and 0.05 < rel_h < 0.40 and 0.05 < density < 0.18 and aspect > 2:
            return "Table"

        # Caption: very short line, moderate density
        if rel_h < 0.04 and rel_w < 0.80 and density > 0.05:
            return "Caption"

        return "Text"

    # ── public API ────────────────────────────────────────────────────────────

    def detect(self, bgr: np.ndarray) -> lp.Layout:
        img_h, img_w = bgr.shape[:2]
        boxes = self._merge_nearby_blobs(bgr)

        type_counters: dict[str, int] = {}
        blocks: List[lp.TextBlock] = []

        for (x, y, w, h) in boxes:
            crop = bgr[y:y+h, x:x+w]
            crop_gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)

            label = self._classify(x, y, w, h, img_w, img_h, crop_gray)
            idx   = type_counters.get(label, 0)
            type_counters[label] = idx + 1

            rect  = lp.Rectangle(x, y, x + w, y + h)
            block = lp.TextBlock(rect, type=label, id=f"{label}_{idx}")
            blocks.append(block)

        return lp.Layout(blocks)


# ── Annotated image renderer ──────────────────────────────────────────────────
def draw_layout(bgr: np.ndarray, layout: lp.Layout) -> np.ndarray:
    """Draw coloured bounding boxes + labels onto a copy of the image."""
    out = bgr.copy()
    for block in layout:
        x1, y1, x2, y2 = map(int, block.coordinates)
        color = REGION_COLORS.get(block.type, REGION_COLORS["Other"])
        # Semi-transparent fill
        overlay = out.copy()
        cv2.rectangle(overlay, (x1, y1), (x2, y2), color, -1)
        cv2.addWeighted(overlay, 0.12, out, 0.88, 0, out)
        # Border
        cv2.rectangle(out, (x1, y1), (x2, y2), color, 2)
        # Label background
        label = block.id or block.type
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.55, 1)
        cv2.rectangle(out, (x1, y1 - th - 6), (x1 + tw + 6, y1), color, -1)
        cv2.putText(out, label, (x1 + 3, y1 - 4),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
    return out


# ── Cropper ───────────────────────────────────────────────────────────────────
def crop_block(bgr: np.ndarray, block: lp.TextBlock) -> np.ndarray:
    x1, y1, x2, y2 = map(int, block.coordinates)
    h, w = bgr.shape[:2]
    x1 = max(0, x1); y1 = max(0, y1)
    x2 = min(w, x2); y2 = min(h, y2)
    return bgr[y1:y2, x1:x2]


# ── Main pipeline ─────────────────────────────────────────────────────────────
def process_pdf(pdf_path: str,
                output_dir: str = "./output",
                dpi: int = 200,
                min_area: int = 800) -> dict:
    """
    Full pipeline: PDF → page images → layout detection → annotated image + crops.

    Returns a dict with per-page layout metadata (serialisable to JSON).
    """
    pdf_path = Path(pdf_path)
    if not pdf_path.exists():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    detector = HeuristicLayoutDetector(min_area=min_area)
    doc      = fitz.open(str(pdf_path))
    summary  = {"pdf": str(pdf_path), "dpi": dpi, "pages": []}

    print(f"\n📄  {pdf_path.name}  —  {len(doc)} page(s)  @{dpi} DPI\n")

    for page_num in range(len(doc)):
        page = doc[page_num]
        label = f"page_{page_num + 1:02d}"

        print(f"  [{label}] rendering … ", end="", flush=True)
        bgr = pdf_page_to_image(page, dpi=dpi)

        print("detecting … ", end="", flush=True)
        layout = detector.detect(bgr)

        # Save annotated page
        page_dir = output_dir / label
        page_dir.mkdir(parents=True, exist_ok=True)

        annotated = draw_layout(bgr, layout)
        ann_path  = page_dir / f"{label}_annotated.png"
        cv2.imwrite(str(ann_path), annotated)

        # Save individual crops
        page_meta = {"page": page_num + 1, "regions": []}
        for block in layout:
            crop = crop_block(bgr, block)
            if crop.size == 0:
                continue
            crop_name = f"{label}_{block.id}.png"
            crop_path = page_dir / crop_name
            cv2.imwrite(str(crop_path), crop)

            x1, y1, x2, y2 = map(int, block.coordinates)
            page_meta["regions"].append({
                "id":    block.id,
                "type":  block.type,
                "bbox":  [x1, y1, x2, y2],
                "width": x2 - x1,
                "height": y2 - y1,
                "file":  str(crop_path.relative_to(output_dir)),
            })

        summary["pages"].append(page_meta)
        n = len(layout)
        print(f"found {n} region(s)  ✓")
        for b in layout:
            x1, y1, x2, y2 = map(int, b.coordinates)
            print(f"         {b.id:<20}  [{x1},{y1} → {x2},{y2}]")

    num_pages = len(doc)
    doc.close()

    # Write JSON summary
    json_path = output_dir / "layout_summary.json"
    with open(json_path, "w") as f:
        json.dump(summary, f, indent=2)

    total_regions = sum(len(p["regions"]) for p in summary["pages"])
    print(f"\n✅  Done!  {total_regions} regions across {num_pages} page(s).")
    print(f"   Output  → {output_dir.resolve()}")
    print(f"   Summary → {json_path.resolve()}\n")

    return summary


# ── CLI ───────────────────────────────────────────────────────────────────────
def main():
    parser = argparse.ArgumentParser(
        description="PDF Layout Segmentation — crops each detected region to its own image."
    )
    parser.add_argument("pdf",          help="Input PDF file")
    parser.add_argument("--dpi",        type=int, default=200,
                        help="Rendering DPI (default: 200; higher = slower but better)")
    parser.add_argument("--output-dir", default="./output",
                        help="Root output directory (default: ./output)")
    parser.add_argument("--min-area",   type=int, default=800,
                        help="Minimum pixel area to keep a detected region (default: 800)")
    args = parser.parse_args()

    process_pdf(
        pdf_path   = args.pdf,
        output_dir = args.output_dir,
        dpi        = args.dpi,
        min_area   = args.min_area,
    )


if __name__ == "__main__":
    main()