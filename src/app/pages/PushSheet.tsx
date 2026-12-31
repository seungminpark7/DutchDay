/** 홈의 알림 버튼과 모달. 전체 켜고 끄거나, 쓸 수 없는 환경이면 해결 방법을 알린다. */
import { Bell, BellOff, BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Sheet } from '../components/Sheet';
import { Button, ErrorText, PRESS } from '../components/ui';
import { isIos } from '../install';
import { PUSH_BLOCKED, pushPermission } from '../push';
import type { Bell as RoomBell, PushChange, PushPermission, PushTarget } from '../push';
import type { RoomAlerts } from '../push-hooks';
import { install, push } from '../services';
import { showToast } from '../toasts';

/** 이 브라우저에서는 켤 수 없어 안내만 할 수 있다. */
export const pushUnavailable = (permission: PushPermission): boolean =>
  permission === 'blocked' || permission === 'unsupported';

/** 버튼에 쓰는 말. 'allowed' 는 켠 방이 있는지에 따라 켜짐과 꺼짐으로 나눈다. */
function stateWord({ permission, bells }: RoomAlerts): string {
  if (permission === 'unsupported') return '미지원';
  if (permission === 'blocked') return '차단됨';
  if (permission === 'ask') return '미설정';
  return [...bells.values()].some((bell) => bell.on) ? '켜짐' : '꺼짐';
}

export function PushButton({ alerts, onClick }: { alerts: RoomAlerts; onClick: () => void }) {
  const word = stateWord(alerts);
  const active = word === '켜짐';
  const Icon = active ? BellRing : pushUnavailable(alerts.permission) ? BellOff : Bell;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`알림 설정, ${word}`}
      className={`flex min-h-11 min-w-11 shrink-0 items-center gap-1 text-sm font-semibold ${
        active ? 'text-accent' : 'text-sub'
      }`}
      onClick={onClick}
    >
      <Icon aria-hidden size={20} className="shrink-0" />
      <span className="whitespace-nowrap">{word}</span>
    </button>
  );
}

/** 켤 수 없는 상태에서 사용자가 할 일. */
function guide(permission: 'blocked' | 'unsupported'): readonly string[] {
  const ios = isIos(navigator);
  if (permission === 'blocked') {
    return [
      PUSH_BLOCKED,
      ios
        ? '아이폰 설정 앱 → 알림 → DutchDay에서 허용할 수 있어요.'
        : '주소창의 자물쇠(또는 ⓘ) → 알림에서 바꿔요. 설치한 앱은 휴대폰 설정의 앱 알림에서 바꿔요.',
    ];
  }
  if (ios && install.getState() !== 'hidden') {
    return [
      '아이폰·아이패드는 Safari에서 홈 화면에 추가한 앱으로 열어야 알림을 받을 수 있어요.',
      '공유 버튼(□↑) → ‘홈 화면에 추가’를 누른 뒤, 추가한 앱에서 로그인하거나 총무 링크로 다시 들어와 켜 주세요.',
    ];
  }
  return ios
    ? ['알림은 iOS 16.4부터 받을 수 있어요. 기기를 업데이트해 주세요.']
    : [
        '이 브라우저는 알림을 지원하지 않아요.',
        '카카오톡처럼 앱 안에서 열었다면 Chrome이나 Safari로 열어 주세요.',
      ];
}

/** 켜고 끌 수 있는 방과 지금 상태. 확인하지 못했거나 알림을 쓸 수 없는 방은 뺀다. */
const bulkTargets = ({ rooms, bells }: RoomAlerts): (PushTarget & RoomBell)[] =>
  rooms.flatMap((room) => {
    const bell = bells.get(room.roomId);
    return bell ? [{ ...room, ...bell }] : [];
  });

/** 일괄로 바꾸지 못한 까닭. 다 바꿨으면 null. */
const bulkProblem = ({ failed, message }: PushChange, total: number): string | null =>
  message !== null && failed < total ? `${failed}개 방은 바꾸지 못했어요. ${message}` : message;

const bulkDone = (on: boolean): string =>
  on ? '전체 방 알림을 켰어요.' : '전체 방 알림을 껐어요.';

/**
 * '최근 정산 방' 제목 줄의 버튼. 하나라도 켜져 있으면 모두 끄고, 모두 꺼져 있으면 모두 켠다. 기기의 알림을
 * 아직 허용하지 않았거나 확인하지 못한 방이 있으면 알림 설정 시트가 이어받는다.
 */
export function BulkToggle({ alerts, onGuide }: { alerts: RoomAlerts; onGuide: () => void }) {
  /** 여기서 시작한 작업. 방이 하나씩 바뀌는 동안 버튼의 말이 뒤집히지 않게 한다. */
  const [running, setRunning] = useState<boolean | null>(null);
  const targets = bulkTargets(alerts);
  const on = targets.filter((target) => target.on);
  const next = running ?? on.length === 0;

  const toggle = async (): Promise<void> => {
    const checked = alerts.rooms.every((room) => {
      const status = push.peek(room)?.status;
      return status === 'ready' || status === 'denied';
    });
    const list = next ? targets : on;
    if (alerts.permission !== 'allowed' || list.length === 0 || (next && !checked)) {
      return onGuide();
    }
    setRunning(next);
    try {
      const result = await push.setRooms(list, next);
      if (!result) return;
      if (pushPermission() === 'blocked') return onGuide();
      showToast(bulkProblem(result, list.length) ?? bulkDone(next));
    } finally {
      setRunning(null);
    }
  };

  const Icon = next ? Bell : BellOff;
  const label = next ? '전체 켜기' : '전체 끄기';
  return (
    <button
      type="button"
      aria-label={`${label}, 총무인 방의 알림`}
      aria-busy={running !== null}
      disabled={alerts.working.size > 0}
      className={`flex min-h-11 min-w-11 items-center gap-1 text-sm font-semibold whitespace-nowrap text-sub ${PRESS} ${
        running === null ? '' : 'animate-pulse'
      }`}
      onClick={() => void toggle()}
    >
      <Icon aria-hidden size={18} className="shrink-0" />
      {label}
    </button>
  );
}

