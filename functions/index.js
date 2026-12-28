"use strict";

const crypto = require("node:crypto");
const admin = require("firebase-admin");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { setGlobalOptions } = require("firebase-functions/v2");

if (!admin.apps.length) admin.initializeApp();

setGlobalOptions({
  region: "europe-west1",
  maxInstances: 10,
  memory: "256MiB",
  timeoutSeconds: 30
});

const db = admin.firestore();
const RESEND_API_KEY = defineSecret("RESEND_API_KEY");
const HEM_OTP_PEPPER = defineSecret("HEM_OTP_PEPPER");

const CODE_TTL_MS = 10 * 60 * 1000;
const PROOF_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const EMAIL_SENDS_PER_HOUR = 5;
const IP_SENDS_PER_HOUR = 30;
const MAX_CODE_ATTEMPTS = 5;

function cleanEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

function safeText(value, maxLength) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, maxLength);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[char]);
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function otpHash(email, value) {
  return crypto.createHmac("sha256", HEM_OTP_PEPPER.value())
    .update(email + ":" + value)
    .digest("hex");
}

function constantTimeHexEqual(left, right) {
  if (!/^[a-f0-9]{64}$/i.test(String(left || "")) ||
      !/^[a-f0-9]{64}$/i.test(String(right || ""))) return false;
  return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function requestIp(request) {
  const raw = request.rawRequest;
  const ip = raw && raw.ip ? String(raw.ip) : "unknown";
  return ip.slice(0, 100);
}

function ageFromDate(dateString) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return -1;
  const birth = new Date(dateString + "T00:00:00.000Z");
  if (Number.isNaN(birth.getTime()) || birth.toISOString().slice(0, 10) !== dateString) return -1;
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  if (now.getUTCMonth() < birth.getUTCMonth() ||
      (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate())) age--;
  return age;
}

function emailMarkup({ firstName, code, email }) {
  const safeName = escapeHtml(firstName || "there");
  const safeEmail = escapeHtml(email);
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>Your H.E.M. Account verification code</title></head>',
    '<body style="margin:0;padding:0;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#17243a;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f6fb;padding:34px 12px;"><tr><td align="center">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:620px;background:#ffffff;border:1px solid #e4eaf3;border-radius:12px;overflow:hidden;">',
    '<tr><td style="padding:25px 34px;background:#ffffff;border-bottom:1px solid #e8edf5;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>',
    '<td width="44" valign="middle"><div style="width:38px;height:38px;line-height:38px;text-align:center;background:#003399;border-radius:9px;color:#ffffff;font-size:15px;font-weight:700;letter-spacing:-1px;">HEM</div></td>',
    '<td valign="middle" style="padding-left:12px;"><div style="font-size:13px;font-weight:700;letter-spacing:1.1px;color:#001f5c;">H.E.M. AFRICA GROUP</div><div style="font-size:11px;color:#77859a;padding-top:4px;">ACCOUNT SECURITY</div></td>',
    '</tr></table></td></tr>',
    '<tr><td style="padding:38px 34px 18px;"><div style="font-size:11px;font-weight:700;letter-spacing:1.5px;color:#315ca7;text-transform:uppercase;">Important account information</div>',
    '<h1 style="margin:13px 0 15px;font-size:27px;line-height:1.2;letter-spacing:-.7px;color:#10213e;font-weight:700;">Verify your email address</h1>',
    '<p style="margin:0 0 16px;font-size:15px;line-height:1.75;color:#526178;">Hello ' + safeName + ',</p>',
    '<p style="margin:0 0 22px;font-size:14px;line-height:1.75;color:#526178;">Use the confirmation code below to finish creating your H.E.M. Account. Enter this code on the account sign-up page.</p>',
    '<div style="padding:21px 16px 19px;text-align:center;background:#f5f8fd;border:1px solid #e3eaf5;border-radius:10px;"><div style="font-size:10px;font-weight:700;letter-spacing:1.4px;color:#64748b;text-transform:uppercase;">Your 6-digit confirmation code</div>',
    '<div style="padding-top:12px;font-family:Arial,Helvetica,sans-serif;font-size:35px;line-height:1.2;font-weight:700;letter-spacing:9px;color:#003399;">' + code + '</div>',
    '<div style="padding-top:11px;font-size:11px;color:#7a8798;">This code expires in 10 minutes.</div></div>',
    '<p style="margin:23px 0 0;font-size:13px;line-height:1.75;color:#526178;">For your security, <strong style="color:#253650;">never share this code</strong> with anyone. H.E.M. Africa will never ask you to send it to us in a message or phone call.</p>',
    '<div style="margin-top:22px;padding:15px 16px;border-left:3px solid #d7a63b;background:#fffaf0;color:#6d5a2d;font-size:12px;line-height:1.7;">Did not request an H.E.M. Account? You can ignore this email. No account will be created unless the code is entered during sign-up.</div>',
    '<p style="margin:26px 0 0;font-size:12px;line-height:1.7;color:#7b8798;">This request was made for <strong style="color:#536177;">' + safeEmail + '</strong>.</p></td></tr>',
    '<tr><td style="padding:22px 34px;background:#f8fafd;border-top:1px solid #e8edf5;"><p style="margin:0 0 7px;font-size:11px;line-height:1.7;color:#68778d;">H.E.M. Africa Group<br>Account security notification</p>',
    '<p style="margin:0;font-size:10px;line-height:1.7;color:#8a96a8;">© 2026 H.E.M. Africa Group. All rights reserved. · <a href="https://hemafrica.com/privacy" style="color:#315ca7;text-decoration:none;">Privacy</a> · <a href="mailto:support@hemafrica.com" style="color:#315ca7;text-decoration:none;">Support</a></p></td></tr>',
    '</table><div style="max-width:620px;padding:17px 8px 0;text-align:center;font-size:10px;line-height:1.7;color:#98a3b2;">This is an automated security message. Please do not reply directly to this email.</div>',
    '</td></tr></table></body></html>'
  ].join("");
}

