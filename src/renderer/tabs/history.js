// History tab rendered with lit-html (F8 of 1.15). Reads state.history and the
// loaded scan; its actions (load a report) stay in the renderer's delegated
// click handler, through data-action.
import { html, svg, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { emptyPanel, icon, message } from "./shared.js";
import { CHART, historyKeys, historyTotals, timelineModel } from "./history-data.js";
import { dateFormat } from "./format.js";

function chartDate(ctx, value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : dateFormat(ctx.language(), { day: "2-digit", month: "2-digit" }).format(date);
}

function timelinePoint(ctx, point) {
  const { t, compactBytes } = ctx;
  const tooltip = `${ctx.fullDate(point.item.date)} — ${t("history.reviewable")}: ${compactBytes(point.reviewable)} — ${t("history.deletedLogical")}: ${compactBytes(point.freed)}`;
  return svg`
    <g class="history-timeline-point ${point.available ? "" : "unavailable"}"
       data-action=${point.available ? "load-history-scan" : nothing}
       data-id=${point.available ? point.item.id : nothing}
       aria-disabled=${point.available ? nothing : "true"}>
      <title>${tooltip}</title>
      <rect x=${point.hitboxLeft} y=${CHART.top} width=${point.hitboxWidth} height=${CHART.bottom - CHART.top} class="history-chart-hitbox" />
      <circle cx=${point.x} cy=${point.reviewableY} r="4" class="history-chart-dot reviewable" />
      <circle cx=${point.x} cy=${point.freedY} r="4" class="history-chart-dot freed" />
      ${point.showLabel ? svg`<text x=${point.x} y=${CHART.height - 16} class="history-chart-date" text-anchor="middle">${chartDate(ctx, point.item.date)}</text>` : nothing}
    </g>
  `;
}

function timeline(ctx, scans) {
  const model = timelineModel(scans);
  if (!model) return nothing;
  const { t, compactBytes } = ctx;
  return html`
    <section class="history-timeline">
      <div class="history-chart-header">
        <div>
          <span>${t("history.chartTitle")}</span>
          <strong>${compactBytes(model.latest?.reviewable || 0)}</strong>
          <small>${t("history.latestReviewable")}</small>
        </div>
        <div class="history-chart-legend" aria-hidden="true">
          <span><i class="reviewable"></i>${t("history.reviewable")}</span>
          <span><i class="freed"></i>${t("history.deletedLogical")}</span>
        </div>
      </div>
      <p class="history-chart-subtitle">${t("history.chartSubtitle")}</p>
      <div class="history-chart-scroll">
        <svg viewBox="0 0 960 260" role="img" aria-label=${t("history.timelineAria")}>
          <defs>
            <linearGradient id="history-reviewable-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.2" />
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0" />
            </linearGradient>
          </defs>
          ${model.grid.map(({ ratio, y }) => svg`
            <line x1=${CHART.left} y1=${y} x2=${CHART.right} y2=${y} class="history-chart-grid" />
            <text x=${CHART.left - 12} y=${y + 4} class="history-chart-axis" text-anchor="end">${compactBytes(model.maxValue * ratio)}</text>
          `)}
          ${model.areaPath ? svg`<path d=${model.areaPath} class="history-chart-area" />` : nothing}
          <path d=${model.reviewablePath} class="history-chart-line reviewable" />
          <path d=${model.freedPath} class="history-chart-line freed" />
          ${model.points.map((point) => timelinePoint(ctx, point))}
        </svg>
      </div>
    </section>
  `;
}

function scanCard(ctx, item) {
  const { t, compactBytes, formatCount } = ctx;
  const missing = item.snapshotAvailable === false;
  const bytes = (value) => (Number.isFinite(Number(value)) ? compactBytes(Number(value)) : "-");
  const metric = (value, key) => html`<span><strong>${value}</strong> ${t(key)}</span>`;
  return html`
    <article class="history-scan-card">
      <div class="history-scan-main">
        <span class="history-scan-icon">${icon(missing ? "ban" : "clock")}</span>
        <div>
          <h3>${ctx.fullDate(item.date)}</h3>
          <p>${message(ctx, "history.scanLine", { drive: item.drive || "-", duration: ctx.durationLabel(item.durationMs), before: bytes(item.freeBefore), after: bytes(item.freeAfter) })}</p>
        </div>
      </div>
      <div class="history-scan-metrics">
        ${metric(formatCount(item.candidates || 0), "history.metricCandidates")}
        ${metric(formatCount(item.duplicates || 0), "history.metricDuplicates")}
        ${metric(formatCount(item.skipped || 0), "history.metricSkipped")}
        ${metric(compactBytes(item.reviewable || 0), "history.metricReviewable")}
        ${metric(compactBytes(item.movedToQuarantine || 0), "history.metricQuarantine")}
        ${metric(compactBytes(item.restoredFromQuarantine || 0), "history.metricRestored")}
        ${metric(compactBytes(item.permanentlyDeleted || 0), "history.metricDeleted")}
      </div>
      <div class="history-scan-actions">
        <span class=${missing ? "history-status missing" : "history-status"}>${t(missing ? "history.snapshotMissing" : "history.reportLoadable")}</span>
        <button class="table-action" data-action="load-history-scan" data-id=${item.id} ?disabled=${missing}>${t(missing ? "history.unavailable" : "history.load")}</button>
      </div>
    </article>
  `;
}

export function historyView(ctx) {
  const { state, t, compactBytes } = ctx;
  const scans = Array.isArray(state.history) ? state.history : [];
  const totals = historyTotals(scans);
  const freeDelta = ctx.observedFreeDelta(scans[0]);
  const freeDeltaLabel = freeDelta == null ? "-" : `${freeDelta >= 0 ? "+" : ""}${compactBytes(freeDelta)}`;
  const keys = historyKeys(scans);
  const card = (label, value) => html`<article class="history-summary-card"><span>${t(label)}</span><strong>${value}</strong></article>`;
  return html`
    <section>
      <div class="page-heading">
        <h1>${t("history.title")}</h1>
        <p>${t("history.subtitle")}</p>
      </div>
      <section class="history-summary-cards">
        ${card("history.cardScans", totals.count)}
        ${card("history.cardMoved", compactBytes(totals.moved))}
        ${card("history.cardRestored", compactBytes(totals.restored))}
        ${card("history.cardDeleted", compactBytes(totals.deleted))}
        ${card("history.cardUnavailable", totals.unavailable)}
      </section>
      ${timeline(ctx, scans)}
      <section class="history-list">
        ${scans.length
          ? repeat(scans, (_item, index) => keys[index], (item) => scanCard(ctx, item))
          : emptyPanel("history", t("history.emptyTitle"), t("history.emptyText"))}
      </section>
      <h2>${t("history.currentSummary")}</h2>
      <section class="panel history-panel">
        <p>${icon("clock")} ${t("history.lastLoaded", { date: state.scanResult ? ctx.fullDate(state.scanResult.finishedAt) : t("history.noneLoaded") })}</p>
        <p>${icon("shield")} ${t("history.quarantinedNow", { size: compactBytes(ctx.totalQuarantined()) })}</p>
        <p>${icon("disk")} ${t("history.observedFreeDelta", { value: freeDeltaLabel })}</p>
      </section>
    </section>
  `;
}
