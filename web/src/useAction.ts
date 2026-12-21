import { useState } from "react";

/**
 * Busy and error state for a component's API actions. `run(action,
 * failure)` sets `busy` while `action` runs (buttons disable on it), clears
 * `message` first and sets it to `failure` (a translated message) if the
 * action throws. With `rethrow` (the default) the error is thrown on, for
 * a caller that needs to know (e.g. to keep a field's text); otherwise it
 * is swallowed and `onSuccess` runs after an action that succeeded.
 * `setMessage` lets the component show other messages in the same place.
 */
export function useAction(options: { rethrow?: boolean; onSuccess?: () => void } = {}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run(action: () => Promise<void>, failure: string): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      options.onSuccess?.();
    } catch (err) {
      setMessage(failure);
      if (options.rethrow ?? true) throw err;
    } finally {
      setBusy(false);
    }
  }

  return { busy, message, setMessage, run };
}
