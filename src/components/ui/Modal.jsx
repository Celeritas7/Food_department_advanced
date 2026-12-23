import { XIcon } from './Icons';

export default function Modal({ open, onClose, title, children }) {
  if (!open) return null;
  return (
    <div className="sheet-wrap">
      <div className="absolute inset-0 bg-charcoal/50" onClick={onClose} />
      <div className="sheet-panel relative sm:max-w-md bg-white shadow-lg fade overflow-y-auto">
        <div className="flex justify-between items-center px-6 py-3 border-b sticky top-0 bg-white z-10">
          <h2 className="font-semibold text-lg">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="min-w-[40px] flex items-center justify-center rounded-lg text-warm-gray hover:bg-light-gray/30"><XIcon /></button>
        </div>
        <div className="px-6 pt-4" style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom))' }}>{children}</div>
      </div>
    </div>
  );
}
