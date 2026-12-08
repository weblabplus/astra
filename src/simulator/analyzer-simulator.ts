import { readFileSync } from 'fs';
import { SimulatorEngine, SimulatorSettings, defaultSettings, startSimulatorGui } from './simulator';

interface CliOptions {
  settings: SimulatorSettings;
  gui: boolean;
  guiPort: number;
  start: boolean;
}

function usage(): string {
  return `
ASTRA Analyzer Simulator — GUI ή headless

Χρήση:
  npm run simulator:gui              # γραφικό περιβάλλον στο http://localhost:3400
  npm run simulator -- [options]     # headless (όπως πριν)

Options:
  --gui                    Εκκίνηση web GUI
  --gui-port <n>           Port GUI (default 3400)
  --start                  Αυτόματο Start της σύνδεσης με το άνοιγμα του GUI
  --config <file.json>     Φόρτωση ρυθμίσεων από JSON

  --protocol astm|hl7      Πρωτόκολλο (default astm)
  --mode server|client     Ρόλος αναλυτή (default server)
  --host <ip>              Host για client mode (default 127.0.0.1)
  --port <n>               TCP port (default 5100)
  --sample <id>            Sample id
  --patient <id>           Patient id
  --name "<name>"          Patient name
  --test <spec>            Επανάληψη: CODE=VALUE:UNIT:LOW,HIGH[:FLAG]
  --repeat <n>             Πόσες φορές (default 1)
  --interval <ms>          Καθυστέρηση μεταξύ αποστολών (default 5000)
  --delay <ms>             Καθυστέρηση πριν την πρώτη αποστολή (default 300)
  --ack-timeout <ms>       Timeout ACK (default 10000)
  --frame-size <n>         ASTM frame size (default 240)
  --no-checksum            ASTM χωρίς checksum
  --no-auto-send           Να μη στέλνει αυτόματα με τη σύνδεση

Παραδείγματα:
  npm run simulator:gui
  npm run simulator -- --protocol hl7 --mode client --host 127.0.0.1 --port 5101
`;
}

function parseArgs(argv: string[]): CliOptions {
  const args = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    const value = next && !next.startsWith('--') ? next : 'true';
    if (next && !next.startsWith('--')) i++;
    if (!args.has(key)) args.set(key, []);
    (args.get(key) as string[]).push(value);
  }

  const has = (key: string) => args.has(key);
  const one = (key: string, fallback: string) => args.get(key)?.[0] ?? fallback;
  const num = (key: string, fallback: number) => {
    const parsed = Number.parseInt(one(key, String(fallback)), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const settings = defaultSettings();

  if (has('config')) {
    const file = one('config', '');
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<SimulatorSettings>;
      Object.assign(settings, parsed);
    } catch (err) {
      throw new Error(`Αδυναμία φόρτωσης config "${file}": ${(err as Error).message}`);
    }
  }

  settings.protocol = one('protocol', settings.protocol).toLowerCase() === 'hl7' ? 'HL7' : 'ASTM';
  settings.mode = one('mode', settings.mode).toLowerCase() === 'client' ? 'client' : 'server';
  settings.host = one('host', settings.host);
  settings.port = num('port', settings.port);
  settings.sampleId = one('sample', settings.sampleId);
  settings.patientId = one('patient', settings.patientId);
  settings.patientName = one('name', settings.patientName);
  settings.repeat = num('repeat', settings.repeat);
  settings.intervalMs = num('interval', settings.intervalMs);
  settings.delayMs = num('delay', settings.delayMs);
  settings.ackTimeoutMs = num('ack-timeout', settings.ackTimeoutMs);
  settings.frameSize = num('frame-size', settings.frameSize);
  settings.checksum = !has('no-checksum');
  settings.autoSend = !has('no-auto-send');

  const tests = args.get('test');
  if (tests && tests.length > 0) {
    settings.testsText = tests.join('\n');
  }

  return {
    settings,
    gui: has('gui'),
    guiPort: num('gui-port', 3400),
    start: has('start'),
  };
}

async function runHeadless(settings: SimulatorSettings): Promise<void> {
  const engine = new SimulatorEngine(settings);
  engine.log('info', `${settings.protocol} ${settings.mode} — ${settings.mode === 'server' ? `port ${settings.port}` : `${settings.host}:${settings.port}`}`);

  process.on('SIGINT', () => {
    engine.stop();
    process.exit(0);
  });

  if (settings.mode === 'client') {
    engine.updateSettings({ autoSend: false });
    engine.start();
    await engine.waitForConnected();
    const result = await engine.send();
    engine.stop();
    if (!result.ok) {
      const hint = engine.lastHint();
      console.error(`[simulator] ✗ ${result.error}${hint ? `\n[simulator] → ${hint}` : ''}`);
      process.exitCode = 1;
    }
    return;
  }

  engine.start();
  // Server mode: το process μένει ζωντανό· στέλνει αυτόματα αν autoSend = true.
  if (!settings.autoSend) {
    engine.log('warn', 'Auto-send ανενεργό. Χρησιμοποίησε το GUI για χειροκίνητη αποστολή.');
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--help')) {
    console.log(usage());
    return;
  }

  const options = parseArgs(process.argv.slice(2));

  if (!options.gui) {
    await runHeadless(options.settings);
    return;
  }

  const gui = await startSimulatorGui(options.settings, options.guiPort);
  console.log(`\n  ASTRA Analyzer Simulator GUI`);
  console.log(`  → http://localhost:${options.guiPort}\n`);
  if (options.start) gui.engine.start();

  process.on('SIGINT', () => {
    void gui.close().then(() => process.exit(0));
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[simulator] ${(err as Error).message}`);
    process.exitCode = 1;
  });
}
