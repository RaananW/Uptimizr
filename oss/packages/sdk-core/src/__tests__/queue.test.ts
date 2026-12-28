import { describe, it, expect } from "vitest";
import { EventQueue } from "../queue.js";
import type { AnyEvent } from "@uptimizr/schema";

function makeEvent(n: number): AnyEvent {
  return {
    type: "custom",
    name: `e${n}`,
    projectId: "p",
    sessionId: "s",
    ts: n,
    sdkVersion: "0.1.0",
  } as AnyEvent;
}

describe("EventQueue", () => {
  it("enqueues and drains in FIFO order", () => {
    const q = new EventQueue(10);
    q.enqueue(makeEvent(1));
    q.enqueue(makeEvent(2));
    expect(q.size).toBe(2);
    const drained = q.drain();
    expect(drained.map((e) => e.ts)).toEqual([1, 2]);
    expect(q.size).toBe(0);
  });

  it("drops the oldest events past maxSize", () => {
    const q = new EventQueue(2);
    q.enqueue(makeEvent(1));
    q.enqueue(makeEvent(2));
    q.enqueue(makeEvent(3));
    expect(q.size).toBe(2);
    expect(q.drain().map((e) => e.ts)).toEqual([2, 3]);
  });

  it("drops the oldest samples before any click, pick or custom event", () => {
    const sample = (ts: number) => ({ ...makeEvent(ts), type: "node_transform" }) as AnyEvent;
    const click = (ts: number) => ({ ...makeEvent(ts), type: "pointer_click" }) as AnyEvent;
    const q = new EventQueue(4);
    // A click buried in a stream of samples, as during a rate-limited outage.
    for (const e of [sample(1), click(2), sample(3), makeEvent(4), sample(5), sample(6)]) {
      q.enqueue(e);
    }
    expect(q.drain().map((e) => `${e.type}@${e.ts}`)).toEqual([
      "pointer_click@2",
      "custom@4",
      "node_transform@5",
      "node_transform@6",
    ]);
  });

  it("drops the oldest of the rest once no sample is left", () => {
    const q = new EventQueue(2);
    q.enqueue({ ...makeEvent(1), type: "camera_sample" } as AnyEvent);
    q.enqueue(makeEvent(2));
    q.enqueue(makeEvent(3));
    q.enqueue(makeEvent(4));
    expect(q.drain().map((e) => e.ts)).toEqual([3, 4]);
  });

  it("prepends events back to the front", () => {
    const q = new EventQueue(10);
    q.enqueue(makeEvent(3));
    q.prepend([makeEvent(1), makeEvent(2)]);
    expect(q.drain().map((e) => e.ts)).toEqual([1, 2, 3]);
  });
});

