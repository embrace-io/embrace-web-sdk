import type { VisibilityStateDocument } from '../../../common/index.ts';

export interface ActivityListenersArgs {
  target: EventTarget;
  visibilityDoc: VisibilityStateDocument;
  activityEvents: ReadonlyArray<string>;
  onActivity: (event: Event) => void;
  onVisibilityChange: (event: Event) => void;
  // Omitted when session parts ignore window focus.
  onFocus?: (event: Event) => void;
  onBlur?: (event: Event) => void;
}

export const addActivityListeners = ({
  target,
  visibilityDoc,
  activityEvents,
  onActivity,
  onVisibilityChange,
  onFocus,
  onBlur,
}: ActivityListenersArgs): void => {
  for (const event of activityEvents) {
    target.addEventListener(event, onActivity);
  }
  // Tab visibility flips (switch tabs, minimize, OS app switch).
  visibilityDoc.addEventListener?.('visibilitychange', onVisibilityChange);
  // Window focus changes (alt-tab, click into DevTools, multi-monitor).
  if (onFocus) {
    target.addEventListener('focus', onFocus);
  }
  if (onBlur) {
    target.addEventListener('blur', onBlur);
  }
};

export const removeActivityListeners = ({
  target,
  visibilityDoc,
  activityEvents,
  onActivity,
  onVisibilityChange,
  onFocus,
  onBlur,
}: ActivityListenersArgs): void => {
  for (const event of activityEvents) {
    target.removeEventListener(event, onActivity);
  }
  visibilityDoc.removeEventListener?.('visibilitychange', onVisibilityChange);
  if (onFocus) {
    target.removeEventListener('focus', onFocus);
  }
  if (onBlur) {
    target.removeEventListener('blur', onBlur);
  }
};
