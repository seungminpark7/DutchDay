/**
 * 정산 전에 오간 돈 기록: 모아둔 회비, 미리 보낸 돈. 총무가 적으면 바로 반영되고, 참여자가 적으면
 * 총무가 확인한 뒤 반영된다(서버도 같은 규칙으로 막는다).
 */
import { useRef, useState } from 'react';
import { MAX_AMOUNT_KRW, parseAmount } from '../../../lib/amount';
import { ApiError } from '../../../lib/api';
import type { CreateTransferBody } from '../../../lib/api-types';
import { createToken } from '../../../lib/ids';
import { hostTitle, withHonorific } from '../../../lib/names';
import { activeMembers, hostId, memberName } from '../../../lib/room-view';
import { AmountInput } from '../../components/AmountInput';
import { Sheet } from '../../components/Sheet';
import { Button, Chip, ErrorText, Segmented, SelectInput, Won } from '../../components/ui';
import { api } from '../../services';
import type { RoomSession } from './session';
import { writeMessage } from './useRoom';

interface Job {
  readonly opId: string;
  readonly body: CreateTransferBody;
}

export function RecordSheet({
  session: { roomId, view, keys, isHost, me, refresh },
  onClose,
  onNotice,
}: {
  session: RoomSession;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const members = activeMembers(view.members);
  const host = hostId(members);
  const [type, setType] = useState<'pool_deposit' | 'advance'>('pool_deposit');
  const [amount, setAmount] = useState('');
  /** 회비를 낸 사람. 총무는 여러 명을 한 번에 적는다. */
  const [payers, setPayers] = useState<readonly string[]>(() =>
    isHost ? members.map((member) => member.member_id) : [me || host],
  );
  const [from, setFrom] = useState(
    () => members.find((m) => m.member_id !== host)?.member_id ?? '',
  );
  const [to, setTo] = useState(host);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 아직 보내지 못한 기록. 끊겨도 같은 요청으로 이어서 보낸다. */
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const running = useRef(false);
  const sender = isHost ? from : me;

  const build = (): Job[] | string => {
    const value = parseAmount(amount) ?? 0;
    if (value <= 0 || value > MAX_AMOUNT_KRW) return '금액을 입력해 주세요.';
    const pairs =
      type === 'pool_deposit' ? payers.map((id) => [id, host] as const) : [[sender, to] as const];
    if (pairs.length === 0) return '회비를 낸 사람을 골라 주세요.';
    if (type === 'advance' && (from === '' || sender === to)) {
      return '보낸 사람과 받은 사람을 다르게 골라 주세요.';
    }
    return pairs.map(([from_member_id, to_member_id]) => ({
      opId: createToken(),
      body: {
        transfer_id: createToken(),
        from_member_id,
        to_member_id,
        amount_krw: value,
        transfer_type: type,
        status: isHost ? 'confirmed' : 'pending',
      },
    }));
  };

  const submit = async (): Promise<void> => {
    if (running.current) return;
    const built = jobs.length > 0 ? jobs : build();
    if (typeof built === 'string') return setError(built);
    running.current = true;
    setBusy(true);
    setError(null);
    let left: readonly Job[] = built;
    setJobs(left);
    try {
      let revision = (await refresh())?.room.revision ?? view.room.revision;
      for (let job = left[0]; job; job = left[0]) {
        try {
          const result = await api.createTransfer(
            roomId,
            keys,
            { opId: job.opId, revision },
            job.body,
          );
          revision = result.revision;
        } catch (caught) {
          // 응답만 잃고 이미 저장된 기록이다.
          if (!(caught instanceof ApiError && caught.code === 'ID_TAKEN')) throw caught;
        }
        left = left.slice(1);
        setJobs(left);
      }
      await refresh();
      onNotice(isHost ? '기록했어요.' : '기록했어요. 총무가 확인하면 반영돼요.');
      onClose();
    } catch (caught) {
      const conflict = caught instanceof ApiError && caught.code === 'REVISION_CONFLICT';
      if (conflict) {
        // 기준 revision 이 바뀌면 다른 요청이다. ID 는 그대로 두어 두 번 저장되지 않게 한다.
        setJobs(left.map((job) => ({ ...job, opId: createToken() })));
      }
      await refresh();
      setError(writeMessage(caught));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const pending = jobs.length > 0;
  const total = (parseAmount(amount) ?? 0) * payers.length;

  if (!isHost && me === '') {
    return (
      <Sheet title="회비 · 미리 보낸 돈" onClose={onClose}>
        <p role="alert">먼저 설정에서 내 이름을 골라 주세요.</p>
      </Sheet>
    );
  }

  return (
    <Sheet
      title="회비 · 미리 보낸 돈"
      onClose={onClose}
      footer={
        <>
          <ErrorText>{error}</ErrorText>
          <Button variant="primary" disabled={busy} onClick={() => void submit()}>
            {busy ? '기록 중…' : pending ? `남은 ${jobs.length}건 이어서 기록` : '기록하기'}
          </Button>
        </>
      }
    >
      <fieldset disabled={busy || pending} className="flex min-w-0 flex-col gap-3">
        <Segmented
          label="어떤 돈인가요?"
          value={type}
          options={[
            { value: 'pool_deposit', label: '모아둔 회비' },
            { value: 'advance', label: '미리 보낸 돈' },
          ]}
          onChange={(value) => {
            setError(null);
            setType(value);
          }}
        />
        <p className="text-sm text-sub">
          {type === 'pool_deposit'
            ? `여행 전에 ${hostTitle(memberName(members, host))}에게 맡긴 돈이에요. 쓰고 남은 회비는 정산할 때 돌려받아요.`
            : '정산하기 전에 따로 보낸 돈이에요. 정산할 때 그만큼 빼 드려요.'}
        </p>
        <AmountInput
          large
          label={type === 'pool_deposit' && isHost ? '한 사람이 낸 금액' : '금액'}
          value={amount}
          onChange={(value) => {
            setError(null);
            setAmount(value);
          }}
          onEnter={() => void submit()}
        />
        {type === 'pool_deposit' && isHost && (
          <div role="group" aria-label="회비를 낸 사람" className="flex flex-col gap-2">
            <span className="text-sm font-semibold text-sub">
              회비를 낸 사람 {payers.length}명
              {total > 0 && (
                <>
                  {' '}
                  · 모두 <Won amount={total} />
                </>
              )}
            </span>
            <div className="flex flex-wrap gap-2">
              {members.map(({ member_id: id, name }) => (
                <Chip
                  key={id}
                  selected={payers.includes(id)}
                  onClick={() =>
                    setPayers(
                      payers.includes(id) ? payers.filter((item) => item !== id) : [...payers, id],
                    )
                  }
                >
                  {name}
                </Chip>
              ))}
            </div>
          </div>
        )}
        {type === 'advance' && (
          <div className="flex gap-2">
            {isHost && (
              <SelectInput
                label="보낸 사람"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
              >
                {members.map((member) => (
                  <option key={member.member_id} value={member.member_id}>
                    {member.name}
                  </option>
                ))}
              </SelectInput>
            )}
            <SelectInput
              label="받은 사람"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            >
              {members.map((member) => (
                <option key={member.member_id} value={member.member_id}>
                  {member.name}
                </option>
              ))}
            </SelectInput>
          </div>
        )}
        {!isHost && (
          <p className="text-sm text-sub">
            {withHonorific(memberName(members, me))}이 보낸 것으로 적고, 총무가 확인하면 반영돼요.
          </p>
        )}
      </fieldset>
    </Sheet>
  );
}
