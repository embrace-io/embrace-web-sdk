import type { TimeoutRef } from '../../../utils/index.ts';
import { EmbraceInstrumentationBase } from '../../EmbraceInstrumentationBase/index.ts';
import type { EmptyRootInstrumentationArgs } from './types.ts';

/*
  EmptyRootInstrumentation observes changes to what is considered the root node of the application and emits a span
  event on the session part span if it ever finds it empty.
 */
export class EmptyRootInstrumentation extends EmbraceInstrumentationBase {
  private _observer: MutationObserver | null = null;
  private readonly _emptyCheckDelayMs: number;
  private readonly _rootNode: Node | null;
  private readonly _pendingEmptyChecks = new Set<TimeoutRef>();

  public constructor({
    rootNode,
    emptyCheckDelayMs = 500,
  }: EmptyRootInstrumentationArgs) {
    super({
      instrumentationName: 'EmptyRootInstrumentation',
      instrumentationVersion: '1.0.0',
    });

    this._rootNode = rootNode;
    this._emptyCheckDelayMs = emptyCheckDelayMs;
  }

  protected override _init(): void {
    if (!this._rootNode) {
      throw new Error(
        'rootNode is missing or null: pass an element that exists when initSDK runs',
      );
    }
  }

  protected override _onDisable(): void {
    this._observer?.disconnect();
    this._observer = null;
    for (const timeoutId of this._pendingEmptyChecks) {
      clearTimeout(timeoutId);
    }
    this._pendingEmptyChecks.clear();
  }

  protected override _onEnable(): void {
    // Only narrows types: _init() throws without a root node.
    if (!this._rootNode) {
      return;
    }
    this._observer = new MutationObserver((mutationList: MutationRecord[]) => {
      this._observerCallback(mutationList);
    });
    this._observer.observe(this._rootNode, { childList: true });
  }

  protected _observerCallback(mutationList: MutationRecord[]): void {
    let removedNodesFromRoot = false;
    let addedNodesToRoot = false;

    for (const mutation of mutationList) {
      if (mutation.target === this._rootNode) {
        if (mutation.removedNodes.length > 0) {
          removedNodesFromRoot = true;
        }

        if (mutation.addedNodes.length > 0) {
          addedNodesToRoot = true;
        }
      }
    }

    if (removedNodesFromRoot && !addedNodesToRoot) {
      this._diag.debug(
        'root node had child nodes removed without new ones being added, ' +
          `checking if it's empty in ${this._emptyCheckDelayMs}ms`,
      );

      const timeoutId = setTimeout(() => {
        this._pendingEmptyChecks.delete(timeoutId);
        this._checkForEmptyRootNode();
      }, this._emptyCheckDelayMs);
      this._pendingEmptyChecks.add(timeoutId);
    }
  }

  protected _checkForEmptyRootNode(): void {
    if (this._rootNode?.childNodes.length === 0) {
      this._diag.debug('root node was found to be empty');

      const currentSessionPartSpan =
        this.userSessionManager.getSessionPartSpan();
      if (currentSessionPartSpan) {
        currentSessionPartSpan.addEvent('empty-root-node', {
          'emb.type': 'ux.empty_root_node',
        });
      } else {
        this._diag.debug('no active session found to emit event on');
      }
    }
  }
}
