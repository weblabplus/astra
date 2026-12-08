import { parseAstmMessage } from '../protocol/astm/astm-codec';
import { parseHl7Results } from '../protocol/hl7/hl7-codec';

describe('LOINC extraction from messages', () => {
  it('reads LOINC from the ASTM universal test id (5th component = LN)', () => {
    const raw = [
      'H|\\^&|||ANALYZER^1.0|||||||P|E1394-97|20261208140000',
      'P|1|P-1|P-1||DOE^JOHN||19800517|M',
      'O|1|S-1|S-1||R||20261208140000|||||||F',
      'R|1|^^^2345-7^Glucose^LN|101|mg/dL|70^110|H||F||||20261208140000',
      'R|2|^^^2823-3^LN|4.1|mmol/L|3.5^5.1|||F||||20261208140000',
      'R|3|^^^GLU^Glucose|95|mg/dL|70^110|||F||||20261208140000',
      'L|1|N',
    ].join('\r');

    const parsed = parseAstmMessage(raw);
    expect(parsed.results[0]).toMatchObject({ testCode: '2345-7', loincCode: '2345-7', testName: 'Glucose' });
    // Μορφή ^^^<LOINC>^LN (system στη θέση του name)
    expect(parsed.results[1]).toMatchObject({ testCode: '2823-3', loincCode: '2823-3' });
    // Χωρίς system → δεν υπάρχει LOINC, μένει ο κωδικός του αναλυτή
    expect(parsed.results[2].loincCode).toBeUndefined();
    expect(parsed.results[2].testCode).toBe('GLU');
  });

  it('reads LOINC from HL7 OBX-3.3 when the coding system is LN', () => {
    const raw = [
      'MSH|^~\\&|A|LAB|ASTRA|MEDILAB|20261208140000||ORU^R01|C-1|P|2.5',
      'PID|1||P-1||DOE^JOHN||19800517|M',
      'OBR|1|ORD-1|S-1|PANEL||20261208140000',
      'OBX|1|NM|2345-7^Glucose^LN||96|mg/dL|70-110|N|||F|||20261208140000',
      'OBX|2|NM|GLU^Glucose^L||95|mg/dL|70-110|N|||F|||20261208140000',
    ].join('\r');

    const parsed = parseHl7Results(raw);
    expect(parsed.results[0]).toMatchObject({ testCode: '2345-7', loincCode: '2345-7', testName: 'Glucose' });
    expect(parsed.results[1].loincCode).toBeUndefined();
    expect(parsed.results[1].testCode).toBe('GLU');
  });
});
