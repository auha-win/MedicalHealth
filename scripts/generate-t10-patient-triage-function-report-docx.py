#!/usr/bin/env python3
"""Render the T10 patient/triage functional-test Markdown report into a DOCX.

The Markdown file remains the single source of truth for wording and test data.
This converter handles the subset of Markdown used by the report: headings,
paragraphs, bullet/numbered lists, blockquotes, fenced code blocks and pipe
tables. It applies A4 portrait layout, a repeated table header row, compact
case-table typography and page numbers in the footer.
"""
from __future__ import annotations

import argparse
import re
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCE = ROOT / "docs/deliverables/T10-患者与AI导诊-功能测试报告.md"
DEFAULT_OUTPUT = ROOT / "docs/deliverables/T10-患者与AI导诊-功能测试报告.docx"

BODY_FONT = "宋体"
HEADING_FONT = "微软雅黑"
MONO_FONT = "Consolas"
TITLE_COLOR = RGBColor(0x1F, 0x38, 0x64)
HEADING_COLOR = RGBColor(0x1F, 0x38, 0x64)
SUBTITLE_COLOR = RGBColor(0x2E, 0x53, 0x95)
MUTED_COLOR = RGBColor(0x59, 0x59, 0x59)


def set_run_font(run, name: str, size: float | None = None, bold: bool | None = None,
                 color: RGBColor | None = None) -> None:
    run.font.name = name
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color is not None:
        run.font.color.rgb = color


def set_style_font(style, name: str, size: float, bold: bool = False,
                   color: RGBColor | None = None) -> None:
    style.font.name = name
    style.font.size = Pt(size)
    style.font.bold = bold
    if color is not None:
        style.font.color.rgb = color
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)
    rfonts.set(qn("w:eastAsia"), name)


def shade_cell(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shading = tc_pr.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        tc_pr.append(shading)
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:color"), "auto")
    shading.set(qn("w:fill"), fill)


def add_page_field(paragraph, instruction: str) -> None:
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), instruction)
    run = OxmlElement("w:r")
    text = OxmlElement("w:t")
    text.text = "1"
    run.append(text)
    field.append(run)
    paragraph._p.append(field)


def add_bottom_border(paragraph, color: str = "8EA9DB") -> None:
    p_pr = paragraph._p.get_or_add_pPr()
    borders = p_pr.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        p_pr.append(borders)
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), color)
    borders.append(bottom)


INLINE_RE = re.compile(r"(\*\*.+?\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))")
IMAGE_RE = re.compile(r"^!\[([^\]]*)\]\(([^)]+)\)$")


def add_inline(paragraph, text: str, *, size: float, color: RGBColor | None = None,
               bold: bool = False, font: str = BODY_FONT) -> None:
    """Append Markdown inline text (bold, code spans, links) to a paragraph."""
    for token in INLINE_RE.split(text):
        if not token:
            continue
        if token.startswith("**") and token.endswith("**") and len(token) > 4:
            run = paragraph.add_run(token[2:-2])
            set_run_font(run, font, size, True, color)
        elif token.startswith("`") and token.endswith("`") and len(token) > 2:
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, MONO_FONT, max(7.0, size - 0.6), bold, RGBColor(0x1F, 0x4E, 0x79))
        elif token.startswith("[") and "](" in token and token.endswith(")"):
            label = token[1:token.index("](")]
            label_is_code = label.startswith("`") and label.endswith("`") and len(label) > 2
            if label_is_code:
                label = label[1:-1]
            label = label.replace("**", "")
            run = paragraph.add_run(label)
            set_run_font(run, MONO_FONT if label_is_code else font,
                         max(7.0, size - 0.6) if label_is_code else size, bold,
                         color or RGBColor(0x1F, 0x4E, 0x79))
            run.font.underline = True
        else:
            run = paragraph.add_run(token)
            set_run_font(run, font, size, bold, color)


