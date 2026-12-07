import {
  buildAstmFrames,
  buildAstmOrderText,
  buildAstmResultText,
  parseAstmMessage,
  readAstmFrame,
} from '../protocol/astm/astm-codec';

describe('ASTM E1394 codec', () => {
  it('parses built result text (H/P/O/R/L)', () => {
    const text = buildAstmResultText(
      {
        sampleId: 'SAMPLE-42',
        patient: { id: 'P-7', name: 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ', birthDate: '1980-05-17', sex: 'M' },
        results: [
          { testCode: 'GLU', testName: 'Glucose', value: '95', unit: 'mg/dL', refLow: 70, refHigh: 110, status: 'F' },
          { testCode: 'HGB', testName: 'Hemoglobin', value: '17.2', unit: 'g/dL', refLow: 12, refHigh: 16, abnormalFlag: 'H' },
        ],
      },
      { now: new Date('2026-01-02T03:04:05Z') },
    );

    const parsed = parseAstmMessage(text);
    expect(parsed.sampleId).toBe('SAMPLE-42');
    expect(parsed.patient?.id).toBe('P-7');
    expect(parsed.patient?.name).toBe('ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ');
    expect(parsed.patient?.birthDate).toBe('1980-05-17T00:00:00.000Z');
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0]).toMatchObject({
      testCode: 'GLU',
      testName: 'Glucose',
      value: '95',
      numericValue: 95,
      unit: 'mg/dL',
      refLow: 70,
      refHigh: 110,
      status: 'F',
    });
    expect(parsed.results[1].abnormalFlag).toBe('H');
  });

  it('parses a raw ASTM sample with 5-part test id and 70^110 reference', () => {
    const raw = [
      'H|\\^&|||Alinity^1.0|||||||P|E1394-97|20260102030405',
      'P|1||P-9||DOE^JOHN||19700101|M',
      'O|1|S-1||^^^GLU^Glucose|R||||||||||F',
      'R|1|^^^GLU^Glucose|5.4|mmol/L|3.9^5.5|N||F||||20260102030405',
      'L|1|N',
    ].join('\r');

    const parsed = parseAstmMessage(raw);
    expect(parsed.sampleId).toBe('S-1');
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0]).toMatchObject({
      testCode: 'GLU',
      testName: 'Glucose',
      numericValue: 5.4,
      unit: 'mmol/L',
      refLow: 3.9,
      refHigh: 5.5,
      abnormalFlag: 'N',
      observedAt: '2026-01-02T03:04:05.000Z',
    });
  });

  it('builds an order with test codes and sample id', () => {
    const text = buildAstmOrderText(
      {
        orderCode: 'ORD-1',
        sampleId: 'S-100',
        patient: { id: 'P-1', name: 'DOE JOHN' },
        tests: [{ code: 'GLU', name: 'Glucose' }, { code: 'HGB' }],
      },
      { controlId: 'CTRL1' },
    );

    expect(text).toContain('H|\\^&');
    expect(text).toContain('CTRL1');
    expect(text).toContain('S-100');
    expect(text).toContain('^^^GLU^Glucose');
    expect(text).toContain('^^^HGB^');
    expect(text.trim().endsWith('L|1|N')).toBe(true);
  });

  it('round-trips low-level frames with checksum', () => {
    const text = 'H|\\^&|||X\rP|1||P1\rL|1|N\r';
    const frames = buildAstmFrames(text, { checksum: true, frameSize: 20 });
    expect(frames.length).toBeGreaterThan(1);

    let remainder = Buffer.concat(frames);
    const texts: string[] = [];
    for (;;) {
      const result = readAstmFrame(remainder, true);
      if (!result) break;
      expect(result.frame.checksumValid).toBe(true);
      texts.push(result.frame.text);
      remainder = remainder.subarray(result.bytesConsumed);
    }
    expect(remainder.length).toBe(0);
    expect(texts.join('')).toBe(text);
  });

  it('supports frames without checksum', () => {
    const frames = buildAstmFrames('H|\\^&|||X\r', { checksum: false, frameSize: 100 });
    const result = readAstmFrame(frames[0], false);
    expect(result?.frame.text).toBe('H|\\^&|||X\r');
  });
});
