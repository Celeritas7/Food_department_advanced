/**
 * MorePage.jsx — the less-used screens, one tap from the bottom bar.
 */
import { LayerIcon, TagIcon, DataIcon } from '../ui/Icons';

const FermentIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M8 2h8M9 2v3.5a2 2 0 0 1-.6 1.4L6.6 8.7A2 2 0 0 0 6 10.1V20a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-9.9a2 2 0 0 0-.6-1.4l-1.8-1.8A2 2 0 0 1 15 5.5V2M6 14h12"/>
  </svg>
);

export const MORE_ITEMS = [
  { key: 'int', label: 'Preps', hint: 'Sauces, doughs and other preparations', icon: LayerIcon, tone: 'bg-purple/10 text-purple' },
  { key: 'fermentation', label: 'Fermentation batches', hint: 'Batch logs and next checks', icon: FermentIcon, tone: 'bg-sage/15 text-sage' },
  { key: 'cat', label: 'Categories', hint: 'Rename, merge and move categories', icon: TagIcon, tone: 'bg-terracotta/10 text-terracotta' },
  { key: 'data', label: 'Data and backup', hint: 'Import, export and reload', icon: DataIcon, tone: 'bg-charcoal/10 text-charcoal' },
];

export default function MorePage({ onOpen }) {
  return (
    <div className="min-h-screen bg-cream pb-24">
      <header className="bg-white border-b sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 py-4">
          <h1 className="font-semibold text-xl">More</h1>
          <p className="text-sm text-warm-gray">Everything else in the app</p>
        </div>
      </header>
      <main className="max-w-4xl mx-auto px-4 py-4">
        <ul className="bg-white rounded-xl border divide-y space-y-2">
          {MORE_ITEMS.map(item => (
            <li key={item.key}>
              <button onClick={() => onOpen(item.key)} className="w-full min-h-[56px] flex items-center gap-3 px-4 py-3 text-left hover:bg-cream">
                <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${item.tone}`}><item.icon /></span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold text-charcoal">{item.label}</span>
                  <span className="block text-xs text-warm-gray truncate">{item.hint}</span>
                </span>
                <span className="text-warm-gray" aria-hidden="true">›</span>
              </button>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
