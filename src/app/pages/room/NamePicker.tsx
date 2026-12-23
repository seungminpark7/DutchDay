import type { RoomMember } from '../../../lib/api-types';
import { Sheet } from '../../components/Sheet';
import { Button, Chip } from '../../components/ui';

/**
 * 자기 이름을 고른다. 고르면 지출 입력의 기본 결제자가 된다.
 * 초대 링크로 들어온 사람에게는 총무를 보이지 않는다. 총무는 총무 링크로 들어온다.
 */
export function NamePicker({
  members,
  isHost,
  selected,
  onPick,
  onSkip,
}: {
  members: readonly RoomMember[];
  isHost: boolean;
  selected: string;
  onPick: (memberId: string) => void;
  onSkip: () => void;
}) {
  const choices = isHost ? members : members.filter((member) => !member.is_host);
  return (
    <Sheet title="내 이름을 골라 주세요" onClose={onSkip}>
      <p className="text-sm text-sub">
        지출을 적을 때 결제한 사람이 나로 골라지고, 내 몫을 먼저 보여 드려요.
      </p>
      <div className="flex flex-wrap gap-2">
        {choices.map((member) => (
          <Chip
            key={member.member_id}
            selected={member.member_id === selected}
            onClick={() => onPick(member.member_id)}
          >
            {member.name}
          </Chip>
        ))}
      </div>
      {choices.length === 0 && (
        <p className="font-semibold">
          고를 수 있는 이름이 없어요. 총무에게 이름을 추가해 달라고 해 주세요.
        </p>
      )}
      {!isHost && (
        <p className="text-sm text-sub">
          총무라면 로그인하거나 보관해 둔 총무 링크로 들어와 주세요.
        </p>
      )}
      <Button variant="plain" onClick={onSkip}>
        건너뛰기
      </Button>
    </Sheet>
  );
}
