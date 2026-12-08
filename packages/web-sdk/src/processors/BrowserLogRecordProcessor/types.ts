import type { PageManagerInternal } from '../../api-page/index.ts';
import type { URLDocument } from '../../common/index.ts';

export interface BrowserLogRecordProcessorArgs {
  urlDocument?: URLDocument;
  pageManager?: PageManagerInternal;
}
