import type { PageManagerInternal } from '../../api-page/index.ts';
import type { URLDocument } from '../../common/index.ts';

export interface BrowserSpanProcessorArgs {
  urlDocument?: URLDocument;
  pageManager?: PageManagerInternal;
}
