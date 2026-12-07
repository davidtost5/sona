/* Sona — Clerk authentication.
 *
 * The site's only auth layer. It owns `window.SonaAuth`, the surface the pages
 * call (openLogin / openSignup / openWaitlist / openSettings / signOut). The
 * Supabase Auth implementation this replaced (auth.js) has been removed.
 *
 * ── How this stays compatible with the database ──
 * Supabase is still the database, and row-level security is still the only thing
 * protecting user rows — the browser talks to Postgres directly with the anon
 * key. What changes is who mints the JWT that RLS reads.
 *
 * Clerk issues the session token; Supabase is configured to trust Clerk as a
 * third-party auth provider, so `auth.jwt()->>'sub'` inside a policy returns the
 * Clerk user id. That id is a string like `user_2abc…`, NOT a uuid, which is why
 * migration-clerk-auth.sql retypes every user_id column and rewrites all 20
 * policies. Run that migration before this file ships, or every authenticated
 * read returns zero rows.
 *
 * Note the publishable key is fetched from /api/auth-config rather than
 * hardcoded. Publishable keys are safe in client code by design — that is what
 * they are for — but sourcing it from the environment keeps the dev instance out
 * of the production bundle. The secret key is never referenced here and must
 * never appear in any file under public/.
 */
(function () {
  'use strict';

  var CLERK_JS_VERSION = '5';

  var clerkReady = null;     // Promise<Clerk>, resolved once Clerk.load() returns
  var supabaseClient = null; // Supabase client bound to Clerk's token
  var config = null;         // { url, anonKey, clerkPublishableKey, ... }
  var posthogIdentifiedUserId = null;
  var pendingPosthogUser = null;

  // Identify once when Clerk confirms the authenticated user. The PostHog
  // initializer loads asynchronously, so retain the known user until it is ready.
  function identifyPosthogUser(user) {
    if (!user || !user.id || posthogIdentifiedUserId === user.id) return;
    if (!window.posthog || typeof window.posthog.identify !== 'function') {
      pendingPosthogUser = user;
      return;
    }
    if (posthogIdentifiedUserId && posthogIdentifiedUserId !== user.id) {
      window.posthog.reset();
    }
    var properties = {};
    if (user.email) properties.email = user.email;
    if (user.name) properties.name = user.name;
    window.posthog.identify(user.id, properties);
    posthogIdentifiedUserId = user.id;
    pendingPosthogUser = null;
  }

  function resetPosthogUser() {
    pendingPosthogUser = null;
    posthogIdentifiedUserId = null;
    if (window.posthog && typeof window.posthog.reset === 'function') {
      window.posthog.reset();
    }
  }

  window.addEventListener('sona:posthog-ready', function () {
    identifyPosthogUser(pendingPosthogUser);
  });

  // ─── Config ───

  async function loadConfig() {
    if (config) return config;
    try {
      var res = await fetch('/api/auth-config', { cache: 'no-store' });
      if (!res.ok) throw new Error('auth-config returned ' + res.status);
      // Only cache a successful response. Caching the failure would pin the page
      // into "no auth configured" for its whole lifetime after one flaky
      // request, which reads to the user as a dead login button.
      config = await res.json();
      return config;
    } catch (e) {
      console.warn('[auth] could not load auth config, will retry', e);
      return { configured: false };
    }
  }

  // ─── Clerk ───

  function loadClerkScript(publishableKey, frontendApi) {
    return new Promise(function (resolve, reject) {
      if (window.Clerk) return resolve(window.Clerk);

      var script = document.createElement('script');
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.setAttribute('data-clerk-publishable-key', publishableKey);
      // Clerk serves clerk-js from the instance's own frontend API host, which is
      // derived from the publishable key. Letting the key drive it means dev and
      // production instances both work without a second env var.
      script.src = 'https://' + frontendApi + '/npm/@clerk/clerk-js@' + CLERK_JS_VERSION + '/dist/clerk.browser.js';
      script.onload = function () { resolve(window.Clerk); };
      script.onerror = function () { reject(new Error('Clerk failed to load')); };
      document.head.appendChild(script);
    });
  }

  // The publishable key encodes the frontend API host: pk_test_<base64(host$)>.
  function frontendApiFromKey(publishableKey) {
    try {
      var body = publishableKey.replace(/^pk_(test|live)_/, '');
      var decoded = atob(body);
      return decoded.replace(/\$$/, '');
    } catch (e) {
      return null;
    }
  }

  function ensureClerk() {
    if (clerkReady) return clerkReady;

    clerkReady = (async function () {
      // Note: on any failure this promise is un-cached below, so a later click
      // retries rather than inheriting a permanently rejected promise.
      var cfg = await loadConfig();
      var pk = cfg.clerkPublishableKey;
      if (!pk) throw new Error('Clerk is not configured — CLERK_PUBLISHABLE_KEY is unset.');

      var host = frontendApiFromKey(pk);
      if (!host) throw new Error('Could not read the Clerk frontend API from the publishable key.');

      await loadClerkScript(pk, host);
      await window.Clerk.load({
        localization: {
          formFieldInputPlaceholder__emailAddress: 'you@email.com',
          formFieldInputPlaceholder__emailAddress_username: 'you@email.com',
          formButtonPrimary: 'Continue',
        },
      });
      return window.Clerk;
    })();

    // A blocked CDN, an offline user or a bad key would otherwise leave a
    // rejected promise cached forever — every later click would fail instantly
    // with no retry, and the first await would surface as an unhandled
    // rejection. Clear it so the next call starts fresh.
    clerkReady.catch(function () { clerkReady = null; });

    return clerkReady;
  }

  // ─── Appearance ───
  // Matches the site: Sona blue, inherited type, pills only on the primary
  // button. Reads the live theme so the account dialog doesn't arrive in the
  // wrong palette. The sign-in page (signin.html) restyles Clerk further.

  function appearance() {
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      variables: {
        colorPrimary: dark ? '#60a5fa' : '#2563eb',
        colorBackground: dark ? '#111a2e' : '#ffffff',
        colorText: dark ? '#f1f5f9' : '#0f172a',
        colorTextSecondary: dark ? '#94a3b8' : '#64748b',
        colorInputBackground: dark ? '#0b1120' : '#ffffff',
        colorInputText: dark ? '#f1f5f9' : '#0f172a',
        // Card radius, NOT pill radius. Clerk applies this variable to every
        // rounded element including the modal card, so the 100px this used to
        // carry rounded a 640px-wide card into an oval and clipped the form
        // inside it. Pills are applied per-element below, where they belong.
        borderRadius: '12px',
        fontFamily: 'inherit',
      },
      elements: {
        card: {
          boxShadow: 'none',
          borderRadius: '16px',
          border: '1px solid ' + (dark ? 'rgba(148,163,184,.2)' : 'rgba(15,23,42,.12)'),
        },
        formButtonPrimary: { borderRadius: '999px' },
        formFieldInput: { borderRadius: '10px' },
        footerAction: { display: 'none' },
      },
    };
  }

  // The 16+ age line is shown and recorded on signin.html, which every sign-in
  // and sign-up now passes through.

  // ─── Supabase, authenticated as the Clerk user ───

  async function getSupabase() {
    if (supabaseClient) return supabaseClient;

    var cfg = await loadConfig();
    if (!cfg.configured) return null;
    if (typeof window.supabase === 'undefined' || !window.supabase.createClient) {
      console.warn('[auth] supabase-js has not loaded');
      return null;
    }

    // `accessToken` makes every PostgREST request carry Clerk's JWT. Supabase's
    // own auth methods (signIn/signUp/getSession) must NOT be used alongside it —
    // the two session sources conflict. Ask Clerk for the user instead.
    supabaseClient = window.supabase.createClient(cfg.url, cfg.anonKey, {
      accessToken: async function () {
        var clerk = await ensureClerk();
        if (!clerk.session) return null;
        return await clerk.session.getToken();
      },
    });

    window.sonaSupabase = supabaseClient;
    return supabaseClient;
  }

  // ─── Public API ───

  // Sign in and Start free both go to the sign-in page (signin.html). One form
  // handles both: an address without an account becomes a new one.
  function signinUrl(isNew, afterUrl) {
    var q = [];
    if (isNew) q.push('new=1');
    if (afterUrl && afterUrl !== '/app') q.push('next=' + encodeURIComponent(afterUrl));
    return '/signin' + (q.length ? '?' + q.join('&') : '');
  }

  async function openSignIn(afterUrl) {
    window.location.href = signinUrl(false, afterUrl);
  }

  async function openSignUp(afterUrl) {
    window.location.href = signinUrl(true, afterUrl);
  }

  async function signOut() {
    resetPosthogUser();
    var clerk = await ensureClerk();
    await clerk.signOut();
    window.location.href = '/';
  }

  async function getUser() {
    var clerk = await ensureClerk();
    if (!clerk.user) return null;
    var email = clerk.user.primaryEmailAddress;
    return {
      id: clerk.user.id,
      email: email ? email.emailAddress : null,
      name: clerk.user.fullName || clerk.user.firstName || null,
    };
  }

  // Redirects to the marketing site when signed out. Returns the user when in.
  async function requireUser(redirectTo) {
    var clerk = await ensureClerk();
    if (!clerk.user) {
      window.location.href = redirectTo || '/signin';
      return null;
    }
    var user = await getUser();
    identifyPosthogUser(user);
    return user;
  }

  // Swaps the nav between signed-out and signed-in.
  //
  // This deliberately drives `.nav-right` and `.mobile-menu-cta`, the same hooks
  // the old auth.js used, rather than a data-auth convention — the site has no
  // data-auth attributes anywhere, so an attribute-based version would leave a
  // signed-in person still looking at a "Sign in" button.
  function paint(user) {
    document.querySelectorAll('.nav-right').forEach(function (navRight) {
      if (!navRight.dataset.loggedOutHtml) {
        navRight.dataset.loggedOutHtml = navRight.innerHTML;
      }

      if (!user) {
        if (navRight.dataset.loggedOutHtml) {
          navRight.innerHTML = navRight.dataset.loggedOutHtml;
        }
        return;
      }

      var initials = (user.name || user.email || 'U')
        .split(' ').map(function (w) { return w[0]; }).join('').slice(0, 2).toUpperCase();

      // Markup is static; the two account-derived values are set with
      // textContent below. Interpolating a name or email into an innerHTML sink
      // would let profile data be parsed as markup.
      navRight.innerHTML =
        '<div class="user-menu">' +
          '<div class="user-avatar"></div>' +
          '<div class="user-dropdown" id="user-dropdown">' +
            '<div class="user-dropdown-email"></div>' +
            '<button class="user-dropdown-item" id="auth-dashboard" type="button">Dashboard</button>' +
            '<button class="user-dropdown-item" id="auth-account" type="button">Account</button>' +
            '<a class="user-dropdown-item" href="/api/billing-portal" target="_blank" rel="noopener">Manage billing</a>' +
            '<button class="user-dropdown-item danger" id="auth-signout" type="button">Sign out</button>' +
          '</div>' +
        '</div>';
      navRight.querySelector('.user-avatar').textContent = initials;
      navRight.querySelector('.user-dropdown-email').textContent = user.email || '';

      var dropdown = navRight.querySelector('.user-dropdown');
      navRight.querySelector('.user-menu').addEventListener('click', function (e) {
        e.stopPropagation();
        dropdown.classList.toggle('open');
      });
      document.addEventListener('click', function () { dropdown.classList.remove('open'); });

      navRight.querySelector('#auth-dashboard').addEventListener('click', function (e) {
        e.stopPropagation();
        window.location.href = '/app';
      });
      // Clerk's own profile UI is the account screen.
      navRight.querySelector('#auth-account').addEventListener('click', async function (e) {
        e.stopPropagation();
        dropdown.classList.remove('open');
        var clerk = await ensureClerk();
        clerk.openUserProfile({ appearance: appearance() });
      });
      navRight.querySelector('#auth-signout').addEventListener('click', function (e) {
        e.stopPropagation();
        signOut();
      });
    });

    document.querySelectorAll('.mobile-menu-cta').forEach(function (cta) {
      if (user) {
        cta.textContent = 'Dashboard';
        cta.onclick = function (e) { e.preventDefault(); window.location.href = '/app'; };
      } else {
        cta.textContent = 'Log in';
        cta.onclick = function (e) { e.preventDefault(); openSignIn(); };
      }
    });
  }

  // The waitlist is not authentication — it posts to /api/waitlist through the
  // form on the home page, so this just takes the visitor there.
  function openWaitlist() {
    var form = document.getElementById('sub-form');
    if (form) {
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var input = document.getElementById('sub-email');
      if (input) input.focus();
      return;
    }
    window.location.href = '/#pricing';
  }

  // Clerk's own profile UI is the account screen.
  async function openSettings() {
    var clerk = await ensureClerk();
    clerk.openUserProfile({ appearance: appearance() });
  }

  // Calls the page made before this file loaded (site.js queues them), replayed
  // once the real surface is in place.
  var queued = (window.SonaAuth && window.SonaAuth._queue) || [];

  window.SonaAuth = {
    openLogin:  function (afterUrl) { return openSignIn(afterUrl); },
    openSignup: function (afterUrl) { return openSignUp(afterUrl); },
    openMagic:  function (afterUrl) { return openSignIn(afterUrl); }, // old call sites
    openWaitlist: openWaitlist,
    openSettings: openSettings,
    close: function () {},
    signOut:    signOut,
    getUser:    getUser,
    requireUser: requireUser,
    getSupabase: getSupabase,
    getClerk: ensureClerk, // signin.html draws its own form on Clerk's API
  };

  queued.forEach(function (call) {
    var fn = window.SonaAuth[call[0]];
    if (typeof fn === 'function') {
      Promise.resolve(fn.apply(null, call.slice(1))).catch(function (e) {
        console.warn('[auth] queued ' + call[0] + ' failed', e);
      });
    }
  });

  // ─── Boot ───

  async function init() {
    var cfg = await loadConfig();
    if (!cfg.clerkPublishableKey) return; // not configured yet — leave the page alone

    var clerk = await ensureClerk();
    var repaint = async function () {
      var user = await getUser();
      identifyPosthogUser(user);
      paint(user);
    };
    clerk.addListener(repaint);
    await repaint();

    // ?signin=1 comes from the /app gate bouncing a signed-out visitor back here.
    if (new URLSearchParams(window.location.search).get('signin') === '1') {
      window.location.replace('/signin');
      return;
    }

    document.querySelectorAll('[data-clerk-signin]').forEach(function (el) {
      el.addEventListener('click', function (e) { e.preventDefault(); openSignIn(); });
    });
    document.querySelectorAll('[data-clerk-signup]').forEach(function (el) {
      el.addEventListener('click', function (e) { e.preventDefault(); openSignUp(); });
    });
  }

  // init() reaches the network twice (config, then Clerk's script). Neither
  // failure should surface as an unhandled rejection — the page must still
  // render, with the login button simply not working, rather than throwing.
  function boot() {
    init().catch(function (e) {
      console.warn('[auth] Clerk init failed; sign-in unavailable', e);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
