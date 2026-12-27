"""ingest.py <sessionDir> <fileId> <fileName>: writes pages/<fileId>.json + page images.

Page: {file, page, text, images: ["pages/..."]}. Libraries are imported lazily so
plain text works with any python3.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

MAX_SIDE = 2000
MODEL_SIDE = 1400  # the copy sent to Claude, to spend fewer tokens
MAX_PNG = 1_500_000  # bigger renders become JPEG to keep requests small
TEXT_PAGE = 3000


def save_pixmap(pix, out, name):
    import pymupdf

    small = pix
    if max(pix.width, pix.height) > MODEL_SIDE:
        k = MODEL_SIDE / max(pix.width, pix.height)
        small = pymupdf.Pixmap(pix, round(pix.width * k), round(pix.height * k), None)
    (out / "model").mkdir(exist_ok=True)
    (out / "model" / f"{name}.jpg").write_bytes(small.tobytes("jpg", jpg_quality=80))
    data, ext = pix.tobytes("png"), "png"
    if len(data) > MAX_PNG:
        data, ext = pix.tobytes("jpg", jpg_quality=85), "jpg"
    (out / f"{name}.{ext}").write_bytes(data)
    return f"pages/{name}.{ext}"


def save_image(blob, out, name):
    """Any raster image -> png/jpg no larger than MAX_SIDE. None if unreadable."""
    import pymupdf

    try:
        doc = pymupdf.open(stream=blob)
        page = doc[0]
        side = max(page.rect.width, page.rect.height)
        # an image document's page is in points; render at native pixels, capped
        info = page.get_image_info()
        native = max((max(i["width"], i["height"]) for i in info), default=side)
        zoom = min(native, MAX_SIDE) / side
        return save_pixmap(page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False), out, name)
    except Exception:
        return None


def pdf(src, out, fid):
    import pymupdf

    with pymupdf.open(src) as doc:
        if doc.needs_pass:
            raise ValueError("this PDF is password protected")
        for i, page in enumerate(doc, 1):
            zoom = MAX_SIDE / max(page.rect.width, page.rect.height)
            pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
            yield page.get_text().strip(), [save_pixmap(pix, out, f"{fid}-{i}")]


def shapes(group_shapes, lines, pictures, names, depth=0):
    """Native shapes as text: kind, position (% of slide), group, connectors."""
    from pptx.enum.shapes import MSO_SHAPE_TYPE
    from pptx.shapes.connector import Connector

    pad = "  " * depth
    for sh in group_shapes:
        sw, sh_h = names["size"]
        pos = ""
        if sh.left is not None and sh.width is not None and not depth:
            pos = f" at x={sh.left * 100 // sw}% y={sh.top * 100 // sh_h}% w={sh.width * 100 // sw}% h={sh.height * 100 // sh_h}%"
        text = sh.text_frame.text.strip() if sh.has_text_frame else ""
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            lines.append(f"{pad}[group{pos}]")
            shapes(sh.shapes, lines, pictures, names, depth + 1)
        elif isinstance(sh, Connector):
            ends = {}
            for tag, key in (("stCxn", "from"), ("endCxn", "to")):
                found = sh._element.xpath(f".//a:{tag}")
                ends[key] = f"#{found[0].get('id')}" if found else "?"
            lines.append(f"{pad}[connector from {ends['from']} to {ends['to']}{pos}] {text}".rstrip())
        elif getattr(sh, "has_table", False) and sh.has_table:
            lines.append(f"{pad}[table{pos}]")
            lines += [pad + " | ".join(c.text.strip() for c in row.cells) for row in sh.table.rows]
        elif getattr(sh, "has_chart", False) and sh.has_chart:
            lines.append(f"{pad}[chart{pos}]")
            try:
                plot = sh.chart.plots[0]
                lines.append(f"{pad}categories: {list(plot.categories)}")
                lines += [f"{pad}{s.name}: {list(s.values)}" for s in plot.series]
            except Exception:
                lines.append(f"{pad}(chart data unreadable)")
        else:
            blob = None
            try:
                blob = sh.image.blob  # pictures and filled picture placeholders
            except Exception:
                pass
            if blob:
                pictures.append(blob)
                lines.append(f"{pad}[picture{pos}]")
            elif text:
                kind = "shape"
                try:
                    kind = str(sh.auto_shape_type).split()[0].lower()
                except Exception:
                    if sh.is_placeholder:
                        kind = "placeholder"
                lines.append(f"{pad}[{kind} #{sh.shape_id}{pos}] {text}")
            else:
                try:
                    lines.append(f"{pad}[{str(sh.auto_shape_type).split()[0].lower()} #{sh.shape_id}{pos}]")
                except Exception:
                    pass


def pptx(src, out, fid):
    from pptx import Presentation

    prs = Presentation(src)
    names = {"size": (prs.slide_width, prs.slide_height)}
    for i, slide in enumerate(prs.slides, 1):
        lines, pictures = [], []
        shapes(slide.shapes, lines, pictures, names)
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame
            if notes and notes.text.strip():
                lines.append(f"[speaker notes] {notes.text.strip()}")
        images = []
        for n, blob in enumerate(pictures, 1):
            path = save_image(blob, out, f"{fid}-{i}-{n}")
            if path:
                images.append(path)
            else:
                lines.append("[picture in an unsupported format, not readable]")
        yield "\n".join(lines), images


def docx(src, out, fid):
    from docx import Document
    from docx.oxml.ns import qn
    from docx.table import Table

    doc = Document(src)
    text, images, size, page, count = [], [], 0, 1, 0
    # DOCX has no pages: cut into pseudo-pages of about TEXT_PAGE characters
    # text boxes are stored twice (mc:Fallback repeats mc:Choice)
    fallback = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Fallback"
    for el in list(doc.element.body.iter(fallback)):
        el.getparent().remove(el)
    for block in doc.element.body.iterchildren():
        if block.tag == qn("w:tbl"):
            rows = []
            for r in Table(block, doc).rows:
                cells = {c._tc: c.text.strip() for c in r.cells}  # merged cells repeat
                rows.append(" | ".join(cells.values()))
            line = "\n".join(rows)
        else:
            line = "".join(t.text or "" for t in block.iter(qn("w:t"))).strip()
        for blip in block.iter(qn("a:blip")):
            part = doc.part.related_parts.get(blip.get(qn("r:embed")))
            if part is None:
                continue
            count += 1
            path = save_image(part.blob, out, f"{fid}-{page}-{count}")
            if path:
                images.append(path)
            line += "\n[picture here]" if path else "\n[picture in an unsupported format, not readable]"
        if line:
            text.append(line)
            size += len(line)
        if size >= TEXT_PAGE or len(images) >= 4:
            yield "\n".join(text), images
            text, images, size, page = [], [], 0, page + 1
    if text or images:
        yield "\n".join(text), images


def plain(src, out, fid):
    text = Path(src).read_bytes().decode("utf-8-sig", errors="replace").strip()
    while text:
        cut = len(text)
        if cut > TEXT_PAGE:
            cut = text.rfind("\n", 0, TEXT_PAGE)  # whole lines, so a question label is never split
            cut = cut if cut > TEXT_PAGE // 2 else text.rfind(" ", 0, TEXT_PAGE)
            cut = cut if cut > TEXT_PAGE // 2 else TEXT_PAGE
        yield text[:cut].strip(), []
        text = text[cut:].strip()


def image(src, out, fid):
    if src.suffix.lower() == ".heic":
        with tempfile.TemporaryDirectory() as tmp:
            jpg = os.path.join(tmp, "a.jpg")
            subprocess.run(["sips", "-s", "format", "jpeg", str(src), "--out", jpg], check=True, stdout=subprocess.DEVNULL)
            path = save_image(Path(jpg).read_bytes(), out, f"{fid}-1")
    else:
        path = save_image(src.read_bytes(), out, f"{fid}-1")
    if not path:
        raise ValueError("this picture could not be opened")
    yield "", [path]


HANDLERS = {".pdf": pdf, ".pptx": pptx, ".docx": docx, ".txt": plain, ".md": plain}


OCR = Path(__file__).with_name("ocr")


def ocr(paths):
    """Apple Vision, on-device. Lines per image; empty when it cannot run (not a Mac)."""
    try:
        src = OCR.with_suffix(".swift")
        if not OCR.exists() or OCR.stat().st_mtime < src.stat().st_mtime:
            subprocess.run(["swiftc", "-O", str(src), "-o", str(OCR)], check=True, capture_output=True)
        out = subprocess.run([str(OCR), *map(str, paths)], check=True, capture_output=True, text=True).stdout
        return [json.loads(line)["lines"] for line in out.splitlines()]
    except Exception as e:
        print(f"ocr unavailable: {e}", file=sys.stderr)
        return [[] for _ in paths]


def norm(line):
    return re.sub(r"\d+", "#", " ".join(line.lower().split()))


def read_pictures(pages, session):
    """Scanned or thin pages get their text from Vision; the text layer is kept."""
    todo = [p for p in pages if p["images"] and len(p["text"]) < 600]
    paths = [session / i for p in todo for i in p["images"]]
    found = iter(ocr(paths) if paths else [])
    for p in todo:
        seen = {norm(x) for x in p["text"].splitlines()}
        extra = [x for _ in p["images"] for x in next(found, []) if norm(x) not in seen]
        p["text"] = "\n".join(filter(None, [p["text"], *extra]))


def clean(pages):
    """Drop headers, footers and copyright lines that repeat, and mark repeated slides."""
    count = Counter(n for p in pages for n in {norm(x) for x in p["text"].splitlines()})
    often = max(4, len(pages) * 0.4)
    seen = set()
    for p in pages:
        p["text"] = "\n".join(
            x for x in p["text"].splitlines() if count[norm(x)] < often and "copyright" not in x.lower() and "©" not in x
        ).strip()
        key = " ".join(p["text"].lower().split())
        if len(key) > 40 and key in seen:
            p["duplicate"] = True
        seen.add(key)


def sheets(pages, session, fid):
    """Every page as Claude sees it, four to a sheet. Repeated slides and repeated pictures (logos) once."""
    import pymupdf

    todo, seen = [], set()
    for p in pages:
        for path in [] if p.get("duplicate") else p["images"]:
            blob = (session / path).read_bytes()
            if blob not in seen:
                seen.add(blob)
                todo.append((p, path))
    (session / "pages/model").mkdir(exist_ok=True)
    for n in range(0, len(todo), 4):
        group = todo[n : n + 4]
        first = pymupdf.Pixmap(str(session / group[0][1]))
        # about 1.6 megapixels a sheet: small print stays readable without many tokens
        shape = min(2, max(0.5, first.height / first.width))
        w = round((400_000 / shape) ** 0.5)
        h = round(w * shape)
        doc = pymupdf.open()
        sheet = doc.new_page(width=w * 2, height=(h + 20) * ((len(group) + 1) // 2))
        name = f"pages/model/{fid}-sheet{n // 4 + 1}.jpg"
        for k, (p, path) in enumerate(group):
            x, y = (k % 2) * w, (k // 2) * (h + 20)
            sheet.insert_text((x + 6, y + 15), f"page {p['page']}", fontsize=14)
            sheet.insert_image(pymupdf.Rect(x + 2, y + 20, x + w - 2, y + 18 + h), filename=str(session / path))
            if name not in p.setdefault("sheets", []):
                p["sheets"].append(name)
        (session / name).write_bytes(sheet.get_pixmap().tobytes("jpg", jpg_quality=75))


def main():
    session, fid, name = sys.argv[1:4]
    src = Path(session) / "files" / name
    out = Path(session) / "pages"
    out.mkdir(parents=True, exist_ok=True)
    handler = HANDLERS.get(src.suffix.lower(), image)
    pages = [
        {"file": name, "page": i, "text": text, "images": images}
        for i, (text, images) in enumerate(handler(src, out, fid), 1)
    ]
    if not any(p["text"] or p["images"] for p in pages):
        raise ValueError("nothing readable in this file")
    read_pictures(pages, Path(session))
    clean(pages)
    sheets(pages, Path(session), fid)
    tmp = out / f"{fid}.json.tmp"
    tmp.write_text(json.dumps(pages, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, out / f"{fid}.json")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"{type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(1)
