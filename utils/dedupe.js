function timestampFor(item = {}) {
  const value = item.updated_at ?? item.data?.updated_at ?? item.created_at ?? item.data?.created_at ?? 0;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

function stableIds(item = {}) {
  return [
    item.remote_id,
    item.data?.remote_id,
    item.id,
    item.data?.id,
    item.local_id,
    item.data?.local_id,
    item.task_id,
    item.rhythm_id,
  ]
    .filter(Boolean)
    .map(String);
}

export function stableItemKey(item, prefix = 'item', index = 0) {
  return `${prefix}-${item?.remote_id ?? item?.id ?? item?.local_id ?? item?.task_id ?? item?.rhythm_id ?? index}`;
}

function rhythmCanonicalIds(rhythm = {}) {
  return [
    rhythm.id,
    rhythm.remote_id,
    rhythm.local_id,
    rhythm.rhythm_id,
    rhythm.data?.id,
    rhythm.data?.remote_id,
    rhythm.data?.local_id,
    rhythm.data?.rhythm_id,
  ]
    .filter(Boolean)
    .map(String);
}

function mergeRhythmCopies(existing = {}, incoming = {}) {
  const incomingIsNewer = timestampFor(incoming) >= timestampFor(existing);
  const base = incomingIsNewer ? incoming : existing;
  const other = incomingIsNewer ? existing : incoming;
  return {
    ...other,
    ...base,
    rhythm_progress: base.rhythm_progress ?? other.rhythm_progress ?? null,
    progress: base.progress ?? other.progress ?? null,
    remote_id: base.remote_id ?? other.remote_id ?? null,
    local_id: base.local_id ?? other.local_id ?? null,
  };
}

export function dedupeRhythmsById(rhythms = []) {
  const kept = [];
  const keyToIndex = new Map();
  let removed = 0;

  for (const rhythm of rhythms) {
    if (!rhythm) continue;
    const keys = rhythmCanonicalIds(rhythm);
    const existingIndex = keys.map((key) => keyToIndex.get(key)).find((index) => index !== undefined);

    if (existingIndex === undefined) {
      const nextIndex = kept.length;
      kept.push({ ...rhythm });
      keys.forEach((key) => keyToIndex.set(key, nextIndex));
      continue;
    }

    removed += 1;
    const merged = mergeRhythmCopies(kept[existingIndex], rhythm);
    kept[existingIndex] = merged;
    rhythmCanonicalIds(merged).forEach((key) => keyToIndex.set(key, existingIndex));
  }

  if (__DEV__) {
    if (__DEV__) console.log('[dedupe] rhythms input/output/removed counts', {
      input: rhythms.length,
      output: kept.length,
      removed,
    });
  }

  return kept;
}

export function dedupeByStableId(items = [], { entity = 'items' } = {}) {
  const kept = [];
  const keyToIndex = new Map();
  let removed = 0;

  for (const item of items) {
    if (!item) continue;
    const keys = stableIds(item);
    const existingIndex = keys.map((key) => keyToIndex.get(key)).find((index) => index !== undefined);

    if (existingIndex === undefined) {
      const nextIndex = kept.length;
      kept.push(item);
      keys.forEach((key) => keyToIndex.set(key, nextIndex));
      continue;
    }

    removed += 1;
    const existing = kept[existingIndex];
    const winner = timestampFor(item) >= timestampFor(existing) ? item : existing;
    kept[existingIndex] = winner;
    stableIds(winner).forEach((key) => keyToIndex.set(key, existingIndex));
  }

  if (__DEV__ && removed > 0) {
    if (__DEV__) console.log(`[dedupe] removed duplicate ${entity} count`, removed);
  }

  return kept;
}
