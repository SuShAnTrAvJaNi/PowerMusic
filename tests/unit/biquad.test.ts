import { describe, expect, it } from 'vitest';
import { Biquad, biquadMagnitudeDb, designBiquad } from '../../src/dsp/biquad';

const SR = 48000;

describe('biquad design', () => {
  it('peaking filter reaches its nominal gain at the centre frequency', () => {
    const c = designBiquad('peaking', 1000, 6, 1, SR);
    expect(biquadMagnitudeDb(c, 1000, SR)).toBeCloseTo(6, 2);
    expect(Math.abs(biquadMagnitudeDb(c, 20, SR))).toBeLessThan(0.1);
  });

  it('low-pass has unity passband gain at DC', () => {
    const c = designBiquad('lowpass', 2000, 0, 0.71, SR);
    expect(biquadMagnitudeDb(c, 1, SR)).toBeCloseTo(0, 2);
  });

  it('high-pass rejects DC and passes high frequencies', () => {
    const c = designBiquad('highpass', 1000, 0, 0.71, SR);
    expect(biquadMagnitudeDb(c, 1, SR)).toBeLessThan(-40);
    expect(biquadMagnitudeDb(c, 20000, SR)).toBeCloseTo(0, 0);
  });

  it('low shelf reaches the requested gain well below the corner', () => {
    const c = designBiquad('lowshelf', 200, 9, 0.71, SR);
    expect(biquadMagnitudeDb(c, 20, SR)).toBeCloseTo(9, 0);
  });

  it('keeps coefficients finite at the upper frequency limit', () => {
    const c = designBiquad('peaking', 30000, 15, 12, SR);
    for (const value of Object.values(c)) expect(Number.isFinite(value)).toBe(true);
  });
});

describe('biquad runtime', () => {
  it('direct form I and transposed direct form II agree', () => {
    const coefficients = designBiquad('lowshelf', 60, 12, 0.71, SR);
    const df1 = new Biquad('df1');
    const tdf2 = new Biquad('tdf2');
    df1.setCoefficients(coefficients);
    tdf2.setCoefficients(coefficients);
    let seed = 1;
    for (let i = 0; i < 2000; i++) {
      seed = (seed * 16807) % 2147483647;
      const x = seed / 2147483647 - 0.5;
      expect(Math.abs(df1.process(x) - tdf2.process(x))).toBeLessThan(1e-9);
    }
  });

  it('reset clears state', () => {
    const filter = new Biquad('df1');
    filter.setCoefficients(designBiquad('lowpass', 500, 0, 0.71, SR));
    filter.process(1);
    filter.reset();
    expect(filter.process(0)).toBe(0);
  });
});
