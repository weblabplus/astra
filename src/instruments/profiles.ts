import type { InstrumentConfig, InstrumentOptions, OrderRequest, Protocol } from '../domain/types';
import { env } from '../config/env';
import { buildAstmOrderText, DEFAULT_ASTM_DELIMITERS } from '../protocol/astm/astm-codec';
import type { AstmDelimiters } from '../protocol/astm/astm-codec';

export interface ProfileDefaultOptions extends InstrumentOptions {
  delimiters?: AstmDelimiters;
}

export interface ProfileDefinition {
  name: string;
  label: string;
  protocols: Protocol[];
  defaults: Partial<ProfileDefaultOptions>;
}

/**
 * Built-in profiles. Το `abbott-alinity` βασίζεται στις γνωστές συμπεριφορές
 * της σειράς Alinity (ASTM E1394 με checksum + HL7 v2.5 MLLP). Ό,τι αφορά
 * συγκεκριμένο firmware ρυθμίζεται ανά όργανο στο `options`.
 */
export const PROFILES: Record<string, ProfileDefinition> = {
  generic: {
    name: 'generic',
    label: 'Generic analyzer (ASTM E1394 / HL7 v2)',
    protocols: ['ASTM', 'HL7'],
    defaults: {},
  },
  'abbott-alinity': {
    name: 'abbott-alinity',
    label: 'Abbott Alinity (ASTM E1394 / HL7 v2.5 MLLP)',
    protocols: ['ASTM', 'HL7'],
    defaults: {
      checksum: true,
      frameSize: 240,
      hl7Version: '2.5',
      orderMessageType: 'OML^O21',
      delimiters: { ...DEFAULT_ASTM_DELIMITERS },
    },
  },
};

export function getProfile(name: string | undefined): ProfileDefinition {
  return PROFILES[(name ?? 'generic').toLowerCase()] ?? PROFILES.generic;
}

export function defaultOptions(protocol: Protocol, profileName?: string): InstrumentOptions {
  const profile = getProfile(profileName ?? env.defaultProfile);
  const base: InstrumentOptions = {
    ackTimeoutMs: env.ackTimeoutMs,
    reconnectMs: env.reconnectMs,
    frameSize: env.frameSize,
    checksum: env.checksum,
    hl7Version: '2.5',
    orderMessageType: 'OML^O21',
  };
  const merged = { ...base, ...stripDelimiters(profile.defaults) };
  if (protocol === 'ASTM') {
    merged.checksum = profile.defaults.checksum ?? base.checksum;
    merged.frameSize = profile.defaults.frameSize ?? base.frameSize;
  }
  return merged;
}

function stripDelimiters(options: Partial<ProfileDefaultOptions>): Partial<InstrumentOptions> {
  const { delimiters: _delimiters, ...rest } = options;
  return rest;
}

export function astmDelimitersFor(instrument: InstrumentConfig): AstmDelimiters {
  const profile = getProfile(instrument.profile);
  return profile.defaults.delimiters ?? DEFAULT_ASTM_DELIMITERS;
}

export interface BuiltOrder {
  text: string;
  controlId: string;
}

export function buildOrderText(order: OrderRequest, instrument: InstrumentConfig): BuiltOrder {
  const now = new Date();
  const controlId = `A${now.getTime().toString(36)}`.toUpperCase().slice(0, 12);
  const text = buildAstmOrderText(order, {
    delimiters: astmDelimitersFor(instrument),
    now,
    controlId,
    senderName: 'ASTRA',
    senderVersion: '1.0',
  });
  return { text, controlId };
}
