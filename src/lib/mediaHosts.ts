// The one list of addresses a listing photo or film may come from. vite.config.ts builds the page's
// security policy from it and the studio's listing form checks against it, so the two cannot differ.
// An entry with a path ends in "/" and allows that folder only.
const SITE = 'https://www.doors-properties.com';
export const SUPABASE = 'https://stgpdnxengnhsliqwavh.supabase.co';

export const PHOTO_HOSTS = [
  SITE,
  SUPABASE,
  'https://d64gsuwffb70l.cloudfront.net', // two older unpublished homes; remove when they go
];
export const FILM_HOSTS = [
  SITE,
  SUPABASE,
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/', // the same two homes; remove when they go
];

// Returns the address as it should be saved, '' for an empty box, or null if the site cannot show it.
export function mediaAddress(typed: string | null | undefined, hosts: string[]): string | null {
  const v = (typed ?? '').trim();
  if (!v) return '';
  // A file on the site itself, stored the way the site's own listings store theirs.
  if (/^\/?(images|videos)\/[^\\]+$/.test(v)) return v.replace(/^\//, '');
  let url: URL;
  try { url = new URL(v); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (url.origin === 'https://doors-properties.com') url.host = 'www.doors-properties.com';
  const ok = hosts.some((h) => url.href.startsWith(h.endsWith('/') ? h : `${h}/`));
  return ok ? url.href : null;
}
