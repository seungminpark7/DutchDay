/**
 * 홈의 알림. 머리글의 버튼과 시트는 이 기기가 알림을 받을지만 다루고, 방들의 알림을 한꺼번에 켜고 끄는
 * 것은 '최근 정산 방' 제목 줄의 BulkToggle 이 맡는다.
 */
import { Bell, BellOff, BellRing } from 'lucide-react';
import { useState } from 'react';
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

/** 버튼에 쓰는 말. 'allowed' 는 알림을 받는 방이 있는지에 따라 켜짐과 허용됨으로 나눈다. */
function stateWord({ permission, bells }: RoomAlerts): string {
  if (permission === 'unsupported') return '미지원';
  if (permission === 'blocked') return '차단됨';
  if (permission === 'ask') return '미설정';
  return [...bells.values()].some((bell) => bell.on) ? '켜짐' : '허용됨';
}

export function PushButton({ alerts, onClick }: { alerts: RoomAlerts; onClick: () => void }) {
  const word = stateWord(alerts);
  const active = word === '켜짐';
  const Icon = active ? BellRing : pushUnavailable(alerts.permission) ? BellOff : Bell;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`이 기기 알림 설정, ${word}`}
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
        '메신저 같은 앱 안에서 열었다면 Chrome이나 Safari로 열어 주세요.',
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

/** 전체 켜기를 할 수 없는 까닭. 모든 방을 확인했고 켤 방이 있으면 null. */
function notReady(rooms: RoomAlerts['rooms'], targets: readonly PushTarget[]): string | null {
  const statuses = rooms.map((room) => push.peek(room)?.status);
  if (statuses.includes('off')) return '지금은 서버에서 알림을 쓸 수 없어요.';
  if (statuses.includes('unknown')) {
    return '확인하지 못한 방이 있어요. 연결을 확인한 뒤 다시 눌러 주세요.';
  }
  if (statuses.includes(undefined)) return '방을 확인하는 중이에요. 잠시 뒤에 다시 눌러 주세요.';
  return targets.length === 0 ? '알림을 켤 수 있는 방이 없어요.' : null;
}

/**
 * '최근 정산 방' 제목 줄의 버튼. 하나라도 켜져 있으면 모두 끄고, 모두 꺼져 있으면 모두 켠다. 기기의 알림을
 * 아직 허용하지 않았으면 켜면서 묻고, 켤 수 없는 브라우저에서는 해결 방법을 연다.
 */
export function BulkToggle({ alerts, onGuide }: { alerts: RoomAlerts; onGuide: () => void }) {
  /** 여기서 시작한 작업. 방이 하나씩 바뀌는 동안 버튼의 말이 뒤집히지 않게 한다. */
  const [running, setRunning] = useState<boolean | null>(null);
  const targets = bulkTargets(alerts);
  const on = targets.filter((target) => target.on);
  const next = running ?? on.length === 0;

  const toggle = async (): Promise<void> => {
    if (pushUnavailable(alerts.permission)) return onGuide();
    const problem = next ? notReady(alerts.rooms, targets) : null;
    if (problem !== null) {
      showToast(problem);
      // 다시 누를 때는 확인돼 있게 한다. 60초 안에 확인한 방은 묻지 않는다.
      return push.checkAll(alerts.rooms);
    }
    const list = next ? targets : on;
    setRunning(next);
    try {
      // iOS 는 누른 직후에만 허용을 묻는다. 앞에서 다른 일을 기다리지 않는다.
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

/** 이 기기의 알림을 허용하거나 끈다. 어느 방의 알림을 받을지는 여기서 고르지 않는다. */
function DeviceControl({ alerts, onDone }: { alerts: RoomAlerts; onDone: () => void }) {
  const { permission, rooms, working } = alerts;
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const on = bulkTargets(alerts).filter((target) => target.on);
  // 끄는 동안 방이 하나씩 꺼져도 문구와 버튼이 중간에 바뀌지 않게 한다.
  const receiving = stopping || on.length > 0;

  if (rooms.some((room) => push.peek(room)?.status === 'off')) {
    return <p className="text-sm text-sub">지금은 서버에서 알림을 쓸 수 없어요.</p>;
  }

  /** 차단하면 이 시트가 곧바로 푸는 방법으로 바뀐다. */
  const allow = async (): Promise<void> => {
    setError(null);
    setAsking(true);
    setError(await push.allowDevice());
    setAsking(false);
  };
  const stop = async (): Promise<void> => {
    setError(null);
    setStopping(true);
    const done = await push.turnOffDevice(on);
    setStopping(false);
    if (!done) return setError('이 기기의 알림을 끄지 못했어요. 잠시 뒤에 다시 해 주세요.');
    showToast('이 기기의 알림을 껐어요.');
    onDone();
  };

  return (
    <>
      <p role="status" className="font-semibold">
        {permission === 'ask'
          ? '이 기기는 아직 알림을 허용하지 않았어요.'
          : receiving
            ? '이 기기에서 알림을 받고 있어요.'
            : '이 기기는 알림을 받을 수 있어요.'}
      </p>
      <p className="text-sm text-sub">
        총무인 방에 승인 요청이나 확인할 송금이 생기면 알려 드려요. 이름, 금액, 계좌는 알림에 나오지
        않아요.
      </p>
      {permission === 'ask' ? (
        <Button variant="primary" disabled={asking} onClick={() => void allow()}>
          알림 허용
        </Button>
      ) : receiving ? (
        <>
          <Button disabled={stopping || working.size > 0} onClick={() => void stop()}>
            {stopping ? '끄는 중…' : '이 기기 알림 끄기'}
          </Button>
          <p className="text-sm text-sub">끄면 이 기기에서는 어느 방의 알림도 오지 않아요.</p>
        </>
      ) : (
        <p className="text-sm text-sub">
          알림을 받을 방은 ‘최근 정산 방’의 종 버튼으로 골라 주세요.
        </p>
      )}
      <ErrorText>{error}</ErrorText>
    </>
  );
}

export function PushSheet({ alerts, onClose }: { alerts: RoomAlerts; onClose: () => void }) {
  const { permission } = alerts;
  return (
    <Sheet title="이 기기 알림 설정" onClose={onClose}>
      {permission === 'blocked' || permission === 'unsupported' ? (
        <section aria-label="알림 안내" className="flex flex-col gap-1 rounded-xl bg-page p-3">
          {guide(permission).map((line) => (
            <p key={line} className="text-sm">
              {line}
            </p>
          ))}
        </section>
      ) : (
        <DeviceControl alerts={alerts} onDone={onClose} />
      )}
    </Sheet>
  );
}
