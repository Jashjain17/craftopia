// Firebase App Check configuration (public — safe to ship in the browser).
//
// To enable App Check:
//   1. Firebase Console → App Check → Apps → your web app → reCAPTCHA v3.
//   2. Copy the reCAPTCHA v3 site key into APP_CHECK_SITE_KEY below.
//   3. Set APP_CHECK_ENABLED = "true" in worker/wrangler.toml.
//
// For local development, register a debug token in App Check → Apps → Manage
// debug tokens and put it in APP_CHECK_DEBUG_TOKEN. Leave it empty in
// production. See README → "Firebase App Check".
export const APP_CHECK_SITE_KEY = "REPLACE_WITH_RECAPTCHA_V3_SITE_KEY";
export const APP_CHECK_DEBUG_TOKEN = "";
