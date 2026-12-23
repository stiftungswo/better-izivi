import { AxiosResponse } from 'axios';

/** Asserts a successful response that really is a PDF document, not just one labelled as such. */
export function expectPdf(response: AxiosResponse): void {
  expect(response.status).toBe(200);
  expect(response.headers['content-type']).toContain('pdf');

  const body = Buffer.from(response.data);
  expect(body.subarray(0, 5).toString()).toBe('%PDF-');
  expect(body.subarray(-32).toString()).toContain('%%EOF');
  expect(body.length).toBeGreaterThan(1000);
}

/**
 * The text of a PDF rendered by Prawn, which writes uncompressed content
 * streams: each string is either `<hex> Tj`, or `[<hex> kerning <hex>] TJ`.
 * Not a general PDF parser.
 */
export function pdfText(data: ArrayBuffer): string {
  const source = Buffer.from(data).toString('latin1');

  return Array.from(source.matchAll(/(\[[^\]]*\]|<[0-9a-fA-F]*>)\s*T[jJ]/g), ([, operands]) =>
    Array.from(operands.matchAll(/<([0-9a-fA-F]*)>/g), ([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join('')
  ).join('\n');
}
