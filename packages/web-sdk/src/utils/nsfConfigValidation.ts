import type { DiagLogger } from '@opentelemetry/api';
import type { SDKFeaturesManager } from '../managers/index.ts';
import type { SDKInitConfig } from '../sdk/index.ts';

type ValidateConfigArgs = {
  featureManager: SDKFeaturesManager;
  diag: DiagLogger;
} & Pick<
  SDKInitConfig,
  'propagator' | 'registerGlobally' | 'defaultInstrumentationConfig'
>;

export const nsfConfigValidation = ({
  diag,
  featureManager,
  registerGlobally,
  propagator,
  defaultInstrumentationConfig,
}: ValidateConfigArgs) => {
  if (!featureManager.isNetworkSpanForwardingEnabled()) {
    return false;
  }

  const warnings = [];

  if (!registerGlobally) {
    warnings.push(
      'Network span forwarding cannot be used when `registerGlobally` is set to false. Turning off network span forwarding.',
    );
  }

  if (propagator) {
    warnings.push(
      'Network span forwarding cannot be used alongside a custom `propagator`. Turning off network span forwarding.',
    );
  }

  if (
    defaultInstrumentationConfig?.['@opentelemetry/instrumentation-fetch']
      ?.enabled === false &&
    defaultInstrumentationConfig[
      '@opentelemetry/instrumentation-xml-http-request'
    ]?.enabled === false
  ) {
    warnings.push(
      "Network span forwarding cannot be used when both '@opentelemetry/instrumentation-xml-http-request' and " +
        "'@opentelemetry/instrumentation-fetch' are turned off. Turning off network span forwarding.",
    );
  }

  warnings.forEach((warning) => {
    diag.warn(warning);
  });

  return warnings.length === 0;
};
