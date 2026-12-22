/** What else goes when an account is deleted: names for a few profiles, a count for many. */
export function deletedProfilesText(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) {
    return `The profile ${names[0]} belongs to this account and will be deleted too, with its watch history.`;
  }
  const which =
    names.length <= 4 ? `The profiles ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : `${names.length} profiles`;
  return `${which} belong to this account and will be deleted too, with their watch history.`;
}
