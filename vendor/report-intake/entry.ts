// The only parts of the reporter noet uses. Built by scripts/vendor-report.sh.
import { createReporter } from './src/index';
(window as unknown as { NoetReportKit: unknown }).NoetReportKit = { createReporter };
