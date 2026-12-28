import { expect } from 'chai';
import { InMemoryDiagLogger } from '../../../tests/utils/index.ts';
import { DEFAULT_LIMITS, EmbraceLimitManager } from './index.ts';

describe('EmbraceLimitManager limitConversion', () => {
  let diag: InMemoryDiagLogger;
  let limitManager: EmbraceLimitManager;

  beforeEach(() => {
    diag = new InMemoryDiagLogger();
    limitManager = new EmbraceLimitManager({ diag, ...DEFAULT_LIMITS });
  });

  it('should return a conversion within the limits, with its values as strings', () => {
    expect(
      limitManager.limitConversion('checkout', {
        total: 99.5,
        currency: 'USD',
        express: true,
      }),
    ).to.deep.equal({
      type: 'checkout',
      attributes: { total: '99.5', currency: 'USD', express: 'true' },
    });
    expect(limitManager.getDiagnosticCounts()).to.deep.equal({});
  });

  it('should return very large numbers and NaN as strings', () => {
    expect(
      limitManager.limitConversion('checkout', {
        past64Bits: 2 ** 64,
        exponent: 1e21,
        notANumber: Number.NaN,
      }),
    ).to.deep.equal({
      type: 'checkout',
      attributes: {
        past64Bits: '18446744073709552000',
        exponent: '1e+21',
        notANumber: 'NaN',
      },
    });
  });

  it('should drop conversions after the first 100 until reset', () => {
    for (let i = 0; i < 100; i++) {
      expect(limitManager.limitConversion('checkout', {})).to.not.equal(
        'dropped',
      );
    }

    expect(limitManager.limitConversion('checkout', {})).to.equal('dropped');
    expect(limitManager.getDiagnosticCounts()).to.deep.equal({
      'emb.app.applied_limit.conversion.drop.count': 1,
    });

    limitManager.reset();
    expect(limitManager.limitConversion('checkout', {})).to.not.equal(
      'dropped',
    );
  });

  it('should count conversions apart from logs', () => {
    for (let i = 0; i < 101; i++) {
      limitManager.limitLog('info', 'info', {});
    }
    expect(limitManager.limitConversion('checkout', {})).to.not.equal(
      'dropped',
    );
  });

  it('should truncate a type longer than 128 characters', () => {
    expect(limitManager.limitConversion('t'.repeat(129), {})).to.deep.equal({
      type: 't'.repeat(128),
      attributes: {},
    });
    expect(limitManager.getDiagnosticCounts()).to.deep.equal({
      'emb.app.applied_limit.conversion_type.truncate_string.count': 1,
    });
  });

  it('should keep the first 100 attributes', () => {
    const entries = Array.from({ length: 101 }, (_, index) => [
      `key-${index.toString()}`,
      'value',
    ]);

    expect(
      limitManager.limitConversion('checkout', Object.fromEntries(entries)),
    ).to.deep.equal({
      type: 'checkout',
      attributes: Object.fromEntries(entries.slice(0, 100)),
    });
    expect(limitManager.getDiagnosticCounts()).to.deep.equal({
      'emb.app.applied_limit.conversion.truncate_attributes.count': 1,
    });
  });

  it('should truncate attribute keys to 128 characters and values to 1024', () => {
    expect(
      limitManager.limitConversion('checkout', {
        ['k'.repeat(129)]: 'v'.repeat(1025),
      }),
    ).to.deep.equal({
      type: 'checkout',
      attributes: { ['k'.repeat(128)]: 'v'.repeat(1024) },
    });
    expect(limitManager.getDiagnosticCounts()).to.deep.equal({
      'emb.app.applied_limit.conversion_attribute_key.truncate_string.count': 1,
      'emb.app.applied_limit.conversion_attribute_value.truncate_string.count': 1,
    });
  });
});
