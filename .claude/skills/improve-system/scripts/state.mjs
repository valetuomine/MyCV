#!/usr/bin/env node
/**
 * Keeps the local state of /improve-system: the last processed time, earlier findings and their fixes, and the
 * scheduled reports not yet reviewed. The state never goes into the repository.
 *
 * Usage:
 *   node state.mjs path            Prints the state folder and file.
 *   node state.mjs show            Prints the state as JSON.
 *   node state.mjs ui-due          Prints whether the UI review is due (`uiReviewDue`).
 *   node state.mjs apply <file>    Merges a run file (see `applyRun`) into the state and prints the changes.
 *
 * `IMPROVE_SYSTEM_DIR` overrides the folder (tests use it).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATE_VERSION = 1;

/**
 * Finds the state folder: `%LOCALAPPDATA%\MyCV\improve-system`, or `~/.local/share/MyCV/improve-system`.
 * @returns {string} The folder.
 */
export const stateDir = () => {
  if (process.env.IMPROVE_SYSTEM_DIR) return process.env.IMPROVE_SYSTEM_DIR;
  const base = process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  return join(base, 'MyCV', 'improve-system');
};

/**
 * The state file path.
 * @returns {string} The path.
 */
export const statePath = () => join(stateDir(), 'state.json');

/**
 * Resolves a report name against the state folder, so a run file can name a report by its file name alone.
 * @param {string} report A file name or an absolute path.
 * @returns {string} The absolute path.
 */
export const reportPath = (report) => (isAbsolute(report) ? report : join(stateDir(), report));

/** Days after which the UI review is due again. */
export const UI_REVIEW_DAYS = 14;

/** The fields of a UI finding that each review refreshes. */
const UI_FIELDS = ['title', 'target', 'kind', 'area', 'view', 'viewport', 'screenshot', 'severity'];

/**
 * Creates an empty state. `findings` is keyed by id, and each finding has a `source`: `history` (the transcript and
 * Azure DevOps analysis) or `ui` (the UI review of `references/ui-review.md`). `lastUiReview` is the time of the last
 * UI review.
 * @returns {object} The state.
 */
export const emptyState = () => ({
  version: STATE_VERSION,
  lastProcessed: null,
  lastUiReview: null,
  findings: {},
  runs: [],
  pendingReports: [],
});

/**
 * Tells whether the UI review is due: never run, or run more than `days` days before `now`. The comparison is in
 * milliseconds; `daysSince` is the floored number of days, for display.
 * @param {object} state The state.
 * @param {string} [now] The current time, ISO.
 * @param {number} [days] The interval in days.
 * @returns {{ lastUiReview: string | null, daysSince: number | null, due: boolean }} The answer.
 */
export const uiReviewDue = (state, now = new Date().toISOString(), days = UI_REVIEW_DAYS) => {
  const last = toTime(state.lastUiReview);
  if (Number.isNaN(last)) return { lastUiReview: null, daysSince: null, due: true };
  const elapsed = toTime(now) - last;
  return { lastUiReview: state.lastUiReview, daysSince: Math.floor(elapsed / 86_400_000), due: elapsed > days * 86_400_000 };
};

/**
 * Reads the state, or an empty one when the file is missing or broken.
 * @returns {object} The state.
 */
export const readState = () => {
  const path = statePath();
  if (!existsSync(path)) return emptyState();
  try {
    return { ...emptyState(), ...JSON.parse(readFileSync(path, 'utf8')) };
  } catch {
    return emptyState();
  }
};

/**
 * Writes the state atomically.
 * @param {object} state The state.
 */
