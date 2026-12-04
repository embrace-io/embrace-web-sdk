import type { PageManagerInternal } from '../../api-page/index.ts';
import type {
  URLDocument,
  VisibilityStateDocument,
} from '../../common/index.ts';

export type EmbraceLogRecordProcessorArgs = {
  urlDocument?: URLDocument;
  pageManager?: PageManagerInternal;
  visibilityDocument?: VisibilityStateDocument;
};
