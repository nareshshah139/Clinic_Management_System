import { namesCross, purchaseMatchMismatches } from '../purchase-match-safety';

describe('purchase match name rule', () => {
  const line = { productName: 'MAXRICH YU CREAM', packSize: '100 G', packUnitType: 'Tube' };
  const saved = (name: string) => ({ name, packSizeLabel: '100 g' });

  it.each(['Max Rich Yu Cream', 'MAXRICH  YU CREAM ', 'maxrich yu cream'])('does not call the saved name %p different from the invoice name', name => {
    expect(purchaseMatchMismatches(line, saved(name))).toEqual([]);
  });

  it.each(['Maxich Yu Cream', 'Max Rich Yu Lotion', 'Max Rich Yu Cream 2'])('still calls the saved name %p different', name => {
    expect(purchaseMatchMismatches(line, saved(name))).toContain('Product names differ');
  });

  describe('a pack the bill prints inside the product name', () => {
    const saved = { name: 'COSGLO NEW CREAM', packSizeLabel: '30 Gm' };
    const bill = (productName: string, packSize = '30 Gm') => ({ productName, packSize, packUnitType: 'Tube' });

    it.each(['COSGLO NEW 30GM CREAM', 'COSGLO NEW CREAM 30GM', 'Cosglo New Cream 30 g'])('does not make %p a different name when it is the line pack', name => {
      expect(purchaseMatchMismatches(bill(name), saved)).toEqual([]);
    });

    it('does not make the saved name a different name when it carries the line pack', () => {
      expect(purchaseMatchMismatches(bill('COSGLO NEW CREAM'), { ...saved, name: 'COSGLO NEW 30GM CREAM' })).toEqual([]);
    });

    it.each([
      ['COSGLO NEW 30-GM CREAM', 'COSGLO NEW CREAM'],
      ['COSGLO NEW 30 - GM CREAM', 'COSGLO NEW 30GM CREAM'],
      ['COSGLO NEW 30GM CREAM', 'COSGLO NEW 30-GM CREAM'],
    ])('does not make %p a different name from %p when a hyphen joins the line pack', (name, savedName) => {
      expect(purchaseMatchMismatches(bill(name), { ...saved, name: savedName })).toEqual([]);
    });

    it.each([
      ['COSGLO NEW 30GMCREAM', 'COSGLO NEW 30GM CREAM'],
      ['COSGLO NEW 30GM CREAM', 'COSGLO NEW 30GMCREAM'],
      ['COSGLO NEW30GM CREAM', 'COSGLO NEW 30GM CREAM'],
    ])('still treats %p and %p as the same name when they differ only in spacing', (name, savedName) => {
      expect(purchaseMatchMismatches(bill(name), { ...saved, name: savedName })).toEqual([]);
    });

    it.each(['COSGLO NEW 60-GM CREAM', 'COSGLO NEW 10-30 GM CREAM'])('still calls %p a different name', name => {
      expect(purchaseMatchMismatches(bill(name), saved)).toContain('Product names differ');
    });

    it.each(['COSGLO NEW 60GM CREAM', 'COSGLO NEW 30GM LOTION'])('still calls %p a different name, because the pack in it is not the line pack or the rest differs', name => {
      expect(purchaseMatchMismatches(bill(name), saved)).toContain('Product names differ');
    });

    it('leaves a count in the name alone, because it may be a strength', () => {
      expect(purchaseMatchMismatches(bill('AMLODIPINE 10 TABLET', '10 Tab'), { name: 'AMLODIPINE', packSizeLabel: '10 Tab' })).toContain('Product names differ');
    });

    describe('only a stand-alone pack is the pack', () => {
      const ampoule = { name: 'EXAMPLE 10 MG INJECTION', packSizeLabel: '5 ml', strength: '10 mg/ml' };

      it.each(['EXAMPLE 10 MG/5 ML INJECTION', 'EXAMPLE 10 MG / 5 ML INJECTION'])('keeps the volume a concentration is measured per in %p', name => {
        expect(purchaseMatchMismatches(bill(name, '5 ml'), ampoule)).toContain('Product names differ');
      });

      it('keeps the volume a concentration is measured per in the saved name', () => {
        expect(purchaseMatchMismatches(bill('EXAMPLE 10 MG INJECTION', '5 ml'), { ...ampoule, name: 'EXAMPLE 10 MG/5 ML INJECTION' })).toContain('Product names differ');
      });

      it.each(['AQUA PURE GEL .5 ML', 'AQUA PURE GEL 0.5 ML', 'AQUA PURE GEL 2.5 ML', 'AQUA PURE GEL 15 ML'])('does not read the amount in %p as the 5 ml pack', name => {
        expect(purchaseMatchMismatches(bill(name, '5 ml'), { name: 'AQUA PURE GEL', packSizeLabel: '5 ml' })).toContain('Product names differ');
      });

      it.each(['AQUA PURE GEL .5 ML', 'AQUA PURE GEL 0.5 ML'])('still drops %p when the line pack is the same half millilitre', name => {
        expect(purchaseMatchMismatches(bill(name, '.5 ml'), { name: 'AQUA PURE GEL', packSizeLabel: '0.5 ml' })).toEqual([]);
      });

      it.each([
        ['AQUA PURE GEL 5 ML', 'AQUA PURE GEL .5 ML'],
        ['AQUA PURE GEL .5 ML', 'AQUA PURE GEL 5 ML'],
      ])('still calls %p and %p different names when the saved product has no pack', (name, savedName) => {
        expect(purchaseMatchMismatches(bill(name, '5 ml'), { name: savedName, packSizeLabel: '' })).toContain('Product names differ');
      });

      it('does not read a name that says 5 ml as the half millilitre pack', () => {
        expect(purchaseMatchMismatches(bill('AQUA PURE GEL 5 ML', '.5 ml'), { name: 'AQUA PURE GEL', packSizeLabel: '.5 ml' })).toContain('Product names differ');
      });

      it.each([
        ['AMPOULE 2 X 5 ML', 'AMPOULE', '5 ml'],
        ['AMPOULE 5ML X 2', 'AMPOULE', '5 ml'],
        ['AMPOULE 5ML+5ML', 'AMPOULE', '5 ml'],
        ['OMEGA3 ML GEL', 'OMEGA GEL', '3 ml'],
      ])('calls %p different from %p on a %p line', (name, single, pack) => {
        expect(purchaseMatchMismatches(bill(name, pack), { name: single, packSizeLabel: pack })).toContain('Product names differ');
      });
    });
  });

  it.each([
    ['Thyronorm 12 5 mcg', 'Thyronorm 125 mcg'],
    ['Syringe 1/2 mL', 'Syringe 12 mL'],
  ])('calls %p different from %p, because a space between digits or a slash is part of the name', (invoiceName, savedName) => {
    expect(purchaseMatchMismatches({ productName: invoiceName }, { name: savedName })).toContain('Product names differ');
  });

  it.each([
    ['BETNOVATE CREAM', 'Betnovate C Cream'],
    ['BETNOVATE N CREAM', 'Betnovate C Cream'],
    ['CANDID B CREAM', 'Candid Cream'],
    ['AUGMENTIN 625 TAB', 'Augmentin 625 Duo Tablet'],
  ])('names a variant difference between %p and %p, so the match is never taken as spelling only', (invoiceName, savedName) => {
    expect(purchaseMatchMismatches({ productName: invoiceName }, { name: savedName })).toEqual(expect.arrayContaining(['Product names differ', 'Product variants differ']));
  });

  it.each([['DOLO-650 TAB 15S', 'Dolo 650 Tablet'], ['AUGMNTIN DUO 625MG TABS 10S', 'Augmentin 625 Duo Tablet'], ['PAN-40 TAB 15S', 'Pan 40 Tablet']])('keeps %p and %p a spelling-only difference', (invoiceName, savedName) => {
    expect(purchaseMatchMismatches({ productName: invoiceName }, { name: savedName })).not.toContain('Product variants differ');
  });

  it.each([['Dolo 650 Tab', 'Dolo 650 Tablet'], ['Dolo-650 Tablet', 'Dolo 650 Tablet'], ['Thyronorm 12.5 mcg', 'THYRONORM 12.5 MCG']])('keeps treating %p and %p as the same name', (invoiceName, savedName) => {
    expect(purchaseMatchMismatches({ productName: invoiceName }, { name: savedName })).toEqual([]);
  });

  describe('bill words the saved name does not carry', () => {
    const reasons = (invoiceName: string, savedName: string, aliases?: string[]) => purchaseMatchMismatches({ productName: invoiceName }, { name: savedName, aliases });

    it.each([
      ['AKOSMA PRODUCT BAG', 'AKOSMA ECO-SCREEN SUNSCREEN', 'product, bag'],
      ['AKOSMA AKOSMA PRODUCT BAG', 'AKOSMA ECO-SCREEN SUNSCREEN', 'product, bag'],
      ['AKOSMA SOAP', 'AKOSMA ECO-SCREEN SUNSCREEN', 'soap'],
      ['THE DERMA CO PRODUCT BAG', 'The Derma Co Hyaluronic Sunscreen', 'product, bag'],
      ['DOLO 650 TAB SAMPLE', 'Dolo 650 Tablet', 'sample'],
      ['AKOSMA CASE', 'AKOSMA ECO-SCREEN SUNSCREEN', 'case'],
      ['ELECTRAL SACHET', 'Electral Liquid', 'sachet'],
      ['ELECTRAL SACH', 'Electral Liquid', 'sach'],
      ['AKOSMA BAG', 'Akosma Badge Sunscreen', 'bag'],
    ])('names what %p has that the saved %p does not', (invoiceName, savedName, missing) => {
      expect(reasons(invoiceName, savedName)).toEqual(['Product names differ', `Not on the saved product: ${missing}`]);
    });

    it('does not let an alias that is the bill name stand for the saved name', () => {
      expect(reasons('AKOSMA PRODUCT BAG', 'AKOSMA ECO-SCREEN SUNSCREEN', ['AKOSMA PRODUCT BAG'])).toEqual(['Product names differ', 'Not on the saved product: product, bag']);
    });

    it.each([
      ['DOLO-650 TAB 15S', 'Dolo 650 Tablet'],
      ['DOLO DOLO 650 TABS 10\'S', 'Dolo 650 Tablet'],
      ['AUGMNTIN DUO 625MG TABS 10S', 'Augmentin 625 Duo Tablet'],
      ['CETAPHIL GNTL SKN CLNSR 125ML 1S', 'Cetaphil Gentle Skin Cleanser 125 ml'],
      ['CALPOL 250 SYP 60ML', 'Calpol 250 Syrup'],
      ['BETNOVATE OINT 15G', 'Betnovate Ointment 15 g'],
      ['AKOSMA SUNSCREEN 50ML TUBE', 'Akosma Eco-Screen Sunscreen 50 ml'],
      ['MOISTUREX SERUM 30 ML (DPC)', 'Moisturex Hydra Serum'],
      ['DOLO 650 TAB 15 PCS', 'Dolo 650 Tablet'],
      ['AKOSMA SUNSCREEN 20 NOS', 'Akosma Eco-Screen Sunscreen'],
      ['REGA NP SRM 60ML', 'REGA-NP Serum'],
      ['DOLO 650 CAPS 10S', 'Dolo 650 Capsule'],
      ['ELECTRAL SACHET', 'Electral Sachet'],
    ])('adds nothing to %p against %p, which differ only in spelling or pack notation', (invoiceName, savedName) => {
      expect(reasons(invoiceName, savedName).filter(reason => reason !== 'Product names differ')).toEqual([]);
    });

    it('adds nothing when the names are the same', () => {
      expect(reasons('AKOSMA PRODUCT BAG', 'Akosma Product Bag')).toEqual([]);
    });
  });

  it('lets Confirm Match through for MAXRICH YU CREAM 100 G against the saved Max Rich Yu Cream, Tube of 100 g', () => {
    expect(purchaseMatchMismatches(line, { name: 'Max Rich Yu Cream', packSizeLabel: 'Tube of 100 g' })).toEqual([]);
  });

  it.each([['100 G', '50 g'], ['5 mL', '10 mL'], ['100 G', '100 mL']])('still warns that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
    expect(purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack })).toContain('Pack sizes or types differ');
  });

  describe('a multipack against a single pack', () => {
    const packWarning = (invoicePack: string, savedPack: string) => purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack }).includes('Pack sizes or types differ');

    it.each([['10 tablets', '10 x 10 tablets'], ['10 x 10 tablets', '10 tablets'], ['3 x 10', '10 tablets'], ['10 x 10', '10 x 20'], ['100 ml x 2', '100 ml'], ['1 x 10 tablets', '10 x 10']])('warns that an invoice pack of %p is not the saved pack %p, because the matcher cannot read them as one pack', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(true);
    });

    it.each([['10 x 10', '10 x 10 tablets'], ['10X10', '10 x 10'], ['10 x 10 tabs', '10x10 tablets'], ['Strip', '10 x 10 tablets'], ['10 x 10 tablets', 'Pack'], ['10 tablets', 'Strip of 10'], ['500 mg x 10', '10 tablets']])('does not warn that an invoice pack of %p is not the saved pack %p, because they read alike or one names no count', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(false);
    });
  });

  describe('a bare leading decimal point in the pack', () => {
    const packWarning = (invoicePack: string, savedPack: string) => purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack }).includes('Pack sizes or types differ');

    it.each([['.5 mL', '5 mL vial'], ['5 mL vial', '.5 mL'], ['.5 g', '5 g']])('warns that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(true);
    });

    it.each([['.5 mL', '0.5 mL vial'], ['0.5 mL', '.5 mL vial'], ['.5 mL', '.5 mL']])('does not warn that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(false);
    });

    it('warns that 10.5 is not 1.5, so a full-width digit before the point is not given a zero', () => {
      expect(packWarning('１.5 mL vial', '10.5 mL vial')).toBe(true);
    });

    it('treats a full-width 1.5 as main does, the same as 1.5', () => {
      expect(packWarning('１.5 mL vial', '1.5 mL vial')).toBe(false);
    });

    it.each([['१.5 mL', '5 mL'], ['١.5 mL', '5 mL'], ['٣.5 mL', '5 mL'], ['१.5 mL', '0.5 mL'], ['٣.5 mL', '0.5 mL'], ['१.5 mL', '1.5 mL'], ['१.5 mL', '१.50 mL']])('warns that a pack of %p is not %p, in either position, because a digit outside 0-9 makes the packs differ unless they are the same text', (a, b) => {
      expect(packWarning(a, b)).toBe(true);
      expect(packWarning(b, a)).toBe(true);
    });

    it('does not warn when both packs are the same text with a digit outside 0-9', () => {
      expect(packWarning('१.5 mL', '१.5 mL')).toBe(false);
      expect(packWarning('٣.5 mL vial', '٣.5 mL vial')).toBe(false);
    });

    it.each([['१२ ML', '१२ mL'], ['  १२   mL ', '१२ mL'], ['१.5 ML', '१.5 mL'], ['٣.5 ML VIAL', '٣.5 mL vial']])('does not warn that a pack of %p is not %p, because only spacing and case differ', (a, b) => {
      expect(packWarning(a, b)).toBe(false);
      expect(packWarning(b, a)).toBe(false);
    });

    it.each([['१२ mL', '१३ mL'], ['१२ mL', '१२ g'], ['१२ mL', '१.2 mL'], ['१.5 mL', '१.50 mL']])('still warns that a pack of %p is not %p, because digits and points are compared as they are', (a, b) => {
      expect(packWarning(a, b)).toBe(true);
    });

    it.each([['', '१२ tablets'], ['  ', '१२ tablets'], ['१२ tablets', ''], ['१२ mL', '']])('does not warn that a pack of %p is not %p, because a blank pack has nothing to compare', (a, b) => {
      expect(packWarning(a, b)).toBe(false);
    });

    it.each([['१.5 mL', '0.5 mL'], ['१.5 mL', '10.5 mL'], ['٣.5 mL', '0.5 mL']])('warns that an invoice pack of %p is not the saved pack %p, because a digit in any script is not given a zero before its point', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(true);
    });

    it.each([['².5 mL', '20.5 mL'], ['².5 mL', '2.0 mL'], ['⁰.5 mL', '5 mL']])('warns that an invoice pack of %p is not the saved pack %p, because a superscript is a digit', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(true);
    });

    it.each([['².5 mL', '2.5 mL'], ['．5 mL', '.5 mL'], ['．5 mL', '0.5 mL'], ['.5 mL', '．5 mL']])('does not warn that an invoice pack of %p is not the saved pack %p, because compatibility characters read as their plain forms', (invoicePack, savedPack) => {
      expect(packWarning(invoicePack, savedPack)).toBe(false);
    });

    it('warns on Aquapure Gel .5 mL against Aqua Pure Gel 5 mL vial, although the names differ only in spacing', () => {
      expect(purchaseMatchMismatches({ productName: 'Aquapure Gel', packSize: '.5 mL', packUnitType: '' }, { name: 'Aqua Pure Gel', packSizeLabel: '5 mL vial' })).toEqual(['Pack sizes or types differ']);
    });
  });

  describe('names that cross', () => {
    const crossed = (billName: string, savedName: string, aliases?: string[]) => namesCross(billName, { name: savedName, aliases }, []);

    it.each([
      ['SEBIUM GEL MOUSSANT', 'BIODERMA SEBIUM HYDRA CLEANSER'],
      ['DERMA FEEL ACNE FACE WASH', 'DERMA FEEL SUNSCREEN GEL'],
      ['CETAPHIL GENTLE SKN CLNSER', 'CETAPHIL OILY SKIN CLEANSER'],
      ['MINIMALIST SALICYLIC ACID FACE SERUM', 'MINIMALIST LACTIC ACID FACE SERUM'],
      ['MINIMALIST AHA FACE SERUM', 'MINIMALIST BHA FACE SERUM'],
      ['CETAPHIL BABY WASH', 'CETAPHIL BODY WASH'],
      ['NEOSTRATA LACTIC ACID SERUM', 'NEOSTRATA LACTOBIONIC ACID SERUM'],
      ['COSGLO NEWCREAM 30GM', 'COSGLO GOLD CREAM'],
      ['COSGLO NEWCRM 30GM', 'COSGLO GOLD CREAM'],
      ['NEUTROGENA CLEAR', 'NEUTROGENA NORWEGIAN FORMULA HAND CREAM'],
      ['NOW CRAN', 'NOW NATURAL PROGESTERONE CREAM'],
      ['CETAPHIL GENTLE SKIN CLEANSER', 'CETAPHIL OILY SKN CLNSR'],
      ['LA ROCHE POSAY EFFACLARDUO', 'LA ROCHE POSAY EFFACLAR MAT'],
      ['BIODERMA SEBIUMGLOBAL', 'BIODERMA SEBIUM HYDRA CLEANSER'],
      ['CETAPHIL GENTLESKIN CLEANSER', 'CETAPHIL GENTLE CLEANSING BAR'],
      ['SEBIUM GEL MOUSSNT', 'BIODERMA SEBIUM HYDRA CLEANSER'],
      ['SEBIUM GEL MOUSSANT', 'BIODERMA SEBIUM'],
      ['AKOSMA PROMO TOTE BAG', 'AKOSMA ECO-SCREEN SUNSCREEN'],
      ['CETAPHIL BABY WASH', 'CETAPHIL GENTLE SKIN CLEANSER'],
    ])('calls %p and %p crossed, because each names a word the other lacks', (billName, savedName) => {
      expect(crossed(billName, savedName)).toBe(true);
    });

    it.each([
      ['a typo of a generic form', 'SEBIUM HYDRA CRAEM', 'BIODERMA SEBIUM HYDRA MOISTURISER'],
      ['words joined', 'COSGLO NEWCREAM ADVANCED 30GM', 'COSGLO NEW CREAM'],
      ['words joined, with one more descriptor on the saved name', 'COSGLO NEWCREAM 30GM', 'COSGLO NEW CREAM ADVANCED'],
      ['a word split', 'SEBA MED CLEANSING BAR ADVANCED', 'SEBAMED CLEANSING BAR'],
      ['a split in the wrong place', 'SEBA MEDCLEANSING BAR ADVANCED', 'SEBAMED CLEANSING BAR'],
      ['baume for balm', 'ATODERM INTENSIVE BAUME', 'BIODERMA ATODERM INTENSIVE BALM'],
      ['moisturiser for moisturising', 'CETAPHIL MOISTURISER', 'CETAPHIL MOISTURISING LOTION'],
      ['moisturizing for moisturiser', 'ENVIRON AVST 3 MOISTURIZING CREAM', 'ENVIRON AVST 3 MOISTURISER'],
      ['cleansing for cleanser', 'SEBIUM HYDRA CLEANSING', 'BIODERMA SEBIUM HYDRA CLEANSER'],
      ['abbreviations', 'CETAPHIL GNTL SKN CLNSR', 'CETAPHIL GENTLE SKIN CLEANSER'],
      ['the brand left off', 'SEBIUM HYDRA CREAM', 'BIODERMA SEBIUM HYDRA MOISTURISER'],
      ['one more descriptor on the bill', 'COSGLO NEW CREAM', 'COSGLO CREAM'],
      ['several more descriptors on the bill', 'NEUTROGENA OIL FREE ACNE WASH', 'NEUTROGENA ACNE WASH'],
      ['one more descriptor on the saved name', 'COSGLO CREAM', 'COSGLO NEW CREAM'],
      ['two letters garbled in a six-letter word', 'DERMA FEEL GFNTIE SUNSCREEN', 'DERMA FEEL GENTLE SUNSCREEN'],
      ['two letters dropped from a long word', 'CETAPHIL GENTLE CLNSNG BAR', 'CETAPHIL GENTLE CLEANSING BAR'],
      ['an inflection of the saved word', 'JOHNSONS BABIES LOTION', 'JOHNSONS BABY LOTION'],
      ['an inflection of the bill word', 'DERMA FEEL MATTIFIER SUNSCREEN', 'DERMA FEEL MATTIFYING SUNSCREEN'],
      ['a word broken into three fragments', 'DERMA FEEL SUN SCR EEN GEL 50GM', 'DERMA FEEL SUNSCREEN GEL'],
      ['two garbled words joined', 'COSGLO NEWCRAEM', 'COSGLO NEW CREAM'],
      ['a word joined to a generic form', 'SEBIUM HYDRACREAM', 'BIODERMA SEBIUM HYDRA MOISTURISER'],
      ['a saved name that abbreviates', 'CETAPHIL GENTLE SKIN CLEANSER', 'CETAPHIL GENTLE SKN CLNSR'],
      ['a word joined to an abbreviated form', 'COSGLO NEWCRM 30GM', 'COSGLO NEW CREAM'],
      ['a generic form with two letters wrong', 'SEBIUM HYDRA CREN', 'BIODERMA SEBIUM HYDRA CREAM'],
      ['a generic form misread in its last two letters', 'SEBIUM HYDRA CRFAN', 'BIODERMA SEBIUM HYDRA CREAM'],
      ['a generic form misread in its middle two letters', 'SEBIUM HYDRA LOXIOM', 'BIODERMA SEBIUM HYDRA LOTION'],
      ['one family of words', 'AVEENO DAILY MOISTURISATION LOTION', 'AVEENO DAILY MOISTURISING LOTION'],
      ['CREME for CREAM, joined', 'CETAPHIL MOISTURISINGCREME', 'CETAPHIL MOISTURISING CREAM'],
    ])('does not call the names crossed for %s', (_why, billName, savedName) => {
      expect(crossed(billName, savedName)).toBe(false);
    });

    it('does not call the names crossed when an alias of the saved product names the bill line', () => {
      expect(crossed('SEBIUM GEL MOUSSANT 200ML', 'BIODERMA SEBIUM HYDRA CLEANSER', ['SEBIUM GEL MOUSSANT'])).toBe(false);
    });

    it('calls the names crossed when no alias names the bill line either', () => {
      expect(crossed('SEBIUM GEL FOAMING', 'BIODERMA SEBIUM HYDRA CLEANSER', ['SEBIUM GEL MOUSSANT'])).toBe(true);
    });

    it('calls the names crossed when an alias names only part of the bill line', () => {
      expect(crossed('SEBIUM GEL MOUSSANT', 'BIODERMA SEBIUM HYDRA CLEANSER', ['SEBIUM GEL'])).toBe(true);
    });

    it('does not call the names crossed when an alias names the bill line and a small descriptor of it is garbled', () => {
      expect(crossed('DERMA FEEL SUN SCR EEN GEL 50GM', 'DERMA FEEL DAILY DEFENCE', ['DERMA FEEL SUNSCREEN GEL'])).toBe(false);
    });

    it('does not call the names crossed when an alias names the whole bill line and more', () => {
      expect(crossed('SEBIUM GEL MOUSSANT', 'BIODERMA SEBIUM HYDRA CLEANSER', ['SEBIUM GEL MOUSSANT 200 ML FOR OILY SKIN'])).toBe(false);
    });
  });
});
