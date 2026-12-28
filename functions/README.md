# H.E.M. Account verification service

This folder contains the server-side one-time-code verification flow used by the H.E.M. Account registration page.

## How registration works

1. The account page asks the verification service to send a six-digit code to the address entered by the person signing up.
2. The code is generated on the server, stored only as an HMAC hash, and expires after ten minutes.
3. A code can be tried up to five times. New requests are rate-limited by email and source IP.
4. After the code is confirmed, the server issues a short-lived proof.
5. The account is created by the server with the email marked as verified. A Firebase custom token signs the new user into the browser.

The browser never generates or decides whether an email is verified.

## Email delivery setup

The service is configured to send from:

`H.E.M. Account <security@accounts.hemafrica.com>`

Before production delivery:

1. Create or sign in to a Resend account.
2. Add `accounts.hemafrica.com` as a sending domain.
3. Add the exact DNS records Resend gives you to the domain's DNS provider. Wait until the domain is verified.
4. Create a **Sending access** API key scoped to that sending domain.
5. Set the two server secrets described below.

Do not put the Resend API key or OTP pepper in browser code, a public repository, or a normal environment file.

## Configure secrets

From the HEM project folder:

```powershell
firebase functions:secrets:set RESEND_API_KEY --project hem-platform
firebase functions:secrets:set HEM_OTP_PEPPER --project hem-platform
```

Use the Resend sending-only key for the first secret. For the second, generate a separate random value with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Paste that random value as the `HEM_OTP_PEPPER` secret. Never reuse the Resend API key as the pepper.

## Install and deploy

The separate `firebase.account.json` config isolates this account backend from the existing Hosting configuration.

```powershell
npm install --prefix .\functions
firebase deploy --only functions --config firebase.account.json --project hem-platform
```

Cloud Functions deployment may require the project to use the pay-as-you-go (Blaze) billing plan. Review the project's billing before deploying.

The page calls the functions in `europe-west1`:
- `sendSignupVerificationCode`
- `verifySignupVerificationCode`
- `createAccountWithVerifiedEmail`

## Important rollout notes

- DNS verification and the two secrets are required before real emails can be delivered.
- Deploy the functions before switching the public account page to the new code-based registration.
- Test with controlled email addresses before opening registration to the public.
- The OTP protects registration through the H.E.M. Account page. Other H.E.M. products must adopt the same account-creation policy before it becomes a group-wide requirement.
- Automatic cross-domain SSO, full device-session management, two-factor authentication, passkeys, a unified wallet, and cross-product data permissions still require integrations in the individual products.
