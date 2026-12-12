// "UAE", "United Arab Emirates" and "AE" are the same country. The app and
// the CRM write some names differently, so prices were not found.
const ALIAS = {
  ae: "ae", uae: "ae", "united arab emirates": "ae",
  gb: "gb", uk: "gb", "united kingdom": "gb",
  us: "us", usa: "us", "united states": "us", "united states of america": "us",
  sa: "sa", ksa: "sa", "saudi arabia": "sa",
  pk: "pk", pakistan: "pk",
};
const canon = (v) => {
  const s = String(v || "").toLowerCase().replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim();
  return ALIAS[s] || s;
};
/** Does this Countries row match a name or code? */
const isCountry = (row, want) => !!row && !!canon(want) && [row.name, row.code].some((x) => canon(x) === canon(want));
module.exports = { canon, isCountry };