export const writeState = (state) => {
  mkdirSync(stateDir(), { recursive: true });
  const path = statePath();
  writeFileSync(`${path}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
};

/**
 * Turns an ISO time or a plain date into milliseconds. A plain date (`2026-11-04`) means the end of that day, so a
 * fix dated on the day a window starts is not taken as fixed before it.
 * @param {string | null | undefined} value The time.
 * @returns {number} Milliseconds, or NaN when the value is missing or invalid.
 */
export const toTime = (value) => {
  if (typeof value !== 'string') return Number.NaN;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) return Date.parse(`${value}T23:59:59.999Z`);
  return Date.parse(value);
};

/**
 * Tells whether a finding was fixed before a window started.
 * @param {object} finding The finding.
 * @param {string | null} since The window start.
 * @returns {boolean} True when the fix date is before the start.
 */
const fixedBefore = (finding, since) => toTime(finding.fix?.fixedAt) < toTime(since);

/**
 * Marks findings whose work item is done as fixed.
 * @param {object} findings The findings by id.
 * @param {{ id: string, date: string }[]} fixed The fixed findings.
 * @param {string[]} changes The change log.
 */
const applyFixed = (findings, fixed, changes) => {
  for (const { id, date } of fixed) {
    const finding = findings[id];
    if (!finding) continue;
    finding.fix = { ...finding.fix, fixedAt: date };
    finding.status = 'fixed';
    changes.push(`${id}: fixed`);
  }
};

/**
 * Tells whether a UI finding seen again counts as recurring. A UI review is a snapshot, not a window: the finding
 * recurred when its fix was merged before this review, or when an earlier review had found it gone.
 * @param {object} finding The finding.
 * @param {string} until The time of this review.
 * @returns {boolean} True when it recurred.
 */
const uiRecurred = (finding, until) =>
  finding.status === 'resolved' || (['fixed', 'recurring'].includes(finding.status) && toTime(finding.fix?.fixedAt) < toTime(until));

/**
 * Adds a finding seen for the first time.
 * @param {object} findings The findings by id.
 * @param {object} item The observed finding.
 * @param {string} until The time of this run.
 */
const addObserved = (findings, item, until) => {
  const { count = 1, ...fields } = item;
  findings[item.id] = {
    source: 'history',
    ...fields,
    status: 'open',
    firstSeen: until,
    lastSeen: until,
    occurrences: [{ until, count }],
    fix: null,
  };
};

/**
 * Tells whether a finding seen again came back after its fix.
 * @param {object} existing The stored finding.
 * @param {{ since: string | null, until: string }} window The run's window.
 * @returns {boolean} True when it recurred.
 */
const hasRecurred = (existing, window) =>
  existing.source === 'ui'
    ? uiRecurred(existing, window.until)
    : fixedBefore(existing, window.since) && ['fixed', 'resolved', 'recurring'].includes(existing.status);

/**
 * Updates a stored finding that was seen again and decides whether it recurred.
 * @param {object} existing The stored finding.
 * @param {object} item The observed finding.
 * @param {{ since: string | null, until: string }} window The run's window.
 * @param {string[]} changes The change log.
 */
const updateObserved = (existing, item, window, changes) => {
  for (const key of existing.source === 'ui' ? UI_FIELDS : ['title', 'target']) existing[key] = item[key] ?? existing[key];
  existing.lastSeen = window.until;
  existing.occurrences.push({ until: window.until, count: item.count ?? 1 });
  if (existing.status !== 'rejected' && hasRecurred(existing, window)) {
    changes.push(`${item.id}: recurring after ${existing.fix?.fixedAt ? 'the fix' : 'being gone'}`);
    existing.status = 'recurring';
  } else {
    changes.push(`${item.id}: seen again (${existing.status})`);
  }
};

/**
 * Upserts the findings seen in this run and decides whether a fixed one recurred.
 * @param {object} findings The findings by id.
 * @param {object[]} observed The findings seen in this run.
 * @param {{ since: string | null, until: string }} window The run's window.
 * @param {string[]} changes The change log.
 */
const applyObserved = (findings, observed, window, changes) => {
  for (const item of observed) {
    const existing = findings[item.id];
    if (existing) {
      updateObserved(existing, item, window, changes);
    } else {
      addObserved(findings, item, window.until);
      changes.push(`${item.id}: new`);
    }
  }
};

/**
 * Marks the UI findings that this UI review checked and no longer found as resolved. Only the ids that the review
 * names are touched, so a view that was not reviewed this time decides nothing.
 * @param {object} findings The findings by id.
 * @param {string[]} gone The ids.
 * @param {Set<string>} observedIds The ids observed in this run: a finding seen in this run is not gone.
 * @param {string} until The time of this review.
 * @param {string[]} changes The change log.
 */
const applyGone = (findings, gone, observedIds, until, changes) => {
  for (const id of gone) {
    const finding = findings[id];
    if (observedIds.has(id) || finding?.source !== 'ui' || ['rejected', 'resolved'].includes(finding.status)) continue;
    finding.status = 'resolved';
    finding.resolvedAt = until;
    changes.push(`${id}: resolved`);
  }
};

/**
 * Opens findings again whose work item was removed without a fix, so they can be proposed again.
 * @param {object} findings The findings by id.
 * @param {string[]} reopened The ids.
 * @param {string[]} changes The change log.
 */
const applyReopened = (findings, reopened, changes) => {
  for (const id of reopened) {
    const finding = findings[id];
    if (!finding) continue;
    finding.status = 'open';
    finding.fix = null;
    changes.push(`${id}: reopened`);
  }
};

/**
 * Marks fixed history findings that did not come back in this run as resolved. UI findings are decided by `gone`.
 * @param {object} findings The findings by id.
 * @param {Set<string>} seen The ids seen in this run.
 * @param {string | null} since The start of this run's window: only a fix before it can be resolved.
 * @param {string[]} changes The change log.
 */
const applyResolved = (findings, seen, since, changes) => {
  for (const finding of Object.values(findings)) {
    if (finding.source === 'ui' || seen.has(finding.id) || !['fixed', 'recurring'].includes(finding.status)) continue;
    if (!fixedBefore(finding, since)) continue;
    finding.status = 'resolved';
    changes.push(`${finding.id}: resolved`);
  }
};

/**
 * Marks findings as ticketed with the work item that was created for them.
 * @param {object} findings The findings by id.
 * @param {{ id: string, workItem: string | number, date?: string }[]} tickets The tickets.
 * @param {string} now The current time, ISO.
 * @param {string[]} changes The change log.
 */
const applyTickets = (findings, tickets, now, changes) => {
  for (const ticket of tickets) {
    const finding = findings[ticket.id];
    if (!finding) continue;
    finding.fix = { workItem: ticket.workItem, ticketedAt: ticket.date ?? now };
    finding.status = 'ticketed';
    changes.push(`${ticket.id}: ticketed as ${ticket.workItem}`);
  }
};

/**
 * Marks findings as rejected.
 * @param {object} findings The findings by id.
 * @param {string[]} rejected The ids.
 * @param {string[]} changes The change log.
 */
const applyRejected = (findings, rejected, changes) => {
  for (const id of rejected) {
    if (!findings[id]) continue;
    findings[id].status = 'rejected';
    changes.push(`${id}: rejected`);
  }
};

/**
 * Updates the run bookkeeping: the processed times, the pending reports and the run log.
 * @param {object} state The state (changed in place).
 * @param {object} runFile The run.
 * @param {{ now: string, history: boolean, uiReview: boolean, observed: number }} run The run's facts.
 */
const recordRun = (state, runFile, run) => {
  const later = (current) => Number.isNaN(toTime(current)) || toTime(runFile.until) > toTime(current);
  if (run.history && later(state.lastProcessed)) state.lastProcessed = runFile.until;
  if (run.uiReview && later(state.lastUiReview)) state.lastUiReview = runFile.until;
  const reviewed = new Set((runFile.reviewedReports ?? []).map(reportPath));
  state.pendingReports = state.pendingReports.filter((report) => !reviewed.has(reportPath(report)));
  if (runFile.scheduled && runFile.report) state.pendingReports.push(reportPath(runFile.report));
  state.runs.push({
    at: run.now,
    until: runFile.until,
    scheduled: Boolean(runFile.scheduled),
    history: run.history,
    uiReview: run.uiReview,
    observed: run.observed,
  });
  state.runs = state.runs.slice(-50);
};

/**
 * Merges one run into the state. The run file is written by the skill:
 * `{ until, scheduled?, report?, reviewedReports?, fixed?: [{id, date}], reopened?: [id], observed?: [{id, title,
 * category, target, kind, count, source?, area?, view?, viewport?, screenshot?, severity?}], tickets?: [{id,
 * workItem, date}], rejected?: [id], history?: boolean, uiReview?: boolean, gone?: [id] }`.
 * `reopened` lists findings whose work item was `Removed` without a fix.
 * `history: false` marks a run without the transcript analysis (`--ui`): it neither moves `lastProcessed` nor resolves
 * history findings. `uiReview: true` marks a run with a UI review: it sets `lastUiReview` to `until`, and `gone`
 * lists the earlier UI findings the review checked and no longer found; an id also in `observed` stays observed.
 * Order: fixed and reopened work items first, then this run's findings, then the fixed ones that stayed away are resolved.
 * A fixed history finding counts as recurring, or as resolved, only when it was fixed before this run's window
 * started, so a whole window after the fix decides it. A UI finding is decided by the review itself (`uiRecurred`,
 * `applyGone`).
 * @param {object} state The state (changed in place).
 * @param {object} runFile The run.
 * @param {string} [now] The current time, ISO.
 * @returns {string[]} The changes.
 */
export const applyRun = (state, runFile, now = new Date().toISOString()) => {
  if (Number.isNaN(Date.parse(runFile.until ?? ''))) throw new Error('The run file needs an ISO `until` time.');
  const changes = [];
  const history = runFile.history !== false;
  const uiReview = Boolean(runFile.uiReview);
  const window = { since: state.lastProcessed, until: runFile.until };
  const observed = (runFile.observed ?? []).filter((item) => item.id);
  applyFixed(state.findings, runFile.fixed ?? [], changes);
  applyReopened(state.findings, runFile.reopened ?? [], changes);
  applyObserved(state.findings, observed, window, changes);
  const observedIds = new Set(observed.map((item) => item.id));
  if (history) applyResolved(state.findings, observedIds, window.since, changes);
  if (uiReview) applyGone(state.findings, runFile.gone ?? [], observedIds, runFile.until, changes);
  applyTickets(state.findings, runFile.tickets ?? [], now, changes);
  applyRejected(state.findings, runFile.rejected ?? [], changes);
  recordRun(state, runFile, { now, history, uiReview, observed: observed.length });
  return changes;
};

/**
 * Runs the command line.
 * @param {string[]} argv The arguments.
 * @returns {string} The output.
 */
export const main = (argv) => {
  const [command, file] = argv;
  if (command === 'path') return JSON.stringify({ dir: stateDir(), state: statePath() });
  if (command === 'show') return JSON.stringify(readState(), null, 2);
  if (command === 'ui-due') return JSON.stringify(uiReviewDue(readState()));
  if (command === 'apply' && file) {
    const state = readState();
    const changes = applyRun(state, JSON.parse(readFileSync(file, 'utf8')));
    writeState(state);
    return JSON.stringify({ lastProcessed: state.lastProcessed, lastUiReview: state.lastUiReview, changes }, null, 2);
  }
  throw new Error('Usage: node state.mjs path | show | ui-due | apply <run.json>');
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(`${main(process.argv.slice(2))}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
