const { env } = require('../config/env');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const RESEND_API_URL = 'https://api.resend.com/emails';
const EMAIL_REQUEST_TIMEOUT_MS = 8000;
const MAX_RETRY_ATTEMPTS = 1;
const SUPPORTED_PROVIDERS = new Set(['brevo', 'resend']);

function getEmailProvider() {
  return String((env.email && env.email.provider) || 'brevo')
    .trim()
    .toLowerCase();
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

  // Use query string form (?token=...) so links survive transactional email click tracking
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

function sanitizeHeaderValue(value) {
  return String(value || '').replace(/[\r\n<>"]/g, '').trim();
}

function sanitizeLogText(value, maxLen = 160) {
  return String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatFromAddress(from, fromName) {
  const cleanName = sanitizeHeaderValue(fromName);
  return cleanName ? `${cleanName} <${from}>` : from;
}

async function parseProviderError(response, provider) {
  const info = {
    status: response.status,
    code: null,
    message: null,
  };

  try {
    const contentType =
      response.headers && typeof response.headers.get === 'function'
        ? String(response.headers.get('content-type') || '')
        : '';

    let data = null;
    if (typeof response.json === 'function' && contentType.includes('json')) {
      data = await response.json();
    } else if (typeof response.text === 'function') {
      const rawText = await response.text();
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch (_err) {
          info.message = sanitizeLogText(rawText, 120);
        }
      }
    } else if (typeof response.json === 'function') {
      data = await response.json();
    }

    if (data && typeof data === 'object') {
      if (data.code !== undefined && data.code !== null) {
        info.code = sanitizeLogText(data.code, 64);
      } else if (data.name !== undefined && data.name !== null) {
        info.code = sanitizeLogText(data.name, 64);
      }

      if (data.message !== undefined && data.message !== null) {
        info.message = sanitizeLogText(data.message, 160);
      }
    }
  } catch (_err) {
    // Ignore body parse errors; keep HTTP status
  }

  const parts = [`Email provider (${provider}) error: HTTP ${info.status}`];
  if (info.code) parts.push(`code=${info.code}`);
  if (info.message) parts.push(`message=${info.message}`);

  const error = new Error(parts.join(' '));
  error.statusCode = info.status;
  error.providerCode = info.code;
  error.providerMessage = info.message;
  error.provider = provider;
  return error;
}

function buildBrevoRequest({ to, subject, text, html, from, fromName, apiKey }) {
  return {
    url: BREVO_API_URL,
    options: {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'api-key': apiKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sender: {
          name: sanitizeHeaderValue(fromName) || 'Food Delivery',
          email: from,
        },
        to: [{ email: to }],
        subject: sanitizeHeaderValue(subject),
        htmlContent: html,
        textContent: text,
      }),
    },
  };
}

function buildResendRequest({ to, subject, text, html, from, fromName, apiKey }) {
  return {
    url: RESEND_API_URL,
    options: {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: formatFromAddress(from, fromName),
        to: [to],
        subject: sanitizeHeaderValue(subject),
        html,
        text,
      }),
    },
  };
}

async function fetchWithTimeout(url, options, timeoutMs = EMAIL_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function deliverEmail({ to, subject, text, html }) {
  const provider = getEmailProvider();

  if (!SUPPORTED_PROVIDERS.has(provider)) {
    console.warn(
      `[WARN] Email skipped: unsupported EMAIL_PROVIDER "${sanitizeLogText(provider, 32)}". Use "brevo" or "resend".`
    );
    return { sent: false, skipped: true, reason: 'unsupported_provider' };
  }

  if (!env.email || !env.email.apiKey || !env.email.from) {
    console.warn(
      '[WARN] Email skipped: EMAIL_API_KEY and EMAIL_FROM are not configured.'
    );
    return { sent: false, skipped: true, reason: 'missing_config' };
  }

  const fromName = sanitizeHeaderValue(env.email.fromName) || 'Food Delivery';
  const requestSpec =
    provider === 'resend'
      ? buildResendRequest({
          to,
          subject,
          text,
          html,
          from: env.email.from,
          fromName,
          apiKey: env.email.apiKey,
        })
      : buildBrevoRequest({
          to,
          subject,
          text,
          html,
          from: env.email.from,
          fromName,
          apiKey: env.email.apiKey,
        });

  let lastError = null;

  for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchWithTimeout(
        requestSpec.url,
        requestSpec.options,
        EMAIL_REQUEST_TIMEOUT_MS
      );

      if (response.ok) {
        return { sent: true, provider, status: response.status };
      }

      const providerError = await parseProviderError(response, provider);

      // Retry once only on 5xx responses
      if (response.status >= 500 && attempt < MAX_RETRY_ATTEMPTS) {
        lastError = providerError;
        continue;
      }

      throw providerError;
    } catch (err) {
      // Retry once on network errors / AbortController timeouts
      const isProviderHttpError = typeof err.statusCode === 'number';
      if (!isProviderHttpError && attempt < MAX_RETRY_ATTEMPTS) {
        lastError = err;
        continue;
      }

      if (err && err.name === 'AbortError') {
        const timeoutErr = new Error(
          `Email provider (${provider}) request timed out after ${EMAIL_REQUEST_TIMEOUT_MS}ms`
        );
        timeoutErr.code = 'TIMEOUT';
        timeoutErr.provider = provider;
        throw timeoutErr;
      }

      throw err;
    }
  }

  throw lastError || new Error(`Email provider (${provider}) delivery failed`);
}

