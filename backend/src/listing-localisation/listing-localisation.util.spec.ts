import { listingSite, writingRules } from '../common/marketplaces/listing-locale.js';
import { localisationProblems, localisationPrompt, shortenTitle, type CanonicalPart } from './listing-localisation.util.js';

const part: CanonicalPart = {
  sku: 'SKU-1',
  title: '2012-2018 Audi A6 Front Left Fog Light 8T0941699E OEM Used',
  description: null,
  brand: 'Audi',
  mpn: '8T0941699E',
  oemPartNumber: null,
  partType: 'Fog Light',
  placement: 'Front Left',
  material: null,
  color: null,
  features: null,
  condition: 'Used',
  donorVehicle: null,
  vehicles: ['Audi A6 2012-2018'],
};

const german = {
  title: 'Audi A6 2012-2018 Nebelscheinwerfer vorne links 8T0941699E Original Gebraucht',
  description:
    '<h3>Artikelbeschreibung</h3><p>Gebrauchter originaler Nebelscheinwerfer für vorne links, Teilenummer 8T0941699E. Bitte Bilder und Teilenummer vergleichen.</p>',
  partType: 'Nebelscheinwerfer',
};

describe('listing localisation', () => {
  it('reads UK and GB as one site and rejects unknown ones', () => {
    expect(listingSite('UK')).toBe('GB');
    expect(listingSite('EBAY_GB')).toBe('GB');
    expect(listingSite('EBAY_MOTORS_US')).toBe('US');
    expect(listingSite('EBAY_FR')).toBeNull();
    expect(writingRules('DE')[0]).toContain('German');
  });

  it('puts the site rules and only known facts in the prompt', () => {
    const { system, user } = localisationPrompt(part, 'GB');
    expect(system).toContain('British English');
    expect(user).toContain('bonnet');
    expect(user).toContain('8T0941699E');
    expect(user).not.toContain('"material"');
    expect(user).not.toContain('SKU-1');
  });

  it('accepts a German version', () => {
    expect(localisationProblems(german, part, 'DE')).toEqual([]);
  });

  it('refuses English text for Germany', () => {
    const problems = localisationProblems(
      { ...german, title: 'Audi A6 Front Left Fog Light 8T0941699E OEM Used' },
      part,
      'DE',
    );
    expect(problems.join(' ')).toMatch(/in German/);
  });

  it('refuses a lost part number, invented codes and years, and shipping terms', () => {
    const problems = localisationProblems(
      {
        title: 'Audi A6 2008 Fog Light Genuine Used',
        description: '<p>Genuine used fog light, also fits part 4G0998877A. Free shipping and returns policy applies to it.</p>',
        partType: 'Fog Light',
      },
      part,
      'AU',
    ).join(' ');
    expect(problems).toContain('8T0941699E');
    expect(problems).toContain('4G0998877A');
    expect(problems).toContain('2008');
    expect(problems).toContain('shipping');
  });

  it('refuses a side and claims the facts do not give', () => {
    const noSide = { ...part, title: 'Audi A6 Fog Light 8T0941699E', placement: null };
    const problems = localisationProblems(
      {
        ...german,
        description: german.description.replace('</p>', ' Technisch einwandfrei.</p>'),
      },
      noSide,
      'DE',
    ).join(' ');
    expect(problems).toContain('side');
    expect(problems).toContain('tested');
  });

  it('shortens filler and refuses a cut year range', () => {
    const long = 'Audi A6 A7 S6 S7 2012-2018 Steuergerätabdeckung Motor 4G1907613A Original Gebraucht';
    expect(shortenTitle(long).length).toBeLessThanOrEqual(80);
    expect(shortenTitle(long)).toContain('4G1907613A');
    const cut = { ...german, title: german.title.replace('2012-2018', '2012-17') };
    expect(localisationProblems(cut, part, 'DE').join(' ')).toContain('four digits');
  });

  it('refuses American words on the British site but allows them in a model name', () => {
    const description =
      '<p>Genuine used fog light for the front left, part number 8T0941699E. Compare the photos before you buy it.</p>';
    const bad = { title: 'Audi A6 Fender Fog Light 8T0941699E Genuine Used', description, partType: 'Fog Light' };
    expect(localisationProblems(bad, part, 'GB').join(' ')).toContain('American');
    const named = { ...bad, title: 'Audi A6 Center Sport Fog Light 8T0941699E Genuine Used' };
    expect(
      localisationProblems(named, { ...part, vehicles: ['Audi A6 Center Sport 2012-2018'] }, 'GB'),
    ).toEqual([]);
  });
});
