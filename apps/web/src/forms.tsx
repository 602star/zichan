/**
 * Entity form specs — re-exported by business domain.
 * Keep this barrel so existing imports from './forms.js' remain unchanged.
 */
export type {
  AttachmentDraft,
  TransactionFormValue,
  GameRecordFormValue,
  FixedAssetFormValue,
  FixedCashflowFormFields,
  FixedAssetEventFormValue,
  FixedAssetConsumableFormValue,
} from './forms/shared.js';
export * from './forms/master.js';
export * from './forms/transactions.js';
export * from './forms/game.js';
export * from './forms/fixed.js';