describe("EventQueue.take / requeue (#402)", () => {
  const ENVELOPE = 160; // what a batch adds around its events
  const sizeOf = (e: AnyEvent) => new TextEncoder().encode(JSON.stringify(e)).length;

  it("takes at most maxEvents from the front, in order", () => {
    const q = new EventQueue(10);
    for (let i = 1; i <= 5; i++) q.enqueue(makeEvent(i));
    expect(q.take(2).events.map((e) => e.ts)).toEqual([1, 2]);
    expect(q.take(10).events.map((e) => e.ts)).toEqual([3, 4, 5]);
    expect(q.size).toBe(0);
  });

  it("stops before the serialized batch would pass maxBytes", () => {
    const q = new EventQueue(100);
    for (let i = 0; i < 10; i++) q.enqueue(makeEvent(i));
    const one = sizeOf(makeEvent(0)) + 1;
    // Room for the envelope plus three events, not four.
    const taken = q.take(100, ENVELOPE + one * 3 + 2);
    expect(taken.events).toHaveLength(3);
    expect(q.size).toBe(7);
    // The real body of the batch fits the cap.
    const { events, batchId } = taken;
    const body = JSON.stringify({ schemaVersion: "1.0", events, meta: { batchId } });
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(ENVELOPE + one * 3 + 2);
  });

  it("counts multi-byte characters in UTF-8", () => {
    const wide = { ...makeEvent(1), name: "é".repeat(50) + "😀".repeat(50) } as AnyEvent;
    const exact = sizeOf(wide) + 1;
    expect(exact).toBeGreaterThan(JSON.stringify(wide).length + 1);
    const twoWide = () => {
      const q = new EventQueue(10);
      q.enqueue(wide);
      q.enqueue(wide);
      return q;
    };
    // One byte short of two events: the UTF-16 length would wrongly allow both.
    expect(twoWide().take(10, ENVELOPE + exact * 2 - 1).events).toHaveLength(1);
    expect(twoWide().take(10, ENVELOPE + exact * 2).events).toHaveLength(2);
  });

  it("always takes one event, even when it alone exceeds maxBytes", () => {
    const q = new EventQueue(10);
    q.enqueue(makeEvent(1));
    q.enqueue(makeEvent(2));
    expect(q.take(10, 1).events.map((e) => e.ts)).toEqual([1]);
  });

  it("does not serialize when maxBytes is left unbounded", () => {
    const q = new EventQueue(10);
    q.enqueue(makeEvent(1));
    const taken = q.take(10);
    expect(taken.entries[0]!.bytes).toBeUndefined();
  });

  it("requeues a run in emit order, behind nothing older and ahead of newer events", () => {
    const q = new EventQueue(20);
    for (let i = 1; i <= 6; i++) q.enqueue(makeEvent(i));
    const a = q.take(2); // 1,2
    const b = q.take(2); // 3,4
    q.enqueue(makeEvent(7));
    // Fail in the opposite order to the one they were taken in.
    q.requeue(b);
    q.requeue(a);
    expect(q.drain().map((e) => e.ts)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps the measured size across a requeue", () => {
    const q = new EventQueue(10);
    q.enqueue(makeEvent(1));
    const taken = q.take(10, 10_000);
    const measured = taken.entries[0]!.bytes;
    expect(measured).toBe(sizeOf(makeEvent(1)) + 1);
    q.requeue(taken);
    expect(q.take(10, 10_000).entries[0]!.bytes).toBe(measured);
  });

  it("drops the oldest events when a requeue passes maxSize", () => {
    const q = new EventQueue(3);
    q.enqueue(makeEvent(1));
    q.enqueue(makeEvent(2));
    const taken = q.take(2);
    q.enqueue(makeEvent(3));
    q.enqueue(makeEvent(4));
    q.enqueue(makeEvent(5));
    q.requeue(taken);
    expect(q.drain().map((e) => e.ts)).toEqual([3, 4, 5]);
  });

  it("orders a requeued run after events prepended in front of it", () => {
    const q = new EventQueue(10);
    q.enqueue(makeEvent(3));
    const taken = q.take(1);
    q.prepend([makeEvent(1), makeEvent(2)]);
    q.requeue(taken);
    expect(q.drain().map((e) => e.ts)).toEqual([1, 2, 3]);
  });
});

describe("the batch ID of a taken run (ADR 0064)", () => {
  const taken = (count: number, maxSize = 100) => {
    const q = new EventQueue(maxSize);
    for (let i = 0; i < count; i++) q.enqueue(makeEvent(i));
    return { q, first: q.take(100) };
  };
  const stamps = (run: { events: AnyEvent[] }) => run.events.map((e) => e.ts);

  it("stays the same, with the same events, when the run is taken again", () => {
    const { q, first } = taken(3);
    q.enqueue(makeEvent(3)); // queued while the first attempt was on its way
    q.requeue(first);
    const again = q.take(100);
    expect(stamps(again)).toEqual([0, 1, 2]);
    expect(again.batchId).toBe(first.batchId);
    const next = q.take(100);
    expect(stamps(next)).toEqual([3]);
    expect(next.batchId).not.toBe(first.batchId);
  });

  it("differs for each piece of a run that is cut smaller, and each piece keeps its own", () => {
    const { q, first } = taken(5);
    q.requeue(first);
    const pieces = [q.take(2), q.take(2), q.take(2)];
    expect(pieces.map(stamps)).toEqual([[0, 1], [2, 3], [4]]);
    const ids = pieces.map((p) => p.batchId);
    expect(new Set([first.batchId, ...ids]).size).toBe(4);
    q.requeue(pieces[1]!);
    expect(q.take(100).batchId).toBe(ids[1]);
  });

  it("is new when the queue has dropped events out of the run", () => {
    const { q, first } = taken(3, 3);
    q.requeue(first);
    q.enqueue(makeEvent(3)); // over the cap: the oldest goes
    const left = q.take(100);
    expect(stamps(left)).toEqual([1, 2]);
    q.requeue(left);
    expect(q.take(100).batchId).toBe(left.batchId);

    // From the middle: a sample is dropped, the clicks around it stay.
    const mixed = new EventQueue(3);
    mixed.enqueue(makeEvent(0));
    mixed.enqueue({ ...makeEvent(1), type: "pointer_move" } as AnyEvent);
    mixed.enqueue(makeEvent(2));
    const whole = mixed.take(100);
    mixed.requeue(whole);
    mixed.enqueue(makeEvent(3));
    const gap = mixed.take(100);
    expect(stamps(gap)).toEqual([0, 2]);
    expect(gap.batchId!.split(":")[0]).not.toBe(whole.batchId!.split(":")[0]);
  });

  it("survives a full queue as long as there are other samples to drop", () => {
    const sample = (ts: number) => ({ ...makeEvent(ts), type: "camera_sample" }) as AnyEvent;
    const q = new EventQueue(4);
    q.enqueue(sample(0));
    q.enqueue(makeEvent(1));
    const failed = q.take(100);
    q.requeue(failed);
    for (let i = 2; i <= 5; i++) q.enqueue(sample(i));
    const again = q.take(100);
    expect(stamps(again)).toEqual([0, 1]);
    expect(again.batchId).toBe(failed.batchId);
    expect(stamps(q.take(100))).toEqual([4, 5]);

    // No other sample left: its own go before any click does.
    q.requeue(again);
    for (let i = 6; i <= 8; i++) q.enqueue(makeEvent(i));
    expect(q.drain().map((e) => e.ts)).toEqual([1, 6, 7, 8]);
  });

  it("shares nothing between two batches of a client", () => {
    const { q, first } = taken(3);
    q.enqueue(makeEvent(3));
    const second = q.take(100);
    expect(second.batchId!.split(":")[0]).not.toBe(first.batchId!.split(":")[0]);
  });
});
