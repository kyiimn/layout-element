import { describe, expect, it } from 'vitest';
import {
  isLegacyCmykColor,
  isValidMixedInkSpotComponent,
  normalizeSpotColorantName,
  sanitizeSwatchForSerialization,
  ColorResolver,
} from '../color-resolver';
import { labD50ToSrgb } from '../color-conversion';
import { normalizeDocumentData } from '../document-normalize';
import { INVALID_ALIAS_TARGETS } from '../ink-alias';
import { SYSTEM_SWATCH_NAMES, type CMYKColorSet, type ColorSwatchEntry } from '../../types';

describe('WU-P15-05: layout-element swatch core parity & Patch 15 guards', () => {
  it('locks INVALID_ALIAS_TARGETS and SYSTEM_SWATCH_NAMES contracts', () => {
    expect(INVALID_ALIAS_TARGETS.has('[None]')).toBe(true);
    expect(INVALID_ALIAS_TARGETS.has('[Paper]')).toBe(true);
    expect(INVALID_ALIAS_TARGETS.has('[Black]')).toBe(true);
    expect(INVALID_ALIAS_TARGETS.has('[Registration]')).toBe(true);
    expect(INVALID_ALIAS_TARGETS.has('All')).toBe(true);
    expect(INVALID_ALIAS_TARGETS.has('None')).toBe(true);
    expect(SYSTEM_SWATCH_NAMES.size).toBe(4);
  });

  it('rejects non-finite legacy CMYK colors (P1-L2)', () => {
    expect(isLegacyCmykColor({ c: 0, m: 0, y: 0, k: 255 })).toBe(true);
    expect(isLegacyCmykColor({ c: Number.NaN, m: 0, y: 0, k: 0 })).toBe(false);
    expect(isLegacyCmykColor({ c: Number.POSITIVE_INFINITY, m: 0, y: 0, k: 0 })).toBe(false);
    expect(isLegacyCmykColor({ c: 0, m: Number.NEGATIVE_INFINITY, y: 0, k: 0 })).toBe(false);
  });

  it('clones non-base swatches and handles cmyk: null safely in sanitizeSwatchForSerialization (P1-L1, P1-L2)', () => {
    const legacy = { c: 10, m: 20, y: 30, k: 40 };
    const sanitizedLegacy = sanitizeSwatchForSerialization(legacy);
    expect(sanitizedLegacy).toEqual(legacy);
    expect(sanitizedLegacy).not.toBe(legacy);

    const tint: ColorSwatchEntry = { kind: 'tint', parentName: 'SpotA', tint: 50 };
    const sanitizedTint = sanitizeSwatchForSerialization(tint);
    expect(sanitizedTint).toEqual(tint);
    expect(sanitizedTint).not.toBe(tint);

    const mix: ColorSwatchEntry = {
      kind: 'mixed-ink',
      components: [{ type: 'spot', name: 'SpotA', tint: 50 }],
    };
    const sanitizedMix = sanitizeSwatchForSerialization(mix);
    expect(sanitizedMix).toEqual(mix);
    expect(sanitizedMix).not.toBe(mix);
    if ('kind' in sanitizedMix && sanitizedMix.kind === 'mixed-ink') {
      expect(sanitizedMix.components[0]).not.toBe(mix.components[0]);
    }

    const nullCmykBase = {
      kind: 'base',
      colorType: 'spot',
      colorModel: 'lab',
      cmyk: null,
      lab: { l: 50, a: 20, b: 30 },
      spotName: 'PANTONE 185 C',
    } as unknown as ColorSwatchEntry;
    expect(() => sanitizeSwatchForSerialization(nullCmykBase)).toThrow(RangeError);
    const omittedCmykLab = {
      kind: 'base',
      colorType: 'spot',
      colorModel: 'lab',
      lab: { l: 50, a: 20, b: 30 },
      spotName: 'PANTONE 185 C',
    } as unknown as ColorSwatchEntry;
    const sanitizedOmitted = sanitizeSwatchForSerialization(omittedCmykLab) as Record<string, unknown>;
    expect('cmyk' in sanitizedOmitted).toBe(false);
  });

  it('normalizes and rejects empty, whitespace, and reserved spot names consistently (P1-H2, P1-M2)', () => {
    expect(normalizeSpotColorantName('')).toBeNull();
    expect(normalizeSpotColorantName('   ')).toBeNull();
    expect(normalizeSpotColorantName(' All ')).toBeNull();
    expect(normalizeSpotColorantName(' None ')).toBeNull();
    expect(normalizeSpotColorantName(' cyan ')).toBeNull();
    // Patch 16 WU-P16-02: reject leading/trailing whitespace, control chars, and PDF delimiters
    expect(normalizeSpotColorantName('  PANTONE 185 C  ')).toBeNull();
    expect(normalizeSpotColorantName('Spot\x00Null')).toBeNull();
    expect(normalizeSpotColorantName('Spot\nLine')).toBeNull();
    expect(normalizeSpotColorantName('Spot/Slash')).toBeNull();
    expect(normalizeSpotColorantName('Spot#Hash')).toBeNull();
    expect(normalizeSpotColorantName('PANTONE 185 C')).toBe('PANTONE 185 C');

    const colors: CMYKColorSet = {
      EmptySpot: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: '' },
      SpaceSpot: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: '   ' },
      AllSpot: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: ' All ' },
      NoneSpot: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: ' None ' },
      ValidSpot: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: 'PANTONE 185 C' },
      TintOfValid: { kind: 'tint', parentName: 'ValidSpot', tint: 50 },
    };

    const resolver = new ColorResolver();
    resolver.init(colors);
    expect(resolver.getPrintColorSpec('EmptySpot').kind).toBe('process');
    expect(resolver.getPrintColorSpec('SpaceSpot').kind).toBe('process');
    expect(resolver.getPrintColorSpec('AllSpot').kind).toBe('process');
    expect(resolver.getPrintColorSpec('NoneSpot').kind).toBe('process');
    expect(resolver.getPrintColorSpec('ValidSpot').kind).toBe('spot');

    // Direct spot base only (P1-L5)
    expect(isValidMixedInkSpotComponent(colors, 'ValidSpot')).toBe(true);
    expect(isValidMixedInkSpotComponent(colors, 'TintOfValid')).toBe(false);
    expect(isValidMixedInkSpotComponent(colors, 'EmptySpot')).toBe(false);
    expect(isValidMixedInkSpotComponent(colors, 'AllSpot')).toBe(false);
  });

  it('throws RangeError for non-finite labD50ToSrgb inputs (P1-M7)', () => {
    expect(() => labD50ToSrgb({ l: Number.NaN, a: 0, b: 0 })).toThrow(RangeError);
    expect(() => labD50ToSrgb({ l: 50, a: Number.POSITIVE_INFINITY, b: 0 })).toThrow(RangeError);
    expect(() => labD50ToSrgb({ l: 50, a: 0, b: Number.NEGATIVE_INFINITY })).toThrow(RangeError);
  });

  it('filters invalid mixedInkGroups entries in normalizeDocumentData (P1-L6, WU-P16-03)', () => {
    const doc = normalizeDocumentData({
      colors: {
        SpotValid: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 255, y: 255, k: 0 },
          spotName: 'PANTONE 185 C',
        },
      },
      mixedInkGroups: [
        {
          id: '  ',
          name: 'BadId',
          inks: [{ name: 'Cyan', type: 'process', initialPct: 10, repeat: 1, incrementPct: 10 }],
        },
        {
          id: 'proc-only',
          name: 'ProcessOnlyDropped',
          inks: [{ name: 'Cyan', type: 'process', initialPct: 10, repeat: 2, incrementPct: 10 }],
        },
        {
          id: 'g1',
          name: 'ValidGroup',
          inks: [
            { name: 'Cyan', type: 'process', initialPct: 10, repeat: 2, incrementPct: 10 },
            { name: 'Cyan', type: 'process', initialPct: 20, repeat: 1, incrementPct: 10 },
            { name: 'SpotValid', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: 'Orange', type: 'process', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: 'SpotA', type: 'spot', initialPct: Number.NaN, repeat: 1, incrementPct: 10 },
            { name: 'SpotB', type: 'spot', initialPct: 10, repeat: -1, incrementPct: 10 },
            { name: 'SpotC', type: 'spot', initialPct: 10, repeat: 1.5, incrementPct: 10 },
            { name: '__proto__', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: '[Paper]', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: 'All', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
          ],
        },
      ],
    } as unknown as Parameters<typeof normalizeDocumentData>[0]);

    expect(doc.mixedInkGroups).toHaveLength(1);
    expect(doc.mixedInkGroups?.[0]?.inks.map((i) => i.name)).toEqual(['Cyan', 'SpotValid']);
  });

  it('filters duplicate group.id, padded ink.name, and ramps > 100% (WU-P15.1-01 / P15-L2)', () => {
    const doc = normalizeDocumentData({
      colors: {
        SpotOK: {
          kind: 'base',
          colorType: 'spot',
          colorModel: 'cmyk',
          cmyk: { c: 0, m: 255, y: 255, k: 0 },
          spotName: 'PANTONE 485 C',
        },
      },
      mixedInkGroups: [
        {
          id: 'dup',
          name: 'First',
          inks: [
            { name: 'Cyan', type: 'process', initialPct: 10, repeat: 2, incrementPct: 20 },
            { name: 'SpotOK', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: ' PANTONE 185 C ', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: 'SpotOver', type: 'spot', initialPct: 60, repeat: 3, incrementPct: 20 },
          ],
        },
        {
          id: 'dup',
          name: 'Second',
          inks: [
            { name: 'Magenta', type: 'process', initialPct: 10, repeat: 1, incrementPct: 10 },
            { name: 'SpotOK', type: 'spot', initialPct: 10, repeat: 1, incrementPct: 10 },
          ],
        },
      ],
    } as unknown as Parameters<typeof normalizeDocumentData>[0]);

    expect(doc.mixedInkGroups).toHaveLength(1);
    expect(doc.mixedInkGroups?.[0]?.name).toBe('First');
    expect(doc.mixedInkGroups?.[0]?.inks.map((i) => i.name)).toEqual(['Cyan', 'SpotOK']);
  });

  it('handles Lab spot without cmyk safely in ColorResolver without fallbackCmyk: {} (WU-P16-01 / T1-H1)', () => {
    const sanitized = sanitizeSwatchForSerialization({
      kind: 'base',
      colorType: 'spot',
      colorModel: 'lab',
      lab: { l: 50, a: 20, b: 30 },
      spotName: 'LabSpot',
    } as unknown as ColorSwatchEntry);
    const resolver = new ColorResolver();
    resolver.init({ LabSpot: sanitized });
    expect(() => resolver.get('LabSpot')).not.toThrow();
    const spec = resolver.getPrintColorSpec('LabSpot');
    expect(spec.kind).toBe('spot');
    if (spec.kind === 'spot' && spec.alternate.model === 'lab') {
      expect('fallbackCmyk' in spec.alternate).toBe(false);
    }
  });

  it('propagates overprintMode for [Registration] and merges duplicate mixed-ink spotName numerically (WU-P16-04, WU-P16-05)', () => {
    const resolver = new ColorResolver();
    resolver.init({
      Spot1: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 128, m: 0, y: 0, k: 0 }, spotName: 'SharedSpot' },
      Spot2: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 128, m: 0, y: 0, k: 0 }, spotName: 'SharedSpot' },
      Mix: { kind: 'mixed-ink', components: [{ name: 'Spot1', type: 'spot', tint: 60 }, { name: 'Spot2', type: 'spot', tint: 60 }] },
    });
    const regSpec = resolver.getPrintColorSpec('[Registration]', {
      overprint: true,
      inkManager: { defaultOverprintMode: 0 },
    });
    expect(regSpec).toMatchObject({ kind: 'registration', overprint: true, overprintMode: 0 });
    expect(resolver.get('Mix').c).toBe(Math.round(128 * 0.84));
  });

  it('whitelists tint/mixed-ink/lab/bookRef keys and rejects non-finite CMYK in sanitizeSwatchForSerialization (WU-P16-06 / T1-M4)', () => {
    expect(() =>
      sanitizeSwatchForSerialization({ c: Number.NaN, m: 0, y: 0, k: 0 }),
    ).toThrow(RangeError);
    const cleanedTint = sanitizeSwatchForSerialization({
      kind: 'tint',
      parentName: 'Spot1',
      tint: 50,
      extra: true,
    } as unknown as ColorSwatchEntry) as Record<string, unknown>;
    expect('extra' in cleanedTint).toBe(false);
    const cleanedLabArr = sanitizeSwatchForSerialization({
      kind: 'base',
      colorType: 'spot',
      colorModel: 'lab',
      cmyk: { c: 0, m: 0, y: 0, k: 0 },
      lab: [50, 10, -20],
      spotName: 'LabArr',
    } as unknown as ColorSwatchEntry) as Record<string, unknown>;
    expect('lab' in cleanedLabArr).toBe(false);
  });

  it('isolates non-finite CMYK RangeError in normalizeColorSet without crashing (WU-P17-01 / W2-H1)', () => {
    const doc = normalizeDocumentData({
      pages: [],
      colors: {
        BadNaN: { c: Number.NaN, m: 0, y: 0, k: 0 },
        Empty: {} as unknown as ColorSwatchEntry,
        Good: { c: 0, m: 255, y: 0, k: 0 },
      },
    } as unknown as Parameters<typeof normalizeDocumentData>[0]);
    expect(doc.colors).toEqual({ Good: { c: 0, m: 255, y: 0, k: 0 } });
  });

  it('rejects forbidden/padded keys in isValidMixedInkSpotComponent and pre-filters 17-ink & duplicate spotName groups (WU-P17-02 / W2-M1)', () => {
    const colors: CMYKColorSet = {
      SpotA: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: 'BrandRed' },
      SpotB: { kind: 'base', colorType: 'spot', colorModel: 'cmyk', cmyk: { c: 0, m: 255, y: 255, k: 0 }, spotName: 'brandred' },
    };
    expect(isValidMixedInkSpotComponent(colors, 'constructor')).toBe(false);
    expect(isValidMixedInkSpotComponent(colors, ' SpotA ')).toBe(false);
    const doc = normalizeDocumentData({
      colors,
      mixedInkGroups: [
        {
          id: 'tooMany',
          name: 'Seventeen',
          inks: Array.from({ length: 17 }, (_, i) => ({
            name: i === 0 ? 'SpotA' : `Missing${i}`,
            type: 'spot' as const,
            initialPct: 10,
            repeat: 0,
            incrementPct: 0,
          })),
        },
        {
          id: 'dupSpot',
          name: 'DupSpot',
          inks: [
            { name: 'SpotA', type: 'spot', initialPct: 10, repeat: 0, incrementPct: 0 },
            { name: 'SpotB', type: 'spot', initialPct: 20, repeat: 0, incrementPct: 0 },
          ],
        },
      ],
    } as unknown as Parameters<typeof normalizeDocumentData>[0]);
    expect(doc.mixedInkGroups).toHaveLength(1);
    expect(doc.mixedInkGroups?.[0]?.inks.map((i) => i.name)).toEqual(['SpotA']);
  });

  it('falls back safely when Lab coordinates are non-finite in getCSSColor (WU-P17-03 / W2-M2)', () => {
    const resolver = new ColorResolver();
    resolver.init({
      BadLab: {
        kind: 'base',
        colorType: 'spot',
        colorModel: 'lab',
        cmyk: { c: 0, m: 0, y: 0, k: 255 },
        lab: { l: Number.NaN, a: 0, b: 0 },
        spotName: 'BadLab',
      },
    });
    expect(() => resolver.getCSSColor('BadLab')).not.toThrow();
  });

  it('guards _resolveBasePrintSpec, blocks default in mixed-ink, and validates base cmyk in sanitize (WU-P18-02)', () => {
    const resolver = new ColorResolver();
    resolver.init({
      BadProcess: {
        kind: 'base',
        colorType: 'process',
        colorModel: 'cmyk',
        cmyk: { c: Number.NaN, m: 0, y: 0, k: 0 },
      },
      default: {
        kind: 'base',
        colorType: 'spot',
        colorModel: 'cmyk',
        cmyk: { c: 0, m: 255, y: 0, k: 0 },
        spotName: 'DefaultSpot',
      },
    });
    expect(resolver.getPrintColorSpec('BadProcess')).toEqual({
      kind: 'process',
      cmyk: { c: 0, m: 0, y: 0, k: 255 },
    });
    expect(
      isValidMixedInkSpotComponent(
        {
          default: {
            kind: 'base',
            colorType: 'spot',
            colorModel: 'cmyk',
            cmyk: { c: 0, m: 255, y: 0, k: 0 },
            spotName: 'DefaultSpot',
          },
        },
        'default',
      ),
    ).toBe(false);

    expect(() =>
      sanitizeSwatchForSerialization({
        kind: 'base',
        colorType: 'process',
        colorModel: 'cmyk',
        cmyk: null as unknown as { c: number; m: number; y: number; k: number },
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: 'base',
        colorType: 'spot',
        colorModel: 'lab',
        lab: { l: 50, a: 20, b: -10 },
      } as unknown as Parameters<typeof sanitizeSwatchForSerialization>[0]),
    ).not.toThrow();
  });

  it('drops mixedInkGroups referencing missing spots when colors is empty (WU-P18-03 / W3-M3)', () => {
    const doc = normalizeDocumentData({
      pages: [],
      colors: {},
      mixedInkGroups: [
        {
          id: 'g1',
          name: 'G',
          inks: [{ name: 'MissingSpot', type: 'spot', initialPct: 10, repeat: 0, incrementPct: 0 }],
        },
      ],
    } as unknown as Parameters<typeof normalizeDocumentData>[0]);
    expect(doc.mixedInkGroups).toBeUndefined();
  });

  it('aligns normalizeSpotColorantName with core isValidSpotPlateName and rejects non-finite tints (WU-P19-01, WU-P19-03)', () => {
    for (const bad of [
      '__proto__',
      'constructor',
      'prototype',
      'default',
      '[Registration]',
      '[None]',
      '[Paper]',
      '[Black]',
      'Spot/1',
      'Spot#1',
      'Spot\0Null',
      'cyan',
      'all',
    ]) {
      expect(normalizeSpotColorantName(bad)).toBeNull();
    }
    expect(normalizeSpotColorantName('PANTONE 185 C')).toBe('PANTONE 185 C');

    expect(() =>
      sanitizeSwatchForSerialization({
        kind: 'tint',
        parentName: 'SpotA',
        tint: Number.NaN,
      }),
    ).toThrow(RangeError);
    expect(() =>
      sanitizeSwatchForSerialization({
        kind: 'mixed-ink',
        components: [{ type: 'process', name: 'Cyan', tint: Number.POSITIVE_INFINITY }],
      }),
    ).toThrow(RangeError);

    const doc = normalizeDocumentData({
      pages: [],
      colors: {
        BadTint: { kind: 'tint', parentName: 'SpotA', tint: Number.NaN },
        BadMix: { kind: 'mixed-ink', components: [{ type: 'process', name: 'Cyan', tint: Number.POSITIVE_INFINITY }] },
        Good: { c: 0, m: 255, y: 0, k: 0 },
      },
    } as unknown as Parameters<typeof normalizeDocumentData>[0]);
    expect(doc.colors).toEqual({ Good: { c: 0, m: 255, y: 0, k: 0 } });
  });
});