async function deliverCode(email, firstName, code) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + RESEND_API_KEY.value(),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: "H.E.M. Account <security@accounts.hemafrica.com>",
      to: [email],
      subject: "Your H.E.M. Account verification code",
      html: emailMarkup({ firstName, code, email }),
      text: "Hello " + (firstName || "there") + ",\n\nYour H.E.M. Account verification code is " + code + ".\n\nThis code expires in 10 minutes. Never share it with anyone. H.E.M. Africa will never ask you to send us this code.\n\nIf you did not request an account, you can ignore this email.\n\nH.E.M. Africa Group\nhttps://hemafrica.com"
    })
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error("Transactional email provider rejected a verification message:", response.status, detail.slice(0, 500));
    throw new HttpsError("unavailable", "We couldn't send the email right now. Please try again shortly.");
  }
}

exports.sendSignupVerificationCode = onCall(
  { secrets: [RESEND_API_KEY, HEM_OTP_PEPPER], maxInstances: 10 },
  async (request) => {
    const email = cleanEmail(request.data && request.data.email);
    const firstName = safeText(request.data && request.data.firstName, 50);

    if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
    if (!firstName) throw new HttpsError("invalid-argument", "Enter your first name.");

    const now = Date.now();
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const emailHash = sha256(email);
    const ipHash = sha256(requestIp(request));
    const challengeRef = db.collection("signupVerifications").doc(emailHash);
    const emailLimitRef = db.collection("signupVerificationLimits").doc("email_" + emailHash);
    const ipLimitRef = db.collection("signupVerificationLimits").doc("ip_" + ipHash);

    await db.runTransaction(async (transaction) => {
      const [emailLimitSnap, ipLimitSnap] = await transaction.getAll(emailLimitRef, ipLimitRef);
      const emailLimit = emailLimitSnap.exists ? emailLimitSnap.data() : {};
      const ipLimit = ipLimitSnap.exists ? ipLimitSnap.data() : {};

      if (now - Number(emailLimit.lastSentAt || 0) < RESEND_COOLDOWN_MS) {
        throw new HttpsError("resource-exhausted", "Please wait a minute before requesting another code.");
      }

      const emailWindow = now - Number(emailLimit.windowStartedAt || 0) < 60 * 60 * 1000
        ? Number(emailLimit.sendCount || 0) : 0;
      const ipWindow = now - Number(ipLimit.windowStartedAt || 0) < 60 * 60 * 1000
        ? Number(ipLimit.sendCount || 0) : 0;

      if (emailWindow >= EMAIL_SENDS_PER_HOUR || ipWindow >= IP_SENDS_PER_HOUR) {
        throw new HttpsError("resource-exhausted", "Too many code requests. Please try again later.");
      }

      transaction.set(emailLimitRef, {
        windowStartedAt: emailWindow ? Number(emailLimit.windowStartedAt) : now,
        sendCount: emailWindow + 1,
        lastSentAt: now
      }, { merge: true });

      transaction.set(ipLimitRef, {
        windowStartedAt: ipWindow ? Number(ipLimit.windowStartedAt) : now,
        sendCount: ipWindow + 1,
        lastSentAt: now
      }, { merge: true });

      transaction.set(challengeRef, {
        emailHash,
        codeHash: otpHash(email, code),
        firstName,
        attempts: 0,
        sentAt: now,
        expiresAt: admin.firestore.Timestamp.fromMillis(now + CODE_TTL_MS),
        proofHash: null,
        proofExpiresAt: null,
        consumedAt: null
      });
    });

    try {
      await deliverCode(email, firstName, code);
    } catch (error) {
      await challengeRef.delete().catch(() => {});
      throw error instanceof HttpsError
        ? error
        : new HttpsError("unavailable", "We couldn't send the email right now. Please try again shortly.");
    }

    return { sent: true, expiresInSeconds: CODE_TTL_MS / 1000, resendAfterSeconds: RESEND_COOLDOWN_MS / 1000 };
  }
);

