import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  Globe,
  Home,
  Info,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  LogOut,
  Network,
  RefreshCw,
  Save,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  api,
  ApiError,
  type CrowdSecStatus,
  type EdgeMode,
  type AirlockDevice,
  type AirlockStatus,
  type IPBan,
  type NetworkConfig,
  type TailscaleStatus,
} from '../../lib/api';
import { copyText } from '../../lib/clipboard';

interface Props {
  onNetworkConfigChange?: (cfg: NetworkConfig) => void;
}

function normalizeEdgeMode(mode?: string | null): EdgeMode {
  switch ((mode ?? '').trim().toLowerCase()) {
    case 'acme':
      return 'acme';
    case 'proxy':
      return 'proxy';
    case 'tailscale':
      return 'tailscale';
    case 'dev':
    case 'local':
    default:
      return 'local';
  }
}

function wildcardPreview(domain: string): string | null {
  const d = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!d || d.includes('*') || d.includes('/') || d.includes(':') || /\s/.test(d)) return null;
  const labels = d.split('.');
  if (labels.length < 3 || labels.some((l) => !l)) return null;
  if (labels.every((l) => /^\d+$/.test(l))) return null;
  return `*.${labels.slice(1).join('.')}`;
}

/** Parent zone when the admin typed a wildcard like "*.lune.com" into the Domain field. */
function wildcardParentFromInput(domain: string): string | null {
  const d = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!d.startsWith('*.')) return null;
  const parent = d.slice(2);
  if (!parent || parent.includes('*') || !parent.includes('.') || /[\s/:]/.test(parent)) return null;
  return parent;
}

function normalizeNetworkConfig(raw?: Partial<NetworkConfig> | null): NetworkConfig {
  return {
    edge_mode: normalizeEdgeMode(raw?.edge_mode),
    active_edge_mode: raw?.active_edge_mode ? normalizeEdgeMode(raw.active_edge_mode) : undefined,
    restart_required: Boolean(raw?.restart_required),
    public_url: raw?.public_url ?? '',
    trusted_proxies: raw?.trusted_proxies ?? '',
    domain: raw?.domain ?? '',
    acme_email: raw?.acme_email ?? '',
    acme_staging: Boolean(raw?.acme_staging),
    acme_wildcard: Boolean(raw?.acme_wildcard),
    acme_dns_provider: raw?.acme_dns_provider === 'cloudflare' ? 'cloudflare' : '',
    cf_api_token: raw?.cf_api_token ?? '',
    has_cf_api_token: Boolean(raw?.has_cf_api_token),
    admin_lan_only: Boolean(raw?.admin_lan_only),
    ip_allowlist: raw?.ip_allowlist ?? '',
    ip_blocklist: raw?.ip_blocklist ?? '',
    crowdsec_enabled: Boolean(raw?.crowdsec_enabled),
    crowdsec_url: raw?.crowdsec_url ?? '',
    crowdsec_api_key: raw?.crowdsec_api_key ?? '',
    has_crowdsec_api_key: Boolean(raw?.has_crowdsec_api_key),
    airlock_enabled: Boolean(raw?.airlock_enabled),
    airlock_block_admin: raw?.airlock_block_admin !== false,
    airlock_require_approval: Boolean(raw?.airlock_require_approval),
    airlock_max_devices_per_user: raw?.airlock_max_devices_per_user ?? 8,
    tsnet_enabled: Boolean(raw?.tsnet_enabled),
    tsnet_hostname: raw?.tsnet_hostname || 'lune',
    tsnet_auth_key: raw?.tsnet_auth_key ?? '',
    has_tsnet_auth_key: Boolean(raw?.has_tsnet_auth_key),
    tsnet_control_url: raw?.tsnet_control_url ?? '',
  };
}

const DEFAULT_CONFIG: NetworkConfig = normalizeNetworkConfig();

const MODE_CARDS: {
  id: EdgeMode;
  title: string;
  badge: string;
  description: string;
  icon: typeof Home;
}[] = [
  {
    id: 'local',
    title: 'Entirely Local',
    badge: 'local',
    description: 'LAN HTTP on port 5863. No external exposure, TLS, or proxy headers.',
    icon: Home,
  },
  {
    id: 'acme',
    title: 'Lune Built-in HTTPS',
    badge: 'acme',
    description:
      "Automatic Let's Encrypt TLS directly in Lune on ports 443 & 80. Zero reverse proxy needed.",
    icon: ShieldCheck,
  },
  {
    id: 'proxy',
    title: 'Reverse Proxy',
    badge: 'proxy',
    description:
      'Behind Nginx Proxy Manager, SWAG, Traefik, or Caddy (port 5865 with Airlock enabled, or 5863 directly).',
    icon: Globe,
  },
  {
    id: 'tailscale',
    title: 'Tailscale',
    badge: 'tailscale',
    description:
      'Private mesh access via Tailscale Serve on port 5863. Zero open ports, works behind CGNAT.',
    icon: Network,
  },
];

