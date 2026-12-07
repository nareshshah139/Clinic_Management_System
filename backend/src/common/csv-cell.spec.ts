import { csvCell } from './csv-cell';

describe('csvCell', () => {
  it.each(['=', '+', '-', '@', '\t', '\r'])('prefixes text starting with %j so a spreadsheet reads it as text', (lead) => {
    const cell = csvCell(`${lead}HYPERLINK("http://evil.test","x")`);
    expect(cell.startsWith(`"'${lead}`)).toBe(true);
    expect(cell).toBe(`"'${lead}HYPERLINK(""http://evil.test"",""x"")"`);
  });

  it.each([' =1+1', ' \t@SUM(A1)', '  -2+3'])('prefixes a trigger that follows whitespace: %j', (text) => {
    expect(csvCell(text)).toBe(`"'${text}"`);
  });

  it('leaves a number unprefixed so negative amounts stay numeric', () => {
    expect([csvCell(-110.5), csvCell(0), csvCell(42), csvCell(-0.25), csvCell(10n), csvCell(-10n)]).toEqual(['-110.5', '0', '42', '-0.25', '10', '-10']);
  });

  it('prefixes the same figure when it arrives as text', () => {
    expect(csvCell('-110.5')).toBe(`"'-110.5"`);
    expect(csvCell('+919848010000')).toBe(`"'+919848010000"`);
  });

  it('quotes commas, quotes and line breaks and doubles inner quotes', () => {
    expect(csvCell('Shah, Meera')).toBe('"Shah, Meera"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line one\nline two')).toBe('"line one\nline two"');
    expect(csvCell('line one\r\nline two')).toBe('"line one\r\nline two"');
  });

  it('writes plain text, empty cells and safe mid-text symbols as they are', () => {
    expect([csvCell('Thyronorm 50'), csvCell(''), csvCell(null), csvCell(undefined), csvCell('a=b'), csvCell('x-ray @ 5+'), csvCell(true)]).toEqual(['Thyronorm 50', '', '', '', 'a=b', 'x-ray @ 5+', 'true']);
  });
});
