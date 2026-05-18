const fs = require('fs');
const path = require('path');

const REQUIRED_ENV = [
  {
    name: 'EXPO_PUBLIC_SUPABASE_URL',
    description: 'Supabase project URL used by the mobile app.',
  },
  {
    name: 'EXPO_PUBLIC_SUPABASE_ANON_KEY',
    description: 'Supabase anon key used by the mobile app.',
  },
];

const OPTIONAL_ENV = [
  {
    name: 'EXPO_PUBLIC_REVENUECAT_KEY',
    description: 'RevenueCat public SDK key for subscriptions.',
  },
  {
    name: 'EXPO_PUBLIC_SENTRY_DSN',
    description: 'Future/optional crash monitoring DSN.',
  },
  {
    name: 'EXPO_PUBLIC_POSTHOG_API_KEY',
    description: 'Future/optional product analytics key.',
  },
  {
    name: 'EXPO_PUBLIC_NOTIFICATION_PROJECT_ID',
    description: 'Future/optional notification backend identifier.',
  },
];

function readDotEnvFile(filePath = path.join(process.cwd(), '.env')) {
  if (!fs.existsSync(filePath)) {
    return {};
  }

  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const parsed = {};

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const separator = trimmed.indexOf('=');
    if (separator === -1) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    const value = trimmed
      .slice(separator + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    parsed[key] = value;
  }

  return parsed;
}

function getDefaultEnv() {
  return {
    ...readDotEnvFile(),
    ...process.env,
  };
}

function hasValue(name, env = process.env) {
  return typeof env[name] === 'string' && env[name].trim().length > 0;
}

function validateEnv({
  required = REQUIRED_ENV,
  optional = OPTIONAL_ENV,
  env = getDefaultEnv(),
} = {}) {
  const missingRequired = required.filter((item) => !hasValue(item.name, env));
  const missingOptional = optional.filter((item) => !hasValue(item.name, env));

  return {
    ok: missingRequired.length === 0,
    missingRequired,
    missingOptional,
  };
}

function printEnvReport(result) {
  console.log('DROME environment audit');
  console.log('-----------------------');

  if (result.ok) {
    console.log('Required variables: OK');
  } else {
    console.log('Missing required variables:');
    for (const item of result.missingRequired) {
      console.log(`- ${item.name}: ${item.description}`);
    }
  }

  if (result.missingOptional.length > 0) {
    console.log('');
    console.log('Missing optional variables:');
    for (const item of result.missingOptional) {
      console.log(`- ${item.name}: ${item.description}`);
    }
  }

  console.log('');
  console.log('No secret values were printed.');
}

if (require.main === module) {
  const result = validateEnv();
  printEnvReport(result);

  if (!result.ok) {
    process.exitCode = 1;
  }
}

module.exports = {
  REQUIRED_ENV,
  OPTIONAL_ENV,
  readDotEnvFile,
  getDefaultEnv,
  hasValue,
  validateEnv,
  printEnvReport,
};
