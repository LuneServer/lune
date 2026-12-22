import { api, type UserPreferences, type UserProfile } from './api';

/**
 * The signed-in person's profile, but only while it is still `userId`. Tabs share one sign-in, so
 * another tab may have switched profile since this page loaded, and a change made here would land
 * on the wrong person. Saves that can be given `for_user_id` are checked again by the server.
 */
export async function loadOwnProfile(userId: string): Promise<UserProfile> {
  const profile = await api.getUserProfile();
  if (profile.id !== userId) {
    throw new Error('Someone switched profile in another tab. Reload the page before changing anything here.');
  }
  return profile;
}

/**
 * Saves only the given preferences. The server replaces the whole set, so the latest ones are read
 * first: a change made in another tab or app since then is kept.
 */
export async function saveOwnPreferences(userId: string, changes: Partial<UserPreferences>): Promise<UserPreferences> {
  const { preferences } = await loadOwnProfile(userId);
  const updated = await api.updateUserProfile({
    preferences: { ...preferences, ...changes },
    for_user_id: userId,
  });
  return updated.preferences;
}
