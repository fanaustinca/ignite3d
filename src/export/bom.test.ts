// BOM CSV: quoting, totals, and custom part names that a spreadsheet would read as formulas.
import { describe, expect, it } from 'vitest';
import { bomCsv, type BomRow } from './files';

const row = (extra: Partial<BomRow>): BomRow => ({ sku: '1120-0001-0048', name: 'U-Channel', category: 'Structure', qty: 2, unitMassG: 10, totalMassG: 20, unitPriceUsd: 1.5, totalPriceUsd: 3, custom: false, ...extra });

describe('BOM CSV', () => {
  it('has a header, one line per row and a total', () => {
    const lines = bomCsv([row({}), row({ sku: 'X', qty: 1, totalMassG: 10, totalPriceUsd: 1.5 })]).trimEnd().split('\n');
    expect(lines[0]).toBe('SKU,Name,Category,Qty,Unit Mass (g),Total Mass (g),Unit Price (USD),Total Price (USD)');
    expect(lines[1]).toBe('1120-0001-0048,U-Channel,Structure,2,10,20,1.50,3.00');
    expect(lines.at(-1)).toBe('TOTAL,,,3,,30.0,,4.50');
  });

  it('quotes commas, quotes and line breaks', () => {
    const csv = bomCsv([row({ name: 'Plate, 3" wide\nblue' })]);
    expect(csv.split('\n').slice(1).join('\n')).toContain('"Plate, 3"" wide\nblue"');
  });

  it('keeps names that start like a formula as text', () => {
    const lines = bomCsv([row({ name: '=HYPERLINK("x")', custom: true }), row({ name: '+1', custom: true }), row({ name: '@SUM(A1)', custom: true })]).split('\n');
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[2]).toContain(",'+1,");
    expect(lines[3]).toContain(",'@SUM(A1),");
  });
});
