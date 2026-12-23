export const newModelLifetime = 7 * 24 * 60 * 60 * 1000;

const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

type NamedModel = { name: string; id: string };

// Compare the family first so reversing versions keeps model names and
// variants alphabetical. Treat dotted versions as integer components.
function compareLabels(a: string, b: string) {
  const version = /^(\D*)(\d+(?:\.\d+)*)/;
  const left = version.exec(a);
  const right = version.exec(b);
  if (left && right) {
    const family = names.compare(left[1], right[1]);
    if (family) return family;
    const newest = names.compare(right[2], left[2]);
    if (newest) return newest;
  }
  return names.compare(a, b);
}

export function compareModels(a: NamedModel, b: NamedModel) {
  return compareLabels(a.name, b.name) || compareLabels(a.id, b.id);
}
