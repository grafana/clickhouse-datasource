import { config } from '@grafana/runtime';
import { OpenFeature } from '@openfeature/web-sdk';

// Mirrors GRAFANA_CORE_OPEN_FEATURE_DOMAIN from @grafana/runtime/internal, which
// isn't exposed to external plugins via the published exports map.
const GRAFANA_CORE_OPEN_FEATURE_DOMAIN = 'internal-grafana-core';

export const NATURAL_LANGUAGE_SQL_FLAG = 'grafana-clickhouse-datasource.natural-language-sql';

/**
 * Reads a flag from Grafana's OpenFeature provider. The `[feature_toggles]` value is the default, so the
 * ini toggle still works on Grafana versions before 12.3, which register no provider.
 */
export const isFeatureEnabled = (flag: string): boolean => {
  const legacyToggle = Boolean((config.featureToggles as Record<string, boolean | undefined> | undefined)?.[flag]);
  return OpenFeature.getClient(GRAFANA_CORE_OPEN_FEATURE_DOMAIN).getBooleanValue(flag, legacyToggle);
};
