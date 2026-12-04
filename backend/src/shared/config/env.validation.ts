import { Logger } from '@nestjs/common';

const logger = new Logger('ConfigValidation');

const REQUIRED_VARS = ['DATABASE_URL', 'JWT_SECRET'];

export function validateEnv(config: Record<string, unknown>) {
  const missing = REQUIRED_VARS.filter((key) => {
    const value = config[key];
    return value === undefined || value === null || String(value).trim() === '';
  });

  if (missing.length > 0) {
    const message = `Missing required environment variables: ${missing.join(', ')}`;
    logger.error(message);
    throw new Error(message);
  }

  if (!config['JWT_EXPIRES_IN']) {
    logger.warn('JWT_EXPIRES_IN is not set. Falling back to default 1d expiry.');
    config['JWT_EXPIRES_IN'] = '1d';
  }

  if (!config['OPENAI_API_KEY']) {
    logger.warn('OPENAI_API_KEY is not set. AI endpoints (/visits/transcribe, /whatsapp/templates/generate) will be disabled.');
  }

  if (!config['OPENAI_TRANSCRIBE_MODEL']) {
    // Default model for audio transcription
    config['OPENAI_TRANSCRIBE_MODEL'] = 'gpt-4o-transcribe';
  }

  if (!config['OPENAI_TEMPLATE_MODEL']) {
    // Default model for WhatsApp template generation
    config['OPENAI_TEMPLATE_MODEL'] = 'gpt-5-mini';
  }

  if (!config['TOKEN_ENCRYPTION_KEY']) {
    logger.warn('TOKEN_ENCRYPTION_KEY is not set. Google Calendar linking and per-doctor WhatsApp tokens are disabled until it is set (openssl rand -base64 32).');
  }

  // Google Calendar (optional)
  const hasGoogle = config['GCAL_CLIENT_ID'] && config['GCAL_CLIENT_SECRET'] && config['GCAL_REDIRECT_URI'];
  if (!hasGoogle) {
    logger.warn('Google Calendar is not configured. Set GCAL_CLIENT_ID, GCAL_CLIENT_SECRET, and GCAL_REDIRECT_URI to enable calendar sync.');
  } else {
    const redirectUri = String(config['GCAL_REDIRECT_URI']);
    if (redirectUri.includes('localhost')) {
      logger.warn(`GCAL_REDIRECT_URI is set to a localhost URL (${redirectUri}). This will not work in production — update it to match your deployed frontend URL.`);
    }
    logger.log(`Google Calendar configured. Redirect URI: ${redirectUri}`);
  }

  // WhatsApp Cloud (optional)
  const hasWhatsAppToken = !!config['WHATSAPP_TOKEN'];
  const hasWhatsAppPhoneId = !!config['WHATSAPP_PHONE_NUMBER_ID'];
  if (!hasWhatsAppToken || !hasWhatsAppPhoneId) {
    logger.warn(
      'WhatsApp Cloud is not configured. Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID to enable outbound WhatsApp.',
    );
  }

  if (!config['GITHUB_ISSUES_TOKEN']) {
    logger.warn(
      'GitHub issue reporting is not configured. Set GITHUB_ISSUES_TOKEN (Issues and Contents write access) to enable "Report a problem"; GITHUB_ISSUES_REPO, GITHUB_CODE_REPO, GITHUB_ISSUES_ATTACHMENTS_REPO and GITHUB_ISSUES_ATTACHMENTS_BRANCH are optional.',
    );
  }

  return config;
}

