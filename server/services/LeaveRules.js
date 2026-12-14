const { manilaDate } = require('../../shared/DateUtils');

const LABELS = {
  'Vacation Leave (VL)': 'VL',
  'Sick Leave (SL)': 'SL',
  'SIL (Service Incentive Leave)': 'SIL',
  'Emergency Leave': 'EMERGENCY',
  'Maternity/Paternity Leave': 'MATERNITY_PATERNITY',
  Others: 'OTHER',
  Offset: 'OFFSET'
};
const ANNUAL_TYPES = [
  'VL',
  'SL',
  'SIL',
  'EMERGENCY',
  'MATERNITY_PATERNITY',
  'OTHER'
];

function rankKey(rank) {
  return String(rank || '')
    .trim()
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function defaultsFor(employee) {
  const rank = rankKey(employee?.rank);
  if (rank === 'rank and file') return { SIL: true, SL: false, VL: false };
  if (['supervisor', 'manager', 'director'].includes(rank))
    return { SL: true, VL: true, SIL: false };
  return {};
}

function standardAllowance(employee, type) {
  const defaults = defaultsFor(employee);
  if (!defaults[type]) return 0;
  return type === 'SIL' || rankKey(employee.rank) !== 'supervisor' ? 5 : 3;
}

function eligibleForTokens(employee) {
  return Boolean(
    employee &&
    employee.status === 'Regular' &&
    employee.record_status !== 'Archived'
  );
}

function silDueDate(employee) {
  const employed = String(employee?.date_employed || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(employed)) return '';
  const date = new Date(`${employed}T00:00:00Z`);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + 1);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}

function periods(data = {}) {
  if (Array.isArray(data.periods)) return data.periods;
  return [
    {
      dateFrom: data.dateFrom,
      dateTo: data.dateTo,
      days: data.days,
      yearAllocation: data.yearAllocation
    }
  ];
}

function validatePeriods(data = {}) {
  const rows = periods(data);
  if (!rows.length || rows.length > 100)
    return ['Add between 1 and 100 duration rows.'];
  const errors = [];
  const normalized = [];
  for (const [index, row] of rows.entries()) {
    const start = String(row?.dateFrom || '');
    const end = String(row?.dateTo || '');
    const days = Number(row?.days);
    const validDate = (value) =>
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    if (!validDate(start) || !validDate(end)) {
      errors.push(`Duration row ${index + 1} needs valid dates.`);
      continue;
    }
    const span =
      (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) /
        86400000 +
      1;
    if (end < start)
      errors.push(`Duration row ${index + 1} ends before it starts.`);
    if (
      !Number.isFinite(days) ||
      days <= 0 ||
      days > span ||
      !Number.isInteger(days * 2)
    )
      errors.push(
        `Duration row ${index + 1} days must be positive, within its date range, and in half-day increments.`
      );
    normalized.push({
      dateFrom: start,
      dateTo: end,
      days,
      yearAllocation: row.yearAllocation || null
    });
  }
  const total = normalized.reduce(
    (sum, row) => sum + (Number(row.days) || 0),
    0
  );
  if (total > 365) errors.push('Total leave days cannot exceed 365.');
  const ordered = normalized
    .filter((row) => row.dateFrom && row.dateTo)
    .sort((a, b) => a.dateFrom.localeCompare(b.dateFrom));
  for (let i = 1; i < ordered.length; i++)
    if (ordered[i].dateFrom <= ordered[i - 1].dateTo)
      errors.push('Duration date ranges cannot overlap.');
  return errors;
}

function offsetExpiry(approvedOn) {
  let date = String(approvedOn || manilaDate()).slice(0, 10);
  let counted = 0;
  while (counted < 60) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday !== 0) counted++;
    if (counted < 60) {
      const next = new Date(`${date}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      date = next.toISOString().slice(0, 10);
    }
  }
  return date;
}

module.exports = {
  LABELS,
  ANNUAL_TYPES,
  rankKey,
  defaultsFor,
  standardAllowance,
  eligibleForTokens,
  silDueDate,
  periods,
  validatePeriods,
  offsetExpiry
};
