const { env } = require('../config/env');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const RESEND_API_URL = 'https://api.resend.com/emails';
const EMAIL_REQUEST_TIMEOUT_MS = 8000;
const SUPPORTED_PROVIDERS = new Set(['brevo', 'resend']);

function getEmailProvider() {
  const provider = String((env.email && env.email.provider) || 'brevo')
    .trim()
    .toLowerCase();
  return provider;
}

function isEmailConfigured() {
  return Boolean(
    env.email &&
      env.email.apiKey &&
      env.email.from &&
      SUPPORTED_PROVIDERS.has(getEmailProvider())
  );
}

function buildResetUrl(resetBaseUrl, rawToken) {
  const base = String(resetBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return null;

  let parsed;
  try {
    parsed = new URL(base);
  } catch (_err) {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const url = new URL('/reset-password', parsed.origin);
  url.searchParams.set('token', rawToken);
  return url.toString();
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFromAddress(from, fromName) {
  const cleanName = String(fromName || '').replace(/[\r\n<>"]/g, '').trim();
  return cleanName ? `${cleanName} <${from}>` : from;
}

async function sendViaBrevo({ to, subject, text, html, from, fromName, apiKey }) {
  return fetch(BREVO_API_URL, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'api-key': apiKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      sender: {
        email: from,
        ...(fromName ? { name: fromName } : {}),
      },
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
    signal: AbortSignal.timeout(EMAIL_REQUEST_TIMEOUT_MS),
  });
}

async function sendViaResend({ to, subject, text, html, from, fromName, apiKey }) {
  return fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: formatFromAddress(from, fromName),
      to: [to],
      subject,
      text,
      html,
    }),
    signal: AbortSignal.timeout(EMAIL_REQUEST_TIMEOUT_MS),
  });
}

/**
 * Sends a password reset email via Brevo (default) or Resend HTTP API.
 * Uses native fetch with zero extra dependencies.
 * Never logs API keys or raw reset tokens.
 */
async function sendPasswordResetEmail({
  to,
  resetBaseUrl,
  rawToken,
  expiresInMinutes = 15,
  isAdmin = false,
}) {
  const provider = getEmailProvider();

  if (!SUPPORTED_PROVIDERS.has(provider)) {
    if (env.nodeEnv !== 'test') {
      console.warn(
        `[WARN] Password reset email skipped: unsupported EMAIL_PROVIDER "${provider}". Use "brevo" or "resend".`
      );
    }
    return { sent: false, skipped: true };
  }

  if (!env.email || !env.email.apiKey || !env.email.from) {
    if (env.nodeEnv !== 'test') {
      console.warn(
        '[WARN] Password reset email skipped: EMAIL_API_KEY and EMAIL_FROM are not configured.'
      );
    }
    return { sent: false, skipped: true };
  }

  const resetUrl = buildResetUrl(resetBaseUrl, rawToken);
  if (!resetUrl) {
    if (env.nodeEnv !== 'test') {
      console.warn(
        `[WARN] Password reset email skipped: ${isAdmin ? 'ADMIN_URL' : 'CLIENT_URL'} is not configured with a valid HTTP(S) URL.`
      );
    }
    return { sent: false, skipped: true };
  }

  const senderName = env.email.fromName || 'Food Delivery';
  const accountLabel = isAdmin ? `${senderName} Admin` : senderName;
  const subject = `Reset your ${accountLabel} password`;
  const safeUrl = escapeHtml(resetUrl);
  const safeMinutes = escapeHtml(expiresInMinutes);

  const text = [
    `We received a request to reset your ${accountLabel} password.`,
    '',
    `Reset your password using this link (valid for ${expiresInMinutes} minutes):`,
    resetUrl,
    '',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');

  const html = [
    `<p>We received a request to reset your <strong>${escapeHtml(accountLabel)}</strong> password.</p>`,
    `<p><a href="${safeUrl}">Reset Password</a></p>`,
    `<p>This link expires in ${safeMinutes} minutes and can only be used once.</p>`,
    '<p>If you did not request this, you can safely ignore this email.</p>',
  ].join('');

  const payload = {
    to,
    subject,
    text,
    html,
    from: env.email.from,
    fromName: senderName,
    apiKey: env.email.apiKey,
  };

  const response =
    provider === 'resend'
      ? await sendViaResend(payload)
      : await sendViaBrevo(payload);

  if (!response.ok) {
    const error = new Error(
      `Email provider (${provider}) responded with status ${response.status}`
    );
    error.statusCode = response.status;
    throw error;
  }

  return { sent: true, provider };
}

module.exports = {
  getEmailProvider,
  isEmailConfigured,
  buildResetUrl,
  sendPasswordResetEmail,
};
