import { ChevronRight } from "@untitledui/icons";
import { useState } from "react";
import { Checkbox } from "../../components/ui/Checkbox.jsx";
import { PartConfigurationHistory } from "./OdooCompatibilityHistory.jsx";
import { useVehicleConfigurations } from "./useVehicleConfigurations.js";

export function PartCompatibilityChecklist({ catalogPartId, companyId, saved, selected, onChange, disabled, readOnly }) {
  const [query, setQuery] = useState("");
  const [expandedKey, setExpandedKey] = useState(null);
  const { configurations, error } = useVehicleConfigurations(!readOnly, companyId);
  const available = new Map([...saved, ...configurations].map((configuration) => [configuration.id, configuration]));
  const search = query.trim().toLowerCase();
  const matches = [...available.values()].filter(({ id, label }) =>
    !search || selected.includes(id) || label.toLowerCase().includes(search));
  if (readOnly && !saved.length) return null;

  return (
    <details className="inventory-compatibility" open>
      <summary>Vehicle compatibility</summary>
      <fieldset className="inventory-compatibility-checklist" aria-label="Vehicle compatibility" disabled={disabled}>
        {!readOnly ? <>
          <input
            className="inventory-compatibility-search"
            type="search"
            aria-label="Search truck and trailer configurations"
            placeholder="Search trucks and trailers"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
          {error ? <p role="alert">{error}</p> : null}
          {search && !matches.some(({ label }) => label.toLowerCase().includes(search)) && !error
            ? <p role="status">No matching configurations.</p> : null}
        </> : null}
        {matches.length ? <ul className="inventory-configuration-list">
          {matches.map(({ id, label }) => {
            const expanded = expandedKey === id;
            return <li key={id}>
              <div className="inventory-configuration-row">
                {readOnly ? <span>{label}</span> : <label>
                  <Checkbox checked={selected.includes(id)} onChange={(event) => {
                    onChange(event.target.checked ? [...selected, id] : selected.filter((key) => key !== id));
                  }} />
                  {label}
                </label>}
                <button type="button" className="inventory-configuration-history-toggle"
                  aria-label={`History for ${label}`} aria-expanded={expanded}
                  onClick={() => setExpandedKey(expanded ? null : id)}>
                  History <ChevronRight aria-hidden="true" />
                </button>
              </div>
              {expanded ? <PartConfigurationHistory catalogPartId={catalogPartId} configurationKey={id} /> : null}
            </li>;
          })}
        </ul> : null}
        <PartConfigurationHistory key={catalogPartId} catalogPartId={catalogPartId} configurationKey="unmatched" />
      </fieldset>
    </details>
  );
}
