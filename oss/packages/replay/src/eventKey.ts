import type { AnyEvent } from "@uptimizr/schema";

/**
 * Identity of an event within its session, for dropping the repeats a live
 * stream delivers. Events carry no sequence number, so this is the type, the
 * timestamp and the fields that tell same-millisecond events apart: the actor or
 * mesh, and the key, button or kind of an interaction (ADR 0058 §3).
 */
export function eventKey(event: AnyEvent): string {
  const e = event as unknown as Record<string, unknown>;
  return [
    e.type,
    e.ts,
    e.nodeId ?? e.boneId ?? e.childPath ?? e.hitMesh ?? e.mesh ?? e.name,
    e.childPath ?? e.boneId,
    e.action,
    e.code,
    e.button,
    e.pressed,
    e.kind,
  ].join("|");
}
