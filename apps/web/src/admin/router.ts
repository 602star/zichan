/**
 * Minimal path router for the management console.
 *
 * Every page has a real URL under `/<access-path>/admin/...`, so refresh, back/forward and shared
 * links keep the current view and its filters. The server falls back to
 * `index.html` for extension-less management paths, so no routing
 * dependency is added to the offline-capable Web bundle.
 */
import { useEffect, useState } from 'react';
import { isMobileDialogHistorySettling } from '../ui/mobile-dialog-history.js';

const NAVIGATE_EVENT = 'zichan:admin:navigate';
let pendingNavigation: { to: string; options: { replace?: boolean } } | undefined;
let waitingForDialogHistory = false;

export interface AdminRoute {
  /** Path relative to the admin base, always starting with `/`. */
  path: string;
  segments: string[];
  query: URLSearchParams;
  search: string;
}

export function parseAdminPath(pathname: string): string {
  const match = /^(.*?)\/admin(?:\/(.*))?$/.exec(pathname);
  if (!match) return '/overview';
  const rest = (match[2] ?? '').replace(/^(?:admin\/)+/, '').replace(/\/+$/, '');
  return rest ? `/${rest}` : '/overview';
}

export function readRoute(): AdminRoute {
  if (typeof window === 'undefined') return { path: '/overview', segments: [], query: new URLSearchParams(), search: '' };
  const path = parseAdminPath(window.location.pathname);
  const search = window.location.search;
  return { path, segments: path.split('/').filter(Boolean), query: new URLSearchParams(search), search };
}

export function useRoute(): AdminRoute {
  const [route, setRoute] = useState<AdminRoute>(readRoute);
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener('popstate', update);
    window.addEventListener(NAVIGATE_EVENT, update);
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener(NAVIGATE_EVENT, update);
    };
  }, []);
  return route;
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (typeof window === 'undefined') return;
  const url = new URL(to, window.location.origin);
  const current = `${window.location.pathname}${window.location.search}`;
  if (`${url.pathname}${url.search}` === current) return;
  // A fast filter change must not be undone by the closing sheet's pending Back.
  if (isMobileDialogHistorySettling()) {
    pendingNavigation = { to, options };
    if (!waitingForDialogHistory) {
      waitingForDialogHistory = true;
      window.addEventListener('zichan:dialog-history-settled', () => {
        waitingForDialogHistory = false;
        const next = pendingNavigation;
        pendingNavigation = undefined;
        if (next) navigate(next.to, next.options);
      }, { once: true });
    }
    return;
  }
  pendingNavigation = undefined;
  if (options.replace) window.history.replaceState(null, '', url);
  else window.history.pushState(null, '', url);
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
}

/** Builds an admin URL from the deployment base and secret segment. */
export function adminHref(basePath: string, path: string, query?: Record<string, string | undefined>): string {
  const raw = path.startsWith('/') ? path : `/${path}`;
  const prefix = `${basePath}/admin`;
  const normalized = raw === prefix ? '/overview' : raw.startsWith(`${prefix}/`) ? raw.slice(prefix.length) : raw;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined && value !== '') params.set(key, value);
  const search = params.toString();
  return `${prefix}${normalized}${search ? `?${search}` : ''}`;
}

export function adminBasePath(location: Pick<Location, 'pathname'>): string {
  const match = /^(.*?)\/admin(?:\/.*)?$/.exec(location.pathname);
  return match ? match[1] ?? '' : '';
}
