import { env } from '../config/env';
import { logger } from '../logger';

export interface TunnelInfo {
  /** Δημόσιο endpoint, π.χ. `0.tcp.eu.ngrok.io:18031`. */
  publicEndpoint: string;
  /** Πρωτόκολλο του tunnel (tcp/http/https). */
  proto: string;
  /** Τοπική θύρα που προωθείται (η port του listener). */
  localPort: number | null;
  localAddr: string | null;
  provider: 'ngrok';
}

interface NgrokTunnel {
  proto?: string;
  public_url?: string;
  config?: { addr?: string };
}

const CACHE_MS = 3000;
let cache: { at: number; tunnels: TunnelInfo[] } | null = null;

function parseLocalPort(addr: string | undefined): number | null {
  if (!addr) return null;
  const match = /:(\d+)$/.exec(addr.trim());
  return match ? Number.parseInt(match[1], 10) : null;
}

function stripScheme(url: string, proto: string): string {
  const prefixes = [`${proto}://`, 'tcp://', 'https://', 'http://'];
  for (const prefix of prefixes) {
    if (url.startsWith(prefix)) return url.slice(prefix.length);
  }
  return url;
}

/**
 * Διαβάζει τα ενεργά tunnels από το τοπικό API του ngrok.
 * Επιστρέφει κενή λίστα όταν το ngrok δεν τρέχει — δεν είναι σφάλμα.
 */
export async function listTunnels(force = false): Promise<TunnelInfo[]> {
  if (!env.tunnelApiUrl) return [];
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.tunnels;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`${env.tunnelApiUrl}/api/tunnels`, { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as { tunnels?: NgrokTunnel[] };
    const tunnels = (data.tunnels ?? [])
      .filter((tunnel) => tunnel.public_url)
      .map<TunnelInfo>((tunnel) => {
        const proto = tunnel.proto ?? 'tcp';
        const localAddr = tunnel.config?.addr ?? null;
        return {
          publicEndpoint: stripScheme(tunnel.public_url as string, proto),
          proto,
          localPort: parseLocalPort(localAddr ?? undefined),
          localAddr,
          provider: 'ngrok',
        };
      });
    cache = { at: Date.now(), tunnels };
    return tunnels;
  } catch (err) {
    logger.debug(`[tunnel] ngrok API μη διαθέσιμο: ${(err as Error).message}`);
    cache = { at: Date.now(), tunnels: [] };
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Επιστρέφει το tunnel που προωθεί στη συγκεκριμένη τοπική θύρα. */
export function tunnelForPort(tunnels: TunnelInfo[], port: number): TunnelInfo | null {
  return tunnels.find((tunnel) => tunnel.localPort === port) ?? null;
}
