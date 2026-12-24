import { bucketStart } from "@modules/admin/domain/time-buckets";
import { CounterKind } from "../telemetry.constants";
import { Counts } from "./bands";

export interface CounterRow {
  day: Date;
  kind: CounterKind;
  name: string;
  counts: Counts;
}

export class CounterBuffer {
  private rows = new Map<string, CounterRow>();

  add(
    kind: CounterKind,
    name: string,
    variant = "all",
    count = 1,
    at = new Date(),
  ): void {
    const day = bucketStart(at, "day");
    const key = `${day.getTime()} ${kind} ${name}`;
    const row = this.rows.get(key) ?? { day, kind, name, counts: {} };
    row.counts[variant] = (row.counts[variant] ?? 0) + count;
    this.rows.set(key, row);
  }

  take(): CounterRow[] {
    const taken = [...this.rows.values()];
    this.rows = new Map();
    return taken;
  }
}
