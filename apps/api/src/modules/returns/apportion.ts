/** Lot apportionment for partial resellable returns
 * (split from returns.service.ts). */
import { LotAllocation } from '../stock/lots';

interface AllocationBucket {
  lotId: string | null;
  lotNumber: string;
  expiryDate: string | null;
  weight: number;
  alreadyRestored: number;
}

const allocationKey = (a: {
  lotId?: string | null;
  lotNumber: string;
  expiryDate?: string | null;
}) =>
  `${a.lotId ?? ''}|${a.lotNumber}|${a.expiryDate ? new Date(a.expiryDate).toISOString() : ''}`;

/**
 * Apportion a partial resellable return across the lots the sale
 * consumed, proportionally to the original allocations and taking
 * earlier confirmed returns into account (cumulative largest-
 * remainder apportionment, so successive partial returns never
 * restore more of a lot than was sold from it). Quantity not covered
 * by recorded allocations (pre-round-3 sales) goes to a documented
 * return lot named after the return number, with no invented expiry.
 */
export function apportionReturnLots(input: {
  soldAllocations: LotAllocation[] | null | undefined;
  soldQuantity: number;
  alreadyRestored: LotAllocation[];
  quantity: number;
  returnNumber: string;
}): LotAllocation[] {
  const restoredByKey = new Map<string, number>();
  for (const a of input.alreadyRestored) {
    if (a && a.quantity > 0) {
      restoredByKey.set(
        allocationKey(a),
        (restoredByKey.get(allocationKey(a)) ?? 0) + a.quantity,
      );
    }
  }
  const buckets: AllocationBucket[] = (input.soldAllocations ?? [])
    .filter((a) => a && a.quantity > 0)
    .map((a) => ({
      lotId: a.lotId ?? null,
      lotNumber: a.lotNumber,
      expiryDate: a.expiryDate
        ? new Date(a.expiryDate).toISOString()
        : null,
      weight: a.quantity,
      alreadyRestored: 0,
    }));
  // Merge duplicate buckets (same lot recorded twice).
  const merged = new Map<string, AllocationBucket>();
  for (const bucket of buckets) {
    const key = allocationKey(bucket);
    const existing = merged.get(key);
    if (existing) existing.weight += bucket.weight;
    else merged.set(key, bucket);
  }
  const list = [...merged.values()];
  const allocatedWeight = list.reduce((sum, b) => sum + b.weight, 0);
  if (allocatedWeight < input.soldQuantity) {
    list.push({
      lotId: null,
      lotNumber: input.returnNumber,
      expiryDate: null,
      weight: input.soldQuantity - allocatedWeight,
      alreadyRestored: 0,
    });
  }
  for (const bucket of list) {
    bucket.alreadyRestored = restoredByKey.get(allocationKey(bucket)) ?? 0;
  }
  const alreadyTotal = list.reduce((sum, b) => sum + b.alreadyRestored, 0);
  const cumulative = alreadyTotal + input.quantity;

  // Cumulative proportional target per bucket (largest remainder).
  const ideals = list.map(
    (b) => (cumulative * b.weight) / Math.max(1, input.soldQuantity),
  );
  const targets = ideals.map((ideal, i) =>
    Math.min(list[i].weight, Math.floor(ideal)),
  );
  let remainder = cumulative - targets.reduce((sum, t) => sum + t, 0);
  const byFraction = list
    .map((_, i) => i)
    .sort((a, b) => ideals[b] - Math.floor(ideals[b]) - (ideals[a] - Math.floor(ideals[a])));
  for (const i of byFraction) {
    if (remainder <= 0) break;
    if (targets[i] < list[i].weight) {
      targets[i] += 1;
      remainder -= 1;
    }
  }
  const deltas = list.map((b, i) => Math.max(0, targets[i] - b.alreadyRestored));
  // Clamping (apportionment paradox / pre-existing drift) can leave
  // the sum off; settle it on the buckets furthest from their ideal.
  let diff = input.quantity - deltas.reduce((sum, d) => sum + d, 0);
  while (diff !== 0) {
    let best = -1;
    let bestDeficit = diff > 0 ? -Infinity : Infinity;
    list.forEach((bucket, i) => {
      const deficit = ideals[i] - bucket.alreadyRestored - deltas[i];
      if (diff > 0 && bucket.alreadyRestored + deltas[i] < bucket.weight && deficit > bestDeficit) {
        best = i;
        bestDeficit = deficit;
      }
      if (diff < 0 && deltas[i] > 0 && deficit < bestDeficit) {
        best = i;
        bestDeficit = deficit;
      }
    });
    if (best < 0) break; // no capacity left; caller invariant check fires
    deltas[best] += diff > 0 ? 1 : -1;
    diff += diff > 0 ? -1 : 1;
  }
  return list
    .map((bucket, i) => ({
      lotId: bucket.lotId as string,
      lotNumber: bucket.lotNumber,
      expiryDate: bucket.expiryDate,
      quantity: deltas[i],
    }))
    .filter((a) => a.quantity > 0);
}
