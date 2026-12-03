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

  return {
    hasSufficientExplanation(value) {
      return Array.from(String(value || '').replace(/\s/gu, '')).length >= 10;
    },
    normalizeAssetTag,
    duplicateAssetTagIndexes
  };
});
