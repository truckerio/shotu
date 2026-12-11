import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../lib/api.js";
import { createLocationTemplatePatch, resolveCreateLocation } from "./create-workorder-utils.js";
import {
  EMPTY_CREATE_ASSIGNMENT,
  canLoadCreateMechanics,
  createAssignmentClearedState,
  createAssignmentLoadedState,
  createAssignmentLoadingState,
  createLoadedLocationModel,
  createLocationSelectionPatch,
  createTemplateEndpoint,
} from "./create-location-controller-model.js";

const EMPTY_CALLBACK = () => {};

function stableFormSnapshot(form = {}) {
  const { laborProduct, locationName, ...draftFields } = form;
  return JSON.stringify(draftFields);
}

export function canAdoptInitialTemplateBaseline({
  currentForm = {},
  initialForm = null,
  templateAlreadyApplied = false,
} = {}) {
  return Boolean(initialForm)
    && !templateAlreadyApplied
    && stableFormSnapshot(currentForm) === stableFormSnapshot(initialForm);
}

export function useCreateLocationController({
  activeWorkorder = null,
  actorRole = "",
  currentForm = {},
  request = api,
  workspace = "",
  onClearLocationError = EMPTY_CALLBACK,
  onFormPatch = EMPTY_CALLBACK,
  onSelectionPatch = EMPTY_CALLBACK,
} = {}) {
  const callbacksRef = useRef({ onClearLocationError, onFormPatch, onSelectionPatch });
  const currentFormRef = useRef(currentForm);
  const initialCreateFormRef = useRef(currentForm);
  const templateBaselineAdoptedRef = useRef(false);
  callbacksRef.current = { onClearLocationError, onFormPatch, onSelectionPatch };
  currentFormRef.current = currentForm;

  useEffect(() => {
    if (!activeWorkorder && workspace === "generator") return;
    initialCreateFormRef.current = null;
    templateBaselineAdoptedRef.current = false;
  }, [activeWorkorder, workspace]);

  useEffect(() => {
    if (activeWorkorder || workspace !== "generator" || initialCreateFormRef.current) return;
    initialCreateFormRef.current = currentForm;
    templateBaselineAdoptedRef.current = false;
  }, [activeWorkorder, currentForm, workspace]);

  const [locations, setLocations] = useState([]);
  const [locationsState, setLocationsState] = useState({
    error: "",
    loading: !activeWorkorder && workspace === "generator",
  });
  const [assignment, setAssignment] = useState(EMPTY_CREATE_ASSIGNMENT);

  const selectedLocation = useMemo(
    () => resolveCreateLocation(locations, currentForm.locationId),
    [currentForm.locationId, locations],
  );

  const reloadLocations = useCallback(async () => {
    if (activeWorkorder || workspace !== "generator") {
      setLocations([]);
      setLocationsState({ error: "", loading: false });
      return null;
    }

    setLocationsState({ error: "", loading: true });
    try {
      const payload = await request(createTemplateEndpoint());
      const model = createLoadedLocationModel({
        currentLocationId: currentFormRef.current.locationId,
        currentLaborProduct: currentFormRef.current.laborProduct,
        payload,
      });
      setLocations(model.locations);
      setLocationsState({ error: "", loading: false });
      if (Object.keys(model.patch).length) {
        // Draft restoration may be queued in the same batch as this response.
        // Resolve defaults against the form when its state update is applied.
        callbacksRef.current.onFormPatch((current) => createLoadedLocationModel({
          currentLocationId: current.locationId,
          currentLaborProduct: current.laborProduct,
          payload,
        }), { reason: "locations-loaded" });
      }
      return model;
    } catch (error) {
      const message = error?.message || "Locations could not be loaded.";
      setLocations([]);
      setLocationsState({ error: message, loading: false });
      return null;
    }
  }, [activeWorkorder, request, workspace]);

  useEffect(() => {
    reloadLocations();
  }, [reloadLocations]);

  useEffect(() => {
    if (activeWorkorder || workspace !== "generator") return;
    const patch = createLocationTemplatePatch(currentForm, locations);
    if (Object.keys(patch).length) {
      const resetDraftBaseline = canAdoptInitialTemplateBaseline({
        currentForm,
        initialForm: initialCreateFormRef.current,
        templateAlreadyApplied: templateBaselineAdoptedRef.current,
      });
      templateBaselineAdoptedRef.current = true;
      callbacksRef.current.onFormPatch(patch, {
        reason: "template-reconciled",
        resetDraftBaseline,
      });
    }
  }, [activeWorkorder, currentForm, locations, workspace]);

  useEffect(() => {
    const locationId = selectedLocation?.location?.id || "";
    if (!canLoadCreateMechanics({ activeWorkorder, actorRole, selectedLocationId: locationId })) {
      setAssignment((current) => createAssignmentClearedState(current));
      return undefined;
    }

    setAssignment((current) => createAssignmentLoadedState(selectedLocation?.mechanics, current));
    return undefined;
  }, [activeWorkorder, actorRole, selectedLocation]);

  const selectLocation = useCallback((locationId) => {
    const patch = createLocationSelectionPatch(locations, locationId);
    if (!patch) return null;

    const currentLocationId = resolveCreateLocation(locations, currentFormRef.current.locationId)?.location?.id || "";
    if (currentLocationId !== patch.locationId) {
      setAssignment((current) => createAssignmentLoadingState(current));
    }
    callbacksRef.current.onClearLocationError("locationId");
    callbacksRef.current.onFormPatch(patch, {
      reason: "location-selected",
      resetDraftBaseline: false,
    });
    callbacksRef.current.onSelectionPatch(patch);
    return patch;
  }, [locations]);

  return {
    assignment,
    locations,
    locationsState,
    reloadLocations,
    selectLocation,
    selectedLocation,
    setAssignment,
  };
}
