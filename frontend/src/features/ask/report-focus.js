// Only interrupt broad requests; explicit measures and record lookups proceed.
export function reportFocus(text, { role, allShops } = {}) {
  if (role && !["admin", "office"].includes(role)) return null;
  const archive = role === "admin" && allShops;
  // Match only a broad question and optional time range. Keep the draft
  // unchanged for sending, including the user's dates and wording.
  const input = text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[?.!]$/, "")
    .replace(
      / (?:for |in |during )?(?:today|yesterday|(?:this|last|previous|past) (?:\d+ )?(?:weeks?|months?|quarters?|years?|days?)|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: \d{4})?|\d{4})$/i,
      "",
    )
    .replace(
      /^what (?:did (?:we|i) (?:purchase|buy)|have (?:we|i) (?:purchased|bought))$/i,
      "purchases",
    )
    .replace(/^what (?:are|were) (?:my|our) /i, "");
  if (
    /\b(how|help|why|find|which|who|what|list|by|top|most|highest|lowest|quantity|value|amount|count|price per|compare|trend|total|average|status|overdue|low[- ]stock|spend|spent|unpaid|due|(?:PO|WO|INV)[- ]?\d+|(?:for|from) (?:supplier|customer|vehicle|unit|part|invoice|workorder) [a-z0-9]+|on hand|available)\b/i.test(
      input,
    )
  )
    return null;
  if (
    !/\breports?\b/i.test(input) &&
    !/^(?:(?:show|give)(?: me)? )?(?:my |our |all )?(?:purchases|purchasing|invoices|collections|payments|work ?orders|inspections|repairs|stock|inventory|service plans|fills|direct receipts|service history|labor|parts usage)$/i.test(
      input,
    )
  )
    return null;
  if (
    /\bcosts?\b/i.test(input) &&
    !/\b(repairs?|parts?|labor|labour|maintenance) costs? reports?\b/i.test(
      input,
    )
  )
    return null;
  const choice = (question, options) => ({ question, options });
  if (
    /\b(direct receipts?|stock receipts?|non[- ]po receipts?|no[- ]po receipts?)\b/i.test(
      input,
    )
  )
    return choice("What would you like to see about direct receipts?", [
      ["Quantity by part", "direct received quantity by part"],
      ["Value by date", "direct received value by day"],
    ]);
  if (
    /\b((?:purchase |part |unit )?prices?|pricing|price history)\b/i.test(input)
  )
    return choice("Which purchase price would you like to see?", [
      ["Average price", "received unit cost by part"],
      ["Lowest price", "minimum received unit cost by part"],
      ["Highest price", "maximum received unit cost by part"],
    ]);
  if (/\b(purchases?|purchasing)\b/i.test(input))
    return choice("Which PO receipt figures do you need?", [
      ["Spend by date", "received purchase value by day"],
      ["Quantity by part", "received purchase quantity by part"],
      ["Spend by supplier", "received purchase value by supplier"],
    ]);
  if (/\b(service history|odoo)\b/i.test(input) && !archive)
    return choice(
      "Odoo history requires a company admin and all shops. Review local workorders instead?",
      [
        ["Workorders by day", "local workorder count by day"],
        ["Workorders by vehicle", "local workorder count by vehicle"],
      ],
    );
  if (/\b(service history|odoo)\b/i.test(input))
    return choice("What would you like to see from service history?", [
      ["Service orders", "Odoo service order count by day"],
      ["Parts listed", "Odoo listed part quantity by part"],
    ]);
  if (/\b(labou?r|mechanics?)\b/i.test(input))
    return choice("Do you need recorded time or internal labor costs?", [
      ["Time by vehicle", "recorded actual labor minutes by vehicle"],
      ["Time by day", "recorded actual labor minutes by day"],
      ["Labor cost", "known actual internal labor cost by vehicle"],
    ]);
  if (/\b(repairs?|maintenance|repair costs?)\b/i.test(input))
    return choice("What would you like to see about repairs?", [
      ["Repair costs", "repair total cost by vehicle"],
      [
        "Cost breakdown",
        "known repair parts, internal labor and outside vendor costs by vehicle",
      ],
      ["Cost coverage", "repair cost coverage by vehicle"],
      ["Labor time", "actual labor minutes by vehicle"],
    ]);
  if (/\b(payments?|collections?)\b/i.test(input))
    return choice("How should collections be broken down?", [
      ["By customer", "payments collected by customer"],
      ["By date", "payments collected by day"],
      ["By shop", "payments collected by yard"],
    ]);
  if (/\b(outstanding|receivables?|balances?)\b/i.test(input))
    return choice("Which balances do you want to review?", [
      ["By customer", "outstanding invoice balance by customer"],
      ["By shop", "outstanding invoice balance by yard"],
    ]);
  if (/\b(financial|invoices?|billing|customers?|sales|revenue)\b/i.test(input))
    return choice(
      "Which invoice figures do you need? Overdue invoices use recorded payment terms.",
      [
        ["Invoice charges", "issued invoice charges by customer"],
        ["Overdue invoices", "overdue invoices using recorded terms"],
        ["Payments collected", "payments collected by customer"],
        ["Outstanding balance", "outstanding invoice balance by customer"],
      ],
    );
  if (/\b(fills?|fuel)\b/i.test(input))
    return choice("What would you like to see about fills?", [
      ["Fill events", "fill events by day"],
      ["Quantity filled", "fill quantity by part"],
    ]);
  if (/\b(usage|consumption|parts? costs?)\b/i.test(input))
    return choice("What would you like to see about usage?", [
      ["Quantity used", "consumed quantity by part"],
      ["Jobs using parts", "jobs with actual part usage by part"],
      ["Known usage cost", "known actual part cost by part"],
    ]);
  if (/\b(service plans?|planned services?)\b/i.test(input))
    return choice("How would you like to see planned services?", [
      ["By date", "planned services created by day"],
      ["By vehicle", "planned services created by vehicle"],
      ["By status", "planned services created by status"],
    ]);
  if (/\bwork ?orders?\b/i.test(input))
    return choice("What would you like to see about workorders?", [
      ["Volume by day", "workorder count by day"],
      ["Time to close", "average workorder turnaround hours by vehicle"],
      ["Current status", "workorder count by status"],
    ]);
  if (/\b(stock|inventory|parts?)\b/i.test(input))
    return choice(
      "Which inventory figures do you need? Low stock uses saved shop minimums.",
      [
        ["Stock on hand", "current stock on hand by part"],
        ["Available stock", "current available stock by part"],
        ["Low stock", "low stock using saved minimums"],
        ["Parts used", "consumed quantity by part"],
      ],
    );
  if (/\binspections?\b/i.test(input))
    return choice("What would you like to see about inspections?", [
      ["By day", "inspection count by day"],
      ["By yard", "inspection count by yard"],
      ["Due inspections", "inspections currently due by vehicle"],
    ]);
  if (
    /^(?:(?:show|give|make|create|generate|build)(?: me)? )?(?:a |my |our |all )?reports?(?: (?:for|in|this|last) .*)?[?.!]?$/i.test(
      input,
    )
  )
    return {
      categories: true,
      question: "What kind of report would you like?",
      options: [
        ["Purchases", "purchase report"],
        ["Inventory", "inventory report"],
        ["Workorders", "workorder report"],
        ["Financial", "financial report"],
        ["Inspections", "inspection report"],
        ["Repairs", "repair report"],
        ["Labor", "labor report"],
        ["Usage", "usage report"],
        ["Fills", "fill report"],
        ["Service plans", "service plan report"],
        ...(archive ? [["Service history", "service history report"]] : []),
        ["Prices", "price report"],
        ["Direct receipts", "direct receipt report"],
      ],
    };
  return null;
}
