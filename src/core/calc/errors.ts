/** 도메인 에러 코드. 의미와 검사 순서는 docs/RULES.md §8. */
export type CalcErrorCode =
  | 'MEMBER_ID_INVALID'
  | 'MEMBER_DUPLICATED'
  | 'HOST_MISSING'
  | 'HOST_DUPLICATED'
  | 'MEMBER_NOT_FOUND'
  | 'AMOUNT_INVALID'
  | 'TOTAL_OVERFLOW'
  | 'SPLIT_METHOD_INVALID'
  | 'SPLIT_EMPTY'
  | 'SPLIT_MEMBER_DUPLICATED'
  | 'SPLIT_SHARE_INVALID'
  | 'SPLIT_SUM_MISMATCH'
  | 'SPLIT_DEDUCTION_INVALID'
  | 'SPLIT_DEDUCTION_MEMBER_INVALID'
  | 'SPLIT_DEDUCTION_EXCEEDED'
  | 'SPLIT_WEIGHT_INVALID'
  | 'SPLIT_WEIGHT_SUM_ZERO'
  | 'TRANSFER_TYPE_INVALID'
  | 'TRANSFER_STATUS_INVALID'
  | 'TRANSFER_SELF'
  | 'ROUNDING_UNIT_INVALID'
  | 'ROUNDING_MODE_INVALID'
  | 'PLAN_MODE_INVALID'
  | 'BALANCE_INVALID'
  | 'BALANCE_NOT_ZERO_SUM'
  | 'FX_AMOUNT_INVALID'
  | 'FX_MINOR_DIGITS_INVALID'
  | 'FX_RATE_INVALID'
  | 'FX_RESULT_OUT_OF_RANGE';

export class CalcError extends Error {
  readonly code: CalcErrorCode;

  constructor(code: CalcErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CalcError';
    this.code = code;
  }
}
