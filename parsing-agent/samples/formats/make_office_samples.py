"""Builds the PowerPoint and OpenDocument samples (requirements-deck.pptx, requirements.odt) without office libraries,
so the parser tests use real-structured files. Run: python samples/formats/make_office_samples.py"""
from __future__ import annotations

import zipfile
from pathlib import Path

HERE = Path(__file__).parent
P_NS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def _paras(lines: list[str]) -> str:
    return "".join(f"<a:p><a:r><a:rPr lang=\"en-US\"/><a:t>{t}</a:t></a:r></a:p>" for t in lines)


def _slide(title: str, bullets: list[str]) -> str:
    return (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld {P_NS}><p:cSld><p:spTree>'
            f'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
            f'<p:txBody><a:bodyPr/>{_paras([title])}</p:txBody></p:sp>'
            f'<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>'
            f'<p:txBody><a:bodyPr/>{_paras(bullets)}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>')


def make_pptx(path: Path) -> None:
    slides = [("Leave portal: phase 2", ["Requirements agreed in the steering meeting on 12 March"]),
              ("Approvals", ["Leave longer than 5 working days must be approved by HR after the manager.",
                             "Managers must see a team calendar before approving."]),
              ("Reporting", ["HR needs a monthly CSV export of approved leave per department."])]
    notes = {2: ["Priya: the HR approver is the HR business partner of the department.", "2"]}
    order = [3, 1, 2]                       # file names out of order: presentation.xml decides the order
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        ids = "".join(f'<p:sldId id="{255 + i}" r:id="rId{i}"/>' for i in range(1, 4))
        z.writestr("ppt/presentation.xml", f'<?xml version="1.0"?><p:presentation {P_NS}><p:sldIdLst>{ids}</p:sldIdLst></p:presentation>')
        rels = "".join(f'<Relationship Id="rId{i}" Type="{REL}/slide" Target="slides/slide{order[i - 1]}.xml"/>' for i in range(1, 4))
        z.writestr("ppt/_rels/presentation.xml.rels", f'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{rels}</Relationships>')
        for i, (title, bullets) in enumerate(slides, 1):
            fileno = order[i - 1]
            z.writestr(f"ppt/slides/slide{fileno}.xml", _slide(title, bullets))
            if i in notes:
                z.writestr(f"ppt/slides/_rels/slide{fileno}.xml.rels",
                           f'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                           f'<Relationship Id="rId9" Type="{REL}/notesSlide" Target="../notesSlides/notesSlide{fileno}.xml"/></Relationships>')
                z.writestr(f"ppt/notesSlides/notesSlide{fileno}.xml",
                           f'<?xml version="1.0"?><p:notes {P_NS}><p:cSld><p:spTree><p:sp><p:txBody>{_paras(notes[i])}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>')


def make_odt(path: Path) -> None:
    content = ('<?xml version="1.0" encoding="UTF-8"?><office:document-content '
               'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
               'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
               'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:text>'
               '<text:h text:outline-level="1">Leave portal requirements</text:h>'
               '<text:p>The portal must show each employee their remaining leave balance.</text:p>'
               '<text:h text:outline-level="2">Half-day leave</text:h>'
               '<text:p>Employees can apply for<text:s/>half a day in the morning or the afternoon.</text:p>'
               '<text:list><text:list-item><text:p>A half day counts as 0.5 days.</text:p></text:list-item>'
               '<text:list-item><text:p>Half days cannot span two dates.</text:p></text:list-item></text:list>'
               '<table:table table:name="Limits"><table:table-row><table:table-cell><text:p>Leave type</text:p></table:table-cell>'
               '<table:table-cell><text:p>Max days</text:p></table:table-cell></table:table-row>'
               '<table:table-row><table:table-cell><text:p>Casual</text:p></table:table-cell>'
               '<table:table-cell><text:p>12</text:p></table:table-cell></table:table-row></table:table>'
               '</office:text></office:body></office:document-content>')
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(zipfile.ZipInfo("mimetype"), "application/vnd.oasis.opendocument.text")
        z.writestr("content.xml", content)
        z.writestr("META-INF/manifest.xml", '<?xml version="1.0"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>')


if __name__ == "__main__":
    make_pptx(HERE / "requirements-deck.pptx")
    make_odt(HERE / "requirements.odt")
    print("written")
