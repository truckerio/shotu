import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../../lib/api.js";
import { formatLocaleNumber, interfaceText } from "../../../i18n/index.js";
import { textEntryProps } from "../../forms/text-entry-policy.js";
import {
  catalogAvailabilityText,
  catalogInventoryContextText,
  catalogInventoryIsLow,
  catalogPartDetails,
  normalizeCatalogResponse,
} from "./catalog-parts-model.js";
import { catalogPopupWidth, catalogSearchPlan } from "./part-catalog-popup-model.js";
import "./part-catalog-combobox.css";

const MIN_QUERY_LENGTH = 2;
const SEARCH_DELAY_MS = 250;

export function PartCatalogCombobox({
  workorderId,
  assetId,
  locationId,
  value,
  onChange,
  onSelect,
  onSelectedValueClose,
  onSelectedValueOpen,
  selectedValueOpen = false,
  disabled = false,
  label = "Part number or description",
  placeholder = "Part number or description",
  inputAriaLabel,
  inputPolicy = "search",
  allowAiFallback = false,
  allowManualEntry = true,
  catalogEndpoint = "/api/parts-helper/catalog",
  purpose = "issue",
  resultLimit = 8,
  popupAriaLabel = "Our inventory",
  suggestionQuery = "",
  locale = "en",
}) {
  const t = (key) => interfaceText(locale, key);
  const masterMatch = purpose === "master_match";
  const sourceLabel = t(masterMatch ? "parts.masterCatalog" : "parts.ourInventory");
  const reactId = useId();
  const inputId = `part-catalog-input-${reactId}`;
  const listboxId = `part-catalog-list-${reactId}`;
  const rootRef = useRef(null);
  const optionRefs = useRef([]);
  const requestSequence = useRef(0);
  const selectedQueryRef = useRef("");
  const [state, setState] = useState("idle");
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [popupWidth, setPopupWidth] = useState(null);
  const query = String(value || "");
  const normalizedQuery = query.trim();
  const { query: lookupQuery, limit: boundedResultLimit } = catalogSearchPlan({
    value: normalizedQuery,
    suggestionQuery,
    resultLimit,
  });

  useEffect(() => {
    function closeFromOutside(event) {
      if (!rootRef.current?.contains(event.target)) {
        setInteracting(false);
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", closeFromOutside);
    return () => document.removeEventListener("pointerdown", closeFromOutside);
  }, []);

  useEffect(() => {
    setInteracting(false);
    setOpen(false);
    setItems([]);
    setState("idle");
    selectedQueryRef.current = "";
  }, [locationId, workorderId]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  useEffect(() => {
    const sequence = ++requestSequence.current;
    const controller = new AbortController();
    setActiveIndex(-1);

    if (!interacting || disabled || (!workorderId && !locationId) || lookupQuery.length < MIN_QUERY_LENGTH
      || selectedQueryRef.current === normalizedQuery) {
      setItems([]);
      setState("idle");
      return () => controller.abort();
    }

    setState("waiting");
    setItems([]);
    const timer = window.setTimeout(async () => {
      setState("loading");
      try {
        const params = new URLSearchParams({
          ...(workorderId ? { workorderId } : { locationId, ...(assetId ? { assetId } : {}) }),
          q: lookupQuery,
          limit: String(boundedResultLimit),
          purpose,
        });
        const payload = await api(`${catalogEndpoint}?${params}`, { signal: controller.signal });
        if (controller.signal.aborted || sequence !== requestSequence.current) return;
        const result = normalizeCatalogResponse(payload);
        setItems(result.items);
        setState(!result.catalogAvailable ? "empty" : result.items.length ? "results" : "no-match");
        setOpen(true);
      } catch {
        if (controller.signal.aborted || sequence !== requestSequence.current) return;
        setItems([]);
        setState("error");
        setOpen(true);
      }
    }, SEARCH_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [assetId, boundedResultLimit, catalogEndpoint, disabled, interacting, locationId, lookupQuery, normalizedQuery, purpose, workorderId]);

  function select(part) {
    selectedQueryRef.current = part.partNumber.trim();
    onSelect(part);
    setInteracting(false);
    setOpen(false);
    setActiveIndex(-1);
  }

  function handleKeyDown(event) {
    if (event.key === "Escape") {
      // The desktop tools pane also listens for Escape. Keep this nested
      // combobox dismissal local so closing a dropdown never hides Chat or
      // Preview behind it.
      event.stopPropagation();
      setInteracting(false);
      setOpen(false);
      setActiveIndex(-1);
      onSelectedValueClose?.();
      return;
    }
    if (event.key === "Tab") {
      setInteracting(false);
      setOpen(false);
      return;
    }
    if (onSelectedValueOpen && !selectedValueOpen && ["ArrowDown", "Enter"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      onSelectedValueOpen();
      return;
    }
    if (state !== "results" || !items.length || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return;
    event.stopPropagation();
    if (event.key === "Enter") {
      if (open && activeIndex >= 0) {
        event.preventDefault();
        select(items[activeIndex]);
      }
      return;
    }
    event.preventDefault();
    setOpen(true);
    setActiveIndex((current) => {
      if (event.key === "ArrowDown") return current >= items.length - 1 ? 0 : current + 1;
      return current <= 0 ? items.length - 1 : current - 1;
    });
  }

  const showPopup = open && lookupQuery.length >= MIN_QUERY_LENGTH
    && ["waiting", "loading", "results", "no-match", "empty", "error"].includes(state);
  const activeOptionId = activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined;

  useLayoutEffect(() => {
    if (!showPopup || !rootRef.current) return undefined;
    const root = rootRef.current;

    function measure() {
      const anchor = root.getBoundingClientRect();
      setPopupWidth(catalogPopupWidth({
        anchorLeft: anchor.left,
        anchorWidth: anchor.width,
        viewportWidth: window.innerWidth,
      }));
    }

    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (observer) {
      observer.observe(root);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [showPopup]);

  return (
    <div className="part-catalog-field" ref={rootRef}>
      {label ? <label htmlFor={inputId}>{label}</label> : null}
      <input
        {...textEntryProps(inputPolicy)}
        id={inputId}
        role="combobox"
        aria-label={inputAriaLabel}
        aria-autocomplete="list"
        aria-expanded={showPopup || selectedValueOpen}
        aria-controls={showPopup ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        autoComplete="off"
        value={query}
        onChange={(event) => {
          selectedQueryRef.current = "";
          setInteracting(true);
          onChange(event.target.value);
          setOpen(true);
        }}
        onClick={() => {
          if (onSelectedValueOpen && !selectedValueOpen) {
            setInteracting(false);
            setOpen(false);
            onSelectedValueOpen();
          }
        }}
        onFocus={() => {
          if (onSelectedValueOpen) {
            setInteracting(false);
            setOpen(false);
            return;
          }
          setInteracting(true);
          if (normalizedQuery.length >= MIN_QUERY_LENGTH && selectedQueryRef.current !== normalizedQuery) setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled}
      />
      {showPopup ? (
        <div
          className="part-catalog-popup"
          id={listboxId}
          role="listbox"
          aria-label={locale === "en" ? popupAriaLabel : sourceLabel}
          style={popupWidth ? { "--part-catalog-popup-width": `${popupWidth}px` } : undefined}
        >
          {state === "results" ? (
            <ul role="presentation">
              {items.map((part, index) => {
                const positionCode = catalogInventoryContextText(part);
                return (
                  <li
                    id={`${listboxId}-option-${index}`}
                    role="option"
                    aria-selected={activeIndex === index}
                    className={activeIndex === index ? "is-active" : ""}
                    key={part.id}
                    ref={(element) => { optionRefs.current[index] = element; }}
                    onClick={() => select(part)}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <span className="part-catalog-option-heading">
                      <strong>{part.partNumber}</strong>
                      <small className={masterMatch
                        ? "part-catalog-source-label"
                        : `part-catalog-availability${catalogInventoryIsLow(part) ? " is-low" : ""}`}>
                        {masterMatch
                          ? sourceLabel
                          : catalogAvailabilityText(part, (value) => formatLocaleNumber(value, locale))}
                      </small>
                    </span>
                    <span>{catalogPartDetails(part, t, purpose)}</span>
                    {part.confirmedFit ? <small>Confirmed fit</small> : part.previouslyUsed ? <small>Previously used</small> : null}
                    {positionCode ? <small>{positionCode}</small> : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="part-catalog-state" role="status" aria-live="polite">
              {state === "waiting" || state === "loading"
                ? t(masterMatch ? "parts.searchingMasterCatalog" : "parts.searchingOurInventory")
                : state === "empty" || !allowManualEntry
                  ? t(masterMatch ? "parts.noMasterCatalogParts" : "parts.noCompanyParts")
                  : state === "error"
                    ? t("parts.lookupUnavailable")
                    : allowAiFallback
                      ? t(masterMatch ? "parts.noMasterCatalogMatch" : "parts.noCatalogMatchFind")
                      : t(masterMatch ? "parts.noMasterCatalogMatch" : "parts.noCatalogMatch")}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