export function ConsoleNetwork({ onNetworkConfigChange }: Props) {
  const [cfg, setCfg] = useState<NetworkConfig>(DEFAULT_CONFIG);
  const wildcardParent = cfg.edge_mode === 'acme' ? wildcardParentFromInput(cfg.domain) : null;
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [saveState, setSaveState] = useState<'none' | 'live' | 'restart'>('none');
  const [bans, setBans] = useState<IPBan[]>([]);
  const [banIP, setBanIP] = useState('');
  const [banReason, setBanReason] = useState('');
  const [banMinutes, setBanMinutes] = useState('60');
  const [banBusy, setBanBusy] = useState(false);
  const [banErr, setBanErr] = useState('');
  const [csStatus, setCsStatus] = useState<CrowdSecStatus | null>(null);
  const [csTesting, setCsTesting] = useState(false);
  const [csTestResult, setCsTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [csRefreshing, setCsRefreshing] = useState(false);
  const [airlockStatus, setAirlockStatus] = useState<AirlockStatus | null>(null);
  const [airlockDevices, setAirlockDevices] = useState<AirlockDevice[]>([]);
  const [airlockBusy, setAirlockBusy] = useState(false);
  const [airlockErr, setAirlockErr] = useState('');
  const [knockLabel, setKnockLabel] = useState('');
  const [knockLink, setKnockLink] = useState('');
  const [knockCopied, setKnockCopied] = useState(false);
  const [advancedIPOpen, setAdvancedIPOpen] = useState(false);
  const [tsStatus, setTsStatus] = useState<TailscaleStatus | null>(null);
  const [tsRefreshing, setTsRefreshing] = useState(false);
  const [tsLoggingOut, setTsLoggingOut] = useState(false);

  async function loadTailscaleStatus() {
    setTsRefreshing(true);
    try {
      const st = await api.adminGetTailscaleStatus();
      setTsStatus(st);
    } catch {
      // Non-fatal if status endpoint unavailable
    } finally {
      setTsRefreshing(false);
    }
  }

  async function handleLogoutTailscale() {
    setTsLoggingOut(true);
    setErr('');
    try {
      await api.adminLogoutTailscale();
      await loadTailscaleStatus();
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to log out Tailscale node');
    } finally {
      setTsLoggingOut(false);
    }
  }

  async function loadAirlockState() {
    try {
      const [st, devRes] = await Promise.all([
        api.getAirlockStatus().catch(() => null),
        api.adminListAirlockDevices().catch(() => ({ devices: [] })),
      ]);
      setAirlockStatus(st);
      setAirlockDevices(devRes.devices ?? []);
    } catch {
      // Non-fatal
    }
  }

  async function loadCrowdSecStatus() {
    setCsRefreshing(true);
    try {
      const st = await api.adminGetCrowdSecStatus();
      setCsStatus(st);
    } catch {
      // Non-fatal if CrowdSec status endpoint unavailable
    } finally {
      setCsRefreshing(false);
    }
  }

  async function handleTestCrowdSec() {
    setCsTestResult(null);
    setCsTesting(true);
    try {
      const res = await api.adminTestCrowdSec({
        url: (cfg.crowdsec_url ?? '').trim(),
        api_key: (cfg.crowdsec_api_key ?? '').trim() || undefined,
      });
      setCsTestResult(res);
    } catch (error) {
      setCsTestResult({
        ok: false,
        message: error instanceof ApiError ? error.message : 'Failed to test CrowdSec connection',
      });
    } finally {
      setCsTesting(false);
    }
  }

  async function loadBans() {
    try {
      const res = await api.adminListIPBans();
      setBans(res.bans ?? []);
    } catch {
      // Non-fatal if bans endpoint unavailable
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    Promise.all([
      api.adminGetNetworkConfig(),
      api.adminListIPBans().catch(() => ({ bans: [] })),
      api.adminGetCrowdSecStatus().catch(() => null),
      api.getAirlockStatus().catch(() => null),
      api.adminListAirlockDevices().catch(() => ({ devices: [] })),
      api.adminGetTailscaleStatus().catch(() => null),
    ])
      .then(([res, banRes, crowdsecRes, aSt, aDevs, tsRes]) => {
        if (!cancelled) {
          setCfg(normalizeNetworkConfig(res));
          setBans(banRes.bans ?? []);
          setCsStatus(crowdsecRes);
          setAirlockStatus(aSt);
          setAirlockDevices(aDevs.devices ?? []);
          setTsStatus(tsRes);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setErr(error instanceof ApiError ? error.message : 'Failed to load network settings');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll embedded Tailscale status while connecting or awaiting interactive login approval.
  useEffect(() => {
    if (
      !tsStatus?.enabled ||
      (tsStatus.backend_state !== 'Starting' && tsStatus.backend_state !== 'NeedsLogin')
    ) {
      return;
    }
    const id = window.setInterval(() => {
      void loadTailscaleStatus();
    }, 3000);
    return () => window.clearInterval(id);
  }, [tsStatus?.enabled, tsStatus?.backend_state]);

  async function handleManualBan() {
    const ip = banIP.trim();
    if (!ip) return;
    setBanErr('');
    setBanBusy(true);
    try {
      const mins = Math.max(0, parseInt(banMinutes, 10) || 0);
      await api.adminBanIP({
        ip,
        reason: banReason.trim() || undefined,
        duration_minutes: mins,
      });
      setBanIP('');
      setBanReason('');
      await loadBans();
    } catch (error) {
      setBanErr(error instanceof ApiError ? error.message : 'Failed to ban IP');
    } finally {
      setBanBusy(false);
    }
  }

  async function handleUnban(ip: string) {
    setBanErr('');
    try {
      await api.adminUnbanIP(ip);
      await loadBans();
    } catch (error) {
      setBanErr(error instanceof ApiError ? error.message : 'Failed to unban IP');
    }
  }

  function updateField<K extends keyof NetworkConfig>(key: K, value: NetworkConfig[K]) {
    setCfg((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'edge_mode') {
        const prevPublic = prev.edge_mode === 'acme' || prev.edge_mode === 'proxy';
        const nextPublic = value === 'acme' || value === 'proxy';
        if (!prevPublic && nextPublic) {
          next.airlock_enabled = true;
        } else if (!nextPublic) {
          next.airlock_enabled = false;
        }
        if (value === 'local') {
          next.tsnet_enabled = false;
        }
      }
      if (key === 'acme_dns_provider' && value !== 'cloudflare') {
        next.acme_wildcard = false;
      }
      return next;
    });
    if (saveState !== 'none') setSaveState('none');
    if (err) setErr('');
  }

  async function handleCreateKnock() {
    setAirlockErr('');
    setAirlockBusy(true);
    try {
      const res = await api.adminCreateAirlockKnock({
        label: knockLabel.trim() || 'Direct Admission',
        expires_in_hours: 24,
        max_uses: 1,
      });
      const base =
        cfg.edge_mode === 'acme' && cfg.domain.trim()
          ? `https://${cfg.domain.trim()}`
          : (cfg.public_url.trim() || window.location.origin).replace(/\/+$/, '');
      setKnockLink(`${base}${res.knock_path}`);
      setKnockLabel('');
      setKnockCopied(false);
    } catch (error) {
      setAirlockErr(error instanceof ApiError ? error.message : 'Failed to create knock link');
    } finally {
      setAirlockBusy(false);
    }
  }

  async function handleApproveDevice(id: string) {
    setAirlockErr('');
    try {
      await api.adminApproveAirlockDevice(id);
      await loadAirlockState();
    } catch (error) {
      setAirlockErr(error instanceof ApiError ? error.message : 'Failed to approve device');
    }
  }

  async function handleRevokeDevice(id: string) {
    setAirlockErr('');
    try {
      await api.adminRevokeAirlockDevice(id);
      await loadAirlockState();
    } catch (error) {
      setAirlockErr(error instanceof ApiError ? error.message : 'Failed to revoke device');
    }
  }

  async function persistNetworkConfig(source: NetworkConfig) {
    setErr('');
    setSaveState('none');
    setSaving(true);
    try {
      const payload: NetworkConfig = {
        edge_mode: source.edge_mode,
        public_url: source.public_url.trim(),
        trusted_proxies: source.trusted_proxies.trim(),
        domain: source.domain.trim(),
        acme_email: source.acme_email.trim(),
        acme_staging: Boolean(source.acme_staging),
        acme_wildcard: Boolean(source.acme_wildcard && source.acme_dns_provider === 'cloudflare'),
        acme_dns_provider: source.acme_dns_provider,
        cf_api_token: source.cf_api_token.trim(),
        admin_lan_only: Boolean(source.admin_lan_only),
        ip_allowlist: (source.ip_allowlist ?? '').trim(),
        ip_blocklist: (source.ip_blocklist ?? '').trim(),
        crowdsec_enabled: Boolean(source.crowdsec_enabled),
        crowdsec_url: (source.crowdsec_url ?? '').trim(),
        crowdsec_api_key: (source.crowdsec_api_key ?? '').trim(),
        airlock_enabled:
          source.edge_mode === 'acme' || source.edge_mode === 'proxy'
            ? Boolean(source.airlock_enabled)
            : false,
        airlock_block_admin: source.airlock_block_admin !== false,
        airlock_require_approval: Boolean(source.airlock_require_approval),
        airlock_max_devices_per_user: Math.min(
          100,
          Math.max(1, Number(source.airlock_max_devices_per_user) || 8),
        ),
        tsnet_enabled: source.edge_mode !== 'local' && Boolean(source.tsnet_enabled),
        tsnet_hostname: (source.tsnet_hostname ?? 'lune').trim(),
        tsnet_auth_key: (source.tsnet_auth_key ?? '').trim(),
        tsnet_control_url: (source.tsnet_control_url ?? '').trim(),
      };
      const saved = normalizeNetworkConfig(await api.adminSaveNetworkConfig(payload));
      setCfg(saved);
      setSaveState(saved.restart_required ? 'restart' : 'live');
      onNetworkConfigChange?.(saved);
      void loadCrowdSecStatus();
      void loadAirlockState();
      void loadTailscaleStatus();
    } catch (error) {
      setErr(error instanceof ApiError ? error.message : 'Failed to save network settings');
    } finally {
      setSaving(false);
    }
  }

  async function handleSwitchToTailscaleMode() {
    await persistNetworkConfig({
      ...cfg,
      edge_mode: 'tailscale',
      airlock_enabled: false,
      tsnet_enabled: false,
    });
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setErr('');
    setSaveState('none');

    if (cfg.edge_mode === 'acme' && !cfg.domain.trim()) {
      setErr('A domain name is required for Lune Built-in HTTPS.');
      return;
    }
    if (cfg.edge_mode === 'acme' && cfg.domain.includes('*')) {
      const parent = wildcardParentFromInput(cfg.domain) ?? 'example.com';
      setErr(
        `Lune answers on one exact address. Enter it as e.g. watch.${parent} and turn on the wildcard certificate; Lune will request *.${parent}.`,
      );
      return;
    }
    if (cfg.edge_mode === 'acme' && cfg.acme_wildcard) {
      if (cfg.acme_dns_provider !== 'cloudflare') {
        setErr('Wildcard certificates require Cloudflare DNS-01 validation.');
        return;
      }
      if (!wildcardPreview(cfg.domain)) {
        setErr('Wildcard certificates require a subdomain such as lune.example.com.');
        return;
      }
    }

    await persistNetworkConfig(cfg);
  }

  if (loading) {
    return (
      <div className="rounded-xl bg-surface border border-tone/[0.08] p-8 flex items-center justify-center gap-2 text-sm text-ink-secondary">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading network configuration…
      </div>
    );
  }

  const activeMode = cfg.active_edge_mode ? normalizeEdgeMode(cfg.active_edge_mode) : undefined;

  const embeddedTailscalePanel = (
    <div className="space-y-3 rounded-lg bg-canvas/60 border border-tone/[0.08] p-3.5 text-sm">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
          <input
            type="checkbox"
            checked={Boolean(cfg.tsnet_enabled)}
            onChange={(e) => updateField('tsnet_enabled', e.target.checked)}
            className="accent-accent mt-0.5 shrink-0 cursor-pointer"
          />
          <div>
            <div className="font-medium text-ink">Enable built-in Tailscale node</div>
            <div className="text-xs text-ink-secondary mt-0.5">
              {cfg.edge_mode === 'tailscale'
                ? 'Registers Lune directly onto your private tailnet (HTTPS + private :5863) with no separate Tailscale daemon or container needed.'
                : 'Connects Lune directly to your private tailnet so you can manage Admin Console or stream privately even while Airlock blocks admin routes on the internet.'}
            </div>
          </div>
        </label>
        {tsStatus?.enabled && (
          <span
            className={`px-2 py-0.5 rounded-full text-xs font-medium shrink-0 ${
              tsStatus.running
                ? 'bg-healthy/15 text-healthy'
                : tsStatus.backend_state === 'NeedsLogin'
                  ? 'bg-warning/15 text-warning'
                  : 'bg-tone/10 text-ink-secondary'
            }`}
          >
            {tsStatus.running ? 'Connected' : tsStatus.backend_state}
          </span>
        )}
      </div>

      {tsStatus?.external_detected && (
        <div className="rounded-lg bg-warning/10 border border-warning/30 px-3 py-2 text-xs text-warning flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            External Tailscale detected on this host/container (for example Unraid&apos;s{' '}
            <strong>Use Tailscale</strong> toggle). Leave the built-in node off unless you
            intentionally want a second node on your tailnet.
          </span>
        </div>
      )}

      {cfg.tsnet_enabled && (
        <div className="pl-6 space-y-3 pt-2 border-t border-tone/[0.06]">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="lune-net-ts-hostname"
                className="block text-[13px] font-medium text-ink-secondary mb-1"
              >
                Tailscale Hostname
              </label>
              <input
                id="lune-net-ts-hostname"
                type="text"
                value={cfg.tsnet_hostname ?? 'lune'}
                onChange={(e) => updateField('tsnet_hostname', e.target.value)}
                placeholder="lune"
                className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
              />
              <p className="text-[13px] text-ink-muted mt-1">
                Appears as{' '}
                <span className="font-mono text-ink">
                  https://{(cfg.tsnet_hostname || 'lune').trim()}.&lt;tailnet&gt;.ts.net
                </span>
              </p>
            </div>

            <div>
              <label
                htmlFor="lune-net-ts-authkey"
                className="block text-[13px] font-medium text-ink-secondary mb-1"
              >
                Auth Key <span className="text-ink-muted">(optional)</span>
              </label>
              <input
                id="lune-net-ts-authkey"
                type="password"
                autoComplete="new-password"
                value={cfg.tsnet_auth_key ?? ''}
                onChange={(e) => updateField('tsnet_auth_key', e.target.value)}
                placeholder={
                  cfg.has_tsnet_auth_key
                    ? 'Saved (leave blank to keep)'
                    : 'tskey-auth-... or leave blank for browser login'
                }
                className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
              />
              <p className="text-[13px] text-ink-muted mt-1">
                Leave blank to approve via a one-time Tailscale login link after saving.
              </p>
            </div>
          </div>

          <div>
            <label
              htmlFor="lune-net-ts-control-url"
              className="block text-[13px] font-medium text-ink-secondary mb-1"
            >
              Custom Control URL <span className="text-ink-muted">(optional, for Headscale)</span>
            </label>
            <input
              id="lune-net-ts-control-url"
              type="url"
              value={cfg.tsnet_control_url ?? ''}
              onChange={(e) => updateField('tsnet_control_url', e.target.value)}
              placeholder="https://headscale.example.com"
              className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
            />
          </div>

          {tsStatus?.enabled && (
            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-sm font-medium text-ink">
                  Node Status:{' '}
                  <span className="font-mono text-ink-secondary">{tsStatus.backend_state}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={tsRefreshing}
                    onClick={() => void loadTailscaleStatus()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-surface hover:bg-elevated disabled:opacity-50 border border-hairline text-xs text-ink-secondary hover:text-ink h-8 px-2.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${tsRefreshing ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                  <button
                    type="button"
                    disabled={tsLoggingOut}
                    onClick={() => void handleLogoutTailscale()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-surface hover:bg-danger/15 disabled:opacity-50 border border-hairline hover:border-danger/30 text-xs text-ink-secondary hover:text-danger h-8 px-2.5 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {tsLoggingOut ? 'Signing out…' : 'Sign Out & Reset'}
                  </button>
                </div>
              </div>

              {tsStatus.auth_url && (
                <div className="rounded-lg bg-warning/10 border border-warning/30 p-3 flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-xs text-warning">
                    Approve this Lune node in your Tailscale account to finish connecting.
                  </span>
                  <a
                    href={tsStatus.auth_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover text-on-accent font-semibold text-xs px-3 py-1.5"
                  >
                    Sign in to Tailscale
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}

              {tsStatus.https_url && (
                <div className="text-xs text-ink-secondary flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    Tailscale URL:{' '}
                    <a
                      href={tsStatus.https_url}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-ink underline"
                    >
                      {tsStatus.https_url}
                    </a>
                  </span>
                  {tsStatus.tailscale_ips.length > 0 && (
                    <span>
                      IP:{' '}
                      <span className="font-mono text-ink">
                        {tsStatus.tailscale_ips.join(', ')}
                      </span>
                    </span>
                  )}
                </div>
              )}

              {tsStatus.last_error && (
                <div className="text-xs text-danger">{tsStatus.last_error}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <form onSubmit={handleSave} className="space-y-6">
      {/* Pending restart notice on load (before user clicks Save again) */}
      {cfg.restart_required && saveState === 'none' && (
        <div className="rounded-xl bg-warning/10 border border-warning/30 px-4 py-3 text-sm text-warning flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <span className="font-semibold">Restart pending:</span> Lune is currently running in{' '}
            <span className="font-mono">{activeMode ?? 'local'}</span> mode. Restart your Lune
            container to switch to <span className="font-mono">{cfg.edge_mode}</span>.
          </div>
        </div>
      )}

      {/* Access Mode Selection Cards */}
      <div className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-ink">Access Mode</h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            Choose how clients reach this Lune server and how TLS and forwarded headers are handled.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Access mode">
          {MODE_CARDS.map((card) => {
            const Icon = card.icon;
            const selected = cfg.edge_mode === card.id;
            const isRunning = activeMode === card.id;

            return (
              <button
                key={card.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => updateField('edge_mode', card.id)}
                className={`text-left rounded-xl p-4 border transition-colors cursor-pointer flex flex-col gap-2.5 ${
                  selected
                    ? 'bg-elevated border-accent/70 ring-1 ring-accent/30'
                    : 'bg-surface border-tone/[0.08] hover:border-tone/25 hover:bg-surface/90'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                        selected
                          ? 'bg-accent text-on-accent border-accent'
                          : 'bg-canvas text-ink-secondary border-hairline'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-base font-semibold text-ink">{card.title}</span>
                        {isRunning && (
                          <span className="px-1.5 py-0.5 rounded-full bg-healthy/15 text-healthy text-xs font-medium">
                            Active
                          </span>
                        )}
                      </div>
                      <span className="text-[13px] font-mono text-ink-muted">{card.badge}</span>
                    </div>
                  </div>

                  <span
                    className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 mt-0.5 ${
                      selected
                        ? 'bg-accent border-accent text-on-accent'
                        : 'border-hairline bg-canvas'
                    }`}
                  >
                    {selected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                </div>

                <p className="text-sm leading-relaxed text-ink-secondary">{card.description}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Mode-Specific Configuration */}
      <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
        {cfg.edge_mode === 'acme' && (
          <>
            <div>
              <h3 className="text-base font-semibold text-ink">Lune Built-in HTTPS (ACME)</h3>
              <p className="text-sm text-ink-secondary mt-0.5">
                Lune provisions and renews Let&apos;s Encrypt TLS certificates automatically.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="lune-net-domain"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  Domain <span className="text-danger">*</span>
                </label>
                <input
                  id="lune-net-domain"
                  type="text"
                  required
                  value={cfg.domain}
                  onChange={(e) => updateField('domain', e.target.value)}
                  placeholder="lune.example.com"
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                />
                {wildcardParent && (
                  <div className="text-[13px] text-ink-muted mt-1.5 space-y-1.5">
                    <p>
                      Enter the exact address people will use (e.g.{' '}
                      <span className="font-mono text-ink">lune.{wildcardParent}</span>). The
                      certificate can still be{' '}
                      <span className="font-mono text-ink">*.{wildcardParent}</span>.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setCfg((prev) => ({
                          ...prev,
                          domain: `lune.${wildcardParent}`,
                          acme_dns_provider: 'cloudflare',
                          acme_wildcard: true,
                        }));
                        if (saveState !== 'none') setSaveState('none');
                        if (err) setErr('');
                      }}
                      className="rounded-lg border border-hairline px-2.5 h-8 text-[13px] text-ink hover:border-tone/50"
                    >
                      Use <span className="font-mono">lune.{wildcardParent}</span> with a wildcard
                      certificate
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label
                  htmlFor="lune-net-acme-email"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  ACME Email <span className="text-ink-muted">(optional)</span>
                </label>
                <input
                  id="lune-net-acme-email"
                  type="email"
                  value={cfg.acme_email}
                  onChange={(e) => updateField('acme_email', e.target.value)}
                  placeholder="admin@example.com"
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                />
                <p className="text-[13px] text-ink-muted mt-1">
                  Used by Let&apos;s Encrypt for certificate renewal notices.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="lune-net-dns-provider"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  Challenge Method
                </label>
                <select
                  id="lune-net-dns-provider"
                  value={cfg.acme_dns_provider}
                  onChange={(e) =>
                    updateField('acme_dns_provider', e.target.value as '' | 'cloudflare')
                  }
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm text-ink focus:outline-none focus:border-tone/50"
                >
                  <option value="">HTTP-01 / ALPN-01 (default)</option>
                  <option value="cloudflare">
                    Cloudflare DNS-01 (no port 80 needed, supports wildcard)
                  </option>
                </select>
              </div>

              {cfg.acme_dns_provider === 'cloudflare' && (
                <div>
                  <label
                    htmlFor="lune-net-cf-token"
                    className="block text-[13px] font-medium text-ink-secondary mb-1"
                  >
                    Cloudflare API Token
                  </label>
                  <input
                    id="lune-net-cf-token"
                    type="password"
                    autoComplete="new-password"
                    value={cfg.cf_api_token}
                    onChange={(e) => updateField('cf_api_token', e.target.value)}
                    placeholder={
                      cfg.has_cf_api_token ? 'Saved (leave blank to keep)' : 'Zone:DNS:Edit token'
                    }
                    className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                  />
                  <p className="text-[13px] text-ink-muted mt-1">
                    Create a token with <span className="text-ink">Zone → DNS → Edit</span>, limited
                    to this one zone. Lune can change any DNS record the token allows.
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <label
                className={`flex items-start gap-2.5 text-sm select-none ${
                  cfg.acme_dns_provider === 'cloudflare'
                    ? 'text-ink cursor-pointer'
                    : 'text-ink-muted cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={cfg.acme_dns_provider !== 'cloudflare'}
                  checked={Boolean(cfg.acme_wildcard && cfg.acme_dns_provider === 'cloudflare')}
                  onChange={(e) => updateField('acme_wildcard', e.target.checked)}
                  className="accent-accent mt-0.5 cursor-pointer disabled:cursor-not-allowed"
                />
                <span>
                  <span className="font-medium">Use a wildcard certificate</span>
                  <span className="block text-[13px] text-ink-muted mt-0.5">
                    {cfg.acme_dns_provider !== 'cloudflare' ? (
                      'Requires Cloudflare DNS-01 validation.'
                    ) : cfg.acme_wildcard && wildcardPreview(cfg.domain) ? (
                      <>
                        Certificate:{' '}
                        <span className="font-mono text-ink">{wildcardPreview(cfg.domain)}</span> ·
                        Lune answers only on{' '}
                        <span className="font-mono text-ink">{cfg.domain.trim()}</span>. This keeps
                        your exact address out of public certificate logs, which cuts down scanner
                        traffic.
                      </>
                    ) : (
                      <>
                        Requests a parent wildcard certificate (e.g.{' '}
                        <span className="font-mono">*.example.com</span>) so your exact address
                        isn&apos;t listed in public certificate logs. Lune still answers only on the
                        address above.
                      </>
                    )}
                  </span>
                </span>
              </label>

              <label className="inline-flex items-center gap-2 text-sm text-ink cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={cfg.acme_staging}
                  onChange={(e) => updateField('acme_staging', e.target.checked)}
                  className="accent-accent cursor-pointer"
                />
                Use Let&apos;s Encrypt Staging CA{' '}
                <span className="text-ink-muted">(for testing without rate limits)</span>
              </label>
            </div>

            <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3.5 py-2.5 text-sm text-ink-secondary flex items-start gap-2.5">
              <Info className="w-4 h-4 text-telemetry shrink-0 mt-0.5" />
              <span>
                {cfg.acme_dns_provider === 'cloudflare' ? (
                  <>
                    Ensure host port <span className="font-mono text-ink">443</span> is mapped on
                    your container, then restart Lune after saving.
                  </>
                ) : (
                  <>
                    Ensure host ports <span className="font-mono text-ink">443</span> and{' '}
                    <span className="font-mono text-ink">80</span> are mapped on your container,
                    then restart Lune after saving.
                  </>
                )}
              </span>
            </div>
          </>
        )}

        {cfg.edge_mode === 'proxy' && (
          <>
            <div>
              <h3 className="text-base font-semibold text-ink">Reverse Proxy Configuration</h3>
              <p className="text-sm text-ink-secondary mt-0.5">
                {cfg.airlock_enabled ? (
                  <>
                    With Airlock enabled, point your reverse proxy at HTTP port{' '}
                    <span className="font-mono text-ink">5865</span>. Port{' '}
                    <span className="font-mono text-ink">5863</span> rejects proxied requests so
                    internet traffic cannot bypass Airlock.
                  </>
                ) : (
                  <>
                    Lune listens on HTTP port <span className="font-mono text-ink">5863</span> and
                    honors <span className="font-mono text-ink">X-Forwarded-For</span> /{' '}
                    <span className="font-mono text-ink">X-Forwarded-Proto</span> from trusted
                    proxies.
                  </>
                )}
              </p>
            </div>

            {cfg.airlock_enabled &&
              cfg.trusted_proxies
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean).length !== 1 && (
                <div className="rounded-lg bg-warning/10 border border-warning/30 px-3.5 py-2.5 text-xs text-warning flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Set <span className="font-semibold">Trusted Proxies</span> below to your
                    reverse proxy&apos;s single IP or CIDR (for example{' '}
                    <span className="font-mono">172.18.0.2/32</span>). Without it, all internet
                    clients share the proxy&apos;s IP for rate limits, the 64-connection cap, and
                    device admission alerts.
                  </span>
                </div>
              )}

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="lune-net-proxy-url"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  Public URL
                </label>
                <input
                  id="lune-net-proxy-url"
                  type="url"
                  value={cfg.public_url}
                  onChange={(e) => updateField('public_url', e.target.value)}
                  placeholder="https://lune.example.com"
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                />
                <p className="text-[13px] text-ink-muted mt-1">
                  Used for invite links and secure cookie settings when served over HTTPS.
                </p>
              </div>

              <div>
                <label
                  htmlFor="lune-net-trusted-proxies"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  Trusted Reverse Proxies <span className="text-ink-muted">(optional CIDRs)</span>
                </label>
                <input
                  id="lune-net-trusted-proxies"
                  type="text"
                  value={cfg.trusted_proxies}
                  onChange={(e) => updateField('trusted_proxies', e.target.value)}
                  placeholder="10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16"
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                />
                <p className="text-[13px] text-ink-muted mt-1">
                  Leave blank to trust standard Docker/LAN subnets (
                  <span className="font-mono">10.0.0.0/8</span>,{' '}
                  <span className="font-mono">172.16.0.0/12</span>,{' '}
                  <span className="font-mono">192.168.0.0/16</span>, loopback).
                </p>
              </div>
            </div>
          </>
        )}

        {cfg.edge_mode === 'tailscale' && (
          <>
            <div>
              <h3 className="text-base font-semibold text-ink">Tailscale Configuration</h3>
              <p className="text-sm text-ink-secondary mt-0.5">
                Serve Lune privately over your tailnet with automatic HTTPS and zero open firewall
                ports.
              </p>
            </div>

            <div>
              <label
                htmlFor="lune-net-ts-url"
                className="block text-[13px] font-medium text-ink-secondary mb-1"
              >
                Public URL
              </label>
              <input
                id="lune-net-ts-url"
                type="url"
                value={cfg.public_url}
                onChange={(e) => updateField('public_url', e.target.value)}
                placeholder="https://lune.your-tailnet.ts.net"
                className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
              />
              <p className="text-[13px] text-ink-muted mt-1">
                Used for invite links and secure cookies across your tailnet.
              </p>
            </div>

            {embeddedTailscalePanel}

            {!cfg.tsnet_enabled && (
              <div className="rounded-lg bg-canvas/70 border border-tone/[0.08] px-3.5 py-2.5 text-sm text-ink-secondary flex items-start gap-2.5">
                <Info className="w-4 h-4 text-telemetry shrink-0 mt-0.5" />
                <span>
                  Or use host Tailscale: run{' '}
                  <code className="font-mono text-ink bg-surface px-1.5 py-0.5 rounded border border-hairline">
                    tailscale serve --bg 5863
                  </code>{' '}
                  (or Unraid&apos;s <strong className="text-ink">Use Tailscale</strong> toggle).
                  Lune automatically trusts loopback and Tailscale CGNAT{' '}
                  <span className="font-mono text-ink">100.64.0.0/10</span>.
                </span>
              </div>
            )}
          </>
        )}

        {cfg.edge_mode === 'local' && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 text-sm text-ink-secondary">
              <Info className="w-4 h-4 text-telemetry shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="text-base font-semibold text-ink">Entirely Local Mode</div>
                <p className="leading-relaxed">
                  Lune serves plain HTTP directly on port{' '}
                  <span className="font-mono text-ink">:5863</span> for local network access.
                  Forwarded proxy headers are ignored unless explicitly configured, and no TLS
                  certificates are requested.
                </p>
              </div>
            </div>

            {tsStatus?.external_detected && (
              <div className="rounded-lg bg-telemetry/10 border border-telemetry/25 px-3.5 py-3 text-sm text-ink-secondary flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Network className="w-4 h-4 text-telemetry shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-medium text-ink">
                      Host or Unraid Tailscale detected on this container
                    </div>
                    <p className="text-xs leading-relaxed">
                      Switch to <strong className="text-ink">Tailscale</strong> mode so Lune trusts
                      local <span className="font-mono text-ink">tailscale serve</span> headers for
                      real <span className="font-mono text-ink">100.x.y.z</span> client IPs and
                      secure HTTPS cookies. Built-in Tailscale stays off to avoid duplicate nodes.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSwitchToTailscaleMode()}
                  className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-telemetry/20 hover:bg-telemetry/30 border border-telemetry/30 px-3 py-1.5 text-xs font-medium text-ink transition-colors disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Network className="w-3.5 h-3.5" />
                  )}
                  Switch to Tailscale Mode
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Airlock (Separate-Process Public Front Door — primary protection for acme & proxy) */}
      {(cfg.edge_mode === 'acme' || cfg.edge_mode === 'proxy') && (
        <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <h3 className="text-base font-semibold text-ink flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-telemetry" />
                Airlock (Recommended for Public Access)
              </h3>
              <p className="text-sm text-ink-secondary mt-0.5">
                Places a minimal, zero-dependency front-door process in front of Lune. Unadmitted
                internet traffic receives a 404 before ever reaching Lune&apos;s API or login page.
              </p>
            </div>
            {airlockStatus?.active && (
              <span className="px-2 py-0.5 rounded-full bg-healthy/15 text-healthy text-xs font-medium">
                Active · {airlockStatus.active_device_count} admitted
                {airlockStatus.pending_device_count > 0
                  ? ` · ${airlockStatus.pending_device_count} pending`
                  : ''}
              </span>
            )}
          </div>

          <div className="space-y-3 rounded-lg bg-canvas/60 border border-tone/[0.08] p-3.5 text-sm">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(cfg.airlock_enabled)}
                onChange={(e) => updateField('airlock_enabled', e.target.checked)}
                className="accent-accent mt-0.5"
              />
              <div>
                <div className="font-medium text-ink">Enable Airlock</div>
                <div className="text-xs text-ink-secondary">
                  {cfg.edge_mode === 'acme'
                    ? cfg.acme_dns_provider === 'cloudflare'
                      ? 'Airlock owns port 443. LAN traffic continues hitting port 5863 directly.'
                      : 'Airlock owns ports 443 and 80 (ACME HTTP-01 pass-through). LAN traffic continues hitting port 5863 directly.'
                    : 'Point your reverse proxy to port 5865 (Airlock) instead of 5863. LAN traffic continues hitting port 5863 directly.'}
                </div>
              </div>
            </label>

            {cfg.airlock_enabled && (
              <div className="pl-6 space-y-2.5 pt-1 border-t border-tone/[0.06]">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cfg.airlock_block_admin !== false}
                    onChange={(e) => updateField('airlock_block_admin', e.target.checked)}
                    className="accent-accent mt-0.5"
                  />
                  <div>
                    <div className="font-medium text-ink">Block admin routes through Airlock</div>
                    <div className="text-xs text-ink-secondary">
                      Blocks <code>/api/v1/admin/*</code>, <code>/api/v1/setup</code>, and{' '}
                      <code>/console</code> at Airlock, and strips admin privileges on all other
                      Airlock requests. Manage Lune from LAN (:5863) or Tailscale.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(cfg.airlock_require_approval)}
                    onChange={(e) => updateField('airlock_require_approval', e.target.checked)}
                    className="accent-accent mt-0.5"
                  />
                  <div>
                    <div className="font-medium text-ink">
                      Require admin approval for newly paired devices
                    </div>
                    <div className="text-xs text-ink-secondary">
                      Devices paired by members start pending (held at Airlock) until you click
                      Approve below.
                    </div>
                  </div>
                </label>

                <div className="flex items-center gap-3 pt-1">
                  <label
                    htmlFor="lune-airlock-max-devices"
                    className="text-xs font-medium text-ink-secondary"
                  >
                    Max admitted devices per user
                  </label>
                  <input
                    id="lune-airlock-max-devices"
                    type="number"
                    min={1}
                    max={100}
                    value={cfg.airlock_max_devices_per_user ?? 8}
                    onChange={(e) =>
                      updateField('airlock_max_devices_per_user', Number(e.target.value) || 8)
                    }
                    className="w-20 rounded-lg bg-canvas border border-hairline h-8 px-2.5 text-sm tabular-nums text-ink focus:outline-none focus:border-tone/50"
                  />
                </div>
              </div>
            )}
          </div>

          {airlockStatus?.active && (
            <div className="space-y-4 pt-1">
              <div className="space-y-2">
                <div className="text-sm font-medium text-ink">Direct One-Time Knock Link</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={knockLabel}
                    onChange={(e) => setKnockLabel(e.target.value)}
                    placeholder="Device label (e.g. Mom's iPad)"
                    className="flex-1 min-w-[200px] rounded-lg bg-canvas border border-hairline h-9 px-3 text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                  />
                  <button
                    type="button"
                    disabled={airlockBusy}
                    onClick={handleCreateKnock}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-elevated hover:bg-hairline border border-tone/[0.08] text-sm font-medium text-ink h-9 px-3 cursor-pointer disabled:opacity-50"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    Generate Knock Link
                  </button>
                </div>
                {knockLink && (
                  <div className="flex items-center gap-2 rounded-lg bg-healthy/10 border border-healthy/30 p-2.5">
                    <input
                      type="text"
                      readOnly
                      value={knockLink}
                      onFocus={(e) => e.currentTarget.select()}
                      className="flex-1 bg-transparent font-mono text-xs text-ink focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyText(knockLink)) {
                          setKnockCopied(true);
                          setTimeout(() => setKnockCopied(false), 2000);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-elevated hover:bg-hairline px-2.5 py-1 text-xs font-medium text-ink cursor-pointer"
                    >
                      {knockCopied ? (
                        <Check className="w-3.5 h-3.5 text-healthy" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {knockCopied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-ink">
                    Admitted &amp; Pending Devices ({airlockDevices.length})
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadAirlockState()}
                    className="inline-flex items-center gap-1 text-xs text-ink-secondary hover:text-ink cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Refresh
                  </button>
                </div>

                {airlockErr && (
                  <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger">
                    {airlockErr}
                  </div>
                )}

                {airlockDevices.length === 0 ? (
                  <div className="rounded-lg bg-canvas/60 border border-tone/[0.06] px-4 py-4 text-center text-xs text-ink-muted">
                    No devices admitted yet. Share an invite link or open a pairing code to admit a
                    device.
                  </div>
                ) : (
                  <div className="divide-y divide-tone/[0.06] rounded-lg border border-tone/[0.08] overflow-hidden">
                    {airlockDevices.map((d) => {
                      const revoked = Boolean(d.revoked_at);
                      return (
                        <div
                          key={d.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-canvas/60 text-sm"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-ink">{d.label}</span>
                              <span className="px-1.5 py-0.5 rounded bg-elevated text-xs text-ink-secondary">
                                {d.kind}
                              </span>
                              {d.username && (
                                <span className="text-xs text-ink-secondary">@{d.username}</span>
                              )}
                              {revoked ? (
                                <span className="px-1.5 py-0.5 rounded bg-danger/15 text-danger text-xs font-medium">
                                  Revoked
                                </span>
                              ) : d.pending ? (
                                <span className="px-1.5 py-0.5 rounded bg-warning/15 text-warning text-xs font-medium">
                                  Pending approval
                                </span>
                              ) : (
                                <span className="px-1.5 py-0.5 rounded bg-healthy/15 text-healthy text-xs font-medium">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-ink-muted mt-0.5 tabular-nums">
                              {d.last_ip || 'unknown IP'} · last seen{' '}
                              {new Date(d.last_seen_at).toLocaleString()}
                            </div>
                          </div>
                          {!revoked && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              {d.pending && (
                                <button
                                  type="button"
                                  onClick={() => void handleApproveDevice(d.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-healthy/15 hover:bg-healthy/25 border border-healthy/30 text-xs font-medium text-healthy cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  Approve
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleRevokeDevice(d.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-elevated hover:bg-danger/15 hover:text-danger text-xs text-ink-secondary cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Revoke
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Edge Security / Advanced IP Controls (internet-facing modes: acme & proxy) */}
      {(cfg.edge_mode === 'acme' || cfg.edge_mode === 'proxy') &&
        (cfg.airlock_enabled ? (
          <div className="rounded-xl bg-surface border border-tone/[0.08] overflow-hidden">
            <button
              type="button"
              onClick={() => setAdvancedIPOpen((prev) => !prev)}
              aria-expanded={advancedIPOpen}
              className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left hover:bg-canvas/40 transition-colors cursor-pointer"
            >
              <div>
                <div className="text-sm font-semibold text-ink flex items-center gap-2 flex-wrap">
                  <Lock className="w-4 h-4 text-telemetry shrink-0" />
                  <span>Advanced IP Controls</span>
                  {((cfg.ip_allowlist ?? '').trim() || (cfg.ip_blocklist ?? '').trim()) && (
                    <span className="px-2 py-0.5 rounded-full bg-elevated text-ink-secondary text-xs font-medium">
                      Configured
                    </span>
                  )}
                </div>
                <p className="text-xs text-ink-muted mt-0.5">
                  Optional IP allowlist and blocklist applied live inside Lune.
                </p>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-ink-muted shrink-0 transition-transform ${
                  advancedIPOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {advancedIPOpen && (
              <div className="px-5 pb-5 pt-1 border-t border-tone/[0.06] grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="lune-net-ip-allowlist"
                    className="block text-[13px] font-medium text-ink-secondary mb-1"
                  >
                    IP Allowlist <span className="text-ink-muted">(optional CIDRs)</span>
                  </label>
                  <input
                    id="lune-net-ip-allowlist"
                    type="text"
                    value={cfg.ip_allowlist ?? ''}
                    onChange={(e) => updateField('ip_allowlist', e.target.value)}
                    placeholder="203.0.113.5, 198.51.100.0/24"
                    className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                  />
                  <p className="text-[13px] text-ink-muted mt-1">
                    Never rate-limited or auto-banned.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="lune-net-ip-blocklist"
                    className="block text-[13px] font-medium text-ink-secondary mb-1"
                  >
                    IP Blocklist <span className="text-ink-muted">(optional CIDRs)</span>
                  </label>
                  <input
                    id="lune-net-ip-blocklist"
                    type="text"
                    value={cfg.ip_blocklist ?? ''}
                    onChange={(e) => updateField('ip_blocklist', e.target.value)}
                    placeholder="192.0.2.0/24"
                    className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                  />
                  <p className="text-[13px] text-ink-muted mt-1">
                    Immediately rejected with HTTP 403 inside Lune.
                  </p>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-ink flex items-center gap-2">
                <Lock className="w-4 h-4 text-telemetry" />
                Edge Security &amp; Access Control
              </h3>
              <p className="text-sm text-ink-secondary mt-0.5">
                Hardening rules applied live at Lune&apos;s edge without restarting. Media streams
                remain unthrottled for maximum speed.
              </p>
            </div>

            <label className="flex items-start justify-between gap-4 rounded-lg bg-canvas/70 border border-tone/[0.08] p-3.5 cursor-pointer">
              <div>
                <div className="text-base font-semibold text-ink">
                  Restrict Admin Console to LAN / VPN Only
                </div>
                <div className="text-[13px] text-ink-muted mt-0.5 leading-relaxed">
                  Block all <span className="font-mono">/api/v1/admin/*</span> requests from public
                  IPs while keeping media streaming accessible over the internet. Loopback, RFC1918
                  LAN, Tailscale (<span className="font-mono">100.64.0.0/10</span>), and allowlisted
                  CIDRs remain permitted.
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(cfg.admin_lan_only)}
                onChange={(e) => updateField('admin_lan_only', e.target.checked)}
                className="accent-accent w-4 h-4 mt-0.5 shrink-0 cursor-pointer"
              />
            </label>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="lune-net-ip-allowlist"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  IP Allowlist <span className="text-ink-muted">(optional CIDRs)</span>
                </label>
                <input
                  id="lune-net-ip-allowlist"
                  type="text"
                  value={cfg.ip_allowlist ?? ''}
                  onChange={(e) => updateField('ip_allowlist', e.target.value)}
                  placeholder="203.0.113.5, 198.51.100.0/24"
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                />
                <p className="text-[13px] text-ink-muted mt-1">
                  Never rate-limited or auto-banned; also permitted when LAN-only Admin Console is
                  on.
                </p>
              </div>

              <div>
                <label
                  htmlFor="lune-net-ip-blocklist"
                  className="block text-[13px] font-medium text-ink-secondary mb-1"
                >
                  IP Blocklist <span className="text-ink-muted">(optional CIDRs)</span>
                </label>
                <input
                  id="lune-net-ip-blocklist"
                  type="text"
                  value={cfg.ip_blocklist ?? ''}
                  onChange={(e) => updateField('ip_blocklist', e.target.value)}
                  placeholder="192.0.2.0/24"
                  className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                />
                <p className="text-[13px] text-ink-muted mt-1">
                  Immediately rejected with HTTP 403 at the edge.
                </p>
              </div>
            </div>

            {/* Native CrowdSec LAPI Bouncer */}
            <div className="pt-4 border-t border-tone/[0.08] space-y-3.5">
              <label className="flex items-start justify-between gap-4 rounded-lg bg-canvas/70 border border-tone/[0.08] p-3.5 cursor-pointer">
                <div>
                  <div className="text-base font-semibold text-ink flex items-center gap-2 flex-wrap">
                    <Shield className="w-4 h-4 text-telemetry shrink-0" />
                    <span>CrowdSec LAPI Bouncer</span>
                    {csStatus?.enabled && (
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          csStatus.connected
                            ? 'bg-healthy/15 text-healthy'
                            : 'bg-warning/15 text-warning'
                        }`}
                      >
                        {csStatus.connected
                          ? `Connected · ${csStatus.blocked_total.toLocaleString()} blocked`
                          : 'Disconnected'}
                      </span>
                    )}
                  </div>
                  <div className="text-[13px] text-ink-muted mt-0.5 leading-relaxed">
                    Stream global Community Blocklist &amp; local ban decisions directly from a
                    CrowdSec LAPI container. In ACME mode, blocked IPs are dropped before TLS
                    handshake; loopback and allowlisted IPs are always exempt.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(cfg.crowdsec_enabled)}
                  onChange={(e) => {
                    updateField('crowdsec_enabled', e.target.checked);
                    setCsTestResult(null);
                  }}
                  className="accent-accent w-4 h-4 mt-0.5 shrink-0 cursor-pointer"
                />
              </label>

              {cfg.crowdsec_enabled && (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="lune-net-crowdsec-url"
                        className="block text-[13px] font-medium text-ink-secondary mb-1"
                      >
                        CrowdSec LAPI URL <span className="text-danger">*</span>
                      </label>
                      <input
                        id="lune-net-crowdsec-url"
                        type="url"
                        value={cfg.crowdsec_url ?? ''}
                        onChange={(e) => {
                          updateField('crowdsec_url', e.target.value);
                          setCsTestResult(null);
                        }}
                        placeholder="http://crowdsec:8080"
                        className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                      />
                      <p className="text-[13px] text-ink-muted mt-1">
                        Internal URL of your CrowdSec container (e.g.{' '}
                        <span className="font-mono">http://crowdsec:8080</span> or{' '}
                        <span className="font-mono">http://&lt;host-ip&gt;:8080</span>).
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="lune-net-crowdsec-key"
                        className="block text-[13px] font-medium text-ink-secondary mb-1"
                      >
                        Bouncer API Key <span className="text-danger">*</span>
                      </label>
                      <input
                        id="lune-net-crowdsec-key"
                        type="password"
                        autoComplete="new-password"
                        value={cfg.crowdsec_api_key ?? ''}
                        onChange={(e) => {
                          updateField('crowdsec_api_key', e.target.value);
                          setCsTestResult(null);
                        }}
                        placeholder={
                          cfg.has_crowdsec_api_key
                            ? 'Saved (leave blank to keep)'
                            : 'Generated via cscli bouncers add lune'
                        }
                        className="w-full rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
                      />
                      <p className="text-[13px] text-ink-muted mt-1">
                        Set <span className="font-mono">BOUNCER_KEY_lune</span> on your CrowdSec
                        container or run <span className="font-mono">cscli bouncers add lune</span>.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={csTesting || !(cfg.crowdsec_url ?? '').trim()}
                        onClick={handleTestCrowdSec}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-elevated hover:bg-hairline disabled:opacity-50 border border-tone/[0.08] text-sm font-medium text-ink h-9 px-3 transition-colors cursor-pointer"
                      >
                        {csTesting ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="w-3.5 h-3.5 text-telemetry" />
                        )}
                        Test Connection
                      </button>

                      {csStatus?.enabled && (
                        <button
                          type="button"
                          disabled={csRefreshing}
                          onClick={loadCrowdSecStatus}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-canvas hover:bg-elevated disabled:opacity-50 border border-hairline text-sm text-ink-secondary hover:text-ink h-9 px-3 transition-colors cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${csRefreshing ? 'animate-spin' : ''}`}
                          />
                          Refresh Status
                        </button>
                      )}
                    </div>

                    {csStatus?.enabled && csStatus.connected && (
                      <div className="text-[13px] text-ink-muted tabular-nums">
                        {csStatus.blocked_ips.toLocaleString()} IPs ·{' '}
                        {csStatus.blocked_ranges.toLocaleString()} ranges ·{' '}
                        {csStatus.blocked_hits.toLocaleString()} blocked hits
                        {csStatus.last_sync_at
                          ? ` · synced ${new Date(csStatus.last_sync_at).toLocaleTimeString()}`
                          : ''}
                      </div>
                    )}
                  </div>

                  {csTestResult && (
                    <div
                      className={`rounded-lg px-3 py-2 text-sm border flex items-center gap-2 ${
                        csTestResult.ok
                          ? 'bg-healthy/10 border-healthy/30 text-healthy'
                          : 'bg-danger/10 border-danger/30 text-danger'
                      }`}
                    >
                      {csTestResult.ok ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                      )}
                      <span>{csTestResult.message}</span>
                    </div>
                  )}

                  {csStatus?.enabled && csStatus.last_error && !csStatus.connected && (
                    <div className="rounded-lg bg-warning/10 border border-warning/30 px-3 py-2 text-sm text-warning flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>Last sync error: {csStatus.last_error}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

      {/* Private Tailscale Admin Access (optional alongside ACME / Proxy) */}
      {(cfg.edge_mode === 'acme' || cfg.edge_mode === 'proxy') && (
        <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-ink flex items-center gap-2">
              <Network className="w-4 h-4 text-telemetry" />
              Private Tailscale Access <span className="text-xs font-normal text-ink-muted">(optional)</span>
            </h3>
            <p className="text-sm text-ink-secondary mt-0.5">
              Reach Lune&apos;s Admin Console and libraries privately over your tailnet without
              opening admin routes to the public internet.
            </p>
          </div>
          {embeddedTailscalePanel}
        </div>
      )}

      {/* Feedback Banners */}
      {err && (
        <div className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
          {err}
        </div>
      )}

      {saveState === 'restart' && (
        <div className="rounded-lg bg-warning/10 border border-warning/30 px-3.5 py-2.5 text-sm text-warning flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          Settings saved — restart your Lune container (with the required ports mapped) to activate
          this mode.
        </div>
      )}

      {saveState === 'live' && (
        <div className="rounded-lg bg-healthy/10 border border-healthy/30 px-3.5 py-2.5 text-sm text-healthy flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          Settings saved and applied live — no restart required.
        </div>
      )}

      {/* Save Action */}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm h-10 px-4 transition-colors cursor-pointer"
        >
          {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          Save Network Settings
        </button>
      </div>

      {/* Active IP Bans (Built-in Fail2ban) */}
      {(cfg.edge_mode === 'acme' || cfg.edge_mode === 'proxy' || bans.length > 0) && (
        <div className="rounded-xl bg-surface border border-tone/[0.08] p-5 space-y-4">
        <div>
          <h3 className="text-base font-semibold text-ink flex items-center gap-2">
            <Ban className="w-4 h-4 text-danger" />
            Active IP Bans
          </h3>
          <p className="text-sm text-ink-secondary mt-0.5">
            Lune automatically bans IPs that repeatedly fail login lockouts, forge stream tokens, or
            probe API endpoints. You can also ban or unban IPs manually below.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input
            type="text"
            value={banIP}
            onChange={(e) => setBanIP(e.target.value)}
            placeholder="IP address (e.g. 203.0.113.42)"
            className="sm:col-span-4 rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm font-mono text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
          />
          <input
            type="text"
            value={banReason}
            onChange={(e) => setBanReason(e.target.value)}
            placeholder="Reason (optional)"
            className="sm:col-span-4 rounded-lg bg-canvas border border-hairline h-10 px-3 text-base sm:text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
          />
          <select
            value={banMinutes}
            onChange={(e) => setBanMinutes(e.target.value)}
            className="sm:col-span-2 rounded-lg bg-canvas border border-hairline px-2.5 py-2 text-base sm:text-sm text-ink focus:outline-none focus:border-tone/50"
          >
            <option value="15">15 min</option>
            <option value="60">1 hour</option>
            <option value="1440">24 hours</option>
            <option value="0">Permanent</option>
          </select>
          <button
            type="button"
            disabled={banBusy || !banIP.trim()}
            onClick={handleManualBan}
            className="sm:col-span-2 rounded-lg bg-danger/15 hover:bg-danger/25 border border-danger/30 text-danger font-semibold text-sm px-3 py-2 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {banBusy ? 'Banning…' : 'Ban IP'}
          </button>
        </div>

        {banErr && (
          <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
            {banErr}
          </div>
        )}

        {bans.length === 0 ? (
          <div className="rounded-lg bg-canvas/60 border border-tone/[0.06] px-4 py-5 text-center text-sm text-ink-muted">
            No active IP bans.
          </div>
        ) : (
          <div className="divide-y divide-tone/[0.06] rounded-lg border border-tone/[0.08] overflow-hidden">
            {bans.map((b) => (
              <div
                key={b.ip}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-canvas/60 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-ink">{b.ip}</span>
                    <span className="px-1.5 py-0.5 rounded bg-danger/15 text-danger text-xs font-medium">
                      {b.permanent ? 'Permanent' : 'Temporary'}
                    </span>
                  </div>
                  <div className="text-[13px] text-ink-muted mt-0.5 truncate">
                    {b.reason}
                    {b.expires_at ? ` · expires ${new Date(b.expires_at).toLocaleString()}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleUnban(b.ip)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-elevated hover:bg-hairline text-sm text-ink-secondary hover:text-ink transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Unban
                </button>
              </div>
            ))}
          </div>
        )}
        </div>
      )}
    </form>
  );
}
