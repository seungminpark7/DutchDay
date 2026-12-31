/** 지출 폼에서 검증에 걸린 입력 칸의 이름. 화면은 data-field 가 같은 칸으로 초점을 옮긴다. */
export type FieldName =
  | 'amount'
  | 'title'
  | 'roundLabel'
  | 'memo'
  | 'date'
  | 'foreign'
  | 'rate'
  | 'billed'
  | `payer:${string}`
  | `exact:${string}`
  | `deduction:${string}`;

export interface FieldProblem {
  readonly ok: false;
  readonly message: string;
  /** 고칠 입력 칸. 사람 고르기처럼 적는 칸이 없으면 비운다. */
  readonly at?: FieldName | undefined;
}

export const fieldProblem = (message: string, at?: FieldName): FieldProblem => ({
  ok: false,
  message,
  ...(at && { at }),
});

/** 비어 있는 첫 칸. 모두 채웠는데 합계가 다르면 마지막 칸이다. */
export const emptyOrLast = <T>(items: readonly T[], empty: (item: T) => boolean): T | undefined =>
  items.find(empty) ?? items.at(-1);
