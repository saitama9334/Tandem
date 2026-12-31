import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

export const MESSAGE_DURABILITY_PROBE = 4;
export const MESSAGE_DURABILITY_ACK = 5;

export type DurabilityAck =
  | { probeId: string; status: 'durable'; seq: number }
  | {
      probeId: string;
      status: 'failed' | 'unavailable' | 'recovery_required' | 'deleted';
      message?: string;
    };

interface ProbeSender {
  ws?: { readyState: number; send(data: Uint8Array): void } | null;
}

export function sendDurabilityProbe(provider: ProbeSender, probeId: string): boolean {
  const ws = provider.ws;
  if (!ws || ws.readyState !== 1) return false;
  try {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_DURABILITY_PROBE);
    encoding.writeVarUint8Array(
      encoder,
      new TextEncoder().encode(JSON.stringify({ probeId })),
    );
    ws.send(encoding.toUint8Array(encoder));
    return true;
  } catch {
    return false;
  }
}

/** Read one server ack frame. The outer message type was already consumed. */
export function readDurabilityAck(decoder: decoding.Decoder): DurabilityAck | null {
  try {
    const payloadBytes = decoding.readVarUint8Array(decoder);
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Record<string, unknown>;
    if (typeof parsed.probeId !== 'string' || parsed.probeId.length === 0) return null;
    if (parsed.status === 'durable') {
      const seq = typeof parsed.seq === 'number' ? parsed.seq : Number(parsed.seq);
      if (!Number.isFinite(seq) || seq < 0) return null;
      return { probeId: parsed.probeId, status: 'durable', seq };
    }
    if (
      parsed.status === 'failed' ||
      parsed.status === 'unavailable' ||
      parsed.status === 'recovery_required' ||
      parsed.status === 'deleted'
    ) {
      return {
        probeId: parsed.probeId,
        status: parsed.status,
        message: typeof parsed.message === 'string' ? parsed.message : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}