function BulkControl({ alerts, onDone }: { alerts: RoomAlerts; onDone: () => void }) {
  const { rooms, working } = alerts;
  const [error, setError] = useState<string | null>(null);
  const targets = bulkTargets(alerts);
  const on = targets.filter((target) => target.on);
  const off = targets.filter((target) => !target.on);
  const statuses = rooms.map((room) => push.peek(room)?.status);
  /** 이 시트에서 시작한 일괄 작업. true 는 켜기, false 는 끄기. */
  const [running, setRunning] = useState<boolean | null>(null);
  const busy = working.size > 0 || running !== null;
  // 방이 하나씩 바뀌는 동안에는 시작할 때의 개수로 그려, 문구와 버튼이 중간에 달라지지 않게 한다.
  const [held, setHeld] = useState({ on: on.length, off: off.length });
  if (!busy && (held.on !== on.length || held.off !== off.length)) {
    setHeld({ on: on.length, off: off.length });
  }
  const count = busy ? held : { on: on.length, off: off.length };
  // 여기서 시작했으면 누른 쪽의 버튼만 남긴다.
  const offerOn = running ?? count.off > 0;
  const offerOff = running === null ? count.on > 0 : !running;
  // 켜고 끈 방은 여기서 다시 확인한다. 60초 안에 확인한 나머지 방은 요청하지 않는다.
  useEffect(() => {
    void push.checkAll(rooms);
  }, [rooms]);

  const change = async (list: readonly PushTarget[], next: boolean): Promise<void> => {
    setError(null);
    setRunning(next);
    try {
      report(await push.setRooms(list, next), list.length, next);
    } finally {
      setRunning(null);
    }
  };

  const report = (result: PushChange | null, total: number, next: boolean): void => {
    if (!result) return;
    // 허용 창에서 차단하면 이 시트가 곧바로 푸는 방법으로 바뀐다.
    if (pushPermission() === 'blocked') return;
    const problem = bulkProblem(result, total);
    if (problem !== null) return setError(problem);
    showToast(bulkDone(next));
    onDone();
  };

  if (statuses.includes('off')) {
    return <p className="text-sm text-sub">지금은 서버에서 알림을 쓸 수 없어요.</p>;
  }
  // 하는 중에는 방마다 다시 확인하므로, 확인 중 안내로 바꾸지 않는다.
  if (!busy && (statuses.includes(undefined) || (statuses.includes('ready') && !targets.length))) {
    return (
      <p role="status" className="text-sm text-sub">
        방을 확인하는 중…
      </p>
    );
  }
  const unchecked = !busy && statuses.includes('unknown');
  return (
    <>
      {(offerOn || offerOff) && (
        <>
          <p className="font-semibold">
            {!offerOff
              ? '전체 방 알림을 켤까요?'
              : !offerOn
                ? '전체 방 알림을 끌까요?'
                : `${count.on + count.off}개 방 중 ${count.on}개 방의 알림이 켜져 있어요.`}
          </p>
          <p className="text-sm text-sub">
            총무인 방에 승인 요청이나 확인할 송금이 생기면 알려 드려요. 이름, 금액, 계좌는 알림에
            나오지 않아요.
          </p>
          {offerOn && (
            <Button variant="primary" disabled={busy} onClick={() => void change(off, true)}>
              전체 켜기
            </Button>
          )}
          {offerOff && (
            <Button disabled={busy} onClick={() => void change(on, false)}>
              전체 끄기
            </Button>
          )}
        </>
      )}
      {busy && (
        <p role="status" className="text-sm text-sub">
          {running === null
            ? '바꾸는 중…'
            : running
              ? '전체 방 알림을 켜는 중…'
              : '전체 방 알림을 끄는 중…'}
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      {unchecked && (
        <>
          <p className="text-sm text-sub">확인하지 못한 방이 있어요. 연결을 확인해 주세요.</p>
          <Button onClick={() => void push.checkAll(rooms)}>다시 확인</Button>
        </>
      )}
      {!busy && !unchecked && targets.length === 0 && (
        <p className="text-sm text-sub">알림을 켤 수 있는 방이 없어요.</p>
      )}
    </>
  );
}

export function PushSheet({ alerts, onClose }: { alerts: RoomAlerts; onClose: () => void }) {
  const { permission } = alerts;
  return (
    <Sheet title="알림 설정" onClose={onClose}>
      {permission === 'blocked' || permission === 'unsupported' ? (
        <section aria-label="알림 안내" className="flex flex-col gap-1 rounded-xl bg-page p-3">
          {guide(permission).map((line) => (
            <p key={line} className="text-sm">
              {line}
            </p>
          ))}
        </section>
      ) : (
        <BulkControl alerts={alerts} onDone={onClose} />
      )}
    </Sheet>
  );
}