def configure_document(header_label: str = "T10 集成测试报告 · 功能测试部分") -> Document:
    document = Document()
    section = document.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.left_margin = Cm(1.6)
    section.right_margin = Cm(1.6)
    section.top_margin = Cm(1.8)
    section.bottom_margin = Cm(1.7)

    normal = document.styles["Normal"]
    set_style_font(normal, BODY_FONT, 10.5)
    normal.paragraph_format.line_spacing = 1.25
    normal.paragraph_format.space_after = Pt(4)

    for name, size in (("Heading 1", 15.0), ("Heading 2", 12.5)):
        style = document.styles[name]
        set_style_font(style, HEADING_FONT, size, True, HEADING_COLOR)
        style.paragraph_format.space_before = Pt(12)
        style.paragraph_format.space_after = Pt(6)
        style.paragraph_format.keep_with_next = True

    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = header.add_run(header_label)
    set_run_font(run, HEADING_FONT, 8.5, False, MUTED_COLOR)
    add_bottom_border(header)

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = footer.add_run("第 ")
    set_run_font(run, BODY_FONT, 8.5, False, MUTED_COLOR)
    add_page_field(footer, "PAGE")
    run = footer.add_run(" 页 / 共 ")
    set_run_font(run, BODY_FONT, 8.5, False, MUTED_COLOR)
    add_page_field(footer, "NUMPAGES")
    run = footer.add_run(" 页")
    set_run_font(run, BODY_FONT, 8.5, False, MUTED_COLOR)

    document.core_properties.title = "T10 集成测试报告（功能测试部分）：患者相关服务 + AI 导诊"
    document.core_properties.subject = "患者相关服务与 T4-1 AI 导诊功能集成测试"
    document.core_properties.author = "CloudClinic 项目组"
    document.core_properties.keywords = "T10, 集成测试, 功能测试, 患者服务, AI导诊"
    return document


def table_widths(header: list[str], count: int) -> list[float]:
    normalized = [cell.replace(" ", "") for cell in header]
    first = normalized[0] if normalized else ""
    if count == 2:
        return [3.2, 14.4]
    if count == 3:
        return [4.4, 9.7, 3.5]
    if count == 5:
        if normalized[:2] == ["编号", "级别"]:
            return [1.2, 1.2, 5.8, 4.5, 4.9]
        if first == "接口":
            # performance report threshold table: interface, P95, gate, error rate, verdict
            return [4.7, 2.1, 5.3, 1.7, 3.8]
        if "接口" in first:
            # performance report endpoint table: interface, requests, failures, TPS, latency
            return [5.2, 2.0, 1.5, 2.0, 6.9]
        if first == "阶梯":
            return [2.5, 2.2, 1.7, 2.2, 9.0]
        return [1.5, 2.5, 4.6, 4.0, 5.0]
    if count == 6:
        if first == "场景":
            return [5.0, 3.0, 2.6, 1.8, 2.6, 2.6]
        return [5.8, 2.3, 2.3, 2.3, 2.3, 2.6]
    if count == 4:
        if first.startswith("WebRunner"):
            return [3.0, 4.4, 3.9, 6.3]
        return [1.6, 3.3, 4.6, 8.1]
    return [17.6 / count] * count


def apply_table_layout(table, widths: list[float]) -> None:
    table.autofit = False
    for index, width in enumerate(widths):
        table.columns[index].width = Cm(width)
        for cell in table.columns[index].cells:
            cell.width = Cm(width)
    tbl_pr = table._tbl.tblPr
    layout = tbl_pr.find(qn("w:tblLayout"))
    if layout is None:
        layout = OxmlElement("w:tblLayout")
        tbl_pr.append(layout)
    layout.set(qn("w:type"), "fixed")


def add_markdown_table(document: Document, raw_rows: list[str]) -> None:
    rows: list[list[str]] = []
    for raw in raw_rows:
        stripped = raw.strip()
        if not stripped.startswith("|"):
            continue
        cells = [cell.strip() for cell in stripped.strip("|").split("|")]
        if all(re.fullmatch(r":?-{3,}:?", cell.replace(" ", "")) for cell in cells):
            continue
        rows.append(cells)
    if not rows:
        return
    columns = len(rows[0])
    rows = [row[:columns] + [""] * max(0, columns - len(row)) for row in rows]
    table = document.add_table(rows=len(rows), cols=columns)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    widths = table_widths(rows[0], columns)
    apply_table_layout(table, widths)
    font_size = 8.0 if columns == 5 else 8.6

    tr_pr = table.rows[0]._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)

    for row in table.rows:
        row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))

    for row_index, values in enumerate(rows):
        for column_index, value in enumerate(values):
            cell = table.cell(row_index, column_index)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
            if row_index == 0:
                shade_cell(cell, "D9E2F3")
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_before = Pt(0)
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.0
            add_inline(paragraph, value, size=font_size, bold=row_index == 0)
    document.add_paragraph("", style="Normal")


def add_code_block(document: Document, lines: list[str]) -> None:
    table = document.add_table(rows=1, cols=1)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    cell = table.cell(0, 0)
    apply_table_layout(table, [17.6])
    shade_cell(cell, "F2F2F2")
    paragraph = cell.paragraphs[0]
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.paragraph_format.line_spacing = 1.0
    for index, line in enumerate(lines):
        run = paragraph.add_run(line)
        set_run_font(run, MONO_FONT, 8.3, False, RGBColor(0x33, 0x33, 0x33))
        if index < len(lines) - 1:
            run.add_break()
    document.add_paragraph("", style="Normal")


