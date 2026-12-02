/* UDOKS account access — Supabase Auth client. Public anon key only. */
(() => {
  'use strict';
  const cfg = window.UDOKS_CONFIG || {};
  const $ = id => document.getElementById(id);
  const authPanel = $('authPanel'), accountPanel = $('accountPanel');
  const params = new URLSearchParams(location.search);
  let client = null, mode = 'login', busy = false, recoverySession = false, redirecting = false;

  function safeStudioRedirect() {
    const fallback = new URL('index.html', location.href);
    const raw = params.get('redirect');
    if (!raw) return fallback.href;
    try {
      const target = new URL(raw, location.href);
      const basePath = new URL('.', location.href).pathname;
      const page = target.pathname.split('/').pop();
      if (target.origin !== location.origin || target.pathname !== basePath + page ||
          !['index.html', 'editor.html', 'udok.html'].includes(page)) return fallback.href;
      return target.href;
    } catch (_) { return fallback.href; }
  }
  const studioRedirect = safeStudioRedirect();

  const notice = (message, type='') => {
    const el = $('notice'); el.textContent = message; el.className = 'notice' + (type ? ' ' + type : ''); el.style.display = 'block';
  };
  const accountNotice = (message, type='') => {
    const el = $('accountNotice'); el.textContent = message; el.className = 'notice' + (type ? ' ' + type : ''); el.style.display = 'block';
  };
  const setBusy = value => {
    busy = value;
    $('submit').disabled = value;
    $('submit').textContent = value ? 'Please wait…' :
      (mode === 'signup' ? 'Create account' : mode === 'recovery' ? (recoverySession ? 'Update password' : 'Send reset link') : 'Sign in');
  };
  const validConfig = () => {
    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || cfg.supabaseUrl.includes('YOUR-PROJECT') || cfg.supabaseAnonKey.includes('YOUR_SUPABASE')) {
      notice('Account service is not configured yet. Add the Supabase project URL and public anon key to platform/udoks-config.js. Never add a service-role key here.', 'error');
      return false;
    }
    return true;
  };
  function redirectToStudio() {
    if (redirecting || !params.has('redirect')) return;
    redirecting = true;
    location.replace(studioRedirect);
  }
  const setMode = next => {
    mode = next;
    const signup = mode === 'signup', recovery = mode === 'recovery';
    $('title').textContent = signup ? 'Create your account' : recovery ? 'Reset your password' : 'Welcome back';
    $('subtitle').textContent = signup ? 'Create a secure account for your creative workspace.' :
      recovery ? 'We’ll email you a secure password-reset link.' : 'Sign in to continue to your studio.';
    $('tabs').classList.toggle('hidden', recovery);
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('nameField').classList.toggle('hidden', !signup);
    $('confirmField').classList.toggle('hidden', !signup && !recoverySession);
    $('loginLinks').classList.toggle('hidden', signup || recovery);
    $('password').classList.toggle('hidden', recovery && !recoverySession);
    $('password').required = !(recovery && !recoverySession);
    $('confirmPassword').required = signup || recoverySession;
    $('submit').textContent = signup ? 'Create account' : recovery ? (recoverySession ? 'Update password' : 'Send reset link') : 'Sign in';
    $('notice').style.display = 'none';
  };

  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('forgot').addEventListener('click', () => setMode('recovery'));

  $('authForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !validConfig()) return;
    const email = $('email').value.trim().toLowerCase(), password = $('password').value;
    if (!email) { notice('Enter a valid email address.', 'error'); return; }
    setBusy(true);
    try {
      if (mode === 'recovery' && recoverySession) {
        if (password.length < 8) throw new Error('Use a password with at least 8 characters.');
        if (password !== $('confirmPassword').value) throw new Error('Your passwords do not match.');
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        recoverySession = false;
        setMode('login');
        notice('Password updated successfully. You can now use your new password.', 'success');
      } else if (mode === 'signup') {
        const name = $('displayName').value.trim();
        if (password.length < 8) throw new Error('Use a password with at least 8 characters.');
        if (password !== $('confirmPassword').value) throw new Error('Your passwords do not match.');
        const emailRedirect = new URL('auth.html', location.href);
        if (params.has('redirect')) emailRedirect.searchParams.set('redirect', params.get('redirect'));
        const { data, error } = await client.auth.signUp({
          email, password, options: { data: { display_name: name }, emailRedirectTo: emailRedirect.href }
        });
        if (error) throw error;
        if (data.session) {
          notice('Your account is ready. Opening your private workspace…', 'success');
          redirectToStudio();
        } else {
          notice('Registration received. Open the verification email sent to ' + email + ' to activate your account, then return here to sign in.', 'success');
        }
      } else if (mode === 'recovery') {
        const resetRedirect = new URL('auth.html?flow=recovery', location.href);
        if (params.has('redirect')) resetRedirect.searchParams.set('redirect', params.get('redirect'));
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: resetRedirect.href });
        if (error) throw error;
        notice('If an account exists for this address, a password-reset link has been sent. Check your inbox.', 'success');
      } else {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        notice('Signed in successfully. Opening your private workspace…', 'success');
        redirectToStudio();
      }
    } catch (error) {
      notice(error.message || 'Unable to complete the request. Please try again.', 'error');
    } finally {
      setBusy(false);
      await refreshSession();
    }
  });

  async function refreshSession() {
    if (!client) return;
    const { data: { session } } = await client.auth.getSession();
    if (session?.user) {
      authPanel.classList.add('hidden');
      accountPanel.classList.remove('hidden');
      $('accountEmail').textContent = session.user.email || 'UDOKS creator';
      $('accountMeta').textContent = 'Authenticated session · ' + (session.user.email_confirmed_at ? 'Email verified' : 'Email verification pending');
      $('studioLink').href = studioRedirect;
      const api = String(cfg.dataApiUrl || '').trim().replace(/\/+$/, '');
      if (api) {
        try {
          const target = new URL(api + '/api/me', location.href);
          const localHosts = ['localhost', '127.0.0.1', '[::1]'];
          const localDevelopment = localHosts.includes(location.hostname) && localHosts.includes(target.hostname);
          const secureOrigin = target.protocol === 'https:' || target.origin === location.origin ||
            (localDevelopment && target.protocol === 'http:');
          if (!target.username && !target.password && secureOrigin) {
            const response = await fetch(target.href, {
              headers: { Authorization: 'Bearer ' + session.access_token, Accept: 'application/json' },
              credentials: 'omit',
              cache: 'no-store',
              redirect: 'error'
            });
            if (response.ok) {
              const result = await response.json();
              $('accountMeta').textContent = (result.user?.display_name || 'Creator') + ' · ' + (result.is_admin ? 'Administrator' : 'Member') + ' account';
            }
          }
        } catch (_) {}
      }
      if (params.has('redirect') && mode !== 'recovery' && params.get('flow') !== 'recovery') redirectToStudio();
    } else {
      accountPanel.classList.add('hidden');
      authPanel.classList.remove('hidden');
    }
  }

  $('signOut').addEventListener('click', async () => {
    if (!client) return;
    let localOnly = false;
    try {
      const result = await client.auth.signOut();
      if (result.error) throw result.error;
    } catch (error) {
      try {
        const localResult = await client.auth.signOut({ scope: 'local' });
        if (localResult.error) throw localResult.error;
        localOnly = true;
      } catch (localError) {
        accountNotice(localError.message || error.message || 'Unable to clear this device session.', 'error');
        return;
      }
    }
    accountNotice(localOnly
      ? 'Signed out on this device. Other sessions may remain active because global sign-out was unavailable.'
      : 'You have been signed out. You can sign in again whenever you are ready.', 'success');
    await refreshSession();
  });

  async function start() {
    if (!window.supabase?.createClient) {
      notice('The Supabase client could not load. Refresh when you have an internet connection.', 'error');
      return;
    }
    if (!validConfig()) return;
    client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' }
    });
    window.udoksAuth = client;
    client.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        recoverySession = true;
        setMode('recovery');
        $('title').textContent = 'Choose a new password';
        $('subtitle').textContent = 'Enter a new password for your account.';
        $('password').classList.remove('hidden');
        $('password').required = true;
        $('confirmField').classList.remove('hidden');
        $('confirmPassword').required = true;
        $('submit').textContent = 'Update password';
      } else if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'TOKEN_REFRESHED') {
        Promise.resolve().then(refreshSession);
      }
    });
    await refreshSession();
    if (params.get('flow') === 'recovery' && !recoverySession) setMode('recovery');
    const reason = params.get('reason');
    if (reason === 'session-expired' || reason === 'session-required') {
      notice('Your session ended. Sign in again to protect your UDOKS workspace.', 'error');
    } else if (reason === 'auth-not-configured') {
      notice('UDOKS authentication is not configured yet. Add the public Supabase URL and anon key before opening private studio pages.', 'error');
    } else if (reason === 'signout-local-only') {
      notice('You are signed out on this device. Other sessions may remain active.', 'error');
    } else if (reason === 'signout-incomplete') {
      accountNotice('The studio was closed, but local session clearing could not be confirmed. Close this browser tab and retry sign-out after reconnecting.', 'error');
    }
  }
  start();
})();