// History tab data (F8 of 1.15): totals and the geometry of the timeline.
// Pure functions of the history entries; formatting stays in the view.

function safeBytes(value) {
  const numeric = Number(value || 0);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

export function historyTotals(scans) {
  const sum = (field) => scans.reduce((total, item) => total + (item[field] || 0), 0);
  return {
    count: scans.length,
    moved: sum("movedToQuarantine"),
    restored: sum("restoredFromQuarantine"),
    deleted: sum("permanentlyDeleted"),
    unavailable: scans.filter((item) => item.snapshotAvailable === false).length
  };
}

function smoothHistoryPath(points, valueKey) {
  if (!points.length) return "";
  if (points.length === 1) return `M${points[0].x},${points[0][valueKey]}`;
  let pathData = `M${points[0].x},${points[0][valueKey]}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[index - 1] || points[index];
    const current = points[index];
    const next = points[index + 1];
    const afterNext = points[index + 2] || next;
    const control1X = current.x + (next.x - previous.x) / 6;
    const control1Y = current[valueKey] + (next[valueKey] - previous[valueKey]) / 6;
    const control2X = next.x - (afterNext.x - current.x) / 6;
    const control2Y = next[valueKey] - (afterNext[valueKey] - current[valueKey]) / 6;
    pathData += ` C${control1X.toFixed(2)},${control1Y.toFixed(2)} ${control2X.toFixed(2)},${control2Y.toFixed(2)} ${next.x},${next[valueKey]}`;
  }
  return pathData;
}

export const CHART = { width: 960, height: 260, left: 72, right: 960 - 28, top: 24, bottom: 210 };

// The 20 most recent scans, oldest first, as points of the chart.
export function timelineModel(scans) {
  if (!scans.length) return null;
  const ordered = [...scans].slice(0, 20).reverse();
  const values = ordered.flatMap((item) => [safeBytes(item.reviewable), safeBytes(item.permanentlyDeleted)]);
  const maxValue = Math.max(1, ...values);
  const step = ordered.length > 1 ? (CHART.right - CHART.left) / (ordered.length - 1) : 0;
  const yFor = (value) => CHART.bottom - (Number(value || 0) / maxValue) * (CHART.bottom - CHART.top);
  const labelInterval = Math.max(1, Math.ceil(ordered.length / 6));
  const points = ordered.map((item, index) => {
    const reviewable = safeBytes(item.reviewable);
    const freed = safeBytes(item.permanentlyDeleted);
    const x = ordered.length === 1 ? (CHART.left + CHART.right) / 2 : CHART.left + step * index;
    return {
      x,
      reviewableY: yFor(reviewable),
      freedY: yFor(freed),
      reviewable,
      freed,
      item,
      available: item.snapshotAvailable !== false,
      showLabel: index === 0 || index === ordered.length - 1 || index % labelInterval === 0,
      hitboxLeft: index === 0 ? CHART.left - Math.max(18, step / 2) : x - Math.max(18, step / 2),
      hitboxWidth: Math.max(36, step || 72)
    };
  });
  const reviewablePath = smoothHistoryPath(points, "reviewableY");
  return {
    maxValue,
    points,
    reviewablePath,
    freedPath: smoothHistoryPath(points, "freedY"),
    areaPath: points.length > 1 ? `${reviewablePath} L${points.at(-1).x},${CHART.bottom} L${points[0].x},${CHART.bottom} Z` : "",
    grid: [0, 1 / 3, 2 / 3, 1].map((ratio) => ({ ratio, y: CHART.bottom - ratio * (CHART.bottom - CHART.top) })),
    latest: ordered.at(-1)
  };
}

// Keys for repeat(): the history id, made unique if a damaged history repeats one.
export function historyKeys(scans) {
  const seen = new Set();
  return scans.map((item, index) => {
    const id = String(item?.id ?? "");
    const key = id && !seen.has(id) ? id : `${id}#${index}`;
    seen.add(key);
    return key;
  });
}
