import type { RoomMember } from '../../../lib/api-types';
import { Sheet } from '../../components/Sheet';
import { Button, Chip } from '../../components/ui';

/** 초대받은 사람이 자기 이름을 고른다. 고르면 지출 입력의 기본 결제자가 된다. */
export function NamePicker({
  members,
  selected,
  onPick,
  onSkip,
}: {
  members: readonly RoomMember[];
  selected: string;
  onPick: (memberId: string) => void;
  onSkip: () => void;
}) {
  return (
    <Sheet title="내 이름을 골라 주세요" onClose={onSkip}>
      <p className="text-sm text-sub">
        지출을 적을 때 결제한 사람이 나로 골라지고, 내 몫을 먼저 보여 드려요.
      </p>
      <div className="flex flex-wrap gap-2">
        {members.map((member) => (
          <Chip
            key={member.member_id}
            selected={member.member_id === selected}
            onClick={() => onPick(member.member_id)}
          >
            {member.name}
          </Chip>
        ))}
      </div>
      <Button variant="plain" onClick={onSkip}>
        건너뛰기
      </Button>
    </Sheet>
  );
}