function buildPasswordResetTemplate({ senderName, resetUrl, expiresInMinutes, isAdmin }) {
  const safeName = escapeHtml(senderName);
  const safeUrl = escapeHtml(resetUrl);
  const safeMinutes = escapeHtml(expiresInMinutes);
  const accountLabel = isAdmin ? `${senderName} Admin` : senderName;
  const safeLabel = escapeHtml(accountLabel);

  // Keep subject generic (no tokens, links, or tracking-sensitive values)
  const subject = isAdmin ? 'Reset your admin password' : 'Reset your password';

  const text = [
    `Hello,`,
    '',
    `We received a request to reset your ${accountLabel} password.`,
    '',
    `Open the link below to choose a new password (expires in ${expiresInMinutes} minutes):`,
    resetUrl,
    '',
    'If you did not request this, ignore this email.',
  ].join('\n');

  const html = [
    '<div style="font-family:Arial,sans-serif;line-height:1.5;color:#222;max-width:560px;">',
    `<p>We received a request to reset your <strong>${safeLabel}</strong> password.</p>`,
    `<p style="margin:24px 0;"><a href="${safeUrl}" style="background:#111;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none;display:inline-block;">Reset Password</a></p>`,
    `<p>If the button does not work, copy and paste this link into your browser:<br><a href="${safeUrl}">${safeUrl}</a></p>`,
    `<p>This link expires in ${safeMinutes} minutes and can only be used once.</p>`,
    '<p>If you did not request this, ignore this email.</p>',
    `<p style="color:#666;font-size:12px;">— ${safeName}</p>`,
    '</div>',
  ].join('');

  return { subject, text, html };
}

function buildPasswordChangedTemplate({ senderName, isAdmin }) {
  const safeName = escapeHtml(senderName);
  const accountLabel = isAdmin ? `${senderName} Admin` : senderName;
  const safeLabel = escapeHtml(accountLabel);
  const subject = isAdmin
    ? 'Your admin password was changed'
    : 'Your password was changed';

  const text = [
    'Hello,',
    '',
    `This is a confirmation that your ${accountLabel} password was just updated.`,
    'All previous sessions have been signed out.',
    '',
    'If you did not make this change, contact support immediately.',
  ].join('\n');

  const html = [
    '<div style="font-family:Arial,sans-serif;line-height:1.5;color:#222;max-width:560px;">',
    `<p>Your <strong>${safeLabel}</strong> password was just updated.</p>`,
    '<p>All previous sessions have been signed out.</p>',
    '<p>If you did not make this change, contact support immediately.</p>',
    `<p style="color:#666;font-size:12px;">— ${safeName}</p>`,
    '</div>',
  ].join('');

  return { subject, text, html };
}

/**
 * Sends a password reset email via Brevo (default) or Resend HTTPS API.
 * Never logs raw reset tokens, reset links, passwords, API keys, or full email bodies.
 */
async function sendPasswordResetEmail({
  to,
  resetBaseUrl,
  rawToken,
  expiresInMinutes = env.passwordResetTtlMinutes || 30,
  isAdmin = false,
}) {
  const resetUrl = buildResetUrl(resetBaseUrl, rawToken);
  if (!resetUrl) {
    console.warn(
      `[WARN] Password reset email skipped: ${isAdmin ? 'ADMIN_URL' : 'CLIENT_URL'} is not configured with a valid HTTP(S) URL.`
    );
    return { sent: false, skipped: true, reason: 'invalid_base_url' };
  }

  const senderName = sanitizeHeaderValue(env.email && env.email.fromName) || 'Food Delivery';
  const { subject, text, html } = buildPasswordResetTemplate({
    senderName,
    resetUrl,
    expiresInMinutes,
    isAdmin,
  });

  return deliverEmail({ to, subject, text, html });
}

async function sendPasswordChangedConfirmationEmail({ to, isAdmin = false }) {
  const senderName = sanitizeHeaderValue(env.email && env.email.fromName) || 'Food Delivery';
  const { subject, text, html } = buildPasswordChangedTemplate({
    senderName,
    isAdmin,
  });

  return deliverEmail({ to, subject, text, html });
}

async function sendTestEmail(to) {
  const senderName = sanitizeHeaderValue(env.email && env.email.fromName) || 'Food Delivery';
  const safeName = escapeHtml(senderName);
  const subject = `${senderName} email configuration test`;
  const text = `This is a test email from ${senderName} confirming your transactional email setup is working.`;
  const html = `<p>This is a test email from <strong>${safeName}</strong> confirming your transactional email setup is working.</p>`;

  return deliverEmail({ to, subject, text, html });
}

module.exports = {
  BREVO_API_URL,
  RESEND_API_URL,
  EMAIL_REQUEST_TIMEOUT_MS,
  getEmailProvider,
  isEmailConfigured,
  buildResetUrl,
  escapeHtml,
  sendPasswordResetEmail,
  sendPasswordChangedConfirmationEmail,
  sendTestEmail,
};