def add_paragraph(document: Document, text: str, *, quote: bool = False) -> None:
    paragraph = document.add_paragraph(style="Quote" if quote else "Normal")
    add_inline(paragraph, text, size=10.5)
    if quote:
        for run in paragraph.runs:
            run.italic = True
            run.font.color.rgb = RGBColor(0x44, 0x44, 0x44)


def add_image(document: Document, image_path: Path, caption: str) -> None:
    if not image_path.exists():
        raise FileNotFoundError(f"image not found: {image_path}")
    paragraph = document.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(2)
    run = paragraph.add_run()
    run.add_picture(str(image_path), width=Cm(16.8))
    if caption:
        caption_paragraph = document.add_paragraph()
        caption_paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        caption_paragraph.paragraph_format.space_after = Pt(8)
        caption_run = caption_paragraph.add_run(caption)
        set_run_font(caption_run, BODY_FONT, 8.8, False, MUTED_COLOR)


def render_markdown(document: Document, lines: list[str], base_dir: Path) -> None:
    index = 0
    first_heading = True
    while index < len(lines):
        line = lines[index].rstrip()
        stripped = line.strip()

        image_match = IMAGE_RE.match(stripped)
        if image_match:
            add_image(document, (base_dir / image_match.group(2)).resolve(), image_match.group(1))
            index += 1
            continue

        if stripped.startswith("```"):
            index += 1
            code: list[str] = []
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code.append(lines[index].rstrip("\n"))
                index += 1
            index += 1
            add_code_block(document, code)
            continue

        if stripped.startswith("|"):
            block: list[str] = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                block.append(lines[index])
                index += 1
            add_markdown_table(document, block)
            continue

        if not stripped:
            index += 1
            continue

        if stripped == "---":
            index += 1
            continue

        if stripped.startswith("# "):
            if not first_heading:
                document.add_page_break()
            first_heading = False
            paragraph = document.add_paragraph()
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            paragraph.paragraph_format.space_before = Pt(6)
            paragraph.paragraph_format.space_after = Pt(4)
            run = paragraph.add_run(stripped[2:].strip())
            set_run_font(run, HEADING_FONT, 19.0, True, TITLE_COLOR)
            index += 1
            continue

        if stripped.startswith("## "):
            document.add_heading(stripped[3:].strip(), level=1)
            index += 1
            continue

        if stripped.startswith("### "):
            document.add_heading(stripped[4:].strip(), level=2)
            index += 1
            continue

        if stripped.startswith(">"):
            quote_lines: list[str] = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote_lines.append(lines[index].strip()[1:].strip())
                index += 1
            add_paragraph(document, " ".join(quote_lines), quote=True)
            continue

        if stripped.startswith("- "):
            paragraph = document.add_paragraph(style="List Bullet")
            add_inline(paragraph, stripped[2:].strip(), size=10.5)
            index += 1
            continue

        if re.match(r"^\d+\.\s", stripped):
            paragraph = document.add_paragraph(style="List Number")
            add_inline(paragraph, re.sub(r"^\d+\.\s", "", stripped), size=10.5)
            index += 1
            continue

        # Join consecutive plain lines into one paragraph; blank lines end it.
        paragraph_lines = [stripped]
        index += 1
        while index < len(lines):
            candidate = lines[index].strip()
            if not candidate or candidate.startswith(("#", "|", "```", ">", "- ")) or candidate == "---" \
                    or re.match(r"^\d+\.\s", candidate):
                break
            paragraph_lines.append(candidate)
            index += 1
        add_paragraph(document, " ".join(paragraph_lines))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--require-text", action="append", default=[],
                        help="text that must exist somewhere in the generated document")
    parser.add_argument("--header-label", default="T10 集成测试报告 · 功能测试部分",
                        help="running header text")
    args = parser.parse_args()

    document = configure_document(args.header_label)
    render_markdown(document, args.source.read_text(encoding="utf-8").splitlines(), args.source.parent)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    document.save(args.out)

    # Re-open and validate headings, tables, requested text and page size.
    reopened = Document(args.out)
    headings = [paragraph.text for paragraph in reopened.paragraphs if paragraph.style.name.startswith("Heading")]
    tables = reopened.tables
    table_text = "\n".join(cell.text for table in tables for row in table.rows for cell in row.cells)
    all_text = "\n".join(paragraph.text for paragraph in reopened.paragraphs) + "\n" + table_text
    for required in args.require_text:
        assert required in all_text, f"missing required text: {required}"
    assert abs(reopened.sections[0].page_width.cm - 21.0) < 0.1
    print(f"saved: {args.out}")
    print(f"paragraphs: {len(reopened.paragraphs)}, tables: {len(tables)}, headings: {len(headings)}")
    print("headings:", " | ".join(headings[:8]))


if __name__ == "__main__":
    main()
