export type UserRole = 'creator' | 'business';

export type CreatorStatus = 'pending' | 'approved' | 'rejected';

export type RedemptionType = 'code' | 'voucher';

export type SubscriptionTier = 'starter' | 'growth' | 'pro';

export interface Profile {
  id: string;
  email: string;
  role: UserRole;
  full_name: string;
  created_at: string;
}

export interface Creator {
  id: string;
  profile_id: string;
  status: CreatorStatus;
  bio: string;
  instagram_handle: string;
  tiktok_handle: string;
  follower_count: number;
  niche: string;
  city: string;
  created_at: string;
}

export interface Business {
  id: string;
  profile_id: string;
  business_name: string;
  description: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  subscription_tier: SubscriptionTier;
  created_at: string;
}

export interface Circuit {
  id: string;
  business_id: string;
  title: string;
  description: string;
  redemption_type: RedemptionType;
  eligibility_min_followers: string;
  eligibility_niches: string[];
  event_link: string | null;
  creator_notes: string | null;
  platform_followers: { tiktok?: string[]; instagram?: string[] } | null;
  max_redemptions: number | null;
  guest_count: number | null;
  min_followers?: number | null;
  required_platform?: 'tiktok' | 'instagram' | 'either' | 'both' | null;
  event_at?: string | null;
  event_dates?: string[] | null;
  creator_costs?: string | null;
  min_median_views?: number | null;
  code_mode?: 'shared' | 'list' | null;
  approval_mode?: 'instant' | 'manual';
  request_deadline?: string | null;
  schedule_type?: 'one_time' | 'recurring' | null;
  schedule_note?: string | null;
  starts_at: string | null;
  expires_at: string | null;
  voucher_description: string | null;
  is_active: boolean;
  created_at: string;
  business?: Business;
}

/**
 * "Sat, Nov 8 · 7:30 PM" for a current's event, or null if it has no date.
 * Multi-date events show the next upcoming date plus "+N more"; a redemption's
 * own picked date (event_at on the row passed in) wins when given.
 */
export function eventDateLabel(c?: { event_at?: string | null; event_dates?: string[] | null } | null): string | null {
  if (!c) return null;
  const all = c.event_dates?.length ? c.event_dates : c.event_at ? [c.event_at] : [];
  if (!all.length) return null;
  const upcoming = all.filter(x => new Date(x).getTime() > Date.now());
  const first = upcoming[0] ?? all[all.length - 1];
  const d = new Date(first);
  const more = upcoming.length > 1 ? `  +${upcoming.length - 1} more` : '';
  return d.toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric' }) +
    ' · ' + d.toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }) + more;
}

export type RedemptionStatus =
  | 'requested' | 'approved' | 'declined' | 'expired' | 'cancelled'
  | 'claimed' | 'checked_in' | 'completed';

/** Statuses that occupy one of a current's spots. */
export const FILLED_STATUSES: RedemptionStatus[] = ['approved', 'checked_in', 'completed', 'claimed'];

/** Number of filled spots in a list of redemptions (e.g. a `redemptions(status)` join). */
export function countFilled(redemptions?: { status?: string | null }[] | null): number {
  return (redemptions ?? []).filter(r => FILLED_STATUSES.includes(r.status as RedemptionStatus)).length;
}

export type RequestChip = 'requested' | 'claimed' | 'redeemed' | 'completed' | 'declined' | 'expired' | 'withdrawn';

/** Chip for a creator's own redemption. */
export function requestChipFor(status: string | null | undefined, hasPost = false): RequestChip {
  switch (status) {
    case 'requested': return 'requested';
    case 'declined': return 'declined';
    case 'expired': return 'expired';
    case 'cancelled': return 'withdrawn';
    case 'completed': return hasPost ? 'completed' : 'redeemed';
    default: return 'claimed'; // approved, checked_in, legacy claimed
  }
}

export interface Redemption {
  id: string;
  circuit_id: string;
  creator_id: string;
  code: string | null;
  voucher_id: string | null;
  claimed_at: string;
  checked_in_at: string | null;
  expires_at: string | null;
  redeemed_at: string | null;
  check_in_latitude: number | null;
  check_in_longitude: number | null;
  status: RedemptionStatus;
  requested_at: string | null;
  responded_at: string | null;
  access_details: string | null;
  circuit?: Circuit;
}

export interface Post {
  id: string;
  redemption_id: string;
  creator_id: string;
  business_id: string;
  video_url: string;
  platform: 'tiktok' | 'instagram' | 'youtube' | 'other';
  views: number | null;
  likes: number | null;
  comments: number | null;
  submitted_at: string;
  circuit?: Circuit;
}
