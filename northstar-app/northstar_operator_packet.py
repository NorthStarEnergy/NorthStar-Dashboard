"""Create the copy-ready operator attachment from a single report collection."""
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter


def eastern(value):
    if not value or len(value) == 10:
        return value
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(
        ZoneInfo("America/Toronto")).strftime("%Y-%m-%d %H:%M %Z")


def build(path, directory, inputs, captures):
    book = Workbook()
    sheet = book.active
    sheet.title = "Operator report"
    sources = book.create_sheet("Sources")
    sources.append(["Report item", "Station / product", "Manual retrieval", "Collection notes"])
    sheet.append(["NorthStar operator report", inputs["reportDate"]])
    sheet.append(["Collection started", eastern(inputs["collectedAt"])])
    sheet.append(["Forecasts and flow graphs"])
    for capture in captures:
        label = capture["id"].replace("-", " ").title()
        sheet.append([label, capture["status"], eastern(capture["capturedAt"])])
        row = sheet.max_row + 1
        image = Image(directory / capture["file"])
        scale = min(1, 620 / image.width, 490 / image.height)
        image.width, image.height = round(image.width * scale), round(image.height * scale)
        sheet.add_image(image, f"A{row}")
        sheet.cell(row, 1, "")
        sheet.row_dimensions[row].height = image.height * 0.75 + 5
        sources.append([label, capture.get("details", {}).get("product"), capture["url"], capture["status"]])
    sheet.append(["Station / item", "Reading", "Unit", "Pulled (Eastern)", "Observed / reporting day", "Status"])
    quiet = Font(size=9, italic=True, color="646E78")
    for item in inputs["fields"]:
        sheet.append([item["label"], item.get("value"), item.get("unit"), eastern(item.get("pulledAt")),
                      eastern(item.get("observedAt") or item.get("sourceDate")),
                      item["status"] + (" · stale" if item.get("stale") else "")])
        sheet.cell(sheet.max_row, 4).font = quiet
        sources.append([item["label"], item.get("station"), item.get("sourceUrl"),
                        " ".join(filter(None, (item.get("message"), item.get("periodNote"), item.get("mappingNote"))))])
    for cell, in sources.iter_rows(min_row=2, min_col=3, max_col=3):
        if cell.value and cell.value.startswith(("https://", "http://")):
            cell.hyperlink = cell.value
            cell.value = "Open provider"
            cell.style = "Hyperlink"
    for tab, widths in ((sheet, [35, 18, 19, 25, 26, 20]), (sources, [36, 28, 22, 100])):
        tab.sheet_view.showGridLines = False
        for index, width in enumerate(widths, 1):
            tab.column_dimensions[get_column_letter(index)].width = width
        for cell in tab[1]:
            cell.font = Font(bold=True, color="194E62", size=12)
    temp = Path(path).with_suffix(".tmp")
    book.save(temp)
    temp.replace(path)
