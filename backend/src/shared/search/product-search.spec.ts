import {
  checkedProductQuery,
  matchProductSearch as match,
  ocrProductSearchQuery,
  productEditDistance,
  productStrengthConflict,
  productVariantConflict,
  searchPackKey,
} from './product-search';

describe('shared product matching', () => {
  it('orders exact codes, names, aliases, prefixes, words and typos consistently', () => {
    const products = [
      { names: ['Other'], codes: ['tyrodin'] },
      { names: ['Tyrodin'] },
      { names: ['New name'], aliases: ['Tyrodin'] },
      { names: ['Tyrodin Cream'] },
      { names: ['Tyrobin'] },
    ];
    const matches = products.map((p) => match('tyrodin', p)!);
    expect(matches.map((m) => m.kind)).toEqual([
      'code',
      'exact',
      'alias',
      'prefix',
      'fuzzy',
    ]);
    expect(matches.map((m) => m.score)).toEqual(
      matches.map((m) => m.score).sort((a, b) => b - a),
    );
  });
  it('corrects adjacent transpositions, joined brand words and known old names', () => {
    expect(productEditDistance('tyrodni', 'tyrodin')).toBe(1);
    expect(match('tyrodni', { names: ['Tyrodin Cream'] })?.kind).toBe('fuzzy');
    expect(match('maxrcih', { names: ['Max Rich Yu Cream'] })?.kind).toBe(
      'fuzzy',
    );
    expect(
      match('deepwhite', {
        names: ['Depiwhite Cream'],
        aliases: ['deepwhite cream 15ML'],
      })?.kind,
    ).toBe('prefix');
  });
  it('supports word order, unit spacing, punctuation and query words across fields', () => {
    expect(
      match('ointment t bact', { names: ['T-Bact Ointment'] }),
    ).not.toBeNull();
    expect(
      match('isotroin 10mg', {
        names: ['Isotroin 10 mg Capsule'],
        strength: '10mg',
      }),
    ).not.toBeNull();
    expect(
      match('cream 15 g', { names: ['Fucidin Cream'], details: ['15 Gm'] }),
    ).not.toBeNull();
    expect(
      match('cream 15g absentword', {
        names: ['Fucidin Cream'],
        details: ['15 Gm'],
      }),
    ).toBeNull();
  });
  it('does not fuzzy-correct numbers, decimal strength, dosage forms or short names', () => {
    expect(
      match('isotroin 10', {
        names: ['Isotroin 20 Capsule'],
        strength: '20mg',
        details: ['10 Capsules'],
      }),
    ).toBeNull();
    expect(
      match('isotroin 10mg', { names: ['Isotroin 100mg Capsule'] }),
    ).toBeNull();
    expect(match('revize 0.025%', { names: ['Revize 0.04% Gel'] })).toBeNull();
    expect(match('t bact cream', { names: ['T Bact Ointment'] })).toBeNull();
    expect(
      match('momate cream', { names: ['Momate Creamy Lotion'] }),
    ).toBeNull();
    expect(match('pan', { names: ['Pin Tablet'] })).toBeNull();
    expect(match('12345', { names: ['Other'], codes: ['12346'] })).toBeNull();
    expect(match('B-24', { names: ['Other'], codes: ['B-24001'] })?.kind).toBe(
      'code',
    );
    expect(
      match('photostable pro+', { names: ['Photostable Pro Sunscreen'] }),
    ).toBeNull();
  });
  it('ranks the closer spelling above a different brand even when strength is in another field', () => {
    const closer = match('isotrion 10mg', {
      names: ['Isotroin 10 Capsule'],
      strength: '10mg',
      details: ['10mg'],
    })!;
    const farther = match('isotrion 10mg', {
      names: ['Isotriz 10mg Capsule'],
    })!;
    expect(closer.score).toBeGreaterThan(farther.score);
  });
  it('honors name and ingredient mode without falling back to the other field', () => {
    const p = {
      names: ['Dolo 650 Tablet'],
      ingredients: ['Paracetamol 650mg'],
    };
    expect(match('paracetmaol', p, 'ingredient')?.kind).toBe('fuzzy');
    expect(match('paracetamol', p, 'name')).toBeNull();
    expect(match('dolo', p, 'ingredient')).toBeNull();
  });
  it('keeps pack dimensions and loose units distinct', () => {
    expect(searchPackKey('bottle of 30 ml Solution')).toBe('30:ml');
    expect(searchPackKey('30 g')).not.toBe(searchPackKey('30 ml'));
    expect(searchPackKey('strip of 10')).toBe(searchPackKey('10 Tablets'));
    expect(searchPackKey('1 tablet; source pack 10 Tablet')).not.toBe(
      searchPackKey('10 Tablets'),
    );
    expect(searchPackKey('0')).toBeNull();
    expect(searchPackKey('2 x 30ml')).toBeNull();
    expect(searchPackKey('1 loose unit; source pack 30ml')).not.toBe(
      searchPackKey('30ml'),
    );
  });
  it('bounds query work and never changes input objects', () => {
    expect(() => checkedProductQuery('a'.repeat(201))).toThrow(
      '200 characters',
    );
    const product = Object.freeze({
      names: Object.freeze(['Tyrodin Cream']) as unknown as string[],
    });
    expect(match('tyrodni', product)).not.toBeNull();
  });
  it('finds part of a recorded name with its code and "|" separator, and still refuses a different dose', () => {
    const flutas = { names: ['Tab. Flutas 150 mg'], aliases: ['13 74 | Flutas 150Mg(Pc)'] };
    const found = (query: string) => {
      const hit = match(query, flutas);
      return hit && [hit.kind, hit.matchedText];
    };
    expect(['13 74 | Flutas', 'Flutas', '| Flutas', '74 |', 'Tab. Flutas 150', '13 74 Flutas'].map(found)).toEqual([
      ['prefix', '13 74 | Flutas 150Mg(Pc)'],
      ['phrase', 'Tab. Flutas 150 mg'],
      ['phrase', 'Tab. Flutas 150 mg'],
      ['phrase', '13 74 | Flutas 150Mg(Pc)'],
      ['prefix', 'Tab. Flutas 150 mg'],
      ['prefix', '13 74 | Flutas 150Mg(Pc)'],
    ]);
    expect(['Flutas 50', 'Flutas 74', '13 Flutas', 'Tab. Flutas 50'].map(found)).toEqual([null, null, null, null]);
  });
  it('treats quotes, wildcards, slashes and operators in a query as plain text', () => {
    const products = [
      { names: ['Tab. Flutas 150 mg'], aliases: ['13 74 | Flutas 150Mg(Pc)'] },
      { names: ['Adapalene 0.1% gel'] },
      { names: ["Johnson's baby lotion"] },
      { names: ['Cap. Antoxid-HC'] },
    ];
    const names = (query: string) => products.filter((p) => match(query, p)).map((p) => p.names[0]);
    expect(['"', '%', '_', '\\', "'", '|', '&', '!', '(', ')', '%_%', ".*", "' OR 1=1 --"].map(names)).toEqual([
      [], ['Adapalene 0.1% gel'], [], [], [], [], [], [], [], [], ['Adapalene 0.1% gel'], [], [],
    ]);
    expect(names('"Flutas"')).toEqual(['Tab. Flutas 150 mg']);
    expect(names("johnson's")).toEqual(["Johnson's baby lotion"]);
    expect(names('(Antoxid)')).toEqual(['Cap. Antoxid-HC']);
    expect(names('0.1%')).toEqual(['Adapalene 0.1% gel']);
  });
  it('only omits the explicit supplier annotation for OCR suggestion lookup', () => {
    expect(ocrProductSearchQuery('FOLITRAX 7.5MG(DPC)')).toEqual({
      query: 'FOLITRAX 7.5MG',
      notes: [expect.stringContaining('(DPC)')],
    });
    expect(ocrProductSearchQuery('Medicine (SR) 5MG')).toEqual({
      query: 'Medicine (SR) 5MG',
      notes: [],
    });
    expect(
      match('Tyrodin ESR Tab.', { names: ['Tyrodin FSR Tablet'] }),
    ).toBeNull();
  });
  it('finds a partial match for noisy bill names only when asked, ranked below every strict match', () => {
    const catalogue = [
      { names: ['Cetaphil Gentle Skin Cleanser 125ml'] },
      { names: ['Dolo 650 Tablet'] },
      { names: ['Augmentin 625 Duo Tablet'] },
      { names: ['Brufen 400 Tablet'] },
    ];
    const best = (q: string) =>
      catalogue
        .map((p) => ({ p, m: match(q, p, 'name', { partial: true }) }))
        .filter((r) => r.m)
        .sort((a, b) => b.m!.score - a.m!.score)[0]?.p.names[0];
    expect(match('CETAPHIL GNTL SKN CLNSR 125ML 1S', catalogue[0], 'name')).toBeNull();
    expect(best('CETAPHIL GNTL SKN CLNSR 125ML 1S')).toBe('Cetaphil Gentle Skin Cleanser 125ml');
    expect(best('DOLO-650 TAB 15S')).toBe('Dolo 650 Tablet');
    expect(best('AUGMNTIN DUO 625MG TABS 10S')).toBe('Augmentin 625 Duo Tablet');
    const dolo = match('DOLO 650 TAB 15S', catalogue[1], 'name', { partial: true })!;
    expect(dolo.kind).toBe('partial');
    expect(dolo.corrections).toEqual(['not on product: 15 s']);
    expect(dolo.score).toBeLessThan(match('dolo', catalogue[1], 'name')!.score);
    expect(dolo.score).toBeLessThan(match('dloo', catalogue[1], 'name')!.score);
    expect(match('XYZ 15S', catalogue[1], 'name', { partial: true })).toBeNull();
    const partial = (q: string, names: string[], strength?: string) => match(q, { names, strength }, 'name', { partial: true });
    expect(partial('Augmentin 625mg', ['Augmentin 375mg Tablet'])).toBeNull();
    expect(partial('DOLO 650 TAB', ['Dolo 500 Tablet'])).toBeNull();
    expect(partial('BETNOVATE N CREAM', ['Betnovate C Cream'])).toBeNull();
    expect(partial('CANDID B CREAM 15G', ['Candid Cream'])).toBeNull();
    expect(partial('CANDID CREAM 15G', ['Candid B Cream'])).toBeNull();
    expect(partial('AUGMENTIN 625', ['Augmentin 625 Duo Tablet'])!.kind).toBe('prefix');
    expect(productVariantConflict('AUGMENTIN 625', ['Augmentin 625 Duo Tablet'])).toBe(true);
    expect(productVariantConflict('BETNOVATE CREAM', ['Betnovate C Cream'])).toBe(true);
    expect(productVariantConflict('BETNOVATE N CREAM', ['Betnovate C Cream'])).toBe(true);
    expect(productVariantConflict('DOLO-650 TAB 15S', ['Dolo 650 Tablet'])).toBe(false);
    expect(productVariantConflict('AUGMNTIN DUO 625MG TABS 10S', ['Augmentin 625 Duo Tablet'])).toBe(false);
    expect(match('betnovate n cream', { names: ['Betnovate C Cream'] }, 'name')).toBeNull();
    expect(match('betnovate c', { names: ['Betnovate C Cream'] }, 'name')).not.toBeNull();
    expect(match('pan d', { names: ['Pan D Capsule'] }, 'name')).not.toBeNull();
    expect(partial('HIMALAYA BABY LOTION', ['Johnsons Baby Lotion'])).toBeNull();
    expect(partial('AMOX 500 CAP', ['Ambroxol 30mg Syrup'])).toBeNull();
    expect(partial('PAN-40 TAB 15S', ['Pan 20 Tablet'])).toBeNull();
    expect(partial('PAN-40 TAB 15S', ['Pan 40 Tablet'])!.kind).toBe('partial');
    expect(productStrengthConflict('DOLO-650 TAB 15S', { names: ['Dolo 650 Tablet'], strength: '650mg' })).toBe(false);
    expect(productStrengthConflict('DOLO 500 TAB 15S', { names: ['Dolo 650 Tablet'], strength: '650mg' })).toBe(true);
    const long = Array.from({ length: 23 }, (_, i) => `word${i}`).join(' ');
    expect(partial(`dolo ${long} zzzz`, [`Dolo ${long}`])!.score).toBeLessThan(4000);
    expect(match('650 tablet', catalogue[1], 'name', { partial: true })).not.toBeNull();
  });
  it('reads an abbreviation that keeps the first letter and half of the letters as its word', () => {
    const partial = (q: string, name: string) => match(q, { names: [name] }, 'name', { partial: true })!;
    expect(partial('CETAPHIL GNTL SKN CLNSR', 'Cetaphil Gentle Skin Cleanser').corrections).toEqual([]);
    expect(partial('CALPOL SYP', 'Calpol Syrup').corrections).toEqual([]);
    expect(partial('AKOSMA BAG', 'Akosma Bandage Gel').corrections).toEqual(['not on product: bag']);
  });
  it('flags a partial match whose only matching name word is the brand', () => {
    const partial = (q: string, name: string) => match(q, { names: [name] }, 'name', { partial: true })!;
    expect(partial('AKOSMA PROMO TOTE BAG', 'Akosma Sample Sunscreen Gel')).toMatchObject({ kind: 'partial', brandOnly: true });
    expect(partial('CETAPHIL GNTL SKN CLNSR 125ML 1S', 'Cetaphil Gentle Skin Cleanser 125ml').brandOnly).toBeUndefined();
    expect(partial('DOLO-650 TAB 15S', 'Dolo 650 Tablet').brandOnly).toBeUndefined();
    expect(partial('AKOSMA SAMPLE TOTE BAG', 'Akosma Sample Sunscreen Gel').brandOnly).toBeUndefined();
  });
});
