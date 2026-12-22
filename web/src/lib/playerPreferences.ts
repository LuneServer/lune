import { api, type SubtitleStyle, type UserPreferences } from './api';
import { loadOwnProfile } from './ownProfile';
import { resolveSubtitleStyle } from './subtitleStyle';

/**
 * Saves only the subtitle options changed in the player, on top of the latest saved settings. The
 * player can stay open for hours, so its own copy may be older than a change made elsewhere.
 */
export async function saveSubtitleStyle(userId: string, changes: Partial<SubtitleStyle>): Promise<UserPreferences> {
  const { preferences } = await loadOwnProfile(userId);
  const updated = await api.updateUserProfile({
    preferences: { ...preferences, subtitle_style: { ...resolveSubtitleStyle(preferences.subtitle_style), ...changes } },
    for_user_id: userId,
  });
  return updated.preferences;
}
