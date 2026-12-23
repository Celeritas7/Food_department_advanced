/** Which actions are saving right now. Buttons read it to disable themselves. */
import { createContext, useContext } from 'react';

export const BusyContext = createContext(() => false);
export const useBusy = () => useContext(BusyContext);

export function Spinner() {
  return (
    <span role="status" aria-label="Saving"
      className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin align-middle" />
  );
}
