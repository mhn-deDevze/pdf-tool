# Folio PDF

Your own private PDF editor and toolkit. Everything runs in your browser on your computer;
no file is ever uploaded anywhere.

## Start it

- **Mac:** double-click `Start Folio PDF.command` (first time: right-click → Open).
  If macOS blocks it, run `chmod +x "Start Folio PDF.command"` once in Terminal.
- **Any OS:** in this folder run `node server.js` (or `npm start`), then open http://localhost:5178

It must be opened through that local address. Opening `index.html` directly won't work,
because browsers block the PDF engine's background worker on `file://` pages.

## What's in it

**Editor** (`js/editor.js`):
- **True text editing:** click any line or paragraph and retype it. Folio rewrites the PDF's own text
  instead of covering it: the original glyphs are removed from the page, and your text is written
  with the document's embedded font, size, colour and spacing. Paragraphs reflow within their
  original width. If the embedded font lacks a character you type (PDFs often embed only the letters
  they used), just that character is drawn with the closest matching font, and the toolbar tells you.
  You can also change font, size, colour, bold, italic and alignment. Edited text stays selectable and searchable.
- **Move text:** in Edit text mode, press and drag any line or paragraph to reposition it, or use the
  ✥ handle while its edit box is open (Alt + arrow keys nudge by 1 pt, Shift for 10). When the words
  aren't changed, the document's exact original glyphs are re-placed, so moved text looks identical.
- Add text (font, size, colour, bold/italic), and paste text straight onto the page.
- Markup: whiteout (also deletes the text underneath from the file, i.e. real redaction), highlight, underline, strikethrough, freehand draw (mouse, pen or touch),
  rectangle, ellipse, line, arrow, check/cross marks, date stamp.
- Insert: images (also paste from clipboard), signatures (draw, type or upload, saved for reuse),
  comments (real PDF sticky notes) and links (to a website or to a page number).
- Forms: fill text, checkbox, radio and dropdown fields, with optional flattening.
- Pages: drag to reorder, rotate (edits rotate with the page), duplicate, insert blank, delete,
  append another PDF.
- Navigation: find text (Ctrl/Cmd+F, searches every page), go-to-page box, zoom (Ctrl+scroll).
- Undo/redo, copy/cut/paste items, print, download, and More → convert shortcuts.
- Shortcuts: Ctrl/Cmd + Z, Shift+Z, S, C, X, V, D, F; Delete; arrow keys to nudge (Shift = 10pt).
- Your edits stay editable after saving: reopen the document and every item can still be changed.

**Tools** (`js/tools.js`): Merge, Split, Extract pages, Delete pages, Rotate, Compress (4 levels),
PDF to Word, PDF to JPG/PNG, PDF to Text, Images to PDF, Word/TXT to PDF, Watermark,
Page numbers/headers/footers, Protect (AES-256), Unlock, Flatten forms, Edit properties.

**Dashboard** (`js/main.js`): document library stored in the browser's IndexedDB with thumbnails,
search, rename, duplicate, delete. Upload accepts PDF, Word (.docx), images and text files.
Anything that isn't a PDF is converted to PDF automatically.

## Good to know

- Documents live in this browser's storage. Clearing site data for localhost deletes them, so keep
  copies of anything important (use Download).
- New text uses the document's own font where possible, then the standard PDF fonts, then the bundled
  Liberation fonts (vendor/fonts, SIL Open Font License) for Latin-extended, Greek and Cyrillic.
- **Arabic / right-to-left text** is fully editable: text is read in its real order, new text is
  shaped (letters joined, lam-alef ligatures), ordered right-to-left with numbers kept left-to-right,
  and anchored to the right edge. The document's own Arabic font is reused when it has the letter
  forms needed; otherwise the word is written in Noto Sans Arabic (vendor/fonts, SIL OFL).
- **OCR (offline):** some PDFs (utility bills, bank statements, many Chrome exports) draw text with
  fonts that don't record which letters their glyphs are. When you click such text, Folio reads it with
  built-in OCR (tesseract.js, Arabic + English, vendor/tesseract) so you can start from the real wording.
  Check OCR'd text before saving. Nothing is uploaded.
- Copying rewritten Arabic text back out of the PDF works in Acrobat (ActualText); some other viewers
  may show it in separate pieces. The visual result is identical everywhere.
- Scanned pages are images; text there can be covered and re-typed, but not edited in place.

## Files

```
index.html          app shell
css/app.css         all styling (brand colours at the top)
js/lib.js           storage, pdf helpers, UI utilities
js/main.js          routing, dashboard, documents
js/editor.js        the editor
js/pdftext.js       content-stream text engine (find, remove and rewrite real PDF text)
js/agl.js           Adobe Glyph List for decoding font encodings
js/arabic.js        Arabic shaping and right-to-left ordering
js/ocr.js           offline OCR wrapper (tesseract.js)
js/signature.js     signature pad
js/tools.js         every other tool
vendor/             pdf.js, pdf-lib (with encryption), JSZip, docx, mammoth, fontkit, Liberation + Noto Sans Arabic fonts, tesseract.js
server.js           zero-dependency local server
```

