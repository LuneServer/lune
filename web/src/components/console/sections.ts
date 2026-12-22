import {
  BarChart3,
  Bell,
  FolderOpen,
  Globe,
  Inbox,
  LayoutDashboard,
  Link2,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

export type ConsoleSection =
  | 'overview'
  | 'libraries'
  | 'requests'
  | 'users'
  | 'invites'
  | 'playback'
  | 'insights'
  | 'network'
  | 'notifications'
  | 'maintenance'
  | 'activity';

export interface ConsoleSectionInfo {
  id: ConsoleSection;
  label: string;
  icon: LucideIcon;
  /** Extra words the command palette matches. */
  keywords: string;
}

export interface ConsoleGroup {
  /** Absent for Overview, which stands alone at the top. */
  label?: string;
  sections: ConsoleSectionInfo[];
}

/** The Console's pages in menu order: the sidebar (md+) and the phone sheet show them in these groups. */
export const CONSOLE_GROUPS: readonly ConsoleGroup[] = [
  {
    sections: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard, keywords: 'server status alerts streams' },
    ],
  },
  {
    label: 'Titles',
    sections: [
      { id: 'libraries', label: 'Libraries', icon: FolderOpen, keywords: 'scan rescan re-scan refresh metadata add library' },
      { id: 'requests', label: 'Requests', icon: Inbox, keywords: 'radarr sonarr approve queue' },
    ],
  },
  {
    label: 'People',
    sections: [
      { id: 'users', label: 'Users', icon: Users, keywords: 'accounts members permissions sessions' },
      { id: 'invites', label: 'Invites', icon: Link2, keywords: 'invite link' },
      { id: 'insights', label: 'Insights', icon: BarChart3, keywords: 'stats history watch time most watched direct play transcode tautulli' },
      { id: 'activity', label: 'Activity', icon: ShieldAlert, keywords: 'audit log security sign-ins alerts' },
    ],
  },
  {
    label: 'Server',
    sections: [
      { id: 'playback', label: 'Playback', icon: SlidersHorizontal, keywords: 'transcoding hardware ffmpeg introdb theintrodb skip intro watch together party' },
      { id: 'network', label: 'Network', icon: Globe, keywords: 'acme https proxy tailscale ip ban' },
      {
        id: 'notifications',
        label: 'Notifications',
        icon: Bell,
        keywords: 'notifications webhooks discord ntfy pushover smtp email api keys automation radarr sonarr bazarr scan',
      },
      { id: 'maintenance', label: 'Maintenance', icon: Wrench, keywords: 'housekeeping trickplay chapter stills run' },
    ],
  },
];

/** The same pages in one list, for the command palette and lookups. */
export const CONSOLE_SECTIONS: readonly ConsoleSectionInfo[] = CONSOLE_GROUPS.flatMap((g) => g.sections);

/** Count or status shown next to a section, e.g. "2 live" or a warning count. */
export interface ConsoleBadge {
  text: string;
  tone: 'default' | 'warn';
}

/** The colours of a count that needs a look: solid, so a small number reads in both themes. */
export const WARN_BADGE = 'bg-[#f5c451] text-[#0c0d12] font-semibold';

export type ConsoleBadges = Partial<Record<ConsoleSection, ConsoleBadge>>;