exports.verifySignupVerificationCode = onCall(
  { secrets: [HEM_OTP_PEPPER], maxInstances: 10 },
  async (request) => {
    const email = cleanEmail(request.data && request.data.email);
    const code = String(request.data && request.data.code || "").trim();

    if (!validEmail(email) || !/^\d{6}$/.test(code)) {
      throw new HttpsError("invalid-argument", "Enter the six-digit code sent to your email.");
    }

    const emailHash = sha256(email);
    const challengeRef = db.collection("signupVerifications").doc(emailHash);
    const now = Date.now();
    const proof = crypto.randomBytes(32).toString("hex");
    let outcome = "invalid";

    await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(challengeRef);
      if (!snap.exists) {
        outcome = "missing";
        return;
      }

      const data = snap.data();
      if (data.consumedAt) {
        outcome = "used";
        return;
      }
      if (data.proofHash && Number(data.proofExpiresAt || 0) > now) {
        outcome = "already-verified";
        return;
      }
      const expiry = data.expiresAt && typeof data.expiresAt.toMillis === "function"
        ? data.expiresAt.toMillis() : 0;

      if (expiry < now) {
        transaction.delete(challengeRef);
        outcome = "expired";
        return;
      }

      const attempts = Number(data.attempts || 0);
      if (attempts >= MAX_CODE_ATTEMPTS) {
        transaction.delete(challengeRef);
        outcome = "locked";
        return;
      }

      const submittedHash = otpHash(email, code);
      if (!constantTimeHexEqual(data.codeHash, submittedHash)) {
        transaction.update(challengeRef, { attempts: attempts + 1 });
        outcome = attempts + 1 >= MAX_CODE_ATTEMPTS ? "locked" : "invalid";
        return;
      }

      transaction.update(challengeRef, {
        codeHash: null,
        attempts: 0,
        verifiedAt: now,
        proofHash: otpHash(email, proof),
        proofExpiresAt: now + PROOF_TTL_MS
      });
      outcome = "verified";
    });

    if (outcome === "verified") return { verified: true, proof, expiresInSeconds: PROOF_TTL_MS / 1000 };
    if (outcome === "expired") throw new HttpsError("deadline-exceeded", "That code has expired. Request a new code.");
    if (outcome === "locked") throw new HttpsError("resource-exhausted", "Too many incorrect attempts. Request a new code.");
    if (outcome === "already-verified") throw new HttpsError("failed-precondition", "Your email is already verified. Finish creating your account.");
    if (outcome === "used") throw new HttpsError("failed-precondition", "This verification has already been used. Request a new code.");
    if (outcome === "missing") throw new HttpsError("not-found", "We couldn't find a recent code for this email. Request a new one.");
    throw new HttpsError("permission-denied", "That code is not correct. Check it and try again.");
  }
);

