# RevenueCat Webhook

DROME syncs production premium state through the Supabase Edge Function:

`revenuecat-webhook`

Required Supabase function secrets:

- `REVENUECAT_WEBHOOK_SECRET`: shared webhook secret. Configure RevenueCat to send `Authorization: Bearer <secret>`.
- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: server-only key used by the Edge Function for entitlement writes.

Optional:

- `REVENUECAT_PREMIUM_ENTITLEMENT_ID`: defaults to `premium`.
- `REVENUECAT_PREMIUM_PRODUCT_IDS`: comma-separated product fallback used only when RevenueCat omits entitlement ids.
  Example: `drome_premium_monthly,drome_premium_yearly`

RevenueCat dashboard setup:

1. Add a webhook pointing to `https://<project-ref>.supabase.co/functions/v1/revenuecat-webhook`.
2. Set the Authorization header to `Bearer <REVENUECAT_WEBHOOK_SECRET>`.
3. Send a `TEST` event first. DROME records it as `test_received` and does not grant premium.
4. Verify production purchase/renewal/cancellation/expiration events update `public.user_entitlements`.

Premium matching:

- If RevenueCat sends entitlement ids, one must match `REVENUECAT_PREMIUM_ENTITLEMENT_ID`.
- If RevenueCat sends no entitlement ids, `product_id` must be listed in `REVENUECAT_PREMIUM_PRODUCT_IDS`.
- `TEST` events never grant premium.

Security notes:

- The function uses the service role key server-side only.
- Mobile clients must not write `public.user_entitlements` or webhook audit rows.
- RevenueCat `app_user_id` should be the Supabase auth user id. The app calls `Purchases.logIn(user.id)` after auth.
- Raw webhook storage is intentionally minimized to event metadata needed for audit/idempotency.
