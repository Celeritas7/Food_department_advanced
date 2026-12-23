/** A small dialog: a bottom sheet on phones, centred on wider screens. */
export default function Sheet({ label, onClose, children }) {
  return (
    <div className="sheet-wrap" role="dialog" aria-modal="true" aria-label={label}>
      <div className="absolute inset-0 bg-charcoal/50" onClick={onClose} />
      <div className="sheet-panel relative sm:max-w-sm bg-white shadow-lg fade overflow-y-auto px-5 pt-5 sheet-pad">
        {children}
      </div>
    </div>
  );
}