## Matching the original font (Arabic and Latin)

New text is drawn with the document's own embedded font whenever that font contains the glyphs. When it doesn't, the editor picks the next best option, in this order:

1. **The document's own glyphs, found anywhere in the file.** Letter shapes (initial, medial, final and isolated) used on any page can be reused on every page.
2. **Fonts that don't name their glyphs.** Some producers, such as OpenText Exstream (used for many utility, bank and telecom statements), label glyphs only with private codes. When you switch to **Edit**, the editor reads those lines once with offline OCR and lines the text up against the glyphs. It accepts a glyph's identity only when the alignment is exact and consistent across lines. The learned shapes are saved in your browser, so later documents from the same system open already readable.
3. **Measured spacing.** Glyph positions are measured from the document itself, so reused glyphs keep the original spacing even when the font's width table is wrong.
4. **The genuine font.** If you have the original font file, use **Match font… → Upload font file**, or allow the editor to use fonts installed on this computer (Chrome and Edge). New text then uses the real outlines: an exact match.
5. **The closest open font.** Words from the document are rendered as the PDF shows them and compared with 75 open-licence Arabic fonts (17 families, Light to Bold). The comparison measures the shape of each letter's centre line and the stroke thickness. The best font is scaled, shifted and, if needed, slightly thickened to line up with the original. In ground-truth tests, a font that was in the library was identified with a 100% pixel match.

Fonts in `vendor/fonts/ar/` are licensed under the SIL Open Font License (see `LICENSES.txt`).

## Image editing

**Images already inside a PDF:** in the editor, choose **Edit** and click any picture.
- **Move** by dragging, **resize** with the corner handles (Shift frees the proportions), **nudge** with the arrow keys (Shift = 10 pt).
- **Rotate**, **flip**, **crop**, **replace** with another picture, **save** the picture to your device, or **delete** it.
- Changes are written into the PDF's own drawing instructions, so the image keeps its place in the stacking order (text drawn over a photo stays on top).
- Images inside shared page templates (form XObjects) are edited on that page only.
- Supported image types include JPEG, Flate/PNG (with predictors), 1–16-bit Gray/RGB/CMYK/ICC/Indexed, soft masks and stencil masks, and inline images. JPEG 2000, JBIG2 and fax (CCITT) scans are handled through pdf.js.

**True image redaction:** a whiteout over part of a picture overwrites those pixels in the image data itself when you save. Removed or redacted originals, and text replaced by edits or redaction, are cleared out of the saved file.

**Pictures you add** (Image or Sign tool): rotate, flip and crop from the toolbar.

**Image tools**, each with its own page on the website:
- **Resize image:** by pixels or percent.
- **Resize image to KB:** hits a target such as 20 KB or 50 KB, with exact dimensions when a form asks for them.
- **Compress image.**
- **Convert image:** JPG, PNG or WebP.
- **Extract images from PDF:** original JPEGs are saved byte for byte.

## Website structure (public site)

The project is now a full static website, built into `public/`:

| URL | What it is |
|---|---|
| `/` | Landing page with an upload box, tool grid and FAQ |
| `/edit-pdf/`, `/merge-pdf/`, … (23 pages) | One SEO page per tool, with steps, features, tips and FAQ. Dropping a file there opens it straight in that tool |
| `/app/` | The editor and toolkit (marked `noindex`) |
| `/about/`, `/privacy/`, `/terms/`, `/contact/` | Trust pages that AdSense requires |
| `sitemap.xml`, `robots.txt`, `ads.txt`, `manifest.webmanifest`, `404.html` | Generated automatically |

**Change the name, domain, e-mail or ads in one place:** `site/site.config.json`, then rebuild.

- `brand`: the name shown everywhere (pages, app, PDF "producer", Word export).
- `siteUrl`: your real domain. It is used for canonical links and the sitemap.
- `email`: shown on the Contact and Privacy pages.
- `adsense.client`: your `ca-pub-…` ID. Ads and `ads.txt` appear only once this is set, and each slot needs its ad-unit ID. Ads are never placed inside the editor.

Page text lives in `site/content/tools.json` and `site/content/pages.json`.

**Build:** `node site/build.mjs` (or `npm run build`). `node server.js` builds first and then serves `public/` at http://localhost:5178.

**Deploy:** upload the contents of `public/` to any static host, such as Cloudflare Pages, Netlify, Vercel or GitHub Pages. No server code is needed.
