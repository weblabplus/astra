import {
  buildHl7Ack,
  buildHl7OrderMessage,
  buildHl7ResultMessage,
  parseHl7Message,
  parseHl7Results,
  readMllpFrame,
  wrapMllp,
} from '../protocol/hl7/hl7-codec';

describe('HL7 v2 codec', () => {
  it('builds and parses ORU^R01 with OBX results', () => {
    const raw = buildHl7ResultMessage(
      {
        sampleId: 'S-777',
        orderCode: 'ORD-777',
        patient: { id: 'P-1', name: 'DOE JOHN', birthDate: '1985-02-03', sex: 'M' },
        results: [
          { testCode: 'GLU', testName: 'Glucose', value: '95', unit: 'mg/dL', refLow: 70, refHigh: 110, status: 'F' },
          { testCode: 'K', testName: 'Potassium', value: '5.9', unit: 'mmol/L', refLow: 3.5, refHigh: 5.1, abnormalFlag: 'H' },
        ],
      },
      { controlId: 'MSG42', now: new Date(2026, 0, 2, 3, 4, 5) },
    );

    const message = parseHl7Message(raw);
    expect(message.messageType).toBe('ORU');
    expect(message.triggerEvent).toBe('R01');
    expect(message.controlId).toBe('MSG42');

    const parsed = parseHl7Results(raw);
    expect(parsed.sampleId).toBe('S-777');
    expect(parsed.patient?.id).toBe('P-1');
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0]).toMatchObject({
      testCode: 'GLU',
      testName: 'Glucose',
      value: '95',
      numericValue: 95,
      unit: 'mg/dL',
      refLow: 70,
      refHigh: 110,
    });
    expect(parsed.results[1].abnormalFlag).toBe('H');
  });

  it('parses a raw ORU message', () => {
    const raw = [
      'MSH|^~\\&|ALINITY|LAB|LIS|LAB|20260102030405||ORU^R01|C-1|P|2.5',
      'PID|1||P-9||DOE^JOHN||19700101|M',
      'OBR|1|ORD-9|S-9|PANEL||20260102030405',
      'OBX|1|NM|^^^GLU^Glucose||5.4|mmol/L|3.9-5.5|N|||F|||20260102030405',
    ].join('\r');

    const parsed = parseHl7Results(raw);
    expect(parsed.controlId).toBe('C-1');
    expect(parsed.sampleId).toBe('S-9');
    expect(parsed.results[0]).toMatchObject({
      testCode: 'GLU',
      numericValue: 5.4,
      refLow: 3.9,
      refHigh: 5.5,
      observedAt: '2026-01-02T03:04:05.000Z',
    });
  });

  it('builds OML^O21 order message with one OBR per test', () => {
    const raw = buildHl7OrderMessage(
      {
        orderCode: 'ORD-5',
        sampleId: 'S-5',
        patient: { id: 'P-5', name: 'DOE JANE' },
        tests: [{ code: 'GLU', name: 'Glucose' }, { code: 'HGB', name: 'Hemoglobin' }],
      },
      { controlId: 'ORDCTRL' },
    );

    const message = parseHl7Message(raw);
    expect(message.messageType).toBe('OML');
    expect(message.triggerEvent).toBe('O21');
    expect(message.controlId).toBe('ORDCTRL');
    const obr = message.segments.filter((s) => s.id === 'OBR');
    expect(obr).toHaveLength(2);
    expect(raw).toContain('ORD-5');
    expect(raw).toContain('S-5');
    expect(raw).toContain('GLU^Glucose');
  });

  it('builds ACK that echoes the inbound control id', () => {
    const inbound = parseHl7Message(
      'MSH|^~\\&|A|B|C|D|20260102030405||ORU^R01|CTRL-9|P|2.5\rOBX|1|NM|GLU||95|mg/dL',
    );
    const ack = parseHl7Message(buildHl7Ack(inbound));
    expect(ack.messageType).toBe('ACK');
    const msa = ack.segments.find((s) => s.id === 'MSA');
    expect(msa?.fields[1]).toBe('AA');
    expect(msa?.fields[2]).toBe('CTRL-9');
  });

  it('round-trips MLLP framing', () => {
    const message = 'MSH|^~\\&|A|B|C|D|20260102030405||ACK|1|P|2.5\rMSA|AA|1\r';
    const buffer = wrapMllp(message);
    const result = readMllpFrame(buffer);
    expect(result?.message).toBe(message);
    expect(result?.bytesConsumed).toBe(buffer.length);
  });

  it('reads one frame and leaves the remainder', () => {
    const first = wrapMllp('MSH|^~\\&|A|B|C|D|||ACK|1\r');
    const second = wrapMllp('MSH|^~\\&|A|B|C|D|||ACK|2\r');
    const buffer = Buffer.concat([first, second]);
    const parsed = readMllpFrame(buffer);
    expect(parsed?.bytesConsumed).toBe(first.length);
    expect(parsed?.message).toContain('ACK|1');
  });
});
