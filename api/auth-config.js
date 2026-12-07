// Returns the *public* config the browser needs: the Supabase URL and anon key
// (app.html's database client) and Clerk's publishable key (clerk-auth.js).
// SUPABASE_ANON_KEY is designed to be exposed client-side — it's protected by
// Row-Level-Security policies you set in the Supabase dashboard.
//
// To enable: add SUPABASE_ANON_KEY to Vercel env vars
// (Supabase dashboard → Project Settings → API → "anon public" key).

export default function handler(req, res) {
  // Don't cache — env vars can change behind this and we need every page load
  // to see the current truth. The payload is tiny (~150 bytes), no CDN savings worth a stale-config bug.
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  const url = process.env.SUPABASE_URL || '';
  const anonKey = process.env.SUPABASE_ANON_KEY || '';

  // Clerk's publishable key is public by design — it identifies the instance to
  // the browser and grants nothing on its own. Serving it from the environment
  // rather than hardcoding it keeps the dev instance out of production builds.
  // CLERK_SECRET_KEY must never be read here, or anywhere that reaches a client.
  //
  // Both names are accepted. Clerk's dashboard asks which framework you use and
  // then prints NEXT_PUBLIC_-prefixed names; that prefix is a Next.js build
  // convention and means nothing here, but it is what gets copied into Vercel.
  // Reading either spelling turns a silent "Clerk never activates" into a
  // non-event.
  const clerkPublishableKey =
    process.env.CLERK_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||
    '';

  return res.status(200).json({
    url,
    anonKey,
    clerkPublishableKey,
    configured: Boolean(url && anonKey),
    authProvider: clerkPublishableKey ? 'clerk' : 'supabase',
  });
}
