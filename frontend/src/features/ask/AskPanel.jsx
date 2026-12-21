import { ArrowUpLeft, ClipboardCheck, Package, Tool02 } from "@untitledui/icons";

const examples = [
  [ClipboardCheck, "Which inspections are due?"],
  [Package, "Which parts are low?"],
  [Tool02, "Show open workorders"],
];

export function AskPanelIntro({ onChoose }) {
  return <div className="ask-intro ask-panel-intro">
    <h3>How can I help?</h3>
    <p>Name a yard to see just its results.</p>
    <div className="ask-examples" role="group" aria-label="Suggested questions">
      {examples.map(([Icon, question]) => (
        <button type="button" key={question} onClick={() => onChoose(question)}>
          <Icon aria-hidden="true" /><span>{question}</span><ArrowUpLeft aria-hidden="true" />
        </button>
      ))}
    </div>
  </div>;
}

const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// A conversation belongs to one company. Use only the names returned by
// Ask's authorized context. The server still authorizes every conversation.
export function panelDestination(text, locations, companyId) {
  const question = ' ' + normalize(text) + ' ';
  const mentioned = name => name && question.includes(' ' + name + ' ');
  const companies = new Map(locations.map(l => [l.companyId, l.companyName]));
  const named = [...companies].filter(([, name]) => name && mentioned(normalize(name)));
  const oneCompany = { error: "Ask about one company at a time." };
  if (named.length > 1) return oneCompany;

  const matches = new Map();
  for (const location of locations) {
    const full = normalize(location.name);
    const short = full.replace(/ (yard|shop)$/, "");
    // A short name can also be part of a vendor, vehicle or customer name.
    // Match explicit yard wording or a bounded phrase such as "in Boston".
    const labeled = mentioned(short + " yard") || mentioned(short + " shop");
    const alias = mentioned(short) && new RegExp(
      ` (?:in|at|for|from|yard|shop) ${short} (?:$|(?:in|on|for|from|this|last|today|yesterday|during|by|and|between) )`
    ).test(question);
    const name = mentioned(full) && full !== short ? full :
      labeled || alias || question.trim() === short ? short : null;
    if (!name) continue;
    if (!matches.has(name)) matches.set(name, []);
    matches.get(name).push(location);
  }
  const yards = [];
  for (const [name, candidates] of matches) {
    if ([...matches.keys()].some(other => other !== name && (' ' + other + ' ').includes(' ' + name + ' '))) continue;
    const choices = named.length ? candidates.filter(l => l.companyId === named[0][0]) : candidates;
    if (!choices.length) return oneCompany;
    if (choices.length > 1) {
      const names = [...new Set(choices.map(l => l.companyName))];
      return { error: names.length > 1
        ? 'That yard matches more than one company. Add ' + names.join(' or ') + ' to your question.'
        : 'Please include the full yard name in your question.' };
    }
    yards.push(choices[0]);
  }
  const target = yards[0]?.companyId || named[0]?.[0] || companyId;
  if (yards.some(l => l.companyId !== target)) return oneCompany;
  return { companyId: target, locationIds: yards.map(l => l.id) };
}
