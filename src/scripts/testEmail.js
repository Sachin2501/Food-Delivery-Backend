const { env } = require('../config/env');
const { getEmailProvider, sendTestEmail } = require('../utils/email');

async function run() {
  const provider = getEmailProvider();
  const recipient = env.email.testTo;

  if (!recipient) {
    console.error(
      '[email:test] Missing TEST_EMAIL_TO environment variable. Set TEST_EMAIL_TO and try again.'
    );
    process.exit(1);
  }

  console.log(`[email:test] Sending test email via provider "${provider}"...`);

  const result = await sendTestEmail(recipient);

  if (result.skipped) {
    console.error(
      `[email:test] Skipped (${result.reason || 'configuration incomplete'}). Check EMAIL_PROVIDER, EMAIL_API_KEY, and EMAIL_FROM.`
    );
    process.exit(1);
  }

  console.log(
    `[email:test] Success! Test email accepted by ${result.provider} (HTTP ${result.status}).`
  );
  process.exit(0);
}

run().catch((err) => {
  const parts = ['[email:test] Failed:'];
  if (err.statusCode) parts.push(`HTTP ${err.statusCode}`);
  if (err.providerCode) parts.push(`code=${err.providerCode}`);
  if (err.providerMessage) {
    parts.push(`message=${err.providerMessage}`);
  } else if (err.message) {
    parts.push(err.message);
  }
  console.error(parts.join(' '));
  process.exit(1);
});
