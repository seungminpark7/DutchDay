import type { RoomView } from '../../../lib/api-types';
import type { SheetForm } from '../../../lib/expense-form';
import { NO_PAYERS } from '../../../lib/payers';
import { hostId, memberName, poolOf } from '../../../lib/room-view';
import type { PoolChoice } from '../../components/PayerPicker';

/** 결제자 고르기의 '회비' 칩. 모아둔 회비가 없는 방이면 undefined. */
export function poolChoice(
  view: RoomView,
  form: SheetForm,
  change: (patch: Partial<SheetForm>) => void,
): PoolChoice | undefined {
  if (!form.fromPool && poolOf(view).deposited <= 0) return undefined;
  const payerId = hostId(view.members);
  return {
    selected: form.fromPool,
    note: `${form.refund ? '회비로 돌려받아요' : '회비에서 냈어요'}. 결제자는 총무(${memberName(view.members, payerId)})로 기록돼요.`,
    // 회비는 총무가 맡고 있으므로 결제자를 총무로 둔다.
    onSelect: () => change({ fromPool: true, payerId, ...NO_PAYERS }),
  };
}
