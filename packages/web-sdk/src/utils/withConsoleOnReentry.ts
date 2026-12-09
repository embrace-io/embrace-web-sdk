import type { DiagLogFunction, DiagLogger } from '@opentelemetry/api';
import { DiagConsoleLogger } from '@opentelemetry/api';

// Installed as the global logger, a logger that writes back to the global diag, such as one from
// diag.createComponentLogger(), would call itself until the stack overflows. Its nested call goes to the console.
export const withConsoleOnReentry = (logger: DiagLogger): DiagLogger => {
  const consoleLogger = new DiagConsoleLogger();
  let logging = false;
  const forward =
    (level: keyof DiagLogger): DiagLogFunction =>
    (message, ...args) => {
      if (logging) {
        consoleLogger[level](message, ...args);
        return;
      }
      logging = true;
      try {
        logger[level](message, ...args);
      } finally {
        logging = false;
      }
    };
  return {
    error: forward('error'),
    warn: forward('warn'),
    info: forward('info'),
    debug: forward('debug'),
    verbose: forward('verbose'),
  };
};
