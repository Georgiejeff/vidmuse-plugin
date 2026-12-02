/* UDOKS private-route session guard. Browser keys are public anon values only. */
(() => {
  'use strict';
  const root = document.documentElement;
  root.classList.add('udoks-auth-pending');
  const cfg = window.UDOKS_CONFIG || {};
  const returnTo = location.pathname + location.search + location.hash;
  let redirecting = false;

  function goToAuth(reason) {
    if (redirecting) return;
    redirecting = true;
    const target = new URL('auth.html', location.href);
    target.searchParams.set('redirect', returnTo);
    if (reason) target.searchParams.set('reason', reason);
    location.replace(target.href);
  }

  async function start() {
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      goToAuth('auth-client-unavailable');
      return false;
    }
    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || cfg.supabaseUrl.includes('YOUR-PROJECT') || cfg.supabaseAnonKey.includes('YOUR_SUPABASE')) {
      goToAuth('auth-not-configured');
      return false;
    }

    const client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' }
    });
    window.udoksAuth = client;

    async function expireSession(reason) {
      if (redirecting) return;
      redirecting = true;
      try { await client.auth.signOut({ scope: 'local' }); } catch (_) {}
      const target = new URL('auth.html', location.href);
      target.searchParams.set('redirect', returnTo);
      target.searchParams.set('reason', reason || 'session-expired');
      location.replace(target.href);
    }

    const initial = await client.auth.getSession();
    if (initial.error || !initial.data.session) {
      await client.auth.signOut({ scope: 'local' }).catch(() => {});
      goToAuth(initial.error ? 'session-expired' : 'session-required');
      return false;
    }

    const verified = await client.auth.getUser();
    if (verified.error || !verified.data.user) {
      await client.auth.signOut({ scope: 'local' }).catch(() => {});
      goToAuth('session-expired');
      return false;
    }

    window.udoksCurrentUser = verified.data.user;

    const allowedApiOrigins = new Set([location.origin]);
    for (const raw of [cfg.dataApiUrl, cfg.companionApiUrl]) {
      if (!raw) continue;
      try {
        const apiUrl = new URL(raw, location.href);
        const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname);
        if (!apiUrl.username && !apiUrl.password && (apiUrl.protocol === 'https:' || localHost)) {
          allowedApiOrigins.add(apiUrl.origin);
        }
      } catch (_) {}
    }

    window.udoksAccessToken = async function () {
      const result = await client.auth.getSession();
      if (result.error || !result.data.session) {
        await expireSession('session-expired');
        throw new Error('Your UDOKS session expired. Sign in again.');
      }
      return result.data.session.access_token;
    };

    window.udoksAuthenticatedFetch = async function (url, options) {
      const target = new URL(url, location.href);
      const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
      if (!allowedApiOrigins.has(target.origin) || target.username || target.password ||
          (target.protocol !== 'https:' && target.origin !== location.origin && !localHost)) {
        throw new Error('UDOKS blocked an API request to an unconfigured or insecure origin.');
      }
      const token = await window.udoksAccessToken();
      const requestOptions = options || {};
      const headers = Object.assign({}, requestOptions.headers || {}, { Authorization: 'Bearer ' + token });
      const response = await fetch(target.href, Object.assign({}, requestOptions, { headers, redirect: 'error' }));
      if (response.status === 401) {
        await expireSession('session-expired');
        throw new Error('Your UDOKS session expired. Sign in again.');
      }
      return response;
    };

    window.udoksApi = async function (path, options) {
      if (typeof path !== 'string' || !path.startsWith('/api/')) {
        throw new Error('UDOKS API paths must start with /api/.');
      }
      const base = String(cfg.dataApiUrl || '').replace(/\/+$/, '');
      if (!base) throw new Error('The UDOKS data API URL is not configured yet.');
      const requestOptions = Object.assign({}, options || {});
      const headers = Object.assign({}, requestOptions.headers || {});
      if (requestOptions.body !== undefined && typeof requestOptions.body !== 'string') {
        requestOptions.body = JSON.stringify(requestOptions.body);
        headers['Content-Type'] = 'application/json';
      }
      requestOptions.headers = headers;
      const response = await window.udoksAuthenticatedFetch(base + path, requestOptions);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The UDOKS data service could not complete the request.');
      return data;
    };

    window.udoksSignOut = async function () {
      redirecting = true;
      let reason = '';
      try {
        const result = await client.auth.signOut();
        if (result.error) throw result.error;
      } catch (_) {
        // If global revocation is unavailable, still clear this device's session.
        try {
          const localResult = await client.auth.signOut({ scope: 'local' });
          if (localResult.error) throw localResult.error;
          reason = 'signout-local-only';
        } catch (_) {
          reason = 'signout-incomplete';
        }
      }
      const target = new URL('auth.html', location.href);
      if (reason) target.searchParams.set('reason', reason);
      location.replace(target.href);
    };

    client.auth.onAuthStateChange((event, session) => {
      // Supabase has already cleared the session for these events. Redirect only;
      // do not call signOut again from inside its auth-state callback/lock.
      if (event === 'SIGNED_OUT' || (event === 'TOKEN_REFRESHED' && !session)) {
        goToAuth('session-expired');
      }
    });

    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible' || redirecting) return;
      try {
        const current = await client.auth.getSession();
        if (current.error || !current.data.session) await expireSession('session-expired');
      } catch (_) {
        // A failed revalidation must fail closed rather than leave a stale studio visible.
        await expireSession('session-expired');
      }
    });

    root.classList.remove('udoks-auth-pending');
    document.dispatchEvent(new CustomEvent('udoks:ready'));
    return true;
  }

  window.udoksReady = start().catch(() => {
    goToAuth('auth-verification-failed');
    return false;
  });
})();