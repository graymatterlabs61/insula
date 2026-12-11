export interface CliArgs {
  cmd: 'serve' | 'bench' | 'version' | 'help';
  port?: number;
  home?: string;
  models?: string[];
}

export const USAGE = `Insula: a local AI studio that knows what your machine can run.

Usage
  insula [options]            Start Insula and print its address
  insula bench [--models a,b] Measure installed models on this GPU and write a shareable file
  insula --version            Print the version

Options
  --port N      Port to listen on (default 7471, or INSULA_PORT)
  --home DIR    Where models, outputs and settings live (default ~/Insula, or INSULA_HOME)
  -h, --help    Show this help
`;

export function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = { cmd: 'serve' };
  const args = [...argv];
  if (args[0] === 'bench') {
    out.cmd = 'bench';
    args.shift();
  }
  while (args.length) {
    const a = args.shift()!;
    const val = () => {
      const v = args.shift();
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value.`);
      return v;
    };
    if (a === '--version' || a === '-v') return { cmd: 'version' };
    if (a === '--help' || a === '-h') return { cmd: 'help' };
    else if (a === '--home') out.home = val();
    else if (a === '--port') {
      const n = Number(val());
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('--port needs a number from 0 to 65535.');
      out.port = n;
    } else if (a === '--models' && out.cmd === 'bench') out.models = val().split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`Unknown option ${a}. Run insula --help.`);
  }
  return out;
}
