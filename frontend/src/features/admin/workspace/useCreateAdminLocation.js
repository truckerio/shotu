import { useRef } from 'react';
import { api } from '../../../lib/api.js';
import { taxRequestKey } from '../commercial/tax-setup-model.js';

export function useCreateAdminLocation({ draft, onCreated, setState }) {
  const inFlight = useRef(false);
  const pending = useRef(null);
  return async event => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    const { customerBilling: _customerBilling, ...payload } = draft;
    pending.current = taxRequestKey(pending.current, payload, () => crypto.randomUUID());
    setState(current => ({ ...current, busy: true, error: '' }));
    try {
      const result = await api('/api/admin/locations', { method: 'POST', body: JSON.stringify({ ...payload, idempotencyKey: pending.current.key }) });
      pending.current = null;
      await onCreated(result.location);
      setState(current => ({ ...current, busy: false }));
    } catch (reason) { setState(current => ({ ...current, busy: false, error: reason.message })); }
    finally { inFlight.current = false; }
  };
}
