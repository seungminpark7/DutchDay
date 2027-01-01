/** 총무의 '승인 요청 알림'. 서버가 알림을 보낼 수 있을 때만 그린다. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ErrorText, Switch } from '../../components/ui';
import { PUSH_BLOCKED, pushBlocked, pushSupported } from '../../push';
import type { PushRoom } from '../../push';
import { usePushToggle } from '../../push-hooks';
import { push } from '../../services';
import { useWrite } from './session';
import type { RoomSession } from './session';

function PushSwitch({
  session,
  hostKey,
  publicKey,
}: {
  session: RoomSession;
  hostKey: string;
  publicKey: string;
}) {
  const { roomId, keys } = session;
  const writer = useWrite(session);
  const { locked, toggle } = usePushToggle(writer);
  /** null 은 브라우저에 확인하는 중. */
  const [on, setOn] = useState<boolean | null>(null);
  /** 새 방의 알림은 방에 들어온 뒤에 켜질 수 있다. */
  const version = useSyncExternalStore(push.watch, push.version);
  const room: PushRoom = { roomId, keys: { ...keys, hostKey } };

  useEffect(() => {
    let live = true;
    void push.isOn({ roomId, keys: { hostKey } }, publicKey).then((value) => {
      if (live) setOn(value);
    });
    return () => {
      live = false;
    };
  }, [roomId, hostKey, publicKey, version]);

  return (
    <>
      <fieldset disabled={locked || on === null} className="min-w-0">
        <Switch
          label="이 기기로 알림 받기"
          description="지출이나 계좌 승인 요청, 확인할 송금이 생기면 알려 드려요. 이름, 금액, 계좌는 알림에 나오지 않아요."
          checked={on === true}
          onChange={(next) =>
            void toggle(room, publicKey, next).then((done) => {
              if (done) setOn(next);
            })
          }
        />
      </fieldset>
      <ErrorText>{writer.error ?? (pushBlocked() ? PUSH_BLOCKED : null)}</ErrorText>
    </>
  );
}

export function PushSettings({ session, publicKey }: { session: RoomSession; publicKey: string }) {
  const { hostKey } = session.keys;
  if (hostKey === undefined) return null;
  if (!pushSupported()) {
    return (
      <p className="text-sm text-sub">홈 화면에 앱을 추가하면 승인 요청 알림을 받을 수 있어요.</p>
    );
  }
  return <PushSwitch key={hostKey} session={session} hostKey={hostKey} publicKey={publicKey} />;
}
