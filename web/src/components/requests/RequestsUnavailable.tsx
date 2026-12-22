import { PageMessage } from '../PageMessage';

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
    <PageMessage
      page="Requests"
      title={serverOff ? 'Requests are turned off' : 'You can’t ask for titles with this account'}
      text={
        !serverOff
          ? 'Whoever runs this server can change that for you.'
          : isAdmin
            ? 'Turn them on to let people ask for films and shows.'
            : 'Whoever runs this server can turn them on.'
      }
      action={serverOff && isAdmin ? { label: 'Open request settings', onClick: onOpenSettings } : undefined}
    />
  );
}
