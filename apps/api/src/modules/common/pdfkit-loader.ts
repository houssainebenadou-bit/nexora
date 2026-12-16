import type PDFDocument = require('pdfkit');

/**
 * Lazy pdfkit loader.
 *
 * pdfkit >= 0.17 depends on ESM-only packages (fontkit 2+/3+,
 * linebreak 2+, png-js 3+). Loading it lazily on first PDF
 * generation keeps it out of the API's cold-start path, and the
 * supported Node runtimes (>= 20.19 / 22, see package.json engines
 * and the Docker/CI images) can `require()` those ESM dependencies
 * natively. Under Jest, the same require is routed through
 * babel-jest for the ESM packages (see jest.config.js
 * transformIgnorePatterns), because Jest's CommonJS runtime cannot
 * load ESM directly.
 */
type PdfDocumentConstructor = typeof PDFDocument;

let cached: PdfDocumentConstructor | null = null;

export async function loadPdfDocument(): Promise<PdfDocumentConstructor> {
  if (!cached) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('pdfkit') as
      | PdfDocumentConstructor
      | { default: PdfDocumentConstructor };
    const ctor =
      typeof mod === 'function' ? mod : (mod.default as PdfDocumentConstructor);
    if (typeof ctor !== 'function') {
      throw new Error('pdfkit did not export a PDFDocument constructor');
    }
    cached = ctor;
  }
  return cached;
}
