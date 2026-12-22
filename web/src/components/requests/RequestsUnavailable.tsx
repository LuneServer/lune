import { TONAL_BUTTON } from './parts';

/** /requests when it isn't open to this person: which of the two reasons it is, and who can change it. */
export function RequestsUnavailable({
  serverOff,
  isAdmin,
  onOpenSettings,
}: {
  serverOff: boolean;
  isAdmin: boolean;
  onOpenSettings: () => void;
}) {
  return (
    <div>
      <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-[1.02] text-ink">Requests</h1>
      <div className="py-16 flex flex-col items-center gap-3 text-center">
        <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">
          {serverOff ? 'Requests are turned off' : 'You can’t ask for titles with this account'}
        </h2>
        <p className="text-[15px] text-ink-secondary max-w-md">
          {!serverOff
            ? 'Whoever runs this server can change that for you.'
            : isAdmin
              ? 'Turn them on to let people ask for films and shows.'
              : 'Whoever runs this server can turn them on.'}
        </p>
        {serverOff && isAdmin && (
          <button type="button" onClick={onOpenSettings} className={`${TONAL_BUTTON} mt-2`}>
            Open request settings
          </button>
        )}
      </div>
    </div>
  );
}
