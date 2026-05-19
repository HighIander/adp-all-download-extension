# ADP Bulk Document Downloader

Browser extension for `https://adpworld.adp.com/`.

It adds a small control bar at the bottom of the ADP page, centered horizontally. The bar contains:

- **Download all** button
- Start-date picker (**from**) and end-date picker (**to**)
- Cancel button while a download is running
- Show/hide details button for the live log; it is hidden until a download starts or diagnostics exist

The extension scans the ADP document table, follows pagination, collects direct `DocDownload` links, downloads the documents with the current ADP browser session, and creates one local ZIP file in the browser.

## Compatibility

The extension is intentionally implemented as a content-script-only WebExtension:

- no background script
- no `chrome.*` or `browser.*` API calls
- Manifest V3
- no external libraries
- ZIP generation happens locally in `content.js`

It is designed for current desktop versions of:

- Google Chrome
- Microsoft Edge
- Mozilla Firefox

Mobile browser extension support is browser- and platform-dependent and is not the primary target.

## Installation in Chrome or Edge

1. Download the [latest release](https://github.com/HighIander/adp-all-download-extension/releases/tag/1.0) and unzip the extension archive.
2. Open `chrome://extensions/` or `edge://extensions/`.
3. Enable **Developer mode**.
4. Remove or disable any older version of this extension.
5. Click **Load unpacked**.
6. Select the unpacked folder `adp-all-download-extension-v9`.
7. Reload the ADP page.

## Installation in Firefox

For temporary development installation:

1. Download the [latest release](https://github.com/HighIander/adp-all-download-extension/releases/tag/1.0) and unzip the extension archive.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**.
4. Select the `manifest.json` file inside `adp-all-download-extension-v9`.
5. Reload the ADP page.

Note: temporary Firefox add-ons are removed when Firefox is restarted. For permanent installation, the extension must be packaged and signed according to Mozilla's normal extension distribution process.

## Usage

1. Open the ADP document page that shows either the document table or the ePayslip overview card. If only the overview card is visible, the extension clicks the **All documents** / **Alle Dokumente** button first and then resumes the ZIP download automatically.
2. Optionally select a date range using the **from** and **to** fields.
   - Both fields empty: all detectable documents are downloaded.
   - Only **from** set: documents with a detected document date before that date are skipped.
   - Only **to** set: documents with a detected document date after that date are skipped.
   - Both fields set: only documents with a detected document date inside the inclusive date range are downloaded.
3. Click **Download all**.
4. Keep the tab open while the extension scans all visible pages and downloads the files.
5. The browser downloads a ZIP file when processing is finished.

The ZIP file contains all successfully downloaded documents. If there were skipped or failed items, the ZIP also contains `ADP_Download_Report.txt`.

## Diagnostics

Use **show details** to show the live processing log. When the log is visible, the same button changes to **hide details**.

If no document can be downloaded, the extension still creates a diagnostic ZIP. The diagnostic report includes:

- detected table status
- detected pagination status
- number of detected document rows
- number of detected `DocDownload` URLs
- redacted URL examples
- per-document download errors
- browser and page metadata

Sensitive `Token` and `docid` values are redacted in diagnostic reports.

## Limitations

The extension relies on the current authenticated ADP browser session. Downloads may fail if:

- the ADP session has expired
- ADP returns an HTML login/error page instead of a document
- a document link is generated only after a user interaction that does not expose a direct `DocDownload` URL
- browser or corporate security settings block blob downloads

When ADP exposes direct `DocDownload` links but does not expose a reliable row structure, the extension uses a URL-only mode. In that mode, if a date cannot be assigned to a link, the link is included even when a date-range filter is set. This conservative behavior prevents silently missing documents; the report marks such cases.

## License

MIT License. See `LICENSE`.

## Author

Thomas Kluge