exports.createAccountWithVerifiedEmail = onCall(
  { secrets: [HEM_OTP_PEPPER], maxInstances: 10 },
  async (request) => {
    const email = cleanEmail(request.data && request.data.email);
    const firstName = safeText(request.data && request.data.firstName, 50);
    const lastName = safeText(request.data && request.data.lastName, 50);
    const dateOfBirth = String(request.data && request.data.dateOfBirth || "").trim();
    const password = String(request.data && request.data.password || "");
    const proof = String(request.data && request.data.proof || "");

    if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
    if (!firstName || !lastName) throw new HttpsError("invalid-argument", "Enter your first and last name.");
    const age = ageFromDate(dateOfBirth);
    if (age < 13 || age > 120) throw new HttpsError("invalid-argument", "Check your date of birth. You must be at least 13 years old.");
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      throw new HttpsError("invalid-argument", "Use a password with at least 8 characters, including a letter and a number.");
    }
    if (!/^[a-f0-9]{64}$/i.test(proof)) throw new HttpsError("permission-denied", "Verify your email before creating your account.");

    const emailHash = sha256(email);
    const challengeRef = db.collection("signupVerifications").doc(emailHash);
    const now = Date.now();

    let validProof = false;
    await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(challengeRef);
      if (!snap.exists) return;
      const data = snap.data();
      const proofExpiry = Number(data.proofExpiresAt || 0);
      if (data.consumedAt || proofExpiry < now) return;
      if (!constantTimeHexEqual(data.proofHash, otpHash(email, proof))) return;

      transaction.update(challengeRef, { consumedAt: now, proofHash: null });
      validProof = true;
    });

    if (!validProof) throw new HttpsError("permission-denied", "Your email verification has expired. Request and verify a new code.");

    const displayName = firstName + " " + lastName;
    let userRecord;

    try {
      userRecord = await admin.auth().createUser({
        email,
        password,
        displayName,
        emailVerified: true,
        disabled: false
      });

      const profile = {
        uid: userRecord.uid,
        email,
        displayName,
        firstName,
        lastName,
        dateOfBirth,
        username: "",
        profilePicture: "",
        coverPhoto: "",
        bio: "",
        website: "",
        interests: [],
        profileComplete: false,
        onboardingComplete: false,
        pingloJoined: true,
        verified: false,
        developerBadge: false,
        followersCount: 0,
        followingCount: 0,
        postsCount: 0,
        pulseScore: 0,
        flames: 0,
        online: false,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        lastActive: admin.firestore.FieldValue.serverTimestamp()
      };

      await db.collection("users").doc(userRecord.uid).set(profile);
      const customToken = await admin.auth().createCustomToken(userRecord.uid);
      await challengeRef.delete().catch(() => {});
      return { created: true, customToken };
    } catch (error) {
      if (userRecord && userRecord.uid) {
        await admin.auth().deleteUser(userRecord.uid).catch(() => {});
      }
      await challengeRef.delete().catch(() => {});

      if (error && error.code === "auth/email-already-exists") {
        throw new HttpsError("already-exists", "An H.E.M. Account already exists with this email. Sign in instead.");
      }
      console.error("Could not finish creating a verified H.E.M. Account:", error && error.message);
      throw new HttpsError("internal", "We verified your email but couldn't finish creating the account. Request a new code and try again.");
    }
  }
);
