import { describe, it, expect } from 'vitest';
import { loaders, ROUTE_CHUNKS } from '../../lib/routeChunks';
import { shouldRetry } from '../../lib/queryClient';

describe('route chunk preloading', () => {
  it('names only chunks that have a loader', () => {
    for (const [, keys] of ROUTE_CHUNKS) {
      for (const key of keys) expect(typeof loaders[key], key).toBe('function');
    }
  });

  it('maps detail routes before their list routes', () => {
    const pick = (path) => ROUTE_CHUNKS.find(([re]) => re.test(path))?.[1];
    expect(pick('/automations/abc')).toContain('AutomationBuilderPage');
    expect(pick('/automations')).toContain('AutomationsPage');
    expect(pick('/broadcasts/new')).toContain('BroadcastComposerPage');
    expect(pick('/broadcasts/42')).toContain('BroadcastDetailPage');
    expect(pick('/whatsapp')).toEqual(['UserLayout', 'WhatsAppPage']);
  });
});

describe('query retry policy', () => {
  it('does not retry client errors', () => {
    for (const status of [400, 401, 403, 404, 422]) expect(shouldRetry(0, { status })).toBe(false);
  });

  it('retries server, network, timeout and rate-limit failures once', () => {
    for (const err of [{ status: 500 }, { status: 503 }, { status: 408 }, { status: 429 }, new Error('net')]) {
      expect(shouldRetry(0, err)).toBe(true);
      expect(shouldRetry(1, err)).toBe(false);
    }
  });
});
