// Reviewed for separately stated, ordinary retail repair charges. Exemptions,
// warranty arrangements and conditional charges need independent evidence.
export const AUTOMATIC_REPAIR_POLICY_VERSION = "repair-tax-2026-11-16-v3";

const POLICIES = {
  AZ: {
    part: "taxable", labor: "non_taxable",
    source: "https://azdor.gov/sites/default/files/2023-03/RULINGS_TPT_1993_tpr93-31.pdf",
    version: "repair-tax-AZ-2026-12-23-v1",
  },
  CA: {
    part: "taxable", labor: "non_taxable",
    source: "https://cdtfa.ca.gov/industry/auto-repair-garages/industry-topics.htm",
  },
  TX: {
    part: "taxable", labor: "non_taxable",
    source: "https://comptroller.texas.gov/taxes/publications/94-113.php",
  },
  IN: {
    part: "taxable", labor: "non_taxable",
    source: "https://www.in.gov/dor/files/sib15.pdf",
  },
  MA: {
    part: "taxable", labor: "non_taxable",
    source: "https://www.mass.gov/letter-ruling/letter-ruling-85-8-auto-repairs",
  },
  NJ: {
    part: "taxable", labor: "taxable",
    source: "https://www.nj.gov/treasury/taxation/pdf/pubs/sales/anj6.pdf",
  },
  TN: {
    part: "taxable", labor: "taxable",
    source: "https://revenue.support.tn.gov/hc/en-us/articles/360058683911-SUT-115-Services-Services-Subject-to-Sales-and-Use-Tax",
  },
  WA: {
    part: "taxable", labor: "taxable",
    source: "https://dor.wa.gov/book/export/html/1264",
  },
  OR: {
    part: "non_taxable", labor: "non_taxable",
    source: "https://www.oregon.gov/dor/programs/businesses/Pages/sales-tax.aspx",
  },
  NY: {
    part: "taxable", labor: "taxable",
    source: "https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/auto_repair.htm",
  },
};

/** Returns null for jurisdictions without a reviewed rule. */
export function reviewedRepairRules(state) {
  const policy = POLICIES[String(state || "").trim().toUpperCase()];
  if (!policy) return null;
  return {
    policyVersion: policy.version || AUTOMATIC_REPAIR_POLICY_VERSION,
    sources: [policy.source],
    repairRules: {
      part: { replacement_part: policy.part, core_charge: "unknown", shop_supply: "unknown", fee: "unknown", other_unknown: "unknown" },
      labor: { ordinary_repair: policy.labor, fabrication: "unknown", other_unknown: "unknown" },
    },
  };
}
