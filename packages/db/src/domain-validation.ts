/**
 * Domain validation rules split by concern under `./validation/`.
 * Re-exported here so existing imports remain stable.
 */
export {
  normalizeDomainEntity,
  syncAggregateApplyPriority,
  type DomainValidationIssue,
} from './validation/helpers.js';
export {
  validateAssetMutationSnapshot,
  validateCategoryHierarchySnapshot,
  validateEntityWrite,
} from './validation/entities.js';
export { validateEntityDelete } from './validation/references.js';
export {
  aggregateValidationKeys,
  validateAggregateMutation,
  validateTransactionAggregateSnapshot,
  validateConversionAggregateSnapshot,
  validateReconciliationAggregateSnapshot,
  validateStoredReconciliationAggregate,
  type TransactionAggregateSnapshot,
} from './validation/aggregates.js';
