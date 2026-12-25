// Token shapes follow the matching rules in gitleaks' default config
// (https://github.com/gitleaks/gitleaks/blob/master/config/gitleaks.toml), loosened where a
// partly shown key should still count.
export const SECRETS = {
  'aws-access-key-id': /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/g,
  'github-token': /\b(?:gh[pousr]_[0-9a-zA-Z]{36}|github_pat_\w{82})/g,
  'anthropic-api-key': /\bsk-ant-[a-z]+\d{2}-[\w-]{80,}/g,
  'openai-api-key': /\bsk-(?:(?:proj|svcacct|admin)-[\w-]{58,}|[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})/g,
  'slack-token': /\bxox[bpe]-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*/g,
  'google-api-key': /\bAIza[\w-]{35}(?![\w-])/g,
  'stripe-key': /\b[sr]k_(?:test|live|prod)_[a-zA-Z0-9]{10,99}\b/g,
  'npm-token': /\bnpm_[a-zA-Z0-9]{36}\b/g,
  'private-key': /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[^-]{64,}/g,
};

/** Mask known secrets, so a report never repeats the leak it is reporting. */
export function redact(text) {
  for (const [name, re] of Object.entries(SECRETS)) text = text.replace(re, `[${name}]`);
  return text;
}

/** One safe, short line for a terminal or CI log. */
export function excerpt(text, max = 120) {
  const flat = redact(text).replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}
