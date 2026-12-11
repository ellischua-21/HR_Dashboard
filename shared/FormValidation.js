(function (root, factory) {
  const validation = factory();
  if (typeof module === 'object' && module.exports) module.exports = validation;
  if (root) root.FormValidation = validation;
})(typeof window === 'undefined' ? globalThis : window, function () {
  function normalizeAssetTag(value) {
    return String(value ?? '')
      .trim()
      .toLowerCase();
  }

  function duplicateAssetTagIndexes(values, existing = []) {
    const seen = new Set(existing.map(normalizeAssetTag).filter(Boolean));
    const duplicates = [];
    values.forEach((value, index) => {
      const tag = normalizeAssetTag(value);
      if (!tag) return;
      if (seen.has(tag)) duplicates.push(index);
      else seen.add(tag);
    });
    return duplicates;
  }

  function calculateOvertimeHours(timeFrom, timeTo, field = {}) {
    const minutesOfDay = (value) => {
      const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ''));
      return match ? Number(match[1]) * 60 + Number(match[2]) : null;
    };
    const start = minutesOfDay(timeFrom);
    const end = minutesOfDay(timeTo);
    if (start === null || end === null) return { hours: null, error: 'time' };
    if (end <= start) return { hours: null, error: 'order' };

    const hours = (end - start) / 60;
    const min = Number(field.min ?? 1 / 60);
    const max = Number(field.max ?? 24);
    if (hours < min || hours > max) return { hours: null, error: 'range' };
    return { hours, error: null };
  }

  return {
    hasSufficientExplanation(value) {
      return Array.from(String(value || '').replace(/\s/gu, '')).length >= 10;
    },
    normalizeAssetTag,
    duplicateAssetTagIndexes,
    calculateOvertimeHours
  };
});
